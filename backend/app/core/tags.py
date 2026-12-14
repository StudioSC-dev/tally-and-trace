"""Tags: who may use which tag, and the Household system tag.

A tag belongs to one user and is private to them. Every user has exactly one
system tag, "Household" (``is_system``), created with the user and never
renamed or deleted.

``usable_tag_ids`` is the one place that decides which tags a caller may use
to filter and see: their own, plus the Household tag of each user who shared
it with them (STU-233). A shared tag is never one to tag with
(``own_tag_ids``), and it is shown only where read rule (c) applies
(``attach_visible_tags``).

A miss on another user's tag is the same 404 as an unknown id, so a tag id
never confirms that it exists.
"""

from typing import Dict, Iterable, List, Optional, Set

from fastapi import HTTPException, status
from sqlalchemy import and_, delete, exists, func, insert, literal, or_, select, text
from sqlalchemy.orm import Session

from app.core.access import TRANSFER_ONLY_COLUMNS, household_grants, record_account_ids
from app.models.account import Account
from app.models.budget_entry import BudgetEntry
from app.models.tag import (
    HOUSEHOLD_TAG_NAME, Tag, account_tags, budget_entry_tags, transaction_tags,
)
from app.models.transaction import Transaction, TransactionType

TAG_NOT_FOUND = "Tag not found"
SYSTEM_TAG_LOCKED = "The Household tag is a system tag: it can't be renamed or deleted"
DUPLICATE_TAG = "Tag with this name already exists"
# Temporary tags (STU-903).
SYSTEM_TAG_KIND_LOCKED = "The Household tag is always long-lived"
DATES_NEED_TEMPORARY = "Only a temporary tag has dates"
START_NEEDS_END = "A start date needs an end date"
START_AFTER_END = "The start date must be on or before the end date"
ARCHIVED_TAG = 'Tag "{name}" is archived'


def _uid(user) -> Optional[int]:
    """A user's id, from a ``User`` or a bare id."""
    return getattr(user, "id", user)


def ensure_household_tag(db: Session, user) -> Tag:
    """The user's Household system tag, created (and flushed) when missing.

    Called in the same transaction that creates the user, so a user never
    exists without it.
    """
    uid = _uid(user)
    tag = db.query(Tag).filter(Tag.user_id == uid, Tag.is_system.is_(True)).first()
    if tag is None:
        tag = Tag(user_id=uid, name=HOUSEHOLD_TAG_NAME, is_system=True)
        db.add(tag)
        db.flush()
    return tag


def backfill_household_tags(db: Session) -> int:
    """Give every user without a Household system tag one; returns how many were made.

    Covers users registered by an older release during a deploy, after the
    migration's own backfill. Idempotent and safe under concurrent startups:
    ``ON CONFLICT DO NOTHING`` leaves a tag another worker made first (or a
    same-named custom tag) alone. Committed here, as one short transaction.
    """
    result = db.execute(text(
        "INSERT INTO tags (user_id, name, is_system) "
        "SELECT u.id, :name, true FROM users u "
        "WHERE NOT EXISTS (SELECT 1 FROM tags t WHERE t.user_id = u.id AND t.is_system) "
        "ON CONFLICT DO NOTHING"), {"name": HOUSEHOLD_TAG_NAME})
    db.commit()
    return result.rowcount


def usable_tag_ids(db: Session, user) -> Set[int]:
    """The tags the caller may filter by and see on records: their own, plus each
    Household tag shared with them."""
    own = {row[0] for row in db.query(Tag.id).filter(Tag.user_id == _uid(user))}
    return own | {g.tag_id for g in household_grants(db, user)}


def get_own_tag_or_404(db: Session, user, tag_id: int, *, lock: bool = False) -> Tag:
    """The caller's own tag, 404ing for an unknown id or anyone else's.

    ``lock=True`` takes the row lock (``FOR UPDATE``) until the transaction ends,
    with ownership in the query itself, so another user's row is never locked.
    """
    if lock:
        tag = (db.query(Tag).filter(Tag.id == tag_id, Tag.user_id == _uid(user))
               .with_for_update().first())
        if tag is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=TAG_NOT_FOUND)
        return tag
    tag = db.query(Tag).filter(Tag.id == tag_id).first()
    if tag is None or tag.user_id != _uid(user):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=TAG_NOT_FOUND)
    return tag


def name_taken(db: Session, user, name: str, *, exclude_id: Optional[int] = None) -> bool:
    """Whether the caller already has a tag with ``name``, ignoring case."""
    query = db.query(Tag.id).filter(
        Tag.user_id == _uid(user), func.lower(Tag.name) == name.lower())
    if exclude_id is not None:
        query = query.filter(Tag.id != exclude_id)
    return query.first() is not None


