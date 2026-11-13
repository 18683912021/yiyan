"""Personal file jobs; one active task per user, two per single-worker backend."""
import asyncio
import base64
import os
import tempfile
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, Form, HTTPException, Query, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models.translation import TextRecord
from app.routers.auth import get_current_user
from app.routers.workspace import text_record
from app.services import tencent_tools, translation_session as runtime
from app.services.translation_repository import owner_user
from app.services.languages import LANGUAGES

router = APIRouter(prefix='/workspace')
_tasks = {}
_ocr_users = set()
_admitting = set()
JOB_ROOT = Path(os.getenv('MEDIA_JOB_DIR') or (Path(__file__).resolve().parents[2] / 'data' / 'media-jobs'))


async def read_limited(file, maximum):
    try:
        content = await file.read(maximum + 1)
        if not content or len(content) > maximum:
            raise HTTPException(413, '文件为空或超出大小限制')
        return content
    finally:
        await file.close()


@router.post('/ocr')
async def ocr(file: UploadFile, email=Depends(get_current_user)):
    if email in _ocr_users or len(_ocr_users) >= 2:
        raise HTTPException(429, '图片识别正在处理，请稍后再试')
    _ocr_users.add(email)
    try:
        content = await read_limited(file, 4 * 1024 * 1024)
        if not (content.startswith(b'\x89PNG\r\n\x1a\n') or content.startswith(b'\xff\xd8\xff')):
            raise HTTPException(400, '请选择 PNG 或 JPEG 图片')
        result = await tencent_tools.call('ocr', 'GeneralBasicOCR', {'ImageBase64': base64.b64encode(content).decode()})
        lines = [{'text': str(line.get('DetectedText', '')), 'confidence': line.get('Confidence', 0)}
                 for line in result.get('TextDetections', [])][:1000]
        text = '\n'.join(line['text'] for line in lines)
        if not text.strip(): raise HTTPException(422, '没有识别到文字，请选择更清晰的图片')
        if len(text) > 16000: raise HTTPException(413, '图片文字超过 16,000 字符，请分区域识别')
        return {'text': text, 'lines': lines}
    finally:
        _ocr_users.discard(email)
        await file.close()


async def owned_job(db, identity, email):
    user = await owner_user(db, email)
    row = await db.scalar(select(TextRecord).where(TextRecord.id == identity, TextRecord.user_id == user.id, TextRecord.operation == 'media'))
    if row is None: raise HTTPException(404, '任务不存在')
    return row


async def update_job(identity, **changes):
    async with runtime.manager.repo.factory() as db:
        row = await db.get(TextRecord, identity)
        if row is None: return
        details = dict(row.details)
        for field in ('source_text', 'output_text'):
            if field in changes: setattr(row, field, changes.pop(field))
        row.details = {**details, **changes}
        await db.commit()


