from pydantic import (
    BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_serializer,
    model_validator,
)
from typing import Annotated, Dict, Literal, Optional, List, Union
from datetime import date, datetime
from decimal import Decimal
from app.core.record_dates import check_record_date
from app.schemas.access import AccountRef, RecordPermissions
from app.schemas.described import Nullable, absent
from app.schemas.due_payment import sent_marker
from app.models.transaction import TransactionType, RecurrenceFrequency
from app.models.user import CurrencyType
from app.schemas.tag import (
    TagIds, TagSummaries, tag_ids_create_field, tag_ids_not_null, tag_ids_update_field,
    tags_response_field,
)

class TransactionBase(BaseModel):
    account_id: int = Field(..., gt=0)
    category_id: Optional[int] = Field(None, gt=0)
    allocation_id: Optional[int] = Field(None, gt=0)
    budget_entry_id: Optional[int] = Field(None, gt=0)
    amount: float = Field(..., ge=0)
    currency: CurrencyType = CurrencyType.PHP
    projected_amount: Optional[float] = Field(None, gt=0)
    projected_currency: Optional[CurrencyType] = None
    original_amount: Optional[float] = Field(None, gt=0)
    original_currency: Optional[CurrencyType] = None
    exchange_rate: Optional[float] = Field(None, gt=0)
    transfer_fee: float = Field(0, ge=0)
    # Transfers only: what the destination received, in its own currency (null:
    # the same as ``amount``). Required to post a cross-currency transfer.
    received_amount: Optional[float] = Field(None, ge=0)
    description: Optional[str] = None
    transaction_type: TransactionType
    is_posted: bool = True
    transfer_from_account_id: Optional[int] = Field(None, gt=0)
    transfer_to_account_id: Optional[int] = Field(None, gt=0)
    transaction_date: datetime
    posting_date: Optional[datetime] = None
    
    # File attachments
    receipt_url: Optional[str] = None
    invoice_url: Optional[str] = None
    
    # Transaction status
    is_reconciled: bool = False
    is_recurring: bool = False
    recurrence_frequency: Optional[RecurrenceFrequency] = None

class TransactionCreate(TransactionBase):
    tag_ids: TagIds = tag_ids_create_field()

    # Here, not on ``TransactionBase``: ``TransactionFields`` (the response
    # model) inherits that, and a stored row outside the range must stay readable.
    @field_validator("transaction_date", "posting_date")
    @classmethod
    def _date_in_range(cls, v):
        return check_record_date(v)

class RepeatingTransaction(TransactionCreate):
    """The transaction ``POST /transactions/repeating`` records as its entry's first
    occurrence. Its description is the entry's name, so it is required; the entry
    is created by the request, so no ``budget_entry_id`` may be sent."""
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1,
                                                  max_length=150)]
    # The entry's amount when no ``projected_amount`` is sent: an entry needs more than 0.
    amount: float = Field(..., gt=0)

    @field_validator("budget_entry_id")
    @classmethod
    def _no_entry(cls, v):
        if v is not None:
            raise ValueError("budget_entry_id must be absent: this request creates the entry")
        return v


