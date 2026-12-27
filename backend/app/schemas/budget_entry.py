from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Optional, List, Literal, Union
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from app.core.record_dates import (
    ENTRY_END_YEARS_AHEAD, ENTRY_NEXT_YEARS_AHEAD, check_record_date,
)
from app.schemas.access import AccountRef, RecordPermissions
from app.schemas.due_payment import sent_marker
from app.schemas.transaction import TransactionOut
from app.models.budget_entry import BudgetEntryType
from app.models.transaction import RecurrenceFrequency
from app.models.user import CurrencyType
from app.schemas.tag import (
    TagIds, TagSummaries, tag_ids_create_field, tag_ids_not_null, tag_ids_update_field,
    tags_response_field,
)


DayRule = Literal["last_weekday"]
BillingKind = Literal["subscription", "bill"]
EntryKind = Literal["subscription", "installment", "bill", "cash"]
Settlement = Literal["autopay", "manual"]
# The Transactions card tab that lists an entry's occurrences
# (services/recurring_kinds.py ``plan_kind``); null is Due and Upcoming.
PlanKind = Literal["subscription", "installment"]
# A finished card installment's archive choice (STU-826); null is automatic.
ArchiveState = Literal["archived", "kept"]


class BudgetEntryBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=150)
    entry_type: BudgetEntryType
    amount: float = Field(..., gt=0)
    currency: CurrencyType = CurrencyType.PHP
    cadence: RecurrenceFrequency = RecurrenceFrequency.MONTHLY
    next_occurrence: datetime
    lead_time_days: int = Field(0, ge=0, le=365)
    # Only meaningful when cadence == SEMI_MONTHLY. Days clamp to month length at projection time.
    semi_monthly_day_1: int = Field(1, ge=1, le=31)
    semi_monthly_day_2: int = Field(15, ge=1, le=31)
    # Month-family cadences only (services/recurrence.py): the intended day of the
    # month, or the rule "last_weekday", never both. Omitted on create, the anchor
    # is next_occurrence's day; next_occurrence must be on the day either names.
    anchor_day: Optional[int] = Field(None, ge=1, le=31)
    day_rule: Optional[DayRule] = None
    end_mode: Literal["indefinite", "on_date", "after_occurrences"] = "indefinite"
    account_id: Optional[int] = Field(None, gt=0)
    overflow_account_id: Optional[int] = Field(None, gt=0)
    # Recurring transfer: occurrences move money from account_id to this account.
    transfer_to_account_id: Optional[int] = Field(None, gt=0)
    category_id: Optional[int] = Field(None, gt=0)
    allocation_id: Optional[int] = Field(None, gt=0)
    is_active: bool = True
    description: Optional[str] = Field(None, max_length=500)
    end_date: Optional[datetime] = None
    max_occurrences: Optional[int] = Field(None, ge=0, le=360)
    # Installments paid before import with no linked transaction; counts toward "n of m".
    occurrences_paid_offset: int = Field(0, ge=0, le=360)
    # Card expenses: how an open-ended entry is billed. Unset on create, an open-ended
    # card expense gets a server default; an explicit null is stored as sent.
    billing_kind: Optional[BillingKind] = None


ZERO_REMAINING_MESSAGE = (
    "max_occurrences of 0 is only allowed for inactive 'after_occurrences' entries"
)


FINAL_AMOUNT_MESSAGE = (
    "final_amount is only allowed on an entry with a set number of payments "
    "(end_mode 'after_occurrences' with max_occurrences)"
)


def final_amount_allowed(final_amount, end_mode: Optional[str],
                         max_occurrences: Optional[int]) -> bool:
    """A last payment's own amount needs a last payment: a finite count (STU-658)."""
    return final_amount is None or (end_mode == "after_occurrences"
                                    and max_occurrences is not None)


def final_amount_field():
    """``final_amount`` as a request takes it: more than 0, at most two decimal places."""
    return Field(None, gt=0, max_digits=15, decimal_places=2, allow_inf_nan=False)


