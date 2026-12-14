"""Archiving temporary tags (STU-903).

A tag is ``long_lived`` (never archived) or ``temporary``. A temporary tag is
archived when the user archived it (``archive_state`` "archived"), or
automatically when ``archive_state`` is null and Manila's date is after
``ends_on``. "kept" (Unarchive) never archives automatically. A temporary tag
without ``ends_on`` is archived only by hand.

As for installments (``services/archive.py``, STU-826), the automatic archive is
computed when a response is built: no job writes it, and the stored
``archive_state`` stays null.

``app/core/tags.py`` imports this module inside functions only:
``services/archive.py`` imports ``services/forecast.py``, which imports
``core/tags.py``.
"""
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from sqlalchemy.orm import Session

from app.core.time import manila_day, naive_utc_now
from app.models.tag import Tag
from app.services.archive import ARCHIVED, KEPT, today_of

TEMPORARY = "temporary"
LONG_LIVED = "long_lived"

__all__ = [
    "ARCHIVED", "KEPT", "LONG_LIVED", "TEMPORARY",
    "annotate_tags", "archive_now", "is_tag_archived", "tag_archived_on",
]


def is_tag_archived(tag: Tag, today: date) -> bool:
    """Whether ``tag`` is archived on Manila's ``today``."""
    if tag.kind != TEMPORARY:
        return False
    if tag.archive_state == ARCHIVED:
        return True
    if tag.archive_state == KEPT:
        return False
    return tag.ends_on is not None and today > tag.ends_on


def tag_archived_on(tag: Tag, today: date) -> Optional[date]:
    """The Manila day ``tag`` was archived: the day of ``archived_at`` for a hand
    archive, the day after ``ends_on`` for an automatic one; None when active."""
    if not is_tag_archived(tag, today):
        return None
    if tag.archive_state == ARCHIVED:
        return manila_day(tag.archived_at) if tag.archived_at is not None else None
    return tag.ends_on + timedelta(days=1)


def annotate_tags(db: Session, tags):
    """Set the transient ``archived`` and ``archived_on`` on each ``Tag``, for the
    request's one Manila day. Issues no query. Returns ``tags``."""
    today = today_of(db)
    for tag in tags:
        tag.archived = is_tag_archived(tag, today)
        tag.archived_on = tag_archived_on(tag, today)
    return tags


def archive_now() -> datetime:
    """Now, as an aware UTC instant: what a hand archive stores in ``archived_at``."""
    return naive_utc_now().replace(tzinfo=timezone.utc)
