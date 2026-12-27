import hmac
from calendar import monthrange
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from types import SimpleNamespace
from typing import Annotated, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import Field
from sqlalchemy.orm import Session

from app.core.conditional import conditional_get
from app.core import locking
from app.core.config import settings
from app.core.context import RequestContext, request_context
from app.core.auth import get_current_active_user
from app.core.idempotency import (
    LEGACY_KEY_MESSAGE, Idempotency, finish, idempotency_deferred,
)
from app.core.database import get_db
from app.core.time import manila_midnight, manila_today, utc_now
from app.core.record_dates import (
    ENTRY_END_YEARS_AHEAD, ENTRY_NEXT_YEARS_AHEAD, refuse_record_date,
)
from app.core.access import (
    VIEW_ROLES,
    RecordAccess,
    can_edit_account,
    editable_account_ids,
    get_record_or_404,
    household_grants,
    readable_criterion,
    record_account_ids,
    require_account,
    require_owned_ref,
    viewable_account_ids,
)
from app.core.tags import (
    TAG_FILTER_HELP, effective_tag_criterion,
    filter_tag_id, own_tag_ids, replace_own_tags,
)
from app.models.budget_entry import BudgetEntry, BudgetEntryType
from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.allocation import Allocation
from app.models.transaction import RecurrenceFrequency, Transaction, TransactionType
from app.models.user import User
from app.core.redaction import (
    LIMITED, Redactor, full_view_criterion, serialize_entries, serialize_entry,
    serialize_transaction,
)
from app.schemas.budget_entry import (
    CascadeUndo,
    DateOptions,
    ForcedDateSet,
    BudgetEntryCreate,
    BudgetEntryUpdate,
    BudgetEntryOut,
    BudgetEntryListResponse,
    BudgetEntryMaterialize,
    AutoPostPreview,
    AutoPostReview,
    AutoPostReviewRequest,
    AutoPostReviewResult,
    AutoPostToggle,
    EntryOccurrences,
    InstallmentPlans,
    MaterializeDueResult,
    MaterializeUndo,
    MaterializeUndone,
    PostDueInstallmentsRequest,
    PostDueInstallmentsResult,
    ReviewInstallmentsRequest,
    ReviewInstallmentsResult,
    UpcomingOccurrences,
    FINAL_AMOUNT_MESSAGE,
    ZERO_REMAINING_MESSAGE,
    final_amount_allowed,
    zero_remaining_allowed,
)
from app.schemas.due_payment import (
    OCCURRENCE_HEADERS, InvalidRequest, Refusal, payment_responses,
)
from app.schemas.transaction import TransactionOut
from app.services import archive as archive_svc
from app.services import due_confirmation
from app.services import loans as loan_svc
from app.services import missed as missed_svc
from app.services import payment_dates
from app.services import payment_undo
from app.services import posting
from app.services.forecast import (
    _clamp_day, _linked_rows, _naive, capped_distinct_days, iter_occurrences, next_occurrence_amount,
    occurrences_paid,
)
from app.services.recurring_kinds import (
    auto_post_block, default_billing_kind, entry_kind, installment_close_day, is_capped,
    is_card_installment, is_kind_eligible, is_normalised_installment, settlement_block)
from app.services.recurrence import (
    DAY_FIELDS, MONTH_FAMILY, DayRuleError, canon, resolve_day_fields,
)
from app.services.statements import (
    load_close_overrides, load_due_overrides, statement_close, statement_due_date, usual_close)

router = APIRouter()


def _attach_occurrence_counts(db: Session, entries: list) -> list:
    """Annotate fixed-term entries with how many occurrences have actually been paid.

    An installment is "n of m". Neither n nor m is a single stored field:
    ``max_occurrences`` is decremented on each materialisation (it means occurrences
    REMAINING, which is also how ``iter_occurrences`` reads it), and ``n`` isn't
    stored at all: recording a payment moves ``next_occurrence`` on, and only a card
    statement reconcile's unpost of the latest payment (STU-761) gives one back,
    unlinking its row and adding it back to ``max_occurrences``. So n is recovered
    from the transactions that materialisation links back via ``budget_entry_id``,
    and the true total is ``n + remaining`` (computed on the client).

    The guard is ``end_mode == "after_occurrences"``, NOT ``max_occurrences`` being
    truthy: a fully-paid installment has ``max_occurrences == 0`` (falsy) but is
    still very much an installment -- it should read "6 of 6", not "Indefinite".

    Consequence worth knowing: an installment whose payments were entered by hand
    rather than via "Mark paid" reads as 0 paid, because nothing links those
    transactions to the entry. Better to under-claim than to invent a number.
    ``occurrences_paid_offset`` is the explicit escape hatch: charges paid before
    import (no linked transaction) are added to the linked count.

    Only the transactions ``linked_transactions`` counts (services/forecast.py):
    the entry creator's, and for an entry on a shared account only those on the
    entry's own accounts. An expense's payment on another account, the creator's private
    one too, counts once the schedule has passed its date (STU-1029): what everyone
    is shown then says that the date is paid, and nothing about the payment.

    Counted in ONE grouped query rather than per row -- this feeds a list endpoint.
    ``occurrences_paid`` stays ``None`` for open-ended entries, where "n of m" is
    meaningless. The count is ``forecast.occurrences_paid``, which the
    installment plans list (``missed.installment_plans``) shares.

    ``archived`` (STU-826) is computed here too, on Manila's today of the request
    (services/archive.py): a finished card installment the user archived, or one
    left automatic whose last payment's month has passed. False for every other
    entry; nothing is written.
    """
    paid = occurrences_paid(db, entries)
    archived = archive_svc.archived_flags(db, entries)
    for entry in entries:
        entry.occurrences_paid = paid[entry.id]
        entry.next_occurrence_amount = next_occurrence_amount(entry)
        entry.archived = archived[entry.id]
    return entries


def _ensure_related_resources(
    *,
    db: Session,
    user: User,
    account_id: Optional[int],
    category_id: Optional[int],
    allocation_id: Optional[int],
    owner: Optional[User] = None,
):
    """Verify the caller may reference each related record.

    The account must be one both the caller and the entry's owner (``owner``,
    default the caller) may change. Categories and allocations are never
    shared: by the same-owner rule they must belong to the caller and to the
    entry's owner.
    """
    if account_id:
        require_account(db, user, account_id, "Account not found", owner=owner)
    require_owned_ref(db, Category, category_id or None, "Category not found", user, owner)
    require_owned_ref(db, Allocation, allocation_id or None, "Allocation not found", user, owner)


PROSPECTIVE_ACCOUNT_FIELDS = (
    ("account_id", "Account not found"),
    ("transfer_to_account_id", "Transfer destination account not found"),
    ("overflow_account_id", "Overflow account not found"),
)


def _ensure_prospective_accounts(db: Session, user: User, entry: BudgetEntry,
                                 prospective_data: dict, owner: User) -> None:
    """404 unless the edit leaves the entry on accounts both the caller and its creator may change.

    Each touched-account column is read as it will be after the update (sent
    or stored). With none left, the entry is accountless and only its creator
    may make that change.
    """
    touched = [
        (prospective_data.get(field, getattr(entry, field)), detail)
        for field, detail in PROSPECTIVE_ACCOUNT_FIELDS
    ]
    touched = [(account_id, detail) for account_id, detail in touched if account_id]
    if not touched:
        if entry.user_id != user.id:
            raise HTTPException(status_code=404, detail="Budget entry not found")
        return
    for account_id, detail in touched:
        require_account(db, user, account_id, detail, owner=owner)


def _validate_overflow_account(db: Session, user: User, overflow_account_id: Optional[int],
                               owner: Optional[User] = None) -> None:
    """An overflow account is a funding source: accessible, not a wallet or a loan.

    Neither a wallet nor a loan is projection cash, so routing cannot pull an
    uncovered payment from one. Access is checked first so the type rules never
    describe an account the caller cannot see.
    """
    if not overflow_account_id:
        return
    account = require_account(db, user, overflow_account_id, "Overflow account not found",
                              owner=owner)
    if account.is_spending_wallet:
        raise HTTPException(
            status_code=400,
            detail="overflow_account_id must be a funding account, not a spending wallet",
        )
    if account.account_type == AccountType.LOAN:
        raise HTTPException(
            status_code=400,
            detail="overflow_account_id must be a funding account, not a loan",
        )


def _validate_overflow_currency(db: Session, account_id: Optional[int],
                                overflow_account_id: Optional[int], currency) -> None:
    """An overflow account covers a shortfall in its own currency only.

    It must be in the entry's account's currency (the entry's own currency when
    it has no account). Run after the access checks on both accounts.
    """
    if not overflow_account_id:
        return
    overflow = db.get(Account, overflow_account_id)
    account = db.get(Account, account_id) if account_id else None
    expected = account.currency if account is not None else currency
    if overflow is not None and expected is not None and overflow.currency != expected:
        raise HTTPException(
            status_code=400,
            detail="overflow_account_id must be in the same currency as the entry's account",
        )


def _validate_entry_account(db: Session, account_id: Optional[int]) -> None:
    """An entry is paid from (or into) its account, so that cannot be a loan.

    A loan holds no cash: paying a bill or a recurring transfer out of one would
    count owed money as cash in the projection. Paying INTO a loan is a
    recurring transfer with the loan as ``transfer_to_account_id``. Run after
    ``_ensure_related_resources``, which checks access.
    """
    if not account_id:
        return
    account = db.query(Account).filter(Account.id == account_id).first()
    if account is not None and account.account_type == AccountType.LOAN:
        raise HTTPException(
            status_code=400,
            detail="A budget entry cannot be paid from a loan; "
                   "use a recurring transfer into the loan instead",
        )


def _validate_transfer_destination(
    db: Session,
    user: User,
    account_id: Optional[int],
    transfer_to_account_id: Optional[int],
    entry_type: BudgetEntryType,
    currency=None,
    owner: Optional[User] = None,
) -> None:
    """A recurring transfer moves money between two accessible non-credit accounts.

    Only an expense entry can be one: an income entry with a destination would
    still materialise as a transfer, so it is rejected rather than ignored.

    The destination may be any account the caller can reference (bank, wallet,
    loan) except a credit card: card payments are netted by statements, and a
    projected one would need a statement cycle to land on. The source must be set
    and not a credit card either (a recurring cash advance is out of scope), so
    transfer entries never become statement charges.

    A transfer into a loan materialises as a scheduled loan payment, which must
    be in the loan's currency from an account in it (``_loan_payment_stamp`` in
    routers/transactions.py). The same rule is checked here, so an entry that
    could never be marked paid is refused when it is saved: the source account
    and the entry's ``currency`` must both match the loan's.
    """
    if not transfer_to_account_id:
        return
    if entry_type != BudgetEntryType.EXPENSE:
        raise HTTPException(
            status_code=400, detail="Only an expense entry can be a recurring transfer"
        )
    destination = db.query(Account).filter(Account.id == transfer_to_account_id).first()
    if (not destination or not can_edit_account(user, destination)
            or (owner is not None and not can_edit_account(owner, destination))):
        raise HTTPException(status_code=404, detail="Transfer destination account not found")
    if destination.account_type == AccountType.CREDIT:
        raise HTTPException(
            status_code=400, detail="A recurring transfer cannot be paid into a credit card"
        )
    if not account_id:
        raise HTTPException(status_code=400, detail="A recurring transfer needs a source account")
    if account_id == transfer_to_account_id:
        raise HTTPException(
            status_code=400, detail="Transfer source and destination must be different"
        )
    source = db.query(Account).filter(Account.id == account_id).first()
    if source is not None and source.account_type == AccountType.CREDIT:
        raise HTTPException(
            status_code=400, detail="A recurring transfer cannot be funded from a credit card"
        )
    if destination.account_type == AccountType.LOAN:
        if source is not None and source.currency != destination.currency:
            raise HTTPException(
                status_code=400,
                detail="A loan is paid from an account in its own currency",
            )
        if currency is not None and currency != destination.currency:
            raise HTTPException(
                status_code=400,
                detail="A recurring loan payment's currency must match the loan's currency",
            )