def zero_remaining_allowed(end_mode: str, max_occurrences: Optional[int], is_active: Optional[bool]) -> bool:
    """0 remaining means a completed installment: only valid when inactive."""
    if max_occurrences != 0:
        return True
    return end_mode == "after_occurrences" and is_active is False


class BudgetEntryCreate(BudgetEntryBase):
    tag_ids: TagIds = tag_ids_create_field()
    # The last occurrence's amount when it differs from ``amount`` (STU-658): only
    # with a finite count. Omitted or null, every occurrence is ``amount``.
    final_amount: Optional[Decimal] = final_amount_field()

    # STU-427: a new entry's dates are bounded (app/core/record_dates.py). An
    # edit checks only the dates it changes (routers/budget_entries.py
    # ``_refuse_changed_dates``), so a stored legacy date never blocks it.
    @field_validator("next_occurrence")
    @classmethod
    def _next_occurrence_in_range(cls, v):
        return check_record_date(v, ENTRY_NEXT_YEARS_AHEAD)

    @field_validator("end_date")
    @classmethod
    def _end_date_in_range(cls, v):
        return check_record_date(v, ENTRY_END_YEARS_AHEAD)

    @model_validator(mode="after")
    def _zero_remaining_only_when_completed(self):
        if not zero_remaining_allowed(self.end_mode, self.max_occurrences, self.is_active):
            raise ValueError(ZERO_REMAINING_MESSAGE)
        return self

    @model_validator(mode="after")
    def _final_amount_needs_a_count(self):
        if not final_amount_allowed(self.final_amount, self.end_mode, self.max_occurrences):
            raise ValueError(FINAL_AMOUNT_MESSAGE)
        return self


class BudgetEntryUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=150)
    entry_type: Optional[BudgetEntryType] = None
    amount: Optional[float] = Field(None, gt=0)
    currency: Optional[CurrencyType] = None
    cadence: Optional[RecurrenceFrequency] = None
    next_occurrence: Optional[datetime] = None
    lead_time_days: Optional[int] = Field(None, ge=0, le=365)
    semi_monthly_day_1: Optional[int] = Field(None, ge=1, le=31)
    semi_monthly_day_2: Optional[int] = Field(None, ge=1, le=31)
    # Null clears (see services/recurrence.py ``resolve_day_fields``).
    anchor_day: Optional[int] = Field(None, ge=1, le=31)
    day_rule: Optional[DayRule] = None
    account_id: Optional[int] = Field(None, gt=0)
    overflow_account_id: Optional[int] = Field(None, gt=0)
    transfer_to_account_id: Optional[int] = Field(None, gt=0)
    category_id: Optional[int] = Field(None, gt=0)
    allocation_id: Optional[int] = Field(None, gt=0)
    is_active: Optional[bool] = None
    description: Optional[str] = Field(None, max_length=500)
    end_mode: Optional[Literal["indefinite", "on_date", "after_occurrences"]] = None
    end_date: Optional[datetime] = None
    max_occurrences: Optional[int] = Field(None, ge=0, le=360)
    occurrences_paid_offset: Optional[int] = Field(None, ge=0, le=360)
    billing_kind: Optional[BillingKind] = None
    # Null clears it, so every occurrence is ``amount`` (STU-658); the stored entry
    # as edited must have a finite count (routers/budget_entries.py).
    final_amount: Optional[Decimal] = final_amount_field()
    tag_ids: Optional[TagIds] = tag_ids_update_field()
    # The ``updated_at`` of the copy the edit was made from, sent back unchanged.
    # When sent (null included) it must equal the stored value exactly, or the
    # edit is refused with 409. Omitted, the edit is not checked. Never stored.
    expected_updated_at: Optional[datetime] = None

    @field_validator("tag_ids")
    @classmethod
    def _tag_ids_not_null(cls, v):
        return tag_ids_not_null(v)

    @field_validator("occurrences_paid_offset")
    @classmethod
    def _offset_not_null(cls, v):
        # Omit the field to leave it unchanged; an explicit null would violate NOT NULL.
        if v is None:
            raise ValueError("occurrences_paid_offset cannot be null")
        return v


