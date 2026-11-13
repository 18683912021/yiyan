import asyncio
import struct
import uuid

import pytest
from sqlalchemy import select
from starlette.websockets import WebSocketDisconnect

from app.models.translation import TranslationSession
from app.services.translation_asr import ASRResult


TRACK = {"source": "system", "source_language": "en", "target_language": "zh"}


def new_session(env, user=0, **changes):
    response = env["client"].post("/api/translation/sessions", headers=env["users"][user]["headers"],
                                  json={"title": "Test meeting", "tracks": [TRACK], **changes})
    assert response.status_code == 200, response.text
    return response.json()


def packet(session_id, sequence=0, offset_ms=0, final=True, source=2, kind=1):
    pcm = (b"\x01\x00" if final else b"\x00\x00") * 640
    return struct.pack(">4sBBBB16sqqI", b"ACP1", 1, kind, source, 0, uuid.UUID(session_id).bytes,
                       sequence, offset_ms * 1000, len(pcm)) + pcm


def command(ws, sid, action, command_id=None):
    ws.send_json({"type": f"session.{action}", "session_id": sid, "command_id": command_id or str(uuid.uuid4())})


def until(ws, kind, maximum=1000):
    events = []
    for _ in range(maximum):
        event = ws.receive_json()
        events.append(event)
        if event["type"] == kind:
            return events
    raise AssertionError(f"missing {kind}")


def hello(ws):
    ws.send_json({"type": "client.hello", "protocol": "translation.v1"})
    assert ws.receive_json()["type"] == "ready"


