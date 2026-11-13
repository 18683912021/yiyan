import asyncio
import uuid

from app.services.translation_asr import ASRResult
from test_translation_api import command, hello, new_session, packet, until


def test_missing_provider_configuration_rejects_creation_without_draft(backend, monkeypatch):
    monkeypatch.setattr(backend["manager"], "asr_configured", lambda: False, raising=False)
    headers = backend["users"][0]["headers"]
    response = backend["client"].post("/api/translation/sessions", headers=headers,
        json={"tracks": [{"source": "system", "source_language": "en", "target_language": "zh"}]})
    assert response.status_code == 503
    assert backend["client"].get("/api/translation/sessions", headers=headers).json()["items"] == []


def test_preflight_checks_injected_services_and_caches_result(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    result = client.post("/api/translation/preflight", headers=headers)
    assert result.status_code == 200
    assert result.json()["ready"]
    assert result.json()["asr"]["reachable"] and result.json()["translation"]["reachable"]
    assert len(backend["translator"].calls) == 1
    repeated = client.post("/api/translation/preflight", headers=headers)
    assert repeated.json()["checked_at"] == result.json()["checked_at"]
    assert len(backend["translator"].calls) == 1


def test_missing_configuration_preflight_is_actionable_without_probe(backend, monkeypatch):
    monkeypatch.setattr(backend["manager"], "asr_configured", lambda: False, raising=False)
    backend["translator"].ready = False
    response = backend["client"].post("/api/translation/preflight", headers=backend["users"][0]["headers"])
    assert response.status_code == 200
    result = response.json()
    assert not result["ready"]
    assert result["asr"]["code"] == "ASR_NOT_CONFIGURED"
    assert result["translation"]["code"] == "TRANSLATION_NOT_CONFIGURED"
    assert not backend["translator"].calls


def test_snapshot_reloads_title_and_segment_counts(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        ws.send_bytes(packet(sid))
        until(ws, "translation.final")
        client.patch(f"/api/translation/sessions/{sid}", headers=headers, json={"title": "Renamed"})
        client.portal.call(backend["manager"].contexts[sid].snapshot)
        snapshot = until(ws, "session.snapshot")[-1]
        assert snapshot["session"]["title"] == "Renamed"
        assert snapshot["session"]["segment_count"] == 1
        command(ws, sid, "stop")
        until(ws, "session.completed")


def test_stop_ack_can_be_recovered_after_terminal_connection_closed(backend):
    client, headers = backend["client"], backend["users"][0]["headers"]
    sid = new_session(backend)["session_id"]
    stop_id = str(uuid.uuid4())
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "start")
        until(ws, "session.snapshot")
        command(ws, sid, "stop", stop_id)
        until(ws, "session.completed")
    with client.websocket_connect("/api/ws/translation/stream", headers=headers) as ws:
        hello(ws)
        command(ws, sid, "stop", stop_id)
        event = ws.receive_json()
        assert event["type"] == "session.completed"
        assert event["session"]["status"] == "completed"


def test_asr_tail_failure_without_text_makes_session_partial(backend):
    from conftest import FakeASR
    class FailedTailASR(FakeASR):
        async def finish(self):
            await self.on_error('ASR_CONNECTION_LOST')
            self.closed = True
    backend['manager'].asr_factory = FailedTailASR
    client, headers = backend['client'], backend['users'][0]['headers']
    sid = new_session(backend)['session_id']
    with client.websocket_connect('/api/ws/translation/stream', headers=headers) as ws:
        hello(ws)
        command(ws, sid, 'start')
        until(ws, 'session.snapshot')
        command(ws, sid, 'stop')
        final = until(ws, 'session.completed')[-1]
        assert final['session']['status'] == 'partial'
        assert any(i['type'] == 'asr_error' for i in final['session']['intervals'])


def test_retry_of_early_history_uses_its_preceding_context(backend):
    from app.models.translation import TranslationSegment, TranslationSession
    client, headers = backend['client'], backend['users'][0]['headers']
    sid = new_session(backend)['session_id']
    ids = []
    async def seed():
        async with backend['factory']() as db:
            row = await db.get(TranslationSession, uuid.UUID(sid))
            row.status = 'partial'
            for number in range(40):
                item = TranslationSegment(session_id=row.id, source='system', segment_seq=number + 1,
                    start_ms=number * 1000, end_ms=number * 1000 + 900, time_precision='provider',
                    source_language='en', target_language='zh', source_text=f'source {number}', source_revision=1,
                    translation_text=f'target {number}', translation_revision=1, request_id=str(uuid.uuid4()),
                    asr_state='final', translation_state='error' if number == 5 else 'done')
                db.add(item)
                await db.flush()
                ids.append(str(item.id))
            await db.commit()
    client.portal.call(seed)
    result = client.post(f'/api/translation/sessions/{sid}/segments/{ids[5]}/retry', headers=headers)
    assert result.status_code == 200
    import time
    for _ in range(100):
        if backend['translator'].calls:
            break
        time.sleep(.01)
    assert [c['source'] for c in backend['translator'].calls[-1][1]] == ['source 1', 'source 2', 'source 3', 'source 4']


def test_malformed_cursor_returns_client_error_not_server_error(backend):
    from app.routers.translation import encode_cursor
    client, headers = backend['client'], backend['users'][0]['headers']
    sid = new_session(backend)['session_id']
    for path, cursor in [('/api/translation/sessions', ['2026-01-01', 123]),
                         (f'/api/translation/sessions/{sid}/segments', [0, 123])]:
        assert client.get(path, headers=headers, params={'cursor': encode_cursor(cursor)}).status_code == 400


def test_filter_direction_must_match_one_track_and_dates_use_utc(backend):
    from datetime import datetime
    from app.models.translation import TranslationSession
    client, headers = backend['client'], backend['users'][0]['headers']
    sid = new_session(backend, tracks=[{'source': 'system', 'source_language': 'en', 'target_language': 'zh'},
                                    {'source': 'mic', 'source_language': 'zh', 'target_language': 'en'}])['session_id']
    async def set_date():
        async with backend['factory']() as db:
            row = await db.get(TranslationSession, uuid.UUID(sid))
            row.created_at = datetime(2026, 1, 1, 3)
            await db.commit()
    client.portal.call(set_date)
    assert not client.get('/api/translation/sessions', headers=headers,
                          params={'source_language': 'en', 'target_language': 'en'}).json()['items']
    assert len(client.get('/api/translation/sessions', headers=headers,
                          params={'date_from': '2026-01-01T10:00:00+08:00'}).json()['items']) == 1


def test_binary_handshake_is_rejected_without_server_exception(backend):
    with backend['client'].websocket_connect('/api/ws/translation/stream', headers=backend['users'][0]['headers']) as ws:
        ws.send_bytes(b'wrong first message')
        assert ws.receive_json()['code'] == 'INVALID_HANDSHAKE'


def test_historical_retry_persistence_failure_becomes_visible_error(backend, monkeypatch):
    from app.models.translation import TranslationSegment, TranslationSession
    client, headers = backend['client'], backend['users'][0]['headers']
    sid = new_session(backend)['session_id']
    async def seed():
        async with backend['factory']() as db:
            row = await db.get(TranslationSession, uuid.UUID(sid))
            row.status = 'partial'
            item = TranslationSegment(session_id=row.id, source='system', segment_seq=1, start_ms=0, end_ms=100,
                source_language='en', target_language='zh', source_text='hello', source_revision=1,
                translation_revision=1, request_id=str(uuid.uuid4()), asr_state='final', translation_state='error')
            db.add(item)
            await db.commit()
            return str(item.id)
    segment_id = client.portal.call(seed)
    original = backend['manager'].repo.update_segment
    async def fail_done(segment, **kwargs):
        if segment['translation_state'] == 'done':
            raise RuntimeError('synthetic DB write failure')
        return await original(segment, **kwargs)
    monkeypatch.setattr(backend['manager'].repo, 'update_segment', fail_done)
    assert client.post(f'/api/translation/sessions/{sid}/segments/{segment_id}/retry', headers=headers).status_code == 200
    import time
    for _ in range(100):
        segment = client.get(f'/api/translation/sessions/{sid}/segments', headers=headers).json()['items'][0]
        if segment['translation_state'] == 'error':
            break
        time.sleep(.01)
    assert segment['translation_state'] == 'error'
    assert segment['error_code'] == 'PERSISTENCE_FAILED'
    assert segment['translation_text']