class BudgetEntryFields(BudgetEntryBase):
    """A recurring entry's stored fields as its creator sees them (no access fields)."""
    id: int
    created_at: datetime
    updated_at: Optional[datetime] = None
    # Installments only ("n of m"): occurrences materialised so far, counted from the
    # linked transactions. None for open-ended entries, where the notion doesn't apply.
    occurrences_paid: Optional[int] = None
    # The last occurrence's amount when it differs (STU-658); null: every one is ``amount``.
    final_amount: Optional[float] = None
    # Read-only, derived (forecast.next_occurrence_amount, STU-660): what the next occurrence
    # bills, ``final_amount`` on the last; null when none remains. Never accepted on a write.
    next_occurrence_amount: Optional[float] = None
    # Read-only, derived (services/recurring_kinds.py); null for income and transfers.
    kind: Optional[EntryKind] = None
    # Read-only, derived from the flag; null when the entry names no settlement.
    settlement: Optional[Settlement] = None
    # Read-only (STU-343 Plan B): set by create and the review, never by an edit.
    installment_reviewed: bool = False
    auto_post_enabled: bool = False
    # STU-826 (services/archive.py): the stored choice, and whether the entry is archived
    # on the request's Manila day (read-only, derived; never accepted on a write).
    archive_state: Optional[ArchiveState] = None
    archived: bool = False
    tags: TagSummaries = tags_response_field()

    class Config:
        from_attributes = True


class BudgetEntryResponse(BudgetEntryFields):
    """``view`` "full": the creator's view of their own entry."""
    view: Literal["full"] = "full"
    permissions: RecordPermissions
    created_by: Optional[str] = None


class SharedFullRecurringEntry(BaseModel):
    """``view`` "shared_full": an editor's or admin's view of someone else's entry.

    The owner schema without the creator's category and allocation, plus
    ``category_name``.
    """
    view: Literal["shared_full"]
    id: int
    permissions: RecordPermissions
    created_by: Optional[str] = None
    name: str
    entry_type: BudgetEntryType
    amount: float
    currency: CurrencyType
    cadence: RecurrenceFrequency
    next_occurrence: datetime
    lead_time_days: int = 0
    semi_monthly_day_1: int = 1
    semi_monthly_day_2: int = 15
    anchor_day: Optional[int] = None
    day_rule: Optional[DayRule] = None
    end_mode: Literal["indefinite", "on_date", "after_occurrences"] = "indefinite"
    account_id: Optional[int] = None
    overflow_account_id: Optional[int] = None
    transfer_to_account_id: Optional[int] = None
    is_active: bool = True
    description: Optional[str] = None
    end_date: Optional[datetime] = None
    max_occurrences: Optional[int] = None
    occurrences_paid_offset: int = 0
    occurrences_paid: Optional[int] = None
    final_amount: Optional[float] = None
    next_occurrence_amount: Optional[float] = None
    billing_kind: Optional[BillingKind] = None
    kind: Optional[EntryKind] = None
    settlement: Optional[Settlement] = None
    installment_reviewed: bool = False
    auto_post_enabled: bool = False
    archive_state: Optional[ArchiveState] = None
    archived: bool = False
    category_name: Optional[str] = None
    tags: TagSummaries = tags_response_field()
    created_at: datetime
    updated_at: Optional[datetime] = None


class LimitedRecurringEntry(BaseModel):
    """``view`` "limited": the allowlist for everyone else (see app/core/redaction.py)."""
    view: Literal["limited"]
    id: int
    permissions: RecordPermissions
    created_by: Optional[str] = None
    display_name: Optional[str] = None
    amount: float
    next_occurrence_amount: Optional[float] = None
    currency: CurrencyType
    entry_type: BudgetEntryType
    cadence: RecurrenceFrequency
    next_occurrence: datetime
    end_date: Optional[datetime] = None
    category_name: Optional[str] = None
    account: Optional[AccountRef] = None
    counterpart: Optional[AccountRef] = None
    tags: TagSummaries = tags_response_field()


