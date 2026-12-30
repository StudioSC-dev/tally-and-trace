from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File
from fastapi.responses import FileResponse
from sqlalchemy import and_, case, func, or_, tuple_
from sqlalchemy.orm import Session
from typing import Annotated, List, Literal, Mapping, Optional, Set, Union
from pydantic import Field
from app.core.conditional import conditional_get
from app.core import locking
from app.core.database import get_db
from app.core.auth import get_current_active_user
from app.core.idempotency import (
    ChangeOutcome, Idempotency, OrOutcome, finish, finish_change, idempotency_change,
    idempotency_deferred, require_version,
)
from app.core.access import (
    EDIT_ROLES,
    VIEW_ROLES,
    RecordAccess,
    can_edit_account,
    can_view_account,
    editable_account_ids,
    get_record_or_404,
    household_explicit_criterion,
    household_grants,
    readable_criterion,
    require_account,
    require_owned_ref,
    touches_accounts,
    touches_none,
    viewable_account_ids,
)
from app.core.tags import (
    TAG_FILTER_HELP, effective_tag_criterion, filter_tag_id, own_tag_ids,
    replace_own_tags,
)
from app.models.transaction import Transaction, TransactionType, pending_face, transfer_sides
from app.schemas.due_payment import DUE_CHANGED_HELP, EditConflict, payment_responses
from app.schemas.transaction import (
    DescriptionSuggestions, RepeatExisting, RepeatingCreate, TransactionCreate, TransactionEdit, TransactionOut, TransactionUpdate, TransactionListResponse,
    EditedTransaction, EditedTransactionOut, PeriodSummary, TransactionDeleted, TransactionResponse,
)
from app.schemas.budget_entry import RepeatingCreated, ScheduledList
from app.core.stale_copy import next_version, refuse_stale_copy
from app.core.redaction import (
    FULL, Redactor, displayed_description_criterion, full_view_criterion,
    serialize_entry, serialize_transaction, serialize_transactions,
)
from app.core.attachments import (
    RECEIPTS, STORED_PREFIX, new_receipt_filename, public_receipt_url, remove_stored_receipt,
    stored_receipt_path,
)
from app.models.account import Account, AccountType
from app.services.forecast import is_spending_wallet
from app.services import due_marker as due_marker_svc
from app.services import bill_due_again
from app.services import loans as loan_svc
from app.services import missed as missed_svc
from app.services import posting
from app.services import description_suggestions as suggestions_svc
from app.services import repeat as repeat_svc
from app.services import budget_periods
from app.services.statements import resolve_cycle_fields
from app.routers.accounts import _funding_account, _loan_or_404, _lock
from app.models.category import Category
from app.models.user import User
from app.models.budget_entry import BudgetEntry
from app.models.allocation import Allocation, AllocationType
from app.models.allocation import BudgetPeriodFrequency
from app.core.record_dates import record_date_max
from app.core.time import manila_today, naive_utc_now, utc_now
from app.routers.budget_entries import _attach_occurrence_counts, _wall_day
from datetime import date, datetime, time as dt_time, timedelta, timezone
from calendar import monthrange
from decimal import ROUND_HALF_UP, Decimal
from types import SimpleNamespace
import base64
import binascii
import json
import os
import sys
from app.core.config import settings
from app.core.context import RequestContext, request_context

router = APIRouter()

# References only a transaction's creator may set or clear (see update_transaction).
OWNER_REFERENCE_FIELDS = ("category_id", "allocation_id", "budget_entry_id")
ATTACHMENT_FIELDS = ("receipt_url", "invoice_url")

# Largest UTC offset in use (UTC+14): how far ahead of UTC a user's local "today" can reach.
_MAX_UTC_OFFSET = timedelta(hours=14)


def _D(value) -> Decimal:
    """Normalise a money value (float from a schema, Decimal from the ORM, or None) to Decimal."""
    return Decimal(str(value)) if value is not None else Decimal("0")


def _normalize_reference(reference: Optional[datetime]) -> datetime:
    """Naive UTC, to match the naive allocations.period_start/period_end columns.

    Aware values are converted to UTC first, as Postgres does when it stores them, so a
    row is classified the same way on create as on a later edit or delete. Stored
    timestamptz values read back aware and are converted to UTC here; naive inputs are
    assumed to be UTC, which holds while the session TimeZone is UTC.
    """
    value = reference or naive_utc_now()
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def _start_of_period(reference: datetime, frequency: BudgetPeriodFrequency) -> datetime:
    freq = frequency or BudgetPeriodFrequency.MONTHLY
    base = reference.replace(hour=0, minute=0, second=0, microsecond=0)
    if freq == BudgetPeriodFrequency.DAILY:
        return base
    if freq == BudgetPeriodFrequency.WEEKLY:
        return base - timedelta(days=base.weekday())
    if freq == BudgetPeriodFrequency.MONTHLY:
        return base.replace(day=1)
    if freq == BudgetPeriodFrequency.QUARTERLY:
        quarter = (base.month - 1) // 3
        month = quarter * 3 + 1
        return base.replace(month=month, day=1)
    return base


def _add_months(start: datetime, months: int) -> datetime:
    month_index = start.month - 1 + months
    year = start.year + month_index // 12
    month = month_index % 12 + 1
    day = min(start.day, monthrange(year, month)[1])
    return start.replace(year=year, month=month, day=day)


def _compute_period_end(start: datetime, frequency: BudgetPeriodFrequency) -> datetime:
    freq = frequency or BudgetPeriodFrequency.MONTHLY
    if freq == BudgetPeriodFrequency.DAILY:
        return start + timedelta(days=1)
    if freq == BudgetPeriodFrequency.WEEKLY:
        return start + timedelta(weeks=1)
    if freq == BudgetPeriodFrequency.MONTHLY:
        return _add_months(start, 1)
    if freq == BudgetPeriodFrequency.QUARTERLY:
        return _add_months(start, 3)
    return start


def _is_month_end(value: datetime) -> bool:
    return value.day == monthrange(value.year, value.month)[1]


def _cadence_anchor(start: datetime, end: datetime) -> int:
    """The day of the month a monthly or quarterly window ``[start, end)`` ends on, as
    intended (STU-795): its end's day, unless the end is a month's last day clamped
    below the start's day (Jan 31 to Feb 28, or Jan 30 to Feb 28), when it is the
    start's day. A fixed 30th (Jun 30 to Sep 30) stays the 30th."""
    if _is_month_end(end) and start.day > end.day:
        return start.day
    return end.day


def _next_period_end(end: datetime, frequency: BudgetPeriodFrequency,
                     anchor: Optional[int] = None) -> datetime:
    """The end of the window that starts at ``end``: one cadence step from it.

    A monthly or quarterly step ends on the ``anchor`` day (the budget's
    ``period_anchor_day``, STU-795), clamped to short months, so the cadence's day
    survives them: anchored on the 31st, Jan 31 gives Feb 28, then Mar 31; on the
    30th, Jun 30 gives Sep 30, then Dec 30. Without an anchor, ``end``'s day.
    """
    freq = frequency or BudgetPeriodFrequency.MONTHLY
    if freq not in (BudgetPeriodFrequency.MONTHLY, BudgetPeriodFrequency.QUARTERLY):
        return _compute_period_end(end, freq)
    day = anchor or end.day
    months = 1 if freq == BudgetPeriodFrequency.MONTHLY else 3
    month_index = end.month - 1 + months
    year = end.year + month_index // 12
    month = month_index % 12 + 1
    return end.replace(year=year, month=month, day=min(day, monthrange(year, month)[1]))


def _ensure_budget_period(allocation: Allocation, reference: Optional[datetime],
                          closed: Optional[List[tuple]] = None) -> bool:
    """Keep the allocation on the period containing now; report whether ``reference`` is in it.

    The active period is always the one containing the current date, never the one
    containing the triggering row. A missing ``period_start`` is initialised to it, and a
    stale period (``period_end`` <= now, including one whose missing end is derived from
    ``period_start``) is advanced to it with ``current_amount`` reset, as a normal roll
    does. That initialisation or roll is persisted even when the triggering row is then
    excluded, so an out-of-period row leaves the budget on the current period with a
    zero total rather than pinning it to the row's period.

    Users east of UTC send day-precision dates as midnight UTC of their local date, which
    can already be in the next UTC period. So a row at or after ``period_end`` but no
    later than now + ``_MAX_UTC_OFFSET`` (the horizon) advances the period to the one
    containing the row, with the same reset, and counts; rows still in the UTC period
    containing now are then historical, as for any earlier period. A period that starts
    within the horizon is treated as started; one that starts beyond it has not, so it
    is left alone and its rows are excluded. The period is never rewound. ``reference``
    counts only if it falls inside the resulting period and that period has started;
    earlier (historical) rows and rows beyond the horizon in a later period (future) are
    excluded.

    Each window a roll passes, the one left and every one skipped, is appended to
    ``closed`` as ``(start, end)`` when it is given (STU-795), including one an
    early roll leaves before it has ended. A roll steps by ``_next_period_end`` on
    the allocation's ``period_anchor_day``; a monthly or quarterly budget without one
    takes it from the window it first rolls past (``_cadence_anchor``) and keeps it.
    """
    frequency = allocation.period_frequency or BudgetPeriodFrequency.MONTHLY
    normalized_reference = _normalize_reference(reference)
    now = naive_utc_now()
    horizon = now + _MAX_UTC_OFFSET

    period_start = allocation.period_start
    period_end = allocation.period_end
    if period_start:
        period_start = _normalize_reference(period_start)
    if period_end:
        period_end = _normalize_reference(period_end)

    period_changed = False

    if period_start is None:
        period_start = _start_of_period(now, frequency)
        period_end = _compute_period_end(period_start, frequency)
        period_changed = True
    elif period_end is None:
        period_end = _compute_period_end(period_start, frequency)

    cadenced = frequency in (BudgetPeriodFrequency.MONTHLY, BudgetPeriodFrequency.QUARTERLY)
    anchor = allocation.period_anchor_day if cadenced else None

    def advance(start: datetime, end: datetime) -> tuple:
        nonlocal anchor
        if closed is not None:
            closed.append((start, end))
        if cadenced and anchor is None:
            anchor = _cadence_anchor(start, end)
        return end, _next_period_end(end, frequency, anchor)

    while now >= period_end:
        period_start, period_end = advance(period_start, period_end)
        period_changed = True

    while period_end <= normalized_reference <= horizon:
        period_start, period_end = advance(period_start, period_end)
        period_changed = True

    if period_changed:
        allocation.current_amount = Decimal("0")
        allocation.period_start = period_start
        allocation.period_end = period_end
        if anchor is not None and allocation.period_anchor_day != anchor:
            allocation.period_anchor_day = anchor

    if normalized_reference < period_start or normalized_reference >= period_end or period_start > horizon:
        return False

    allocation.period_start = period_start
    allocation.period_end = period_end
    return True


def _require_account(db: Session, user: User, account_id: Optional[int], detail: str,
                     owner: Optional[User] = None) -> None:
    """404 with ``detail`` unless the caller may change the account (a None id is skipped).

    With ``owner`` (the record's creator) the owner must be able to change it too,
    so an edit never moves a record onto an account its owner can't reach.
    """
    require_account(db, user, account_id, detail, owner=owner)


def recheck_stored_transaction(db: Session, user: User, txn: Mapping,
                               owner: Optional[User] = None) -> None:
    """A replay's recheck of ``add_transaction``'s account checks (STU-832) on a stored
    transaction (its JSON): a transfer's source, then its destination, else its account,
    each a 404 as a new create would answer; a stored transfer missing either leg is
    that leg's 404, never a skipped check. ``owner``, the row's owner when not the caller, must
    still hold an edit role too."""
    if txn.get("transaction_type") == TransactionType.TRANSFER.value:
        _require_stored(db, user, txn.get("transfer_from_account_id"),
                        "Source account not found", owner)
        _require_stored(db, user, txn.get("transfer_to_account_id"),
                        "Destination account not found", owner)
    else:
        # A stored answer naming no account keeps the previous behaviour: the check is
        # skipped, as ``require_account`` skips None (AC5 keeps the existing suite as is).
        require_account(db, user, txn.get("account_id"), "Account not found", owner=owner)


def _require_stored(db: Session, user: User, account_id: Optional[int], detail: str,
                    owner: Optional[User] = None) -> None:
    """``require_account`` on an account id a stored answer must name: one it lacks is
    the same 404, never a skipped check (STU-832)."""
    if account_id is None:
        raise HTTPException(status_code=404, detail=detail)
    require_account(db, user, account_id, detail, owner=owner)


# A new recurring entry's account checks, in ``add_budget_entry``'s order.
STORED_ENTRY_CHECKS = (
    ("account_id", "Account not found"),
    ("overflow_account_id", "Overflow account not found"),
    ("transfer_to_account_id", "Transfer destination account not found"),
)


def recheck_stored_entry(db: Session, user: User, entry: Mapping) -> None:
    """A replay's recheck of ``add_budget_entry``'s account checks (STU-832) on a stored
    recurring entry (its JSON): its account, its overflow account, then its transfer
    destination, each a 404 as a new create would answer. An entry with no account
    has none to check."""
    for column, detail in STORED_ENTRY_CHECKS:
        require_account(db, user, entry.get(column), detail)


def transaction_replay_meta(txn: Transaction) -> dict:
    """A transaction's replay metadata (STU-832): its type and accounts, both legs of a
    transfer, stored with the answer independently of its body."""
    kind = txn.transaction_type
    return {"id": txn.id, "transaction_type": getattr(kind, "value", kind),
            "account_id": txn.account_id,
            "transfer_from_account_id": txn.transfer_from_account_id,
            "transfer_to_account_id": txn.transfer_to_account_id}


def entry_replay_meta(entry) -> dict:
    """A recurring entry's replay metadata (STU-832): the accounts it touches."""
    return {"id": entry.id, **{column: getattr(entry, column)
                               for column, _ in STORED_ENTRY_CHECKS}}


def _usable(user: User, owner: Optional[User], account: Optional[Account]) -> bool:
    """Whether a record owned by ``owner`` may touch ``account`` when ``user`` writes it."""
    return (account is not None and can_edit_account(user, account)
            and (owner is None or can_edit_account(owner, account)))


LOAN_PAYMENT_FIXED_FIELDS = (
    "transaction_type", "account_id", "transfer_from_account_id", "transfer_to_account_id",
    "currency",
)


