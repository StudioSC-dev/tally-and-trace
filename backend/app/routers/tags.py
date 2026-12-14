"""Tag CRUD: the caller's own tags only (see ``app/core/tags.py``).

Another user's tag id gets the same 404 as an unknown id. The Household system
tag can be recoloured but not renamed or deleted (400), and it is always
long-lived (400 on any change to its kind or dates). A name the caller already
uses, ignoring case, is refused with 400, as categories are.

A tag is long-lived or temporary (STU-903). Only a temporary tag has dates and
can be archived (``POST /{id}/archive``, ``/unarchive``); whether it is archived
is computed for the request's Manila day (``app/services/tag_archive.py``).
"""

from datetime import date
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.auth import get_current_active_user
from app.core.context import request_context
from app.core.database import get_db
from app.core.tags import (
    DATES_NEED_TEMPORARY, DUPLICATE_TAG, START_AFTER_END, START_NEEDS_END,
    SYSTEM_TAG_KIND_LOCKED, SYSTEM_TAG_LOCKED, get_own_tag_or_404, name_taken,
)
from app.models.tag import Tag
from app.models.user import User
from app.schemas.tag import TagCreate, TagResponse, TagUpdate
from app.schemas.tag_summary import TagSummaryReport
from app.services.archive import today_of
from app.services.fx import FxRates, get_fx
from app.services.tag_archive import (
    ARCHIVED, KEPT, LONG_LIVED, TEMPORARY, annotate_tags, archive_now, is_tag_archived,
)
from app.services.tag_summary import summarize_tag

router = APIRouter()


def _commit_or_duplicate(db: Session) -> None:
    """Commit; a concurrent insert of the same name is the same 400 as a checked one."""
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=DUPLICATE_TAG) from exc


def _respond(db: Session, tag: Tag) -> Tag:
    """The tag as responses show it: ``archived`` and ``archived_on`` set."""
    annotate_tags(db, [tag])
    return tag


def _commit_locked(db: Session, tag: Tag) -> TagResponse:
    """Write the locked tag and answer with the state this request wrote: the
    response is built while the row lock is held, before the commit releases it,
    so a write that lands right after cannot change it."""
    db.flush()
    db.refresh(tag)
    body = TagResponse.model_validate(_respond(db, tag))
    db.commit()
    return body


def _check_dates(starts_on: Optional[date], ends_on: Optional[date]) -> None:
    """A temporary tag's date pair: a start needs an end, on or before it (400)."""
    if starts_on is not None and ends_on is None:
        raise HTTPException(status_code=400, detail=START_NEEDS_END)
    if starts_on is not None and starts_on > ends_on:
        raise HTTPException(status_code=400, detail=START_AFTER_END)


def _check_kind_and_dates(kind: str, starts_on: Optional[date], ends_on: Optional[date]) -> None:
    """Only a temporary tag has dates, and its pair must hold (400)."""
    if kind == LONG_LIVED:
        if starts_on is not None or ends_on is not None:
            raise HTTPException(status_code=400, detail=DATES_NEED_TEMPORARY)
        return
    _check_dates(starts_on, ends_on)