BudgetEntryOut = Annotated[
    Union[BudgetEntryResponse, SharedFullRecurringEntry, LimitedRecurringEntry],
    Field(discriminator="view"),
]


class RepeatingCreated(BaseModel):
    """``POST /transactions/repeating``: the transaction and the entry it started.
    Here, not in schemas/transaction.py, which this module imports."""
    transaction: TransactionOut
    entry: BudgetEntryOut


class BudgetEntryListResponse(BaseModel):
    items: List[BudgetEntryOut]
    total: int
    has_more: bool


class BudgetEntryMaterialize(BaseModel):
    """Post a due recurring entry as an actual transaction."""
    # The occurrence being recorded, matched by calendar day against the schedule
    # (services/posting.py ``resolve_occurrence``); defaults to next_occurrence.
    occurrence_date: Optional[datetime] = None
    transaction_date: Optional[datetime] = None  # defaults to the occurrence
    amount: Optional[float] = Field(None, gt=0)   # defaults to the entry's amount
    # STU-1023: checked where ``amount`` is used (services/posting.py ``refuse_other_currency``).
    amount_currency: Optional[CurrencyType] = Field(None, description=(
        "The currency `amount` is in. It must be that of the payment the amount is recorded on: "
        "the held payment's (`held_currency` in `/occurrences`), or for a new one its account's. "
        "Left out, `amount` is read in the currency of the entry's account, or of `account_id`. "
        "Not read without an `amount`"))
    second_payment: bool = Field(False, description=(
        "True when the person was told that they already have a held payment for the date on "
        "another account (`held_elsewhere` in `/occurrences`) and wants to record a second one, "
        "which is refused otherwise. Without such a payment it changes nothing"))
    advance: bool = True                          # advance next_occurrence to the following one
    # False records a card expense's occurrence as Charged: one pending debit
    # linked to it (the card balance does not move until it is posted).
    is_posted: bool = True
    transfer_fee: float = Field(0, ge=0)          # transfer entries only: fee charged on the source
    # Transfer entries only: what the destination received, in its own currency.
    # Required when the destination's currency differs from the source's.
    received_amount: Optional[float] = Field(None, ge=0)
    # Pay from (STU-843): the account this occurrence's new transaction goes on.
    # Absent, or the entry's own account, records as Mark paid always has.
    account_id: Optional[int] = None
    # With an ``account_id`` other than the entry's: also make it the entry's
    # account, in the same commit. Ignored otherwise.
    make_entry_account: bool = False
    # The occurrence as the due list showed it when the payment was confirmed (STU-982,
    # services/due_confirmation.py): both, with ``occurrence_date``, or neither.
    confirmed_due_date: Optional[date] = Field(None, description=(
        "The due date shown when the payment was confirmed (the occurrence's effective date). "
        "Not the payment's own date, which is `transaction_date`"))
    confirmed_amount: Optional[float] = Field(None, ge=0, lt=1e13, description=(
        "The amount shown when the payment was confirmed, in the entry's currency: a pending "
        "transaction's own when one stands for the occurrence. Not the payment's amount, "
        "which is `amount`"))
    due_marker: Optional[str] = sent_marker()

    @model_validator(mode="after")
    def _confirmation_whole(self):
        confirmed = (self.occurrence_date, self.confirmed_due_date, self.confirmed_amount)
        sent = (self.confirmed_due_date, self.confirmed_amount, self.due_marker)
        if any(v is not None for v in sent) and any(v is None for v in confirmed):
            raise ValueError("Send occurrence_date, confirmed_due_date and confirmed_amount "
                             "together: they say what was confirmed")
        return self

    @property
    def confirmed(self) -> bool:
        """Whether this is a Mark paid of what the due list showed. Charged never is."""
        return self.is_posted and self.confirmed_due_date is not None

    @field_validator("transaction_date")
    @classmethod
    def _transaction_date_in_range(cls, v):
        return check_record_date(v)