def _money_changed(requested: dict, field: str, current, *, none_is_zero: bool = False) -> bool:
    """Whether ``field`` is in the request with a value other than ``current``."""
    if field not in requested:
        return False
    new = requested[field]
    if none_is_zero:
        new, current = new or 0, current or 0
    if new is None or current is None:
        return new is not current
    return Decimal(str(new)) != Decimal(str(current))


def _validate_loan_payment_edit(db: Session, user: User, txn: Transaction, requested: dict) -> None:
    """Keep the loan endpoints' rules on a loan payment edited through this API.

    Its type, accounts and currency are fixed (so a prepayment can never land
    on a fixed loan). The money checks run only when the amount or fee changes, or the
    payment is posted: the result is re-checked against the loan with the
    payment's old effect reversed, and its principal is held to what is owed
    only if the edited row is posted, so a pending payment above the current
    owed amount can still be edited but not posted. A prepayment keeps the
    prepayment endpoint's rules: no interest, and it is not posted (or its
    amount changed while posted) once the loan is ``fixed``.

    Posting the row, or changing its money while it is posted, also re-runs the
    account checks against the accounts as they are now: the destination is
    still a loan, the funding account is still one the caller may use to fund
    it, and the two share a currency. A scheduled payment is held to the rule
    for a transfer into a loan (``_loan_payment_source``: a card or a spending
    wallet may fund it); a prepayment to the prepayment endpoint's
    (``_funding_account``).
    """
    for field in LOAN_PAYMENT_FIXED_FIELDS:
        if field in requested and requested[field] != getattr(txn, field):
            raise HTTPException(
                status_code=400,
                detail="A loan payment's type, accounts and currency cannot be changed; "
                       "delete and re-record the loan payment instead",
            )
    loan = db.query(Account).filter(Account.id == txn.transfer_to_account_id).first()
    old_posted = bool(txn.is_posted)
    posted = bool(requested.get("is_posted", old_posted))
    amount_changed = _money_changed(requested, "amount", txn.amount)
    fee_changed = _money_changed(requested, "transfer_fee", txn.transfer_fee, none_is_zero=True)
    if posted and (not old_posted or amount_changed or fee_changed):
        loan = _loan_or_404(db, user, txn.transfer_to_account_id, edit=True)
        if txn.loan_payment_kind == loan_svc.PREPAYMENT:
            funding = _funding_account(
                db, user, txn.transfer_from_account_id, "from_account_id", loan.id)
        else:
            funding = _loan_payment_source(db, user, txn.transfer_from_account_id, loan)
        try:
            loan_svc.check_currency(loan, funding)
        except loan_svc.LoanError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    if txn.loan_payment_kind == loan_svc.PREPAYMENT:
        interest = requested.get("transfer_fee", txn.transfer_fee)
        if interest is not None and Decimal(str(interest)) != 0:
            raise HTTPException(
                status_code=400,
                detail="A prepayment is extra principal and carries no interest",
            )
        if (posted and (not old_posted or amount_changed)
                and loan_svc.amortization_of(loan) == loan_svc.FIXED):
            raise HTTPException(
                status_code=400,
                detail="Prepayment is not available on a fixed loan (its schedule is the bank's)",
            )
    if not (amount_changed or fee_changed or (posted and not old_posted)):
        return
    try:
        loan_svc.check_edited_payment(
            loan,
            old_principal=txn.amount,
            old_posted=old_posted,
            posted=posted,
            principal=requested.get("amount", txn.amount),
            interest=requested.get("transfer_fee", txn.transfer_fee),
        )
    except loan_svc.LoanError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _loan_payment_source(db: Session, user: User, source_id: int, loan: Account) -> Account:
    """The account a transfer into ``loan`` comes from, if it may pay it through this API.

    Access is checked first (404). A generic or recurring transfer into a loan
    may come from any account the caller can use except the loan itself or
    another loan: a credit card or a spending wallet may fund it, as either may
    fund any other transfer (the forecast bills a card-funded payment on the
    card's statement and treats a wallet-funded one as moving no projection
    cash). A card without billing cycle settings may not: no statement bills
    it, so a payment from it would settle the loan without any cash ever
    leaving. The loan endpoints keep their stricter funding rules
    (``_funding_account``).
    """
    if source_id == loan.id:
        raise HTTPException(status_code=400,
                            detail="transfer_from_account_id cannot be the account itself")
    source = db.query(Account).filter(Account.id == source_id).first()
    if not source or not can_edit_account(user, source):
        raise HTTPException(status_code=404, detail="Source account not found")
    if source.account_type == AccountType.LOAN:
        raise HTTPException(status_code=400,
                            detail="A loan cannot be paid from another loan")
    if source.account_type == AccountType.CREDIT and resolve_cycle_fields(source) is None:
        raise HTTPException(status_code=400,
                            detail="A credit card pays a loan only once it has billing cycle "
                                   "settings (a statement close or due day); set them first")
    return source


def _loan_payment_stamp(db: Session, user: User, loan: Account, source_id: int, *,
                        currency, principal, interest, posted: bool) -> dict:
    """The fields that make a transfer into ``loan`` a scheduled loan payment.

    Money paid into a loan through this API (a plain transfer, a transfer edited
    so it lands in a loan, or a recurring transfer entry being materialised) is
    a scheduled payment: it is stamped ``loan_payment_kind`` "scheduled", so once
    posted it settles its due date (services/loans.py) and the loan-payment edit
    rules apply to it afterwards. Extra principal is recorded only through the
    loan-prepayment endpoint.

    The checks are the loan-payment endpoint's except for the source's type
    (``_loan_payment_source``: a card or a spending wallet may fund it, another
    loan may not): the source is in the loan's currency, the row is in that
    currency too (``currency``, when the caller gave one), principal and
    interest are whole cents and move some money, and a posted payment's
    principal fits what is owed. The row is new to this loan (a new transfer,
    or an edit that newly points a row at it), so it has no old effect on the
    loan to reverse and what is owed is the loan's balance as it stands, for
    the split as for the check. The loan and source account are locked first,
    as the endpoint does. Nothing is written.

    With ``interest`` None (the caller gave no fee) the amount is split as the
    loan-payment endpoint proposes (``loan_svc.split_payment``): interest a
    month at the loan rate, principal the rest, the cash moved unchanged. A
    fee the caller gave is its own split and is kept.
    """
    funding = _loan_payment_source(db, user, source_id, loan)
    _lock(db, loan, funding)
    if currency is not None and currency != loan.currency:
        raise HTTPException(status_code=400,
                            detail="A loan payment's currency must match the loan's currency")
    try:
        loan_svc.check_currency(loan, funding)
        if interest is None and principal is not None:
            principal, interest = loan_svc.split_payment(loan, principal)
        principal, interest = loan_svc.check_edited_payment(
            loan, old_principal=0, old_posted=False, posted=posted,
            principal=principal, interest=interest)
    except loan_svc.LoanError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return dict(amount=principal, transfer_fee=interest, currency=loan.currency,
                loan_payment_kind=loan_svc.SCHEDULED)


def _stamp_loan_payment(db: Session, user: User, transaction: TransactionCreate,
                        transaction_data: dict, source: Account, loan: Account) -> None:
    """Make a new transfer into a loan a scheduled loan payment (``_loan_payment_stamp``)."""
    transaction_data.update(_loan_payment_stamp(
        db, user, loan, source.id,
        currency=transaction.currency if "currency" in transaction.model_fields_set else None,
        principal=transaction.amount,
        interest=(transaction.transfer_fee
                  if "transfer_fee" in transaction.model_fields_set else None),
        posted=transaction.is_posted))


def _stamp_retargeted_loan_payment(db: Session, user: User, txn: Transaction,
                                   requested: dict) -> dict:
    """The stamp for an edit that newly points an unmarked row at a loan, or {}.

    A row with no ``loan_payment_kind`` (a transfer to another account, or a
    debit or credit) that the edit turns into a transfer into a loan gets the
    same classification and checks as a new one, before anything is changed.
    Without it the posted row would not settle its due date and the payable
    would be charged again. The row has no old effect on that loan, so it is
    validated against the loan as it stands. With no fee in the request
    (missing or null), the row's stored fee is not reused as interest: the
    request's amount, else the cash the row already moves (its amount plus a
    transfer's fee), is split into principal and interest as for a new payment
    without a fee. A fee the request gives is its own split and is kept.

    A row that was already a transfer into that same loan (a legacy unmarked
    payment) is stamped only when the edit posts it
    (``_stamp_posted_legacy_loan_payment``); unposting it is refused. Any other
    edit leaves it unmarked, so it is edited as a plain transfer and, like
    every legacy row, never counts toward ``payments_made`` (its payment is in
    ``loan_payments_made_offset``). Stamping it would count it a second time.
    So every transfer into a loan recorded through the API carries a kind,
    except a legacy row an otherwise unchanged edit leaves as it is. A legacy
    row moved out of its loan and back in is a retargeting edit, so it is
    stamped and counted again: the loan's offset must then be lowered.
    """
    if txn.loan_payment_kind:
        return {}
    if requested.get("transaction_type", txn.transaction_type) != TransactionType.TRANSFER:
        return {}
    loan_id = requested.get("transfer_to_account_id", txn.transfer_to_account_id)
    loan = db.query(Account).filter(Account.id == loan_id).first() if loan_id else None
    if loan is None or loan.account_type != AccountType.LOAN:
        return {}
    source_id = requested.get("transfer_from_account_id", txn.transfer_from_account_id)
    if source_id is None:
        return {}  # rejected below as a transfer without a source
    if (txn.transaction_type == TransactionType.TRANSFER
            and txn.transfer_to_account_id == loan.id):
        return _stamp_posted_legacy_loan_payment(db, user, txn, requested, loan, source_id)
    interest = requested.get("transfer_fee")
    principal = requested.get("amount")
    if interest is None and principal is None:
        # The total to split is the cash the row already moves.
        principal = _D(txn.amount)
        if txn.transaction_type == TransactionType.TRANSFER:
            principal += _D(txn.transfer_fee or 0)
    elif principal is None:
        principal = txn.amount
    return _loan_payment_stamp(
        db, user, loan, source_id,
        currency=requested.get("currency"),
        principal=principal,
        interest=interest,
        posted=bool(requested.get("is_posted", txn.is_posted)))


def _stamp_posted_legacy_loan_payment(db: Session, user: User, txn: Transaction,
                                      requested: dict, loan: Account, source_id: int) -> dict:
    """The stamp for posting a legacy unmarked planned payment into ``loan``, or {}.

    Posting it makes it a scheduled payment (as a new one is), so it settles
    its due date instead of leaving that due date projected again. It is
    validated as a new payment with the amount and fee the request gives,
    else the stored ones (an explicit ``transfer_fee`` of null keeps the
    stored fee). It is never re-split: a stored fee of 0 stays 0.

    Unposting a legacy posted payment is refused: its payment is already in
    ``loan_payments_made_offset``, so the planned row would then cover a due
    date that was already paid. Any other edit leaves the row unmarked.
    """
    if txn.is_posted:
        if "is_posted" in requested and not requested["is_posted"]:
            raise HTTPException(
                status_code=400,
                detail="A posted loan payment recorded before payment tracking cannot be "
                       "unposted: it is already counted in the loan's payments made. "
                       "Correct it by editing the posted payment instead",
            )
        return {}
    if not requested.get("is_posted"):
        return {}
    principal = requested.get("amount")
    if principal is None:
        principal = txn.amount
    interest = requested.get("transfer_fee")
    if interest is None:
        interest = txn.transfer_fee if txn.transfer_fee is not None else 0
    return _loan_payment_stamp(
        db, user, loan, source_id,
        currency=requested.get("currency"),
        principal=principal,
        interest=interest,
        posted=True)


RECEIVED_AMOUNT_REQUIRED = "Enter the amount received"


def _received_amount(source: Account, destination: Account, *, amount, received,
                     posted: bool) -> Optional[Decimal]:
    """The ``received_amount`` to store on a transfer ``source`` -> ``destination``.

    The only place a transfer's account currencies are read (balances use the
    stored figures, ``transfer_sides``). Between accounts in one currency it is
    stored as null: a value equal to ``amount`` is dropped, any other is
    refused. Across currencies a credit card may be paid (STU-303: the card
    takes the figure received, in its own currency) but never draws money (a
    cash advance stays in the card's currency), and a posted transfer needs a
    figure greater than 0; an unposted one may leave it empty until it is
    posted (its card side is then estimated, ``statements.payment_received``).
    """
    if source.currency == destination.currency:
        if received is None or _D(received) == _D(amount):
            return None
        raise HTTPException(
            status_code=400,
            detail="Both accounts are in the same currency, so the amount received is the "
                   "amount sent; leave it empty")
    if source.account_type == AccountType.CREDIT:
        raise HTTPException(
            status_code=400,
            detail="A credit card only sends money in its own currency")
    if received is None or _D(received) <= 0:
        if posted:
            raise HTTPException(status_code=400, detail=RECEIVED_AMOUNT_REQUIRED)
        return None
    return _D(received)


def _received_amount_for_update(db: Session, txn: Transaction, requested: dict):
    """``(changed, value)``: the ``received_amount`` an edit leaves on ``txn``.

    Checked as for a new transfer (``_received_amount``) against the accounts,
    amount and posting the edit leaves, with the request's figure, else the
    stored one. A row that stops being a transfer keeps none. Between accounts
    in one currency an edit that names no figure clears a stored one only when
    it changes either account; one that keeps both leaves it alone (it can
    exist only on a row whose account currency changed outside the API), so an
    unrelated edit never moves a balance. Across currencies the rule is
    checked only when the edit names a figure, changes either account, or
    posts the row. Accounts that are missing are left for the later checks to
    report.
    """
    if requested.get("transaction_type", txn.transaction_type) != TransactionType.TRANSFER:
        return txn.received_amount is not None, None
    source_id = requested.get("transfer_from_account_id", txn.transfer_from_account_id)
    destination_id = requested.get("transfer_to_account_id", txn.transfer_to_account_id)
    source = db.get(Account, source_id) if source_id else None
    destination = db.get(Account, destination_id) if destination_id else None
    if source is None or destination is None:
        return False, None
    given = "received_amount" in requested
    retargeted = (txn.transaction_type != TransactionType.TRANSFER
                  or source_id != txn.transfer_from_account_id
                  or destination_id != txn.transfer_to_account_id)
    if source.currency == destination.currency and not given:
        # Retargeted into one currency: the stored figure no longer applies.
        return retargeted and txn.received_amount is not None, None
    posting = bool(requested.get("is_posted", txn.is_posted)) and not txn.is_posted
    if not (given or retargeted or posting):
        # Nothing the rule judges changes (a legacy row whose account currency
        # changed outside the API still takes metadata edits).
        return False, None
    value = _received_amount(
        source, destination,
        amount=requested.get("amount", txn.amount),
        received=requested["received_amount"] if given else txn.received_amount,
        posted=bool(requested.get("is_posted", txn.is_posted)))
    stored = txn.received_amount
    changed = (value is None) != (stored is None) or (
        value is not None and _D(value) != _D(stored))
    return changed, value


