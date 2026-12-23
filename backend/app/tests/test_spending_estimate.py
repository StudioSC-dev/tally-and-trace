"""The arithmetic of the spending estimate (STU-979, services/spending_estimate.py)."""
import json
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import pytest

from app.services.everyday_spending import Group, SortedEntry, _net
from app.services.spending_estimate import Purchase, estimate, surviving

REFERENCE = Path(__file__).parent / "data" / "spending_estimate_reference.json"
D = Decimal


@pytest.mark.parametrize("case", json.loads(REFERENCE.read_text()),
                         ids=lambda c: f"{c['months']} months")
def test_reference_cases(case):
    """The spike's ``bt.refunds``, ``proj.D`` and ``bt.py`` line 93 on made-up rows,
    against this path: STU-978's refund totals, then the estimate."""
    used = min(12, case["months"])
    skip = case["months"] - used
    months = [(2020 + (i // 12), i % 12 + 1) for i in range(used)]
    entries = [SortedEntry(
        transaction_id=i, day=date(*months[m - skip], 1), account_id=1, currency="PHP",
        amount=abs(D(str(a))), rule=None, counted=D(str(a)), group=Group("category", c))
        for i, (m, c, a) in enumerate(case["rows"]) if m >= skip]
    net = {(group.name, months.index(month)): amount
           for group, by_month in _net(entries, tuple(months))["PHP"].items()
           for month, amount in by_month.items()}
    found = estimate(surviving(
        [Purchase(e.transaction_id, months.index((e.day.year, e.day.month)), e.group.name, 1,
                  e.counted) for e in entries if e.counted > 0], net), case["calendar"][skip:])

    want = case["expected"]
    def cent(figure):
        return float(figure.quantize(D("0.01"), ROUND_HALF_UP))

    assert cent(found.level) == want["level"]
    assert cent(found.share) == want["one_off_share"]
    assert sorted([p.month, p.category, cent(p.amount)]
                  for p in found.one_offs) == want["one_offs"]
    assert {str(m): float(round(f, 6)) for m, f in found.seasons.items()} == want["season"]
    assert [cent(found.month(m)) for m in range(1, 13)] == want["months"]
    assert {h: cent(found.width(D(h), D(0))) for h in want["width"]} == want["width"]
    # Each case shows what it is for.
    assert found.one_offs and bool(found.share) == (used >= 6)
    assert (len(set(found.seasons.values())) > 1) == (used == 12)