class EntryOccurrence(BaseModel):
    """One occurrence offered by Mark paid."""
    occurrence_date: date  # the schedule's date, which Mark paid sends back
    effective_date: date  # its forced date, or that same day
    due: bool  # the effective date is on or before today on the Manila calendar
    # The row(s) already standing for it: one pending (posted by Mark paid), one
    # posted (Mark paid only moves the schedule on), or several (refused).
    linked: Optional[Literal["pending", "posted", "ambiguous"]] = None
    held_currency: Optional[CurrencyType] = Field(description=(
        "The currency of the one held (unposted) payment that Mark paid would post for it. Null "
        "when there is none or more than one, when this person can't edit it, and when the date "
        "is already paid"))
    held_elsewhere: bool = Field(description=(
        "This person holds an unposted payment of their own for it on another account, which "
        "the schedule doesn't count, and nothing else pays it. Recording it adds a second one, "
        "so Mark paid needs `second_payment`"))
    skipped_before: int  # unrecorded occurrences before it, from next_occurrence
    # Walked occurrences left out of the listing immediately before this one
    # (0 when it follows the previous listed one, or is the walk's first).
    omitted_before: int


class EntryOccurrences(BaseModel):
    """GET /budget-entries/{id}/occurrences."""
    entry_id: int
    today: date
    capped: bool
    kind: Optional[EntryKind] = None
    due_unposted: int
    # The first and last of those (effective dates), listed or not; None when
    # due_unposted is 0.
    oldest_due: Optional[date] = None
    latest_due: Optional[date] = None
    # The first walked occurrence, due or not, listed or not, that no posted row
    # stands for; None when every walked occurrence is recorded.
    oldest_unrecorded: Optional[date] = None
    omitted: int  # walked occurrences left out of ``occurrences``
    occurrences: List[EntryOccurrence]


class ForcedDateSet(BaseModel):
    """``PUT .../date``: the day an occurrence or loan due date really falls on.
    The scheduled date clears it."""
    model_config = ConfigDict(extra="forbid")

    effective_date: date
    # Absent or null: the strict neighbour rule. "overlap" also allows the next
    # occurrence's effective date; "cascade" delays this payment and every later
    # one by moving the schedule (entries only; loans keep the strict rule).
    mode: Optional[Literal["overlap", "cascade"]] = None


_Day = date  # OverlapOption has a field named ``date``


class DateOptionPayment(BaseModel):
    occurrence_date: date
    effective_date: date
    amount: Decimal


class OverlapOption(BaseModel):
    """Joining the next payment: ``date`` is that payment's effective date."""
    available: bool
    reason: Optional[str] = None
    date: _Day
    payments: List[DateOptionPayment]
    total: Optional[Decimal] = None
    currency: CurrencyType
    statement_close: Optional[date] = None


class CascadeMove(BaseModel):
    occurrence_date: date  # the payment's scheduled day today
    from_: date = Field(alias="from")  # its effective date today
    to: date
    statement_close: Optional[date] = None

    model_config = ConfigDict(populate_by_name=True)


class CascadeOption(BaseModel):
    """Delay all: ``rule`` is "day_of_month" or "days"; ``remaining`` is every
    payment that moves on a bounded schedule, None on an open-ended one."""
    available: bool
    reason: Optional[str] = None
    rule: Optional[Literal["day_of_month", "days"]] = None
    moves: List[CascadeMove]
    remaining: Optional[int] = None


class DateOptions(BaseModel):
    """``GET .../date-options``: the choices for a refused date, read-only."""
    overlap: OverlapOption
    cascade: CascadeOption


class CascadeUndo(BaseModel):
    """``POST /budget-entries/{id}/cascade-undo``: the ``undo_token`` a cascade replied with."""
    model_config = ConfigDict(extra="forbid")

    undo_token: str = Field(min_length=1, max_length=65536)


class MaterializeDueItem(BaseModel):
    occurrence_date: date
    outcome: Literal["created", "posted_pending", "already_posted"]
    transaction: TransactionOut