def _day_fields(cadence, next_occurrence, sent: dict, stored=None) -> dict:
    """The ``anchor_day`` and ``day_rule`` a write persists (services/recurrence.py
    ``resolve_day_fields``, plan STU-315 section 2.4); 422 when it refuses them.

    ``cadence`` and ``next_occurrence`` are the row as it will be; ``sent`` holds
    the day fields the request named (null included); ``stored`` is the row
    before an update, None on create.

    A card installment on a card with a cycle is charged on the statement close
    (``recurring_kinds.is_normalised_installment``). A create stores it so
    (``_installment_on_close``) before this runs. An update never converts a
    row: a legacy installment keeps its stored schedule, and a row that
    becomes a card installment through an update (account changed to a card,
    cap set, ``billing_kind`` moved off "bill", or a normalised entry moved to
    a card with another close day) stays legacy until the re-date script
    converts it (docs/installment-redate.md). An update is refused only when it
    would take a normalised entry off the close (``_refuse_leaving_close``).
    """
    try:
        return resolve_day_fields(cadence=cadence, next_occurrence=next_occurrence,
                                  sent=sent, stored=stored)
    except DayRuleError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None


INSTALLMENT_MONTHLY_MESSAGE = "A card installment is charged monthly on the statement close"
INSTALLMENT_CLOSE_MESSAGE = "This installment is charged on the statement close"


def _installment_on_close(db: Session, entry_in: BudgetEntryCreate, sent: dict):
    """A new card installment's ``(next_occurrence, sent day fields)``, normalised
    onto the statement close; the request's own values for any other entry.

    A card installment (``recurring_kinds.is_card_installment``, read on the
    request as it will be stored) on a card with a statement cycle is charged
    monthly on each statement close. The card is locked first and its cycle
    settings read from the locked row, so a create and a close-day change on
    the card (``accounts.update_account`` locks it too) take turns: the change
    either sees this entry and is refused, or commits first and this reads the
    new close day. Create takes no other lock, so the order holds.

    422 when the cadence is not monthly, a ``day_rule`` is sent, or an
    ``anchor_day`` other than the close day is sent. An explicit null for
    either is read as not sent. ``next_occurrence`` moves to the close of the
    statement whose cycle holds its day (``statements.statement_close``),
    keeping its time of day; its day is read as the day rules read it (UTC
    components, ``recurrence.canon``). ``max_occurrences`` and
    ``occurrences_paid_offset`` are stored as sent. A card without a cycle
    leaves the entry as sent (it is blocked from auto-posting).
    """
    request = SimpleNamespace(
        entry_type=entry_in.entry_type, transfer_to_account_id=entry_in.transfer_to_account_id,
        end_mode=(entry_in.end_mode or "indefinite").lower(),
        max_occurrences=entry_in.max_occurrences, billing_kind=entry_in.billing_kind)
    if not entry_in.account_id or not is_card_installment(
            request, db.get(Account, entry_in.account_id)):
        return entry_in.next_occurrence, sent
    card = locking.lock_accounts(db, [entry_in.account_id]).get(entry_in.account_id)
    close_day = installment_close_day(request, card)
    if close_day is None:
        return entry_in.next_occurrence, sent
    if entry_in.cadence != RecurrenceFrequency.MONTHLY:
        raise HTTPException(status_code=422, detail=INSTALLMENT_MONTHLY_MESSAGE)
    if sent.get("day_rule") is not None or sent.get("anchor_day") not in (None, close_day):
        raise HTTPException(status_code=422, detail=INSTALLMENT_CLOSE_MESSAGE)
    on = canon(entry_in.next_occurrence)
    # The statement holding the day, under the card's actual closes; the entry
    # stores that month's usual close (its nominal date), and a moved close
    # makes it effective on the actual one (``payment_dates.load_close_moves``).
    actual = statement_close(card, on.date(), closes=load_close_overrides(db, [card.id])[card.id])
    close = usual_close(close_day, actual.year, actual.month)
    return on.replace(year=close.year, month=close.month, day=close.day), {
        "anchor_day": close_day}


def _refuse_leaving_close(db: Session, entry: BudgetEntry, prospective_data: dict) -> None:
    """422 when an update would take a normalised card installment off the close.

    Compared by value on the request merged over the stored row, after its day
    fields are resolved: the cadence, ``anchor_day`` or ``day_rule`` differing
    from the stored ones is refused. A ``next_occurrence`` moved off the close
    re-anchors to its own day (``resolve_day_fields`` rule 6), so it is caught
    too. A form that re-sends the stored values unchanged passes, so a rename
    always saves. A legacy row is never refused or converted here.
    """
    if not is_normalised_installment(
            entry, db.get(Account, entry.account_id) if entry.account_id else None):
        return
    if any(prospective_data.get(f, getattr(entry, f)) != getattr(entry, f)
           for f in ("cadence", "anchor_day", "day_rule")):
        raise HTTPException(status_code=422, detail=INSTALLMENT_CLOSE_MESSAGE)


MAX_PAYMENTS = 360  # the schema's maximum for max_occurrences and occurrences_paid_offset
SCHEDULE_FIELDS = ("next_occurrence", "cadence", "anchor_day", "day_rule",
                   "semi_monthly_day_1", "semi_monthly_day_2")


def _kept_end(stored, merged, old_final: datetime) -> date:
    """The last day a payment may fall on once the schedule changes: the old
    final payment's month for a month-family cadence (a day change keeps the
    month), the same slot of that month for semi-monthly, else its day."""
    if merged.cadence != stored.cadence:
        return old_final.date()
    year, month = old_final.year, old_final.month
    if merged.cadence in MONTH_FAMILY:
        return date(year, month, monthrange(year, month)[1])
    if merged.cadence == RecurrenceFrequency.SEMI_MONTHLY:
        def month_days(e) -> list:
            return sorted({_clamp_day(year, month, getattr(e, f, None) or default)
                           for f, default in (("semi_monthly_day_1", 1),
                                              ("semi_monthly_day_2", 15))})
        stored_days, merged_days = month_days(stored), month_days(merged)
        slot = stored_days.index(old_final.day)
        return date(year, month, merged_days[min(slot, len(merged_days) - 1)])
    return old_final.date()


def _keep_final_month(entry: BudgetEntry, prospective_data: dict) -> None:
    """The final-month rule (STU-343 Plan B section 2.6): on a capped entry with
    payments left, an edit that moves the schedule (next date, cadence or a
    day field) but leaves the count as stored keeps the last payment where it
    was. The remaining count is recounted to that end and, with the cadence
    unchanged, the months moved over count as paid outside the app (moving
    back lowers that). A changed count is respected as sent. 422, before any
    write, when the new date is after the last payment or a derived figure
    passes the schema's 360. A sent ``occurrences_paid_offset`` is the base
    the derived change is added to, as the stored one is when none is sent.
    Dates are compared and walked as their UTC components (``recurrence.canon``,
    as the day rules and the stored row read them), so one instant sent with
    any offset gives the same result. ``prospective_data`` is the request
    merged with its resolved day fields; the derived fields are written into
    it. Called only on an entry stored as active: a PUT on a paused entry,
    resuming it or leaving it paused, keeps the pause behaviour (owner rulings
    2026-10-28 and 2026-10-29)."""
    merged = SimpleNamespace(**{
        f: prospective_data.get(f, getattr(entry, f))
        for f in (*SCHEDULE_FIELDS, "end_mode", "end_date", "max_occurrences",
                  "occurrences_paid_offset")})
    for f in ("next_occurrence", "end_date"):
        if getattr(merged, f) is not None:
            setattr(merged, f, canon(getattr(merged, f)))
    if not (is_capped(entry) and is_capped(merged) and entry.max_occurrences > 0):
        return
    if prospective_data.get("max_occurrences", entry.max_occurrences) != entry.max_occurrences:
        return
    def differs(field: str) -> bool:
        new, old = getattr(merged, field), getattr(entry, field)
        if field == "next_occurrence":
            return new != canon(old)
        return new != old
    if not any(differs(f) for f in SCHEDULE_FIELDS):
        return

    old_count = entry.max_occurrences
    stored_walk = capped_distinct_days(entry, canon(entry.next_occurrence), datetime.max,
                                       max_steps=2 * old_count + 2)
    if not stored_walk:
        return
    old_final = stored_walk[-1]
    kept_end = _kept_end(entry, merged, old_final)
    after_final = HTTPException(
        status_code=422,
        detail=(f"The new date is after the plan's last payment "
                f"({old_final.date().isoformat()}); change the number of payments too"))
    new_next = merged.next_occurrence
    if new_next.date() > kept_end:
        raise after_final
    merged.max_occurrences = None
    # The walk's end is exclusive: the day after the kept end, or, when that
    # day is past the last date a datetime holds, datetime.max (the same days).
    walk_end = (datetime.max if kept_end == date.max
                else datetime.combine(kept_end + timedelta(days=1), datetime.min.time()))
    new_count = len(capped_distinct_days(merged, new_next, walk_end,
                                         max_steps=2 * (MAX_PAYMENTS + 1) + 2))
    if new_count > MAX_PAYMENTS:
        raise HTTPException(
            status_code=422,
            detail="That makes more than 360 payments; change the number of payments too")
    if new_count == 0:
        raise after_final
    prospective_data["max_occurrences"] = new_count
    if merged.cadence == entry.cadence:
        new_offset = max(0, merged.occurrences_paid_offset + old_count - new_count)
        if new_offset > MAX_PAYMENTS:
            raise HTTPException(
                status_code=422,
                detail=("That counts more than 360 payments made outside the app; "
                        "change the number of payments too"))
        prospective_data["occurrences_paid_offset"] = new_offset


@router.get("/", response_model=BudgetEntryListResponse,
            dependencies=[Depends(conditional_get), Depends(request_context)])
def list_budget_entries(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    entry_type: Optional[BudgetEntryType] = Query(
        None, description="Filter by entry type (income or expense)"
    ),
    is_active: Optional[bool] = Query(None, description="Filter by active status"),
    before: Optional[datetime] = Query(
        None, description="Filter entries occurring before this datetime"
    ),
    after: Optional[datetime] = Query(
        None, description="Filter entries occurring after this datetime"
    ),
    tag: Optional[int] = Query(None, description=TAG_FILTER_HELP),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    after_id: Optional[int] = Query(
        None, ge=0,
        description=("Cursor: only entries with an id above this, in ascending id order "
                     "(send the last id of the previous page). Without it the list is "
                     "ordered by next occurrence and paged by offset."),
    ),
):
    viewable = viewable_account_ids(db, current_user)
    query = db.query(BudgetEntry).filter(readable_criterion(
        BudgetEntry, current_user, viewable, household_grants(db, current_user)))

    if entry_type:
        query = query.filter(BudgetEntry.entry_type == entry_type)
    if is_active is not None:
        # Not in the limited model: filter only the entries the caller sees in full.
        query = query.filter(
            BudgetEntry.is_active == is_active,
            full_view_criterion(BudgetEntry, current_user,
                                viewable_account_ids(db, current_user, roles=VIEW_ROLES),
                                editable_account_ids(db, current_user)))
    if before is not None:
        query = query.filter(BudgetEntry.next_occurrence <= before)
    if after is not None:
        query = query.filter(BudgetEntry.next_occurrence >= after)
    tag_id = filter_tag_id(db, current_user, tag)
    if tag_id is not None:
        query = query.filter(effective_tag_criterion(BudgetEntry, tag_id))

    if after_id is not None:
        query = query.filter(BudgetEntry.id > after_id)
        order = (BudgetEntry.id.asc(),)
    else:
        order = (BudgetEntry.next_occurrence.asc(), BudgetEntry.id.asc())

    total = query.count()
    entries = (
        query.order_by(*order)
        .offset(offset)
        .limit(limit)
        .all()
    )

    _attach_occurrence_counts(db, entries)
    return {"items": serialize_entries(db, current_user, entries), "total": total,
            "has_more": (offset + len(entries)) < total}


def _wall_day(value: Optional[datetime]) -> Optional[date]:
    """A range bound's calendar day: wall time is stored as UTC, so an aware
    value is read in UTC (``2026-10-30T00:00:00Z`` is Oct 30)."""
    if value is None:
        return None
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc)
    return value.date()