@router.get("/", response_model=List[TagResponse])
def list_tags(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """The caller's tags: the Household system tag first, then by name."""
    return annotate_tags(db, (
        db.query(Tag)
        .filter(Tag.user_id == current_user.id)
        .order_by(Tag.is_system.desc(), Tag.name, Tag.id)
        .all()
    ))


@router.post("/", response_model=TagResponse, status_code=201)
def create_tag(
    tag_in: TagCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Create a tag: long-lived unless ``kind`` says temporary."""
    if name_taken(db, current_user, tag_in.name):
        raise HTTPException(status_code=400, detail=DUPLICATE_TAG)
    _check_kind_and_dates(tag_in.kind, tag_in.starts_on, tag_in.ends_on)
    tag = Tag(user_id=current_user.id, name=tag_in.name, color=tag_in.color, is_system=False,
              kind=tag_in.kind, starts_on=tag_in.starts_on, ends_on=tag_in.ends_on)
    db.add(tag)
    _commit_or_duplicate(db)
    db.refresh(tag)
    return _respond(db, tag)


@router.get("/{tag_id}", response_model=TagResponse)
def get_tag(
    tag_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    return _respond(db, get_own_tag_or_404(db, current_user, tag_id))


@router.get("/{tag_id}/summary", response_model=TagSummaryReport,
            dependencies=[Depends(request_context)])
def get_tag_summary(
    tag_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    fx: FxRates = Depends(get_fx),
):
    """The tag's totals, breakdowns and rows (``services/tag_summary.py``). The
    caller's own tag only, archived or not; anyone else's id is the same 404."""
    return summarize_tag(db, current_user, get_own_tag_or_404(db, current_user, tag_id), fx)


@router.put("/{tag_id}", response_model=TagResponse)
def update_tag(
    tag_id: int,
    tag_update: TagUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Rename, recolour or change a tag's kind and dates. The system tag keeps its
    name and stays long-lived. Everything is checked before anything changes.

    The row is locked first, so concurrent partial edits take turns and each one
    checks the date pair against the other's committed values.
    """
    tag = get_own_tag_or_404(db, current_user, tag_id, lock=True)
    data = tag_update.model_dump(exclude_unset=True)
    renamed = "name" in data and data["name"] != tag.name
    if tag.is_system:
        if renamed:
            raise HTTPException(status_code=400, detail=SYSTEM_TAG_LOCKED)
        # Like the name, only an actual change is refused.
        if (data.get("kind", LONG_LIVED) != LONG_LIVED or data.get("starts_on") is not None
                or data.get("ends_on") is not None):
            raise HTTPException(status_code=400, detail=SYSTEM_TAG_KIND_LOCKED)
    if renamed and name_taken(db, current_user, data["name"], exclude_id=tag.id):
        raise HTTPException(status_code=400, detail=DUPLICATE_TAG)
    kind = data.get("kind", tag.kind)
    if kind == LONG_LIVED:
        if data.get("starts_on") is not None or data.get("ends_on") is not None:
            raise HTTPException(status_code=400, detail=DATES_NEED_TEMPORARY)
        tag.starts_on = tag.ends_on = None
        tag.archive_state = tag.archived_at = None
    else:
        new_start = data.get("starts_on", tag.starts_on)
        new_end = data.get("ends_on", tag.ends_on)
        _check_dates(new_start, new_end)
        # A new end date archives a kept tag again; a hand-archived tag stays archived.
        if new_end != tag.ends_on and tag.archive_state == KEPT:
            tag.archive_state = None
        tag.starts_on, tag.ends_on = new_start, new_end
    tag.kind = kind
    for field in ("name", "color"):
        if field in data:
            setattr(tag, field, data[field])
    _commit_or_duplicate(db)
    db.refresh(tag)
    return _respond(db, tag)


@router.delete("/{tag_id}", status_code=204)
def delete_tag(
    tag_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Delete a tag; its links to records go with it. The system tag stays."""
    tag = get_own_tag_or_404(db, current_user, tag_id)
    if tag.is_system:
        raise HTTPException(status_code=400, detail=SYSTEM_TAG_LOCKED)
    db.delete(tag)
    db.commit()
    return Response(status_code=204)


@router.post("/{tag_id}/archive", response_model=TagResponse)
def archive_tag(
    tag_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Archive an active temporary tag by hand (409 otherwise; nothing changes)."""
    tag = get_own_tag_or_404(db, current_user, tag_id, lock=True)
    if tag.kind != TEMPORARY:
        raise HTTPException(status_code=409, detail="Only a temporary tag can be archived")
    if is_tag_archived(tag, today_of(db)):
        raise HTTPException(status_code=409, detail="Tag is already archived")
    tag.archive_state = ARCHIVED
    tag.archived_at = archive_now()
    return _commit_locked(db, tag)


@router.post("/{tag_id}/unarchive", response_model=TagResponse)
def unarchive_tag(
    tag_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Unarchive an archived tag: "kept", so it never archives itself again
    until its end date changes (409 when it isn't archived)."""
    tag = get_own_tag_or_404(db, current_user, tag_id, lock=True)
    if not is_tag_archived(tag, today_of(db)):
        raise HTTPException(status_code=409, detail="Tag is not archived")
    tag.archive_state = KEPT
    tag.archived_at = None
    return _commit_locked(db, tag)