class RepeatSchedule(BaseModel):
    """The schedule of the entry a repeating transaction starts (services/repeat.py).

    The day fields, ends, ``billing_kind`` and their rules are
    ``POST /budget-entries/``'s. ``settlement`` "autopay" turns autopay on in the
    same commit. A semi-monthly cadence is not offered: its two days are not
    the transaction's date. ``amount``, when sent, is the entry's amount in the
    transaction's face currency, so the payments after the first can differ from
    it (an installment split from its total, STU-631); omitted, the entry takes
    the transaction's face amount. ``final_amount``, when sent, is the entry's
    last occurrence's amount (STU-658: the last payment absorbs the rounding
    difference, as the banks bill it); it needs ``end_mode``
    "after_occurrences"."""
    model_config = ConfigDict(extra="forbid")

    cadence: RecurrenceFrequency
    anchor_day: Optional[int] = Field(None, ge=1, le=31)
    day_rule: Optional[Literal["last_weekday"]] = None
    end_mode: Literal["indefinite", "on_date", "after_occurrences"]
    end_date: Optional[datetime] = None
    max_occurrences: Optional[int] = Field(None, ge=1, le=360)
    billing_kind: Optional[Literal["subscription", "bill"]] = None
    settlement: Literal["manual", "autopay"] = "manual"
    amount: Optional[Decimal] = Field(None, gt=0, max_digits=15, decimal_places=2,
                                      allow_inf_nan=False)
    final_amount: Optional[Decimal] = Field(None, gt=0, max_digits=15, decimal_places=2,
                                            allow_inf_nan=False)

    @field_validator("cadence")
    @classmethod
    def _not_semi_monthly(cls, v):
        if v == RecurrenceFrequency.SEMI_MONTHLY:
            raise ValueError("A repeating transaction can't be semi-monthly")
        return v


class RepeatingCreate(BaseModel):
    transaction: RepeatingTransaction
    repeat: RepeatSchedule


class TransactionUpdate(BaseModel):
    account_id: Optional[int] = Field(None, gt=0)
    category_id: Optional[int] = Field(None, gt=0)
    allocation_id: Optional[int] = Field(None, gt=0)
    budget_entry_id: Optional[int] = Field(None, gt=0)
    amount: Optional[float] = Field(None, ge=0)
    currency: Optional[CurrencyType] = None
    projected_amount: Optional[float] = Field(None, gt=0)
    projected_currency: Optional[CurrencyType] = None
    original_amount: Optional[float] = Field(None, gt=0)
    original_currency: Optional[CurrencyType] = None
    exchange_rate: Optional[float] = Field(None, gt=0)
    transfer_fee: Optional[float] = Field(None, ge=0)
    received_amount: Optional[float] = Field(None, ge=0)
    description: Optional[str] = None
    transaction_type: Optional[TransactionType] = None
    is_posted: Optional[bool] = None
    transfer_from_account_id: Optional[int] = Field(None, gt=0)
    transfer_to_account_id: Optional[int] = Field(None, gt=0)
    transaction_date: Optional[datetime] = None
    posting_date: Optional[datetime] = None
    receipt_url: Optional[str] = None
    invoice_url: Optional[str] = None
    is_reconciled: Optional[bool] = None
    is_recurring: Optional[bool] = None
    recurrence_frequency: Optional[RecurrenceFrequency] = None
    tag_ids: Optional[TagIds] = tag_ids_update_field()
    # The ``updated_at`` of the copy the edit was made from, sent back unchanged; null when
    # that copy was never edited. When sent (null included) it must equal the stored value,
    # or the edit is a 409 (core/stale_copy.py). Omitted, nothing is checked. Never stored.
    expected_updated_at: Optional[datetime] = None

    @field_validator("tag_ids")
    @classmethod
    def _tag_ids_not_null(cls, v):
        return tag_ids_not_null(v)

    @field_validator("transaction_date", "posting_date")
    @classmethod
    def _date_in_range(cls, v):
        return check_record_date(v)

class TransactionEdit(TransactionUpdate):
    """``PUT /transactions/{id}``: the edits, and the due list's marker when they post a
    planned payment of a card or loan. The marker is not an edit: it is never stored, and
    whoever may post the row may send it."""
    due_marker: Optional[str] = sent_marker()

    @model_validator(mode="after")
    def _marker_posts(self):
        if self.due_marker is not None and self.is_posted is not True:
            raise ValueError("due_marker goes with is_posted true: it confirms a payment")
        return self