# Declared before ``/{entry_id}``, which would otherwise take the path.
@router.get("/upcoming-occurrences", response_model=UpcomingOccurrences, dependencies=[Depends(conditional_get)])
def list_upcoming_occurrences(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    ctx: RequestContext = Depends(request_context),
    account_ids: Optional[List[int]] = Query(None, description="Entries touching these accounts"),
    category_names: Optional[List[Annotated[str, Field(min_length=1, max_length=100)]]] = Query(
        None, max_length=50, description="Entries in a category of the creator's with this name"),
    uncategorized: bool = Query(
        False, description="Also match entries with no category that are not transfers; "
                           "ORed with category_names"),
    entered_by: Optional[Literal["me"]] = Query(
        None, description="'me' keeps only the caller's own entries"),
    transaction_types: Optional[List[str]] = Query(
        None, description="debit (expenses), credit (income) or transfer"),
    start_date: Optional[datetime] = Query(
        None, description="First occurrence day; Manila's tomorrow at the earliest"),
    end_date: Optional[datetime] = Query(
        None, description="Last occurrence day; two years after Manila's today at the latest"),
    search: Optional[str] = Query(None, description="Search by entry name"),
    tag: Optional[int] = Query(None, description=TAG_FILTER_HELP),
    limit: int = Query(100, ge=1, le=500),
    plan: Optional[Literal["subscription", "none"]] = Query(
        None, description="Only entries the Transactions card lists on this tab: "
                          "'subscription', or 'none' (Due and Upcoming); installments match "
                          "neither. Applied before limit"),
):
    """The occurrences after Manila's today of the recurring entries the caller
    sees in full or shared_full that no row stands for yet, posted or pending
    (services/missed.py ``upcoming_occurrences``). The filters are
    ``GET /transactions``' own, read for entries, so the Transactions page
    sends the same parameters to both."""
    types = None
    if transaction_types:
        try:
            types = frozenset(TransactionType(item.lower()) for item in transaction_types)
        except ValueError as exc:
            raise HTTPException(status_code=400,
                                detail=f"Invalid transaction type provided: {exc}") from exc
    seen = viewable_account_ids(db, current_user, roles=VIEW_ROLES)
    filters = missed_svc.UpcomingFilters(
        # Only accounts the caller can view: any other id matches nothing.
        account_ids=frozenset(i for i in account_ids if i in seen) if account_ids else None,
        transaction_types=types,
        category_names=frozenset(category_names) if category_names else None,
        uncategorized=uncategorized,
        entered_by_me=entered_by == "me",
        search=search or None,
        tag_id=filter_tag_id(db, current_user, tag),
    )
    result = missed_svc.upcoming_occurrences(
        ctx, start=_wall_day(start_date),
        end=_wall_day(end_date), filters=filters, limit=limit, plan=plan)
    return {**result, "auto_post_scheduled": settings.JOB_TOKEN is not None}


# Declared before ``/{entry_id}``, which would otherwise take the path.
@router.get("/installment-plans", response_model=InstallmentPlans, dependencies=[Depends(conditional_get)])
def list_installment_plans(ctx: RequestContext = Depends(request_context)):
    """One row per active card installment the caller sees in full or
    shared_full, with its next unrecorded charge (services/missed.py
    ``installment_plans``), for the Transactions card's Installments tab."""
    return missed_svc.installment_plans(ctx)