def foreign_post_detail(account: Account) -> str:
    return f"Enter the amount in {account.currency.value} to post this foreign purchase"


def exchange_rate(actual, face) -> Optional[Decimal]:
    """``actual / face`` to 6 places (the ``exchange_rate`` column), or None for no face."""
    if face is None or _D(face) == 0:
        return None
    return (_D(actual) / _D(face)).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)


def _currency_on_create(transaction: TransactionCreate, data: dict,
                        account: Account) -> None:
    """Label a new debit or credit and record its face, as posting a row does.

    The face currency is ``projected_currency``, else the ``currency`` sent,
    else the account's. An omitted ``projected_currency`` (with a
    ``projected_amount``) or ``original_currency`` (with an
    ``original_amount``) defaults to it.

    An unposted row keeps its face unconverted: it is labelled in the
    account's currency when the face is, else in the ``currency`` sent (the
    face's own label), or the account's when none was sent.

    A posted row is always labelled in the account's currency. When its face
    is foreign, ``amount`` is the actual figure in the account's currency and
    must be greater than 0, else 400. With a face figure in
    ``projected_amount``, ``projected_*`` hold the face and ``original_*`` and
    ``exchange_rate`` are filled from it where the request sent none. Without
    one, ``amount`` is all there is: ``projected_*`` are cleared, so no row
    keeps a ``projected_currency`` without its figure.
    """
    sent = transaction.model_fields_set
    named = transaction.currency if "currency" in sent else None
    face_currency = transaction.projected_currency or named or account.currency
    if transaction.projected_amount is not None and transaction.projected_currency is None:
        data["projected_currency"] = face_currency
    if transaction.original_amount is not None and transaction.original_currency is None:
        data["original_currency"] = face_currency
    if not transaction.is_posted:
        data["currency"] = (account.currency if face_currency == account.currency
                            else named or account.currency)
        return
    data["currency"] = account.currency
    if face_currency == account.currency:
        return
    if _D(transaction.amount) <= 0:  # only 0 gets here: a negative amount is a 422
        raise HTTPException(status_code=400, detail=foreign_post_detail(account))
    if transaction.projected_amount is None:
        data["projected_currency"] = None  # also clears a client-sent one
        return
    # ``projected_*`` already hold (projected_amount, face_currency): the
    # currency was sent as the face's or defaulted to it above.
    if "original_amount" not in sent:
        data["original_amount"] = transaction.projected_amount
    if "original_currency" not in sent:
        data["original_currency"] = face_currency
    if "exchange_rate" not in sent:
        data["exchange_rate"] = exchange_rate(transaction.amount, transaction.projected_amount)


def _foreign_post_on_update(db: Session, txn: Transaction, requested: dict) -> dict:
    """The fields posting ``txn`` sets when its face is foreign, checked before any write.

    Only an edit that posts an unposted debit or credit is judged. Its face
    (``pending_face``, with the request's ``projected_*`` and the stored
    ``currency``, read before the request normalises it to the account's; the
    request's ``currency`` when the edit moves the row to another account) is
    compared with the account the edit leaves. When the face currency is
    not the account's, the request must carry ``amount`` greater than 0,
    else 400: that actual figure goes into ``amount``, ``currency`` becomes
    the account's, ``projected_*`` keep (or, when null, record) the face so
    a later revert never reads the actual figure as the face, and
    ``original_*`` and ``exchange_rate`` are filled
    from the face where the request sent none. Reverting never comes here:
    it leaves ``amount`` as posted.
    """
    if not requested.get("is_posted") or txn.is_posted:
        return {}
    if requested.get("transaction_type", txn.transaction_type) == TransactionType.TRANSFER:
        return {}
    account_id = requested.get("account_id", txn.account_id)
    account = db.get(Account, account_id)
    if account is None:
        return {}  # reported by the later checks
    edited = SimpleNamespace(
        projected_amount=requested.get("projected_amount", txn.projected_amount),
        projected_currency=requested.get("projected_currency", txn.projected_currency),
        # On the same account, the stored currency, never the request's: a
        # client posting the actual figure sends the account's currency, which
        # would erase a face held in ``currency`` alone. A post that also moves
        # the row reads the request's: the stored one named the old account's.
        currency=(txn.currency if account_id == txn.account_id
                  else requested.get("currency", txn.currency)),
        amount=txn.amount)
    face, face_currency = pending_face(edited)
    if face_currency is None or face_currency == account.currency:
        return {}
    actual = requested.get("amount")
    if actual is None or _D(actual) <= 0:
        raise HTTPException(status_code=400, detail=foreign_post_detail(account))
    # The actual figure is in the account's currency, so the row is labelled
    # in it; the face stays in ``projected_*``.
    filled = {"projected_amount": face, "projected_currency": face_currency,
              "currency": account.currency}
    if "original_amount" not in requested:
        filled["original_amount"] = face
    if "original_currency" not in requested:
        filled["original_currency"] = face_currency
    if "exchange_rate" not in requested:
        filled["exchange_rate"] = exchange_rate(actual, face)
    return filled


def _revert_provenance(db: Session, txn: Transaction, requested: dict) -> dict:
    """The fields reverting ``txn`` sets, so its retained ``amount`` is never converted.

    Only an edit that reverts a posted debit or credit is judged. ``amount``
    stays as posted (an actual figure in the account's currency). When no
    ``projected_amount`` holds a face figure, ``pending_face`` reads that
    ``amount`` as the face, in ``projected_currency`` or else ``currency``;
    a posted row with a foreign ``currency`` and no projected figure would
    have its actual figure converted again. Its face currency is set to the
    account's, so the forecast reads ``amount`` as it is.

    No create produces such a row after STU-341. It still guards legacy rows,
    and posted rows edited by PUT to a foreign ``currency`` or to a null
    ``projected_amount``.
    """
    if requested.get("is_posted", True) or not txn.is_posted:
        return {}
    if requested.get("transaction_type", txn.transaction_type) == TransactionType.TRANSFER:
        return {}
    if requested.get("projected_amount", txn.projected_amount) is not None:
        return {}
    account = db.get(Account, requested.get("account_id", txn.account_id))
    if account is None:
        return {}
    face_currency = (requested.get("projected_currency", txn.projected_currency)
                     or requested.get("currency", txn.currency))
    if face_currency is None or face_currency == account.currency:
        return {}
    return {"projected_currency": account.currency}


def _posting_figure(db: Session, txn: Transaction) -> Optional[str]:
    """The one figure posting ``txn`` needs: ``amount``, ``received_amount`` or None.

    ``amount`` for a debit or credit whose face currency (``pending_face``) is
    not its account's, ``received_amount`` for a transfer between accounts in
    different currencies.
    """
    if txn.transaction_type == TransactionType.TRANSFER:
        source = db.get(Account, txn.transfer_from_account_id) if txn.transfer_from_account_id else None
        destination = db.get(Account, txn.transfer_to_account_id) if txn.transfer_to_account_id else None
        if source is not None and destination is not None and source.currency != destination.currency:
            return "received_amount"
        return None
    account = db.get(Account, txn.account_id) if txn.account_id else None
    face_currency = pending_face(txn)[1]
    if account is not None and face_currency is not None and face_currency != account.currency:
        return "amount"
    return None


def _owner_exemption_allows(db: Session, txn: Transaction, requested: dict) -> bool:
    """Whether a request fits the account owner exemption's narrow shape.

    Exactly ``{is_posted}``; or, to post an unposted row, ``{is_posted: true}``
    plus the one figure the row needs (``_posting_figure``). Reverting stays
    ``{is_posted}`` only.
    """
    keys = set(requested)
    if keys == {"is_posted"}:
        return True
    if "is_posted" not in keys or requested["is_posted"] is not True or txn.is_posted:
        return False
    figure = _posting_figure(db, txn)
    return figure is not None and keys == {"is_posted", figure}


def _configured_category_ids(allocation: Allocation) -> Set[int]:
    """The category ids a budget's configuration names, ignoring any that aren't ids."""
    return budget_periods.category_ids(allocation)


def _get_budget_allocations_for_transaction(
    db: Session,
    *,
    user_id: int,
    allocation_id: Optional[int],
    category_id: Optional[int],
    account_id: Optional[int] = None,
) -> List[Allocation]:
    """The owner's budgets a row with these references counts toward.

    A budget counts the row it is linked to (``allocation_id``) whatever its category
    or account, and a row in one of its categories when it names no accounts or the
    row is on one of them (``budget_periods.counts``, STU-795).

    Read with ``populate_existing``, so a configuration another write changed is
    never served from the session. That overwrites unflushed changes on any
    allocation it loads, so every discovery runs before the first recompute.
    """
    allocations: List[Allocation] = []
    seen: Set[int] = set()

    if allocation_id:
        allocation = (
            db.query(Allocation)
            .filter(
                Allocation.id == allocation_id,
                Allocation.user_id == user_id,
                Allocation.allocation_type == AllocationType.BUDGET,
            )
            .populate_existing()
            .first()
        )
        if allocation:
            allocations.append(allocation)
            seen.add(allocation.id)

    if category_id is not None:
        candidate_budgets = (
            db.query(Allocation)
            .filter(
                Allocation.user_id == user_id,
                Allocation.allocation_type == AllocationType.BUDGET,
            )
            .populate_existing()
            .all()
        )
        for allocation in candidate_budgets:
            if allocation.id in seen:
                continue
            if budget_periods.counts(allocation, allocation_id=None, category_id=category_id,
                                     account_id=account_id):
                allocations.append(allocation)
                seen.add(allocation.id)

    return allocations


def _counted_allocations(db: Session, *, user_id: int, transaction_type, amount, is_posted,
                         allocation_id: Optional[int],
                         category_id: Optional[int],
                         account_id: Optional[int] = None) -> List[Allocation]:
    """The budgets a row counts toward: none unless it is a posted debit or credit,
    whatever its amount (a zero one included, as reads count it, STU-795)."""
    if not is_posted or transaction_type not in budget_periods.COUNTED_TYPES:
        return []
    return _get_budget_allocations_for_transaction(
        db, user_id=user_id, allocation_id=allocation_id, category_id=category_id,
        account_id=account_id)


def _lock_allocations(db: Session, allocations: List[Allocation]) -> List[Allocation]:
    """Lock each allocation ``FOR NO KEY UPDATE`` in ascending id, refreshed (STU-226)."""
    locked: List[Allocation] = []
    for allocation_id in sorted({a.id for a in allocations}):
        allocation = (db.query(Allocation).filter(Allocation.id == allocation_id)
                      .with_for_update(key_share=True).populate_existing().one_or_none())
        if allocation is not None:
            locked.append(allocation)
    return locked


def _recompute_budget_total(db: Session, allocation: Allocation,
                            references: List[Optional[datetime]]) -> None:
    """Set a budget's total to the sum of the rows in its active period (STU-222).

    The period is kept current for each reference (a write's old and new row
    dates, or None for now) by ``budget_periods.roll``, which also stores every
    window it closes (STU-795); rolls only move forward, so several references
    are safe. The total is then the owner's posted debits less credits dated in
    ``[period_start, period_end)`` that the budget counts (its own rows, and
    rows in one of its categories on one of its accounts when it names any),
    each row once, never below 0. A period that has not started (it starts
    beyond the horizon) totals 0. A row outside the period does not stop the
    recompute: the period is re-summed whatever triggered it, so a drifted total
    is corrected. Flushed before and after, so the sum sees the write and
    nothing later can discard the total.
    """
    db.flush()
    budget_periods.roll(db, allocation, references)
    frequency = allocation.period_frequency or BudgetPeriodFrequency.MONTHLY
    start = _normalize_reference(allocation.period_start)
    end = (_normalize_reference(allocation.period_end) if allocation.period_end
           else _compute_period_end(start, frequency))
    horizon = naive_utc_now() + _MAX_UTC_OFFSET
    total = Decimal("0")
    if start <= horizon:
        signed = case(
            (Transaction.transaction_type == TransactionType.DEBIT, Transaction.amount),
            (Transaction.transaction_type == TransactionType.CREDIT, -Transaction.amount),
            else_=0,
        )
        summed = (
            db.query(func.coalesce(func.sum(signed), 0))
            .filter(
                Transaction.is_posted.is_(True),
                Transaction.transaction_type.in_([TransactionType.DEBIT, TransactionType.CREDIT]),
                Transaction.transaction_date >= start,
                Transaction.transaction_date < end,
                budget_periods.membership_criterion(allocation),
            )
            .scalar()
        )
        total = max(Decimal("0"), _D(summed))
    allocation.current_amount = total
    allocation.updated_at = utc_now()  # allocations.updated_at is timestamptz
    db.flush()