def test_rest_auth_idempotency_ownership_and_pagination(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    assert client.get("/api/translation/sessions").status_code == 401
    sid = new_session(backend, client_request_id="stable")["session_id"]
    assert new_session(backend, client_request_id="stable")["session_id"] == sid
    assert client.get(f"/api/translation/sessions/{sid}", headers=backend["users"][1]["headers"]).status_code == 404
    for _ in range(3):
        new_session(backend)
    first = client.get("/api/translation/sessions?limit=2", headers=headers).json()
    second = client.get("/api/translation/sessions", params={"limit": 2, "cursor": first["next_cursor"]}, headers=headers).json()
    assert len({s["session_id"] for s in first["items"] + second["items"]}) == 4
    assert second["next_cursor"] is None
    assert client.get("/api/translation/sessions?cursor=invalid", headers=headers).status_code == 400
    assert client.post("/api/translation/sessions", headers=headers, json={"tracks": [TRACK, TRACK]}).status_code == 422


def test_glossary_snapshot_preferences_and_owner(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    glossary = client.post("/api/glossaries", headers=headers, json={"name": "Tech"}).json()
    entry = {"source_language": "en", "target_language": "zh", "source_term": "cache", "target_term": "缓存", "note": ""}
    path = f"/api/glossaries/{glossary['id']}"
    glossary = client.post(path + "/entries", headers=headers, json=entry).json()
    assert glossary["version"] == 2
    assert client.post(path + "/entries", headers=headers, json=entry).status_code == 409
    sid = new_session(backend, glossary_id=glossary["id"])["session_id"]
    client.patch(path + f"/entries/{glossary['entries'][0]['id']}", headers=headers, json={**entry, "target_term": "新译名"})

    async def check():
        async with backend["factory"]() as db:
            row = await db.get(TranslationSession, uuid.UUID(sid))
            assert row.glossary_snapshot[0]["target_term"] == "缓存"
    asyncio.run(check())
    assert client.delete(path, headers=backend["users"][1]["headers"]).status_code == 404
    prefs = client.patch("/api/translation/preferences", headers=headers, json={"tracks": [TRACK], "glossary_id": glossary["id"]})
    assert prefs.status_code == 200
    client.delete(path, headers=headers)
    assert client.get("/api/translation/preferences", headers=headers).json()["glossary_id"] is None


def test_websocket_auth_and_owner(backend):
    client = backend["client"]
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/ws/translation/stream"):
            pass
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=backend["users"][1]["headers"]) as ws:
        hello(ws)
        command(ws, sid, "start")
        assert ws.receive_json()["code"] == "HTTP_404"


def test_continuous_translation_tail_stop_history_and_srt_gate(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        for sequence in range(4):
            ws.send_bytes(packet(sid, sequence, sequence * 40, final=sequence != 3))
        command(ws, sid, "stop")
        events = until(ws, "session.completed")
        assert events[-1]["session"]["status"] == "completed"
        assert events[-1]["session"]["segment_count"] == 4
        finals = [e["segment"] for e in events if e["type"] == "translation.final"]
        assert len(finals) == 4
        assert len({s["segment_id"] for s in finals}) == 4
        assert [s["segment_seq"] for s in finals] == [1, 2, 3, 4]
    items = client.get(f"/api/translation/sessions/{sid}/segments", headers=headers).json()["items"]
    assert len(items) == 4 and all(s["translation_state"] == "done" for s in items)
    assert client.get(f"/api/translation/sessions/{sid}/export?format=srt", headers=headers).status_code == 409
    exported = client.get(f"/api/translation/sessions/{sid}/export?format=txt", headers=headers)
    assert "system speech 4" in exported.text
    assert client.get("/api/translation/sessions?q=speech%204", headers=headers).json()["items"][0]["session_id"] == sid


def test_pause_flush_resume_keeps_timeline_and_closes_interval(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        ws.send_bytes(packet(sid, final=False))
        command(ws, sid, "pause")
        until(ws, "session.paused")
        command(ws, sid, "resume")
        until(ws, "session.resumed")
        ws.send_bytes(packet(sid, sequence=1, offset_ms=4000))
        command(ws, sid, "stop")
        until(ws, "session.completed")
    detail = client.get(f"/api/translation/sessions/{sid}", headers=headers).json()
    assert detail["intervals"][0]["end_ms"] is not None
    rows = client.get(f"/api/translation/sessions/{sid}/segments", headers=headers).json()["items"]
    assert len(rows) == 2
    assert rows[1]["start_ms"] == 4000
    assert rows[0]["segment_id"] != rows[1]["segment_id"]


def test_backfill_rejected_without_retranslation(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        ws.send_bytes(packet(sid, kind=2))
        assert until(ws, "session.error")[-1]["code"] == "BACKFILL_NOT_SUPPORTED"
        command(ws, sid, "stop")
        assert until(ws, "session.completed")[-1]["session"]["segment_count"] == 0
    assert not backend["translator"].calls


def test_two_users_two_tracks_do_not_cross(backend):
    client = backend["client"]
    left = new_session(backend)["session_id"]
    right = new_session(backend, user=1, tracks=[{"source": "mic", "source_language": "zh", "target_language": "en"}])["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=backend["users"][0]["headers"]) as first:
        with client.websocket_connect("/api/ws/translation/stream", headers=backend["users"][1]["headers"]) as second:
            hello(first)
            hello(second)
            command(first, left, "start")
            command(second, right, "start")
            until(first, "session.snapshot")
            until(second, "session.snapshot")
            first.send_bytes(packet(left))
            second.send_bytes(packet(right, source=1))
            command(first, left, "stop")
            command(second, right, "stop")
            one = until(first, "session.completed")
            two = until(second, "session.completed")
            assert all(e.get("session_id") == left for e in one)
            assert all(e.get("session_id") == right for e in two)
            assert [e["segment"]["source"] for e in one if e["type"] == "translation.final"] == ["system"]
            assert [e["segment"]["source"] for e in two if e["type"] == "translation.final"] == ["mic"]


def test_failed_segment_retry_uses_new_version_and_history_updates(backend):
    import time
    client, headers = backend["client"], backend["users"][0]["headers"]
    backend["translator"].fail = True
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        ws.send_bytes(packet(sid))
        command(ws, sid, "stop")
        assert until(ws, "session.completed")[-1]["session"]["status"] == "partial"
    path = f"/api/translation/sessions/{sid}/segments"
    segment = client.get(path, headers=headers).json()["items"][0]
    backend["translator"].fail = False
    result = client.post(f"{path}/{segment['segment_id']}/retry", headers=headers)
    assert result.status_code == 200
    assert result.json()["translation_revision"] == 2
    for _ in range(100):
        latest = client.get(path, headers=headers).json()["items"][0]
        if latest["translation_state"] == "done":
            break
        time.sleep(0.01)
    assert latest["translation_state"] == "done"
    assert latest["request_id"] != segment["request_id"]
    assert client.get(f"/api/translation/sessions/{sid}", headers=headers).json()["status"] == "completed"