class MaterializeDueResult(BaseModel):
    """POST /budget-entries/{id}/materialize-due: every due occurrence, in order, but one paid
    on another account by a payment the caller can't read."""
    entry_id: int
    results: List[MaterializeDueItem]
    next_occurrence: datetime
    is_active: bool


class MaterializeUndo(BaseModel):
    """``POST /budget-entries/{id}/materialize/undo``."""
    model_config = ConfigDict(extra="forbid")

    payment_key: UUID = Field(description="The Idempotency-Key the payment was sent with")


class MaterializeUndone(BaseModel):
    """A payment recorded with Mark paid was undone."""
    entry_id: int
    transaction_id: int = Field(description="The payment that is gone")


class PostDueInstallmentsRequest(BaseModel):
    """POST /budget-entries/post-due-installments: who asked. ``page_open`` is
    the Transactions page's automatic run, throttled per user; ``button`` is
    Post now, never throttled."""
    trigger: Literal["button", "page_open"] = "button"


class PostDueEntry(BaseModel):
    """One entry of a backstop run: months posted, and why it stopped (null when it did not)."""
    entry_id: int
    posted: int
    skipped_reason: Optional[str] = None


class PostDueLoan(BaseModel):
    """One loan of a backstop run: payments posted, and why it stopped (null when it did not)."""
    loan_id: int
    posted: int
    skipped_reason: Optional[str] = None


class PostDueInstallmentsResult(BaseModel):
    """POST /budget-entries/post-due-installments (STU-343 Plan B).

    ``posted`` counts months and loan payments that moved money (new rows and
    posted pending rows); ``skipped`` counts entries and loans by reason. Every
    listed entry is one the caller can edit. ``loans`` is sent only when a loan
    the caller manages posted or stopped. ``throttled`` is a page-open run refused
    because the caller's last one was under 15 minutes ago; it posts nothing.
    """
    trigger: Literal["button", "page_open"]
    throttled: bool
    posted: int
    skipped: dict[str, int]
    entries: List[PostDueEntry]
    loans: List[PostDueLoan] = []


AutoPostBlock = Literal["foreign_currency", "no_statement_cycle", "inactive", "not_installment"]


class ReviewMissedMonth(BaseModel):
    """A due month no posted row stands for; ``pending`` when a pending row is
    linked to it (the review posts that row, keeping its date).

    ``not_recorded`` is why the review doesn't record the month, told only to the
    entry's creator: they paid it from another account (``paid_elsewhere``) or hold a
    payment for it there (``planned_payment``), or it is after such a held one
    (``stays_due``). Null when the review records it, and for anyone else."""
    occurrence_date: date
    linked: Optional[Literal["pending"]] = None
    not_recorded: Optional[Literal["paid_elsewhere", "planned_payment", "stays_due"]] = None


class ReviewCandidateRow(BaseModel):
    """A possible duplicate: the creator's own unlinked charge on the card."""
    id: int
    date: date
    amount: float
    is_posted: bool
    description: Optional[str] = None


class ReviewCandidates(BaseModel):
    occurrence_date: date
    transactions: List[ReviewCandidateRow]


class ReviewEnvelope(BaseModel):
    allocation_name: str


class AutoPostReview(BaseModel):
    """GET /budget-entries/{id}/auto-post-review (STU-343 Plan B).

    ``envelope`` is the entry's allocation, for its creator only.
    ``entry_version`` (the stored ``updated_at``) and ``review_token`` are sent
    back unchanged with the POST. ``remaining_after`` is null for an
    open-ended entry. For the entry's creator it takes off only the months the
    review passes, and ``candidates`` and ``past_cycles`` are about the months it
    records (``ReviewMissedMonth.not_recorded``).
    """
    entry_id: int
    name: str
    account_name: Optional[str] = None
    currency: CurrencyType
    amount: float
    reviewed: bool
    auto_post_enabled: bool
    block: Optional[AutoPostBlock] = None
    missed: List[ReviewMissedMonth]
    candidates: List[ReviewCandidates]
    remaining_after: Optional[int] = None
    envelope: Optional[ReviewEnvelope] = None
    past_cycles: bool
    entry_version: Optional[datetime] = None
    review_token: str