def transaction_list_query(
    db: Session, current_user: User, *,
    account_ids: Optional[List[int]] = None,
    category_ids: Optional[List[int]] = None,
    category_names: Optional[List[str]] = None,
    uncategorized: bool = False,
    entered_by: Optional[str] = None,
    allocation_id: Optional[int] = None,
    transaction_types: Optional[List[str]] = None,
    start_date: Optional[datetime] = None,
    end_date: Optional[datetime] = None,
    is_reconciled: Optional[bool] = None,
    is_posted: Optional[bool] = None,
    ids: Optional[List[int]] = None,
    search: Optional[str] = None,
    tag: Optional[int] = None,
):
    """The unordered query behind ``GET /transactions``: every transaction the
    caller may read, narrowed by the list's filters (each as that endpoint
    documents it). A bad ``transaction_types`` value is a 400."""
    # Every transaction the caller may read: their own, any touching an
    # account they hold a direct role on (including transfers where either leg
    # does), and through a Household tag share rules (b2) and (c).
    viewable = viewable_account_ids(db, current_user)
    seen = viewable_account_ids(db, current_user, roles=VIEW_ROLES)
    grants = household_grants(db, current_user)
    query = db.query(Transaction).filter(
        readable_criterion(Transaction, current_user, viewable, grants))

    if account_ids:
        # Only accounts the caller can view: any other id (hidden or nonexistent)
        # matches nothing, so a guessed id never reveals the account behind a
        # neutral reference.
        query = query.filter(touches_accounts(
            Transaction, [i for i in account_ids if i in seen]))
    # Categories and allocations are never shared: they filter the caller's own rows.
    if category_ids:
        query = query.filter(Transaction.category_id.in_(category_ids),
                             Transaction.user_id == current_user.id)
    if category_names or uncategorized:
        # By name, as summarize_period counts them: a row's category counts only
        # when its creator owns it and it is active, so the same name matches each
        # household member's own row. The owner and active checks sit in the ON
        # clause, so a row with no category, a stale link to another user's
        # category, or a deleted (inactive) category all join to no category:
        # exactly what Redactor.category_name and summarize_period read as none.
        # Category ids are unique, so the outer join never duplicates a row.
        #
        # Scope and visibility are one criterion, displayed_description_criterion,
        # the SQL form of Redactor.shows_text: every touched account in seen
        # (seen includes tag_viewer accounts), or Household rule (c) for any
        # grant. That is what the period summary counts: its totals (every
        # touched account in seen) plus its ``household_private`` line (rule-(c)
        # rows outside the scope, STU-336). Redactor.transaction() shows
        # category_name only for a FULL / SHARED_FULL view (both require every
        # touched account viewable, and SHARED_FULL also needs ids) or, in the
        # limited view, when shows_text holds (rule i or rule ii), so a row whose
        # category_name is hidden never matches its hidden category.
        #
        # ``uncategorized`` (STU-338) matches debits and credits only: a transfer
        # without a category shows as "Transfer" and summarize_period never puts
        # a transfer in a category row, so this is the summary's "Uncategorized"
        # row (and the Household line's). shows_text holds for every row in the
        # scope, so its category is always shown, and a hidden category can never
        # match as "none".
        # Reserved names ("Transfer fees", "Uncategorized") are not special in
        # category_names: they match real creator-owned categories of that name
        # only. Rows with no category are asked for with ``uncategorized``.
        query = query.outerjoin(Category, and_(Category.id == Transaction.category_id,
                                               Category.user_id == Transaction.user_id,
                                               Category.is_active.is_(True)))
        matches = []
        if category_names:
            matches.append(Category.name.in_(category_names))
        if uncategorized:
            matches.append(and_(Category.id.is_(None), Transaction.transaction_type.in_(
                [TransactionType.DEBIT, TransactionType.CREDIT])))
        query = query.filter(or_(*matches), displayed_description_criterion(seen, grants))
    if entered_by == "me":
        query = query.filter(Transaction.user_id == current_user.id)
    if allocation_id:
        query = query.filter(Transaction.allocation_id == allocation_id,
                             Transaction.user_id == current_user.id)
    if transaction_types:
        try:
            allowed_types = [TransactionType(item.lower()) for item in transaction_types]
            query = query.filter(Transaction.transaction_type.in_(allowed_types))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid transaction type provided: {exc}") from exc
    if start_date:
        query = query.filter(Transaction.transaction_date >= start_date)
    if end_date:
        query = query.filter(Transaction.transaction_date <= end_date)
    if is_posted is not None:
        # Every view carries is_posted, the limited one included.
        query = query.filter(Transaction.is_posted.is_(is_posted))
    if ids:
        # Inside readable_criterion: an id the caller cannot read matches nothing.
        query = query.filter(Transaction.id.in_(ids))
    if is_reconciled is not None:
        # Not in the limited model: filter only the rows the caller sees in full.
        query = query.filter(
            Transaction.is_reconciled == is_reconciled,
            full_view_criterion(Transaction, current_user, seen,
                                editable_account_ids(db, current_user)))
    if search:
        # Displayed text only: a row whose description the caller is shown as a
        # neutral label never matches its stored description.
        query = query.filter(Transaction.description.ilike(f"%{search}%"),
                             displayed_description_criterion(seen, grants))
    tag_id = filter_tag_id(db, current_user, tag)
    if tag_id is not None:
        query = query.filter(effective_tag_criterion(Transaction, tag_id))

    return query


@router.get("/", response_model=TransactionListResponse,
            dependencies=[Depends(conditional_get), Depends(request_context)])
def get_transactions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    account_ids: Optional[List[int]] = Query(None, alias="account_ids", description="Filter by account IDs"),
    category_ids: Optional[List[int]] = Query(None, alias="category_ids", description="Filter by category IDs"),
    category_names: Optional[List[Annotated[str, Field(min_length=1, max_length=100)]]] = Query(
        None, max_length=50,
        description="Filter by category name, matching any creator's category of that name"),
    uncategorized: bool = Query(
        False, description="Also match income and expense rows shown with no category; "
                           "ORed with category_names"),
    entered_by: Optional[Literal["me"]] = Query(
        None, description="'me' keeps only rows the caller owns (entered by, or materialised for, them)"),
    allocation_id: Optional[int] = Query(None, description="Filter by allocation ID"),
    transaction_types: Optional[List[str]] = Query(None, alias="transaction_types", description="Filter by transaction types"),
    start_date: Optional[datetime] = Query(None, description="Start date for filtering"),
    end_date: Optional[datetime] = Query(None, description="End date for filtering"),
    is_reconciled: Optional[bool] = Query(None, description="Filter by reconciliation status"),
    is_posted: Optional[bool] = Query(None, description="Filter by posted (true) or pending (false)"),
    ids: Optional[List[int]] = Query(
        None, max_length=500, description="Only these transaction ids (unreadable ones match nothing)"),
    search: Optional[str] = Query(None, description="Search by description"),
    tag: Optional[int] = Query(None, description=TAG_FILTER_HELP),
    limit: int = Query(10, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    order: Literal["desc", "asc"] = Query(
        "desc", description="By transaction date, then id: 'desc' (newest first) or 'asc' "
                            "(soonest first)"),
):
    """Get all transactions with optional filtering"""
    query = transaction_list_query(
        db, current_user, account_ids=account_ids, category_ids=category_ids,
        category_names=category_names, uncategorized=uncategorized, entered_by=entered_by,
        allocation_id=allocation_id, transaction_types=transaction_types,
        start_date=start_date, end_date=end_date, is_reconciled=is_reconciled,
        is_posted=is_posted, ids=ids, search=search, tag=tag)

    total = query.count()
    transactions = (
        query.order_by(*((Transaction.transaction_date.asc(), Transaction.id.asc())
                         if order == "asc" else
                         (Transaction.transaction_date.desc(), Transaction.id.desc())))
        .offset(offset)
        .limit(limit)
        .all()
    )
    has_more = offset + len(transactions) < total
    return {"items": serialize_transactions(db, current_user, transactions), "total": total,
            "has_more": has_more}

@router.post("/", response_model=TransactionOut)
def create_transaction(
    transaction: TransactionCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idem: Idempotency = Depends(idempotency_deferred),
):
    """Create a new transaction and update account balance.

    With an ``Idempotency-Key`` header a repeat returns the first answer (core/idempotency.py)
    once the caller still holds an edit role on every account it recorded (STU-832; the
    create's 404 otherwise)."""
    if isinstance(idem, Idempotency) and idem.replay is not None:
        recheck_stored_transaction(db, current_user, idem.stored)
        return idem.replay
    db_transaction = add_transaction(db, current_user, transaction)
    db.flush()
    db.refresh(db_transaction)
    return finish(idem, db, serialize_transaction(db, current_user, db_transaction),
                  model=TransactionOut, status_code=200,
                  meta={"transactions": [transaction_replay_meta(db_transaction)]})


@router.post("/repeating", response_model=RepeatingCreated, status_code=201)
def create_repeating_transaction(
    body: RepeatingCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idem: Idempotency = Depends(idempotency_deferred),
):
    """Add a transaction and start the recurring entry it is the first occurrence of.

    The entry is built from the transaction (name its description, amount and
    currency its face, its accounts, category, envelope and tags) and from
    ``repeat`` (cadence, day, ends, card or bank kind, settlement), and is
    checked as ``POST /budget-entries/`` checks one. It starts on the
    transaction's date (a card installment on the statement close holding it),
    and the transaction is linked to that first occurrence. A posted row, or an
    unposted card expense (Charged), advances the schedule past it; any other
    unposted row does not, and Mark paid later posts it. ``settlement``
    "autopay" turns autopay on, refused (422) when anything would still be due
    through today. The entry, the transaction, their tags, the balance and
    budget effects, the advance and the flag commit together: any refusal
    leaves nothing (services/repeat.py).

    A keyed replay (STU-832) rechecks the stored entry's accounts, then the stored
    transaction's, as the create checks them, before returning the first answer."""
    if isinstance(idem, Idempotency) and idem.replay is not None:
        recheck_stored_entry(db, current_user, idem.stored["entry"])
        recheck_stored_transaction(db, current_user, idem.stored["transaction"])
        return idem.replay
    txn, entry = repeat_svc.create_repeating(db, current_user, body.transaction, body.repeat)
    db.flush()
    db.refresh(txn)
    db.refresh(entry)
    return finish(idem, db, {
        "transaction": serialize_transaction(db, current_user, txn),
        "entry": serialize_entry(db, current_user, _attach_occurrence_counts(db, [entry])[0])},
        model=RepeatingCreated, status_code=201,
        meta={"transactions": [transaction_replay_meta(txn)],
              "entries": [entry_replay_meta(entry)]})


def add_transaction(db: Session, current_user: User, transaction: TransactionCreate,
                    owner: Optional[User] = None) -> Transaction:
    """Validate and add a new transaction with its balance and budget effects, uncommitted.

    The caller commits, so a caller that writes more in the same change (a
    materialised recurring entry) commits it all at once.

    ``owner`` (default the caller) owns the new row: a materialised recurring
    entry's transaction belongs to the entry's creator, whoever triggers it.
    ``created_by_actor`` records the caller. Every account it touches must be
    one both the caller and the owner may change, and every other reference
    (category, allocation, recurring entry) must be the owner's.

    A debit or credit is labelled as posting a row would leave it
    (``_currency_on_create``, STU-341). A posted row is always in its
    account's currency, with a foreign face in ``projected_*`` when
    ``projected_amount`` gives its figure (else ``projected_*`` are empty and
    ``amount`` is all there is). An unposted row is in the account's currency
    when its face is or no ``currency`` was sent, else in the ``currency``
    sent. An omitted ``projected_currency`` or ``original_currency`` defaults
    to the face currency (``projected_currency``, else ``currency``, else the
    account's). ``amount`` is never converted.
    """
    owner = owner or current_user
    # The owner's budget lock comes before every other lock (STU-222, STU-226).
    locking.lock_owner_budgets(db, owner.id)
    transaction_data = transaction.dict()
    # The owner's own tags only (404 otherwise); linked once the row exists.
    tag_ids = own_tag_ids(db, owner, transaction_data.pop("tag_ids", None) or [])
    transaction_data["user_id"] = owner.id
    transaction_data["created_by_actor"] = current_user.id
    transaction_data["transfer_fee"] = transaction.transfer_fee or 0.0
    budget_entry: Optional[BudgetEntry] = None

    # Same-owner rule: every non-account reference is the row owner's own.
    budget_entry = require_owned_ref(
        db, BudgetEntry, transaction.budget_entry_id, "Budget entry not found", owner)
    require_owned_ref(db, Category, transaction.category_id, "Category not found", owner)
    require_owned_ref(db, Allocation, transaction.allocation_id, "Allocation not found", owner)
    
    if budget_entry:
        transaction_data["is_recurring"] = True
        transaction_data["recurrence_frequency"] = budget_entry.cadence
    else:
        transaction_data["is_recurring"] = False
        transaction_data["recurrence_frequency"] = None
    
    primary_account: Optional[Account] = None
    destination_account: Optional[Account] = None
    
    if transaction.transaction_type == TransactionType.TRANSFER:
        if transaction.transfer_from_account_id is None or transaction.transfer_to_account_id is None:
            raise HTTPException(status_code=400, detail="Transfer transactions require source and destination accounts")
        if transaction.transfer_from_account_id == transaction.transfer_to_account_id:
            raise HTTPException(status_code=400, detail="Transfer accounts must be different")
        if transaction.account_id != transaction.transfer_from_account_id:
            raise HTTPException(status_code=400, detail="For transfers, account_id must match transfer_from_account_id")
        
        primary_account = db.query(Account).filter(
            Account.id == transaction.transfer_from_account_id
        ).first()
        if not _usable(current_user, owner, primary_account):
            raise HTTPException(status_code=404, detail="Source account not found")
        
        destination_account = db.query(Account).filter(
            Account.id == transaction.transfer_to_account_id
        ).first()
        if not _usable(current_user, owner, destination_account):
            raise HTTPException(status_code=404, detail="Destination account not found")
        # Locked once access passes, before anything reads a balance (STU-226).
        locked = locking.lock_accounts(db, [primary_account.id, destination_account.id])
        primary_account = locked[primary_account.id]
        destination_account = locked[destination_account.id]
        if destination_account.account_type == AccountType.LOAN:
            _stamp_loan_payment(db, current_user, transaction, transaction_data,
                                primary_account, destination_account)
        transaction_data["received_amount"] = _received_amount(
            primary_account, destination_account, amount=transaction.amount,
            received=transaction.received_amount, posted=transaction.is_posted)

        # A transfer is recorded in its source account's currency.
        transaction_data["currency"] = primary_account.currency
        if transaction_data.get("projected_currency") is None and transaction.projected_amount is not None:
            transaction_data["projected_currency"] = destination_account.currency
        if transaction_data.get("original_currency") is None and transaction.original_amount is not None:
            transaction_data["original_currency"] = destination_account.currency
    else:
        # Only a transfer has transfer accounts: any a client sends on a debit or
        # credit is dropped, never stored unchecked (see TRANSFER_ONLY_COLUMNS).
        transaction_data["transfer_from_account_id"] = None
        transaction_data["transfer_to_account_id"] = None
        transaction_data["received_amount"] = None
        primary_account = db.query(Account).filter(
            Account.id == transaction.account_id
        ).first()
        if not _usable(current_user, owner, primary_account):
            raise HTTPException(status_code=404, detail="Account not found")
        # Locked once access passes, before anything reads a balance (STU-226).
        primary_account = locking.lock_accounts(db, [primary_account.id])[primary_account.id]
        _currency_on_create(transaction, transaction_data, primary_account)
    
    db_transaction = Transaction(**transaction_data)
    db.add(db_transaction)
    # What each locked account owes before the row moves it: a new row that owes
    # more (a transfer out of a loan, a debit on one) can open a past due date.
    touched = [a for a in (primary_account, destination_account) if a is not None]
    old_owed = {account.id: loan_svc.owed(account) for account in touched}

    if transaction.transaction_type == TransactionType.CREDIT and transaction.is_posted:
        primary_account.balance = _D(primary_account.balance) + _D(transaction.amount)
    elif transaction.transaction_type == TransactionType.DEBIT and transaction.is_posted:
        primary_account.balance = _D(primary_account.balance) - _D(transaction.amount)
    elif transaction.transaction_type == TransactionType.TRANSFER and transaction.is_posted:
        # The stored figures: a loan payment's split may differ from the request's.
        out, received = transfer_sides(db_transaction)
        primary_account.balance = _D(primary_account.balance) - out
        if destination_account:
            destination_account.balance = _D(destination_account.balance) + received
    if loan_svc.cash_paid(db_transaction, primary_account.id) < 0:
        loan_svc.stop_autopay(db, primary_account.id)
    for account in touched:
        if loan_svc.owed(account) > old_owed[account.id]:
            loan_svc.stop_autopay(db, account.id)

    budget_allocations = _lock_allocations(db, _counted_allocations(
        db, user_id=owner.id, transaction_type=transaction.transaction_type,
        amount=transaction.amount, is_posted=transaction.is_posted,
        allocation_id=transaction.allocation_id, category_id=transaction.category_id,
        account_id=db_transaction.account_id))
    db.flush()
    for allocation in budget_allocations:
        _recompute_budget_total(db, allocation, [transaction.transaction_date])
    if tag_ids:
        replace_own_tags(db, Transaction, db_transaction.id, owner, tag_ids)
    return db_transaction

