"""Tags: a user's own labels on accounts, transactions and recurring entries.

A tag belongs to one user (``user_id``) and is unique per user by
``lower(name)``. Every user has exactly one system tag, "Household"
(``is_system``), created at registration; it can't be renamed or deleted.
The three link tables tie a tag to a record; deleting either side deletes the
link (``ON DELETE CASCADE``). A Household tag can be shared, read-only, with
another user (``tag_shares``, STU-233). See ``app/core/tags.py`` for the rules.

A tag is ``long_lived`` (the default; Household always is) or ``temporary``
(STU-903). Only a temporary tag has dates: ``ends_on`` is optional, and
``starts_on`` is allowed only with it, on or before it (enforced by the API).
A temporary tag is archived by hand (``archive_state`` "archived", with
``archived_at``) or, while ``archive_state`` is null, once Manila's date is
after ``ends_on``. Unarchive sets "kept", which never archives automatically.
Whether a tag is archived is computed when a response is built, never stored;
see ``app/services/tag_archive.py``.
"""

from sqlalchemy import (
    Boolean, CheckConstraint, Column, Date, DateTime, ForeignKey, Index, Integer, String, Table,
    func, text,
)
from sqlalchemy.orm import relationship

from app.core.database import Base

HOUSEHOLD_TAG_NAME = "Household"


class Tag(Base):
    __tablename__ = "tags"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(50), nullable=False)
    color = Column(String(7), nullable=True)  # hex colour, e.g. #2563EB
    is_system = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    kind = Column(String(16), nullable=False, default="long_lived",
                  server_default=text("'long_lived'"))
    starts_on = Column(Date, nullable=True)
    ends_on = Column(Date, nullable=True)
    archive_state = Column(String(16), nullable=True)  # null, "archived" or "kept"
    archived_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint("kind IN ('long_lived', 'temporary')", name="ck_tags_kind"),
        CheckConstraint("archive_state IS NULL OR archive_state IN ('archived', 'kept')",
                        name="ck_tags_archive_state"),
        Index("uq_tags_user_id_lower_name", "user_id", func.lower(name), unique=True),
        Index("uq_tags_user_id_system", "user_id", unique=True,
              postgresql_where=text("is_system")),
    )

    # Who holds a share of this tag (only ever a Household system tag; see
    # app/models/tag_share.py). app/core/access.py queries tag_shares as data, so a
    # lazy load raises; load it explicitly (selectinload) where it is rendered.
    shares = relationship("TagShare", back_populates="tag", lazy="raise",
                          cascade="all, delete-orphan", passive_deletes=True)


def _link_table(name: str, record_column: str, record_table: str) -> Table:
    return Table(
        name,
        Base.metadata,
        Column("tag_id", Integer, ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True),
        Column(record_column, Integer, ForeignKey(f"{record_table}.id", ondelete="CASCADE"),
               primary_key=True, index=True),
    )


account_tags = _link_table("account_tags", "account_id", "accounts")
transaction_tags = _link_table("transaction_tags", "transaction_id", "transactions")
budget_entry_tags = _link_table("budget_entry_tags", "budget_entry_id", "budget_entries")
