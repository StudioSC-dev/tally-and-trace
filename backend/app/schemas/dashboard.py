"""Response models of the dashboard routes (routers/dashboard.py)."""
from datetime import date as Day
from typing import Annotated, Any, Dict, List, Literal, Optional, Union

from pydantic import BaseModel, Field, model_serializer

from app.schemas.account import AccountType
from app.schemas.budget_entry import (
    EntryKind,
    InstallmentAutoPostState,
    InstallmentBlockReason,
    PlanKind,
    Settlement,
    UpcomingOccurrence,
    UpcomingOccurrences,
)
from app.schemas.described import Described, Nullable, absent
from app.schemas.due_payment import row_marker
from app.schemas.forecast import EstimateLabels, FxBlock, LimitedEvent, OverflowMove
from app.schemas.transaction import (
    LimitedTransaction, SharedFullTransaction, TransactionResponse,
)

# The rows ``/dashboard/snapshot`` and ``/dashboard/due`` share, built by the
# services (forecast.py, card_charges.py, card_credit.py, missed.py). Both pass the
# services' dicts through; these models only describe them (schemas/described.py).

class UpcomingItem(EstimateLabels):
    """A full item of ``upcoming_this_month``. ``amount`` is unsigned, in
    ``currency``; null when there is no rate for it."""
    name: str
    amount: Nullable[float]
    due_date: Day
    entry_type: str
    source: str
    source_id: Nullable[int]
    household_occurrence: bool = absent()
    currency: Nullable[str]
    overdue: bool
    original_date: Day = absent()
    occurrence_date: Day = absent()  # a budget entry's scheduled day
    loan_due_date: Day = absent()
    # A budget entry's row only (``settlement`` a loan's too).
    kind: Nullable[EntryKind] = None
    plan_kind: Nullable[PlanKind] = None
    settlement: Nullable[Settlement] = None
    can_mark_paid: bool = absent()
    due_marker: str = row_marker()


class Payable(EstimateLabels):
    """A full cash outflow due, with the account it draws on."""
    due_date: Day
    name: str
    amount: float
    source: str
    source_id: Nullable[int]
    account_id: Nullable[int]
    account_name: Nullable[str]
    overflow_account_id: Nullable[int]
    overflow_account_name: Nullable[str]
    currency: str
    overdue: bool
    original_date: Day = absent()
    occurrence_date: Day = absent()
    loan_due_date: Day = absent()
    statement_close: Day = absent()  # a card statement's row only
    kind: Nullable[EntryKind] = None
    plan_kind: Nullable[PlanKind] = None
    settlement: Nullable[Settlement] = None
    can_mark_paid: bool = absent()
    due_marker: str = row_marker()


UpcomingRow = Union[UpcomingItem, LimitedEvent]
PayableRow = Union[Payable, LimitedEvent]


class CardChargeFields(EstimateLabels):
    date: Day
    original_date: Nullable[Day]
    overdue: bool
    occurrence_date: Nullable[Day]
    name: str
    kind: str
    plan_kind: Nullable[PlanKind]
    source: str
    source_id: int
    recurring: bool
    amount: Nullable[float]
    currency: Nullable[str]
    can_mark_paid: bool
    due_marker: str = row_marker()


class CardCharge(CardChargeFields):
    """An upcoming charge on a card the caller reads in full."""
    view: Literal["full"]


class SharedFullCardCharge(CardChargeFields):
    """An upcoming charge on a card the caller reads as shared_full."""
    view: Literal["shared_full"]


class LimitedCharge(BaseModel):
    """A charge the caller sees Limited: no amount, kind or record id."""
    view: Literal["limited"]
    public_id: str
    date: Day
    original_date: Nullable[Day]
    overdue: bool
    display_name: Nullable[str]  # null: nothing was written on the record


CardChargeRow = Annotated[
    Union[CardCharge, SharedFullCardCharge, LimitedCharge], Field(discriminator="view")]


