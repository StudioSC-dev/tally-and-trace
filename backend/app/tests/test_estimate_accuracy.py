"""How accurate the spending estimate is (STU-981), on made-up figures only."""
import ast
import os
import subprocess
import sys
from collections import defaultdict
from datetime import date
from decimal import Decimal as D
from functools import lru_cache
from pathlib import Path

import pytest

from app import estimate_check
from app.services import spending_estimate
from app.services.everyday_spending import EverydaySpending, Group, SortedEntry
from app.services.spending_estimate import Purchase, cents, estimate
from app.tests.data.spending_households import households

BACKEND = Path(__file__).resolve().parents[2]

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


# --- AC2 -------------------------------------------------------------------------------------

HOUSEHOLDS = 2_400
HISTORY = (3, 6, 12)  # months
AHEAD = 6
CURRENCY = "PHP"


def _month(i):
    return 2000 + i // 12, i % 12 + 1


@lru_cache(maxsize=None)
def _households():
    """Each as ``{month: [(category, amount)]}``, in cents."""
    out = []
    for rows in households(HOUSEHOLDS):
        by_month = defaultdict(list)
        for month, category, amount in rows:
            by_month[month].append((category, cents(D(repr(amount)))))
        out.append(dict(by_month))
    return out


def _history(by_month, months):
    """A household's months as ``everyday_spending`` would hand them on."""
    entries, totals = [], defaultdict(lambda: defaultdict(D))
    for i in months:
        for category, amount in by_month[i]:
            group = Group("category", category)
            entries.append(SortedEntry(
                transaction_id=len(entries), day=date(*_month(i), 1), account_id=1,
                currency=CURRENCY, amount=amount, rule=None, counted=amount, group=group))
            totals[group][_month(i)] += amount
    return EverydaySpending(tuple(map(_month, months)), {CURRENCY: totals}, tuple(entries))


@lru_cache(maxsize=None)
def _figures(history):
    """Six months ahead from ``history`` months, the start months spread over the
    calendar: the same households and starts for every method and length of history."""
    cases = []
    for i, by_month in enumerate(_households()):
        start = 12 + i % 12
        ahead = range(start, start + AHEAD)
        found = _history(by_month, range(start - history, start))
        spent = sum((amount for m in ahead for _, amount in by_month[m]), D(0))
        cases.append(estimate_check.score(
            found, CURRENCY, found.months, [_month(m) for m in ahead], spent, start))
    return estimate_check.figures(cases, AHEAD)


def test_chosen_method_passes():
    assert len(_households()) >= 600
    for history in HISTORY:
        found = _figures(history)
        assert estimate_check.in_bounds(found.held, found.starts), (history, found)
        assert found.typical <= found.plain_typical, (history, found)
        if history >= 6:
            assert found.typical < found.plain_typical, (history, found)


def test_fallback_range_passes():
    for history in HISTORY:
        found = _figures(history)
        assert estimate_check.in_bounds(found.fallback_held, found.starts), (history, found)


# --- AC3 -------------------------------------------------------------------------------------


def _one_case():
    by_month = _households()[0]
    found = _history(by_month, range(6))
    return estimate_check.score(found, CURRENCY, found.months, [_month(6)], D(30_000))


def test_runs_served_code(monkeypatch):
    before = _one_case()
    served = spending_estimate.Estimate.month
    monkeypatch.setattr(spending_estimate.Estimate, "month",
                        lambda self, month: 3 * served(self, month))
    monkeypatch.setattr(spending_estimate.Estimate, "width", lambda self, h, so_far: D(0))
    after = _one_case()
    assert after.miss != before.miss and before.held and not after.held
    assert after.plain_miss == before.plain_miss


# --- AC7 -------------------------------------------------------------------------------------


def test_estimate_unchanged_outside_three_to_five(monkeypatch):
    now = {months: estimate(*_book(months)) for months in range(1, 13)}
    monkeypatch.setattr(spending_estimate, "SPREAD_MONTHS", 6)  # the rule before STU-981
    for months, found in now.items():
        assert (estimate(*_book(months)) == found) == (months not in (3, 4, 5)), months


def _imports(path):
    for node in ast.walk(ast.parse(path.read_text())):
        if isinstance(node, ast.Import):
            yield from (name.name for name in node.names)
        elif isinstance(node, ast.ImportFrom):
            yield from (f"{node.module}.{name.name}" for name in node.names)


def test_not_reachable_from_the_app():
    own = {BACKEND / "app" / "estimate_check.py"}
    found = [p for p in (BACKEND / "app").rglob("*.py")
             if "tests" not in p.parts and p not in own]
    found += [BACKEND / "main.py"] if (BACKEND / "main.py").exists() else []
    assert len(found) > 50
    assert not [p for p in found if any("estimate_check" in name for name in _imports(p))]
    # Nor by any other way in: the app, its endpoints and jobs included, never loads it.
    loaded = subprocess.run(
        [sys.executable, "-c",
         "import sys, app.main; print('app.estimate_check' in sys.modules)"],
        cwd=BACKEND, env=os.environ, capture_output=True, text=True, check=True)
    assert loaded.stdout.strip().splitlines()[-1] == "False"
