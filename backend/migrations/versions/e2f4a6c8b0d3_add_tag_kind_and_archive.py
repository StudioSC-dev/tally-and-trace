"""add tag kind, dates and archive state

STU-903: a tag is ``long_lived`` (the default) or ``temporary``. Only a temporary tag
has dates (``starts_on``, ``ends_on``) and can be archived. ``archive_state`` records
what the user chose: "archived" (Archive), "kept" (Unarchive, never archived
automatically) or null (automatic: archived once Manila's date is after ``ends_on``),
as on installments (STU-826). ``archived_at`` is set by a hand archive and cleared on
unarchive.

``kind`` keeps its server default after the upgrade: it fills every existing tag with
``long_lived``, and ``backfill_household_tags`` inserts with raw SQL that names no
``kind``. ``ck_tags_kind`` and ``ck_tags_archive_state`` refuse any other value. The
downgrade drops both constraints, then the five columns.

Revision ID: e2f4a6c8b0d3
Revises: d7e9f1a3b5c8
Create Date: 2026-12-14

"""
from alembic import op
import sqlalchemy as sa

revision = "e2f4a6c8b0d3"
down_revision = "d7e9f1a3b5c8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tags", sa.Column("kind", sa.String(16), nullable=False,
                                    server_default=sa.text("'long_lived'")))
    op.add_column("tags", sa.Column("starts_on", sa.Date(), nullable=True))
    op.add_column("tags", sa.Column("ends_on", sa.Date(), nullable=True))
    op.add_column("tags", sa.Column("archive_state", sa.String(16), nullable=True))
    op.add_column("tags", sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint("ck_tags_kind", "tags", "kind IN ('long_lived', 'temporary')")
    op.create_check_constraint(
        "ck_tags_archive_state", "tags",
        "archive_state IS NULL OR archive_state IN ('archived', 'kept')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_tags_archive_state", "tags", type_="check")
    op.drop_constraint("ck_tags_kind", "tags", type_="check")
    op.drop_column("tags", "archived_at")
    op.drop_column("tags", "archive_state")
    op.drop_column("tags", "ends_on")
    op.drop_column("tags", "starts_on")
    op.drop_column("tags", "kind")