class CardMissed(BaseModel):
    """A card's subscription or bill with occurrences no posted row records."""
    entry_id: int
    name: str
    kind: EntryKind
    plan_kind: Nullable[PlanKind]
    count: int
    due_count: int
    oldest: Day
    unlinked_count: int
    oldest_unlinked: Nullable[Day]
    pending_transaction_ids: List[int]
    oldest_effective: Nullable[Day]
    can_mark_paid: bool


class CreditOpening(BaseModel):
    balance_owed: float
    pending_total: float
    installment_hold: float
    missed_total: float


class CreditMissed(BaseModel):
    entry_id: int
    name: str
    kind: str
    count: int
    total: Nullable[float]


class PlannedPayment(BaseModel):
    date: Day
    amount: float
    counted: bool
    reason: Nullable[Literal["before_today", "after_window"]]


class CreditCheck(BaseModel):
    """The available credit after one upcoming charge."""
    source: str
    source_id: int
    date: Day
    occurrence_date: Nullable[Day]
    kind: str
    amount: Nullable[float]
    available_after: Nullable[float]
    available_after_without_planned: Nullable[float]
    status: Literal["installment", "unchecked", "at_risk", "ok_with_planned", "ok",
                    "incomplete"]
    relies_on_planned: Nullable[Day]


class CreditRate(BaseModel):
    base: str
    quote: str
    rate: float
    buffered_rate: float
    as_of: Day
    stale: bool


class SharedLimitCard(BaseModel):
    account_id: int
    name: str


class CardCredit(BaseModel):
    """Available credit on a card the caller manages."""
    account_id: int
    currency: str
    limit: float
    as_of: Day
    available_now: float
    available_with_planned: float
    planned_charges_total: float
    planned_by: Nullable[Day]
    complete: bool
    uncounted_shared: int
    unknown_count: int
    opening: CreditOpening
    missed: List[CreditMissed]
    planned_payments: List[PlannedPayment]
    checks: List[CreditCheck]
    fx: List[CreditRate]
    fx_buffer_pct: int
    shared_with: List[SharedLimitCard]


class CardCharges(BaseModel):
    """One card's upcoming charges and missed entries."""
    account_id: int
    account_name: str
    currency: str
    statement_cycle: bool
    missed: List[CardMissed]
    charges: List[CardChargeRow]
    credit: CardCredit = absent()  # only for a card the caller manages with a limit


class CardStatementDue(BaseModel):
    account_id: int
    name: str
    currency: str
    close_date: Day
    due_date: Day
    clear_through: float
    statement_count: int
    oldest_due: Day
    overdue: bool
    incomplete: bool
    unposted_installments: int
    unposted_postable: int
    due_marker: str = row_marker()


class MissedFields(BaseModel):
    entry_id: int
    name: str
    entry_type: str
    kind: Nullable[EntryKind]
    plan_kind: Nullable[PlanKind]
    is_transfer: bool
    capped: bool
    account_name: Nullable[str]
    count: int
    oldest: Day
    oldest_effective: Day
    unlinked_count: int
    oldest_unlinked: Nullable[Day]
    pending_transaction_ids: List[int]
    to_pay_count: int = Field(description=(
        "Of `count`, the dates left to pay: less those a held payment on the entry's own "
        "account covers, or for a bill a payment of the caller's own on any account"))
    amount: Nullable[float] = Field(description=(
        "What the one date of a cash bill costs, in `currency`; null unless `unlinked_count` "
        "and `to_pay_count` are both 1"))
    currency: Nullable[str] = Field(description=(
        "The bill's own currency, never converted; null when `amount` is"))
    can_mark_paid: bool
    due_marker: str = row_marker()
    # A card installment's row only.
    auto_post: InstallmentAutoPostState = absent()
    block_reason: Nullable[InstallmentBlockReason] = None
    can_review: bool = absent()


class MissedEntry(MissedFields):
    """A recurring entry outside the cards' lists with missed occurrences, on an
    account the caller reads in full."""
    view: Literal["full"]


class SharedFullMissedEntry(MissedFields):
    """The same, read as shared_full."""
    view: Literal["shared_full"]


