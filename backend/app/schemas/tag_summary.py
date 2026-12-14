"""``GET /tags/{id}/summary`` (STU-904): a tag's totals, breakdowns and rows.

Its own module because ``schemas/tag.py`` is imported by ``schemas/transaction.py``:
``TransactionOut`` here would make an import cycle there.

Every report money field is a ``Decimal`` quantized to 0.01, sent as a fixed-point
JSON string such as ``"105.00"`` (as ``schemas/statement_reconcile.py`` does), so
no cent is lost to a float. ``items`` keep the ``GET /transactions`` contract.
"""
from datetime import date
from decimal import Decimal
from typing import List, Optional

from pydantic import BaseModel

from app.models.user import CurrencyType
from app.schemas.access import AccountRef
from app.schemas.tag import TagResponse
from app.schemas.transaction import TransactionOut

# Always quantized to 0.01 before it is returned.
Money = Decimal


class TagSummaryPeriod(BaseModel):
    starts_on: date
    ends_on: date
    # Inclusive of both ends.
    days: int


class TagSummaryCurrencyTotal(BaseModel):
    """Spent (debits only) in one face currency."""
    currency: CurrencyType
    spent: Money


class TagSummaryCategoryRow(BaseModel):
    """Default-currency Spent in one category. The row for debits with no visible
    category is "Uncategorized" with ``uncategorized`` true; it never merges with
    a category of that name."""
    name: str
    uncategorized: bool = False
    spent: Money


class TagSummaryAccountRow(BaseModel):
    """Default-currency Spent on one account; ``account_id`` null for accounts the
    caller can't view, grouped under their neutral label."""
    account_id: Optional[int] = None
    name: str
    spent: Money


class TagSummaryRowLabel(BaseModel):
    """The account and category the breakdowns used for ``items[i]`` (same order)."""
    id: int
    account: AccountRef
    category_name: Optional[str] = None


class TagSummaryReport(BaseModel):
    tag: TagResponse
    # The caller's default currency: ``spent``, ``money_in``, ``per_day`` and the
    # breakdowns are in it.
    currency: str
    # Included rows: posted debits and credits.
    transaction_count: int
    spent: Money
    money_in: Money
    per_day: Optional[Money] = None
    period: Optional[TagSummaryPeriod] = None
    by_currency: List[TagSummaryCurrencyTotal]
    by_category: List[TagSummaryCategoryRow]
    by_account: List[TagSummaryAccountRow]
    transfer_count: int
    unposted_count: int
    unconverted_count: int
    rate_stale: bool
    # Every included row, as ``GET /transactions`` serialises it, in its default order.
    items: List[TransactionOut]
    row_labels: List[TagSummaryRowLabel]
