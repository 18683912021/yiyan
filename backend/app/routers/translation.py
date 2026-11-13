"""Authenticated translation REST and WebSocket contracts (translation.v1)."""

import asyncio
import base64
import contextlib
import json
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import Response
from pydantic import ValidationError
from sqlalchemy import and_, delete, exists, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models.translation import SegmentRevision, Glossary, GlossaryEntry, TranslationPreference, TranslationSegment, TranslationSession
from app.models.translation_schemas import ClientHello, CreateTranslationSession, EntryInput, GlossaryInput, PreferenceInput, SessionCommand, SessionPatch
from app.routers.auth import get_current_user
from app.services import translation_session as runtime
from app.services.audio_service import ProtocolError
from app.services.auth_service import verify_token
from app.services.translation_asr import ASRError
from app.services.translation_config import provider_config
from app.services.translation_repository import glossary_dict, owned_glossary, owned_session, owner_user, segment_dict, session_dict
from app.services.translation_service import TranslationError
from app.services.translation_provider import speech_languages, provider_name
from app.services.languages import LANGUAGES, LABELS


router = APIRouter()


def encode_cursor(values):
    return base64.urlsafe_b64encode(json.dumps(values).encode()).decode()


def decode_cursor(cursor):
    try:
        if len(cursor) > 300:
            raise ValueError()
        values = json.loads(base64.urlsafe_b64decode(cursor))
        if not isinstance(values, list) or len(values) != 2 or not isinstance(values[1], str):
            raise ValueError()
        return values
    except Exception as exc:
        raise HTTPException(400, "无效分页游标") from exc


def utc_date(value):
    from datetime import timezone
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed.astimezone(timezone.utc).replace(tzinfo=None) if parsed.tzinfo else parsed


@router.get("/translation/capabilities")
async def capabilities(email: str = Depends(get_current_user)):
    settings = runtime.manager.settings
    return {
        "protocol": "translation.v1", "languages": speech_languages(), "text_languages": list(LANGUAGES),
        "language_labels": LABELS, "asr_provider": provider_name(), "sources": ["mic", "system"],
        "source_modes": ["mic", "system", "both"], "audio_format": {"sample_rate": 16000, "channels": 1, "encoding": "pcm_s16le"},
        "configured": runtime.manager.configuration(),
        "srt_enabled": settings.srt_verified, "record_audio": False,
        "limits": {"max_duration_seconds": settings.max_duration_seconds, "max_segments": settings.max_segments,
                   "max_sessions_per_user": settings.max_sessions_per_user},
    }


@router.post("/translation/preflight")
async def preflight(force: bool = False, email: str = Depends(get_current_user)):
    return await runtime.manager.preflight.run(force=force)


