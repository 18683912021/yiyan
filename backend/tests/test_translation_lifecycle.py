import asyncio
import time
import uuid

from app.services.translation_asr import ASRError
from app.services.translation_config import TranslationSettings
from test_translation_api import command, hello, new_session, packet, until


def test_transient_model_error_retries_once_with_new_revision(backend, monkeypatch):
    from app.services.translation_service import TranslationError
    attempts = 0

    async def stream(segment, context, terms, max_tokens):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            yield "不完整"
            raise TranslationError("TRANSLATION_TIMEOUT", True)
        yield "完整译文"
    monkeypatch.setattr(backend["translator"], "stream", stream)
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        ws.send_bytes(packet(sid))
        command(ws, sid, "stop")
        events = until(ws, "session.completed")
        final = next(e["segment"] for e in events if e["type"] == "translation.final")
        assert final["translation_revision"] == 2
        assert final["translation_text"] == "完整译文"
        assert events[-1]["session"]["status"] == "completed"
    assert attempts == 2


def test_old_attempt_cannot_overwrite_retry_result(backend):
    backend["translator"].fail = True
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        ws.send_bytes(packet(sid))
        command(ws, sid, "stop")
        until(ws, "session.completed")
    old = client.get(f"/api/translation/sessions/{sid}/segments", headers=headers).json()["items"][0]

    async def check():
        repo = backend["manager"].repo
        current = await repo.retry(uuid.UUID(sid), uuid.UUID(old["segment_id"]))
        old.update(translation_state="done", translation_text="stale result")
        assert not await repo.update_segment(old)
        current.update(translation_state="done", translation_text="new result")
        assert await repo.update_segment(current)
        assert (await repo.segments(sid))[0]["translation_text"] == "new result"
    asyncio.run(check())


def test_network_resume_fences_connection_epoch_and_keeps_records(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        first_epoch = until(ws, "session.snapshot")[-1]["connection_epoch"]
        ws.send_bytes(packet(sid))
        until(ws, "translation.final")
    for _ in range(100):
        if client.get(f"/api/translation/sessions/{sid}", headers=headers).json()["status"] == "reconnecting":
            break
        time.sleep(0.01)
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "resume")
        snapshot = until(ws, "session.snapshot")[-1]
        assert snapshot["connection_epoch"] > first_epoch
        assert len(snapshot["segments"]) == 1
        ws.send_bytes(packet(sid, sequence=1, offset_ms=5000))
        command(ws, sid, "stop")
        final = until(ws, "session.completed")[-1]
        assert final["session"]["segment_count"] == 2
    items = client.get(f"/api/translation/sessions/{sid}/segments", headers=headers).json()["items"]
    assert items[1]["start_ms"] == 5000


def test_start_failure_does_not_leave_unresumable_context(backend):
    class UnavailableASR:
        def __init__(self, *args):
            pass
        async def connect(self):
            raise ASRError("ASR_NOT_CONFIGURED")
        async def close(self):
            pass
    manager = backend["manager"]
    original = manager.asr_factory
    manager.asr_factory = UnavailableASR
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        assert until(ws, "session.error")[-1]["code"] == "ASR_NOT_CONFIGURED"
    for _ in range(100):
        if sid not in manager.contexts:
            break
        time.sleep(0.01)
    assert sid not in manager.contexts
    manager.asr_factory = original
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.started")
        command(ws, sid, "stop")
        assert until(ws, "session.completed")[-1]["session"]["status"] == "completed"


def test_failed_preparation_draft_can_be_deleted(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    backend["translator"].ready = False
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        assert until(ws, "session.error")[-1]["code"] == "TRANSLATION_NOT_CONFIGURED"
    for _ in range(100):
        if sid not in backend["manager"].contexts:
            break
        time.sleep(0.01)
    assert client.delete(f"/api/translation/sessions/{sid}", headers=headers).status_code == 200
    assert client.get(f"/api/translation/sessions/{sid}", headers=headers).status_code == 404


def test_model_drain_timeout_is_partial_and_retryable(backend):
    backend["translator"].delay = 0.4
    backend["manager"].settings = TranslationSettings(drain_timeout_seconds=0.03)
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        ws.send_bytes(packet(sid))
        ws.send_bytes(packet(sid, sequence=1, offset_ms=40))
        command(ws, sid, "stop")
        final = until(ws, "session.completed")[-1]
        assert final["session"]["status"] == "partial"
        assert final["session"]["error_count"] == 2
    rows = client.get(f"/api/translation/sessions/{sid}/segments", headers=headers).json()["items"]
    assert all(s["translation_state"] == "error" and s["can_retry"] for s in rows)


def test_transient_persistence_failure_retries_without_false_done(backend, monkeypatch):
    repo = backend["manager"].repo
    original = repo.update_segment
    attempts = 0

    async def fail_twice(segment, **kwargs):
        nonlocal attempts
        if segment["translation_state"] == "done":
            attempts += 1
            if attempts < 3:
                raise RuntimeError("synthetic unavailable database")
        return await original(segment, **kwargs)
    monkeypatch.setattr(repo, "update_segment", fail_twice)
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        ws.send_bytes(packet(sid))
        command(ws, sid, "stop")
        final = until(ws, "session.completed")[-1]
        assert final["session"]["status"] == "completed"
    assert attempts == 3


def test_permanent_persistence_failure_pauses_and_retains_local_result(backend, monkeypatch):
    repo = backend["manager"].repo
    original = repo.update_segment

    async def fail_done(segment, **kwargs):
        if segment["translation_state"] == "done":
            raise RuntimeError("synthetic unavailable database")
        return await original(segment, **kwargs)
    monkeypatch.setattr(repo, "update_segment", fail_done)
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        ws.send_bytes(packet(sid))
        events = until(ws, "session.paused")
        assert not any(e["type"] == "translation.final" for e in events)
        context = backend["manager"].contexts[sid]
        segment = next(iter(context.segments.values()))
        assert segment["_unsaved"] and segment["translation_text"]
        assert context.persistence_failed
        command(ws, sid, "stop")
        assert until(ws, "session.completed")[-1]["session"]["status"] == "partial"


def test_reconnect_waits_for_an_already_running_stop_instead_of_cancelling_it(backend):
    from app.services.translation_session import TranslationSessionContext
    sid = new_session(backend)['session_id']
    async def check():
        manager = backend['manager']
        row, session = await manager.repo.get_session(sid)
        context = TranslationSessionContext(manager, row, session)
        entered, release = asyncio.Event(), asyncio.Event()
        cancelled = False
        async def expiry():
            nonlocal cancelled
            async with context.lock:
                context.session['status'] = 'draining'
                entered.set()
                try:
                    await release.wait()
                    context.session['status'] = 'interrupted'
                except asyncio.CancelledError:
                    cancelled = True
                    raise
        class Socket:
            async def send_json(self, value):
                pass
        context.disconnect_task = asyncio.create_task(expiry())
        expiry_task = context.disconnect_task
        await entered.wait()
        attaching = asyncio.create_task(context.attach(Socket()))
        await asyncio.sleep(.01)
        try:
            assert not cancelled and not attaching.done()
        finally:
            release.set()
            await asyncio.gather(expiry_task, attaching, return_exceptions=True)
            await context.shutdown()
    backend['client'].portal.call(check)