# How far ahead the Scheduled view reaches when no end is sent.
SCHEDULED_DEFAULT_DAYS = 365
INVALID_CURSOR = "Invalid cursor"


def _wall_time(value: datetime) -> datetime:
    """A stored ``transaction_date`` as naive UTC wall time (the session may hand it back aware)."""
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _scheduled_key(row: dict) -> dict:
    """The cursor fields of a merged row: where the next page starts after it."""
    if row["kind"] == "transaction":
        txn = row["transaction_row"]
        return {"k": "t", "d": row["day"].isoformat(),
                "at": _wall_time(txn.transaction_date).isoformat(), "id": txn.id}
    occ = row["occurrence"]
    return {"k": "o", "d": row["day"].isoformat(), "n": occ["name"], "e": occ["entry_id"],
            "o": occ["occurrence_date"].isoformat()}


def _encode_cursor(row: dict) -> str:
    raw = json.dumps(_scheduled_key(row), separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(value: str) -> SimpleNamespace:
    """The row a page starts after, from ``next_cursor``; any other value is a 422."""
    try:
        data = json.loads(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))
        day = date.fromisoformat(data["d"])
        if data["k"] == "t" and set(data) == {"k", "d", "at", "id"}:
            at = datetime.fromisoformat(data["at"])
            # The id reaches SQL: keep it a positive int in the column's range.
            if (at.tzinfo is not None or at.date() != day or type(data["id"]) is not int
                    or not 0 < data["id"] < 2**31):
                raise ValueError
            return SimpleNamespace(kind="transaction", day=day, at=at, id=data["id"])
        if data["k"] == "o" and set(data) == {"k", "d", "n", "e", "o"}:
            if type(data["n"]) is not str or type(data["e"]) is not int:
                raise ValueError
            return SimpleNamespace(kind="occurrence", day=day,
                                   key=(day, data["n"], data["e"], date.fromisoformat(data["o"])))
    except (ValueError, TypeError, KeyError, AttributeError, binascii.Error):
        pass
    raise HTTPException(status_code=422, detail=INVALID_CURSOR)


def _occurrence_key(item: dict) -> tuple:
    """The occurrences' order (``upcoming_occurrences``'), with the scheduled day
    last so two moved onto one day still have a strict order."""
    return (item["effective_date"], item["name"], item["entry_id"], item["occurrence_date"])


# Declared before ``/{transaction_id}``, which would otherwise take the path.
@router.get("/description-suggestions", response_model=DescriptionSuggestions)
def get_description_suggestions(
    ctx: RequestContext = Depends(request_context),
    q: str = Query("", max_length=suggestions_svc.MAX_QUERY_LENGTH,
                   description="The start of a description (case-insensitive)"),
):
    """The descriptions the caller used before that start with ``q``, most recent first
    (up to 8), each with the latest such transaction's type, account, category, tags and
    transfer accounts (STU-626, ``services/description_suggestions.py``). Only rows the
    caller sees in full count; references they can no longer use come back null."""
    return {"items": suggestions_svc.suggestions(ctx, q)}


# Declared before ``/{transaction_id}``, which would otherwise take the path.
@router.get("/scheduled", response_model=ScheduledList)
def list_scheduled(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    ctx: RequestContext = Depends(request_context),
    account_ids: Optional[List[int]] = Query(None, description="Rows and entries touching these accounts"),
    category_names: Optional[List[Annotated[str, Field(min_length=1, max_length=100)]]] = Query(
        None, max_length=50, description="As GET /transactions, read for entries too"),
    uncategorized: bool = Query(False, description="As GET /transactions; ORed with category_names"),
    entered_by: Optional[Literal["me"]] = Query(
        None, description="'me' keeps only the caller's own rows and entries"),
    transaction_types: Optional[List[str]] = Query(
        None, description="debit (expenses), credit (income) or transfer"),
    search: Optional[str] = Query(None, description="A row's description or an entry's name"),
    tag: Optional[int] = Query(None, description=TAG_FILTER_HELP),
    start_date: Optional[datetime] = Query(
        None, description="First day; Manila's tomorrow at the earliest"),
    end_date: Optional[datetime] = Query(
        None, description="Last day (default Manila's today + 365); transactions stop at the "
                          "record maximum and occurrences two years after today"),
    limit: int = Query(25, ge=1, le=100),
    cursor: Optional[str] = Query(
        None, max_length=1000, description="A previous page's next_cursor"),
):
    """Everything coming after Manila's today: the transactions ``GET /transactions``
    lists with the same filters, and the unrecorded occurrences
    ``GET /budget-entries/upcoming-occurrences`` lists, merged by day. On one day
    transactions come first (by ``transaction_date``, then id), then occurrences
    (by name, entry id and scheduled day). Paged by cursor: each page reads only
    the rows after the cursor's, so every row stays reachable."""
    after = _decode_cursor(cursor) if cursor is not None else None
    today = manila_today()
    first = today + timedelta(days=1)
    start_day = _wall_day(start_date)
    if start_day is not None and start_day > first:
        first = start_day
    end_day = _wall_day(end_date) or today + timedelta(days=SCHEDULED_DEFAULT_DAYS)
    transactions_through = min(end_day, record_date_max(today))
    occurrences_through = min(end_day, today + posting.OCCURRENCE_HORIZON)

    query = transaction_list_query(
        db, current_user, account_ids=account_ids, category_names=category_names,
        uncategorized=uncategorized, entered_by=entered_by,
        transaction_types=transaction_types, search=search, tag=tag,
        start_date=datetime.combine(first, dt_time.min),
        end_date=datetime.combine(transactions_through, dt_time.max))
    transactions_total = query.count()
    if after is not None and after.kind == "transaction":
        query = query.filter(tuple_(Transaction.transaction_date, Transaction.id)
                             > tuple_(after.at, after.id))
    elif after is not None:
        query = query.filter(Transaction.transaction_date
                             >= datetime.combine(after.day + timedelta(days=1), dt_time.min))
    transactions = (query.order_by(Transaction.transaction_date.asc(), Transaction.id.asc())
                    .limit(limit + 1).all())

    types = (frozenset(TransactionType(item.lower()) for item in transaction_types)
             if transaction_types else None)  # already checked by transaction_list_query
    seen = viewable_account_ids(db, current_user, roles=VIEW_ROLES)
    filters = missed_svc.UpcomingFilters(
        account_ids=frozenset(i for i in account_ids if i in seen) if account_ids else None,
        transaction_types=types,
        category_names=frozenset(category_names) if category_names else None,
        uncategorized=uncategorized,
        entered_by_me=entered_by == "me",
        search=search or None,
        tag_id=filter_tag_id(db, current_user, tag),
    )
    # Every occurrence in the range: the service builds them all in memory
    # before its own cut, so the cursor is applied here.
    upcoming = missed_svc.upcoming_occurrences(
        ctx, start=first,
        end=occurrences_through, filters=filters, limit=sys.maxsize, plan=None)
    occurrences = sorted(upcoming["items"], key=_occurrence_key)
    if after is not None and after.kind == "transaction":
        occurrences = [o for o in occurrences if o["effective_date"] >= after.day]
    elif after is not None:
        occurrences = [o for o in occurrences if _occurrence_key(o) > after.key]

    # Day by day, transactions before occurrences: the first n rows of the
    # merge need only the first n of each source.
    rows: List[dict] = []
    t = o = 0
    while len(rows) <= limit and (t < len(transactions) or o < len(occurrences)):
        txn = transactions[t] if t < len(transactions) else None
        occ = occurrences[o] if o < len(occurrences) else None
        txn_day = _wall_time(txn.transaction_date).date() if txn is not None else None
        if txn is not None and (occ is None or txn_day <= occ["effective_date"]):
            rows.append({"kind": "transaction", "day": txn_day,
                         "transaction_row": txn})
            t += 1
        else:
            rows.append({"kind": "occurrence", "day": occ["effective_date"], "occurrence": occ})
            o += 1
    page = rows[:limit]
    next_cursor = _encode_cursor(page[-1]) if len(rows) > limit else None

    shown = serialize_transactions(
        db, current_user, [r["transaction_row"] for r in page if r["kind"] == "transaction"])
    shown_iter = iter(shown)
    items = [{"kind": "transaction", "day": r["day"], "transaction": next(shown_iter)}
             if r["kind"] == "transaction" else
             {"kind": "occurrence", "day": r["day"], "occurrence": r["occurrence"]}
             for r in page]
    occurrences_total = upcoming["total"]
    return {"items": items, "total": transactions_total + occurrences_total,
            "transactions_total": transactions_total, "occurrences_total": occurrences_total,
            "occurrences_through": occurrences_through,
            "auto_post_scheduled": settings.JOB_TOKEN is not None,
            "next_cursor": next_cursor}


@router.get("/{transaction_id}", response_model=TransactionOut)
def get_transaction(transaction_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_active_user)):
    """Get a specific transaction by ID"""
    transaction = get_record_or_404(db, Transaction, transaction_id, current_user, "Transaction not found")
    return serialize_transaction(db, current_user, transaction)

def _locked_for_edit(db: Session, current_user: User, transaction_id: int, *,
                     with_bill: bool = False) -> Transaction:
    """The transaction the caller can read, locked for an edit (404 otherwise).

    The owner's budget lock first (its owner never changes, so the unlocked read
    is safe), then the row, locked and refreshed before anything reads it: every
    check after this reads it as it is now, after any concurrent edit or delete
    commits. ``with_bill`` locks the bill it is tied to between the two, for an edit
    that may take it off.
    """
    db_transaction = get_record_or_404(db, Transaction, transaction_id, current_user,
                                       "Transaction not found")
    locking.lock_owner_budgets(db, db_transaction.user_id)
    if with_bill:
        bill_due_again.lock_bill(db, transaction_id)
    db_transaction = locking.lock_transaction(db, transaction_id)
    if db_transaction is None:
        raise HTTPException(status_code=404, detail="Transaction not found")
    return db_transaction


@router.put("/{transaction_id}", response_model=Annotated[EditedTransactionOut, OrOutcome()],
            responses=payment_responses(
                "`stale_copy`: the row was edited since `expected_updated_at`. Decided before "
                f"{DUE_CHANGED_HELP}. Either way nothing was changed",
                conflict=EditConflict,
                invalid=", or `due_marker` was sent without `is_posted` true or for a row that "
                        "pays no card or loan"))
def update_transaction(
    transaction_id: int,
    transaction_update: TransactionEdit,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idem: Idempotency = Depends(idempotency_change),
):
    """Update an existing transaction and recalculate account balance.

    The write rule: the caller and the row's creator both keep an edit role on
    every account the row touches, before and after. Posting or reverting
    alone (a request with only ``is_posted``) is also open to the owner of
    every account the row touches when its creator has lost access (the
    account owner exemption). A post under it may also carry the one figure
    the row needs (``_posting_figure``): ``amount`` for a pending debit or
    credit with a foreign face, ``received_amount`` for a cross-currency
    transfer. Anything else is refused (404), and reverting stays
    ``{is_posted}`` only. Receipts and invoices are the creator's.

    ===========================  ==========================================
    Caller                       Rule
    ===========================  ==========================================
    Owner, under the exemption   as above
    Editor with ``can_edit``     the normal path
    Viewer                       404
    Creator who has lost access  404
    ===========================  ==========================================

    Posting a debit or credit whose face is in another currency than its
    account's needs the actual ``amount`` (``_foreign_post_on_update``), and
    posting a cross-currency transfer needs a ``received_amount``, sent or
    stored (``_received_amount_for_update``). Reverting leaves ``amount`` as
    posted.

    With ``expected_updated_at``, an edit made from an old copy is a 409
    ``stale_copy`` and changes nothing (``core/stale_copy.py``). The reply is
    built before the commit, so its ``updated_at`` is the version this edit
    saved, whatever another request saves next.

    Posting a planned payment of a card or loan may send the due list's ``due_marker``
    (services/due_marker.py). After the checks above, an account whose unpaid items or
    payments changed since is a 409 ``due_changed`` and changes nothing.

    With an ``Idempotency-Key``, which needs ``expected_updated_at``, the same request
    again changes nothing and returns only ``{outcome: "saved", id, updated_at}``, the
    version this edit saved (``core/idempotency.py``, STU-965), while the caller can
    still read the row (404 otherwise).

    An edit that takes a payment off its bill (``budget_entry_id`` null, or another one)
    makes the bill due again on the date it paid, when that is the last date the bill used,
    nothing else pays it and the caller may edit the bill. The reply then has
    ``bill_due_again``, a repeat of the request doesn't. Otherwise the bill stays as it is.
    """
    require_version(idem, "expected_updated_at" in transaction_update.model_fields_set)
    if isinstance(idem, Idempotency) and idem.replay is not None:
        get_record_or_404(db, Transaction, transaction_id, current_user, "Transaction not found")
        return idem.replay
    sends_bill = "budget_entry_id" in transaction_update.model_fields_set
    db_transaction = _locked_for_edit(db, current_user, transaction_id, with_bill=sends_bill)
    old_receipt = db_transaction.receipt_url
    freed = (bill_due_again.date_to_give(db, current_user, db_transaction)
             if sends_bill and transaction_update.budget_entry_id != db_transaction.budget_entry_id
             else None)
    db_transaction = apply_transaction_update(db, current_user, db_transaction,
                                              transaction_update)
    db.flush()
    db.refresh(db_transaction)
    new_receipt = db_transaction.receipt_url
    reply = serialize_transaction(db, current_user, db_transaction)
    given_back = bill_due_again.give(db, freed)
    if given_back is not None and isinstance(reply, TransactionResponse):
        reply = EditedTransaction.model_validate(reply)
        reply.bill_due_again = given_back
    finish_change(idem, db, ChangeOutcome(outcome="saved", id=transaction_id,
                                          updated_at=db_transaction.updated_at))
    # Only once the edit is committed: a rolled-back edit keeps its file.
    if new_receipt != old_receipt:
        remove_stored_receipt(transaction_id, old_receipt)
    return reply


