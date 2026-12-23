"""How accurate the spending estimate is (STU-981), on made-up figures only."""
from decimal import Decimal as D

import pytest

from app.services import spending_estimate
from app.services.spending_estimate import Purchase, cents, estimate

CALENDAR = (3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2)


def _book(months):
    """``months`` months of like purchases, and a large one in the first and the last."""
    purchases = [Purchase(100 * m + i, m, "food", 1, D(300 + 7 * m + i))
                 for m in range(months) for i in range(10)]
    large = {0: D(5_000), months - 1: D("3100.01")}
    purchases += [Purchase(100 * m + 99, m, "travel", 1, amount) for m, amount in large.items()]
    return purchases, CALENDAR[:months]


# --- AC1 -------------------------------------------------------------------------------------


def test_one_offs_count_from_three_months():
    for months in (3, 4, 5):
        purchases, calendar = _book(months)
        found = estimate(purchases, calendar)
        one_offs = sum((p.amount for p in found.one_offs), D(0))
        assert one_offs == D("8100.01") and found.share == one_offs / months
        assert found.month(1) == found.level + one_offs / months
        if months == 3:
            # Everyday or a one-off, every purchase is of the same three months.
            average = sum((p.amount for p in purchases), D(0)) / 3
            for h in (1, 3, 6):
                assert cents(sum(found.month(m) for m in range(1, h + 1))) == cents(h * average)


# --- AC7 -------------------------------------------------------------------------------------


def test_estimate_unchanged_outside_three_to_five(monkeypatch):
    now = {months: estimate(*_book(months)) for months in range(1, 13)}
    monkeypatch.setattr(spending_estimate, "SPREAD_MONTHS", 6)  # the rule before STU-981
    for months, found in now.items():
        assert (estimate(*_book(months)) == found) == (months not in (3, 4, 5)), months