async def transcode(source, destination):
    import imageio_ffmpeg
    process = await asyncio.create_subprocess_exec(imageio_ffmpeg.get_ffmpeg_exe(), '-v', 'error', '-nostdin',
        '-progress', 'pipe:1', '-protocol_whitelist', 'file,pipe', '-i', str(source), '-vn', '-map', '0:a:0', '-t', '1201',
        '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '24k', '-y', str(destination),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        async with asyncio.timeout(120):
            output, _ = await process.communicate()
            code = process.returncode
        if code or not destination.exists(): raise HTTPException(422, '无法读取音轨，请检查文件是否损坏或包含音频')
        # Constant bitrate + headers: reject rather than silently truncate >20 minutes.
        duration = [int(line.split('=')[1]) for line in output.decode().splitlines() if line.startswith('out_time_us=') and line.split('=')[1].isdigit()]
        if not duration or max(duration) > 1_200_000_000 or destination.stat().st_size > 5 * 1024 * 1024: raise HTTPException(413, '仅支持 20 分钟以内的音视频，请先拆分文件')
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()


def timestamp(ms):
    ms = max(0, int(ms))
    hours, ms = divmod(ms, 3600000); minutes, ms = divmod(ms, 60000); seconds, ms = divmod(ms, 1000)
    return f'{hours:02}:{minutes:02}:{seconds:02},{ms:03}'


async def process_job(identity, folder, source_language, target):
    try:
        async with asyncio.timeout(1800):
            await update_job(identity, state='preparing', progress=5)
            audio = folder / 'audio.mp3'
            await transcode(folder / 'input', audio)
            content = await asyncio.to_thread(audio.read_bytes)
            await update_job(identity, state='recognizing', progress=15)
            result = await tencent_tools.call('asr', 'CreateRecTask', {'EngineModelType': f'16k_{source_language}',
                'ChannelNum': 1, 'ResTextFormat': 1, 'SourceType': 1,
                'Data': base64.b64encode(content).decode(), 'DataLen': len(content)})
            task_id = result['Data']['TaskId']
            await update_job(identity, upstream_task_id=task_id)
            while True:
                await asyncio.sleep(3)
                data = (await tencent_tools.call('asr', 'DescribeTaskStatus', {'TaskId': task_id}))['Data']
                if data['Status'] == 3: raise HTTPException(502, '音频识别失败，请检查音轨或重新提交')
                if data['Status'] == 2: break
            rows = data.get('ResultDetail') or []
            segments = []
            for row in rows:
                text = str(row.get('FinalSentence', '')).strip()
                start, end = int(row.get('StartMs', 0)), int(row.get('EndMs', 0))
                if text and 0 <= start < end: segments.append({'source_text': text, 'start_ms': start, 'end_ms': end})
            segments.sort(key=lambda segment: (segment['start_ms'], segment['end_ms']))
            if not segments: raise HTTPException(422, '音轨中没有可识别的完整语句')
            if len(segments) > 600 or sum(len(s['source_text']) for s in segments) > 40000:
                raise HTTPException(413, '识别内容过多，请拆分音频后重试')
            await update_job(identity, state='translating', progress=45, segments=segments,
                             source_text='\n'.join(s['source_text'] for s in segments))
            for index, segment in enumerate(segments):
                translated = ''
                async for delta in runtime.manager.translator.stream({**segment, 'source_language': source_language,
                        'target_language': target}, [], [], 2048):
                    translated += delta
                    if len(translated) > 16000: raise HTTPException(502, '单句翻译超出限制，请重试')
                if not translated.strip(): raise HTTPException(502, '翻译服务返回空内容，请重新选择文件重试')
                segment['translation_text'] = translated
                await update_job(identity, progress=45 + round(50 * (index + 1) / len(segments)), segments=segments)
            output = '\n\n'.join(f"{i}\n{timestamp(s['start_ms'])} --> {timestamp(s['end_ms'])}\n{s['source_text']}\n{s['translation_text']}" for i, s in enumerate(segments, 1))
            await update_job(identity, state='done', progress=100, output_text=output)
    except asyncio.CancelledError:
        await update_job(identity, state='cancelled', message='处理已停止；已提交的云端识别可能仍产生用量。重新选择文件可重试。')
        raise
    except Exception as exc:
        await update_job(identity, state='error', message=exc.detail if isinstance(exc, HTTPException) else '处理未完成，请重新选择文件重试')
    finally:
        import shutil
        await asyncio.to_thread(shutil.rmtree, folder, True)
        _tasks.pop(identity, None)


@router.post('/media')
async def submit(file: UploadFile, source_language: str = Form('zh'), target_language: str = Form('en'),
                 email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if source_language not in ('zh', 'en') or target_language not in LANGUAGES:
        raise HTTPException(400, '音视频识别目前支持中文与英语，请选择有效的译文语言')
    if not runtime.manager.translator.ready: raise HTTPException(503, '翻译服务尚未配置')
    if email in _admitting or any(entry[0] == email for entry in _tasks.values()) or len(_admitting) + len(_tasks) >= 2:
        raise HTTPException(429, '音视频任务正在处理，请完成或取消后再试')
    if Path(file.filename or '').suffix.lower() not in {'.wav', '.mp3', '.mp4', '.m4a', '.aac', '.flac', '.ogg', '.webm', '.mov'}:
        raise HTTPException(400, '请选择常见格式的音频或视频文件')
    _admitting.add(email)
    folder = None
    try:
        content = await read_limited(file, 100 * 1024 * 1024)
        user = await owner_user(db, email)
        row = TextRecord(user_id=user.id, title=Path((file.filename or '音视频').replace('\\', '/')).name[:180], operation='media',
            source_language=source_language, target_language=target_language, source_text='', output_text='',
            details={'state': 'queued', 'progress': 0})
        JOB_ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
        folder = Path(tempfile.mkdtemp(prefix='job-', dir=JOB_ROOT))
        await asyncio.to_thread((folder / 'input').write_bytes, content)
        db.add(row); await db.commit(); await db.refresh(row)
        result = text_record(row)
        task = asyncio.create_task(process_job(row.id, folder, source_language, target_language))
        _tasks[row.id] = (email, task)
        folder = None
        return result
    finally:
        _admitting.discard(email)
        await file.close()
        if folder:
            import shutil
            await asyncio.to_thread(shutil.rmtree, folder, True)


@router.get('/media')
async def jobs(offset: int = Query(0, ge=0), compact: bool = False,
               email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    rows = (await db.scalars(select(TextRecord).where(TextRecord.user_id == user.id, TextRecord.operation == 'media')
                .order_by(TextRecord.created_at.desc(), TextRecord.id).offset(offset).limit(31))).all()
    items = []
    for row in rows[:30]:
        item = text_record(row)
        if compact:
            item.pop('source_text'); item.pop('output_text')
            item['details'] = {key: value for key, value in row.details.items() if key in ('state', 'progress', 'message')}
        items.append(item)
    return {'items': items, 'has_more': len(rows) > 30}


@router.get('/media/{identity}')
async def detail(identity: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    return text_record(await owned_job(db, identity, email))


@router.post('/media/{identity}/cancel')
async def cancel(identity: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    row = await owned_job(db, identity, email)
    if identity in _tasks:
        _tasks[identity][1].cancel()
        await asyncio.gather(_tasks[identity][1], return_exceptions=True)
    elif row.details.get('state') not in ('done', 'error', 'cancelled'):
        row.details = {**row.details, 'state': 'cancelled'}; await db.commit()
    return {'ok': True}


async def recover():
    import shutil
    if JOB_ROOT.exists():
        for folder in JOB_ROOT.glob('job-*'):
            if folder.is_dir(): await asyncio.to_thread(shutil.rmtree, folder, True)
    async with runtime.manager.repo.factory() as db:
        rows = (await db.scalars(select(TextRecord).where(TextRecord.operation == 'media'))).all()
        for row in rows:
            if row.details.get('state') not in ('done', 'error', 'cancelled'):
                row.details = {**row.details, 'state': 'error', 'message': '服务重启中断了任务，请重新选择文件；云端已提交的识别可能仍产生用量。'}
        await db.commit()


async def close():
    tasks = [entry[1] for entry in list(_tasks.values())]
    for task in tasks: task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


@router.delete('/media/{identity}')
async def remove(identity: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    row = await owned_job(db, identity, email)
    if identity in _tasks or row.details.get('state') not in ('done', 'error', 'cancelled'):
        raise HTTPException(409, '请先停止正在处理的任务')
    await db.delete(row)
    await db.commit()
    return {'ok': True}