class ReviewLink(BaseModel):
    """Link one candidate to the missed month it stands for."""
    transaction_id: int
    occurrence_date: date


class AutoPostReviewRequest(BaseModel):
    """POST /budget-entries/{id}/auto-post-review. ``entry_version`` (null for
    an entry never updated) and ``review_token`` are the GET's, unchanged;
    both are required."""
    entry_version: Optional[datetime]
    review_token: str
    links: List[ReviewLink] = Field(default_factory=list)


class ReviewOutcome(BaseModel):
    occurrence_date: date
    outcome: Literal["created", "posted_pending", "already_posted"]


class AutoPostReviewResult(BaseModel):
    """The review's result; ``replayed`` when the same review had already been
    applied (nothing written, ``outcomes`` empty)."""
    replayed: bool
    reviewed: bool
    auto_post_enabled: bool
    next_occurrence: datetime
    max_occurrences: Optional[int] = None
    outcomes: List[ReviewOutcome]


BATCH_LIMIT = 50  # the most installments one batch review takes (STU-474)


class ReviewInstallmentsItem(BaseModel):
    """One installment of a batch review: the snapshot's ``clean_review``
    binding, unchanged. ``entry_version`` (null for an entry never updated)
    and ``review_token`` are both required."""
    entry_id: int
    entry_version: Optional[datetime]
    review_token: str


class ReviewInstallmentsRequest(BaseModel):
    """POST /budget-entries/review-installments: 1 to ``BATCH_LIMIT`` items, each
    entry once."""
    items: List[ReviewInstallmentsItem] = Field(min_length=1, max_length=BATCH_LIMIT)

    @field_validator("items")
    @classmethod
    def _distinct_entries(cls, items: List[ReviewInstallmentsItem]):
        if len({item.entry_id for item in items}) != len(items):
            raise ValueError("Each installment can be listed once")
        return items


ReviewInstallmentsOutcome = Literal[
    "reviewed", "replayed", "changed", "needs_choices", "blocked", "not_found", "failed"]


class ReviewInstallmentsEntryResult(BaseModel):
    """One installment's outcome; ``detail`` is the reason it was not reviewed."""
    entry_id: int
    outcome: ReviewInstallmentsOutcome
    detail: Optional[str] = None


class ReviewInstallmentsResult(BaseModel):
    """The batch review's result: ``results`` in ascending ``entry_id`` (the
    order processed); ``reviewed`` counts ``reviewed`` and ``replayed``."""
    results: List[ReviewInstallmentsEntryResult]
    reviewed: int


InstallmentAutoPostState = Literal["unreviewed", "on", "held", "off", "blocked"]
# ``planned_payment``: it waits for a payment on another account, told only to its creator.
InstallmentBlockReason = Literal["foreign_currency", "no_statement_cycle", "ambiguous",
                                 "creator_no_access", "planned_payment"]


class UpcomingOccurrence(BaseModel):
    """One occurrence after Manila's today that no row stands for yet
    (services/missed.py ``upcoming_occurrences``). ``amount`` and ``currency``
    are the occurrence's face values, unconverted: an installment's last
    occurrence bills its ``final_amount`` (STU-658). The account names are null for
    an account the caller cannot view. ``recordable``: Mark paid can record
    this occurrence now. ``auto_post``, ``block_reason`` and ``can_review`` are
    a card installment's, as on its missed row; null, null and false otherwise."""
    view: Literal["full", "shared_full"]
    entry_id: int
    name: str
    occurrence_date: date  # the schedule's date, which Mark paid sends back
    effective_date: date  # its forced date, or that same day
    entry_type: BudgetEntryType
    is_transfer: bool
    kind: Optional[EntryKind] = None
    plan_kind: Optional[PlanKind] = None
    amount: float
    currency: CurrencyType
    account_name: Optional[str] = None
    transfer_to_account_name: Optional[str] = None
    capped: bool
    can_mark_paid: bool
    recordable: bool
    auto_post: Optional[InstallmentAutoPostState] = None
    block_reason: Optional[InstallmentBlockReason] = None
    can_review: bool


