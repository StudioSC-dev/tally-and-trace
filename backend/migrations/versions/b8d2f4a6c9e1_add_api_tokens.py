"""add api_tokens for the MCP connector

STU-198: a token signs one user in at ``/mcp`` only. Only its SHA-256 hex digest is
stored (``token_hash``, unique). ``scopes`` is "read" or "read,write". ``expires_at``,
``revoked_at``, ``last_used_at`` and ``created_at`` are timestamptz. A user's tokens go
with the user (``ON DELETE CASCADE``). The downgrade drops the table.

Revision ID: b8d2f4a6c9e1
Revises: e2f4a6c8b0d3
Create Date: 2026-12-17

"""
from alembic import op
import sqlalchemy as sa

revision = "b8d2f4a6c9e1"
down_revision = "e2f4a6c8b0d3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "api_tokens",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("scopes", sa.String(16), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(),
                  nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("scopes IN ('read', 'read,write')", name="ck_api_tokens_scopes"),
        sa.CheckConstraint("token_hash ~ '^[0-9a-f]{64}$'", name="ck_api_tokens_token_hash"),
    )
    op.create_index("ix_api_tokens_user_id", "api_tokens", ["user_id"])
    op.create_index("ix_api_tokens_token_hash", "api_tokens", ["token_hash"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_api_tokens_token_hash", table_name="api_tokens")
    op.drop_index("ix_api_tokens_user_id", table_name="api_tokens")
    op.drop_table("api_tokens")
