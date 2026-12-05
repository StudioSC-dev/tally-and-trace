"""add archive state to budget entries

STU-826: ``budget_entries.archive_state`` records what the user chose for a finished
card installment: "archived" (Archive), "kept" (Unarchive, never archived automatically)
or null (automatic: archived once Manila's month is past the last payment's). It is
nullable with no backfill, so every existing entry starts automatic, and
``ck_budget_entries_archive_state`` refuses any other value.

Revision ID: b7d9f1a3c5e7
Revises: f4b6d8a0c2e3
Create Date: 2026-12-05

"""
from alembic import op
import sqlalchemy as sa

revision = "b7d9f1a3c5e7"
down_revision = "f4b6d8a0c2e3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("budget_entries", sa.Column("archive_state", sa.String(16), nullable=True))
    op.create_check_constraint(
        "ck_budget_entries_archive_state", "budget_entries",
        "archive_state IS NULL OR archive_state IN ('archived', 'kept')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_budget_entries_archive_state", "budget_entries", type_="check")
    op.drop_column("budget_entries", "archive_state")
