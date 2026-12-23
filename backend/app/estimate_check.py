"""How accurate the spending estimate is (STU-981). The tests run it on made-up households,
``scripts/estimate_check.py`` on one person's past months. Nothing in the app imports it.

For a start month and a length, the estimate is made from the months before the start by
the code the forecast serves, and held against what was then spent. Beside it: the plain
average of the last three months, and the range of the fallback built on that average,
which is used only here.
"""
from decimal import Decimal
from statistics import median, stdev
from typing import List, NamedTuple, Sequence

from app.services.everyday_spending import EverydaySpending, Month
from app.services.spending_estimate import LEVEL_MONTHS, T80, ZERO, cents
from app.services.spending_forecast import _estimate, _Source


class Case(NamedTuple):
    start: int  # months from the first full one
    miss: Decimal  # (estimate - spent) / spent
    held: bool  # the served range held what was spent
    plain_miss: Decimal
    fallback_held: bool


class Figures(NamedTuple):
    starts: int
    apart: int  # of them, how many don't overlap
    typical: Decimal
    lean: Decimal
    held: int  # cases
    plain_typical: Decimal
    fallback_held: int


def monthly_totals(history: EverydaySpending, currency: str,
                   months: Sequence[Month]) -> List[Decimal]:
    """What each month came to, refunds off."""
    groups = history.totals.get(currency, {}).values()
    return [sum((by_month.get(month, ZERO) for by_month in groups), ZERO) for month in months]


def _holds(centre: Decimal, width: Decimal, spent: Decimal) -> bool:
    return max(centre - width, ZERO) <= spent <= centre + width


def score(history: EverydaySpending, currency: str, months: Sequence[Month],
          ahead: Sequence[Month], spent: Decimal, start: int = 0) -> Case:
    """One case: from ``history``'s ``months`` (at least three, oldest first), the months
    ``ahead``, in which ``spent`` (not zero) was spent."""
    found = _estimate(history, _Source(currency, list(months)))
    h = len(ahead)
    total = sum((found.month(month) for _, month in ahead), ZERO)
    totals = monthly_totals(history, currency, months)
    plain = h * sum(totals[-LEVEL_MONTHS:], ZERO) / LEVEL_MONTHS
    plain_width = (T80[len(totals) - 1] * stdev(totals)
                   * (h + Decimal(h * h) / LEVEL_MONTHS).sqrt())
    return Case(
        start=start,
        miss=(cents(total) - spent) / spent,
        held=_holds(total, found.width(Decimal(h), total), spent),
        plain_miss=(cents(plain) - spent) / spent,
        fallback_held=_holds(plain, plain_width, spent))


def _apart(starts: Sequence[int], length: int) -> int:
    """The first start, then each next one at least ``length`` months later."""
    count, free = 0, 0
    for start in sorted(starts):
        if start >= free:
            count, free = count + 1, start + length
    return count


def figures(cases: Sequence[Case], length: int) -> Figures:
    return Figures(
        starts=len(cases),
        apart=_apart([c.start for c in cases], length),
        typical=median(abs(c.miss) for c in cases),
        lean=median(c.miss for c in cases),
        held=sum(c.held for c in cases),
        plain_typical=median(abs(c.plain_miss) for c in cases),
        fallback_held=sum(c.fallback_held for c in cases))


def in_bounds(held: int, cases: int) -> bool:
    """Whether a range held 70 to 90% of the time."""
    return 70 * cases <= 100 * held <= 90 * cases
