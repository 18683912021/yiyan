"""Authenticated text tools. Real-time translation has an independent capacity budget."""
import asyncio
import json
import re
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models.translation import SavedPhrase, SegmentRevision, TextRecord, TranslationSegment
from app.models.translation_schemas import Language
from app.routers.auth import get_current_user
from app.services import translation_session as runtime
from app.services.translation_repository import glossary_dict, iso, owned_glossary, owned_session, owner_user, segment_dict
from app.services.translation_service import TranslationError

router = APIRouter(prefix="/workspace")
_active: set[str] = set()


class TextInput(BaseModel):
    text: str = Field(default="", max_length=16000)
    source_language: Literal["auto", "zh", "en", "ja", "ko", "fr", "de", "es"] = "auto"
    target_language: Language = "zh"
    operation: Literal["translate", "natural", "formal", "concise", "explain", "summary", "terms"] = "translate"
    glossary_id: uuid.UUID | None = None
    session_id: uuid.UUID | None = None
    subtitle_format: Literal["srt", "vtt"] | None = None


def text_record(row):
    return {"id": str(row.id), **{key: getattr(row, key) for key in (
        "title", "operation", "source_language", "target_language", "source_text", "output_text", "details")},
        "created_at": iso(row.created_at)}


def event(kind, **data):
    return "data: " + json.dumps({"type": kind, **data}, ensure_ascii=False) + "\n\n"


def split_text(text, limit=2400):
    """Bound model output while preserving all source text in order."""
    parts = []
    while len(text) > limit:
        cut = max(text.rfind("\n", 0, limit), text.rfind("。", 0, limit), text.rfind(". ", 0, limit))
        cut = cut + 1 if cut > limit // 2 else limit
        parts.append(text[:cut])
        text = text[cut:]
    if text: parts.append(text)
    return parts


