"""A transaction that repeats: one request records a transaction and starts the
recurring entry it is the first occurrence of (STU-584, ``POST /transactions/repeating``).

The entry starts on the transaction's date (a card installment on the
statement close holding it, ``budget_entries._installment_on_close``), and the
transaction is linked to that first occurrence (``occurrence_date``, set here,
never by the client). The schedule then moves as Mark paid would have moved it
for the same record: past the first occurrence when the row is posted or is an
unposted card expense (Charged), and not at all for any other unposted row,
which stands for occurrence 1 until Mark paid posts it.

Nothing here commits. The locks follow ``core/locking.py``: the owner's budget
lock first, then the card (an installment's close), then the transaction's
accounts in ascending id and its allocations (``add_transaction``). The new
entry is invisible to anyone else until the caller commits, so it takes no row
lock.
"""
from dataclasses import dataclass
from datetime import datetime
from typing import List, Optional, Tuple, Union

from fastapi import HTTPException
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.core import locking
from app.core.stale_copy import next_version, refuse_stale_copy
from app.core.time import manila_today
from app.models.account import Account
from app.models.budget_entry import BudgetEntry, BudgetEntryType
from app.models.tag import Tag, transaction_tags
from app.models.transaction import Transaction, TransactionType
from app.models.user import User
from app.schemas.budget_entry import BudgetEntryCreate
from app.schemas.transaction import RepeatEdits, RepeatSchedule, TransactionCreate
from app.services import loans as loan_svc
from app.services import posting
from app.services.recurring_kinds import entry_kind
from app.services.tag_archive import annotate_tags

AUTOPAY_DUE_MESSAGE = ("Turn autopay on from the recurring entry, where you confirm the "
                       "payments it would post")
CARD_EXPENSE_KINDS = ("subscription", "installment", "bill")
NOT_CREATOR_MESSAGE = "Only the transaction's creator can make it repeat"
ALREADY_LINKED_MESSAGE = "This transaction already belongs to a recurring entry"
TRANSFER_MESSAGE = "A transfer can't be made to repeat; add a recurring transfer instead"


def _face(txn_in: TransactionCreate,
          account: Optional[Account]) -> Tuple[float, object, bool]:
    """The entry's ``(amount, currency, projected)``: the transaction's face, as
    ``add_transaction`` labels it, and whether it came from ``projected_*``.

    A transfer is ``amount`` in its source's currency. A debit or credit with a
    ``projected_amount`` is that figure in the face currency
    (``projected_currency``, else the ``currency`` sent, else the account's),
    unless the row is posted and that currency is the account's own: its
    ``projected_amount`` may predate a change of ``amount`` (STU-1002).
    Otherwise it is ``amount`` in the currency the row is stored in (the
    account's when posted, else the one sent)."""
    projected = (txn_in.projected_amount is not None
                 and txn_in.transaction_type != TransactionType.TRANSFER)
    if account is None:  # access is refused; only a refusal's location reads ``projected``
        return (txn_in.projected_amount if projected else txn_in.amount,
                txn_in.currency, projected)
    if txn_in.transaction_type == TransactionType.TRANSFER:
        return txn_in.amount, account.currency, False
    named = txn_in.currency if "currency" in txn_in.model_fields_set else None
    if projected:
        currency = txn_in.projected_currency or named or account.currency
        if not (txn_in.is_posted and currency == account.currency):
            return txn_in.projected_amount, currency, True
    if txn_in.is_posted:
        return txn_in.amount, account.currency, False
    return txn_in.amount, named or account.currency, False


@dataclass(frozen=True)
class _EntrySource:
    """What an entry is built from, whichever record it starts from: a
    transaction being recorded (``_source_from_create``) or a saved one being
    made to repeat. ``face_is_projected`` says the face came from
    ``projected_*``, so a refusal of ``amount`` or ``currency`` names those."""
    description: Optional[str]
    transaction_type: TransactionType
    amount: float
    currency: object
    date: datetime
    account_id: Optional[int]
    transfer_to_account_id: Optional[int]
    category_id: Optional[int]
    allocation_id: Optional[int]
    tag_ids: Optional[List[int]]
    face_is_projected: bool


def _source_from_create(txn_in: TransactionCreate,
                        account: Optional[Account]) -> _EntrySource:
    """The source of the entry a transaction being recorded starts."""
    amount, currency, projected = _face(txn_in, account)
    return _EntrySource(
        description=txn_in.description,
        transaction_type=txn_in.transaction_type,
        amount=amount,
        currency=currency,
        date=txn_in.transaction_date,
        account_id=txn_in.account_id,
        transfer_to_account_id=txn_in.transfer_to_account_id,
        category_id=txn_in.category_id,
        allocation_id=txn_in.allocation_id,
        tag_ids=txn_in.tag_ids,
        face_is_projected=projected,
    )