class RepeatEdits(TransactionUpdate):
    """The Edit dialog's changes to a saved row ``POST /transactions/{id}/repeat``
    makes repeat, applied as ``PUT`` applies them. The entry is created by the
    request, so ``budget_entry_id`` may not be sent at all (null included: on
    ``PUT`` that unlinks); ``is_recurring`` and ``recurrence_frequency`` are
    ignored, as on ``PUT``. ``expected_updated_at`` is ``PUT``'s too: the version of
    the row being made to repeat."""
    model_config = ConfigDict(extra="forbid")

    # Runs only when the field is sent (defaults are not validated): a presence check.
    @field_validator("budget_entry_id", mode="before")
    @classmethod
    def _no_entry(cls, v):
        raise ValueError("budget_entry_id must be absent: this request creates the entry")


class RepeatExisting(BaseModel):
    transaction: RepeatEdits = Field(default_factory=RepeatEdits)
    repeat: RepeatSchedule

class TransactionFields(TransactionBase):
    """A transaction's stored fields as its creator sees them (no access fields)."""
    id: int
    # Read-only (scheduled / prepayment): set on every transfer into a loan
    # recorded through the API (the loan endpoints, a generic create, a
    # materialised recurring entry, an edit that retargets a row into a loan,
    # posting a legacy planned row); null on other rows and on legacy rows.
    loan_payment_kind: Optional[str] = None
    tags: TagSummaries = tags_response_field()
    created_at: datetime
    updated_at: Optional[datetime] = None
    
    class Config:
        from_attributes = True


class TransactionResponse(TransactionFields):
    """``view`` "full": the creator's view of their own record."""
    view: Literal["full"] = "full"
    permissions: RecordPermissions
    created_by: Optional[str] = None


class BillDueAgain(BaseModel):
    """The bill a deleted or unlinked payment gave its date back to (STU-1043). ``due_date`` is
    the day it is due: the payment's scheduled date, or the date that one was moved to.
    ``autopay_off``: autopay was on, and was turned off."""
    entry_id: int
    due_date: date
    autopay_off: bool


class EditedTransaction(TransactionResponse):
    """An edit's reply. ``bill_due_again`` is there only when the edit took the row off a bill
    that got its date back."""
    bill_due_again: BillDueAgain = absent()

    # No return annotation: with one, the API schema would lose the model's fields.
    @model_serializer(mode="wrap")
    def _omit_no_bill(self, handler):
        data = handler(self)
        if self.bill_due_again is None:
            data.pop("bill_due_again", None)
        return data


class SharedFullTransaction(BaseModel):
    """``view`` "shared_full": an editor's or admin's view of someone else's record.

    The owner schema without the creator's private references (category,
    allocation, recurring entry, receipt and invoice), plus ``category_name``.
    """
    view: Literal["shared_full"]
    id: int
    permissions: RecordPermissions
    created_by: Optional[str] = None
    account_id: int
    amount: float
    currency: CurrencyType
    projected_amount: Optional[float] = None
    projected_currency: Optional[CurrencyType] = None
    original_amount: Optional[float] = None
    original_currency: Optional[CurrencyType] = None
    exchange_rate: Optional[float] = None
    transfer_fee: float = 0
    received_amount: Optional[float] = None
    description: Optional[str] = None
    transaction_type: TransactionType
    is_posted: bool
    transfer_from_account_id: Optional[int] = None
    transfer_to_account_id: Optional[int] = None
    transaction_date: datetime
    posting_date: Optional[datetime] = None
    is_reconciled: bool = False
    is_recurring: bool = False
    recurrence_frequency: Optional[RecurrenceFrequency] = None
    loan_payment_kind: Optional[str] = None
    category_name: Optional[str] = None
    tags: TagSummaries = tags_response_field()
    created_at: datetime
    updated_at: Optional[datetime] = None


