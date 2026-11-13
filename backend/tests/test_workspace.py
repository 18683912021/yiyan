import asyncio
import json
import pytest
from app.routers import auth
from app.redis import close_redis
from app.services.subtitle_files import parse_subtitles


def events(response):
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]


def test_text_stream_persistence_and_user_isolation(backend):
    client = backend['client']; headers = backend['users'][0]['headers']
    response = client.post('/api/workspace/run', headers=headers, json={'text': 'Hello world', 'source_language': 'en', 'target_language': 'ja'})
    assert response.status_code == 200
    packets = events(response)
    assert packets[-1]['type'] == 'done'
    assert packets[-1]['record']['source_text'] == 'Hello world'
    assert client.get('/api/workspace/records', headers=headers).json()['items'][0]['output_text'] == '译文：Hello world'
    assert client.get('/api/workspace/records', headers=backend['users'][1]['headers']).json()['items'] == []


def test_provider_failure_does_not_save_partial_success(backend):
    backend['translator'].fail = True
    response = backend['client'].post('/api/workspace/run', headers=backend['users'][0]['headers'], json={'text': 'hello'})
    assert events(response)[-1]['type'] == 'error'
    assert backend['client'].get('/api/workspace/records', headers=backend['users'][0]['headers']).json()['items'] == []
    backend['translator'].fail = False
    assert events(backend['client'].post('/api/workspace/run', headers=backend['users'][0]['headers'], json={'text': 'retry'}))[-1]['type'] == 'done'


def test_favorites_notes_and_ownership(backend):
    client = backend['client']; first, second = [u['headers'] for u in backend['users']]
    saved = client.post('/api/workspace/phrases', headers=first, json={'source_text': 'hello', 'translation_text': '你好', 'note': 'meeting'}).json()
    path = '/api/workspace/phrases/' + saved['id']
    assert client.patch(path, headers=second, json={'note': 'attack'}).status_code == 404
    assert client.delete(path, headers=second).status_code == 200
    assert client.patch(path, headers=first, json={'note': 'follow up'}).json()['note'] == 'follow up'
    assert len(client.get('/api/workspace/phrases?q=follow', headers=first).json()['items']) == 1


def test_subtitle_timestamps_and_metadata_survive(backend):
    content = 'WEBVTT\n\nNOTE retain this\n\ncue-a\n00:00:01.000 --> 00:00:03.000 align:start\nHello.\n\n00:00:04.000 --> 00:00:05.000\nGoodbye.'
    blocks = parse_subtitles(content, 'vtt')
    assert len(blocks) == 4
    response = backend['client'].post('/api/workspace/run', headers=backend['users'][0]['headers'], json={'text': content, 'subtitle_format': 'vtt'})
    output = events(response)[-1]['record']['output_text']
    assert 'NOTE retain this' in output and 'cue-a\n00:00:01.000 --> 00:00:03.000 align:start' in output
    assert output.count('-->') == 2
    assert len(backend['translator'].calls) == 2


def test_reset_code_isolated_and_revokes_existing_tokens(backend, monkeypatch):
    asyncio.run(close_redis())
    for key, value in {'SMTP_HOST': 'mail.invalid', 'SMTP_USER': 'test@invalid.test', 'SMTP_PASSWORD': 'test'}.items(): monkeypatch.setenv(key, value)
    delivered = []
    async def capture(email, code): delivered.append(code)
    monkeypatch.setattr(auth, 'send_code_email', capture)
    client = backend['client']; email = backend['users'][0]['email']; headers = backend['users'][0]['headers']
    assert client.post('/api/auth/send-code', json={'email': email, 'purpose': 'login'}).status_code == 200
    assert client.post('/api/auth/reset-password', json={'email': email, 'code': delivered[-1], 'password': 'New-password-44'}).status_code == 401
    assert client.post('/api/auth/send-code', json={'email': email, 'purpose': 'reset'}).status_code == 200
    assert client.post('/api/auth/reset-password', json={'email': email, 'code': delivered[-1], 'password': 'New-password-44'}).status_code == 200
    assert client.get('/api/user/profile', headers=headers).status_code == 401
    assert client.post('/api/auth/login-password', json={'email': email, 'password': 'New-password-44'}).status_code == 200
    asyncio.run(close_redis())


