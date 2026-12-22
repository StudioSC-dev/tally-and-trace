"""The rest of the replies the iPhone reads (STU-968). Documentation only, as
``schemas/described.py``: a route names one in ``responses`` with no ``response_model``,
so nothing validates, converts or fills in a value on the way out.

A date written without a time-zone offset is a ``str``, not a ``datetime``: a client
reads ``date-time`` as needing one.
"""
from datetime import date as Day
from datetime import datetime
from typing import Annotated, Dict, List, Literal, Optional, Union

from pydantic import BaseModel, Field, RootModel

from app.models.user import CurrencyType
from app.schemas.account import (
    DirectAccountResponse, LoanAmortization, LoanKind, TagViewerAccountResponse,
)
from app.schemas.dashboard import CardCredit, UpcomingRow
from app.schemas.described import absent
from app.schemas.forecast import EstimateLabels
from app.schemas.household import HouseholdSharer, MonthlyRow
from app.schemas.minimum_due import BaseExclusion, MinimumDueRule, PresetKey, Rounding, Term


class MessageReply(BaseModel):
    """``DELETE /transactions/{transaction_id}`` and ``POST /auth/logout``."""
    message: str


# --- GET /cards/credit and /cards/{account_id}/credit ---------------------------------------------


class CardCreditList(BaseModel):
    items: List[CardCredit]


class CardPeriod(BaseModel):
    close_date: Day
    due_date: Day
    computed_due_date: Day
    due_overridden: bool
    period_start: Day
    usual_start: Day
    usual_close: Day
    close_overridden: bool
    start_overridden: bool


class MinimumDueInputs(BaseModel):
    outstanding: float
    installments: float
    new_transactions: float
    overdue: float
    overlimit: float


class StatementMinimumDue(BaseModel):
    amount: Optional[float]
    remaining: Optional[float]
    source: str
    reason: Optional[str]
    complete: bool
    assumptions: List[str]
    inputs: Optional[MinimumDueInputs]


class ClosedCardStatement(CardPeriod):
    """A closed statement with its minimum amount due."""
    status: str
    owed: float
    clear_through: float
    outstanding: float
    incomplete: bool
    minimum_due: StatementMinimumDue
    unposted_installments: int
    unposted_postable: int
    # Only on a statement listed for its moved dates alone.
    dates_only: bool = absent()


class UnpostedInstallments(BaseModel):
    count: int
    postable: int
    oldest_close: Day
    oldest_due: Day


class CardCreditDetail(BaseModel):
    account_id: int
    name: str
    currency: str
    credit: Optional[CardCredit]  # null without a limit
    rule: Optional[MinimumDueRule]
    statements: List[ClosedCardStatement]
    open_cycle: Optional[CardPeriod]  # null without cycle settings
    unposted: Optional[UnpostedInstallments]


# --- GET /accounts/{account_id}/statements --------------------------------------------------------


class LimitedStatementLine(BaseModel):
    date: datetime
    amount: float
    display_description: Optional[str]


class StatementLine(EstimateLabels, LimitedStatementLine):
    transaction_id: int
    posted_date: Day = absent()  # posted on a day other than its own


class StatementUnconvertedLine(BaseModel):
    """A line left out of the totals for want of a rate."""
    date: datetime
    amount: Optional[float]  # always null
    unconverted: bool
    original_amount: float
    original_currency: str
    display_description: Optional[str]
    transaction_id: int


class StatementPeriodTotals(BaseModel):
    close_date: str
    due_date: str
    amount_due: float
    currency: str
    status: str
    incomplete: bool = absent()  # a line was left out


class LimitedAccountStatement(StatementPeriodTotals):
    lines: List[LimitedStatementLine]


class FullAccountStatement(StatementPeriodTotals):
    lines: List[StatementLine]
    statement_balance: float
    unconverted_lines: List[StatementUnconvertedLine]


class FullAccountStatements(BaseModel):
    view: Literal["full"]
    account_id: int
    name: str
    currency: str
    statements: List[FullAccountStatement]


class LimitedAccountStatements(BaseModel):
    """A viewer's or Household member's: no record id and no balance."""
    view: Literal["limited"]
    name: str
    currency: str
    statements: List[LimitedAccountStatement]