class UpcomingOccurrences(BaseModel):
    """GET /budget-entries/upcoming-occurrences (STU-465): sorted by
    ``effective_date``, then ``name``, then ``entry_id``; ``total`` counts
    every match, before ``limit``."""
    items: List[UpcomingOccurrence]
    total: int
    auto_post_scheduled: bool


class ScheduledTransactionRow(BaseModel):
    """A future transaction row; ``day`` is its ``transaction_date``'s UTC day."""
    kind: Literal["transaction"]
    day: date
    transaction: TransactionOut


class ScheduledOccurrenceRow(BaseModel):
    """An unrecorded occurrence; ``day`` is its ``effective_date``."""
    kind: Literal["occurrence"]
    day: date
    occurrence: UpcomingOccurrence


ScheduledRow = Annotated[
    Union[ScheduledTransactionRow, ScheduledOccurrenceRow], Field(discriminator="kind")]


class ScheduledList(BaseModel):
    """GET /transactions/scheduled: future transactions and unrecorded
    occurrences merged by day, transactions first on a day. ``total`` is
    ``transactions_total + occurrences_total`` over the whole range, whatever
    the cursor. ``occurrences_through`` is the last day occurrences are listed
    for (the range end, at most Manila's today plus two years).
    ``next_cursor`` asks for the page after this one; null on the last page."""
    items: List[ScheduledRow]
    total: int
    transactions_total: int
    occurrences_total: int
    occurrences_through: date
    auto_post_scheduled: bool
    next_cursor: Optional[str] = None


class InstallmentPlan(BaseModel):
    """One active card installment (services/missed.py ``installment_plans``).
    ``next_charge`` is the first scheduled month no row stands for, posted or
    pending, null once every remaining month has one; ``effective_date`` is the
    day it is due on (its forced date when moved, else ``next_charge``), null
    with no next charge; ``missed`` counts such months before Manila's today. "N of M left" is ``payments_left`` of
    ``payments_total`` (``occurrences_paid + max_occurrences``). ``recordable``:
    Mark paid can record ``next_charge`` now. ``amount`` is ``next_charge``'s
    own amount (the entry's with no next charge); ``remaining_total`` sums
    every remaining payment's own amount, the last's ``final_amount`` included
    (STU-658)."""
    view: Literal["full", "shared_full"]
    entry_id: int
    name: str
    account_name: Optional[str] = None
    amount: float
    remaining_total: float
    currency: CurrencyType
    next_charge: Optional[date] = None
    effective_date: Optional[date] = None
    missed: int
    payments_left: int
    payments_total: int
    can_mark_paid: bool
    auto_post: Optional[InstallmentAutoPostState] = None
    block_reason: Optional[InstallmentBlockReason] = None
    can_review: bool
    recordable: bool


class InstallmentPlans(BaseModel):
    """GET /budget-entries/installment-plans (STU-511): overdue next charges
    first, then by ``effective_date``, ``name`` and ``entry_id``, null last.
    ``today`` is the Manila day the items were computed for."""
    items: List[InstallmentPlan]
    auto_post_scheduled: bool
    today: date


class AutoPostToggle(BaseModel):
    """POST /budget-entries/{id}/auto-post and /accounts/{id}/auto-post. ``enabled``
    true on a cash entry or a loan takes ``expected_due``, the count of missed
    occurrences the owner confirmed (``AutoPostPreview.due_count``); a card
    installment turns on by its review."""
    enabled: bool
    expected_due: Optional[int] = None


class AutoPostPreview(BaseModel):
    """GET .../auto-post-preview on an entry or a loan: why it cannot settle by
    autopay (``settlement_block``, ``loan_block``), and what turning it on would post."""
    block: Optional[str] = None
    due_count: int
    oldest: Optional[date] = None
