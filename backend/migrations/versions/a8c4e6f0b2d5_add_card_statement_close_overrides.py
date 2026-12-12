"""add card_statement_close_overrides

STU-827: a card statement's close date as the bank printed it. One row per card and
cycle month (the first of the month the statement closes in); ``close_date`` replaces
that month's usual close, and the next statement starts the day after it. The close is
always in its cycle month (``ck_..._same_month``); the 7-day limit around the usual
close depends on the card's close day, so the service checks it. The row goes with its
card (``ON DELETE CASCADE``); ``created_by_actor`` is cleared when that user is
deleted, as on ``card_statement_due_overrides``. The unique key is also the lookup
index. The table carries the data version trigger (app/core/data_version.py). Nothing
is backfilled. The downgrade drops the table.

Revision ID: a8c4e6f0b2d5
Revises: b7d9f1a3c5e7
Create Date: 2026-12-05

"""
from alembic import op
import sqlalchemy as sa

from app.core import data_version

revision = "a8c4e6f0b2d5"
down_revision = "b7d9f1a3c5e7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "card_statement_close_overrides",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("account_id", sa.Integer(), nullable=False),
        sa.Column("cycle_month", sa.Date(), nullable=False),
        sa.Column("close_date", sa.Date(), nullable=False),
        sa.Column("created_by_actor", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(),
                  nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("extract(day from cycle_month) = 1",
                           name="ck_card_statement_close_overrides_first_of_month"),
        sa.CheckConstraint("date_trunc('month', close_date::timestamp)::date = cycle_month",
                           name="ck_card_statement_close_overrides_same_month"),
        sa.ForeignKeyConstraint(["account_id"], ["accounts.id"], ondelete="CASCADE",
                                name="fk_card_statement_close_overrides_account_id_accounts"),
        sa.ForeignKeyConstraint(["created_by_actor"], ["users.id"], ondelete="SET NULL",
                                name="fk_card_statement_close_overrides_created_by_actor_users"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("account_id", "cycle_month",
                            name="uq_card_statement_close_overrides_account_month"),
    )
    data_version.add_bump_trigger(op.get_bind(), "card_statement_close_overrides")


def downgrade() -> None:
    op.drop_table("card_statement_close_overrides")
