"""Liquidity and net worth now, and on one past day (STU-966).

**Liquidity** is every account except cards and loans, spending wallets included. **Net
worth** is every account. Each currency is worked out alone; nothing is converted.

**The past is worked backwards from today.** The stored balance is right today, and an
opening balance or a hand-edited one leaves no entry, so adding entries up from zero would
miss them. A figure at the end of the compared Manila day is the figure now less the effect
of every posted entry dated after that day, up to and including today. A posted entry dated
after today is already in the stored balance and stays in both figures.

**One group of accounts on both dates** (``counted``): those the caller holds a direct role
on that are open, or closed with a balance of exactly zero. An account seen only through a
Household tag is in neither figure.

**What stops a figure** (``CLOSED``, ``CHANGED``), always through an account with a posted
side after the compared day and up to today:

- ``CLOSED``: an account closed with money or debt left is not in today's figure, so what
  moved through it would look like growth. A card or loan stops net worth, any other
  account both figures, in the account's currency.
- ``CHANGED``: an account whose currency was changed keeps its entries as they were, so its
  sides mix two currencies. It stops both figures of its present currency, a card or loan
  and an account closed with a leftover included. ``_changed`` reads the row and the
  account it is a side of, never another account.

An account that received only from other currencies, and was then changed to a currency
none of them was sent in, cannot be told apart.

Reads: the accounts, each one's first side and currency check, and the sides in the
compared window, three statements whatever the history. The caller runs them in one
REPEATABLE READ transaction (``routers/dashboard.get_comparison``).
"""
from calendar import monthrange
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Dict, Iterable, List, Optional, Set

from sqlalchemy import String, and_, func, literal, or_, select, union_all
from sqlalchemy.orm import Session

from app.core.access import DIRECT_ROLES, TAG_VIEWER
from app.core.context import RequestContext
from app.core.time import MANILA_OFFSET, manila_day
from app.models.account import Account, AccountType
from app.models.transaction import Transaction, TransactionType, transfer_sides
from app.services.forecast import ordered_currencies

CLOSED = "closed_with_balance"
CHANGED = "currency_changed"

COMPARED = "compared"
NO_HISTORY = "no_history"
FIRST_MONTH = "first_month"

DEBT_TYPES = (AccountType.CREDIT, AccountType.LOAN)
ZERO = Decimal("0")


# --- the figures on hand -------------------------------------------------------------------

def is_liquid(account) -> bool:
    return account.account_type not in DEBT_TYPES


def net_worth(accounts: Iterable) -> Decimal:
    return sum((a.balance for a in accounts), ZERO)


def liquidity(accounts: Iterable) -> Decimal:
    return net_worth(a for a in accounts if is_liquid(a))


def _figure(value: Decimal) -> float:
    return round(float(value), 2)


def headline(accounts: List, default: str) -> List[dict]:
    """``{currency, total, liquidity}`` per currency of ``accounts``, the snapshot's
    ``balances.by_currency`` rows: the default currency first, even with no account."""
    rows = []
    for currency in ordered_currencies({a.currency.value for a in accounts}, default):
        held = [a for a in accounts if a.currency.value == currency]
        rows.append({"currency": currency, "total": _figure(net_worth(held)),
                     "liquidity": _figure(liquidity(held))})
    return rows


# --- the compared day ----------------------------------------------------------------------

def compared_day(first: date, today: date) -> Optional[date]:
    """The later of the last day of ``first``'s month and today's date last year (29
    February becomes the 28th); None while today is still in that month."""
    if (first.year, first.month) == (today.year, today.month):
        return None
    month_end = first.replace(day=monthrange(first.year, first.month)[1])
    try:
        last_year = today.replace(year=today.year - 1)
    except ValueError:
        last_year = today.replace(year=today.year - 1, day=28)
    return max(month_end, last_year)


def _day_after(day: date) -> datetime:
    """The Manila midnight that ends ``day``, as the naive UTC instant entries store."""
    return datetime.combine(day + timedelta(days=1), time()) - MANILA_OFFSET


# --- the entries ---------------------------------------------------------------------------

def _sides(ids: List[int], before: datetime, *, since: Optional[datetime] = None):
    """Every posted side on the accounts ``ids`` dated in ``[since, before)``: an income
    or a spending on its account, a transfer once on its source (``kind`` "out") and once
    on its destination ("in"). An old transfer with no ``transfer_from_account_id`` left
    its ``account_id``. A subquery."""
    dated = [Transaction.is_posted.is_(True), Transaction.transaction_date < before]
    if since is not None:
        dated.append(Transaction.transaction_date >= since)
    transfer = Transaction.transaction_type == TransactionType.TRANSFER
    source = func.coalesce(Transaction.transfer_from_account_id, Transaction.account_id)

    def side(kind, account, *where):
        return select(
            account.label("account_id"), literal(kind, String).label("kind"),
            Transaction.transaction_date.label("day"), Transaction.currency.label("currency"),
            Transaction.amount.label("amount"), Transaction.transfer_fee.label("fee"),
            Transaction.received_amount.label("received"),
        ).where(account.in_(ids), *dated, *where)

    return union_all(
        side("credit", Transaction.account_id,
             Transaction.transaction_type == TransactionType.CREDIT),
        side("debit", Transaction.account_id,
             Transaction.transaction_type == TransactionType.DEBIT),
        side("out", source, transfer),
        side("in", Transaction.transfer_to_account_id, transfer),
    ).subquery("sides")


