"""Add translation resources without modifying the legacy schema."""
from alembic import op
import sqlalchemy as sa

revision = "0002_translation"
down_revision = "0001_legacy_baseline"
branch_labels = depends_on = None


def upgrade():
    op.create_table("translation_sessions",
        sa.Column("id", sa.Uuid(), primary_key=True), sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("command_id", sa.String(100), nullable=False), sa.Column("title", sa.String(200), nullable=False),
        sa.Column("mode", sa.String(20), nullable=False), sa.Column("tracks", sa.JSON(), nullable=False),
        sa.Column("glossary_snapshot", sa.JSON(), nullable=False), sa.Column("provider_snapshot", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(30), nullable=False), sa.Column("started_at", sa.Float()), sa.Column("ended_at", sa.Float()),
        sa.Column("duration_ms", sa.Integer(), nullable=False), sa.Column("active_duration_ms", sa.Integer(), nullable=False),
        sa.Column("intervals", sa.JSON(), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("user_id", "command_id", name="uq_translation_session_command"))
    op.create_index("ix_translation_sessions_user_id", "translation_sessions", ["user_id"])
    op.create_index("ix_translation_session_user_created", "translation_sessions", ["user_id", "created_at"])
    op.create_table("translation_segments",
        sa.Column("id", sa.Uuid(), primary_key=True), sa.Column("session_id", sa.Uuid(), sa.ForeignKey("translation_sessions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source", sa.String(10), nullable=False), sa.Column("segment_seq", sa.Integer(), nullable=False),
        sa.Column("start_ms", sa.Integer(), nullable=False), sa.Column("end_ms", sa.Integer()), sa.Column("time_precision", sa.String(20), nullable=False),
        sa.Column("source_language", sa.String(10), nullable=False), sa.Column("target_language", sa.String(10), nullable=False),
        sa.Column("source_text", sa.Text(), nullable=False), sa.Column("source_revision", sa.Integer(), nullable=False),
        sa.Column("translation_text", sa.Text(), nullable=False), sa.Column("translation_revision", sa.Integer(), nullable=False),
        sa.Column("request_id", sa.String(36)), sa.Column("asr_state", sa.String(20), nullable=False), sa.Column("translation_state", sa.String(20), nullable=False),
        sa.Column("error_code", sa.String(100)), sa.Column("can_retry", sa.Boolean(), nullable=False),
        sa.Column("model_latency_ms", sa.Integer()), sa.Column("terms_used", sa.JSON(), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("session_id", "source", "segment_seq", name="uq_translation_segment_sequence"))
    op.create_index("ix_translation_segments_session_id", "translation_segments", ["session_id"])
    op.create_index("ix_translation_segment_time", "translation_segments", ["session_id", "start_ms", "id"])
    op.create_table("translation_glossaries", sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False), sa.Column("name", sa.String(100), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("updated_at", sa.DateTime(), nullable=False))
    op.create_index("ix_translation_glossaries_user_id", "translation_glossaries", ["user_id"])
    op.create_table("translation_glossary_entries", sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("glossary_id", sa.Uuid(), sa.ForeignKey("translation_glossaries.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source_language", sa.String(10), nullable=False), sa.Column("target_language", sa.String(10), nullable=False),
        sa.Column("source_term", sa.String(200), nullable=False), sa.Column("target_term", sa.String(200), nullable=False), sa.Column("note", sa.String(500), nullable=False),
        sa.UniqueConstraint("glossary_id", "source_language", "target_language", "source_term", name="uq_translation_glossary_term"))
    op.create_index("ix_translation_glossary_entries_glossary_id", "translation_glossary_entries", ["glossary_id"])
    op.create_table("translation_preferences", sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), primary_key=True), sa.Column("preferences", sa.JSON(), nullable=False))


def downgrade():
    raise RuntimeError("为避免删除翻译记录，禁止破坏性降级；回滚应用时保留新增表")
