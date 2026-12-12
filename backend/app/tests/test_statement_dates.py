"""Unit tests for per-statement close dates (STU-827), pure, no database.

A card's month may close on a date the bank printed instead of the usual close
day. Each month keeps exactly one close, in that month, so the statement
windows still tile: every day is on exactly one statement.
"""
import random
from datetime import date, datetime, timedelta
from types import SimpleNamespace

from app.services.statements import (
    CLOSE_OVERRIDE_REACH,
    close_override_problems,
    computed_due,
    iter_cycles_from,
    statement_close,
    usual_close,
)


def _card(close_day=2, days=21):
    return SimpleNamespace(id=1, name="Card", billing_cycle_start=close_day,
                           days_until_due_date=days, due_date=None)


def _random_closes(rng, close_day, first, months):
    """Same-month overrides within seven days of the usual close for about half
    of ``months`` months from ``first``."""
    closes = {}
    y, m = first.year, first.month
    for _ in range(months):
        if rng.random() < 0.5:
            usual = usual_close(close_day, y, m)
            moved = usual + timedelta(days=rng.randint(-7, 7))
            if (moved.year, moved.month) == (y, m):
                closes[(y, m)] = moved
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return closes


def test_cycles_tile_with_overrides():
    rng = random.Random(827)
    first = date(2025, 1, 1)
    last = date(2026, 12, 31)
    for trial in range(60):
        close_day = rng.choice([1, 2, 5, 15, 24, 28, 29, 30, 31])
        card = _card(close_day)
        closes = _random_closes(rng, close_day, first, 24)
        assert close_override_problems(card, closes) == []
        cycles = list(iter_cycles_from(card, first, datetime.min, through=last,
                                       due_overrides={}, closes=closes))
        assert cycles, trial
        assert cycles[0]["window_start"].date() < first <= cycles[0]["close"].date()
        assert cycles[-1]["window_start"].date() < last <= cycles[-1]["close"].date()
        for before, after in zip(cycles, cycles[1:]):
            # No gap and no overlap: each window starts the day after the
            # previous one closed (window_start is that close, exclusive).
            assert after["window_start"] == before["close"], (trial, before, after)
            assert after["close"] > after["window_start"], (trial, after)
        for cycle in cycles:
            close = cycle["close"].date()
            key = (close.year, close.month)
            usual = usual_close(close_day, *key)
            assert close == closes.get(key, usual)
            assert cycle["usual_close"].date() == usual
            assert cycle["close_overridden"] == (close != usual)
            assert cycle["computed_due"].date() == computed_due(close, 21)
        # Every day in the range is on exactly one statement, and
        # statement_close agrees with the walk.
        windows = [(c["window_start"].date(), c["close"].date()) for c in cycles]
        day = first
        while day <= last:
            holding = [close for start, close in windows if start < day <= close]
            assert len(holding) == 1, (trial, day, holding)
            assert statement_close(card, day, closes=closes) == holding[0], (trial, day)
            day += timedelta(days=1)


def test_override_other_month_refused():
    card = _card(close_day=2)
    # Jul 2's usual close moved back to Jun 30: in June, so refused, though
    # within seven days.
    assert close_override_problems(card, {(2026, 7): date(2026, 6, 30)}) == [
        ((2026, 7), "A statement's close must stay in its own month")]
    # Card closing on the 30th: Dec 30 moved to Jan 2 is in January.
    late = _card(close_day=30)
    assert close_override_problems(late, {(2026, 12): date(2027, 1, 2)}) == [
        ((2026, 12), "A statement's close must stay in its own month")]
    # Same month, but more than seven days from the usual close.
    far = _card(close_day=2)
    assert close_override_problems(far, {(2026, 7): date(2026, 7, 10)}) == [
        ((2026, 7), "A statement's close must stay within 7 days of its usual close")]
    # Exactly seven days, same month: accepted.
    assert CLOSE_OVERRIDE_REACH == timedelta(days=7)
    assert close_override_problems(far, {(2026, 7): date(2026, 7, 9)}) == []
    assert close_override_problems(late, {(2026, 12): date(2026, 12, 23)}) == []
    # A card without a statement cycle can have none.
    bare = SimpleNamespace(id=2, billing_cycle_start=None, days_until_due_date=None,
                           due_date=None)
    assert close_override_problems(bare, {(2026, 7): date(2026, 7, 1)}) == [
        ((2026, 7), "The card has no statement cycle")]
