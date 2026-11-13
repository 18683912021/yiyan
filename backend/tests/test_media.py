import asyncio
import time
from app.routers import media
from app.services import tencent_tools
from app.models.translation import TextRecord


def wait_job(client, headers):
    for _ in range(100):
        rows = client.get('/api/workspace/media', headers=headers).json()['items']
        if rows and rows[0]['details']['state'] in ('done', 'error', 'cancelled'): return rows[0]
        time.sleep(.02)
    raise AssertionError('job did not settle')


def test_ocr_validates_input_and_returns_editable_text(backend, monkeypatch):
    async def cloud(service, action, body):
        assert service == 'ocr' and action == 'GeneralBasicOCR'
        return {'TextDetections': [{'DetectedText': 'Hello', 'Confidence': 97}]}
    monkeypatch.setattr(tencent_tools, 'call', cloud)
    c = backend['client']; headers = backend['users'][0]['headers']
    assert c.post('/api/workspace/ocr', files={'file': ('test.png', b'not an image')}, headers=headers).status_code == 400
    r = c.post('/api/workspace/ocr', files={'file': ('test.png', b'\x89PNG\r\n\x1a\nfixture')}, headers=headers)
    assert r.status_code == 200 and r.json()['text'] == 'Hello'
    assert c.post('/api/workspace/ocr', files={'file': ('test.png', b'x')}).status_code == 401


def test_media_cancel_ownership_and_temporary_cleanup(backend, monkeypatch, tmp_path):
    monkeypatch.setattr(media, 'JOB_ROOT', tmp_path / 'jobs')
    async def processing(source, target): await asyncio.Event().wait()
    monkeypatch.setattr(media, 'transcode', processing)
    c = backend['client']; first, second = [u['headers'] for u in backend['users']]
    r = c.post('/api/workspace/media', files={'file': ('sample.mp3', b'fixture')}, headers=first)
    assert r.status_code == 200
    identity = r.json()['id']
    assert c.get('/api/workspace/media', headers=second).json()['items'] == []
    assert c.post(f'/api/workspace/media/{identity}/cancel', headers=second).status_code == 404
    assert c.post('/api/workspace/media', files={'file': ('sample.mp3', b'fixture')}, headers=first).status_code == 429
    assert c.post(f'/api/workspace/media/{identity}/cancel', headers=first).status_code == 200
    assert wait_job(c, first)['details']['state'] == 'cancelled'
    assert list((tmp_path / 'jobs').iterdir()) == []
    assert c.get('/api/workspace/records', headers=first).json()['items'] == []


def test_completed_media_keeps_real_timestamps_and_is_not_lost_on_navigation(backend, monkeypatch, tmp_path):
    monkeypatch.setattr(media, 'JOB_ROOT', tmp_path / 'jobs')
    async def convert(source, target): target.write_bytes(b'encoded')
    async def cloud(service, action, body):
        if action == 'CreateRecTask': return {'Data': {'TaskId': 123}}
        return {'Data': {'Status': 2, 'ResultDetail': [{'FinalSentence': 'Hello.', 'StartMs': 250, 'EndMs': 2000}]}}
    monkeypatch.setattr(media, 'transcode', convert); monkeypatch.setattr(tencent_tools, 'call', cloud)
    c = backend['client']; headers = backend['users'][0]['headers']
    assert c.post('/api/workspace/media', files={'file': ('sample.mp4', b'fixture')}, headers=headers).status_code == 200
    time.sleep(3.1)
    row = wait_job(c, headers)
    assert row['details']['state'] == 'done'
    assert '00:00:00,250 --> 00:00:02,000' in row['output_text']
    assert '译文：Hello.' in row['output_text']
    assert list((tmp_path / 'jobs').iterdir()) == []


def test_restart_marks_interrupted_jobs_and_cleans_input(backend, monkeypatch, tmp_path):
    root = tmp_path / 'jobs'; (root / 'job-old').mkdir(parents=True); (root / 'job-old' / 'input').write_bytes(b'private')
    monkeypatch.setattr(media, 'JOB_ROOT', root)
    async def check():
        async with backend['factory']() as db:
            row = TextRecord(user_id=backend['users'][0]['id'], title='interrupted', operation='media', source_language='zh', target_language='en', source_text='', output_text='', details={'state': 'recognizing'})
            db.add(row); await db.commit()
        await media.recover()
    asyncio.run(check())
    row = wait_job(backend['client'], backend['users'][0]['headers'])
    assert row['details']['state'] == 'error' and '重启' in row['details']['message']
    assert list(root.iterdir()) == []


def test_media_compact_pagination_detail_and_ownership(backend):
    async def seed():
        async with backend['factory']() as db:
            for index in range(32):
                db.add(TextRecord(user_id=backend['users'][0]['id'], title=f'file-{index}', operation='media',
                    source_language='en', target_language='zh', source_text='source', output_text='large translation',
                    details={'state': 'done', 'progress': 100, 'segments': [{'source_text': 'private transcript'}]}))
            await db.commit()
    asyncio.run(seed())
    c = backend['client']; first, second = [u['headers'] for u in backend['users']]
    page = c.get('/api/workspace/media?compact=true', headers=first).json()
    assert len(page['items']) == 30 and page['has_more']
    assert all('output_text' not in row and 'source_text' not in row and 'segments' not in row['details'] for row in page['items'])
    tail = c.get('/api/workspace/media?compact=true&offset=30', headers=first).json()
    assert len(tail['items']) == 2 and not tail['has_more']
    assert not set(row['id'] for row in page['items']) & set(row['id'] for row in tail['items'])
    identity = page['items'][0]['id']
    assert c.get(f'/api/workspace/media/{identity}', headers=first).json()['output_text'] == 'large translation'
    assert c.get(f'/api/workspace/media/{identity}', headers=second).status_code == 404
    assert c.get('/api/workspace/media?offset=-1', headers=first).status_code == 422
