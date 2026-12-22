"""Refusing a change made from an old copy of a transaction (STU-964).

A caller may send ``expected_updated_at``, the ``updated_at`` of the copy they saw. Left
out, nothing is checked. A time must equal the row's ``updated_at`` exactly, microseconds
included; null says the row had never been edited, so its ``updated_at`` must still be
empty. Anything else is a 409 whose ``detail`` is ``{"code": "stale_copy", "message": ...}``.

Check the row once it is locked, and after the caller's permission checks: someone who
may not make the change learns nothing about the row's version.
"""
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException

from app.core.time import utc_now

STALE_COPY = "stale_copy"
STALE_COPY_MESSAGE = "This transaction changed since you opened it; reload it and try again"


def _aware(value: Optional[datetime]) -> Optional[datetime]:
    """A naive time read as UTC. Never converted: a time near year 1 or 9999 would overflow."""
    return value.replace(tzinfo=timezone.utc) if value is not None and value.tzinfo is None else value


def next_version(stored: Optional[datetime]) -> datetime:
    """The ``updated_at`` a write to the locked row saves: now, or a microsecond past the
    ``stored`` one when the clock is not later, so no version is ever handed out twice."""
    now = utc_now()
    return now if stored is None else max(now, _aware(stored) + timedelta(microseconds=1))


def refuse_stale_copy(expected: Optional[datetime], stored: Optional[datetime]) -> None:
    """409 unless ``expected``, the version the caller sent, is the ``stored`` one."""
    if _aware(expected) != _aware(stored):
        raise HTTPException(status_code=409,
                            detail={"code": STALE_COPY, "message": STALE_COPY_MESSAGE})