# --- Tags on records ------------------------------------------------------------
#
# A user tags a record only with their own tags, and only when they may edit
# it (the record's own write rule, checked by its router). Each record shows
# only the caller's usable tags, so another user's private tag never appears.

LINKS = {
    Account: (account_tags, "account_id"),
    Transaction: (transaction_tags, "transaction_id"),
    BudgetEntry: (budget_entry_tags, "budget_entry_id"),
}


def own_tag_ids(db: Session, user, tag_ids: Iterable[int], *, linked_to=None) -> List[int]:
    """``tag_ids`` without duplicates, 404ing unless every one is the caller's own.

    Tagging uses the caller's own tags only (a shared tag never grants writes).
    An unknown id and another user's id get the same 404, archived or not.

    Then an archived tag (STU-903) is refused with 400, naming the first one in
    the order submitted, unless it is already explicitly linked to the record
    being updated: ``linked_to`` is ``(Model, record_id)``, given on update only.
    A link through the record's account does not count.
    """
    from app.services.tag_archive import annotate_tags

    ids = list(dict.fromkeys(tag_ids))
    if not ids:
        return []
    tags = {t.id: t for t in db.query(Tag).filter(Tag.id.in_(ids), Tag.user_id == _uid(user))}
    if set(tags) != set(ids):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=TAG_NOT_FOUND)
    annotate_tags(db, tags.values())
    archived = [i for i in ids if tags[i].archived]
    if archived:
        linked = set()
        if linked_to is not None:
            model, record_id = linked_to
            link, column = LINKS[model]
            linked = {row[0] for row in db.query(link.c.tag_id).filter(
                link.c[column] == record_id, link.c.tag_id.in_(archived))}
        refused = [i for i in archived if i not in linked]
        if refused:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                                detail=ARCHIVED_TAG.format(name=tags[refused[0]].name))
    return ids


def replace_own_tags(db: Session, model, record_id: int, user, tag_ids: List[int]) -> None:
    """Make the caller's own tags on the record exactly ``tag_ids`` (already checked).

    Tags anyone else put on the record stay. Nothing is committed.
    """
    link, column = LINKS[model]
    own = select(Tag.id).where(Tag.user_id == _uid(user)).scalar_subquery()
    db.execute(delete(link).where(link.c[column] == record_id, link.c.tag_id.in_(own)))
    if tag_ids:
        db.execute(insert(link), [{"tag_id": t, column: record_id} for t in tag_ids])


def copy_explicit_tags(db: Session, entry_id: int, transaction_id: int) -> None:
    """Put a recurring entry's explicit tags on the transaction materialised from it.

    Explicit tags only, never the ones it gets from its accounts, and a copy:
    later changes to the entry's tags leave the transaction as it is. A tag
    the transaction already has is skipped, so an existing row linked to the
    entry (the installment review) gets each tag once. Nothing is committed.
    """
    db.execute(insert(transaction_tags).from_select(
        ["tag_id", "transaction_id"],
        select(budget_entry_tags.c.tag_id, literal(transaction_id))
        .join(Tag, Tag.id == budget_entry_tags.c.tag_id)
        .join(BudgetEntry, BudgetEntry.id == budget_entry_tags.c.budget_entry_id)
        .where(budget_entry_tags.c.budget_entry_id == entry_id,
               Tag.user_id == BudgetEntry.user_id,  # the entry owner's tags only
               ~exists(select(1).select_from(transaction_tags).where(
                   transaction_tags.c.transaction_id == transaction_id,
                   transaction_tags.c.tag_id == budget_entry_tags.c.tag_id))),
    ))


def _shows_shared_tag(record, grant) -> bool:
    """Whether a sharer's Household tag on ``record`` is shown to the holder.

    Only where read rule (c) applies: the sharer's own record on the sharer's
    accounts only (or none); for an account, the sharer's own account.
    """
    if record.user_id != grant.sharer_id:
        return False
    if isinstance(record, Account):
        return True
    return all(i in grant.owned_ids for i in record_account_ids(record))