def _source_from_row(db: Session, txn: Transaction, owner: User,
                     account: Account) -> _EntrySource:
    """The source of the entry a saved debit or credit starts, read from the row
    as edited: its stripped description, its face (``projected_*`` when set,
    else ``amount`` and ``currency``), its account, category and envelope, and
    only the owner's own tags on it (anyone else's stay off the entry) that are
    not archived (STU-903: the row keeps its archived tags, the entry starts
    without them).

    A posted row whose projected currency is ``account``'s own (or absent)
    takes ``amount`` and ``currency``: its ``projected_amount`` may predate an
    edit of ``amount`` (STU-1001). ``account`` is read because an edit stores
    the ``currency`` it is sent, so the row's own label does not say."""
    tags = (db.query(Tag)
            .join(transaction_tags, Tag.id == transaction_tags.c.tag_id)
            .filter(transaction_tags.c.transaction_id == txn.id, Tag.user_id == owner.id)
            .order_by(Tag.id).all())
    tag_ids = [t.id for t in annotate_tags(db, tags) if not t.archived]
    projected = txn.projected_amount is not None and not (
        txn.is_posted and (txn.projected_currency or account.currency) == account.currency)
    return _EntrySource(
        description=(txn.description or "").strip(),
        transaction_type=txn.transaction_type,
        amount=txn.projected_amount if projected else txn.amount,
        currency=(txn.projected_currency or txn.currency) if projected else txn.currency,
        date=txn.transaction_date,
        account_id=txn.account_id,
        transfer_to_account_id=None,
        category_id=txn.category_id,
        allocation_id=txn.allocation_id,
        tag_ids=tag_ids,
        face_is_projected=projected,
    )


def _entry_in(source: _EntrySource, repeat: RepeatSchedule) -> BudgetEntryCreate:
    """The entry the transaction starts, as ``POST /budget-entries/`` would take it.
    Only the day fields and ``billing_kind`` the request named are passed, so
    their create defaults hold."""
    fields = {
        "name": source.description,
        "entry_type": (BudgetEntryType.INCOME
                       if source.transaction_type == TransactionType.CREDIT
                       else BudgetEntryType.EXPENSE),
        # The payments after the first: ``repeat.amount`` when sent, else the face.
        "amount": source.amount if repeat.amount is None else repeat.amount,
        "currency": source.currency,
        "cadence": repeat.cadence,
        "next_occurrence": source.date,
        "lead_time_days": 0,
        "end_mode": repeat.end_mode,
        "end_date": repeat.end_date,
        "max_occurrences": repeat.max_occurrences,
        "account_id": source.account_id,
        "transfer_to_account_id": (source.transfer_to_account_id
                                   if source.transaction_type == TransactionType.TRANSFER
                                   else None),
        "category_id": source.category_id,
        "allocation_id": source.allocation_id,
        "tag_ids": source.tag_ids,
    }
    if repeat.final_amount is not None:
        # The last payment's own amount (STU-658); the entry's rules refuse it
        # without a finite count.
        fields["final_amount"] = repeat.final_amount
    for name in ("anchor_day", "day_rule", "billing_kind"):
        if name in repeat.model_fields_set:
            fields[name] = getattr(repeat, name)
    try:
        return BudgetEntryCreate(**fields)
    except ValidationError as exc:
        raise RequestValidationError([
            {**error, "loc": _request_loc(error["loc"], source)}
            for error in exc.errors(include_url=False)]) from None


# Where each entry field comes from in the request, so a refusal names the field sent.
TRANSACTION_SOURCES = {
    "name": "description", "entry_type": "transaction_type", "next_occurrence": "transaction_date",
    "account_id": "account_id", "transfer_to_account_id": "transfer_to_account_id",
    "category_id": "category_id", "allocation_id": "allocation_id", "tag_ids": "tag_ids",
}


def _request_loc(loc: tuple, source: Union[_EntrySource, TransactionCreate]) -> tuple:
    """An entry-build error's location in the request body: ``("body", "transaction",
    field)`` for a field taken from the transaction (``amount`` and ``currency`` are
    ``projected_*`` when the face came from them), else ``("body", "repeat", ...)``,
    which also takes the entry-level checks (no field: the ends)."""
    if isinstance(source, TransactionCreate):
        source = _source_from_create(source, None)
    field, rest = (loc[0], tuple(loc[1:])) if loc else (None, ())
    if field in ("amount", "currency"):
        return ("body", "transaction",
                f"projected_{field}" if source.face_is_projected else field, *rest)
    if field in TRANSACTION_SOURCES:
        return ("body", "transaction", TRANSACTION_SOURCES[field], *rest)
    return ("body", "repeat", *loc)


def _link_first_occurrence(db: Session, entry: BudgetEntry, txn: Transaction,
                           account: Optional[Account]) -> None:
    """Link ``txn`` to the entry's first occurrence and move the schedule as Mark
    paid would for the same record: past it when the row is posted or is an
    unposted card expense (Charged), not at all for any other unposted row,
    which stands for occurrence 1 until Mark paid posts it. Not flushed."""
    occurrence = entry.next_occurrence
    txn.budget_entry_id = entry.id
    txn.is_recurring = True
    txn.recurrence_frequency = entry.cadence
    # The occurrence this row fulfils, set by the server as Mark paid sets it.
    txn.occurrence_date = occurrence
    if txn.is_posted or entry_kind(entry, account) in CARD_EXPENSE_KINDS:
        posting.advance_past(entry, occurrence)
        if not entry.is_active:
            # One payment and done: as Mark paid, a loan fed by it stops autopay.
            loan_svc.transfers_stopped(db, [entry.transfer_to_account_id])