MissedRow = Annotated[
    Union[MissedEntry, SharedFullMissedEntry], Field(discriminator="view")]


class CleanReview(BaseModel):
    """What a batch review sends back; ``entry_version`` verbatim."""
    entry_version: Nullable[str]
    review_token: str


class InstallmentToReview(BaseModel):
    entry_id: int
    name: str
    account_name: Nullable[str]
    missed_count: int
    clean_review: Nullable[CleanReview]


class InstallmentDue(BaseModel):
    """A reviewed card installment with months due."""
    entry_id: int
    name: str
    account_name: Nullable[str]
    due_count: int
    postable_count: int
    due_today_count: int
    oldest: Day
    state: InstallmentAutoPostState
    block_reason: Nullable[InstallmentBlockReason]
    can_post: bool
    can_review: bool


class AutopayDueFields(BaseModel):
    source_id: int
    name: str
    account_name: Nullable[str]
    due_count: int
    postable_count: int
    oldest: Day
    state: InstallmentAutoPostState
    block_reason: Nullable[str]
    due_marker: str = row_marker()


class BlockingPayment(BaseModel):
    """The planned payment holding a loan's autopay back."""
    id: int
    description: str
    amount: float
    currency: Nullable[str]
    date: Day
    source_account_name: str
    others: int


class BillBlockingPayment(BlockingPayment):
    """The payment on another account that this person holds for the first date a bill's
    autopay waits at."""


class AutopayDueEntry(AutopayDueFields):
    """A cash entry on autopay. ``blocking_payment`` is there only when ``block_reason`` is
    ``planned_payment``."""
    source: Literal["budget_entry"]
    blocking_payment: BillBlockingPayment = absent()


class AutopayDueLoan(AutopayDueFields):
    source: Literal["loan"]
    blocking_payment: Nullable[BlockingPayment]


AutopayDueRow = Annotated[
    Union[AutopayDueEntry, AutopayDueLoan], Field(discriminator="source")]


class _MarkedRow(BaseModel):
    """A response model's row with the marker, left out of the body when it has none."""
    due_marker: str = row_marker()

    # No return annotation: with one, the API schema would lose the model's fields.
    @model_serializer(mode="wrap")
    def _omit_no_marker(self, handler):
        data = handler(self)
        if data.get("due_marker") is None:
            data.pop("due_marker", None)
        return data


class DueTransaction(_MarkedRow, TransactionResponse):
    """A full transaction on the due list."""


class DueSharedFullTransaction(_MarkedRow, SharedFullTransaction):
    """Someone else's transaction, read as shared_full, on the due list."""


DueTransactionOut = Annotated[
    Union[DueTransaction, DueSharedFullTransaction, LimitedTransaction],
    Field(discriminator="view"),
]


class DueOccurrence(_MarkedRow, UpcomingOccurrence):
    """An upcoming occurrence on the due list."""


class DueOccurrences(UpcomingOccurrences):
    items: List[DueOccurrence]


class UnpostedPage(BaseModel):
    """One page of the caller's unposted transactions dated on or before the Manila
    day, as ``GET /transactions`` shows each row, newest first (date, then id).
    Only rows the caller sees ``full`` or ``shared_full``: a limited row has no
    actions on the Due card. ``total`` counts every page; ``page`` is 1-based."""
    items: List[DueTransactionOut]
    total: int
    page: int
    page_size: int
    has_more: bool