def attach_visible_tags(db: Session, user, records):
    """Set ``visible_tags`` on each record: its explicit tags the caller may see.

    Those are the caller's own tags, plus a sharer's Household tag where read
    rule (c) applies (``_shows_shared_tag``); never another user's private tag.
    Responses read it as ``tags``, each with ``archived`` for the request's Manila
    day (STU-903). Accepts one record or a list; returns it.
    """
    from app.services.tag_archive import annotate_tags

    items = records if isinstance(records, list) else [records]
    by_model: Dict[type, list] = {}
    for record in items:
        record.visible_tags = []
        by_model.setdefault(type(record), []).append(record)
    own = {row[0] for row in db.query(Tag.id).filter(Tag.user_id == _uid(user))}
    shared = {g.tag_id: g for g in household_grants(db, user)}
    usable = own | set(shared)
    if not usable:
        return records
    for model, group in by_model.items():
        link, column = LINKS[model]
        rows = db.query(link.c[column], Tag).join(Tag, Tag.id == link.c.tag_id).filter(
            link.c[column].in_([r.id for r in group]), Tag.id.in_(list(usable)),
        ).order_by(Tag.is_system.desc(), Tag.name, Tag.id).all()
        annotate_tags(db, [tag for _, tag in rows])
        tags_by_record: Dict[int, list] = {}
        for record_id, tag in rows:
            tags_by_record.setdefault(record_id, []).append(tag)
        for record in group:
            record.visible_tags = [
                t for t in tags_by_record.get(record.id, [])
                if t.id in own or _shows_shared_tag(record, shared[t.id])]
    return records


# --- Effective tags: filtering and summaries only --------------------------------
#
# A record's effective tags are its own tags plus its owner's tags on the
# accounts it is booked on:
#
# - a transaction: ``account_id``, and on a transfer ``transfer_from_account_id``
#   and ``transfer_to_account_id`` (a debit or credit's stale transfer fields
#   count for nothing, as in ``access.TRANSFER_ONLY_COLUMNS``);
# - a recurring entry: ``account_id`` and ``transfer_to_account_id`` (never its
#   overflow account);
# - an account: its own tags.
#
# They drive ``?tag=`` filters and summaries over records the caller can
# already read, and nothing else: never access, never descriptions.
# ``effective_tag_criterion`` is the one definition; every filter uses it.

EFFECTIVE_ACCOUNT_COLUMNS = {
    Transaction: ("account_id", "transfer_from_account_id", "transfer_to_account_id"),
    BudgetEntry: ("account_id", "transfer_to_account_id"),
}

# Stands in for a ``?tag=`` the caller may not use: no tag has id 0, so the
# filter matches nothing and the response is exactly that of an unknown id.
NO_TAG = 0

TAG_FILTER_HELP = (
    "Only records carrying this tag effectively (their own tags plus their owner's "
    "tags on the accounts they are booked on). A tag you can't use gives an empty "
    "result, as an unknown id does."
)


def filter_tag_id(db: Session, user, tag_id: Optional[int]) -> Optional[int]:
    """The tag a ``?tag=`` filter uses: None for no filter, else the id or ``NO_TAG``.

    Only a usable tag (``usable_tag_ids``) filters. Any other id, unknown or
    another user's, becomes ``NO_TAG``, so it gets an empty result, the same
    as an unknown id, never a 404 that would confirm it exists.
    """
    if tag_id is None:
        return None
    return tag_id if tag_id in usable_tag_ids(db, user) else NO_TAG


def effective_tag_criterion(model, tag_id: int):
    """Criterion: the account, transaction or recurring entry carries ``tag_id`` effectively."""
    if model is Account:
        return exists().where(account_tags.c.account_id == Account.id,
                              account_tags.c.tag_id == tag_id)
    link, column = LINKS[model]
    explicit = exists().where(link.c[column] == model.id, link.c.tag_id == tag_id)
    booked_on = []
    for name in EFFECTIVE_ACCOUNT_COLUMNS[model]:
        on_account = account_tags.c.account_id == getattr(model, name)
        if name in TRANSFER_ONLY_COLUMNS[model]:
            on_account = and_(model.transaction_type == TransactionType.TRANSFER, on_account)
        booked_on.append(on_account)
    # The record owner's tag on an account it is booked on.
    via_account = exists(
        select(account_tags.c.tag_id)
        .join(Tag, Tag.id == account_tags.c.tag_id)
        .where(account_tags.c.tag_id == tag_id, Tag.user_id == model.user_id, or_(*booked_on))
    )
    return or_(explicit, via_account)


def ids_with_effective_tag(db: Session, model, ids: Iterable[int], tag_id: int) -> Set[int]:
    """The ids among ``ids`` whose record carries ``tag_id`` effectively."""
    ids = list({i for i in ids if i is not None})
    if not ids:
        return set()
    return {row[0] for row in db.query(model.id).filter(
        model.id.in_(ids), effective_tag_criterion(model, tag_id))}