def test_revision_preserves_original_checks_ownership_and_conflicts(backend):
    from test_translation_api import new_session, hello, command, packet, until
    client = backend['client']; first, second = [u['headers'] for u in backend['users']]
    sid = new_session(backend)['session_id']
    with client.websocket_connect('/api/ws/translation/stream', headers=first) as ws:
        hello(ws); command(ws, sid, 'start'); until(ws, 'session.snapshot')
        ws.send_bytes(packet(sid)); command(ws, sid, 'stop'); until(ws, 'session.completed')
    segment = client.get(f'/api/translation/sessions/{sid}/segments', headers=first).json()['items'][0]
    path = '/api/workspace/segments/' + segment['segment_id']
    body = {'source_text': 'Corrected source', 'translation_text': '修订译文', 'source_revision': segment['source_revision']}
    assert client.patch(path, headers=second, json=body).status_code == 404
    assert client.patch(path, headers=first, json=body).status_code == 200
    assert client.patch(path, headers=first, json=body).status_code == 409
    history = client.get(path + '/revisions', headers=first).json()['items']
    assert len(history) == 1 and history[0]['source_text'] == segment['source_text']
    assert client.get(path + '/revisions', headers=second).status_code == 404
    assert client.delete(f'/api/translation/sessions/{sid}', headers=first).status_code == 200
    from sqlalchemy import select, func
    from app.models.translation import SegmentRevision
    async def count():
        async with backend['factory']() as db: return await db.scalar(select(func.count(SegmentRevision.id)))
    assert asyncio.run(count()) == 0


def test_summary_rejects_invented_references_and_terms_filter_non_source(backend, monkeypatch):
    from test_translation_api import new_session, hello, command, packet, until
    client = backend['client']; headers = backend['users'][0]['headers']; sid = new_session(backend)['session_id']
    with client.websocket_connect('/api/ws/translation/stream', headers=headers) as ws:
        hello(ws); command(ws, sid, 'start'); until(ws, 'session.snapshot')
        ws.send_bytes(packet(sid)); command(ws, sid, 'stop'); until(ws, 'session.completed')
    async def bad_summary(*args): yield 'Invented decision [900]'
    monkeypatch.setattr(backend['translator'], 'stream', bad_summary)
    response = client.post('/api/workspace/run', headers=headers, json={'session_id': sid, 'operation': 'summary'})
    assert events(response)[-1]['type'] == 'error'
    async def terms(*args): yield '[{"source_term":"API","target_term":"接口"},{"source_term":"invented","target_term":"杜撰"}]'
    monkeypatch.setattr(backend['translator'], 'stream', terms)
    response = client.post('/api/workspace/run', headers=headers, json={'text': 'Use this API.', 'source_language': 'en', 'operation': 'terms'})
    record = events(response)[-1]['record']
    assert record['details']['terms'] == [{'source_term': 'API', 'target_term': '接口', 'note': ''}]


def test_empty_model_output_is_not_saved_as_success(backend, monkeypatch):
    from app.services import translation_session as runtime
    async def empty(*args, **kwargs):
        yield '   '
    monkeypatch.setattr(runtime.manager.translator, 'stream', empty)
    c = backend['client']; headers = backend['users'][0]['headers']
    response = c.post('/api/workspace/run', json={'text': 'Do not lose this source.', 'target_language': 'zh'}, headers=headers)
    assert 'TRANSLATION_INVALID_STREAM' in response.text
    assert '"type": "done"' not in response.text
    assert c.get('/api/workspace/records', headers=headers).json()['items'] == []
