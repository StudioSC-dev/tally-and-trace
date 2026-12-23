"""What a named horizon adds to each currency of the forecast timeline (STU-977).

Everything here is read from one ``by_currency`` row as the caller is sent it, after
redaction, so nothing hidden from them can change it or show through it. Figures are
that row's own, already rounded to cents and in its one currency.
"""
from calendar import monthrange
from datetime import date, timedelta
from decimal import Decimal
from typing import List

from app.core.redaction import LIMITED


def grouping(first: date, last: date, six_months_on: date) -> str:
    """How the days ``first`` to ``last`` are grouped: by day up to 30 days, by week
    through the date six months after the first, by calendar month beyond."""
    if (last - first).days < 30:
        return "day"
    return "week" if last <= six_months_on else "month"


def _cash(event: dict) -> Decimal:
    """The cash an event moves, signed, as its row shows it."""
    return Decimal(str(event["cash_delta" if event.get("view") == LIMITED else "amount"]))


def _group_end(day: date, unit: str) -> date:
    """The last day of the week (Monday to Sunday) or calendar month ``day`` is in."""
    if unit == "week":
        return day + timedelta(days=6 - day.weekday())
    if unit == "month":
        return day.replace(day=monthrange(day.year, day.month)[1])
    return day


def cash_groups(events: List[dict], unit: str, first: date, last: date) -> List[dict]:
    """Money in and out per ``unit``, quiet ones included, cut to the window."""
    groups = []
    start = first
    while start <= last:
        end = min(_group_end(start, unit), last)
        moved = [_cash(e) for e in events if start <= date.fromisoformat(e["date"]) <= end]
        groups.append({
            "start": start.isoformat(),
            "end": end.isoformat(),
            "money_in": float(sum(a for a in moved if a > 0)),
            "money_out": float(sum(-a for a in moved if a < 0)),
        })
        start = end + timedelta(days=1)
    return groups


def daily_balances(events: List[dict], opening: float, first: date, last: date) -> List[dict]:
    """The balance at the end of each day: after its last event, else the day before's."""
    closing = {e["date"]: e["running_balance"] for e in events}  # in timeline order
    out, balance = [], opening
    for n in range((last - first).days + 1):
        day = (first + timedelta(days=n)).isoformat()
        balance = closing.get(day, balance)
        out.append({"date": day, "balance": balance})
    return out
