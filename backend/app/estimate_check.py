"""How accurate the spending estimate is (STU-981). The tests run it on made-up households,
``scripts/estimate_check.py`` on one person's past months. Nothing in the app imports it.

For a start month and a length, the estimate is made from the months before the start by
the code the forecast serves, and held against what was then spent. Beside it: the plain
average of the last three months, and the range of the fallback built on that average,
which is used only here.
"""
from collections import Counter
from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from functools import lru_cache
from statistics import median, stdev
from types import SimpleNamespace
from typing import Iterator, List, NamedTuple, Optional, Sequence

from sqlalchemy.orm import Session

from app.core.database import make_engine
from app.core.time import manila_today
from app.models.user import User
from app.services import spending_forecast
from app.services.everyday_spending import EverydaySpending, Month, everyday_spending
from app.services.recurrence import shift_month
from app.services.spending_estimate import LEVEL_MONTHS, MAX_MONTHS, T80, ZERO, cents
from app.services.spending_forecast import _Forecast, _Source

LENGTHS = (1, 3, 6)  # months ahead
NEEDED_MONTHS = 9  # the fewest full months that hold one six-month case
VERDICT_LENGTH = 6
VERDICT_STARTS = 10

LIMITS = (
    "This tests unplanned spending only.",
    "Past recurring links and left-out choices can't be recovered: only today's are stored.",
    "A link made up to about a month after a start month can still change that start's result.")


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
    # Through the module, so this is whatever the forecast serves.
    found = spending_forecast._estimate(history, _Source(currency, list(months)))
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


def verdict(found: Figures) -> str:
    """Pass or fail for the six-month figures, over every start, overlapping ones included."""
    if found.starts < VERDICT_STARTS:
        return "too few to judge"
    passed = in_bounds(found.held, found.starts) and found.typical < found.plain_typical
    return "pass" if passed else "fail"


# --- One person's past months ------------------------------------------------------------


@contextmanager
def readonly_session(url: str) -> Iterator[Session]:
    """A session in one read-only snapshot of ``url``, rolled back at the end."""
    engine = make_engine(url)
    try:
        with engine.connect() as conn:
            conn.execution_options(isolation_level="REPEATABLE READ")
            transaction = conn.begin()
            try:
                conn.exec_driver_sql("SET TRANSACTION READ ONLY")
                with Session(bind=conn, join_transaction_mode="create_savepoint",
                             autoflush=False) as db:
                    yield db
            finally:
                transaction.rollback()
    finally:
        engine.dispose()


def _between(first: Month, last: Month) -> List[Month]:
    count = (last[0] - first[0]) * 12 + last[1] - first[1] + 1
    return [shift_month(*first, i) for i in range(count)]


def _percent(part: Decimal, sign: str = "") -> str:
    return format(float(100 * part), f"{sign}.1f") + "%"


def _lines(length: int, found: Figures) -> Iterator[str]:
    yield (f"  {length} month(s) ahead: start months {found.starts}, "
           f"not overlapping {found.apart}")
    yield (f"    typical miss {_percent(found.typical)}, lean {_percent(found.lean, '+')}, "
           f"range held {_percent(Decimal(found.held) / found.starts)}")
    yield f"    plain average's typical miss {_percent(found.plain_typical)}"
    if length == VERDICT_LENGTH:
        yield f"    {length} months: {verdict(found)}"


def report(db: Session, user_id: int, today: Optional[date] = None) -> List[str]:
    """What to print for one person: percentages and counts of months, nothing of theirs.
    Each currency has its own months, from the forecast's first full one to the last
    finished one. No saved choice or adjustment is used. Reads only."""
    today = today or manila_today()
    user = db.get(User, user_id)
    if user is None:
        raise LookupError("no such user")
    # The forecast's own rule, which needs no more of it than this.
    firsts = _Forecast._first_months(
        SimpleNamespace(db=db, ctx=SimpleNamespace(user=user), account_id=None))
    out = list(LIMITS)
    if not firsts:
        return out + [f"can't test yet: {NEEDED_MONTHS} more month(s) needed"]
    last = shift_month(today.year, today.month, -1)
    # Everything known today, the month before the first full one for its repeats.
    known = everyday_spending(
        db, user, _between(shift_month(*min(firsts.values()), -1), last), today=today)

    @lru_cache(maxsize=None)
    def history(start: Month) -> EverydaySpending:
        """The months the forecast would have read in ``start``: the ones before it."""
        before = [shift_month(*start, -i) for i in range(MAX_MONTHS, 0, -1)]
        return everyday_spending(db, user, before, today=today)

    entries = Counter(e.currency for e in known.entries)
    for number, currency in enumerate(sorted(firsts, key=lambda c: (-entries[c], c)), 1):
        first = firsts[currency]
        months = _between(first, last)
        out += [f"currency {number}", f"  full months: {len(months)}"]
        if len(months) < NEEDED_MONTHS:
            out.append(f"  can't test yet: {NEEDED_MONTHS - len(months)} more month(s) needed")
            continue
        spent = monthly_totals(known, currency, months)
        for length in LENGTHS:
            cases = []
            for start in range(LEVEL_MONTHS, len(months) - length + 1):
                ahead = months[start:start + length]
                total = sum(spent[start:start + length], ZERO)
                if total > 0:
                    found = history(months[start])
                    cases.append(score(found, currency, [m for m in found.months if m >= first],
                                       ahead, total, start))
            if cases:
                out += _lines(length, figures(cases, length))
            else:
                out.append(f"  {length} month(s) ahead: no test dates")
    return out
