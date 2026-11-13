"""Personal text translations, saved phrases and edit history."""
from alembic import op
import sqlalchemy as sa

revision = "0003_workspace"
down_revision = "0002_translation"
branch_labels = depends_on = None


def upgrade():
    op.create_table("translation_text_records",
        sa.Column("id", sa.Uuid(), primary_key=True), sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("title", sa.String(200), nullable=False), sa.Column("operation", sa.String(20), nullable=False),
        sa.Column("source_language", sa.String(10), nullable=False), sa.Column("target_language", sa.String(10), nullable=False),
        sa.Column("source_text", sa.Text(), nullable=False), sa.Column("output_text", sa.Text(), nullable=False),
        sa.Column("details", sa.JSON(), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False))
    op.create_index("ix_translation_text_records_user_id", "translation_text_records", ["user_id"])
    op.create_table("translation_saved_phrases",
        sa.Column("id", sa.Uuid(), primary_key=True), sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("source_text", sa.Text(), nullable=False), sa.Column("translation_text", sa.Text(), nullable=False),
        sa.Column("source_language", sa.String(10), nullable=False), sa.Column("target_language", sa.String(10), nullable=False),
        sa.Column("note", sa.Text(), nullable=False), sa.Column("session_id", sa.String(36)), sa.Column("segment_id", sa.String(36)),
        sa.Column("created_at", sa.DateTime(), nullable=False))
    op.create_index("ix_translation_saved_phrases_user_id", "translation_saved_phrases", ["user_id"])
    op.create_table("translation_segment_revisions",
        sa.Column("id", sa.Uuid(), primary_key=True), sa.Column("segment_id", sa.Uuid(), sa.ForeignKey("translation_segments.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source_text", sa.Text(), nullable=False), sa.Column("translation_text", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False))
    op.create_index("ix_translation_segment_revisions_segment_id", "translation_segment_revisions", ["segment_id"])


def downgrade():
    raise RuntimeError("保留用户翻译数据，禁止破坏性降级")