@router.post("/{transaction_id}/repeat", response_model=RepeatingCreated, status_code=201)
def make_transaction_repeat(
    transaction_id: int,
    body: RepeatExisting,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idem: Idempotency = Depends(idempotency_deferred),
):
    """Make a saved transaction repeat: apply the Edit dialog's changes and start
    the recurring entry the row is the first occurrence of (STU-585).

    ``transaction`` holds the edits, as ``PUT`` takes them (may be empty; no
    ``budget_entry_id``); ``repeat`` is ``POST /transactions/repeating``'s. No
    new transaction is written: the row itself is linked to the entry's first
    occurrence, and the schedule moves as it does there. Only the row's creator
    with the edit right may do it (404 without the right, 400 for anyone
    else); a row already linked to an entry is a 409 and a transfer a 400. The
    edits, the entry, its tags, the link, the advance and the autopay flag
    commit together: any refusal leaves the row as it was (services/repeat.py).
    ``transaction.expected_updated_at`` is ``PUT``'s: a row that changed since is a
    409 ``stale_copy``, one another request has linked since included.

    A keyed replay (STU-832) returns the first answer only while the row still exists
    and the caller may edit every account it touches now (404 "Transaction not found"
    otherwise), and every account the stored row and entry name (404 "Account not
    found")."""
    if isinstance(idem, Idempotency) and idem.replay is not None:
        _recheck_repeat_replay(db, current_user, transaction_id, idem.stored)
        return idem.replay
    txn = _locked_for_edit(db, current_user, transaction_id)
    txn, entry = repeat_svc.make_repeat(db, current_user, txn, body.transaction, body.repeat)
    db.flush()
    db.refresh(txn)
    db.refresh(entry)
    return finish(idem, db, {
        "transaction": serialize_transaction(db, current_user, txn),
        "entry": serialize_entry(db, current_user, _attach_occurrence_counts(db, [entry])[0])},
        model=RepeatingCreated, status_code=201,
        meta={"transactions": [transaction_replay_meta(txn)],
              "entries": [entry_replay_meta(entry)]})


def _recheck_repeat_replay(db: Session, user: User, transaction_id: int, stored: Mapping) -> None:
    """``make_transaction_repeat``'s replay check (STU-832): the row as it is now, then
    the accounts of the stored answer (the row and the entry it started)."""
    txn = db.query(Transaction).filter(Transaction.id == transaction_id).first()
    if txn is None or not RecordAccess(db, user).permissions(txn)["can_edit"]:
        raise HTTPException(status_code=404, detail="Transaction not found")
    row, entry = stored["transaction"], stored["entry"]
    if row.get("account_id") is None:  # a stored row always names its account
        raise HTTPException(status_code=404, detail="Account not found")
    ids = [row.get("account_id")]
    if row.get("transaction_type") == TransactionType.TRANSFER.value:
        ids += [row.get("transfer_from_account_id"), row.get("transfer_to_account_id")]
    ids += [entry.get(column) for column, _ in STORED_ENTRY_CHECKS]
    for account_id in dict.fromkeys(i for i in ids if i is not None):
        require_account(db, user, account_id, "Account not found")


def _refuse_changed_due(db: Session, current_user: User, txn: Transaction, landing_ids: List[int],
                        sent: str, *, exempt: bool) -> None:
    """409 ``due_changed`` when ``sent``, the due list's marker, is no longer that of the card
    or loan ``txn`` pays once posted (services/due_marker.py); 422 when it pays neither.

    ``txn`` and the accounts are locked, and nothing is changed yet. ``exempt``: the caller
    posts under the account owner exemption."""
    account = db.get(Account, landing_ids[-1]) if len(landing_ids) == 2 else None
    if not due_marker_svc.takes_marker(account):
        db.rollback()
        raise HTTPException(status_code=422,
                            detail="due_marker is only for a payment into a card or loan")

    def still_allowed(access: RecordAccess) -> None:
        flags = access.permissions(txn)
        if not (flags["can_edit"] or (exempt and flags["can_post"])):
            raise HTTPException(status_code=404, detail="Transaction not found")
        roles = access.access_map()
        for account_id, detail in zip(landing_ids, ("Source account not found",
                                                    "Destination account not found")):
            if roles.role(account_id) not in EDIT_ROLES:
                raise HTTPException(status_code=404, detail=detail)

    due_marker_svc.refuse_changed(db, current_user, account, sent, still_allowed)


def apply_transaction_update(db: Session, current_user: User, txn: Transaction,
                             update: TransactionUpdate) -> Transaction:
    """Apply ``update`` to ``txn`` as ``current_user``, without committing.

    The body of ``PUT /transactions/{id}``: the permission checks, the account
    and allocation locks, the validation (rolling back on a validation
    failure), the balance reversal and reapply, the flush, the budget
    recompute and the tags, in the global lock order. The caller must already
    hold ``locking.lock_owner_budgets(db, txn.user_id)`` and then
    ``locking.lock_transaction`` on ``txn``, and commits (or rolls back)
    afterwards.
    """
    db_transaction, transaction_update = txn, update
    owner = db_transaction.user

    # Validate before any balance reversal or write.
    requested = transaction_update.dict(exclude_unset=True, exclude={"due_marker"})
    # The version is not an edit: apart from the fields that decide which rule applies.
    versioned = "expected_updated_at" in requested
    expected_updated_at = requested.pop("expected_updated_at", None)
    permissions = RecordAccess(db, current_user).permissions(db_transaction)
    if not permissions["can_edit"]:
        resolving = _owner_exemption_allows(db, db_transaction, requested) and (
            permissions["can_post"] if requested["is_posted"] else permissions["can_revert"])
        if not resolving:
            raise HTTPException(status_code=404, detail="Transaction not found")
        # Owner exemption: the creator's own access is not required.
        owner = None
    if db_transaction.user_id != current_user.id:
        # The creator's attachments and private references, which a non-creator
        # is never shown: any request naming one is refused, whatever its value
        # (null included: clearing is a change), so it can neither change them
        # nor probe their stored values.
        if any(field in requested for field in ATTACHMENT_FIELDS):
            raise HTTPException(
                status_code=400,
                detail="Only the transaction's creator can change its attachments")
        if any(field in requested for field in OWNER_REFERENCE_FIELDS):
            raise HTTPException(
                status_code=400,
                detail="Only the transaction's creator can change its category, "
                       "allocation or recurring entry")
    if versioned:
        refuse_stale_copy(expected_updated_at, db_transaction.updated_at)
    # Tags: the caller's own only, on a row they may edit (checked above).
    tag_ids = requested.pop("tag_ids", None)
    if tag_ids is not None:
        tag_ids = own_tag_ids(db, current_user, tag_ids,
                              linked_to=(Transaction, db_transaction.id))

    # Every account the edit touches must be one the caller may change: the ones
    # it reverses (checked by get_record_or_404, reported as the row not being
    # found) and the ones it lands on, which the row's owner must be able to
    # change too.
    new_type = requested.get("transaction_type", db_transaction.transaction_type)
    if new_type == TransactionType.TRANSFER:
        _require_account(db, current_user, requested.get(
            "transfer_from_account_id", db_transaction.transfer_from_account_id),
            "Source account not found", owner)
        _require_account(db, current_user, requested.get(
            "transfer_to_account_id", db_transaction.transfer_to_account_id),
            "Destination account not found", owner)
    else:
        _require_account(db, current_user, requested.get(
            "account_id", db_transaction.account_id), "Account not found", owner)
    # Same-owner rule: a new category, allocation or recurring entry must be both
    # the caller's and the row owner's. One resubmitted unchanged is not new, so a
    # stored legacy reference never blocks an unrelated edit.
    for model, field, detail in ((Category, "category_id", "Category not found"),
                                 (Allocation, "allocation_id", "Allocation not found"),
                                 (BudgetEntry, "budget_entry_id", "Budget entry not found")):
        if field in requested and requested[field] != getattr(db_transaction, field):
            require_owned_ref(db, model, requested[field], detail, current_user,
                              db_transaction.user)
    # Every account the edit reverses or lands on, locked before any balance or
    # loan figure is read (STU-226). The reads below then see the locked rows.
    if new_type == TransactionType.TRANSFER:
        landing_ids = [
            requested.get("transfer_from_account_id", db_transaction.transfer_from_account_id),
            requested.get("transfer_to_account_id", db_transaction.transfer_to_account_id),
        ]
    else:
        landing_ids = [requested.get("account_id", db_transaction.account_id)]
    locking.lock_accounts(db, [db_transaction.account_id,
                               db_transaction.transfer_from_account_id,
                               db_transaction.transfer_to_account_id, *landing_ids])
    due_marker = getattr(transaction_update, "due_marker", None)
    if due_marker is not None:
        _refuse_changed_due(db, current_user, db_transaction, landing_ids, due_marker,
                            exempt=owner is None)
    # Both budget discoveries, before any recompute (STU-222): the budgets the row
    # counts toward now, and those it will count toward after the edit. Their union
    # is locked; each is recomputed once the edit is flushed.
    counted_before = _counted_allocations(
        db, user_id=db_transaction.user_id, transaction_type=db_transaction.transaction_type,
        amount=db_transaction.amount, is_posted=db_transaction.is_posted,
        allocation_id=db_transaction.allocation_id, category_id=db_transaction.category_id,
        account_id=db_transaction.account_id)
    counted_after = _counted_allocations(
        db, user_id=db_transaction.user_id, transaction_type=new_type,
        amount=requested.get("amount", db_transaction.amount),
        is_posted=requested.get("is_posted", db_transaction.is_posted),
        allocation_id=requested.get("allocation_id", db_transaction.allocation_id),
        category_id=requested.get("category_id", db_transaction.category_id),
        account_id=requested.get("account_id", db_transaction.account_id))
    before_ids = {a.id for a in counted_before}
    after_ids = {a.id for a in counted_after}
    budget_allocations = _lock_allocations(db, counted_before + counted_after)
    if db_transaction.loan_payment_kind:
        _validate_loan_payment_edit(db, current_user, db_transaction, requested)
    loan_stamp = _stamp_retargeted_loan_payment(db, current_user, db_transaction, requested)
    received_changed, received_amount = _received_amount_for_update(
        db, db_transaction, requested)
    foreign_post = _foreign_post_on_update(db, db_transaction, requested)
    revert = _revert_provenance(db, db_transaction, requested)

    # Store old values for balance recalculation
    old_amount = db_transaction.amount
    old_type = db_transaction.transaction_type
    old_account_id = db_transaction.account_id
    old_is_posted = db_transaction.is_posted
    old_out, old_in = transfer_sides(db_transaction)
    old_transfer_from = db_transaction.transfer_from_account_id
    old_transfer_to = db_transaction.transfer_to_account_id
    old_transaction_date = db_transaction.transaction_date
    old_paid = {account_id: loan_svc.cash_paid(db_transaction, account_id)
                for account_id in (old_account_id, old_transfer_to)}
    old_owed = {account_id: loan_svc.owed(db.get(Account, account_id))
                for account_id in old_paid if account_id}
    old_cover = loan_svc.planned_cover(db_transaction)
    
    # Reverse previous balance effects if posted
    if old_is_posted:
        if old_type == TransactionType.CREDIT:
            old_account = db.query(Account).filter(Account.id == old_account_id).first()
            if old_account:
                old_account.balance = _D(old_account.balance) - _D(old_amount)
        elif old_type == TransactionType.DEBIT:
            old_account = db.query(Account).filter(Account.id == old_account_id).first()
            if old_account:
                old_account.balance = _D(old_account.balance) + _D(old_amount)
        elif old_type == TransactionType.TRANSFER:
            if old_transfer_from:
                from_account = db.query(Account).filter(Account.id == old_transfer_from).first()
                if from_account:
                    from_account.balance = _D(from_account.balance) + old_out
            if old_transfer_to:
                to_account = db.query(Account).filter(Account.id == old_transfer_to).first()
                if to_account:
                    to_account.balance = _D(to_account.balance) - old_in
    
    # Update transaction
    update_data = transaction_update.dict(exclude_unset=True, exclude={"due_marker"})
    update_data.pop("expected_updated_at", None)
    if "budget_entry_id" in update_data:
        new_budget_entry_id = update_data.get("budget_entry_id")
        budget_entry = None
        if new_budget_entry_id:
            budget_entry = db.query(BudgetEntry).filter(
                BudgetEntry.id == new_budget_entry_id
            ).first()
        if new_budget_entry_id != db_transaction.budget_entry_id:
            # The occurrence it fulfilled was the old entry's: relinked, the row
            # stands for its own date (services/forecast.py linked_transactions).
            db_transaction.occurrence_date = None
        setattr(db_transaction, "budget_entry_id", new_budget_entry_id)
        db_transaction.is_recurring = bool(budget_entry)
        db_transaction.recurrence_frequency = budget_entry.cadence if budget_entry else None
        update_data.pop("budget_entry_id", None)

    update_data.pop("is_recurring", None)
    update_data.pop("recurrence_frequency", None)
    update_data.pop("tag_ids", None)
    # A stored receipt is shown as its route: sending that back leaves it as is.
    if update_data.get("receipt_url") is not None and update_data["receipt_url"] == \
            public_receipt_url(db_transaction.id, db_transaction.receipt_url):
        update_data.pop("receipt_url")

    update_data.pop("received_amount", None)
    for field, value in update_data.items():
        setattr(db_transaction, field, value)
    for field, value in loan_stamp.items():
        setattr(db_transaction, field, value)
    for field, value in {**foreign_post, **revert}.items():
        setattr(db_transaction, field, value)
    if received_changed:
        db_transaction.received_amount = received_amount
    if db_transaction.transaction_type != TransactionType.TRANSFER:
        # A debit or credit keeps no transfer accounts: a sent one is dropped, and
        # an edit away from a transfer clears the old ones.
        db_transaction.transfer_from_account_id = None
        db_transaction.transfer_to_account_id = None
    
    db_transaction.updated_at = next_version(db_transaction.updated_at)
    db_transaction.transfer_fee = db_transaction.transfer_fee or 0.0
    
    primary_account: Optional[Account] = None
    destination_account: Optional[Account] = None
    
    try:
        if db_transaction.transaction_type == TransactionType.TRANSFER:
            if db_transaction.transfer_from_account_id is None or db_transaction.transfer_to_account_id is None:
                raise HTTPException(status_code=400, detail="Transfer transactions require source and destination accounts")
            if db_transaction.transfer_from_account_id == db_transaction.transfer_to_account_id:
                raise HTTPException(status_code=400, detail="Transfer accounts must be different")
            
            primary_account = db.query(Account).filter(
                Account.id == db_transaction.transfer_from_account_id
            ).first()
            if not _usable(current_user, owner, primary_account):
                raise HTTPException(status_code=404, detail="Source account not found")
            
            destination_account = db.query(Account).filter(
                Account.id == db_transaction.transfer_to_account_id
            ).first()
            if not _usable(current_user, owner, destination_account):
                raise HTTPException(status_code=404, detail="Destination account not found")
            
            db_transaction.account_id = db_transaction.transfer_from_account_id
            # A transfer is recorded in its source account's currency.
            db_transaction.currency = primary_account.currency
            if db_transaction.projected_amount is not None and db_transaction.projected_currency is None:
                db_transaction.projected_currency = destination_account.currency
            if db_transaction.original_amount is not None and db_transaction.original_currency is None:
                db_transaction.original_currency = destination_account.currency
        else:
            primary_account = db.query(Account).filter(
                Account.id == db_transaction.account_id
            ).first()
            if not _usable(current_user, owner, primary_account):
                raise HTTPException(status_code=404, detail="Account not found")
            if db_transaction.currency is None:
                db_transaction.currency = primary_account.currency
            if db_transaction.projected_amount is not None and db_transaction.projected_currency is None:
                db_transaction.projected_currency = primary_account.currency
            if db_transaction.original_amount is not None and db_transaction.original_currency is None:
                db_transaction.original_currency = db_transaction.currency
    except HTTPException:
        db.rollback()
        raise
    
    # Apply new balance effects if posted
    if db_transaction.is_posted:
        if db_transaction.transaction_type == TransactionType.CREDIT and primary_account:
            primary_account.balance = _D(primary_account.balance) + _D(db_transaction.amount)
        elif db_transaction.transaction_type == TransactionType.DEBIT and primary_account:
            primary_account.balance = _D(primary_account.balance) - _D(db_transaction.amount)
        elif db_transaction.transaction_type == TransactionType.TRANSFER and primary_account and destination_account:
            new_out, new_in = transfer_sides(db_transaction)
            primary_account.balance = _D(primary_account.balance) - new_out
            destination_account.balance = _D(destination_account.balance) + new_in
    for account_id in {*old_paid, db_transaction.account_id}:
        if loan_svc.cash_paid(db_transaction, account_id) < old_paid.get(account_id, 0):
            loan_svc.stop_autopay(db, account_id)
    # The same cash can owe more: a payment re-split from principal to interest.
    for account_id, owed in old_owed.items():
        if loan_svc.owed(db.get(Account, account_id)) > owed:
            loan_svc.stop_autopay(db, account_id)

    # The budgets the row counted toward, at its old date, and those it counts
    # toward now, at its new one (both, old then new, for a budget in each).
    db.flush()
    if old_cover is not None and posting.cover_released(db, db_transaction, old_cover):
        loan_svc.stop_autopay(db, old_transfer_to)
    for allocation in budget_allocations:
        references = ([old_transaction_date] if allocation.id in before_ids else []) + (
            [db_transaction.transaction_date] if allocation.id in after_ids else [])
        _recompute_budget_total(db, allocation, references)

    if tag_ids is not None:
        replace_own_tags(db, Transaction, db_transaction.id, current_user, tag_ids)
    return db_transaction