def _turn_on_autopay(db: Session, entry: BudgetEntry, account: Optional[Account]) -> None:
    """Autopay on in the same commit, under the toggle's rules: a block is the
    toggle's refusal, and anything left due through Manila's today after the
    first record is a 422 (turning it on would post those payments unconfirmed)."""
    from app.routers.budget_entries import (
        ENDED_MESSAGE, PAUSED_MESSAGE, SETTLEMENT_BLOCK_MESSAGES)
    from app.services.forecast import unrecorded_occurrences

    block = posting.autopay_toggle_block(entry, account)
    if block == "card_installment":
        raise HTTPException(status_code=400,
                            detail="Review the installment to turn auto-post on")
    if block in ("ended", "paused"):
        raise HTTPException(status_code=409,
                            detail=ENDED_MESSAGE if block == "ended" else PAUSED_MESSAGE)
    if block is not None:
        raise HTTPException(status_code=400, detail=SETTLEMENT_BLOCK_MESSAGES[block])
    if unrecorded_occurrences(db, [entry], manila_today())[entry.id]:
        raise HTTPException(status_code=422, detail=AUTOPAY_DUE_MESSAGE)
    entry.auto_post_enabled = True
    entry.installment_reviewed_at = None


def create_repeating(db: Session, actor: User, txn_in: TransactionCreate,
                     repeat: RepeatSchedule) -> Tuple[Transaction, BudgetEntry]:
    """Add the entry, its first transaction, the advance and the autopay flag,
    without committing. Any refusal is raised before the caller commits, so the
    caller's rollback leaves nothing written."""
    from app.routers.budget_entries import add_budget_entry
    from app.routers.transactions import add_transaction

    locking.lock_owner_budgets(db, actor.id)
    account = db.get(Account, txn_in.account_id)
    entry = add_budget_entry(db, actor, _entry_in(_source_from_create(txn_in, account), repeat))
    txn = add_transaction(db, actor, txn_in.model_copy(update={"budget_entry_id": entry.id}))
    _link_first_occurrence(db, entry, txn, account)
    # The links and the schedule are read by query; the session does not autoflush.
    db.flush()
    if repeat.settlement == "autopay":
        _turn_on_autopay(db, entry, account)
        db.flush()
    return txn, entry


def make_repeat(db: Session, actor: User, txn: Transaction, edits: RepeatEdits,
                repeat: RepeatSchedule) -> Tuple[Transaction, BudgetEntry]:
    """Apply ``edits`` to a saved row, start the entry it is the first occurrence
    of and link it, without committing (STU-585, ``POST /transactions/{id}/repeat``).

    The caller holds the row as ``_locked_for_edit`` leaves it: the owner's
    budget lock, then the row. Checked in this order, so a refused caller learns
    nothing it could not already read: the edit right (404, as ``PUT``), the
    creator (400: the entry is the caller's), the version the edits name, when they
    name one (409 ``stale_copy``), an existing link (409), a transfer stored or
    edited to (400). The edits then go through ``PUT``'s own
    code, the entry is built from the edited row, and the row is linked as
    ``create_repeating`` links a new one. Any refusal is raised before the
    caller commits, so the caller's rollback leaves the row as it was."""
    from app.core.access import RecordAccess
    from app.routers.budget_entries import add_budget_entry
    from app.routers.transactions import apply_transaction_update

    if not RecordAccess(db, actor).permissions(txn)["can_edit"]:
        raise HTTPException(status_code=404, detail="Transaction not found")
    if txn.user_id != actor.id:
        raise HTTPException(status_code=400, detail=NOT_CREATOR_MESSAGE)
    # Before the link check: a row another request has linked since is a stale copy.
    if "expected_updated_at" in edits.model_fields_set:
        refuse_stale_copy(edits.expected_updated_at, txn.updated_at)
    if txn.budget_entry_id is not None:
        raise HTTPException(status_code=409, detail=ALREADY_LINKED_MESSAGE)
    if TransactionType.TRANSFER in (txn.transaction_type, edits.transaction_type):
        raise HTTPException(status_code=400, detail=TRANSFER_MESSAGE)

    txn = apply_transaction_update(db, actor, txn, edits)
    account = db.get(Account, txn.account_id)
    source = _source_from_row(db, txn, actor, account)
    entry = add_budget_entry(db, actor, _entry_in(source, repeat))
    _link_first_occurrence(db, entry, txn, account)
    # A second write to the row: left to the column's default, it would save the
    # database transaction's start time, which can be older than the version just set.
    txn.updated_at = next_version(txn.updated_at)
    # The links and the schedule are read by query; the session does not autoflush.
    db.flush()
    if repeat.settlement == "autopay":
        _turn_on_autopay(db, entry, account)
        db.flush()
    return txn, entry
