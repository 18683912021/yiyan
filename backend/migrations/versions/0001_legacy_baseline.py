"""Adopt existing legacy tables without dropping or rewriting user data."""
from alembic import op
import sqlalchemy as sa

revision = "0001_legacy_baseline"
down_revision = None
branch_labels = depends_on = None


def upgrade():
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "users" not in existing:
        op.create_table("users", sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("email", sa.String(255), nullable=False), sa.Column("name", sa.String(100)),
            sa.Column("password_hash", sa.String(255)), sa.Column("membership", sa.String(50), nullable=False),
            sa.Column("remaining_seconds", sa.Integer(), nullable=False), sa.Column("expires_at", sa.Float(), nullable=False),
            sa.Column("programming_language", sa.String(50), nullable=False), sa.Column("interview_language", sa.String(10), nullable=False),
            sa.Column("interview_count", sa.Integer(), nullable=False), sa.Column("answer_style", sa.String(50), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("updated_at", sa.DateTime(), nullable=False))
        op.create_index("ix_users_email", "users", ["email"], unique=True)
    if "tokens" not in existing:
        op.create_table("tokens", sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("token_hash", sa.String(64), nullable=False), sa.Column("email", sa.String(255), nullable=False),
            sa.Column("expires_at", sa.Float(), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False))
        op.create_index("ix_tokens_token_hash", "tokens", ["token_hash"], unique=True)
        op.create_index("ix_tokens_email", "tokens", ["email"])
        op.create_index("ix_tokens_expires", "tokens", ["expires_at"])
    if "resumes" not in existing:
        op.create_table("resumes", sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("email", sa.String(255), nullable=False), sa.Column("intro", sa.String(), nullable=False),
            sa.Column("filename", sa.String(255)), sa.Column("created_at", sa.DateTime(), nullable=False), sa.Column("updated_at", sa.DateTime(), nullable=False))
        op.create_index("ix_resumes_email", "resumes", ["email"], unique=True)
    if "interviews" not in existing:
        op.create_table("interviews", sa.Column("id", sa.Uuid(), primary_key=True), sa.Column("email", sa.String(255), nullable=False),
            sa.Column("started_at", sa.Float(), nullable=False), sa.Column("ended_at", sa.Float(), nullable=False),
            sa.Column("duration_seconds", sa.Integer(), nullable=False), sa.Column("programming_language", sa.String(50), nullable=False),
            sa.Column("conversation_json", sa.Text(), nullable=False), sa.Column("created_at", sa.DateTime(), nullable=False))
        op.create_index("ix_interviews_email", "interviews", ["email"])


def downgrade():
    raise RuntimeError("基线不删除已有账户和面试数据；应用回滚不需要删除数据库表")