@router.post("/translation/sessions")
async def create_session(body: CreateTranslationSession, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    command = body.client_request_id or str(uuid.uuid4())
    existing = (await db.execute(select(TranslationSession).where(
        TranslationSession.user_id == user.id, TranslationSession.command_id == command,
    ))).scalar_one_or_none()
    if existing:
        return await session_dict(db, existing)
    runtime.manager.require_configuration()
    if any(t.source_language not in speech_languages() for t in body.tracks):
        raise HTTPException(400, "所选源语言尚未开放语音识别，请选择可用语言")
    snapshot = []
    if body.glossary_id:
        glossary = await owned_glossary(db, body.glossary_id, user.id)
        data = await glossary_dict(db, glossary)
        snapshot = [{**entry, "glossary_id": str(glossary.id), "glossary_version": glossary.version} for entry in data["entries"]]
    row = TranslationSession(user_id=user.id, command_id=command, title=body.title,
        mode="both" if len(body.tracks) == 2 else body.tracks[0].source,
        tracks=[t.model_dump() for t in body.tracks], glossary_snapshot=snapshot, provider_snapshot=provider_config())
    db.add(row)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        row = (await db.execute(select(TranslationSession).where(TranslationSession.user_id == user.id, TranslationSession.command_id == command))).scalar_one()
    await db.refresh(row)
    return await session_dict(db, row)


@router.get("/translation/sessions")
async def list_sessions(q: str = Query(default="", max_length=200), date_from: str | None = None, date_to: str | None = None,
                        source_language: str | None = None, target_language: str | None = None,
                        limit: int = Query(default=30, ge=1, le=100), cursor: str | None = None,
                        email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    filters = [TranslationSession.user_id == user.id]
    if q:
        text = "%" + q.replace("%", "\\%").replace("_", "\\_") + "%"
        filters.append(or_(TranslationSession.title.ilike(text, escape="\\"), exists(select(TranslationSegment.id).where(
            TranslationSegment.session_id == TranslationSession.id,
            or_(TranslationSegment.source_text.ilike(text, escape="\\"), TranslationSegment.translation_text.ilike(text, escape="\\")),
        ))))
    try:
        if date_from:
            filters.append(TranslationSession.created_at >= utc_date(date_from))
        if date_to:
            end = utc_date(date_to)
            if len(date_to) == 10:
                from datetime import timedelta
                end += timedelta(days=1)
            filters.append(TranslationSession.created_at < end)
        if cursor:
            stamp, uid = decode_cursor(cursor)
            stamp, uid = datetime.fromisoformat(stamp), uuid.UUID(uid)
            filters.append(or_(TranslationSession.created_at < stamp, and_(TranslationSession.created_at == stamp, TranslationSession.id < uid)))
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, "日期或分页参数无效") from exc
    for name, language in (("source_language", source_language), ("target_language", target_language)):
        if language is not None:
            if language not in LANGUAGES:
                raise HTTPException(400, "不支持的语言")
            # Config JSON contains at most two tracks. Cast is portable across
            # SQLite/Postgres; compact serialization differs in whitespace.
            from sqlalchemy import String, cast
            compact = cast(TranslationSession.tracks, String)
            filters.append(or_(compact.like(f'%"{name}": "{language}"%'), compact.like(f'%"{name}":"{language}"%')))
    # Both supported directions have different languages. Matching each JSON
    # field independently must not combine two different tracks into en -> en.
    if source_language and source_language == target_language:
        filters.append(False)
    rows = (await db.execute(select(TranslationSession).where(*filters).order_by(
        TranslationSession.created_at.desc(), TranslationSession.id.desc()).limit(limit + 1))).scalars().all()
    selected = rows[:limit]
    return {"items": [await session_dict(db, row) for row in selected],
            "next_cursor": encode_cursor([selected[-1].created_at.isoformat(), str(selected[-1].id)]) if len(rows) > limit else None}


@router.get("/translation/sessions/{session_id}")
async def get_session(session_id: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    return await session_dict(db, await owned_session(db, session_id, user.id))


@router.patch("/translation/sessions/{session_id}")
async def patch_session(session_id: uuid.UUID, body: SessionPatch, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    row = await owned_session(db, session_id, user.id)
    row.title = body.title
    await db.commit()
    return await session_dict(db, row)


@router.get("/translation/sessions/{session_id}/segments")
async def segments(session_id: uuid.UUID, limit: int = Query(default=100, ge=1, le=200), cursor: str | None = None,
                   q: str = Query(default="", max_length=200), email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    await owned_session(db, session_id, user.id)
    filters = [TranslationSegment.session_id == session_id]
    if cursor:
        try:
            start, uid = decode_cursor(cursor)
            if type(start) is not int or not 0 <= start <= 2**63 - 1:
                raise ValueError()
            uid = uuid.UUID(uid)
            filters.append(or_(TranslationSegment.start_ms > start, and_(TranslationSegment.start_ms == start, TranslationSegment.id > uid)))
        except (ValueError, TypeError) as exc:
            raise HTTPException(400, "无效分页游标") from exc
    if q:
        text = "%" + q.replace("%", "\\%").replace("_", "\\_") + "%"
        filters.append(or_(TranslationSegment.source_text.ilike(text, escape="\\"), TranslationSegment.translation_text.ilike(text, escape="\\")))
    rows = (await db.execute(select(TranslationSegment).where(*filters).order_by(TranslationSegment.start_ms, TranslationSegment.id).limit(limit + 1))).scalars().all()
    selected = rows[:limit]
    return {"items": [segment_dict(row) for row in selected],
            "next_cursor": encode_cursor([selected[-1].start_ms, str(selected[-1].id)]) if len(rows) > limit else None}


@router.delete("/translation/sessions/{session_id}")
async def delete_session(session_id: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    # This deployment has one manager/worker. Claiming a retry or live context
    # and deleting its rows must share the same lock.
    async with runtime.manager.lock:
        row = await owned_session(db, session_id, user.id)
        if row.status not in runtime.TERMINAL | {"preparing"} or str(session_id) in runtime.manager.contexts:
            raise HTTPException(409, "请先结束活动会话")
        if await db.scalar(select(func.count(TranslationSegment.id)).where(TranslationSegment.session_id == session_id,
                                                                        TranslationSegment.translation_state.in_(["pending", "streaming"]))):
            raise HTTPException(409, "请等待重试任务结束")
        await db.execute(delete(SegmentRevision).where(SegmentRevision.segment_id.in_(select(TranslationSegment.id).where(TranslationSegment.session_id == session_id))))
        await db.execute(delete(TranslationSegment).where(TranslationSegment.session_id == session_id))
        await db.delete(row)
        await db.commit()
    return {"ok": True}


@router.post("/translation/sessions/{session_id}/segments/{segment_id}/retry")
async def retry_segment(session_id: uuid.UUID, segment_id: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    async with runtime.manager.lock:
        row = await owned_session(db, session_id, user.id)
        if row.status == "draining":
            raise HTTPException(409, "会话正在结束，请稍后重试")
        if not runtime.manager.translator.ready:
            raise HTTPException(503, "翻译模型未配置，请在后端完成配置后重试")
        segment = await runtime.manager.repo.retry(session_id, segment_id)
        await runtime.manager.retry(row, segment)
    return {"segment_id": str(segment_id), "translation_revision": segment["translation_revision"], "status": "pending"}


def srt_time(ms):
    h, remainder = divmod(int(ms), 3600000)
    m, remainder = divmod(remainder, 60000)
    s, milli = divmod(remainder, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{milli:03d}"


@router.get("/translation/sessions/{session_id}/export")
async def export_session(session_id: uuid.UUID, format: str = "txt", content: str = "bilingual", source: str | None = None,
                         email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    row = await owned_session(db, session_id, user.id)
    if format not in {"txt", "srt"} or content not in {"source", "target", "bilingual"} or source not in {None, "mic", "system"}:
        raise HTTPException(400, "导出参数无效")
    if source and source not in {track["source"] for track in row.tracks}:
        raise HTTPException(400, "会话中没有该音轨")
    if format == "srt" and len(row.tracks) > 1 and not source:
        raise HTTPException(400, "SRT 导出请选择一个音轨")
    filters = [TranslationSegment.session_id == session_id]
    if source:
        filters.append(TranslationSegment.source == source)
    items = (await db.execute(select(TranslationSegment).where(*filters).order_by(TranslationSegment.start_ms, TranslationSegment.segment_seq))).scalars().all()
    if format == "srt":
        if not runtime.manager.settings.srt_verified:
            raise HTTPException(409, "当前部署的字幕时间轴尚未通过验证，仅支持 TXT")
        if not items or any(s.time_precision != "provider" or s.asr_state != "final" or s.end_ms is None or s.end_ms <= s.start_ms for s in items):
            raise HTTPException(409, "字幕时间戳不完整，仅支持 TXT")
        if content != "source" and any(s.translation_state != "done" for s in items):
            raise HTTPException(409, "译文尚未全部完成，请先重试失败段或导出原文")
    lines = []
    if format == "txt":
        lines = [row.title, f"状态: {row.status}", ""]
    for i, segment in enumerate(items, 1):
        texts = []
        if content in {"source", "bilingual"}:
            texts.append(segment.source_text)
        if content in {"target", "bilingual"}:
            texts.append(segment.translation_text if segment.translation_state == "done" else f"[翻译未完成: {segment.error_code or segment.translation_state}]")
        if format == "srt":
            lines.extend([str(i), f"{srt_time(segment.start_ms)} --> {srt_time(segment.end_ms)}", *texts, ""])
        else:
            lines.extend([f"[{srt_time(segment.start_ms)}] {segment.source} · {segment.source_language} → {segment.target_language}", *texts, ""])
    return Response("\n".join(lines), media_type="text/plain; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="translation-{session_id}.{format}"'})


@router.get("/glossaries")
async def list_glossaries(email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    rows = (await db.execute(select(Glossary).where(Glossary.user_id == user.id).order_by(Glossary.created_at))).scalars().all()
    return {"items": [await glossary_dict(db, row) for row in rows]}


@router.post("/glossaries")
async def create_glossary(body: GlossaryInput, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    if await db.scalar(select(func.count(Glossary.id)).where(Glossary.user_id == user.id)) >= 50:
        raise HTTPException(429, "术语表最多 50 个")
    row = Glossary(user_id=user.id, name=body.name)
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return await glossary_dict(db, row)


@router.get("/glossaries/{glossary_id}")
async def get_glossary(glossary_id: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    return await glossary_dict(db, await owned_glossary(db, glossary_id, user.id))


@router.patch("/glossaries/{glossary_id}")
async def patch_glossary(glossary_id: uuid.UUID, body: GlossaryInput, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    row = await owned_glossary(db, glossary_id, user.id)
    row.name, row.version = body.name, row.version + 1
    await db.commit()
    return await glossary_dict(db, row)


@router.delete("/glossaries/{glossary_id}")
async def delete_glossary(glossary_id: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    row = await owned_glossary(db, glossary_id, user.id)
    await db.execute(delete(GlossaryEntry).where(GlossaryEntry.glossary_id == row.id))
    await db.delete(row)
    await db.commit()
    return {"ok": True}


@router.post("/glossaries/{glossary_id}/entries")
async def add_entry(glossary_id: uuid.UUID, body: EntryInput, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    row = await owned_glossary(db, glossary_id, user.id)
    if await db.scalar(select(func.count(GlossaryEntry.id)).where(GlossaryEntry.glossary_id == row.id)) >= 500:
        raise HTTPException(429, "每个术语表最多 500 条")
    entry = GlossaryEntry(glossary_id=row.id, **body.model_dump())
    db.add(entry)
    row.version += 1
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "该语言对中的源词已存在") from exc
    return await glossary_dict(db, row)


@router.patch("/glossaries/{glossary_id}/entries/{entry_id}")
async def patch_entry(glossary_id: uuid.UUID, entry_id: uuid.UUID, body: EntryInput,
                      email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    row = await owned_glossary(db, glossary_id, user.id)
    entry = (await db.execute(select(GlossaryEntry).where(GlossaryEntry.id == entry_id, GlossaryEntry.glossary_id == row.id))).scalar_one_or_none()
    if not entry:
        raise HTTPException(404, "术语不存在")
    for key, value in body.model_dump().items():
        setattr(entry, key, value)
    row.version += 1
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "该语言对中的源词已存在") from exc
    return await glossary_dict(db, row)


@router.delete("/glossaries/{glossary_id}/entries/{entry_id}")
async def delete_entry(glossary_id: uuid.UUID, entry_id: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    row = await owned_glossary(db, glossary_id, user.id)
    entry = (await db.execute(select(GlossaryEntry).where(GlossaryEntry.id == entry_id, GlossaryEntry.glossary_id == row.id))).scalar_one_or_none()
    if not entry:
        raise HTTPException(404, "术语不存在")
    await db.delete(entry)
    row.version += 1
    await db.commit()
    return await glossary_dict(db, row)


@router.get("/translation/preferences")
async def preferences(email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    row = await db.get(TranslationPreference, user.id)
    result = dict(row.preferences) if row else {"tracks": [{"source": "system", "source_language": "en", "target_language": "zh"}], "glossary_id": None}
    if result.get("glossary_id"):
        glossary = await db.get(Glossary, uuid.UUID(result["glossary_id"]))
        if not glossary or glossary.user_id != user.id:
            result["glossary_id"] = None
    return result


@router.patch("/translation/preferences")
async def patch_preferences(body: PreferenceInput, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    if body.glossary_id:
        await owned_glossary(db, body.glossary_id, user.id)
    row = await db.get(TranslationPreference, user.id)
    if row is None:
        row = TranslationPreference(user_id=user.id)
        db.add(row)
    row.preferences = body.model_dump(mode="json")
    await db.commit()
    return row.preferences


@router.websocket("/ws/translation/stream")
async def translation_stream(ws: WebSocket):
    token = ws.headers.get("authorization", "").removeprefix("Bearer ").strip()
    async with runtime.manager.repo.factory() as db:
        email = await verify_token(db, token) if token else None
        if not email:
            await ws.close(code=4401)
            return
        user = await owner_user(db, email)
        user_id = user.id
    await ws.accept()
    ctx = None
    try:
        initial = await asyncio.wait_for(ws.receive(), 10)
        if initial["type"] == "websocket.disconnect":
            return
        first = initial.get("text")
        if not isinstance(first, str) or len(first) > 8192:
            raise ValueError("控制消息过大")
        ClientHello.model_validate_json(first)
        await ws.send_json({"type": "ready", "protocol": "translation.v1"})
        while True:
            # Quiet system audio and a user pause are valid, potentially long states.
            # Active sessions already have a duration watchdog; WebSocket ping/pong
            # is handled by ASGI and is not returned as an application message here.
            message = await asyncio.wait_for(ws.receive(), 30 if ctx is None or ctx.status == "preparing" else None)
            if message["type"] == "websocket.disconnect":
                break
            try:
                if message.get("bytes") is not None:
                    if ctx is None:
                        raise ProtocolError("SESSION_REQUIRED", "请先启动会话")
                    await ctx.feed(message["bytes"])
                    continue
                raw = message.get("text", "")
                if len(raw) > 8192:
                    raise ProtocolError("CONTROL_LIMIT", "控制消息过大")
                command = SessionCommand.model_validate_json(raw)
                if ctx is not None and str(command.session_id) != ctx.id:
                    raise ProtocolError("SESSION_MISMATCH", "当前连接不能切换会话")
                if ctx is None:
                    ctx = await runtime.manager.acquire(command.session_id, user_id, ws, allow_terminal=command.type == "session.stop")
                await ctx.command(command)
                if command.type == "session.stop":
                    break
            except (ProtocolError, ValidationError, HTTPException, ASRError, TranslationError, ValueError) as exc:
                code = getattr(exc, "code", None) or (f"HTTP_{exc.status_code}" if isinstance(exc, HTTPException) else "INVALID_CONTROL")
                detail = exc.detail if isinstance(exc, HTTPException) else "请求无效或上游暂不可用，请检查配置后重试"
                if ctx:
                    await ctx.emit("session.error", code=code, message=detail, retryable=True)
                else:
                    await ws.send_json({"type": "session.error", "code": code, "message": detail, "retryable": True})
    except (WebSocketDisconnect, asyncio.TimeoutError):
        pass
    except (ValidationError, ValueError):
        with contextlib.suppress(Exception):
            await ws.send_json({"type": "session.error", "code": "INVALID_HANDSHAKE", "message": "需要 translation.v1 握手"})
    finally:
        if ctx:
            with contextlib.suppress(Exception):
                # ASGI may cancel the receive coroutine when the peer disappears.
                # Lease release and ASR tail cleanup still have to finish.
                await asyncio.shield(ctx.detach())
        with contextlib.suppress(Exception):
            await ws.close()