class DashboardDue(BaseModel):
    """``GET /dashboard/due``: what the Transactions page's Due card renders.

    The first nine lists are ``/dashboard/snapshot``'s own, built by the same code
    from the same request context (``routers/dashboard._due_lists``), with
    ``today`` the Manila day they were computed for.

    ``linked_pending``: the unposted rows a missed row links
    (``pending_transaction_ids`` of ``missed`` and of each card's ``missed``), as
    ``GET /transactions?ids=...&is_posted=false`` returns them.

    ``upcoming_occurrences`` and ``subscription_occurrences``: as
    ``GET /budget-entries/upcoming-occurrences`` returns them for the days after
    the Manila day through 30 days ahead, with ``plan=none`` and
    ``plan=subscription``, limit 500.

    ``unposted``: the unposted rows dated on or before the Manila day, 200 a page
    (``?unposted_page=``). Later unposted rows are the upcoming-transactions
    request's.

    A row that pays a card or loan carries ``due_marker`` (services/due_marker.py).
    """
    today: str
    payables: List[Annotated[Dict[str, Any], Described(PayableRow)]]
    upcoming_this_month: List[Annotated[Dict[str, Any], Described(UpcomingRow)]]
    card_charges: List[Annotated[Dict[str, Any], Described(CardCharges)]]
    missed: List[Annotated[Dict[str, Any], Described(MissedRow)]]
    card_statements_due: List[Annotated[Dict[str, Any], Described(CardStatementDue)]]
    installment_review: List[Annotated[Dict[str, Any], Described(InstallmentToReview)]]
    installment_auto_post: List[Annotated[Dict[str, Any], Described(InstallmentDue)]]
    autopay_due: List[Annotated[Dict[str, Any], Described(AutopayDueRow)]]
    auto_post_scheduled: bool
    linked_pending: List[DueTransactionOut]
    upcoming_occurrences: DueOccurrences
    subscription_occurrences: DueOccurrences
    unposted: UnpostedPage


class ComparedFigure(BaseModel):
    """One figure of one currency at the end of today and of the compared day, over the
    same accounts. All three amounts are null when ``blocked_by`` names a reason."""
    now: Optional[float] = Field(description="Today's figure")
    then: Optional[float] = Field(description="The figure at the end of the compared day")
    change: Optional[float] = Field(description="``now`` less ``then``")
    blocked_by: List[Literal["closed_with_balance", "currency_changed"]] = Field(description=(
        "Why the figure cannot be compared; empty when it can. ``closed_with_balance``: an "
        "account closed with money or debt left in it has entries since the compared day. "
        "``currency_changed``: an account whose currency was changed has entries since then"))


class ComparisonCurrency(BaseModel):
    """One currency's figures, in that currency; never converted or added to another's."""
    currency: str = Field(description="The currency code")
    liquidity: ComparedFigure = Field(description=(
        "Every counted account except cards and loans, spending wallets included"))
    net_worth: ComparedFigure = Field(description="Every counted account, cards and loans too")


class HeadlineCurrency(BaseModel):
    """One currency's figures today as the snapshot's ``balances.by_currency`` gives them:
    every active account the caller sees, those seen only through a Household tag too."""
    currency: str = Field(description="The currency code")
    total: float = Field(description="The snapshot's ``total``: every account")
    liquidity: float = Field(description="The snapshot's ``liquidity``: all but cards and loans")


class DashboardComparison(BaseModel):
    """``GET /dashboard/comparison``: liquidity and net worth, today and on one past day.

    Both dates cover the same accounts, the counted ones: each the caller holds a direct
    role on (owner, admin, editor or viewer) that is open, or closed with a balance of zero.
    The past figure is today's less every posted entry dated after the compared day and up
    to today (services/balance_comparison.py), so an opening balance, a balance edited by
    hand or a new share is on both dates and is not growth."""
    today: Day = Field(description="The Manila day the reply was worked out for")
    compared_day: Optional[Day] = Field(description=(
        "The Manila day compared with: the later of the last day of the first month with a "
        "posted entry and today's date last year. Null when nothing is compared"))
    status: Literal["compared", "no_history", "first_month"] = Field(description=(
        "``no_history``: no counted account has a posted entry up to today. ``first_month``: "
        "today is in the month of the first one. Both leave ``by_currency`` empty"))
    by_currency: List[ComparisonCurrency] = Field(description=(
        "One row per currency, the caller's default first"))
    opened_later: Optional[int] = Field(description=(
        "How many counted accounts were opened after the compared day; they are in both "
        "figures. Null when nothing is compared"))
    left_out: int = Field(description=(
        "How many active accounts the caller sees only through a Household tag: in "
        "``headline``, in neither date of the comparison"))
    headline: List[HeadlineCurrency] = Field(description=(
        "Today's figures as the snapshot shows them, read at the same moment as the "
        "comparison, so a client can tell whether the snapshot it holds is as old"))


