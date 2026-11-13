"""翻译业务数据模型：会话、字幕段、术语表、偏好、记录与收藏。"""

import uuid
from datetime import datetime, timezone

from sqlalchemy import JSON, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


class TranslationSession(Base):
    __tablename__ = "translation_sessions"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    command_id: Mapped[str] = mapped_column(String(100))
    title: Mapped[str] = mapped_column(String(200), default="翻译会话")
    mode: Mapped[str] = mapped_column(String(20))
    tracks: Mapped[list] = mapped_column(JSON)
    glossary_snapshot: Mapped[list] = mapped_column(JSON, default=list)
    provider_snapshot: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(30), default="preparing")
    started_at: Mapped[float | None] = mapped_column(Float, nullable=True)
    ended_at: Mapped[float | None] = mapped_column(Float, nullable=True)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    active_duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    intervals: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)
    __table_args__ = (
        UniqueConstraint("user_id", "command_id", name="uq_translation_session_command"),
        Index("ix_translation_session_user_created", "user_id", "created_at"),
    )


class TranslationSegment(Base):
    __tablename__ = "translation_segments"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("translation_sessions.id", ondelete="CASCADE"), index=True)
    source: Mapped[str] = mapped_column(String(10))
    segment_seq: Mapped[int] = mapped_column(Integer)
    start_ms: Mapped[int] = mapped_column(Integer)
    end_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    time_precision: Mapped[str] = mapped_column(String(20), default="estimated")
    source_language: Mapped[str] = mapped_column(String(10))
    target_language: Mapped[str] = mapped_column(String(10))
    source_text: Mapped[str] = mapped_column(Text)
    source_revision: Mapped[int] = mapped_column(Integer, default=1)
    translation_text: Mapped[str] = mapped_column(Text, default="")
    translation_revision: Mapped[int] = mapped_column(Integer, default=0)
    request_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    asr_state: Mapped[str] = mapped_column(String(20), default="final")
    translation_state: Mapped[str] = mapped_column(String(20), default="pending")
    error_code: Mapped[str | None] = mapped_column(String(100), nullable=True)
    can_retry: Mapped[bool] = mapped_column(default=False)
    model_latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    terms_used: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    __table_args__ = (
        UniqueConstraint("session_id", "source", "segment_seq", name="uq_translation_segment_sequence"),
        Index("ix_translation_segment_time", "session_id", "start_ms", "id"),
    )


class Glossary(Base):
    __tablename__ = "translation_glossaries"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


class GlossaryEntry(Base):
    __tablename__ = "translation_glossary_entries"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    glossary_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("translation_glossaries.id", ondelete="CASCADE"), index=True)
    source_language: Mapped[str] = mapped_column(String(10))
    target_language: Mapped[str] = mapped_column(String(10))
    source_term: Mapped[str] = mapped_column(String(200))
    target_term: Mapped[str] = mapped_column(String(200))
    note: Mapped[str] = mapped_column(String(500), default="")
    __table_args__ = (UniqueConstraint("glossary_id", "source_language", "target_language", "source_term", name="uq_translation_glossary_term"),)


class TranslationPreference(Base):
    __tablename__ = "translation_preferences"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    preferences: Mapped[dict] = mapped_column(JSON, default=dict)


class TextRecord(Base):
    __tablename__ = "translation_text_records"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    operation: Mapped[str] = mapped_column(String(20))
    source_language: Mapped[str] = mapped_column(String(10))
    target_language: Mapped[str] = mapped_column(String(10))
    source_text: Mapped[str] = mapped_column(Text)
    output_text: Mapped[str] = mapped_column(Text)
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class SavedPhrase(Base):
    __tablename__ = "translation_saved_phrases"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    source_text: Mapped[str] = mapped_column(Text)
    translation_text: Mapped[str] = mapped_column(Text)
    source_language: Mapped[str] = mapped_column(String(10))
    target_language: Mapped[str] = mapped_column(String(10))
    note: Mapped[str] = mapped_column(Text, default="")
    session_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    segment_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class SegmentRevision(Base):
    __tablename__ = "translation_segment_revisions"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    segment_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("translation_segments.id", ondelete="CASCADE"), index=True)
    source_text: Mapped[str] = mapped_column(Text)
    translation_text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