@router.post("/run")
async def run_text(body: TextInput, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    user_id = user.id
    if not runtime.manager.translator.ready:
        raise HTTPException(503, "翻译服务尚未配置")
    source = body.text.strip()
    details = {}
    if body.session_id:
        await owned_session(db, body.session_id, user_id)
        rows = (await db.execute(select(TranslationSegment).where(TranslationSegment.session_id == body.session_id,
            TranslationSegment.asr_state == "final").order_by(TranslationSegment.start_ms, TranslationSegment.id))).scalars().all()
        if body.operation == "terms" and body.source_language != "auto":
            rows = [row for row in rows if row.source_language == body.source_language]
        source = "\n".join(f"[{i}] {row.source_text}" for i, row in enumerate(rows, 1))
        details = {"session_id": str(body.session_id), "sources": [segment_dict(row) for row in rows]}
        if len(source) > 24000:
            raise HTTPException(413, "会话过长，请复制需要整理的段落到文字翻译；本次没有截断或提交内容")
    if not source:
        raise HTTPException(400, "请输入文字，或选择已有完整字幕的会话")
    if body.operation == "terms" and body.source_language == "auto":
        raise HTTPException(400, "提取术语前请选择源语言，便于正确保存术语方向")
    terms = []
    subtitle_blocks = None
    if body.subtitle_format:
        if body.session_id or body.operation != "translate":
            raise HTTPException(400, "字幕文件仅支持翻译操作")
        from app.services.subtitle_files import parse_subtitles
        subtitle_blocks = parse_subtitles(source, body.subtitle_format)
        details["subtitle_format"] = body.subtitle_format
    if body.glossary_id:
        glossary = await owned_glossary(db, body.glossary_id, user_id)
        terms = (await glossary_dict(db, glossary))["entries"]
        terms = [t for t in terms if t["target_language"] == body.target_language and
                 (body.source_language == "auto" or t["source_language"] == body.source_language)
                 and t["source_term"].casefold() in source.casefold()][:40]
    if email in _active or len(_active) >= 4:
        raise HTTPException(429, "已有文字任务正在处理，请完成或停止后再试")
    await db.rollback()  # do not hold a transaction across a model stream
    _active.add(email)

    async def stream():
        output = ""
        try:
            yield event("started")
            parts = ([text for _, text in subtitle_blocks] if subtitle_blocks is not None else
                     split_text(source) if body.operation in {"translate", "natural", "formal", "concise"} else [source])
            async with asyncio.timeout(600 if subtitle_blocks is not None else 180):
                for index, part in enumerate(parts):
                    if index:
                        output += "\n\n"
                        yield event("delta", text="\n\n")
                    if subtitle_blocks is not None:
                        prefix = subtitle_blocks[index][0] + ("\n" if part is not None else "")
                        output += prefix
                        yield event("delta", text=prefix)
                        if part is None:
                            continue
                    segment = {"source_text": part, "source_language": body.source_language,
                               "target_language": body.target_language, "operation": body.operation}
                    translated_part = ""
                    async for delta in runtime.manager.translator.stream(segment, [], terms, 4096):
                        translated_part += delta
                        output += delta
                        if len(output) > 80000:
                            raise TranslationError("TRANSLATION_OUTPUT_LIMIT", False)
                        yield event("delta", text=delta)
                    if not translated_part.strip():
                        raise TranslationError("TRANSLATION_INVALID_STREAM")
                    yield event("progress", completed=index + 1, total=len(parts))
            if body.operation == "terms":
                try:
                    candidates = json.loads(output)
                    if not isinstance(candidates, list): raise ValueError()
                    clean = []
                    for item in candidates[:15]:
                        if (isinstance(item, dict) and isinstance(item.get("source_term"), str)
                                and isinstance(item.get("target_term"), str)
                                and 0 < len(item["source_term"]) <= 200 and 0 < len(item["target_term"]) <= 200
                                and item["source_term"].casefold() in source.casefold()):
                            clean.append({"source_term": item["source_term"], "target_term": item["target_term"],
                                          "note": str(item.get("note", ""))[:500]})
                    details["terms"] = clean
                except (ValueError, TypeError):
                    raise TranslationError("TRANSLATION_INVALID_STREAM") from None
            if body.operation == "summary" and details.get("sources"):
                # Reject fabricated sentence references, preserving a verifiable link map.
                if any(int(n) < 1 or int(n) > len(details["sources"]) for n in re.findall(r"\[(\d+)\]", output)):
                    raise TranslationError("TRANSLATION_INVALID_STREAM")
            async with runtime.manager.repo.factory() as storage:
                row = TextRecord(user_id=user_id, title=source[:70], operation=body.operation,
                    source_language=body.source_language, target_language=body.target_language,
                    source_text=source, output_text=output, details=details)
                storage.add(row)
                await storage.commit()
                await storage.refresh(row)
                result = text_record(row)
            yield event("done", record=result)
        except asyncio.CancelledError:
            raise
        except (TranslationError, TimeoutError) as exc:
            yield event("error", code=getattr(exc, "code", "TRANSLATION_TIMEOUT"), message="处理未完成，已显示内容仅供暂存，请重试")
        except Exception:
            yield event("error", code="WORKSPACE_FAILED", message="处理或保存失败，请保留当前文字后重试")
        finally:
            _active.discard(email)
    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/records")
async def records(q: str = Query("", max_length=200), offset: int = Query(0, ge=0),
                  email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    query = select(TextRecord).where(TextRecord.user_id == user.id, TextRecord.operation != "media")
    if q:
        pattern = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        query = query.where(or_(TextRecord.source_text.ilike(pattern, escape="\\"), TextRecord.output_text.ilike(pattern, escape="\\")))
    rows = (await db.execute(query.order_by(TextRecord.created_at.desc(), TextRecord.id).offset(offset).limit(31))).scalars().all()
    return {"items": [text_record(row) for row in rows[:30]], "has_more": len(rows) > 30}


@router.delete("/records/{identity}")
async def remove_record(identity: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    await db.execute(delete(TextRecord).where(TextRecord.id == identity, TextRecord.user_id == user.id, TextRecord.operation != "media"))
    await db.commit()
    return {"ok": True}


class PhraseInput(BaseModel):
    source_text: str = Field(min_length=1, max_length=16000)
    translation_text: str = Field(default="", max_length=32000)
    source_language: str = Field(default="auto", max_length=10)
    target_language: Language = "zh"
    note: str = Field(default="", max_length=2000)
    session_id: uuid.UUID | None = None
    segment_id: uuid.UUID | None = None


def phrase_dict(row):
    return {"id": str(row.id), **{k: getattr(row, k) for k in ("source_text", "translation_text", "source_language", "target_language", "note", "session_id", "segment_id")}, "created_at": iso(row.created_at)}


@router.get("/phrases")
async def phrases(q: str = Query("", max_length=200), offset: int = Query(0, ge=0), email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    query = select(SavedPhrase).where(SavedPhrase.user_id == user.id)
    if q:
        pattern = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        query = query.where(or_(*(getattr(SavedPhrase, field).ilike(pattern, escape="\\") for field in ("source_text", "translation_text", "note"))))
    rows = (await db.execute(query.order_by(SavedPhrase.created_at.desc()).offset(offset).limit(51))).scalars().all()
    return {"items": [phrase_dict(row) for row in rows[:50]], "has_more": len(rows) > 50}


@router.post("/phrases")
async def save_phrase(body: PhraseInput, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    if body.session_id:
        await owned_session(db, body.session_id, user.id)
    if body.segment_id:
        row = await db.get(TranslationSegment, body.segment_id)
        if not row or row.session_id != body.session_id: raise HTTPException(404, "字幕不存在")
    values = body.model_dump()
    values.update(session_id=str(body.session_id) if body.session_id else None, segment_id=str(body.segment_id) if body.segment_id else None)
    row = SavedPhrase(user_id=user.id, **values)
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return phrase_dict(row)


class NoteInput(BaseModel):
    note: str = Field(max_length=2000)


@router.patch("/phrases/{identity}")
async def update_phrase(identity: uuid.UUID, body: NoteInput, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    row = (await db.execute(select(SavedPhrase).where(SavedPhrase.id == identity, SavedPhrase.user_id == user.id))).scalar_one_or_none()
    if not row: raise HTTPException(404, "收藏不存在")
    row.note = body.note
    await db.commit()
    return phrase_dict(row)


@router.delete("/phrases/{identity}")
async def delete_phrase(identity: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    await db.execute(delete(SavedPhrase).where(SavedPhrase.id == identity, SavedPhrase.user_id == user.id))
    await db.commit()
    return {"ok": True}


class RevisionInput(BaseModel):
    source_text: str = Field(min_length=1, max_length=12000)
    translation_text: str = Field(min_length=1, max_length=24000)
    source_revision: int = Field(ge=1)


@router.get("/segments/{identity}/revisions")
async def revisions(identity: uuid.UUID, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    segment = await db.get(TranslationSegment, identity)
    if not segment: raise HTTPException(404, "字幕不存在")
    await owned_session(db, segment.session_id, user.id)
    rows = (await db.execute(select(SegmentRevision).where(SegmentRevision.segment_id == identity).order_by(SegmentRevision.created_at))).scalars().all()
    return {"items": [{"source_text": r.source_text, "translation_text": r.translation_text, "created_at": iso(r.created_at)} for r in rows]}


@router.patch("/segments/{identity}")
async def revise(identity: uuid.UUID, body: RevisionInput, email=Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    user = await owner_user(db, email)
    async with runtime.manager.lock:
        segment = await db.get(TranslationSegment, identity)
        if not segment: raise HTTPException(404, "字幕不存在")
        session = await owned_session(db, segment.session_id, user.id)
        if session.status not in runtime.TERMINAL or segment.translation_state in {"pending", "streaming"}:
            raise HTTPException(409, "请等待会话和当前翻译结束后再修订")
        old = SegmentRevision(segment_id=identity, source_text=segment.source_text, translation_text=segment.translation_text)
        result = await db.execute(update(TranslationSegment).where(TranslationSegment.id == identity,
            TranslationSegment.source_revision == body.source_revision).values(source_text=body.source_text,
            translation_text=body.translation_text, source_revision=body.source_revision + 1,
            translation_revision=segment.translation_revision + 1, asr_state="final", translation_state="done", error_code=None, can_retry=False))
        if not result.rowcount: raise HTTPException(409, "此段内容已更新，请刷新后再保存")
        db.add(old)
        await db.commit()
        await db.refresh(segment)
        return segment_dict(segment)