# --- GET /dashboard/snapshot -------------------------------------------------------------------


class BalanceAccount(BaseModel):
    id: int
    name: str
    balance: float
    currency: str
    # Absent for an account seen only through a Household tag.
    is_spending_wallet: bool = absent()


class BalanceCurrency(BaseModel):
    currency: str
    total: float
    available_cash: float
    liquidity: float


class Balances(BaseModel):
    total: float
    by_account: List[BalanceAccount]
    by_currency: List[BalanceCurrency]


class MonthlyCurrency(BaseModel):
    currency: str
    monthly_income: float
    monthly_expenses: float
    moved_in: float
    moved_out: float
    monthly_disposable: float


class MonthlySummary(BaseModel):
    monthly_income: float
    monthly_expenses: float
    monthly_disposable: float
    by_currency: List[MonthlyCurrency]


class ClosingAccount(BaseModel):
    account_id: int
    account_name: Nullable[str]
    closing_balance: float
    currency: str


class Closings(BaseModel):
    by_account: List[ClosingAccount]
    unassigned_closing: float
    overflow_moves: List[OverflowMove]


class CurrencyClosings(Closings):
    currency: str


class AccountClosings(Closings):
    """One month's closing balances; ``period_start`` and ``period_end`` have no offset."""
    period_label: str
    period_start: str
    period_end: str
    by_currency: List[CurrencyClosings]


class PeriodFigures(Closings):
    opening_balance: float
    income: float
    expenses: float
    unposted_expenses: float
    statement_payables: float
    net: float
    closing_balance: float


class CashflowCurrency(PeriodFigures):
    currency: str
    moved_in: float
    moved_out: float
    loan_payables: float


class CashflowPeriod(PeriodFigures):
    period_label: str
    period_start: str
    period_end: str
    by_currency: List[CashflowCurrency]


class GoalProgress(BaseModel):
    id: int
    name: str
    target_amount: Nullable[float]
    current_amount: float
    progress_pct: float
    remaining: float


class WishlistNextUp(BaseModel):
    id: int
    name: str
    cost: float
    priority: str
    affordable_by: Nullable[Day]
    note: Nullable[str]
    projection_status: str
    projection_note: Nullable[str]


class DashboardSnapshot(BaseModel):
    """``GET /dashboard/snapshot``; the route's own docstring says what each list holds."""
    balances: Balances
    upcoming_this_month: List[UpcomingRow]
    monthly_summary: MonthlySummary
    forecast_next_3_months: List[CashflowPeriod]
    goals_progress: List[GoalProgress]
    wishlist_next_up: List[WishlistNextUp]
    available_cash: float
    account_closings: List[AccountClosings]
    payables: List[PayableRow]
    card_charges: List[CardCharges]
    card_statements_due: List[CardStatementDue]
    missed: List[MissedRow]
    installment_review: List[InstallmentToReview]
    installment_auto_post: List[InstallmentDue]
    autopay_due: List[AutopayDueRow]
    auto_post_scheduled: bool
    today: Day
    currencies: List[str]
    fx: FxBlock


# --- GET and PUT /dashboard/quick-balances -----------------------------------------------------


class TileCard(BaseModel):
    amount_due: float
    due_date: Nullable[Day]
    overdue: bool
    incomplete: bool
    unbilled: Nullable[float]


class TileCredit(BaseModel):
    limit: float
    available_now: float
    complete: bool
    shared_with: List[SharedLimitCard]


class QuickTile(BaseModel):
    account_id: int
    name: str
    account_type: AccountType
    currency: str
    balance: float
    slot: Nullable[Literal["debit", "credit", "e_wallet"]]  # null for a pinned tile
    card: TileCard = absent()  # a credit card the caller manages
    credit: TileCredit = absent()  # ... that has a limit


class QuickBalances(BaseModel):
    pinned: bool
    max_tiles: int
    tiles: List[QuickTile]