class AccountStatements(RootModel[Annotated[
        Union[FullAccountStatements, LimitedAccountStatements], Field(discriminator="view")]]):
    pass


# --- GET /accounts/{account_id}/loan-schedule -----------------------------------------------------


class LoanSplit(BaseModel):
    principal: float
    interest: float


class LoanPaymentMade(BaseModel):
    transaction_id: int
    date: datetime
    kind: Optional[str]
    principal: float
    interest: float


class LoanUpcomingPayment(BaseModel):
    number: int
    due_date: Day
    effective_date: Day
    payment: Optional[float]  # null: the loan has no payment amount
    principal: Optional[float]
    interest: Optional[float]
    balance_after: Optional[float]


class FullLoanSchedule(BaseModel):
    """An editor's loan terms, splits and balances are null."""
    view: Literal["full"]
    account_id: int
    name: str
    loan_kind: Optional[LoanKind]
    amortization: Optional[LoanAmortization]
    owed: float
    annual_rate: Optional[float]
    payment_amount: Optional[float]
    term_months: Optional[int]
    first_payment_date: Optional[Day]
    payments_made: int
    payments_left: Optional[int]  # null: open-ended
    next_due_date: Optional[Day]
    next_due_effective_date: Optional[Day]
    proposed_split: Optional[LoanSplit]
    settlement: Optional[Literal["manual", "autopay"]]
    payments: List[LoanPaymentMade]
    upcoming: List[LoanUpcomingPayment]


class LimitedLoanRow(BaseModel):
    # A paid row's is a date and time, an open row's a date.
    due_date: str
    amount: Optional[float]
    status: Literal["paid", "open"]


class LimitedLoanSchedule(BaseModel):
    view: Literal["limited"]
    name: str
    currency: str
    owed: float
    next_due_date: Optional[Day]
    payments_left: Optional[int]
    rows: List[LimitedLoanRow]


class LoanSchedule(RootModel[Annotated[
        Union[FullLoanSchedule, LimitedLoanSchedule], Field(discriminator="view")]]):
    pass


# --- GET /allocations/{allocation_id}/progress and /allocations/summary/goals ---------------------


class AllocationProgress(BaseModel):
    allocation_id: int
    current_amount: float
    target_amount: Optional[float]
    progress_percentage: float
    monthly_target: Optional[float]
    monthly_progress: float
    remaining_amount: float
    target_date: Optional[str]
    days_remaining: Optional[int]
    # A savings allocation's, whose figure is calculated.
    current_amount_complete: bool = absent()
    current_amount_missing: List[str] = absent()
    current_amount_source: str = absent()


class GoalSummaryRow(BaseModel):
    id: int
    name: str
    target_amount: Optional[float]
    current_amount: float
    progress_percentage: float
    target_date: Optional[str]


class GoalsSummary(BaseModel):
    total_goals: int
    total_target_amount: float
    total_current_amount: float
    total_progress_percentage: float
    goals: List[GoalSummaryRow]


# --- GET /household/{sharer_id}/dashboard and /upcoming -------------------------------------------


class HouseholdRule(BaseModel):
    """``MinimumDueRule`` as this reply writes it: numbers, where ``/accounts`` writes strings."""
    version: Literal[1]
    preset: PresetKey
    base_percent: float
    base_excludes: List[BaseExclusion]
    installment_percent: Optional[float]
    floor: Dict[CurrencyType, float]
    floored_terms: List[Term]
    added_terms: List[Term]
    annual_fee: Optional[float]
    rounding: Rounding


class HouseholdOwnAccount(DirectAccountResponse):
    """An account of the caller's own view, or one they also hold a direct role on."""
    minimum_due_rule: Optional[HouseholdRule] = None


class HouseholdAccount(RootModel[Annotated[
        Union[HouseholdOwnAccount, TagViewerAccountResponse], Field(discriminator="my_role")]]):
    pass


class HouseholdDashboard(BaseModel):
    sharer: HouseholdSharer
    accounts: List[HouseholdAccount]
    month: MonthlyRow
    upcoming: List[UpcomingRow]


class HouseholdUpcoming(BaseModel):
    sharer: HouseholdSharer
    items: List[UpcomingRow]
    days: int
