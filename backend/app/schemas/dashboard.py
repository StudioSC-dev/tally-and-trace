"""Response models of the dashboard routes (routers/dashboard.py)."""
from datetime import date
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

from app.schemas.budget_entry import UpcomingOccurrences
from app.schemas.transaction import TransactionOut

# A row of a list ``/dashboard/due`` shares with ``/dashboard/snapshot``: built by
# the same services, in the same shape, and documented where they are built
# (services/forecast.py, card_charges.py, card_credit.py, missed.py). Passed through
# as the snapshot passes them.
SnapshotRow = Dict[str, Any]


class UnpostedPage(BaseModel):
    """One page of the caller's unposted transactions dated on or before the Manila
    day, as ``GET /transactions`` shows each row, newest first (date, then id).
    Only rows the caller sees ``full`` or ``shared_full``: a limited row has no
    actions on the Due card. ``total`` counts every page; ``page`` is 1-based."""
    items: List[TransactionOut]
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
    """
    today: str
    payables: List[SnapshotRow]
    upcoming_this_month: List[SnapshotRow]
    card_charges: List[SnapshotRow]
    missed: List[SnapshotRow]
    card_statements_due: List[SnapshotRow]
    installment_review: List[SnapshotRow]
    installment_auto_post: List[SnapshotRow]
    autopay_due: List[SnapshotRow]
    auto_post_scheduled: bool
    linked_pending: List[TransactionOut]
    upcoming_occurrences: UpcomingOccurrences
    subscription_occurrences: UpcomingOccurrences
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
    today: date = Field(description="The Manila day the reply was worked out for")
    compared_day: Optional[date] = Field(description=(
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