def _changed(side):
    """Criterion: the side shows its account's currency was changed since. A transfer in
    with its own ``received`` figure came from another currency, so its stored source
    currency is not the account's; every other side is in the account's currency."""
    crossed = and_(side.c.kind == "in", side.c.received.isnot(None))
    return or_(and_(crossed, side.c.currency == Account.currency),
               and_(~crossed, side.c.currency != Account.currency))


@dataclass(frozen=True)
class _History:
    first: date      # the Manila day of the account's earliest side
    changed: bool    # a side shows another currency than the account's


def _history(db: Session, ids: List[int], today: date) -> Dict[int, _History]:
    """Each account's sides up to today, in one statement."""
    if not ids:
        return {}
    side = _sides(ids, _day_after(today))
    rows = db.execute(
        select(side.c.account_id, func.min(side.c.day), func.bool_or(_changed(side)))
        .join(Account, Account.id == side.c.account_id).group_by(side.c.account_id))
    return {i: _History(manila_day(first), bool(changed)) for i, first, changed in rows}


@dataclass(frozen=True)
class _Sums:
    """Sides of one kind added up, read by ``transfer_sides`` as it reads one transfer:
    all of them have a ``received_amount`` or none has."""
    amount: Decimal
    transfer_fee: Decimal
    received_amount: Optional[Decimal]


def _effects(db: Session, ids: List[int], day: date, today: date) -> Dict[int, Decimal]:
    """``{account id: effect}`` of the posted sides after ``day`` and up to ``today``, in
    one grouped statement. An account with no such side is not in it."""
    if not ids:
        return {}
    side = _sides(ids, _day_after(today), since=_day_after(day))
    keys = (side.c.account_id, side.c.kind, side.c.received.isnot(None))
    rows = db.execute(select(
        side.c.account_id, side.c.kind, func.sum(side.c.amount),
        func.sum(func.coalesce(side.c.fee, 0)), func.sum(side.c.received)).group_by(*keys))
    effects: Dict[int, Decimal] = defaultdict(lambda: ZERO)
    for account_id, kind, amount, fee, received in rows:
        out, into = transfer_sides(_Sums(amount, fee, received))
        effects[account_id] += {"credit": amount, "debit": -amount, "out": -out, "in": into}[kind]
    return dict(effects)


# --- the comparison ------------------------------------------------------------------------

def _compared(accounts: List, effects: Dict[int, Decimal], reasons: Set[str]) -> dict:
    if reasons:
        return {"now": None, "then": None, "change": None, "blocked_by": sorted(reasons)}
    now = net_worth(accounts)
    change = sum((effects.get(a.id, ZERO) for a in accounts), ZERO)
    return {"now": _figure(now), "then": _figure(now - change), "change": _figure(change),
            "blocked_by": []}


def comparison(ctx: RequestContext) -> dict:
    """``DashboardComparison`` (schemas/dashboard.py) for the context's caller."""
    db, today, access, default = ctx.db, ctx.today, ctx.access, ctx.default_currency
    direct = access.ids(DIRECT_ROLES)
    tagged = access.ids(frozenset({TAG_VIEWER}), active_only=True)
    accounts = db.execute(select(
        Account.id, Account.account_type, Account.currency, Account.balance, Account.is_active,
        Account.created_at).where(Account.id.in_(direct | tagged)).order_by(Account.id)).all()

    held = [a for a in accounts if a.id in direct]
    counted = [a for a in held if a.is_active is True or a.balance == 0]
    leftover = [a for a in held if a.is_active is not True and a.balance != 0]
    reply = {
        "today": today, "compared_day": None, "status": NO_HISTORY, "by_currency": [],
        "opened_later": None, "left_out": len(tagged),
        "headline": headline([a for a in accounts if a.is_active is True], default),
    }

    history = _history(db, [a.id for a in held], today)
    firsts = [history[a.id].first for a in counted if a.id in history]
    if not firsts:
        return reply
    day = compared_day(min(firsts), today)
    if day is None:
        return {**reply, "status": FIRST_MONTH}

    effects = _effects(db, [a.id for a in held], day, today)
    # Why each figure of a currency cannot be compared.
    no_liquidity: Dict[str, Set[str]] = defaultdict(set)
    no_net_worth: Dict[str, Set[str]] = defaultdict(set)
    for a in leftover:
        if a.id in effects:
            no_net_worth[a.currency.value].add(CLOSED)
            if is_liquid(a):
                no_liquidity[a.currency.value].add(CLOSED)
    for a in held:
        if a.id in effects and history[a.id].changed:
            no_net_worth[a.currency.value].add(CHANGED)
            no_liquidity[a.currency.value].add(CHANGED)

    rows = []
    for currency in ordered_currencies(
            {a.currency.value for a in counted} | set(no_net_worth), default, keep_default=False):
        group = [a for a in counted if a.currency.value == currency]
        rows.append({
            "currency": currency,
            "liquidity": _compared([a for a in group if is_liquid(a)], effects,
                                   no_liquidity[currency]),
            "net_worth": _compared(group, effects, no_net_worth[currency]),
        })
    return {
        **reply, "status": COMPARED, "compared_day": day, "by_currency": rows,
        "opened_later": sum(1 for a in counted
                            if a.created_at is not None and manila_day(a.created_at) > day),
    }
