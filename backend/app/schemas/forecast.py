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


class EstimatedOneOff(BaseModel):
    """A large single purchase. ``amount`` is what its refunds left of it."""
    transaction_id: int
    date: Day
    amount: float
    account_id: Nullable[int]  # null: an account the caller isn't shown
    category_id: Nullable[int]  # the caller's own category, else null
    category: str


class MonthlyRepeat(EstimatedOneOff):
    """A past entry taken out because the same amount comes every month, after the saved
    choices. Choosing "keep" for it counts it. ``amount`` is the entry's."""


class EstimatedCategory(BaseModel):
    """What a category adds to a usual month: the ``everyday`` figures add up to
    ``everyday_level`` and the ``one_offs`` ones to ``one_off_share``."""
    kind: Literal["category", "no_category", "other_shared", "wallets", "fees"]
    category_id: Nullable[int]
    name: str
    everyday: float
    one_offs: float


class LeftOut(BaseModel):
    """Past entries that don't count as everyday spending, by why: income, card and loan
    payments; linked to a recurring entry or loan; matching a recurring entry's date;
    the same amount every month; a move between own accounts or what a wallet paid
    for; left out by hand."""
    reason: Literal["not_spending", "linked", "scheduled", "repeated", "own_move", "left_out"]
    entries: int
    amount: float


class EstimatedMonth(BaseModel):
    """``estimate`` is the whole month's, ``adjust`` included. ``planned`` is what unposted
    entries of the same categories already take, and ``purchases`` what is left to
    expect on the month's days in the period."""
    month: str = Field(description="YYYY-MM")
    estimate: float
    planned: float
    purchases: float


class EstimatedPurchases(BaseModel):
    """Where the period's estimated purchases go, in the currency they are made in; the
    four parts add up to ``total``. ``cash`` and ``cards_in_period`` lower a balance,
    less ``unconverted``: what is paid from another currency with no stored rate."""
    total: float
    cash: float  # spent from cash accounts, money to wallets included
    cards_in_period: float  # on card statements due in the period
    still_owed_on_cards: float  # on card statements due after its last day
    absorbed: float  # paid by a card's planned payments or credits
    unconverted: float


class EstimateNote(BaseModel):
    """``card_on_purchase_day``: the card has no billing dates the caller sees, so its
    purchases leave cash the day they are made. ``no_planned_balance``: spending leaves
    cash in ``currency``, which the timeline has no balance for."""
    kind: Literal["card_on_purchase_day", "no_planned_balance"]
    account_id: int = absent()
    account_name: Nullable[str] = absent()
    currency: str = absent()


class CurrencyEstimate(BaseModel):
    """The estimate of the spending made in one currency.

    ``ok``: from three full months of history. ``rough_guess``: one or two, so off
    unless asked for. ``not_enough_history``: none yet; ``starts_on`` is the first day
    there will be one, null with no entry to count from. ``not_available``: ``reason``
    says why. Only the first two have figures, and the last two only the fields named.

    ``counts_by_default``: whether the estimate counts for this person unless they say
    otherwise. Never without figures; with them as their saved mode says, and with the
    mode "default" only when ``ok``."""
    currency: str
    status: Literal["ok", "rough_guess", "not_enough_history", "not_available"]
    counts_by_default: bool
    reason: Literal["tag"] = absent()
    starts_on: Nullable[Day] = absent()
    months_used: int = absent()  # at most 12
    everyday_level: float = absent()
    one_off_share: float = absent()  # a month's part of the one-offs; 0 below three months
    one_offs: List[EstimatedOneOff] = absent()  # oldest first; none below three months
    categories: List[EstimatedCategory] = absent()  # the largest first
    left_out: List[LeftOut] = absent()
    monthly_repeats: List[MonthlyRepeat] = absent()  # oldest first
    months: List[EstimatedMonth] = absent()
    purchases: EstimatedPurchases = absent()
    notes: List[EstimateNote] = absent()


class EstimatedDay(BaseModel):
    """The balance at the end of ``date`` less the estimated spending that has reached
    it. ``low`` to ``high`` should hold it 8 times in 10; ``high`` is never above the
    planned balance (``daily_balances``)."""
    date: Day
    estimated: float
    low: float
    high: float


class EstimatedBalance(BaseModel):
    """One currency's days, in step with its ``daily_balances``. ``estimate_only_shortfall``:
    ``estimated`` goes below zero and the planned balance doesn't."""
    currency: str
    days: List[EstimatedDay]
    estimated_below_zero_on: Nullable[Day]
    low_below_zero_on: Nullable[Day]
    estimate_only_shortfall: bool


class SpendingEstimate(BaseModel):
    """The everyday spending that isn't planned yet, estimated from past months.
    ``by_currency`` is by the currency it is spent in, ``balances`` by the one it is
    paid from; a balance no estimate reaches isn't listed."""
    adjust: int
    by_currency: List[CurrencyEstimate]
    balances: List[EstimatedBalance]
    fx: FxBlock = Field(description="The rates the estimate used, and how many accounts' "
                                    "spending had none")


class TimelineAccount(BaseModel):
    account_id: int
    account_name: Nullable[str]
    currency: str


class ForecastTimeline(TimelineFigures):
    """``GET /forecast/timeline``: the first currency's figures, then every
    currency's in ``by_currency``.

    ``ends_today`` and ``grouping`` are there with ``?horizon=`` only: today is the
    period's last day (on eoy, the year ends today), and what each group covers. ``estimate`` is there with
    ``?estimate=1`` only."""
    window_start: Day
    window_end: Day
    ends_today: bool = absent()
    grouping: Literal["day", "week", "month"] = absent()
    by_currency: List[TimelineCurrency]
    currencies: List[str]
    fx: FxBlock
    account: Nullable[TimelineAccount] = Field(description=(
        "The one account the timeline is for (``?account_id=``), else null"))
    estimate: SpendingEstimate = absent()