@router.get("/{entry_id}", response_model=BudgetEntryOut)
def get_budget_entry(
    entry_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    return serialize_entry(db, current_user, _attach_occurrence_counts(db, [entry])[0])


@router.post("/", response_model=BudgetEntryOut, status_code=201)
def create_budget_entry(
    entry_in: BudgetEntryCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idem: Idempotency = Depends(idempotency_deferred),
):
    """Create a recurring entry. A keyed replay (STU-832) rechecks the stored entry's
    accounts as the create checks them (404) before returning the first answer."""
    if isinstance(idem, Idempotency) and idem.replay is not None:
        from app.routers.transactions import recheck_stored_entry

        recheck_stored_entry(db, current_user, idem.stored)
        return idem.replay
    from app.routers.transactions import entry_replay_meta

    entry = add_budget_entry(db, current_user, entry_in)
    db.flush()
    db.refresh(entry)
    return finish(idem, db, serialize_entry(db, current_user, _attach_occurrence_counts(db, [entry])[0]),
                  model=BudgetEntryOut, status_code=201,
                  meta={"entries": [entry_replay_meta(entry)]})


def add_budget_entry(db: Session, current_user: User, entry_in: BudgetEntryCreate) -> BudgetEntry:
    """Validate and add a new recurring entry with its tags, flushed and uncommitted.

    The caller commits, so a caller that writes more in the same change (a
    transaction that repeats, services/repeat.py) commits it all at once.
    """
    # The caller's own tags only (404 otherwise); linked once the entry exists.
    tag_ids = own_tag_ids(db, current_user, entry_in.tag_ids)
    _ensure_related_resources(
        db=db,
        user=current_user,
        account_id=entry_in.account_id,
        category_id=entry_in.category_id,
        allocation_id=entry_in.allocation_id,
    )
    _validate_entry_account(db, entry_in.account_id)
    _validate_overflow_account(db, current_user, entry_in.overflow_account_id)
    _validate_overflow_currency(db, entry_in.account_id, entry_in.overflow_account_id,
                                entry_in.currency)
    _validate_transfer_destination(
        db, current_user, entry_in.account_id, entry_in.transfer_to_account_id,
        entry_in.entry_type, entry_in.currency,
    )

    next_occurrence, sent_days = _installment_on_close(
        db, entry_in,
        {f: getattr(entry_in, f) for f in DAY_FIELDS if f in entry_in.model_fields_set})
    day_fields = _day_fields(entry_in.cadence, next_occurrence, sent_days)

    entry_data = entry_in.dict()
    entry_data.pop("tag_ids", None)
    entry_data["user_id"] = current_user.id
    entry_data["end_mode"] = entry_data.get("end_mode", "indefinite").lower()
    entry_data["next_occurrence"] = next_occurrence
    entry_data.update(day_fields)
    entry = BudgetEntry(**entry_data)
    if "billing_kind" not in entry_in.model_fields_set:
        entry.billing_kind = default_billing_kind(
            db, entry, db.get(Account, entry.account_id) if entry.account_id else None)
    # A new installment dated from today starts reviewed and auto-posting; a
    # backdated one starts with both off and waits for its review (Plan B, Q2).
    # Dated by its effective date: a moved close (STU-827) is when it is charged.
    account = db.get(Account, entry.account_id) if entry.account_id else None
    if (auto_post_block(entry, account) is None
            and _first_effective(db, entry, account) >= manila_today()):
        entry.installment_reviewed_at = utc_now()
        entry.auto_post_enabled = True

    db.add(entry)
    db.flush()
    if tag_ids:
        replace_own_tags(db, BudgetEntry, entry.id, current_user, tag_ids)
    return entry


def _first_effective(db: Session, entry: BudgetEntry, account: Optional[Account]) -> date:
    """The effective date of a new entry's ``next_occurrence``: for a card
    installment charged on the close (``is_normalised_installment``) on its
    usual close, that month's actual close (``payment_dates.load_close_moves``'
    rule, read before the entry has an id); else its own day."""
    nominal = _naive(entry.next_occurrence).date()
    if not is_normalised_installment(entry, account):
        return nominal
    close_day = installment_close_day(entry, account)
    if nominal != usual_close(close_day, nominal.year, nominal.month):
        return nominal
    closes = load_close_overrides(db, [account.id])[account.id]
    return closes.get((nominal.year, nominal.month), nominal)


ENDED_MESSAGE = "This entry has ended"
PAUSED_MESSAGE = "This entry is paused"


def _refuse_paused_or_ended(entry: BudgetEntry) -> None:
    """409 for an entry that cannot be posted to: ended (cap used up, or inactive
    past its end date) or paused (any other inactive entry). An active entry
    past its end date is not refused: its unrecorded occurrences can still be
    recorded."""
    if is_capped(entry) and entry.max_occurrences <= 0:
        raise HTTPException(status_code=409, detail=ENDED_MESSAGE)
    if not entry.is_active:
        raise HTTPException(
            status_code=409,
            detail=ENDED_MESSAGE if posting.has_ended(entry, manila_today()) else PAUSED_MESSAGE)


def _first_occurrence_from_today(entry: BudgetEntry) -> Optional[datetime]:
    """The schedule's first occurrence on or after Manila's today, walked from
    the stored ``next_occurrence`` (semi-monthly days included, ``end_date``
    respected, the cap not applied), or None when nothing is left."""
    start = manila_midnight()
    end = start + timedelta(days=400)
    anchor = _naive(entry.next_occurrence)
    return next(iter(iter_occurrences(entry, start, end,
                                      max_steps=(end - anchor).days + 2,
                                      apply_cap=False)), None)


STALE_COPY_MESSAGE = "This entry changed since you opened it; reopen it to edit"


def _as_utc(value: Optional[datetime]) -> Optional[datetime]:
    """Aware UTC, microseconds kept; a naive value is read as UTC."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _same_instant(sent: datetime, stored: Optional[datetime]) -> bool:
    """Whether ``sent`` is ``stored`` (naive, read as UTC); False when ``sent``
    cannot be read in UTC."""
    if stored is None:
        return False
    try:
        return _as_utc(sent) == _as_utc(stored)
    except (OverflowError, ValueError):
        return False


# The dates an edit is bounded on, each with its reach (app/core/record_dates.py).
BOUNDED_DATES = (("next_occurrence", ENTRY_NEXT_YEARS_AHEAD), ("end_date", ENTRY_END_YEARS_AHEAD))


def _refuse_changed_dates(entry: BudgetEntry, prospective_data: dict) -> None:
    """422 for a date the edit changes to one outside its range (STU-427). A
    date left as stored, omitted or sent equal to the stored value, is not
    checked, so an entry stored with an out-of-range date still saves an
    unrelated edit; null (clearing an end date) is never refused."""
    for field, years in BOUNDED_DATES:
        sent = prospective_data.get(field)
        if sent is None or _same_instant(sent, getattr(entry, field)):
            continue
        refuse_record_date(sent, years)


def _walk_fields(entry: BudgetEntry) -> tuple:
    """The stored fields that decide which days the schedule walks."""
    return (entry.cadence, entry.anchor_day, entry.day_rule, entry.semi_monthly_day_1,
            entry.semi_monthly_day_2, _naive(entry.next_occurrence))


def _is_card(account: Optional[Account]) -> bool:
    return account is not None and account.account_type == AccountType.CREDIT


def apply_budget_entry_update(db: Session, entry: BudgetEntry, changes: dict,
                              current_user: User) -> None:
    """Validate an edit and set it on ``entry``, as ``PUT /budget-entries/{id}``
    does after its access and stale-copy checks.

    ``changes`` is ``BudgetEntryUpdate.dict(exclude_unset=True)`` without
    ``expected_updated_at`` (the caller's stale-copy guard); it is copied, not
    changed. The caller has locked ``entry`` (``locking.lock_entry``) and
    checked that ``current_user`` may edit it. Nothing is locked, flushed or
    committed here: the caller commits, or on an HTTPException leaves the
    session uncommitted (some fields may already be set on the row)."""
    owner = entry.user
    prospective_data = dict(changes)
    _refuse_changed_dates(entry, prospective_data)
    # The creator's private references, which a non-creator is never shown:
    # any request naming one is refused, null included (clearing is a change),
    # so it can neither change them nor probe their stored values.
    if entry.user_id != current_user.id and any(
            field in prospective_data for field in ("category_id", "allocation_id")):
        raise HTTPException(
            status_code=400,
            detail="Only the recurring entry's creator can change its category or allocation")
    # Tags: the caller's own only, on an entry they may edit (checked by the caller).
    tag_ids = prospective_data.pop("tag_ids", None)
    if tag_ids is not None:
        tag_ids = own_tag_ids(db, current_user, tag_ids, linked_to=(BudgetEntry, entry.id))

    def changed(field: str) -> Optional[int]:
        """The request's new reference, or None when it leaves the stored one."""
        value = prospective_data.get(field, getattr(entry, field))
        return value if value != getattr(entry, field) else None

    # Every account the entry will touch is checked as it will be (the write
    # rule), whether the edit changes it or not: the caller and the entry's
    # creator must both be able to change each one. An entry left touching no
    # account is its creator's alone, so only the creator may make it so;
    # otherwise the owner of its accounts could turn it into the creator's
    # accountless entry and move their unassigned cash.
    _ensure_prospective_accounts(db, current_user, entry, prospective_data, owner)
    # A category or allocation only when the edit changes it, so a stored
    # legacy reference never blocks an unrelated edit.
    _ensure_related_resources(
        db=db,
        user=current_user,
        account_id=None,
        category_id=changed("category_id"),
        allocation_id=changed("allocation_id"),
        owner=owner,
    )
    if "account_id" in prospective_data:
        _validate_entry_account(db, prospective_data["account_id"])
    if "overflow_account_id" in prospective_data:
        _validate_overflow_account(db, current_user, prospective_data["overflow_account_id"],
                                   owner=owner)
    if any(field in prospective_data
           for field in ("account_id", "overflow_account_id", "currency")):
        _validate_overflow_currency(
            db,
            prospective_data.get("account_id", entry.account_id),
            prospective_data.get("overflow_account_id", entry.overflow_account_id),
            prospective_data.get("currency") or entry.currency,
        )
    _validate_transfer_destination(
        db,
        current_user,
        prospective_data.get("account_id", entry.account_id),
        prospective_data.get("transfer_to_account_id", entry.transfer_to_account_id),
        prospective_data.get("entry_type") or entry.entry_type,
        prospective_data.get("currency") or entry.currency,
        owner=owner,
    )
    if "end_mode" in prospective_data and prospective_data["end_mode"] is not None:
        prospective_data["end_mode"] = prospective_data["end_mode"].lower()

    # Resuming a paused entry (stored inactive, the request sets it active). An
    # ended schedule cannot be resumed: checked on the request merged over the
    # stored row, so raising the cap or moving the end date ahead in the same
    # request is allowed. The paused months are skipped below when the request
    # leaves next_occurrence as stored (omitted, or sent unchanged, as the form
    # does) and it is before Manila's today.
    resuming = not entry.is_active and prospective_data.get("is_active") is True
    skip_paused = False
    if resuming:
        merged = SimpleNamespace(**{
            f: prospective_data.get(f, getattr(entry, f))
            for f in ("end_mode", "end_date", "max_occurrences")})
        if posting.has_ended(merged, manila_today()):
            raise HTTPException(status_code=409, detail=ENDED_MESSAGE)
        sent = prospective_data.get("next_occurrence")
        skip_paused = (
            (sent is None or _naive(sent) == _naive(entry.next_occurrence))
            and _naive(entry.next_occurrence).date() < manila_today())

    if not zero_remaining_allowed(
        prospective_data.get("end_mode", entry.end_mode),
        prospective_data.get("max_occurrences", entry.max_occurrences),
        prospective_data.get("is_active", entry.is_active),
    ):
        raise HTTPException(status_code=422, detail=ZERO_REMAINING_MESSAGE)
    # A last payment's own amount needs a finite count, as the row will be (STU-658).
    if not final_amount_allowed(
        prospective_data.get("final_amount", entry.final_amount),
        prospective_data.get("end_mode", entry.end_mode),
        prospective_data.get("max_occurrences", entry.max_occurrences),
    ):
        raise HTTPException(status_code=422, detail=FINAL_AMOUNT_MESSAGE)

    # The day fields as the row will be: the request merged over the stored row.
    prospective_data.update(_day_fields(
        prospective_data.get("cadence") or entry.cadence,
        prospective_data.get("next_occurrence") or entry.next_occurrence,
        {f: prospective_data[f] for f in DAY_FIELDS if f in prospective_data},
        stored=entry))
    _refuse_leaving_close(db, entry, prospective_data)
    # The final-month rule, only on an entry stored as active: any edit to a
    # paused entry, resuming it or leaving it paused, keeps the pause behaviour
    # (paused months are not counted, the count and the offset stay, the last
    # payment moves later; owner rulings 2026-10-28 and 2026-10-29). Read from
    # the stored row, before the request is set on it.
    if entry.is_active:
        _keep_final_month(entry, prospective_data)

    stored_next = _naive(entry.next_occurrence)
    stored_account_id = entry.account_id
    stored_walk = _walk_fields(entry)
    stored_transfer = entry.transfer_to_account_id if entry.is_active else None
    for field, value in prospective_data.items():
        setattr(entry, field, value)
    if skip_paused:
        # Skipped occurrences are not counted: max_occurrences and
        # occurrences_paid_offset stay as they are. Nothing left on or after
        # today means the schedule has ended; raising before the commit leaves
        # the row unchanged (get_db closes the session without committing).
        resumed_at = _first_occurrence_from_today(entry)
        if resumed_at is None:
            raise HTTPException(status_code=409, detail=ENDED_MESSAGE)
        entry.next_occurrence = resumed_at
    if entry.billing_kind is None and "billing_kind" not in prospective_data:
        entry.billing_kind = default_billing_kind(
            db, entry, db.get(Account, entry.account_id) if entry.account_id else None)

    # An edit never turns review or auto-post on. On a reviewed entry it clears
    # both when the card changes, the next date moves earlier, or the edited
    # entry cannot auto-post for any reason but being paused (Plan B). Any other
    # entry with the flag on loses it when ``settlement_block`` names a reason,
    # when the next date moves earlier (history would post silently), or when
    # the edit makes it a card installment (never on without a review).
    account = db.get(Account, entry.account_id) if entry.account_id else None
    moved_earlier = _naive(entry.next_occurrence) < stored_next
    if entry.installment_reviewed_at is not None:
        block = auto_post_block(entry, account)
        if (entry.account_id != stored_account_id
                or moved_earlier
                or block not in (None, "inactive")):
            entry.installment_reviewed_at = None
            entry.auto_post_enabled = False
    elif entry.auto_post_enabled and (moved_earlier or is_card_installment(entry, account)
                                      or settlement_block(entry, account) is not None):
        entry.auto_post_enabled = False

    # A forced date was validated against the old walk, so a schedule edit drops
    # them all rather than leave one out of order or resurrect it later.
    if _walk_fields(entry) != stored_walk:
        payment_dates.clear_all(db, budget_entry_id=entry.id)

    # Paused, ended or pointed elsewhere, the transfer stops feeding its account.
    if stored_transfer and not (entry.is_active
                                and entry.transfer_to_account_id == stored_transfer):
        loan_svc.transfers_stopped(db, [stored_transfer])

    # An edit that leaves the entry no longer a finished installment (revived, or
    # turned into a bill) forgets its archive choice (STU-826); an account change
    # alone keeps it (services/archive.py ``forget_unless_finished``).
    archive_svc.forget_unless_finished(entry, account)

    # Set explicitly so every successful edit moves the version the guard
    # reads, a tag-only edit (no column change) included.
    entry.updated_at = utc_now()
    db.add(entry)
    if tag_ids is not None:
        replace_own_tags(db, BudgetEntry, entry.id, current_user, tag_ids)


@router.put("/{entry_id}", response_model=BudgetEntryOut)
def update_budget_entry(
    entry_id: int,
    entry_update: BudgetEntryUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    # Locked and refreshed before its checks and its tag-link writes (STU-226), so
    # an edit and a concurrent materialize or delete of the entry take turns.
    entry = locking.lock_entry(db, entry_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    if not RecordAccess(db, current_user).permissions(entry)["can_edit"]:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    prospective_data = entry_update.dict(exclude_unset=True)
    # The stale-copy guard, after the edit check so a caller who cannot edit
    # gets 404 and learns nothing. Popped so it is never set on the row.
    if "expected_updated_at" in prospective_data:
        expected = prospective_data.pop("expected_updated_at")
        if _as_utc(expected) != _as_utc(entry.updated_at):
            raise HTTPException(status_code=409, detail=STALE_COPY_MESSAGE)
    apply_budget_entry_update(db, entry, prospective_data, current_user)
    db.commit()
    db.refresh(entry)
    return serialize_entry(db, current_user, _attach_occurrence_counts(db, [entry])[0])


@router.delete("/{entry_id}", status_code=204)
def delete_budget_entry(
    entry_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Delete a recurring entry.

    Under the write rule, the account owner exemption, by its creator, or by
    an owner of any account it touches (an entry moves no balance). Deleting
    it unlinks the transactions linked to it, so it is
    refused (409) while any of them the caller reads is not one they may
    edit: a delete never changes a visible transaction the caller could not
    change directly, whoever created it (a creator demoted or revoked on the
    account their own linked transaction sits on included). Deactivating the
    entry is the way to stop it then. Linked rows the caller cannot read are
    unlinked without counting (STU-242): refusing on them would disclose
    that they exist. Locks follow the ledger's global order (``app.core.locking``): the
    owner's budget lock, then the entry ``FOR UPDATE``, before its linked rows
    are unlinked and it is deleted. Unlinking mirrors the transaction update's
    unlink: ``is_recurring`` and ``recurrence_frequency`` are cleared here, and
    the ORM nulls ``budget_entry_id`` (the foreign key has no ``ondelete``), so
    ``is_recurring == (budget_entry_id IS NOT NULL)`` holds on every row.
    ``occurrence_date`` is kept.
    """
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    locking.lock_owner_budgets(db, entry.user_id)
    entry = locking.lock_entry(db, entry_id, for_delete=True)
    if entry is None:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    access = RecordAccess(db, current_user)
    if not access.permissions(entry)["can_delete"]:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    linked = db.query(Transaction).filter(Transaction.budget_entry_id == entry.id).all()
    # Only rows the caller reads count: a row they cannot read must not change the
    # response, or a refusal would tell them it exists.
    if any(access.readable(txn) and not access.permissions(txn)["can_edit"] for txn in linked):
        raise HTTPException(
            status_code=409,
            detail="This recurring entry has transactions you can't edit linked to it; "
                   "deactivate it instead")
    for txn in linked:
        txn.is_recurring = False
        txn.recurrence_frequency = None
    if entry.is_active:
        loan_svc.transfers_stopped(db, [entry.transfer_to_account_id])
    db.delete(entry)
    db.commit()


NO_ACCOUNT_MESSAGE = "This entry has no account to post to"
CANT_EDIT_MESSAGE = "This occurrence is recorded on a transaction you can't edit"
GONE_MESSAGE = "Transaction no longer exists; resend with a new key"
SKIPPED_HEADER_LIMIT = 60  # the most skipped dates ``X-Occurrences-Skipped`` lists


def _lock_entry_to_change(db: Session, current_user: User, entry_id: int) -> BudgetEntry:
    """The entry, locked in the ledger's order and checked for the write rule.

    The owner's budget lock, then the entry (``FOR NO KEY UPDATE``), before
    anything is checked (``app.core.locking``): two payments of one entry then
    queue here and the second sees the first's advance; a payment queued behind
    a delete of the entry finds it gone. The caller needs the write rule on the
    entry (404 otherwise).

    The session is expired after the owner lock (nothing is pending: every
    caller calls this first), so the entry, its accounts and their shares are
    read again under the locks: a demotion committed while the caller waited
    is seen, not the copies the first read loaded.
    """
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    locking.lock_owner_budgets(db, entry.user_id)
    db.expire_all()
    entry = locking.lock_entry(db, entry_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    if not RecordAccess(db, current_user).permissions(entry)["can_edit"]:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    return entry


def _lock_entry_to_post(db: Session, current_user: User, entry_id: int) -> BudgetEntry:
    """``_lock_entry_to_change``, for an entry that also needs an account to post to."""
    entry = _lock_entry_to_change(db, current_user, entry_id)
    if not entry.account_id:
        raise HTTPException(status_code=400, detail=NO_ACCOUNT_MESSAGE)
    return entry


@router.post("/post-due-installments", response_model=PostDueInstallmentsResult,
             response_model_exclude_unset=True)
def post_due_installments(
    payload: PostDueInstallmentsRequest = PostDueInstallmentsRequest(),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Post due payments now: every due month of the auto-post-on card
    installments and autopay cash entries the caller can edit, through Manila's
    today, as the caller
    (services/posting.py ``post_due_installments``; the rows belong to each
    entry's creator), then the due payments of the autopay loans the caller
    manages (``post_due_loans``; the rows belong to each loan's owner). The same
    run as the daily job, under the same locks, so whichever runs second finds
    nothing due. A ``through`` is not accepted. Each entry and loan commits on its
    own; one that cannot post is listed with its reason and the rest still run.

    ``trigger`` is ``button`` (Post now, the default) or ``page_open`` (the
    Transactions page's automatic run). A page-open run first claims the
    caller's 15-minute slot (``posting.claim_page_open``, committed on its
    own); without it the response is ``throttled`` and nothing is posted.
    Post now is never throttled."""
    if payload.trigger == "page_open" and not posting.claim_page_open(db, current_user):
        return {"trigger": payload.trigger, "throttled": True, "posted": 0, "skipped": {},
                "entries": []}
    today = manila_today()
    result = posting.post_due_installments(db, through=today, actor_scope=current_user)
    posting.post_due_loans(db, through=today, actor_scope=current_user, result=result)
    return {"trigger": payload.trigger, "throttled": False, "posted": result.posted,
            "skipped": dict(result.skipped), "entries": result.entries,
            **({"loans": result.loans} if result.loans else {})}


@router.post("/review-installments", response_model=ReviewInstallmentsResult)
def review_installments(
    payload: ReviewInstallmentsRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Review several clean card installments at once (STU-474): turn auto-post
    on for each, bound to its snapshot ``clean_review`` (services/missed.py).

    The items are processed in ascending ``entry_id``, each in its own
    transaction, as ``post_due_installments`` runs its entries:

    1. ``_lock_entry_to_post``: the creator's owner lock, then the entry; the
       caller needs ``can_edit`` on it.
    2. ``_apply_review`` with no links and ``require_clean``: the single
       review's replay, paused/ended, block and binding checks, then a refusal
       (``NOT_CLEAN``) of an entry with a missed month or a candidate, before
       anything is written; then reviewed and on, and the walk recorded. Any
       walked month that is not ``already_posted`` refuses it too (rolled
       back), so a batch never writes a row.
    3. A review is committed (a replay writes nothing and is rolled back); an
       ``HTTPException`` rolls back that entry only and is reported by
       ``_batch_outcome``, and the rest still run.

    Any other exception is a 500: the entries before it stay committed, and a
    retry of the same request finds them ``replayed``.
    """
    results = []
    for item in sorted(payload.items, key=lambda item: item.entry_id):
        db.expire_all()
        try:
            entry = _lock_entry_to_post(db, current_user, item.entry_id)
            applied = _apply_review(db, entry, current_user, manila_today(),
                                    entry_version=item.entry_version,
                                    review_token=item.review_token, links=[],
                                    require_clean=True)
        except HTTPException as exc:
            db.rollback()
            outcome, detail = _batch_outcome(exc)
        else:
            if applied.replayed:
                db.rollback()
                outcome = "replayed"
            else:
                db.commit()
                outcome = "reviewed"
            detail = None
        results.append({"entry_id": item.entry_id, "outcome": outcome, "detail": detail})
    return {"results": results,
            "reviewed": sum(1 for row in results if row["outcome"] in ("reviewed", "replayed"))}


@router.get("/{entry_id}/occurrences", response_model=EntryOccurrences)
def list_entry_occurrences(
    entry_id: int,
    include: Optional[date] = Query(
        None, description="An occurrence (YYYY-MM-DD) to list whatever its distance from today"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """The occurrences a Mark paid can record, with what each is already linked
    to (services/posting.py ``entry_occurrences``). Needs ``can_post`` on the
    entry (404 otherwise); an ``include`` off the schedule, or more than two
    years after Manila's today, is a 422."""
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    if not RecordAccess(db, current_user).permissions(entry)["can_post"]:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    return posting.entry_occurrences(db, entry, current_user, include)


def _occurrence_headers(outcome, occurrence: datetime, skipped: list) -> dict:
    """The ``X-Occurrence*`` headers of a Mark paid (listed in main.py's CORS
    ``expose_headers``; read by ``readMaterializeHeaders`` in the shared package)."""
    headers = {
        "X-Occurrence-Outcome": outcome.value,
        "X-Occurrence-Recorded": occurrence.date().isoformat(),
        "X-Occurrences-Skipped-Count": str(len(skipped)),
    }
    if skipped:
        headers["X-Occurrences-Skipped"] = ",".join(
            occ.date().isoformat() for occ in skipped[:SKIPPED_HEADER_LIMIT])
    return headers


@router.put("/{entry_id}/occurrences/{day}/date")
def set_occurrence_date(
    entry_id: int,
    day: date,
    body: ForcedDateSet,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Force the occurrence on the scheduled ``day`` onto another date.

    The occurrence keeps ``day`` as its identity; ``effective_date`` decides when
    it is due, shown, overdue and posted (services/payment_dates.py). The
    scheduled date itself clears it. The caller needs the write rule on the
    entry (404 otherwise, ``_lock_entry_to_post``).

    422 on a ``day`` that is not an occurrence of the walk from
    ``next_occurrence``, more than 31 days from ``day``, not strictly between the
    effective dates of the occurrences either side, or outside the record dates,
    and on ``day`` itself while a moved statement close dates the occurrence
    elsewhere (``posting.usual_date_under_moved_close``).
    409 when a row, posted or pending, is linked to the occurrence: its date is
    the transaction's. Returns ``{occurrence_date, effective_date}``.

    ``mode: "overlap"`` also allows the date of the next occurrence (never the
    previous one's); absent or null keeps the strict rule. Every other refusal stands.

    ``mode: "cascade"`` (Delay all) delays this payment and every later one by
    moving the schedule itself (``posting.plan_cascade``): ``next_occurrence``
    becomes ``effective_date``, nothing is forced and every forced date goes.
    Only the oldest occurrence no posted row stands for may cascade, and only
    later. Returns ``{occurrence_date, effective_date}`` (both the new scheduled
    day) and ``cascade: {from, rule, remaining, previous, undo_token}``:
    ``previous`` is the schedule before it and ``undo_token`` puts it back
    (``POST /budget-entries/{id}/cascade-undo``).

    On a card the date decides which statement bills the charge, by design: a
    charge that posts late falls into the next one. A date inside a closed
    statement is a 422 (``posting.STATEMENT_CLOSED``); an unrecorded occurrence on
    a closed statement may leave it. The response adds ``statement_close`` and
    ``statement_due``, null on a card with no cycle. The account is locked after
    the entry (the ledger's order) because ``update_account`` changes its type
    and cycle under that lock, so the check reads the settings that stand.
    """
    entry = _lock_entry_to_post(db, current_user, entry_id)
    account = locking.lock_accounts(db, [entry.account_id]).get(entry.account_id)
    card = account if _is_card(account) else None
    if body.mode == "cascade":
        plan, previous = posting.cascade(db, entry, current_user, day, body.effective_date,
                                         account, card)
        result = {"occurrence_date": body.effective_date, "effective_date": body.effective_date,
                  "cascade": {
                      "from": day, "rule": plan.rule, "remaining": plan.remaining,
                      "previous": {field: previous[field] for field in (
                          "next_occurrence", "anchor_day", "day_rule", "end_date",
                          "max_occurrences")},
                      "undo_token": posting.cascade_undo_token(db, entry, previous)}}
    else:
        posting.set_forced_date(db, entry, current_user, day, body.effective_date, card=card,
                                overlap=body.mode == "overlap")
        result = {"occurrence_date": day, "effective_date": body.effective_date}
    if card is not None:
        closes = load_close_overrides(db, [card.id])[card.id]
        due = statement_due_date(card, body.effective_date,
                                 due_overrides=load_due_overrides(db, [card.id])[card.id],
                                 closes=closes)
        result["statement_close"] = statement_close(card, body.effective_date, closes=closes)
        result["statement_due"] = due.date() if due is not None else None
    db.commit()
    return result


@router.get("/{entry_id}/occurrences/{day}/date-options", response_model=DateOptions)
def occurrence_date_options(
    entry_id: int,
    day: date,
    effective_date: date = Query(..., description="The date the occurrence was refused (YYYY-MM-DD)"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """What the occurrence on the scheduled ``day`` can do instead of moving to
    ``effective_date``: join the next payment (``mode: "overlap"``) or delay it
    and every later one (``mode: "cascade"``), each with the exact text its PUT
    refuses with when unavailable (``posting.date_options``). Read-only: it takes
    no lock and writes nothing; the PUT re-validates under the locks. The caller
    needs the write rule on the entry (404 otherwise); an entry with no account is
    a 400, as for the PUT."""
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    if not RecordAccess(db, current_user).permissions(entry)["can_edit"]:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    if not entry.account_id:
        raise HTTPException(status_code=400, detail=NO_ACCOUNT_MESSAGE)
    account = db.get(Account, entry.account_id)
    card = account if _is_card(account) else None
    return posting.date_options(db, entry, day, effective_date, account, card)


@router.delete("/{entry_id}/occurrences/{day}/date", status_code=204)
def clear_occurrence_date(
    entry_id: int,
    day: date,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Put an occurrence back on its scheduled date.

    The same access and lock as the PUT; 204 whether or not one was set. 409
    when a neighbour is forced so that the scheduled date would no longer fall
    between its neighbours (``posting.clear_forced_date``).
    """
    entry = _lock_entry_to_post(db, current_user, entry_id)
    posting.clear_forced_date(db, entry, day)
    db.commit()
    return Response(status_code=204)


@router.post("/{entry_id}/cascade-undo", response_model=BudgetEntryOut)
def undo_cascade(
    entry_id: int,
    body: CascadeUndo,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Undo a Delay all (``mode: "cascade"``) with the ``undo_token`` it replied with.

    The same access and locks as the PUT (``_lock_entry_to_post``). Restores the
    schedule columns, the review and auto-post flags and the forced dates as
    they were before the cascade (``posting.undo_cascade``), not through the
    schedule edit, which would turn auto-post off and drop the forced dates.
    422 for a token that is not this entry's; 409 once the entry has changed
    since the cascade (a payment recorded or linked, an edit, a forced date set,
    or this Undo already applied). Returns the entry.
    """
    entry = _lock_entry_to_post(db, current_user, entry_id)
    posting.undo_cascade(db, entry, current_user, body.undo_token)
    db.commit()
    db.refresh(entry)
    return serialize_entry(db, current_user, _attach_occurrence_counts(db, [entry])[0])


PAY_FROM_CREATOR_MESSAGE = "Only the recurring entry's creator can pay it from another account"
PAY_FROM_KIND_MESSAGE = "Pay from is only for open-ended expenses"
PAY_FROM_ADVANCE_MESSAGE = "A payment from another account always advances the schedule"
PAY_FROM_TAKEN_MESSAGE = "This occurrence already has a transaction; it stays on its own account"
INACTIVE_ACCOUNT_MESSAGE = "This account is inactive"
HELD_ELSEWHERE_ADVICE = ("It isn't posted yet, so nothing was recorded. To add a second one, use "
                         "Mark paid in the app.")
HELD_ELSEWHERE_DUE_ADVICE = "Mark these dates paid one at a time."


def _payable_account(db: Session, current_user: User, entry: BudgetEntry,
                     account_id: int) -> Account:
    """The account Pay from records on, or the refusal: one both the caller and
    the entry's creator may change (404), not a loan (``_validate_entry_account``)
    and active (400). Run before the account lock and again on the locked,
    refreshed row (``cards._check_payment``'s pattern); ``require_account``
    reads each role afresh."""
    account = require_account(db, current_user, account_id, "Account not found",
                              owner=entry.user)
    _validate_entry_account(db, account.id)
    if not account.is_active:
        raise HTTPException(status_code=400, detail=INACTIVE_ACCOUNT_MESSAGE)
    return account


def _pay_from(db: Session, current_user: User, entry: BudgetEntry,
              payload: BudgetEntryMaterialize):
    """Mark paid on ``payload.account_id``, another account than the entry's:
    ``(occurrence, skipped, recorded)``, uncommitted.

    Under the budget and entry locks (``_lock_entry_to_post``), in this order:
    the eligibility 400s before any row is read (only the entry's creator, only
    an open-ended expense, always advancing); the occurrence; the 409 when any
    row of the creator's already stands on its day, on any account
    (``posting.occurrence_taken``); the account's checks, then its lock (after
    the entry's, the ledger's order) and the same checks on the locked row,
    held to the commit; with ``make_entry_account`` the account edit, exactly
    as ``PUT /budget-entries/{id}`` makes it; Charged and the currency rule
    against the chosen account; then one new row and the advance, never
    ``record_occurrence``'s linked-row paths. A refusal after the account edit
    leaves the session uncommitted, so nothing is saved."""
    if entry.user_id != current_user.id:
        raise HTTPException(status_code=400, detail=PAY_FROM_CREATOR_MESSAGE)
    if not is_kind_eligible(entry) or is_capped(entry):
        raise HTTPException(status_code=400, detail=PAY_FROM_KIND_MESSAGE)
    if not payload.advance:
        raise HTTPException(status_code=400, detail=PAY_FROM_ADVANCE_MESSAGE)

    occurrence, skipped = posting.resolve_occurrence(db, entry, payload.occurrence_date)
    if posting.occurrence_taken(db, entry, occurrence.date(), payload.confirmed):
        raise HTTPException(status_code=409, detail=PAY_FROM_TAKEN_MESSAGE)

    account_id = payload.account_id
    _payable_account(db, current_user, entry, account_id)
    locking.lock_accounts(db, [account_id])
    account = _payable_account(db, current_user, entry, account_id)

    if payload.make_entry_account:
        apply_budget_entry_update(db, entry, {"account_id": account_id}, current_user)
    if not payload.is_posted and entry_kind(entry, account) not in (
            "subscription", "installment", "bill"):
        raise HTTPException(status_code=400,
                            detail="Only a card expense can be recorded as charged")
    recorded = posting.record_new_occurrence(db, entry, current_user, payload, occurrence,
                                             account_id=account_id)
    return occurrence, skipped, recorded


def _entry_update_checks(entry: BudgetEntry, account_id: int) -> list:
    """The account checks Pay from's ``make_entry_account`` edit runs
    (``_ensure_prospective_accounts``): ``[account id, refusal]`` for each account the
    entry will touch, in that order."""
    prospective = {"account_id": account_id}
    return [[prospective.get(field, getattr(entry, field)), detail]
            for field, detail in PROSPECTIVE_ACCOUNT_FIELDS
            if prospective.get(field, getattr(entry, field))]


def _recorded_meta(entry_accounts: tuple, entry: BudgetEntry, recorded, answered: list,
                   entry_update: Optional[list] = None) -> dict:
    """A Mark paid's replay metadata (STU-832): the entry's accounts as the request
    found them and its creator, Pay from's entry-update checks (``entry_update``), and
    each recorded transaction with its outcome, type, accounts (both legs of a transfer),
    creator and the view its serialised answer carries (``answered``, the stored
    bodies in the same order: never a second access read, which a revocation in
    between could make disagree with the body), in the answer's order."""
    def item(txn: Transaction, outcome, body) -> dict:
        kind = txn.transaction_type
        return {"id": txn.id, "outcome": outcome.value, "transaction_type": getattr(kind, "value", kind),
                "account_id": txn.account_id,
                "transfer_from_account_id": txn.transfer_from_account_id,
                "transfer_to_account_id": txn.transfer_to_account_id,
                "accounts": list(record_account_ids(txn)), "creator": txn.user_id,
                "view": body.view}

    return {"entry": {"accounts": list(entry_accounts), "creator": entry.user_id},
            "entry_update": entry_update or [],
            "transactions": [item(r.transaction, r.outcome, body)
                             for r, body in zip(recorded, answered, strict=True)]}


def _legs(transaction_type, account_id, source, destination) -> tuple:
    """A transaction's accounts by leg: a transfer's account and both legs, in order, so
    swapping the legs changes them; a debit's or credit's account alone."""
    if transaction_type in (TransactionType.TRANSFER, TransactionType.TRANSFER.value):
        return (account_id, source, destination)
    return (account_id, None, None)


def _editable(db: Session, user, account_ids) -> bool:
    """Whether ``user`` holds an edit role on every one of ``account_ids`` now."""
    for account_id in account_ids:
        account = db.query(Account).filter(Account.id == account_id).first()
        if account is None or not can_edit_account(user, account):
            return False
    return True


def _view_narrowed(db: Session, user: User, txn: Transaction, item: dict) -> bool:
    """Whether ``user`` would now get the limited view of ``txn`` where the stored
    answer gave a full or shared one (``item["view"]``; a record without one is read
    as full)."""
    return item.get("view", "full") != LIMITED and Redactor(db, user).view(txn) == LIMITED


def _recheck_mark_paid_replay(db: Session, current_user: User, entry_id: int,
                              idem: Idempotency) -> None:
    """A Mark paid or Post N due replay's checks (STU-832), in this order:

    - the entry as it is now: the write rule, its creator's included (404);
    - a legacy-format record: 409, resend with a new key;
    - then each recorded transaction in the answer's order: deleted since (409,
      resend with a new key); moved since, any account it touches added, removed,
      changed or swapped between legs (409 unless the caller can edit every account of
      both versions); then the check its outcome passed on the first request, against
      the accounts it had then: ``created`` the create's account checks for the caller
      and the entry's creator (404), ``posted_pending`` the edit right for the caller
      and the row's creator (409), ``already_posted`` the entry's write rule on the
      entry's accounts as the request found them and no narrower view of the
      transaction than the answer gave (a full or shared view the caller would now get
      as limited: a first request would answer with that) (404); and whatever its
      outcome and view, the caller can still read it (404): a payment on another account
      (``posting.payments_by_day``) needs none of the entry's accounts;
    - last, Pay from's entry-update checks when it made the funding account the entry's
      (each account the entry then touched, for the caller and the entry's creator).
    """
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    access = RecordAccess(db, current_user)
    if not access.permissions(entry)["can_edit"]:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    if idem.legacy:
        raise HTTPException(status_code=409, detail=LEGACY_KEY_MESSAGE)
    from app.routers.transactions import recheck_stored_transaction

    meta = idem.replay_meta
    original_entry = meta["entry"]
    for item in meta["transactions"]:
        txn = db.query(Transaction).filter(Transaction.id == item["id"]).first()
        if txn is None:
            raise HTTPException(status_code=409, detail=GONE_MESSAGE)
        stored, current = list(item["accounts"]), list(record_account_ids(txn))
        moved = (_legs(item["transaction_type"], item["account_id"],
                       item["transfer_from_account_id"], item["transfer_to_account_id"])
                 != _legs(txn.transaction_type, txn.account_id, txn.transfer_from_account_id,
                          txn.transfer_to_account_id))
        if moved and not _editable(db, current_user, dict.fromkeys(stored + current)):
            raise HTTPException(status_code=409, detail=CANT_EDIT_MESSAGE)
        if item["outcome"] == posting.Outcome.CREATED.value:
            recheck_stored_transaction(db, current_user, item, owner=db.get(User, entry.user_id))
        elif item["outcome"] == posting.Outcome.POSTED_PENDING.value:
            if not (_editable(db, current_user, stored)
                    and _editable(db, item["creator"], stored)):
                raise HTTPException(status_code=409, detail=CANT_EDIT_MESSAGE)
        elif not (_editable(db, current_user, original_entry["accounts"])
                  and _editable(db, original_entry["creator"], original_entry["accounts"])
                  and not _view_narrowed(db, current_user, txn, item)):
            raise HTTPException(status_code=404, detail="Budget entry not found")
        if not access.readable(txn):
            raise HTTPException(status_code=404, detail="Budget entry not found")
    for account_id, detail in meta.get("entry_update", []):
        require_account(db, current_user, account_id, detail, owner=original_entry["creator"])


@router.post("/{entry_id}/materialize", response_model=TransactionOut, status_code=201,
             responses={
                 200: {"model": TransactionOut, "headers": OCCURRENCE_HEADERS, "description": (
                     "`posted_pending`: the planned transaction was posted. `already_posted`: "
                     "someone had paid it, and this is that transaction")},
                 201: {"headers": OCCURRENCE_HEADERS, "description": (
                     "`created`: a new transaction was recorded")},
                 **payment_responses(
                     "`due_changed`: the date or amount confirmed is not the occurrence's now, "
                     "the schedule no longer has it, or the card or loan it pays changed since "
                     "`due_marker` was read; or, with nothing confirmed, the date is not left to "
                     "pay. Nothing was recorded; the body says what is owed now. A sentence for any other conflict, "
                     "such as a payment this person already holds for the date on another account, unless "
                     "`second_payment` is true",
                     invalid=", or only part of what was confirmed was sent",
                     refused=", or `amount` is in another currency than the payment it is "
                             "recorded on"),
             })
def materialize_budget_entry(
    entry_id: int,
    payload: BudgetEntryMaterialize = BudgetEntryMaterialize(),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    # Last, so a direct call (entry_id, payload, db=, current_user=) still works;
    # FastAPI injects it by its type.
    response: Response = None,
    idem: Idempotency = Depends(idempotency_deferred),
):
    """
    Record one occurrence of a recurring entry (Mark paid) and advance its schedule.

    The occurrence is ``occurrence_date`` (matched by calendar day against the
    schedule from ``next_occurrence``; 422 when it is not one of its
    occurrences or is more than two years after Manila's today), else the
    schedule's first occurrence (``next_occurrence``, or for a semi-monthly one
    stored off its days the next scheduled day). A capped installment records
    its oldest unrecorded month only (409 for a later one). An expense with a last payment
    also records a later one when every date before it is paid, on whatever account: the
    schedule passes those first, in the same commit, and uses up a payment for each
    (STU-1029). See services/posting.py ``record_occurrence``: an occurrence is recorded once.

    - No linked row: a new posted transaction (201, ``created``), dated
      ``transaction_date`` or the occurrence, through the transaction-create
      path (so account balances and budget-allocation deltas stay consistent).
    - One pending linked row: that row is posted as the caller, through the
      ``PUT /transactions/{id}`` path (200, ``posted_pending``); 409 when the
      caller cannot edit it.
    - One posted linked row: nothing new is recorded and the schedule moves on
      (200, ``already_posted``); with ``advance`` False a 409.
    - More than one linked row: 409.
    - No posted linked row, but a payment of an expense on another account (STU-1018,
      ``posting.paid_elsewhere``; a pending linked row then stays as it is): nothing is
      recorded. When the caller can read that payment it is the answer and the schedule moves
      on (200, ``already_posted``), or a 409 "This occurrence is already recorded" with
      ``advance`` False or with ``is_posted`` False. When they can't, it is a 409 ``due_changed`` with what is still unpaid, which leaves the day
      out and doesn't mention a payment.

    - A payment the caller holds (not posted) on another account than a shared bill's, which
      the schedule doesn't count either: a 409 that says so, for the entry's creator only, whose
      payment it is, unless ``second_payment`` is true. Then the rules above apply as if it
      weren't there (STU-1023, ``posting.held_elsewhere``). Pay from has its own refusal below,
      with or without the field.

    With ``is_posted`` False (Charged, a card expense only: 400 for any other
    entry) the occurrence gets one new pending debit linked to it (201,
    ``created``) and the card balance does not move; it is posted later on the
    Activity page. An occurrence already linked is a 409: "This occurrence
    is already charged; post it on the Activity page" for a pending row,
    "This occurrence is already recorded" for a posted one.

    The body is the transaction. Headers report what was recorded:
    ``X-Occurrence-Outcome``, ``X-Occurrence-Recorded`` (the occurrence's
    day), ``X-Occurrences-Skipped-Count`` (every earlier occurrence left
    unrecorded, always present) and ``X-Occurrences-Skipped`` (the oldest of
    them, at most 60 comma-separated days; absent when there are none).

    With ``advance`` the schedule then moves past the recorded occurrence,
    deactivating the entry when it passes its end date or exhausts its
    occurrences. A capped installment (``end_mode`` "after_occurrences" with
    ``max_occurrences`` set) always advances: ``advance`` False is a 400,
    because a payment that doesn't use up an occurrence would pass the
    installment's total.

    An entry that has ended (its cap used up, or inactive past its end date) is
    refused with a 409 "This entry has ended", and any other inactive entry with
    a 409 "This entry is paused", before anything else is checked or written.

    With ``advance`` False the schedule stays put, so the projection would list
    that occurrence AND the transaction. It doesn't, for every entry type
    (cash, card or transfer): the transaction records the occurrence it fulfils
    (``occurrence_date``), and the transaction suppresses that one occurrence
    while it is still on the entry's account(s) (see ``_linked_occurrence_days``
    and its use in ``collect_events`` in services/forecast.py). This holds with
    a custom ``transaction_date`` on another day too.

    A recurring transfer into a loan posts as a scheduled loan payment
    (``loan_payment_kind`` "scheduled", see ``_loan_payment_stamp`` in
    routers/transactions.py). Without a ``transfer_fee`` its amount is total
    cash, split into principal and interest; with one, the amount is the
    principal and the fee the interest. A pending loan payment being posted
    reads ``amount`` and ``transfer_fee`` the same way, and keeps its own split
    when no ``amount`` is sent (``pending_update_for``).

    An entry in another currency than its account's (for a transfer, the
    source's) needs ``amount``, the figure charged in the account's currency,
    or it is refused with a 400 "Enter the amount charged in {CUR}". A
    recurring transfer between accounts in different currencies needs
    ``received_amount``, or it is refused with a 400 "Enter the amount received".

    An ``amount`` is in ``amount_currency``, which must be the currency of the account the
    payment is recorded on, a held payment's own (400 otherwise). Sent without it, the amount
    is read as in the currency of the entry's account, or of ``account_id``, so it is a 400 on
    a payment held in another one (``posting.refuse_other_currency``, STU-1023).

    A new transaction belongs to the entry's creator (``created_by_actor`` is
    the caller) and gets the entry's explicit tags. The caller needs the write
    rule on the entry: an edit role on every account it touches, which its
    creator must still hold too.

    One commit covers the transaction, its tags and the schedule's advance. The
    owner's budget lock and then the entry are taken before anything is
    checked (``_lock_entry_to_post``).

    Pay from (STU-843): an ``account_id`` other than the entry's records the
    occurrence on that account instead (``_pay_from``); ``make_entry_account``
    then also makes it the entry's account. Absent, or the entry's own account,
    neither field changes anything.

    Confirmed on the due list (STU-982): ``occurrence_date`` with ``confirmed_due_date``
    and ``confirmed_amount``, and ``due_marker`` for a transfer into a card or loan, is
    checked before anything above (``services/due_confirmation.py``). An occurrence
    already paid is a 200 ``already_posted`` that records nothing, whatever became of the
    schedule; only an expense with a last payment moves past it, when every date before it is
    paid too (``posting.pass_paid_dates``). An unpaid one that is no longer as confirmed is a
    409 ``due_changed``. Ignored with ``is_posted`` False.

    A keyed replay (STU-832) returns the first answer only after
    ``_recheck_mark_paid_replay``'s checks; one stored before its replay metadata
    existed is a 409 asking for a new key.
    """
    if isinstance(idem, Idempotency) and idem.replay is not None:
        _recheck_mark_paid_replay(db, current_user, entry_id, idem)
        return idem.replay
    entry = _lock_entry_to_post(db, current_user, entry_id)
    entry_accounts = record_account_ids(entry)
    if payload.confirmed:
        paid = due_confirmation.check_confirmed(db, current_user, entry, payload)
        if paid is not None:
            occurrence = datetime.combine(posting.requested_day(payload.occurrence_date), time())
            posting.pass_paid_dates(db, entry, occurrence.date())
            recorded = posting.Recorded(paid, posting.Outcome.ALREADY_POSTED, occurrence)
            body = serialize_transaction(db, current_user, paid)
            return finish(
                idem, db, body, model=TransactionOut,
                headers=_occurrence_headers(recorded.outcome, occurrence, []), response=response,
                meta=_recorded_meta(entry_accounts, entry, [recorded], [body]))
    _refuse_paused_or_ended(entry)
    if payload.account_id is not None and payload.account_id != entry.account_id:
        entry_update = (_entry_update_checks(entry, payload.account_id)
                        if payload.make_entry_account else [])
        occurrence, skipped, recorded = _pay_from(db, current_user, entry, payload)
        db.flush()
        db.refresh(recorded.transaction)
        body = serialize_transaction(db, current_user, recorded.transaction)
        return finish(
            idem, db, body, model=TransactionOut, status_code=201,
            headers=_occurrence_headers(recorded.outcome, occurrence, skipped), response=response,
            meta=_recorded_meta(entry_accounts, entry, [recorded], [body], entry_update))
    if not payload.is_posted and entry_kind(entry, db.get(Account, entry.account_id)) not in (
            "subscription", "installment", "bill"):
        raise HTTPException(status_code=400,
                            detail="Only a card expense can be recorded as charged")
    if is_capped(entry):
        # An installment's payments are counted down by the advance, so a payment
        # that doesn't advance would pass its total (one past the last is refused
        # as ended above). Without a cap (``max_occurrences`` None) the entry is
        # open-ended, as elsewhere.
        if not payload.advance:
            raise HTTPException(
                status_code=400,
                detail="An installment's payment always advances its schedule")

    occurrence, skipped = posting.resolve_occurrence(db, entry, payload.occurrence_date)
    # A confirmed one was found unpaid above, whatever account it could be paid from.
    elsewhere = ({} if payload.confirmed else
                 posting.paid_elsewhere(db, entry, current_user, [occurrence.date()]))
    if None in elsewhere.values():
        raise due_confirmation.already_paid(db, current_user, entry, occurrence.date())
    if not payload.second_payment:
        posting.refuse_held_elsewhere(db, entry, current_user, [occurrence.date()],
                                      HELD_ELSEWHERE_ADVICE)
    # Kept with the key for Undo (services/payment_undo.py): a posted payment of an expense.
    undoable = (isinstance(idem, Idempotency) and idem.active and payload.is_posted
                and posting.paid_from_any_account(entry))
    previous = payment_undo.before(entry) if undoable else None
    recorded = posting.record_occurrence(db, entry, current_user, payload, occurrence, elsewhere)
    # The transaction, its balance and budget effects, its tags and the schedule's
    # advance commit together: a failure anywhere leaves none of them.
    db.flush()
    db.refresh(recorded.transaction)
    body = serialize_transaction(db, current_user, recorded.transaction)
    created = recorded.outcome == posting.Outcome.CREATED
    meta = _recorded_meta(entry_accounts, entry, [recorded], [body])
    if undoable and created:
        meta[payment_undo.META] = payment_undo.record(db, entry, recorded.transaction, previous)
    return finish(
        idem, db, body, model=TransactionOut, status_code=201 if created else 200,
        headers=_occurrence_headers(recorded.outcome, occurrence, skipped), response=response,
        meta=meta)


def _recheck_undo_replay(db: Session, current_user: User, entry_id: int, meta: dict) -> None:
    """A repeated Undo's checks, those of the first: the write rule on the entry as it is now,
    and the right to delete the payment, on the account it had (404)."""
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    if (not RecordAccess(db, current_user).permissions(entry)["can_edit"]
            or not payment_undo.may_delete(db, current_user, None, meta["payment"])):
        raise HTTPException(status_code=404, detail="Budget entry not found")


@router.post("/{entry_id}/materialize/undo", response_model=MaterializeUndone, responses={
    401: {"model": Refusal, "description": "Not signed in"},
    404: {"model": Refusal, "description": (
        "Not found, or this person may no longer edit the bill or delete the payment. Or "
        "\"There is nothing to undo\": the key isn't theirs, is another bill's or over 7 days "
        "old, or its payment can't be undone")},
    409: {"model": Refusal, "description": (
        "The payment or the bill changed since, or was already undone. Nothing was changed")},
    422: {"model": InvalidRequest, "description": (
        "A field is missing or wrong, or the Idempotency-Key is not a UUID or was used for "
        "another request")},
})
def undo_materialize(
    entry_id: int,
    body: MaterializeUndo,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idem: Idempotency = Depends(idempotency_deferred),
):
    """Undo a payment this person recorded with Mark paid, with the key it was sent with.

    Deletes the payment as ``DELETE /transactions/{id}`` does, and gives the bill the next
    date, the count of payments left and the active state it had before, in one commit.

    Only a payment that Mark paid itself created and posted, of an expense that isn't a
    transfer, on the bill's own account, within 7 days, and only while the payment and the
    bill are as it left them. Other payments tied to the bill since count as a change.

    Access is checked before anything else is said, and again before a repeat with the same
    ``Idempotency-Key`` gets the first answer.
    """
    if isinstance(idem, Idempotency) and idem.replay is not None:
        _recheck_undo_replay(db, current_user, entry_id, idem.replay_meta)
        return idem.replay
    entry = _lock_entry_to_change(db, current_user, entry_id)
    kept = payment_undo.find(db, current_user, body.payment_key, entry_id)
    if kept is None:
        raise HTTPException(status_code=404, detail=payment_undo.NOTHING_MESSAGE)
    # The payment is the entry's creator's, so the owner lock already taken covers it.
    txn = locking.lock_transaction(db, kept["payment"]["id"], for_delete=True)
    if not payment_undo.may_delete(db, current_user, txn, kept["payment"]):
        raise HTTPException(status_code=404, detail="Budget entry not found")
    if payment_undo.changed(db, entry, txn, kept):
        raise HTTPException(status_code=409, detail=payment_undo.CHANGED_MESSAGE)
    from app.routers.transactions import apply_transaction_delete

    # No receipt to remove: one added since is a change.
    apply_transaction_delete(db, txn)
    payment_undo.restore(entry, kept["before"])
    db.flush()
    return finish(
        idem, db, MaterializeUndone(entry_id=entry_id, transaction_id=kept["payment"]["id"]),
        model=MaterializeUndone, meta={"payment": kept["payment"]})


@router.post("/{entry_id}/materialize-due", response_model=MaterializeDueResult, responses={
    409: {"model": Refusal, "description": (
        "Nothing was recorded. The entry is paused or ended, a due date has several "
        "transactions or one this person can't edit, or they already hold a payment for a due "
        "date on another account: such dates are marked paid one at a time")},
})
def materialize_due_budget_entry(
    entry_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idem: Idempotency = Depends(idempotency_deferred),
):
    """Post every due occurrence of a recurring expense at once (Post N due).

    Due is the schedule from ``next_occurrence`` through today on the Manila
    calendar. Each occurrence is recorded as Mark paid records it
    (services/posting.py ``materialize_due``, ``record_occurrence``), dated on
    its own day: a linked pending row is posted, a linked posted row only moves
    the schedule on, anything else gets a new row. An occurrence paid on another
    account (STU-1018) is not recorded again either: the schedule moves past it, and
    it is in the results as ``already_posted`` with that payment, or left out of them
    when the caller can't read it. One commit covers them all; a 409 on any (more
    than one row linked to an occurrence, a pending row the caller cannot edit, or a due
    date the caller holds a payment for on another account, ``posting.held_elsewhere``)
    leaves nothing. Nothing due is a 200 with no results.

    Only a non-capped subscription or cash expense in its account's currency:
    an installment is marked paid month by month, a bill and a foreign entry
    each need the amount charged, and income and transfers are refused (400).
    The caller needs the write rule on the entry, as for Mark paid. An ended or
    paused entry is refused with a 409 first, as for Mark paid.

    A keyed replay (STU-832) returns the first answer only after
    ``_recheck_mark_paid_replay``'s checks, each occurrence in the answer's order; one
    stored before its replay metadata existed is a 409 asking for a new key.
    """
    if isinstance(idem, Idempotency) and idem.replay is not None:
        _recheck_mark_paid_replay(db, current_user, entry_id, idem)
        return idem.replay
    entry = _lock_entry_to_post(db, current_user, entry_id)
    entry_accounts = record_account_ids(entry)
    _refuse_paused_or_ended(entry)
    account = db.get(Account, entry.account_id)
    kind = entry_kind(entry, account)
    if is_capped(entry):
        raise HTTPException(status_code=400, detail="Mark each installment month paid")
    if kind == "bill":
        raise HTTPException(status_code=400,
                            detail="Bills vary: mark each paid with the amount charged")
    if account is not None and entry.currency != account.currency:
        raise HTTPException(status_code=400, detail="Mark each paid with the amount charged")
    if kind not in ("subscription", "cash"):
        raise HTTPException(status_code=400, detail="Post N due is for recurring expenses")
    due = posting.due_walk(db, entry, manila_today())
    posting.refuse_held_elsewhere(db, entry, current_user, [occ.date() for occ in due],
                                  HELD_ELSEWHERE_DUE_ADVICE)

    # A date paid on another account by a payment the caller can't read is passed in silence:
    # it is in neither the answer nor what is stored for a replay.
    recorded = [item for item in posting.materialize_due(db, entry, current_user, due)
                if item.transaction is not None]
    db.flush()
    for item in recorded:
        db.refresh(item.transaction)
    db.refresh(entry)
    results = [{"occurrence_date": item.occurrence.date(), "outcome": item.outcome.value,
                "transaction": serialize_transaction(db, current_user, item.transaction)}
               for item in recorded]
    return finish(idem, db, {
        "entry_id": entry.id,
        "results": results,
        "next_occurrence": entry.next_occurrence,
        "is_active": entry.is_active,
    }, model=MaterializeDueResult, status_code=200,
        meta=_recorded_meta(entry_accounts, entry, recorded,
                            [result["transaction"] for result in results]))


# --- Card installment review and turn off (STU-343 Plan B) ------------------------------------

AUTO_POST_BLOCK_MESSAGES = {
    "not_installment": "Only a card installment can auto-post",
    "foreign_currency": "This installment is in another currency than its card, "
                        "so it can't auto-post",
    "no_statement_cycle": "This card has no statement cycle, so its installments can't auto-post",
    "inactive": PAUSED_MESSAGE,
}


SETTLEMENT_BLOCK_MESSAGES = {
    "not_cash": "Only a cash entry can settle by autopay",
    "spending_wallet": "Spending from a wallet can't settle by autopay",
    "foreign_currency": "This entry is in another currency than its account, "
                        "so it can't settle by autopay",
}


NOT_CLEAN = "This installment now has a month to record; review it on its own"


def _batch_outcome(exc: HTTPException) -> tuple[str, str]:
    """A batch review's ``(outcome, detail)`` for the ``HTTPException`` that
    stopped one entry, by status and detail:

    - any 404: ``not_found``, with the review's 404 text;
    - a 409 paused or ended, a 400 ``auto_post_block`` or no account:
      ``blocked``, with its message;
    - the 409 ``REVIEW_CHANGED``: ``changed``;
    - the 409 ``NOT_CLEAN``: ``needs_choices``;
    - anything else (such as ``record_occurrence``'s 409s): ``failed``, with
      the server's detail.
    """
    detail = str(exc.detail)
    if exc.status_code == 404:
        return "not_found", "Budget entry not found"
    if exc.status_code == 409 and detail in (PAUSED_MESSAGE, ENDED_MESSAGE):
        return "blocked", detail
    if exc.status_code == 400 and (detail in AUTO_POST_BLOCK_MESSAGES.values()
                                   or detail == NO_ACCOUNT_MESSAGE):
        return "blocked", detail
    if exc.status_code == 409 and detail == posting.REVIEW_CHANGED:
        return "changed", detail
    if exc.status_code == 409 and detail == NOT_CLEAN:
        return "needs_choices", detail
    return "failed", detail


@router.get("/{entry_id}/auto-post-review", response_model=AutoPostReview)
def get_auto_post_review(
    entry_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """What turning on auto-post for a card installment would record
    (services/posting.py ``review_state``): its missed months, possible
    duplicates for each one with no linked row, the remaining count after, and
    the binding the POST sends back. The entry's creator is told which of those
    months it leaves as they are, and why (``not_recorded``). Anyone who can edit the entry (owner,
    admin or editor on the card, its creator keeping an edit role too);
    anyone else gets 404. ``envelope`` is shown to the creator only."""
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    if not RecordAccess(db, current_user).permissions(entry)["can_edit"]:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    return posting.review_state(db, entry, current_user, manila_today()).body


def _review_result(entry: BudgetEntry, replayed: bool, outcomes: list) -> dict:
    return {
        "replayed": replayed,
        "reviewed": entry.installment_reviewed_at is not None,
        "auto_post_enabled": bool(entry.auto_post_enabled),
        "next_occurrence": entry.next_occurrence,
        "max_occurrences": entry.max_occurrences,
        "outcomes": outcomes,
    }


def _links_stand(db: Session, entry: BudgetEntry, links) -> bool:
    """Whether every requested link already points at this entry and month."""
    for link in links:
        txn = db.get(Transaction, link.transaction_id)
        if (txn is None or txn.budget_entry_id != entry.id or txn.user_id != entry.user_id
                or txn.occurrence_date is None
                or _naive(txn.occurrence_date).date() != link.occurrence_date):
            return False
    return True


def _refuse_invalid_links(state, links) -> None:
    """422 unless each link names a candidate of a missed month with no linked
    row, each row and each month at most once."""
    missed = {occ.date() for occ in state.missed}
    rows, months = set(), set()
    for link in links:
        day = link.occurrence_date
        if day not in missed:
            raise HTTPException(status_code=422, detail="That month isn't a missed month")
        if day in state.linked:
            raise HTTPException(status_code=422,
                                detail="That month already has a linked transaction")
        if link.transaction_id not in {txn.id for txn in state.candidates.get(day, [])}:
            raise HTTPException(status_code=422,
                                detail="That transaction isn't a possible duplicate of the month")
        if link.transaction_id in rows:
            raise HTTPException(status_code=422, detail="A transaction can stand for one month")
        if day in months:
            raise HTTPException(status_code=422, detail="A month can be linked once")
        rows.add(link.transaction_id)
        months.add(day)


@dataclass
class ReviewApplied:
    """What ``_apply_review`` did: ``replayed`` when the review had already been
    applied (nothing written), else each walked day's outcome, in order."""
    replayed: bool
    outcomes: list[tuple[date, str]]  # (occurrence day, outcome value); [] when replayed


def _apply_review(db: Session, entry: BudgetEntry, caller: User, today: date, *,
                  entry_version: Optional[datetime], review_token: str, links,
                  require_clean: bool = False) -> ReviewApplied:
    """Steps 2 to 7 of ``review_auto_post`` on an entry ``_lock_entry_to_post``
    returned, without committing, refreshing or building a response; the
    caller commits (unless replayed) and reads the entry back. Raises the
    route's ``HTTPException``s; the caller rolls back.

    With ``require_clean`` (the batch review) an entry whose review asks
    something (a missed month or a candidate) is a 409 ``NOT_CLEAN`` once the
    binding is checked, before anything is written or walked; and so is a
    walk that records any month other than ``already_posted``."""
    from app.core.tags import copy_explicit_tags

    if (entry.installment_reviewed_at is not None and entry.auto_post_enabled
            and _links_stand(db, entry, links)
            and not posting.due_walk(db, entry, today)):
        return ReviewApplied(replayed=True, outcomes=[])
    _refuse_paused_or_ended(entry)
    block = auto_post_block(entry, db.get(Account, entry.account_id))
    if block is not None:
        raise HTTPException(status_code=400, detail=AUTO_POST_BLOCK_MESSAGES[block])

    state = posting.review_state(db, entry, caller, today)
    if (_as_utc(entry_version) != _as_utc(entry.updated_at)
            or not hmac.compare_digest(review_token.encode("utf-8"),
                                       state.token.encode("utf-8"))):
        raise HTTPException(status_code=409, detail=posting.REVIEW_CHANGED)
    if require_clean and (state.missed or state.candidates):
        raise HTTPException(status_code=409, detail=NOT_CLEAN)

    walk_days = {occ.date() for occ in posting.due_walk(db, entry, today)}
    pending = {txn_id for _, when, txn_id, is_posted in _linked_rows(
        db, [entry.id], occurrence_match=True)
        if not is_posted and _naive(when).date() in walk_days}
    undated = {txn.id for txn in posting.undated_payments(db, entry, walk_days).values()}
    locked = {}
    for txn_id in sorted(pending | undated | {link.transaction_id for link in links}):
        locked[txn_id] = locking.lock_transaction(db, txn_id)
    _refuse_invalid_links(state, links)

    now = utc_now()
    entry.installment_reviewed_at = now
    entry.auto_post_enabled = True
    entry.updated_at = now
    occurrences = {occ.date(): occ for occ in state.missed}
    for link in links:
        txn = locked[link.transaction_id]
        txn.budget_entry_id = entry.id
        txn.occurrence_date = occurrences[link.occurrence_date]
        txn.is_recurring = True
        txn.recurrence_frequency = entry.cadence
        txn.updated_at = utc_now()
        copy_explicit_tags(db, entry.id, txn.id)
    # The links must be in the database before recording: ``record_occurrence``
    # finds a month's linked rows by query, and the session does not autoflush.
    db.flush()
    run = posting._post_entry_due(db, entry, caller, today, hold_duplicates=False)
    if require_clean and any(item.outcome != posting.Outcome.ALREADY_POSTED
                             for item in run.recorded):
        raise HTTPException(status_code=409, detail=NOT_CLEAN)
    return ReviewApplied(replayed=False, outcomes=[
        (item.occurrence.date(), item.outcome.value) for item in run.recorded])


@router.post("/{entry_id}/auto-post-review", response_model=AutoPostReviewResult)
def review_auto_post(
    entry_id: int,
    payload: AutoPostReviewRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Review a card installment: link the chosen duplicates, turn auto-post
    on and record every month due through Manila's today, in one commit.

    In order:

    1. The creator's owner lock, then the entry, refreshed
       (``_lock_entry_to_post``); the caller needs ``can_edit`` on it (404).
    2. A retry of a review already applied (reviewed and on, every link
       already pointing at this entry and month, nothing left to walk) is a
       200 ``replayed`` and writes nothing. One that waits before a date its creator
       holds a payment for has that date left, so its retry goes on to step 4's 409.
    3. A paused or ended entry is a 409; one that can't auto-post a 400.
    4. ``entry_version`` and ``review_token`` must match the review recomputed
       under the locks (``posting.review_state``), else 409: a change to the
       entry, a missed month, a candidate, the Manila day or the caller.
    5. The link rows, the pending rows linked to a walked month and the payments that get
       its date (``posting.undated_payments``) are locked in ascending id.
    6. Each link must name a candidate of a missed month with no linked row,
       each row and month once (422).
    7. Reviewed and on. Each link row is linked to the entry and month
       (``budget_entry_id``, ``occurrence_date``, ``is_recurring``,
       ``recurrence_frequency``) and gets the entry's tags. Only the creator
       may set ``budget_entry_id`` through ``PUT /transactions/{id}``; this is
       a server-side link, under this review's authorization, of the
       creator's own unlinked row on the entry's card, as Mark paid links a
       row it creates for the creator. The session is flushed, then every
       month of the walk is recorded as the caller (a linked posted row only
       advances, a linked pending row is posted keeping its date, any other
       month gets a new row on its day), but for one paid on another account
       (``posting.paid_elsewhere``), up to one held there (``posting.held_elsewhere``).

    Steps 2 to 7 are ``_apply_review``. A review that was applied is
    committed, and the response is built from the entry read back after the
    commit (``next_occurrence`` as stored).
    """
    entry = _lock_entry_to_post(db, current_user, entry_id)
    applied = _apply_review(db, entry, current_user, manila_today(),
                            entry_version=payload.entry_version,
                            review_token=payload.review_token, links=payload.links)
    if applied.replayed:
        return _review_result(entry, True, [])
    db.commit()
    db.refresh(entry)
    return _review_result(entry, False, [
        {"occurrence_date": day, "outcome": outcome} for day, outcome in applied.outcomes])


@router.get("/{entry_id}/auto-post-preview", response_model=AutoPostPreview)
def get_auto_post_preview(
    entry_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """What turning autopay on would do: its ``block``, or the ``due_count`` to
    confirm and the ``oldest`` due date (``posting.autopay_preview``). Anyone who
    can edit the entry; anyone else gets 404."""
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    if not RecordAccess(db, current_user).permissions(entry)["can_edit"]:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    return posting.autopay_preview(db, entry)


@router.post("/{entry_id}/auto-post", response_model=BudgetEntryOut)
def set_auto_post(
    entry_id: int,
    payload: AutoPostToggle,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Turn an entry's auto-post on or off. Off never posts or changes history: a
    card installment stays reviewed, so its missed months still bill on their
    statements, and Mark paid still records them.

    On is a cash entry's: a card installment's is the review's (400), a paused
    or ended entry is a 409, a ``settlement_block`` a 400 with its reason.
    ``expected_due`` must match the due count (``GET .../auto-post-preview``),
    else a 409; the same commit then sets the flag and posts each due occurrence
    on its own day, as the job would (``posting.turn_on_autopay``), and a funds or
    duplicate stop leaves the flag on and the rest flagged. Anyone who can edit
    the entry, under the owner and entry locks (``_lock_entry_to_post``); anyone
    else gets 404."""
    entry = _lock_entry_to_post(db, current_user, entry_id)
    if payload.enabled:
        account = db.get(Account, entry.account_id)
        block = posting.autopay_toggle_block(entry, account)
        if block == "card_installment":
            raise HTTPException(status_code=400,
                                detail="Review the installment to turn auto-post on")
        if block in ("ended", "paused"):
            raise HTTPException(status_code=409,
                                detail=ENDED_MESSAGE if block == "ended" else PAUSED_MESSAGE)
        if block is not None:
            raise HTTPException(status_code=400, detail=SETTLEMENT_BLOCK_MESSAGES[block])
        posting.turn_on_autopay(db, entry, current_user, payload.expected_due)
    else:
        entry.auto_post_enabled = False
        entry.updated_at = utc_now()
    db.commit()
    db.refresh(entry)
    return serialize_entry(db, current_user, _attach_occurrence_counts(db, [entry])[0])


NOT_FINISHED_MESSAGE = "Only a finished installment can be archived"


def _set_archive_state(db: Session, current_user: User, entry_id: int, state: str):
    """Store ``state`` on a finished card installment (services/archive.py).

    Anyone who can edit the entry, under its lock (PUT's rule: 404 for anyone
    else); any entry that is not a finished installment is a 409 and nothing
    changes. ``updated_at`` moves, so a copy opened before it is stale."""
    entry = get_record_or_404(db, BudgetEntry, entry_id, current_user, "Budget entry not found")
    entry = locking.lock_entry(db, entry_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    if not RecordAccess(db, current_user).permissions(entry)["can_edit"]:
        raise HTTPException(status_code=404, detail="Budget entry not found")
    account = db.get(Account, entry.account_id) if entry.account_id else None
    if not archive_svc.is_finished(entry, account):
        raise HTTPException(status_code=409, detail=NOT_FINISHED_MESSAGE)
    entry.archive_state = state
    entry.updated_at = utc_now()
    db.commit()
    db.refresh(entry)
    return serialize_entry(db, current_user, _attach_occurrence_counts(db, [entry])[0])


@router.post("/{entry_id}/archive", response_model=BudgetEntryOut)
def archive_budget_entry(
    entry_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Archive a finished card installment (STU-826): ``archive_state`` "archived"."""
    return _set_archive_state(db, current_user, entry_id, archive_svc.ARCHIVED)


@router.post("/{entry_id}/unarchive", response_model=BudgetEntryOut)
def unarchive_budget_entry(
    entry_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Unarchive a finished card installment (STU-826): ``archive_state`` "kept", so it
    stays in the main list in every later month."""
    return _set_archive_state(db, current_user, entry_id, archive_svc.KEPT)
