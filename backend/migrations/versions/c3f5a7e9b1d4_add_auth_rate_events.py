"""add auth_rate_events for the auth rate limits

STU-923: one row per admitted judgement on the five auth routes
(``app/services/rate_limit.py``). ``bucket`` is ``<route>:<kind>:<key>`` and never holds
a raw email. There is no ORM model (the service uses plain SQL), so autogenerate skips
the table (``app.core.database.include_object``). No data-version trigger: the table is
in ``EXCLUDED_TABLES``. The downgrade drops the indexes, then the table.

Revision ID: c3f5a7e9b1d4
Revises: a97e6a79055d
Create Date: 2026-12-18

"""
from alembic import op
import sqlalchemy as sa

revision = "c3f5a7e9b1d4"
down_revision = "a97e6a79055d"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "auth_rate_events",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("bucket", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_auth_rate_events_bucket_created_at", "auth_rate_events",
                    ["bucket", "created_at"])
    op.create_index("ix_auth_rate_events_created_at", "auth_rate_events", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_auth_rate_events_created_at", table_name="auth_rate_events")
    op.drop_index("ix_auth_rate_events_bucket_created_at", table_name="auth_rate_events")
    op.drop_table("auth_rate_events")
