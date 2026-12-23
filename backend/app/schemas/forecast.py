"""The shapes of ``GET /forecast/timeline`` and the pieces the dashboard shares
with it (services/forecast.py builds them). Documentation only, see
``schemas/described.py``. A full row is one the caller reads in full or
shared_full; a ``LimitedEvent`` carries only what a Limited view may show."""
from datetime import date as Day
from typing import List, Literal, Union

from pydantic import BaseModel, Field

from app.schemas.access import AccountRef
from app.schemas.described import Nullable, absent


class EstimateLabels(BaseModel):
    """What a full row says about a conversion; none of these keys when it needed none."""
    estimated: bool = absent()
    unconverted: bool = absent()
    original_amount: Nullable[float] = absent()
    original_currency: str = absent()
    rate: float = absent()
    rate_as_of: Day = absent()
    rate_stale: bool = absent()


class FxRateUsed(BaseModel):
    base: str
    quote: str
    rate: float
    as_of: Day
    source: str
    stale: bool


class FxBlock(BaseModel):
    """The rates the response's full rows used, and how many had none."""
    rates: List[FxRateUsed]
    unconverted_count: int


class LimitedEvent(BaseModel):
    """A row the caller sees Limited: no source, no record id, no labels.
    ``public_id`` is opaque and per response."""
    view: Literal["limited"]
    public_id: str
    date: Day
    original_date: Nullable[Day]
    overdue: bool
    display_name: Nullable[str]  # null: nothing was written on the record
    face_amount: float
    cash_delta: float
    currency: Nullable[str]
    account: Nullable[AccountRef]
    kind: str


class OverflowMove(BaseModel):
    """Money pulled from an overflow account to cover a payment."""
    date: Day
    name: Nullable[str]
    from_account_id: int
    from_account_name: Nullable[str]
    to_account_id: int
    to_account_name: Nullable[str]
    amount: float
    currency: str


class TimelineOverflowMove(OverflowMove):
    event_id: str = absent()  # the event of this response the move covers


class Shortfall(BaseModel):
    date: Day
    name: Nullable[str]
    balance_after: float
    currency: str


class AccountShortfall(BaseModel):
    date: Day
    name: Nullable[str]
    account_id: int
    account_name: Nullable[str]
    short_amount: float
    overflow_used: float
    currency: str


class TimelineAccountRow(BaseModel):
    account_id: int
    account_name: Nullable[str]
    opening_balance: float
    closing_balance: float
    currency: str


class EventAccount(BaseModel):
    """An account an event moves cash on; id and name are null outside the scope."""
    account_id: Nullable[int]
    account_name: Nullable[str]
    amount: float
    currency: Nullable[str]


class EventDestination(BaseModel):
    """The card, loan or wallet an event pays into."""
    account_id: int
    account_name: str
    currency: str


class TimelineEvent(EstimateLabels):
    """A full timeline event; ``amount`` is signed."""
    date: Nullable[Day]
    name: str
    amount: float
    type: str
    source: str
    source_id: Nullable[int]
    event_id: str
    running_balance: float
    accounts: List[EventAccount]
    to_account: Nullable[EventDestination]
    currency: str


class LimitedTimelineEvent(LimitedEvent):
    running_balance: float


TimelineEventRow = Union[TimelineEvent, LimitedTimelineEvent]


class TimelineFigures(BaseModel):
    """One currency's running balance over the window."""
    opening_balance: float
    lowest_balance: float
    trough_date: Nullable[Day]  # null: the opening balance is the lowest
    closing_balance: float
    shortfall: bool
    shortfalls: List[Shortfall]
    account_shortfalls: List[AccountShortfall]
    by_account: List[TimelineAccountRow]
    unassigned_closing: float
    overflow_moves: List[TimelineOverflowMove]
    events: List[TimelineEventRow]


class CashGroup(BaseModel):
    """The cash of the days ``start`` to ``end``, both included; both figures are positive."""
    start: Day
    end: Day
    money_in: float
    money_out: float


class DayBalance(BaseModel):
    """The balance at the end of ``date``; a quiet day keeps the one before."""
    date: Day
    balance: float


class ShortfallBill(BaseModel):
    """An expense, card payment or loan payment; ``amount`` is the cash it takes, positive."""
    date: Day
    name: Nullable[str]  # as the event's row shows it
    amount: float


class ExplainedShortfall(Shortfall):
    """The first of ``shortfalls``. ``bills`` are the largest up to it, at most three."""
    days_until_income: Nullable[int]  # 0: later the same day; null: none left in the period
    bills: List[ShortfallBill]


class ShortfallFacts(BaseModel):
    """``first`` is there only when ``status`` is ``shortfall``."""
    status: Literal["shortfall", "no_shortfall", "no_events"]
    first: ExplainedShortfall = absent()


class TimelineCurrency(TimelineFigures):
    """One currency's figures. ``groups``, ``daily_balances`` and ``shortfall_facts``
    are there with ``?horizon=`` only; the first two cover every day of the period."""
    currency: str
    groups: List[CashGroup] = absent()
    daily_balances: List[DayBalance] = absent()
    shortfall_facts: ShortfallFacts = absent()


class TimelineAccount(BaseModel):
    account_id: int
    account_name: Nullable[str]
    currency: str


class ForecastTimeline(TimelineFigures):
    """``GET /forecast/timeline``: the first currency's figures, then every
    currency's in ``by_currency``.

    ``ends_today`` and ``grouping`` are there with ``?horizon=`` only: today is the
    period's last day (on eoy, the year ends today), and what each group covers."""
    window_start: Day
    window_end: Day
    ends_today: bool = absent()
    grouping: Literal["day", "week", "month"] = absent()
    by_currency: List[TimelineCurrency]
    currencies: List[str]
    fx: FxBlock
    account: Nullable[TimelineAccount] = Field(description=(
        "The one account the timeline is for (``?account_id=``), else null"))
