"""add the saved settings of the spending estimate

STU-980: one person's mode and adjustment, the categories they leave out and the
entries they chose by hand. Three new tables, each with the data-version trigger. A
row goes with its user, category or transaction (ON DELETE CASCADE). Purely additive:
the code serving during the build never reads or writes them. The downgrade drops them
(nothing references them), their triggers with them.

Locks: the foreign keys take a lock on users, categories and transactions while the old
release is serving, so ``lock_timeout`` makes the build fail instead of hanging behind a
long transaction.

Revision ID: e4b7c9d1a2f6
Revises: c3f5a7e9b1d4
Create Date: 2026-12-23

"""
from alembic import op
import sqlalchemy as sa

from app.core import data_version

revision = "e4b7c9d1a2f6"
down_revision = "c3f5a7e9b1d4"
branch_labels = None
depends_on = None


def _owner() -> sa.Column:
    return sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"),
                     nullable=False)


def upgrade() -> None:
    op.get_bind().execute(sa.text("SET LOCAL lock_timeout = '5s'"))
    op.create_table(
        "estimate_settings",
        _owner(),
        sa.Column("mode", sa.String(length=7), server_default="default", nullable=False),
        sa.Column("adjust", sa.Integer(), server_default="0", nullable=False),
        sa.CheckConstraint("mode IN ('on', 'off', 'default')", name="ck_estimate_settings_mode"),
        sa.CheckConstraint("adjust BETWEEN -30 AND 30", name="ck_estimate_settings_adjust"),
        sa.PrimaryKeyConstraint("user_id"),
    )
    op.create_table(
        "estimate_left_out_categories",
        _owner(),
        sa.Column("category_id", sa.Integer(),
                  sa.ForeignKey("categories.id", ondelete="CASCADE"), nullable=False),
        sa.PrimaryKeyConstraint("user_id", "category_id"),
    )
    op.create_index("ix_estimate_left_out_categories_category_id",
                    "estimate_left_out_categories", ["category_id"])
    op.create_table(
        "estimate_entry_choices",
        _owner(),
        sa.Column("transaction_id", sa.Integer(),
                  sa.ForeignKey("transactions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("choice", sa.String(length=9), nullable=False),
        sa.CheckConstraint("choice IN ('keep', 'leave_out')",
                           name="ck_estimate_entry_choices_choice"),
        sa.PrimaryKeyConstraint("user_id", "transaction_id"),
    )
    op.create_index("ix_estimate_entry_choices_transaction_id",
                    "estimate_entry_choices", ["transaction_id"])
    for table in ("estimate_settings", "estimate_left_out_categories", "estimate_entry_choices"):
        data_version.add_bump_trigger(op.get_bind(), table)


def downgrade() -> None:
    op.get_bind().execute(sa.text("SET LOCAL lock_timeout = '5s'"))
    op.drop_table("estimate_entry_choices")
    op.drop_table("estimate_left_out_categories")
    op.drop_table("estimate_settings")
