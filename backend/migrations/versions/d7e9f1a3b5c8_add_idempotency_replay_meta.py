"""add idempotency_keys.replay_meta

STU-832: the replay metadata a keyed answer is stored with, so a replay can recheck the
caller's access to what the original request did (the transactions it recorded, with
their accounts; a reconcile apply's row actions, with their transfer legs and row
type). Written by the same ``UPDATE`` that stores the response, so both commit
together. Existing rows keep null: they are legacy-format records, which every route
still recognises. The downgrade drops the column.

Revision ID: d7e9f1a3b5c8
Revises: a8c4e6f0b2d5
Create Date: 2026-12-14

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "d7e9f1a3b5c8"
down_revision = "a8c4e6f0b2d5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("idempotency_keys",
                  sa.Column("replay_meta", postgresql.JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("idempotency_keys", "replay_meta")