class LimitedTransaction(BaseModel):
    """``view`` "limited": the allowlist for everyone else (see app/core/redaction.py).

    A payment into a loan or card the caller can't view has ``transfer_fee`` null
    and ``amount`` the whole payment; a transfer drawn from one has ``transfer_fee``
    null and ``amount`` what the other side received.

    ``updated_at`` is the version to send back as ``expected_updated_at``: there (null
    when the row was never edited) only when the caller may delete, post or revert the
    row, and left out of the body otherwise.
    """
    view: Literal["limited"]
    id: int
    permissions: RecordPermissions
    created_by: Optional[str] = None
    date: datetime
    display_description: Optional[str] = None
    amount: float
    transfer_fee: Optional[float] = None
    currency: CurrencyType
    transaction_type: TransactionType
    is_posted: bool
    category_name: Optional[str] = None
    account: Optional[AccountRef] = None
    counterpart: Optional[AccountRef] = None
    tags: TagSummaries = tags_response_field()
    updated_at: Optional[datetime] = None

    # No return annotation: with one, the API schema would lose the model's fields.
    @model_serializer(mode="wrap")
    def _omit_unset_version(self, handler):
        data = handler(self)
        if "updated_at" not in self.model_fields_set:
            data.pop("updated_at", None)
        return data


TransactionOut = Annotated[
    Union[TransactionResponse, SharedFullTransaction, LimitedTransaction],
    Field(discriminator="view"),
]


EditedTransactionOut = Annotated[
    Union[EditedTransaction, SharedFullTransaction, LimitedTransaction],
    Field(discriminator="view"),
]


class TransactionDeleted(BaseModel):
    """What a delete replies (documentation only: the route returns the dict itself).
    ``bill_due_again`` is there only when the row paid a bill that got its date back."""
    message: str
    bill_due_again: BillDueAgain = absent()


class TransactionListResponse(BaseModel):
    items: List[TransactionOut]
    total: int
    has_more: bool


class BudgetTransactionResponse(TransactionResponse):
    """A full row counted in a budget window (STU-795): ``missing_rate`` is true
    when its currency has no rate to the budget's, so it is left out of the total."""
    missing_rate: bool = False


BudgetTransactionOut = Annotated[
    Union[BudgetTransactionResponse, SharedFullTransaction, LimitedTransaction],
    Field(discriminator="view"),
]


class BudgetTransactionPage(BaseModel):
    """``GET /allocations/{id}/transactions`` (STU-795): one page of a window's rows,
    with the whole window's signed per-currency subtotals (before FX) and its
    converted total, which is the window's ``spent`` on every page."""
    items: List[BudgetTransactionOut]
    total: int
    has_more: bool
    currency_subtotals: Dict[str, float]
    converted_total: float


class DescriptionSuggestion(BaseModel):
    """A description the caller used before, with the latest such row's values (STU-626).

    A reference the caller can no longer use is null (or left out of ``tag_ids``)."""
    description: str
    transaction_type: TransactionType
    account_id: Optional[int] = None
    category_id: Optional[int] = None
    tag_ids: List[int] = []
    transfer_from_account_id: Optional[int] = None
    transfer_to_account_id: Optional[int] = None


class DescriptionSuggestions(BaseModel):
    items: List[DescriptionSuggestion]


# --- GET /transactions/summary/period (documentation only, schemas/described.py) ---------------


class CategoryFigures(BaseModel):
    income: float
    expenses: float


class PeriodBounds(BaseModel):
    """The request's own bounds, echoed; a time has an offset only if the request's did."""
    start_date: Nullable[str]
    end_date: Nullable[str]


class PeriodTotals(BaseModel):
    total_income: float
    total_expenses: float
    net_flow: float
    transaction_count: int


class PeriodCurrency(PeriodTotals):
    currency: str
    moved_in: float
    moved_out: float
    category_breakdown: Dict[str, CategoryFigures]  # by category name


class HouseholdPrivateSpend(BaseModel):
    """Household debits paid from accounts outside the caller's scope."""
    currency: str
    total_expenses: float
    transaction_count: int
    category_breakdown: Dict[str, float]  # amount by category name


class PeriodSummary(BaseModel):
    """``summary``'s money totals and ``category_breakdown`` are the first currency's;
    ``summary.transaction_count`` counts every matched transaction."""
    period: PeriodBounds
    summary: PeriodTotals
    category_breakdown: Dict[str, CategoryFigures]
    by_currency: List[PeriodCurrency]
    household_private: List[HouseholdPrivateSpend]