def apply_transaction_delete(db: Session, db_transaction: Transaction) -> None:
    """Delete a row with its balance, loan and budget effects, uncommitted.

    The caller holds the owner's budget lock and the row (``FOR UPDATE``), and has checked
    that the actor may delete it. Its accounts are locked here, before their balances. The
    caller commits, and only then removes a stored receipt.
    """
    locking.lock_accounts(db, [db_transaction.account_id,
                               db_transaction.transfer_from_account_id,
                               db_transaction.transfer_to_account_id])
    
    # Update account balances if posted
    if db_transaction.is_posted:
        if db_transaction.transaction_type == TransactionType.CREDIT:
            account = db.query(Account).filter(Account.id == db_transaction.account_id).first()
            if account:
                account.balance = _D(account.balance) - _D(db_transaction.amount)
        elif db_transaction.transaction_type == TransactionType.DEBIT:
            account = db.query(Account).filter(Account.id == db_transaction.account_id).first()
            if account:
                account.balance = _D(account.balance) + _D(db_transaction.amount)
        elif db_transaction.transaction_type == TransactionType.TRANSFER:
            out, received = transfer_sides(db_transaction)
            if db_transaction.transfer_from_account_id:
                from_account = db.query(Account).filter(Account.id == db_transaction.transfer_from_account_id).first()
                if from_account:
                    from_account.balance = _D(from_account.balance) + out
            if db_transaction.transfer_to_account_id:
                to_account = db.query(Account).filter(Account.id == db_transaction.transfer_to_account_id).first()
                if to_account:
                    to_account.balance = _D(to_account.balance) - received
    if loan_svc.planned_cover(db_transaction) is not None:
        loan_svc.stop_autopay(db, db_transaction.transfer_to_account_id)
    for account_id in (db_transaction.account_id, db_transaction.transfer_to_account_id):
        if loan_svc.cash_paid(db_transaction, account_id) > 0:
            loan_svc.stop_autopay(db, account_id)

    # The budgets the row counted toward, found before it goes and recomputed at
    # its date once the delete is flushed (STU-222).
    counted = _counted_allocations(
        db, user_id=db_transaction.user_id, transaction_type=db_transaction.transaction_type,
        amount=db_transaction.amount, is_posted=db_transaction.is_posted,
        allocation_id=db_transaction.allocation_id, category_id=db_transaction.category_id,
        account_id=db_transaction.account_id)
    old_transaction_date = db_transaction.transaction_date
    db.delete(db_transaction)
    db.flush()
    for allocation in _lock_allocations(db, counted):
        _recompute_budget_total(db, allocation, [old_transaction_date])


@router.delete("/{transaction_id}",
               responses={200: {"model": Annotated[TransactionDeleted, OrOutcome()]}})
def delete_transaction(
    transaction_id: int,
    expected_updated_at: Annotated[Optional[Union[Literal["null"], datetime]], Query(
        description="The updated_at of the copy the delete was made from (its + encoded as "
                    "%2B), or the word null when that copy was never edited; a row that "
                    "changed since is a 409 stale_copy. Left out, nothing is checked")] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idem: Idempotency = Depends(idempotency_change),
):
    """Delete a transaction and update account balance.

    Under the write rule or the account owner exemption; an unposted row also
    by its creator and by an owner of any account it touches (it moves no
    balance). Anything else is reported as not found. With
    ``expected_updated_at``, a delete made from an old copy is a 409
    ``stale_copy`` and changes nothing (``core/stale_copy.py``).

    With an ``Idempotency-Key``, which needs ``expected_updated_at``, the same request
    again returns only ``{outcome: "deleted", id, updated_at}``, the row's last version
    (``core/idempotency.py``, STU-965). The row is gone, so there is no access left to
    check: the answer says nothing the caller did not send or read before.

    Deleting a payment makes its bill due again on the date it paid, when that is the last
    date the bill used, nothing else pays it and the caller may edit the bill. The reply then
    has ``bill_due_again``, a repeat of the request doesn't. Otherwise the bill stays as it is.
    """
    require_version(idem, expected_updated_at is not None)
    if isinstance(idem, Idempotency) and idem.replay is not None:
        return idem.replay
    db_transaction = get_record_or_404(db, Transaction, transaction_id, current_user,
                                       "Transaction not found")
    # The owner's budget lock first, then the bill it pays, then the row (FOR UPDATE, as the
    # DELETE needs), refreshed before anything reads it, then its accounts before their balances.
    locking.lock_owner_budgets(db, db_transaction.user_id)
    bill_due_again.lock_bill(db, transaction_id)
    db_transaction = locking.lock_transaction(db, transaction_id, for_delete=True)
    if db_transaction is None:
        raise HTTPException(status_code=404, detail="Transaction not found")
    if not RecordAccess(db, current_user).permissions(db_transaction)["can_delete"]:
        raise HTTPException(status_code=404, detail="Transaction not found")
    if expected_updated_at is not None:
        refuse_stale_copy(None if expected_updated_at == "null" else expected_updated_at,
                          db_transaction.updated_at)
    old_receipt = db_transaction.receipt_url
    outcome = ChangeOutcome(outcome="deleted", id=transaction_id,
                            updated_at=db_transaction.updated_at)
    freed = bill_due_again.date_to_give(db, current_user, db_transaction)
    apply_transaction_delete(db, db_transaction)
    given_back = bill_due_again.give(db, freed)
    finish_change(idem, db, outcome)
    # Only once the row is gone for good: a rolled-back delete keeps its file.
    remove_stored_receipt(transaction_id, old_receipt)
    reply = {"message": "Transaction deleted successfully"}
    return reply if given_back is None else {**reply, "bill_due_again": given_back}

@router.post("/{transaction_id}/upload-receipt")
async def upload_receipt(
    transaction_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user)
):
    """Upload a receipt for a transaction.

    Saved under a random name and served only by ``GET .../receipt``
    (see ``app/core/attachments.py``); ``file_url`` is that route.
    """
    # The receipt is the creator's: only they may set it, and only while they
    # may still change the row's accounts.
    db_transaction = get_record_or_404(
        db, Transaction, transaction_id, current_user, "Transaction not found",
        write=True, creator=True)
    
    # Validate file type
    file_extension = file.filename.split(".")[-1].lower()
    if file_extension not in settings.ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400, 
            detail=f"File type not allowed. Allowed types: {', '.join(settings.ALLOWED_EXTENSIONS)}"
        )
    
    # Create upload directory if it doesn't exist
    upload_dir = os.path.join(settings.UPLOAD_DIR, RECEIPTS)
    os.makedirs(upload_dir, exist_ok=True)
    
    # Save file
    filename = new_receipt_filename(transaction_id, file_extension)
    file_path = os.path.join(upload_dir, filename)
    
    with open(file_path, "wb") as buffer:
        content = await file.read()
        buffer.write(content)
    
    # Update transaction with receipt URL
    old_receipt = db_transaction.receipt_url
    new_receipt = f"{STORED_PREFIX}{RECEIPTS}/{filename}"
    db_transaction.receipt_url = new_receipt
    try:
        db.commit()
    except Exception:
        # The row keeps its old receipt, and the file that was never named goes.
        db.rollback()
        remove_stored_receipt(transaction_id, new_receipt)
        raise
    # The replaced file is removed only once the new one is committed.
    if old_receipt != new_receipt:
        remove_stored_receipt(transaction_id, old_receipt)
    
    return {"message": "Receipt uploaded successfully",
            "file_url": public_receipt_url(transaction_id, db_transaction.receipt_url)}


