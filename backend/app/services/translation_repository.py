"""Short database transactions; audio/network awaits never hold a DB session."""

import uuid
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import delete, func, select, update

from app.db import async_session
from app.models.db_models import User
from app.models.translation import Glossary, GlossaryEntry, TranslationSegment, TranslationSession
from app.services.translation_config import TranslationSettings


def iso(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        value = datetime.fromtimestamp(value, timezone.utc)
    return value.replace(tzinfo=timezone.utc).isoformat().replace("+00:00", "Z")


def segment_dict(row: TranslationSegment):
    return {
        "session_id": str(row.session_id), "segment_id": str(row.id),
        **{k: getattr(row, k) for k in (
            "source", "segment_seq", "start_ms", "end_ms", "time_precision", "source_language",
            "target_language", "source_text", "source_revision", "translation_text", "translation_revision",
            "request_id", "asr_state", "translation_state", "error_code", "can_retry",
        )},
    }


async def session_dict(db, row):
    count, errors, unsuitable = (await db.execute(select(
        func.count(TranslationSegment.id),
        func.count(TranslationSegment.id).filter(TranslationSegment.translation_state == "error"),
        func.count(TranslationSegment.id).filter(
            (TranslationSegment.time_precision != "provider") |
            (TranslationSegment.end_ms.is_(None)) |
            (TranslationSegment.end_ms <= TranslationSegment.start_ms) |
            (TranslationSegment.asr_state != "final") |
            (TranslationSegment.translation_state != "done")
        ),
    ).where(TranslationSegment.session_id == row.id))).one()
    return {
        "session_id": str(row.id), "title": row.title, "status": row.status,
        "tracks": row.tracks, "started_at": iso(row.started_at), "ended_at": iso(row.ended_at),
        "created_at": iso(row.created_at), "duration_ms": row.duration_ms,
        "active_duration_ms": row.active_duration_ms, "intervals": row.intervals,
        "segment_count": count, "error_count": errors,
        "srt_ready": bool(TranslationSettings.from_env().srt_verified and count and not unsuitable),
    }


async def owner_user(db, email):
    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if not user:
        raise HTTPException(401, "用户不存在")
    return user


async def owned_session(db, session_id, user_id):
    row = (await db.execute(select(TranslationSession).where(
        TranslationSession.id == session_id, TranslationSession.user_id == user_id,
    ))).scalar_one_or_none()
    if row is None:
        raise HTTPException(404, "翻译会话不存在")
    return row


async def owned_glossary(db, glossary_id, user_id):
    row = (await db.execute(select(Glossary).where(Glossary.id == glossary_id, Glossary.user_id == user_id))).scalar_one_or_none()
    if row is None:
        raise HTTPException(404, "术语表不存在")
    return row


async def glossary_dict(db, row):
    entries = (await db.execute(select(GlossaryEntry).where(GlossaryEntry.glossary_id == row.id).order_by(GlossaryEntry.source_term))).scalars().all()
    return {"id": str(row.id), "name": row.name, "version": row.version, "entries": [
        {"id": str(e.id), **{k: getattr(e, k) for k in ("source_language", "target_language", "source_term", "target_term", "note")}}
        for e in entries
    ]}


class TranslationRepository:
    def __init__(self, factory=None):
        self.factory = factory or async_session

    async def get_session(self, session_id):
        async with self.factory() as db:
            row = await db.get(TranslationSession, uuid.UUID(str(session_id)))
            if row is None:
                raise HTTPException(404, "翻译会话不存在")
            return row, await session_dict(db, row)

    async def update_session(self, session_id, **values):
        async with self.factory() as db:
            await db.execute(update(TranslationSession).where(TranslationSession.id == uuid.UUID(str(session_id))).values(**values))
            await db.commit()
        return (await self.get_session(session_id))[1]

    async def save_source(self, data):
        async with self.factory() as db:
            # Retry after an ambiguous commit must not duplicate this segment.
            if await db.get(TranslationSegment, uuid.UUID(data["segment_id"])) is not None:
                return
            row = TranslationSegment(
                id=uuid.UUID(data["segment_id"]), session_id=uuid.UUID(data["session_id"]),
                **{k: data[k] for k in (
                    "source", "segment_seq", "start_ms", "end_ms", "time_precision", "source_language", "target_language",
                    "source_text", "source_revision", "translation_text", "translation_revision", "request_id", "asr_state", "translation_state",
                )},
                error_code=data.get("error_code"), can_retry=data.get("can_retry", False),
            )
            db.add(row)
            await db.commit()

    async def update_segment(self, data, **extra):
        async with self.factory() as db:
            result = await db.execute(update(TranslationSegment).where(
                TranslationSegment.id == uuid.UUID(data["segment_id"]),
                TranslationSegment.source_revision == data["source_revision"],
                TranslationSegment.translation_revision == data["translation_revision"],
                TranslationSegment.request_id == data["request_id"],
            ).values(
                translation_text=data["translation_text"], translation_state=data["translation_state"],
                error_code=data.get("error_code"), can_retry=data.get("can_retry", False), **extra,
            ))
            await db.commit()
            return bool(result.rowcount)

    async def segments(self, session_id, limit=200):
        async with self.factory() as db:
            rows = (await db.execute(select(TranslationSegment).where(
                TranslationSegment.session_id == uuid.UUID(str(session_id)),
            ).order_by(TranslationSegment.start_ms.desc(), TranslationSegment.id.desc()).limit(limit))).scalars().all()
            return [segment_dict(row) for row in reversed(rows)]

    async def retry(self, session_id, segment_id, expected_revision=None):
        async with self.factory() as db:
            row = (await db.execute(select(TranslationSegment).where(
                TranslationSegment.id == segment_id, TranslationSegment.session_id == session_id,
            ))).scalar_one_or_none()
            if not row:
                raise HTTPException(404, "字幕段不存在")
            if expected_revision is not None and row.translation_revision != expected_revision:
                raise HTTPException(409, "字幕已有更新的翻译尝试")
            if row.asr_state != "final" or row.translation_state != "error":
                raise HTTPException(409, "仅能重试已定稿且翻译失败的字幕")
            revision = row.translation_revision
            values = {"translation_revision": revision + 1, "request_id": str(uuid.uuid4()),
                      "translation_state": "pending", "translation_text": "", "error_code": None, "can_retry": False}
            result = await db.execute(update(TranslationSegment).where(
                TranslationSegment.id == segment_id, TranslationSegment.translation_revision == revision,
                TranslationSegment.translation_state == "error",
            ).values(**values))
            if not result.rowcount:
                raise HTTPException(409, "该字幕已在重试")
            await db.commit()
            await db.refresh(row)
            return segment_dict(row)

    async def preceding_segments(self, segment, limit=4):
        async with self.factory() as db:
            rows = (await db.execute(select(TranslationSegment).where(
                TranslationSegment.session_id == uuid.UUID(segment["session_id"]),
                TranslationSegment.source == segment["source"],
                TranslationSegment.segment_seq < segment["segment_seq"],
                TranslationSegment.translation_state == "done",
            ).order_by(TranslationSegment.segment_seq.desc()).limit(limit))).scalars().all()
            return [segment_dict(row) for row in reversed(rows)]

    async def recover_after_restart(self):
        """A single-worker deployment owns all these ephemeral leases."""
        async with self.factory() as db:
            await db.execute(update(TranslationSession).where(TranslationSession.status.in_(
                ["live", "paused", "draining", "reconnecting"]
            )).values(status="interrupted"))
            await db.execute(update(TranslationSegment).where(TranslationSegment.translation_state.in_(
                ["pending", "streaming"]
            )).values(translation_state="error", error_code="SERVER_RESTARTED", can_retry=True))
            await db.commit()

    async def refresh_terminal_status(self, session_id):
        async with self.factory() as db:
            row = await db.get(TranslationSession, uuid.UUID(str(session_id)))
            if row and row.status in {"partial", "completed"}:
                unfinished = await db.scalar(select(func.count(TranslationSegment.id)).where(
                    TranslationSegment.session_id == row.id,
                    (TranslationSegment.translation_state != "done") | (TranslationSegment.asr_state != "final"),
                ))
                capture_failed = any(interval.get("type") == "asr_error" for interval in row.intervals)
                row.status = "partial" if unfinished or capture_failed else "completed"
                await db.commit()