@router.get("/{transaction_id}/receipt")
def get_receipt(
    transaction_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """A transaction's uploaded receipt file.

    Only for a caller who sees the transaction in ``full`` view (its creator,
    while they can view every account it touches): the same rule that gives
    ``receipt_url``. Anyone else, and a missing, foreign or out-of-place file,
    gets the record routes' "Transaction not found".
    """
    not_found = HTTPException(status_code=404, detail="Transaction not found")
    db_transaction = get_record_or_404(db, Transaction, transaction_id, current_user,
                                       "Transaction not found")
    if Redactor(db, current_user).view(db_transaction) != FULL:
        raise not_found
    path = stored_receipt_path(db_transaction.id, db_transaction.receipt_url)
    if path is None:
        raise not_found
    return FileResponse(path, headers={"Cache-Control": "private, no-store",
                                       "X-Content-Type-Options": "nosniff"})

UNCATEGORIZED = "Uncategorized"
TRANSFER_FEES = "Transfer fees"
UNALLOCATED_WALLET_SPEND = "Unallocated wallet spend"
RETURNED_FROM_WALLETS = "Returned from wallets"
LOAN_INTEREST_PREFIX = "Interest: "


def category_label(t, category_names: dict, category_owners: Optional[dict] = None) -> str:
    """The summary's category name for ``t``: its category's name, or
    "Uncategorized" when it has none, the category isn't in ``category_names``
    (e.g. a deleted one), or, with ``category_owners``, the row's creator
    doesn't own it."""
    if not t.category_id:
        return UNCATEGORIZED
    if category_owners is not None and category_owners.get(t.category_id) != t.user_id:
        return UNCATEGORIZED
    return category_names.get(t.category_id, UNCATEGORIZED)


def summarize_period(
    transactions, wallet_ids: Set[int], category_names: dict, scope_ids: Set[int],
    loan_names: Optional[dict] = None, category_owners: Optional[dict] = None,
    hidden_liability_ids: Optional[Set[int]] = None,
    currency_of=None, cash_ids: Optional[Set[int]] = None,
) -> dict:
    """Income, expense and per-category totals for posted transactions.

    With ``currency_of`` ({account id: currency}.get) the totals are split by
    account currency (STU-236, plan D3) and returned as ``{"by_currency":
    {currency: totals}}``, each also carrying ``moved_in``, ``moved_out`` and
    ``transaction_count``. A row counts in its account's currency, never
    ``t.currency``; a transfer in its source's (a top-up's unallocated spend
    too, at what arrived); a transfer between two of ``cash_ids`` (in-scope
    projection-cash accounts) in different currencies is money moved:
    ``moved_out`` in the source's currency and ``moved_in`` at what arrived
    in the destination's, never income or expense. Without it, one set of
    totals, as always.

    ``scope_ids`` are the caller's in-scope accounts. A transfer counts only when
    its source is one of them: a transfer in from an account outside the scope
    (e.g. another user topping up the caller's wallet) is not the caller's
    spending, so neither its amount nor its fee is expensed.

    Spending wallets (cash on hand, e-wallets) are expensed when topped up, so:

    - expense = non-wallet debits + cash-to-wallet transfers (amount + fee) +
      income received into a wallet + the fee on every other transfer funded from
      a non-wallet account - money moved out of a wallet, unspent, into one of the
      caller's non-wallet accounts (e.g. GCash to a credit card payment, or back
      to a bank). Each fee is counted once, and a transfer's amount is otherwise
      not an expense, so a card purchase of 1,000 paid from a wallet topped up for
      it is 1,000, not 2,000;
    - debits from a wallet are not in the expense total but are shown under their
      category, and fees on transfers funded from a wallet (already expensed at
      top-up) are shown in category detail but not in the total;
    - income received into a wallet (a credit on a wallet account) is income and
      also an implicit top-up: it is added to the expense total and to
      "Unallocated wallet spend", so spending it from the wallet is categorised
      without being counted twice, and moving it on to a non-wallet account nets
      it back to zero through "Returned from wallets" (5,000 into GCash then moved
      to the bank: income 5,000, expense 0, net 5,000);
    - an "Unallocated wallet spend" row holds top-up amounts not yet accounted
      for by wallet debits and wallet-funded fees. Returned money is not wallet
      spend, so it never reduces this row; it is shown on its own, negative,
      "Returned from wallets" row instead. Together they keep the expense column
      of ``category_breakdown`` summing to ``total_expenses`` in every
      currency bucket: a top-up adds what left the source (its ``amount``) to
      the source's bucket, and the wallet's own debits net against
      unallocated in the wallet's bucket, so a cross-currency top-up never
      puts a wallet-currency figure in a source-currency row;
    - a transfer between two wallets moves no expense, and money leaving a
      wallet for an account outside the caller's scope stays wallet spend.

    Transfer fees are shown on a "Transfer fees" row: a transfer's own category
    (e.g. a savings contribution) describes the amount moved, not spending.
    A loan payment is a transfer into the loan whose amount is principal (moving
    your own money against a debt, so not an expense) and whose fee is interest;
    for a destination in ``loan_names`` ({account id: name}) that fee is shown on
    an "Interest: <loan name>" row instead, counted exactly as any other fee.
    Income is every credit. Rows without a category are grouped as "Uncategorized".
    With ``category_owners`` ({category id: owner's user id}) a row's category
    name is used only when the row's creator owns the category; a row naming
    another user's category (a stale reference) is grouped as "Uncategorized"
    too, so that user's category name is never shown.

    The breakdown is keyed by name, as it always has been (two categories with
    one name already share a row). A synthetic row ("Uncategorized", "Transfer
    fees", "Interest: <loan name>", "Unallocated wallet spend", "Returned from
    wallets") whose name a user category also uses is added into that row,
    never written over it, so no amount is lost and the expense column still
    sums to ``total_expenses``.

    Every row is counted as the caller's record view shows it (app/core/redaction.py),
    so no total reveals a field that view hides. A transfer into a loan or card
    in ``hidden_liability_ids`` (one the caller can't view) is one whole payment
    of amount + fee: no fee row, no interest split, nothing expensed. Callers
    pass only in-scope accounts in ``wallet_ids``, so whether an account outside
    the scope is a wallet never moves a total.
    """
    zero = Decimal("0")
    loan_names = loan_names or {}
    hidden_liability_ids = hidden_liability_ids or set()
    cash_ids = cash_ids or set()
    buckets: dict = {}

    def bucket(account_id) -> dict:
        key = currency_of(account_id) if currency_of is not None else None
        if key not in buckets:
            buckets[key] = {"total_income": zero, "total_expenses": zero, "moved_in": zero,
                            "moved_out": zero, "unallocated": zero, "returned": zero,
                            "breakdown": {}, "transaction_count": 0}
        return buckets[key]

    def row(b: dict, name: str) -> dict:
        return b["breakdown"].setdefault(name, {"income": zero, "expenses": zero})

    def category(t) -> str:
        return category_label(t, category_names, category_owners)

    for t in transactions:
        amount = _D(t.amount)
        b = bucket(t.account_id)
        if t.transaction_type != TransactionType.TRANSFER:
            b["transaction_count"] += 1
        if t.transaction_type == TransactionType.CREDIT:
            b["total_income"] += amount
            row(b, category(t))["income"] += amount
            if t.account_id in wallet_ids:
                # Income received into a wallet is also an implicit top-up.
                b["total_expenses"] += amount
                b["unallocated"] += amount
        elif t.transaction_type == TransactionType.DEBIT:
            row(b, category(t))["expenses"] += amount
            if t.account_id in wallet_ids:
                b["unallocated"] -= amount
            else:
                b["total_expenses"] += amount
        elif t.transaction_type == TransactionType.TRANSFER:
            source = t.transfer_from_account_id or t.account_id
            if source not in scope_ids:
                continue  # inbound from outside the caller's scope
            b = bucket(source)
            b["transaction_count"] += 1
            fee = _D(t.transfer_fee)
            destination = t.transfer_to_account_id
            if destination in hidden_liability_ids:
                # The limited view's whole payment: principal and interest together.
                amount, fee = amount + fee, zero
            from_wallet = source in wallet_ids
            to_wallet = destination in wallet_ids
            if fee:
                fee_row = (f"{LOAN_INTEREST_PREFIX}{loan_names[destination]}"
                           if destination in loan_names else TRANSFER_FEES)
                row(b, fee_row)["expenses"] += fee
            if from_wallet:
                b["unallocated"] -= fee
                if destination in scope_ids and not to_wallet:
                    b["total_expenses"] -= amount
                    b["returned"] += amount
            elif to_wallet:
                b["total_expenses"] += amount + fee
                # The top-up's row, in the source's currency: what left it. The
                # wallet's own spending nets against unallocated in the wallet's
                # bucket (above), so every category figure stays in its bucket's
                # currency, whatever arrived in the wallet.
                b["unallocated"] += amount
            else:
                b["total_expenses"] += fee
                if (currency_of is not None and source in cash_ids and destination in cash_ids
                        and currency_of(source) != currency_of(destination)):
                    # Money moved across currencies: neither income nor expense
                    # (STU-236, plan C3); the inbound leg counts what arrived.
                    b["moved_out"] += amount
                    inbound = bucket(destination)
                    inbound["moved_in"] += transfer_sides(t)[1]
                    # Counted in both buckets for now. Owner ruling 2026-11-15
                    # (STU-306 part 3, deferred): a cross-currency move counts
                    # once, in its source currency, so this inbound count goes.
                    inbound["transaction_count"] += 1

    def result(b: dict) -> dict:
        breakdown = b["breakdown"]
        if b["unallocated"]:
            row(b, UNALLOCATED_WALLET_SPEND)["expenses"] += b["unallocated"]
        if b["returned"]:
            row(b, RETURNED_FROM_WALLETS)["expenses"] -= b["returned"]
        return {
            "total_income": b["total_income"],
            "total_expenses": b["total_expenses"],
            "category_breakdown": breakdown,
        }

    if currency_of is None:
        return result(buckets.get(None) or bucket(None))
    return {"by_currency": {
        currency: {**result(b), "moved_in": b["moved_in"], "moved_out": b["moved_out"],
                   "transaction_count": b["transaction_count"]}
        for currency, b in buckets.items()
    }}


def summarize_household_private(transactions, category_names: dict, category_owners: dict,
                                default: str) -> list:
    """The "paid from other accounts" line: posted Household debits that rule (c)
    reads on the sharers' accounts outside the caller's scope. Mirrors
    household_monthly's ``paid_from_other_accounts``: debits only, each in its
    record's currency as its Limited row shows it (a row with no currency is not
    counted), by category name under the creator-owns rule. Never added into the
    caller's totals."""
    from app.services.forecast import ordered_currencies

    zero = Decimal("0")
    parts: dict = {}
    for t in transactions:
        if t.transaction_type != TransactionType.DEBIT:
            continue  # the query asks for debits only; defence for direct callers
        currency = getattr(t.currency, "value", t.currency)
        if currency is None:
            continue
        part = parts.setdefault(currency, {"total_expenses": zero, "transaction_count": 0,
                                           "category_breakdown": {}})
        amount = _D(t.amount)
        part["total_expenses"] += amount
        part["transaction_count"] += 1
        name = category_label(t, category_names, category_owners)
        part["category_breakdown"][name] = part["category_breakdown"].get(name, zero) + amount
    return [{"currency": currency, **parts[currency]}
            for currency in ordered_currencies(parts, default, keep_default=False)]


@router.get("/summary/period", responses={200: {"model": PeriodSummary}})
def get_transaction_summary(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    start_date: Optional[datetime] = Query(None, description="Start date for summary; omit for no lower bound"),
    end_date: Optional[datetime] = Query(None, description="End date for summary; omit for no upper bound"),
    account_id: Optional[int] = Query(None, description="Filter by account ID"),
    tag: Optional[int] = Query(None, description=TAG_FILTER_HELP),
):
    """Get transaction summary for a specific period"""
    # The date and tag filters, applied to the main query and the Household line alike.
    common = []
    if start_date is not None:
        common.append(Transaction.transaction_date >= start_date)
    if end_date is not None:
        common.append(Transaction.transaction_date <= end_date)
    # Only rows carrying the tag effectively; each row counts once.
    tag_id = filter_tag_id(db, current_user, tag)
    if tag_id is not None:
        common.append(effective_tag_criterion(Transaction, tag_id))
    query = db.query(Transaction).filter(*common)
    # The accounts the caller sees (inactive ones included: this is history).
    # Rows touching them that the caller may read: with a direct role that is
    # whoever entered them; through a tag share, only the sharer's own (the
    # tag-share invariant). summarize_period's source-scope guard decides
    # what a transfer from outside counts for.
    scope_ids = viewable_account_ids(db, current_user, roles=VIEW_ROLES)
    viewable = viewable_account_ids(db, current_user)
    grants = household_grants(db, current_user)
    query = query.filter(touches_accounts(Transaction, scope_ids), readable_criterion(
        Transaction, current_user, viewable, grants))
    
    if account_id:
        # An account the caller can't view matches nothing, as a nonexistent one.
        query = query.filter(Transaction.account_id == account_id,
                             Transaction.account_id.in_(scope_ids))

    transactions = [t for t in query.all() if t.is_posted]

    # Rule (c) rows outside the scope are their own line, as household_monthly's
    # paid_from_other_accounts; never in the totals above (owner decision
    # 2026-10-17, STU-336). touches_none is the main query's complement, so no row
    # is in both. A set account_id is restricted to the scope, so it can never
    # match one of these rows: skipping the query keeps a hidden id identical to
    # a nonexistent one. No Account row is loaded for them.
    private_rows = []
    if grants and not account_id:
        private_rows = db.query(Transaction).filter(
            *common,
            or_(*(household_explicit_criterion(Transaction, g) for g in grants)),
            touches_none(Transaction, scope_ids),
            Transaction.transaction_type == TransactionType.DEBIT,
            Transaction.is_posted.is_(True),
            readable_criterion(Transaction, current_user, viewable, grants),
        ).all()

    account_ids = {
        acc_id
        for t in transactions
        for acc_id in (t.account_id, t.transfer_from_account_id, t.transfer_to_account_id)
        if acc_id is not None
    }
    referenced = db.query(Account).filter(Account.id.in_(account_ids)).all() if account_ids else []
    # Wallets in the scope only: another user's account is never read as one.
    wallet_ids = {a.id for a in referenced if a.id in scope_ids and is_spending_wallet(a)}
    # Loans the caller can see get their own interest row (others stay "Transfer fees").
    loan_names = {
        a.id: a.name for a in referenced
        if a.account_type == AccountType.LOAN and can_view_account(current_user, a)
    }
    # Loans and cards the caller can't view: a payment into one is shown whole.
    hidden_liability_ids = {
        a.id for a in referenced
        if a.account_type in (AccountType.LOAN, AccountType.CREDIT)
        and not can_view_account(current_user, a)
    }
    category_ids = {t.category_id for t in (*transactions, *private_rows) if t.category_id}
    # Active categories only: a row on a deleted category falls through to
    # "Uncategorized", as it reads everywhere else (STU-338).
    categories = db.query(Category).filter(
        Category.id.in_(category_ids), Category.is_active.is_(True)).all() if category_ids else []
    # A row shows its category's name only when the row's creator owns it.
    category_names = {c.id: c.name for c in categories}
    category_owners = {c.id: c.user_id for c in categories}

    # Split by account currency (STU-236): the top-level totals and breakdown
    # are the default currency's; ``by_currency`` carries each currency's.
    from app.services.forecast import default_currency, is_projection_cash, ordered_currencies

    currencies = {a.id: a.currency.value for a in referenced if a.id in scope_ids}
    cash_ids = {a.id for a in referenced if a.id in scope_ids and is_projection_cash(a)}
    split = summarize_period(transactions, wallet_ids, category_names, scope_ids, loan_names,
                             category_owners=category_owners,
                             hidden_liability_ids=hidden_liability_ids,
                             currency_of=currencies.get, cash_ids=cash_ids)["by_currency"]
    default = default_currency(db, current_user.id)
    empty = {"total_income": Decimal("0"), "total_expenses": Decimal("0"), "moved_in": Decimal("0"),
             "moved_out": Decimal("0"), "transaction_count": 0, "category_breakdown": {}}
    by_currency = []
    for currency in ordered_currencies(split, default):
        part = split.get(currency) or empty
        by_currency.append({
            "currency": currency,
            "total_income": part["total_income"],
            "total_expenses": part["total_expenses"],
            "moved_in": part["moved_in"],
            "moved_out": part["moved_out"],
            "net_flow": (part["total_income"] - part["total_expenses"] + part["moved_in"]
                         - part["moved_out"]),
            "transaction_count": part["transaction_count"],
            "category_breakdown": part["category_breakdown"],
        })
    summary = by_currency[0]
    total_income = summary["total_income"]
    total_expenses = summary["total_expenses"]
    net_flow = summary["net_flow"]
    category_summary = summary["category_breakdown"]

    return {
        "period": {
            "start_date": start_date,
            "end_date": end_date
        },
        "summary": {
            "total_income": total_income,
            "total_expenses": total_expenses,
            "net_flow": net_flow,
            "transaction_count": len(transactions)
        },
        "category_breakdown": category_summary,
        "by_currency": by_currency,
        "household_private": summarize_household_private(
            private_rows, category_names, category_owners, default),
    }
