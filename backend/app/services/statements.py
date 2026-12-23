"""Credit-card statement modelling for Tally & Trace.

A credit card doesn't spend cash when you swipe it -- it spends cash when you pay
the statement. This module turns a card's transactions into the thing that actually
hits your bank account: **one dated payable per billing cycle**.

The cycle contract (see HANDOVER Session 14 for why):

    billing_cycle_start   day-of-month the statement CLOSES
    days_until_due_date   days from close to payment due (default 21)

    close  = <billing_cycle_start> of month M      e.g. Jul 24
    window = (previous close, close], whole days   e.g. Jun 25 .. Jul 24
    due    = close + days_until_due_date,          e.g. Aug 14
             rolled to the next PH banking day
             (a weekend or PH holiday moves it to the day the bank opens;
             the close itself never moves; see app/services/banking_days.py)

A statement's close can be moved (STU-827): when the bank printed another close
for one statement, ``card_statement_close_overrides`` stores it for that cycle
month. It is in the same month as the usual close and within 7 days of it, so a
month still holds exactly one close. Every close here is the ACTUAL close (the
override, else the usual one): a cycle's window runs from the day after the
previous month's actual close to its own, so windows never leave a gap or
overlap. Every cycle walk takes the card's closes (``load_close_overrides``)
explicitly, as a ``Closes`` map, ``{}`` for none.

A statement is identified by its close. When the owner enters the due date the
bank printed on a statement (``card_statement_due_overrides``), that date
replaces the rolled due for that statement and is used as it is, never rolled.
The close and the window never move. Every cycle walk takes the card's
overrides (``load_due_overrides``) explicitly.

Legacy fallback: a card with only ``due_date`` (day-of-month) set is read as
closing ``days_until_due_date`` days *before* that due day, which collapses to the
same (close, due) pair without a second code path. A card with neither field can't
be modelled and is skipped.

The statement balance is derived from the card's own transactions in the window --
matching how the owner keeps per-card SOA ledgers, where line items sum to the
statement balance. DEBIT (a purchase) increases what's owed; CREDIT (a refund or
payment) decreases it. A line item is placed by its ``statement_day``, read on a
given today: a posted row by the later of its own day and the Manila day of its
``posting_date`` (a charge the bank posts after the close is on the next
statement), an unposted row by the later of its own day and today (it is
planned spending that will land on the statement still open, never on one
already closed). Both posted and unposted transactions count. A cycle whose
balance is <= 0 owes nothing; a negative balance (refunds exceeding charges) is
a credit that pays other statements like a payment does.

Payments are transfers INTO the card (``transfer_to_account_id``), posted or
planned. They are netted against statements, not against the cycle they are dated
in: each payment is consumed exactly once, oldest outstanding statement first,
whether it was made before the close, early, on time or late. A statement's
payable is what remains of its line-item balance after that allocation, so a
fully paid statement has no payable and a partly paid one owes the remainder.
The cash side of a payment is modelled on the paying account by the forecast
engine (a posted one is in its balance, a planned one is a dated outflow), so
each peso of a statement leaves cash exactly once: as payment or as payable.

A recurring transfer into the card (a budget entry with ``transfer_to_account_id``)
is a payment too, on each occurrence the forecast projects (STU-249): it is
netted after the recorded payments and the projected rows, in date order, each
occurrence paying the oldest statement still owing something that is due on or
after its date (``settle_projected``). An occurrence after a statement's due
date never pays that statement: it pays later ones, and any excess stays a
payment that pays nothing here. So a statement's payable and the occurrences'
own cash take each peso once, and a payable inside a window never depends on
the window's end.

A transfer OUT of the card (a cash advance or balance transfer) is a line item:
the card is charged the amount plus the transfer fee, placed by the transfer's
``statement_day``, so the cash it brought in is repaid through that statement.
Payments keep their ``transaction_date``: when money was paid decides what it
pays and whether it was on time.

A payment nets in the card's own currency (STU-303): by what the card received
(``received_amount``, else ``amount`` for a same-currency one). A planned
payment from another currency with no ``received_amount`` yet is estimated at
the stored rate, as the projection estimates a pending cross-currency
transfer's inbound leg; with no stored rate it pays nothing
(``payment_received``).

All money is Decimal end to end; dates are naive UTC to match the naive
transaction_date column (see app/core/time.py for the naive/aware split).
"""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from calendar import monthrange
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Callable, Dict, Iterable, Iterator, List, Mapping, Optional, Sequence, Tuple

from sqlalchemy import and_, literal, or_, select, union_all
from sqlalchemy.orm import Session


from app.core.time import manila_day
from app.models.account import Account, AccountType
from app.models.card_statement_close_override import CardStatementCloseOverride
from app.models.card_statement_due_override import CardStatementDueOverride
from app.services.banking_days import next_banking_day
from app.models.transaction import Transaction, TransactionType, pending_face, transfer_sides

DEFAULT_DAYS_UNTIL_DUE = 21

# One card's moved closes (STU-827): ``{(year, month): actual close}``, the close in
# that month. A month missing from it closes on its usual day.
Closes = Mapping[Tuple[int, int], date]

# How far an actual close may sit from its month's usual close (owner, 2026-12-05).
CLOSE_OVERRIDE_REACH = timedelta(days=7)


@dataclass(frozen=True)
class StoredCycles:
    """A card's stored closed statements, as a read uses them (STU-601, PERF-6).

    ``cycles`` maps each stored close to ``(line balance, line count)``; every
    key is on or before ``through``, and every line item whose ``statement_day``
    is on or before ``through`` is counted in exactly one of them (a close with
    no key holds nothing). The reader replays only the rows placed after
    ``through``; see ``app/services/statements_store.py``.

    ``closes`` and ``dues`` are the card's moved closes and printed dues
    (``load_due_overrides``' shape) read in the same snapshot as the stored
    rows, under the read's shared hold. A reader builds the card's cycles under
    these, never under ones read later: a statement-dates save committing after
    the store read moves both, so later closes would key the cycles by closes
    the stored balances are not keyed by (a balance drops out), and later dues
    would miss the printed due of a statement kept on its old close (STU-827).
    """
    through: date
    cycles: Mapping[date, Tuple[Decimal, int]]
    closes: Closes
    dues: Mapping[date, date]

    def filled(self) -> List[date]:
        """The stored closes holding at least one line item."""
        return [close for close, (_, count) in self.cycles.items() if count > 0]

    def add(self, cycles: Sequence[Mapping], figures: Sequence, slot: int) -> list:
        """``figures`` (one per cycle) plus each cycle's stored figure ``slot``
        (0 balance, 1 count). An empty stored cycle adds nothing, so a figure
        keeps the exact ``Decimal`` the rows give (``0``, not ``0.00``)."""
        out = []
        for cycle, figure in zip(cycles, figures):
            found = self.cycles.get(cycle["close"].date())
            out.append(figure + found[slot] if found is not None and found[1] else figure)
        return out



def _clamp_day(year: int, month: int, day: int) -> int:
    """Clamp a day-of-month to the month's length (day 31 -> 30 or 28/29)."""
    return min(day, monthrange(year, month)[1])


def _month_step(year: int, month: int, delta: int) -> Tuple[int, int]:
    index = (year * 12 + (month - 1)) + delta
    return index // 12, index % 12 + 1


def resolve_cycle_fields(card: Account) -> Optional[Tuple[int, int]]:
    """Return ``(close_day, days_until_due)`` for a card, or ``None`` if unmodellable.

    Prefers ``billing_cycle_start`` (the statement close day). Falls back to the
    legacy ``due_date`` day-of-month by working backwards from the due day.
    """
    days_until_due = card.days_until_due_date
    if days_until_due is None:
        days_until_due = DEFAULT_DAYS_UNTIL_DUE

    if card.billing_cycle_start:
        return card.billing_cycle_start, days_until_due

    if card.due_date:
        # Only the due day is known: treat the statement as closing
        # `days_until_due` days earlier, so the (close, due) pair still holds.
        anchor = datetime(2000, 1, _clamp_day(2000, 1, card.due_date))
        return (anchor - timedelta(days=days_until_due)).day, days_until_due

    return None


def usual_close(close_day: int, year: int, month: int) -> date:
    """The close of ``year``-``month`` with no override: ``close_day`` clamped to
    the month's length."""
    return date(year, month, _clamp_day(year, month, close_day))


def actual_close(close_day: int, closes: Closes, year: int, month: int) -> date:
    """The close of ``year``-``month``: its override in ``closes``, else the usual close."""
    found = closes.get((year, month))
    return found if found is not None else usual_close(close_day, year, month)


def statement_close(card: Account, day: date, *, closes: Closes) -> Optional[date]:
    """Close of the card's statement whose cycle contains calendar day ``day``.

    ``None`` for a card without cycle settings. No due override moves a close,
    so none is needed here. ``closes`` is the card's moved closes (a
    ``load_close_overrides`` entry, ``{}`` for none); it is required, so a
    caller cannot forget it. Each month's actual close is in that month, so a
    day after its own month's close is on the next month's statement.
    """
    fields = resolve_cycle_fields(card)
    if fields is None:
        return None
    close_day = fields[0]
    y, m = day.year, day.month
    if day > actual_close(close_day, closes, y, m):
        y, m = _month_step(y, m, 1)
    return actual_close(close_day, closes, y, m)


def load_close_overrides(db: Session, card_ids: Iterable[int]
                         ) -> Dict[int, Dict[Tuple[int, int], date]]:
    """``{card id: {(year, month): actual close}}`` for ``card_ids``, in one query.

    Every id asked for is a key, with ``{}`` when the card has no moved close. In
    a request with a context (``app/core/context.py``) every account the caller
    holds a role on is read with the first card, as ``load_due_overrides``. A
    write of the overrides reads them fresh (``_read_close_overrides``): the
    context is dropped on a flush, not on an unflushed change. In a context the
    moved closes are read with the printed dues (``_card_overrides``).
    """
    ids = list(dict.fromkeys(card_ids))
    found = _card_overrides(db, ids)
    if found is not None:
        return {cid: dict((found[cid] or ({}, {}))[1]) for cid in ids}
    return _read_close_overrides(db, ids)


def _card_overrides(db: Session, ids: List[int]):
    """In a request with a context, ``{card id: (printed dues, moved closes)}`` for
    ``ids`` (None for a card with neither), every account the caller holds a role
    on read with the first, both tables in one query; None without a context."""
    from app.core.context import context_of

    ctx = context_of(db)
    if ctx is None or not ids:
        return None
    return ctx.by_id("card_overrides", ids, lambda wanted: _read_card_overrides(db, wanted),
                     universe=lambda: sorted(ctx.access.roles))


def _read_card_overrides(db: Session, ids: List[int]) -> Dict[int, tuple]:
    if not ids:
        return {}
    due, close = CardStatementDueOverride, CardStatementCloseOverride
    query = union_all(
        select(due.account_id, literal("due").label("kind"), due.statement_close.label("key"),
               due.due_date.label("value")).where(due.account_id.in_(ids)),
        select(close.account_id, literal("close"), close.cycle_month, close.close_date)
        .where(close.account_id.in_(ids)))
    out: Dict[int, tuple] = {}
    for account_id, kind, key, value in db.execute(query):
        dues, closes = out.setdefault(account_id, ({}, {}))
        if kind == "due":
            dues[key] = value
        else:
            closes[(key.year, key.month)] = value
    return out


def _read_close_overrides(db: Session, ids: List[int]) -> Dict[int, Dict[Tuple[int, int], date]]:
    out: Dict[int, Dict[Tuple[int, int], date]] = {cid: {} for cid in ids}
    if not ids:
        return out
    rows = db.query(CardStatementCloseOverride.account_id, CardStatementCloseOverride.cycle_month,
                    CardStatementCloseOverride.close_date).filter(
        CardStatementCloseOverride.account_id.in_(ids))
    for account_id, month, close in rows:
        out[account_id][(month.year, month.month)] = close
    return out


def close_override_problems(card: Account, closes: Closes) -> List[Tuple[Tuple[int, int], str]]:
    """``(month, reason)`` for each entry of ``closes`` the card cannot have, oldest first.

    An actual close must be in its own month (owner decision 2026-12-05) and
    within ``CLOSE_OVERRIDE_REACH`` of that month's usual close. A card without
    cycle settings can have none. Together these keep every month's close in
    that month, so closes stay strictly increasing and windows tile.
    """
    fields = resolve_cycle_fields(card)
    out: List[Tuple[Tuple[int, int], str]] = []
    for (y, m) in sorted(closes):
        close = closes[(y, m)]
        if fields is None:
            out.append(((y, m), "The card has no statement cycle"))
        elif (close.year, close.month) != (y, m):
            out.append(((y, m), "A statement's close must stay in its own month"))
        elif abs(close - usual_close(fields[0], y, m)) > CLOSE_OVERRIDE_REACH:
            out.append(((y, m), "A statement's close must stay within 7 days of its usual close"))
    return out


def load_due_overrides(db: Session, card_ids: Iterable[int]) -> Dict[int, Dict[date, date]]:
    """``{card id: {statement close: printed due}}`` for ``card_ids``, in one query.

    Every id asked for is a key, with ``{}`` when the card has no override. In a
    request with a context (``app/core/context.py``) every account the caller
    holds a role on is read with the first card, with its moved closes
    (``_card_overrides``).
    """
    ids = list(dict.fromkeys(card_ids))
    found = _card_overrides(db, ids)
    if found is not None:
        return {cid: dict((found[cid] or ({}, {}))[0]) for cid in ids}
    return _read_due_overrides(db, ids)


def _read_due_overrides(db: Session, ids: List[int]) -> Dict[int, Dict[date, date]]:
    out: Dict[int, Dict[date, date]] = {cid: {} for cid in ids}
    if not ids:
        return out
    rows = db.query(CardStatementDueOverride.account_id, CardStatementDueOverride.statement_close,
                    CardStatementDueOverride.due_date).filter(
        CardStatementDueOverride.account_id.in_(ids))
    for account_id, close, due in rows:
        out[account_id][close] = due
    return out


def computed_due(close: date, days_until_due: int) -> date:
    """A statement's due without an override: ``close + days``, rolled to the
    next PH banking day."""
    return next_banking_day(close + timedelta(days=days_until_due))


def moved_close_refusal(closes: Closes) -> Optional[str]:
    """Why a closing-day change is refused while the card has moved closes
    (owner decision 2026-12-05), naming each month; None when it has none.
    ``POST /cards/{id}/closing-day`` and ``PUT /accounts/{id}`` both use it."""
    if not closes:
        return None
    months = ", ".join(f"{date(y, m, 1):%B %Y}" for y, m in sorted(closes))
    return (f"This card has statements with their own close dates ({months}). "
            "Go back to the usual dates first, then change the closing day")


def iter_cycles_from(card: Account, first: date, end: datetime,
                     through: Optional[date] = None, *,
                     due_overrides: Mapping[date, date], closes: Closes) -> Iterator[dict]:
    """Yield every cycle from the one containing day ``first`` up to those due before ``end``.

    Each cycle is ``{window_start, close, due, computed_due, due_overridden,
    usual_close, close_overridden, start_overridden}``. ``close`` is the actual
    close (``closes``, a ``load_close_overrides`` entry, required; ``{}`` for
    none) and ``window_start`` the previous month's actual close, so consecutive
    windows tile; ``usual_close`` is the close with no override, and
    ``close_overridden`` / ``start_overridden`` say whether this close or the
    previous one was moved. ``computed_due`` is counted from the actual close.
    Walking from the card's first line item, not from the window start, reaches
    back through its history, which is what allocating payments
    oldest-statement-first needs.

    ``due_overrides`` is the card's ``{close: printed due}`` (a
    ``load_due_overrides`` entry). It is required, so a caller cannot forget
    it and show a wrong due. ``due`` is the override when there is one, else
    ``computed_due``; ``due_overridden`` says which. Overrides keep dues
    strictly increasing (they are validated against their neighbours), so the
    stop below still holds.

    With ``through``, the walk also continues past ``end`` until it has yielded
    the cycle containing day ``through``, so a line item dated after the window
    (a refund whose credit pays an earlier statement) still gets its cycle.
    """
    fields = resolve_cycle_fields(card)
    if fields is None:
        return
    close_day, days_until_due = fields

    y, m = first.year, first.month
    if first > actual_close(close_day, closes, y, m):
        y, m = _month_step(y, m, 1)
    while True:
        usual = usual_close(close_day, y, m)
        close_on = actual_close(close_day, closes, y, m)
        close = datetime.combine(close_on, time())
        computed = datetime.combine(computed_due(close_on, days_until_due), time())
        override = due_overrides.get(close_on)
        due = datetime.combine(override, time()) if override is not None else computed
        py, pm = _month_step(y, m, -1)
        start_on = actual_close(close_day, closes, py, pm)
        window_start = datetime.combine(start_on, time())
        if due >= end and (through is None or start_on >= through):
            return
        yield {
            "window_start": window_start,
            "close": close,
            "due": due,
            "computed_due": computed,
            "due_overridden": override is not None,
            "usual_close": datetime.combine(usual, time()),
            "close_overridden": close_on != usual,
            "start_overridden": start_on != usual_close(close_day, py, pm),
        }
        y, m = _month_step(y, m, 1)


def statement_due_date(card: Account, day: date, *,
                       due_overrides: Mapping[date, date], closes: Closes) -> Optional[datetime]:
    """Due date of the card's statement whose cycle contains calendar day ``day``.

    ``None`` for a card without cycle settings. ``due_overrides`` and ``closes``
    as for ``iter_cycles_from``.
    """
    # end=datetime.min stops the walk right after the cycle containing ``day``.
    cycle = next(iter_cycles_from(card, day, datetime.min, through=day,
                                  due_overrides=due_overrides, closes=closes), None)
    return cycle["due"] if cycle else None


def due_in_order(card: Account, close: date, due_overrides: Mapping[date, date], *,
                 closes: Closes) -> bool:
    """Whether the due of the statement closing on ``close`` keeps the order.

    Under ``due_overrides`` its due (the override, else the computed one) is
    after its close and strictly between the dues of the statements before
    and after it (each the override, else the computed due). Strictly
    increasing dues keep the walk's stop, ``settle_projected``'s
    first-cycle-due-on-or-after rule and the overdue carry correct. False when
    ``close`` is not a close of the card (an actual close, under ``closes``).
    """
    if statement_close(card, close, closes=closes) != close:
        return False
    # The previous close is this cycle's window start (a close of the card).
    previous = next(iter_cycles_from(card, close, datetime.min, through=close,
                                     due_overrides={}, closes=closes))["window_start"].date()
    following = statement_close(card, close + timedelta(days=1), closes=closes)
    cycles = list(iter_cycles_from(card, previous, datetime.min, through=following,
                                   due_overrides=due_overrides, closes=closes))
    by_close = {c["close"].date(): c["due"].date() for c in cycles}
    due = by_close[close]
    return close < due and by_close[previous] < due < by_close[following]


def due_override_conflicts(card: Account, due_overrides: Mapping[date, date], *,
                           closes: Closes) -> List[date]:
    """The closes in ``due_overrides`` whose due is out of order (``due_in_order``)
    under ``card``'s cycle settings and ``closes``, oldest first. Every pair of
    neighbouring statements with an override between them is checked."""
    return [close for close in sorted(due_overrides)
            if not due_in_order(card, close, due_overrides, closes=closes)]


def allocate_payments(balances: List[Decimal], payments: List[Decimal]) -> List[Decimal]:
    """What each statement still owes after the payments, oldest statement first.

    ``balances`` are statement balances in close order; ``payments`` in date order.
    Each payment is consumed exactly once: it pays down the oldest statement with
    something outstanding and spills any excess into the next one. Payments left
    over after the last statement are a credit on the card and pay nothing here.

    A statement with a negative balance (refunds exceeding charges) owes nothing,
    and its net credit is consumed exactly like a payment: oldest outstanding
    statement first, any excess carrying forward. Payments and credits form one
    pool spent oldest-statement-first, so their order does not change the result.
    """
    remaining = [max(b, Decimal("0")) for b in balances]
    credits = [-b for b in balances if b < 0]
    i = 0
    for amount in [*payments, *credits]:
        left = amount
        while left > 0 and i < len(remaining):
            paid = min(left, remaining[i])
            remaining[i] -= paid
            left -= paid
            if remaining[i] == 0:
                i += 1
    return remaining


def unspent_pool(balances: List[Decimal], payments: List[Decimal],
                 remaining: List[Decimal]) -> Decimal:
    """What ``allocate_payments`` left of its pool: payments and net credits it
    did not spend because no statement was left owing anything."""
    pool = sum(payments, Decimal("0")) + sum((-b for b in balances if b < 0), Decimal("0"))
    spent = sum((max(b, Decimal("0")) for b in balances), Decimal("0")) - sum(
        remaining, Decimal("0"))
    return pool - spent


def settle_projected(cycles: List[dict], owed: List[Decimal], pool: Decimal,
                     projected: list,
                     recurring: Sequence[Tuple[datetime, Decimal]] = ()) -> List[Decimal]:
    """Apply projected line items on top of the settled recorded ledger.

    ``owed`` is what each cycle still owes after ``allocate_payments`` ran over
    the recorded rows alone, and ``pool`` what that left unspent. Projected rows
    never reopen that settlement, so they cannot change what a recorded payment
    or credit already paid:

    - a projected charge adds to the cycle containing it;
    - the unspent recorded pool then pays outstanding cycles oldest first;
    - a projected credit (an income scheduled on the card) pays, in date order,
      the oldest outstanding statement due on or after its date. It never
      reaches a statement already due before it was credited, so one dated
      after a window cannot change a payable inside it;
    - last, each recurring transfer occurrence into the card (``recurring``,
      ``(date, amount)``, STU-249) pays, in date order, oldest statement first,
      the outstanding statements due on or after its date, exactly as a
      projected credit does; what it leaves is a payment that pays nothing here.
    """
    owed = list(owed)

    def spend(amount: Decimal, i: int) -> None:
        while amount > 0 and i < len(owed):
            paid = min(amount, owed[i])
            owed[i] -= paid
            amount -= paid
            i += 1

    credits = []
    for row in projected:
        day = row.transaction_date.date()
        amount = Decimal(str(row.amount))
        if row.transaction_type == TransactionType.CREDIT:
            credits.append((day, amount))
            continue
        if row.transaction_type != TransactionType.DEBIT:
            continue
        for i, cycle in enumerate(cycles):
            if cycle["window_start"].date() < day <= cycle["close"].date():
                owed[i] += amount
                break
    spend(pool, 0)
    for day, amount in sorted(credits, key=lambda c: c[0]):
        first = next((i for i, c in enumerate(cycles) if c["due"].date() >= day), len(cycles))
        spend(amount, first)
    for when, amount in sorted(recurring, key=lambda r: r[0].date()):
        day = when.date()
        first = next((i for i, c in enumerate(cycles) if c["due"].date() >= day), len(cycles))
        spend(amount, first)
    return owed


def payment_received(row, card_currency=None, fx=None) -> Optional[Decimal]:
    """What a payment into a card gives it, in the card's currency, or None.

    The stored figure (``transfer_sides``: ``received_amount``, else
    ``amount``), except for an unposted payment from another currency (its
    ``currency`` is the source account's, by rule) with no ``received_amount``
    yet (STU-303): its ``amount`` estimated at the stored rate of ``fx`` into
    ``card_currency``, as ``forecast._transfer_event`` estimates a pending
    cross-currency transfer's inbound leg, or None when no rate is stored
    (unconverted: it pays nothing). A posted cross-currency payment always has
    a ``received_amount`` (``routers.transactions._received_amount``), so
    posted payments always net by their stored figure. Without
    ``card_currency`` and ``fx`` nothing is estimated.
    """
    received = transfer_sides(row)[1]
    if (card_currency is None or fx is None or getattr(row, "is_posted", True)
            or getattr(row, "received_amount", None) is not None):
        return received
    sent_in = getattr(getattr(row, "currency", None), "value", getattr(row, "currency", None))
    card_currency = getattr(card_currency, "value", card_currency)
    if sent_in is None or sent_in == card_currency:
        return received
    from app.services.fx import convert

    rate = fx.rate(sent_in, card_currency)
    if rate is None:
        return None
    return convert(Decimal(str(row.amount)), rate.rate)


def _split_card_rows(card_id: int, rows: list, unbilled_ids: frozenset = frozenset(),
                     keep_source: bool = False, payment_sources: bool = False,
                     currency=None, fx=None) -> Tuple[list, List[tuple]]:
    """Separate a card's rows into statement line items and payments into the card.

    Only a transfer's ``transfer_*`` fields are meaningful (a row edited from a
    transfer into a debit may keep stale ones). A transfer into the card is a
    payment; a transfer out of it is a charge of its amount plus fee.

    A transfer from a card in ``unbilled_ids`` (no cycle settings) is not a
    payment: no statement of that card bills it, so no cash ever leaves for it
    (the forecast treats it as moving no cash, see ``forecast._transfer_event``),
    and netting it would make the debt it moved disappear.

    With ``keep_source`` a cash advance's line keeps its row as ``source``.
    With ``payment_sources`` each payment is ``(date, amount, paying account id, row)``.

    A payment's amount is what the card received (``payment_received``): with
    the card's ``currency`` and the stored rates ``fx`` a planned payment from
    another currency is estimated into the card's, and one with no stored rate
    is left out (it pays nothing).
    """
    lines: list = []
    payments: List[Tuple[datetime, Decimal]] = []
    for row in rows:
        if row.transaction_type == TransactionType.TRANSFER:
            amount = Decimal(str(row.amount))
            if getattr(row, "transfer_to_account_id", None) == card_id:
                source = getattr(row, "transfer_from_account_id", None) or row.account_id
                # What the card received, in its own currency (STU-303).
                received = payment_received(row, currency, fx)
                if received is not None and source not in unbilled_ids:
                    payments.append((row.transaction_date, received, source, row)
                                    if payment_sources else (row.transaction_date, received))
            elif (getattr(row, "transfer_from_account_id", None) or row.account_id) == card_id:
                fee = Decimal(str(getattr(row, "transfer_fee", None) or 0))
                extra = {"source": row} if keep_source else {}
                lines.append(SimpleNamespace(
                    transaction_date=row.transaction_date,
                    is_posted=getattr(row, "is_posted", True),
                    posting_date=getattr(row, "posting_date", None),
                    amount=amount + fee,
                    transaction_type=TransactionType.DEBIT,
                    **extra,
                ))
            continue
        lines.append(row)
    payments.sort(key=lambda p: p[0].date())
    return lines, payments


def _row_amount(row) -> Decimal:
    return Decimal(str(row.amount))


def normalise_lines(db: Optional[Session], card: Account, lines: list, fx=None):
    """A card's line items in the card's currency (STU-236, plan D5).

    Returns ``(kept, amount_of, estimates, unconverted)``. A pending debit or
    credit whose face (``pending_face``) is in another currency is estimated
    at the stored rate (``fx``, offline when None); one with no stored rate is
    left out of ``kept`` (so out of every balance) and listed in
    ``unconverted`` as ``(line, face, face currency)``. Every other line keeps
    its stored ``amount``, read in the card's currency (posted rows are actual
    figures; a cash advance is the card's own). ``amount_of(line)`` is the
    figure to use, and ``estimates`` maps ``id(line)`` to
    ``{original_amount, original_currency, rate}`` for an estimated line.
    Lines keep their identity, so callers can still key on them.
    """
    from app.services.fx import FxRates, convert

    card_currency = getattr(card.currency, "value", card.currency)
    amounts: dict = {}
    estimates: dict = {}
    kept: list = []
    unconverted: list = []
    rates = fx
    for line in lines:
        estimate = getattr(line, "estimate", None)
        if estimate is not None:
            estimates[id(line)] = estimate
        if (isinstance(line, Transaction) and not line.is_posted
                and line.transaction_type in (TransactionType.DEBIT, TransactionType.CREDIT)):
            face, currency = pending_face(line)
            currency = getattr(currency, "value", currency)
            if currency is not None and currency != card_currency and face is not None:
                if rates is None:
                    rates = FxRates.offline(db)
                rate = rates.rate(currency, card_currency)
                if rate is None:
                    unconverted.append((line, face, currency))
                    continue
                amounts[id(line)] = convert(face, rate.rate)
                estimates[id(line)] = {"original_amount": face, "original_currency": currency,
                                       "rate": rate}
        kept.append(line)

    def amount_of(row) -> Decimal:
        figure = amounts.get(id(row))
        return figure if figure is not None else _row_amount(row)

    return kept, amount_of, estimates, unconverted


def statement_estimate(lines: list, estimates: dict) -> Optional[dict]:
    """A statement's estimate label from its estimated lines, or None.

    ``rates`` keeps every contributing rate (one per currency pair), so each
    pair can be reported and the label's freshness is that of all of them.
    ``original_amount`` is the sum of the estimated lines' faces when they
    share one currency (a credit line's face subtracted, as a refund lowers
    the balance), with that conversion's ``rate``. Lines in several
    currencies have no single original figure or rate: the label then
    carries no ``original_*`` or ``rate`` keys at all, only ``rates`` (the
    statement is still an estimate).
    """
    estimated = [line for line in lines if id(line) in estimates]
    if not estimated:
        return None
    found = [estimates[id(line)] for line in estimated]
    rates = list({(e["rate"].base, e["rate"].quote): e["rate"] for e in found}.values())
    currencies = {e["original_currency"] for e in found}
    if len(currencies) != 1:
        return {"rates": rates}
    original = sum((-e["original_amount"]
                    if getattr(line, "transaction_type", None) == TransactionType.CREDIT
                    else e["original_amount"] for line, e in zip(estimated, found)),
                   Decimal("0"))
    return {"original_amount": original,
            "original_currency": currencies.pop(), "rate": found[0]["rate"], "rates": rates}


def statement_day(row, today: date) -> date:
    """The calendar day that places a line item on a statement, read on ``today``.

    - A posted row is billed on the later of its own day and the Manila day of
      its ``posting_date`` (``manila_day``): a charge the bank posts after the
      close is on the next statement. It never bills before it happened, so
      an earlier ``posting_date`` is ignored; with none, its own day.
    - An unposted row is billed on the later of its own day and ``today``: it
      has not reached any statement that has already closed, so it sits on the
      cycle open on ``today``, exactly where posting it today would put it.
      A stale ``posting_date`` on it is ignored.
    - A row without ``is_posted`` (a projected line, a ``settles_as_recorded``
      month) counts as posted with no ``posting_date``: its own day.
    """
    own = row.transaction_date.date()
    if not getattr(row, "is_posted", True):
        return max(own, today)
    posted = getattr(row, "posting_date", None)
    return max(own, manila_day(posted)) if posted is not None else own


def on_statement(row, cycle: Mapping, today: date) -> bool:
    """Whether line item ``row`` is on the statement of ``cycle`` (an
    ``iter_cycles_from`` cycle): its ``statement_day`` is in the cycle's
    calendar days ``(window_start, close]``."""
    return (cycle["window_start"].date() < statement_day(row, today)
            <= cycle["close"].date())


def statement_balance(transactions: List[Transaction], window_start: datetime, close: datetime,
                      amount_of=_row_amount, *, today: date) -> Decimal:
    """Sum a card's charges over the calendar days ``(window_start, close]``.

    Days, not instants: ``close`` is midnight of the closing day, but a charge at
    any time ON that day belongs to this statement, and one at any time on the
    previous closing day belongs to the previous statement. A row's day is its
    ``statement_day`` on ``today``; ``today`` is required, so no caller can
    forget it.

    This is the LINE-ITEM balance: purchases add to what's owed, refunds subtract.
    Transfers are not line items -- a card payment (a transfer into the card) is
    netted against statements by ``allocate_payments`` instead.
    """
    first_excluded, last_included = window_start.date(), close.date()
    total = Decimal("0")
    for txn in transactions:
        if not (first_excluded < statement_day(txn, today) <= last_included):
            continue
        if txn.transaction_type == TransactionType.DEBIT:
            total += amount_of(txn)
        elif txn.transaction_type == TransactionType.CREDIT:
            total -= amount_of(txn)
    return total



def place_days(days: Sequence[date], cycles: Sequence[Mapping]) -> List[Optional[int]]:
    """The index in ``cycles`` of the statement holding each of ``days``, or None.

    ``cycles`` are consecutive ``iter_cycles_from`` cycles, oldest first, so
    each one's ``window_start`` is the close before it and their windows
    ``(window_start, close]`` tile the calendar from the first window start
    to the last close. A day is placed by bisecting the closes: O(log n) per
    day, the same answer as testing ``on_statement`` against every cycle. A
    day outside every window is None.
    """
    if not cycles:
        return [None] * len(days)
    closes = [c["close"].date() for c in cycles]
    first_excluded = cycles[0]["window_start"].date()
    out: List[Optional[int]] = []
    for day in days:
        i = bisect_left(closes, day)
        out.append(i if i < len(closes) and day > first_excluded else None)
    return out


def cycle_balances(rows: Sequence, placed: Sequence[Optional[int]], count: int,
                   amount_of=_row_amount) -> List[Decimal]:
    """Each cycle's line-item balance from rows already placed (``place_days``).

    ``placed[k]`` is the cycle index of ``rows[k]`` (None: on no cycle). A
    debit adds ``amount_of(row)``, a credit subtracts it and any other type
    is not a line item, exactly as ``statement_balance`` sums one window, so
    ``cycle_balances(...)[i]`` equals ``statement_balance`` over cycle ``i``,
    computed in one pass over the rows instead of one pass per cycle.
    """
    balances = [Decimal("0")] * count
    for row, i in zip(rows, placed):
        if i is None:
            continue
        if row.transaction_type == TransactionType.DEBIT:
            balances[i] += amount_of(row)
        elif row.transaction_type == TransactionType.CREDIT:
            balances[i] -= amount_of(row)
    return balances


def summarise_cycles(cycles: Sequence[Mapping], balances: Sequence[Decimal],
                     payments: Sequence[Tuple[datetime, Decimal]],
                     has_unconverted: Sequence[bool], today: date) -> List[dict]:
    """The figures of each statement, without its lines (``statement_summaries``).

    ``cycles`` are a card's consecutive cycles, oldest first, starting with the
    one holding its earliest line item; ``balances`` their line-item balances
    (``cycle_balances``); ``payments`` every payment into the card as
    ``(date, amount)`` in date order (``_split_card_rows``); ``has_unconverted``
    whether a line on each cycle was left out for want of a rate. Every figure
    is computed from these alone, in one pass:

    - ``owed``: ``allocate_payments`` over the balances;
    - ``outstanding``: every line on or before the close (the balances so far,
      since the first cycle holds the earliest line) less every payment dated
      on or before the close; ``paid_since_close``: every payment after it;
    - ``clear_through``: ``owed`` summed so far; ``incomplete``: whether this
      or an earlier cycle has an unconverted line;
    - ``status``: "paid" (nothing owed), "overdue" (owed, due before
      ``today``) or "open".

    So a caller holding per-cycle balances from elsewhere (stored statements)
    gets the same figures without the rows.
    """
    owed = allocate_payments(list(balances), [amount for _, amount in payments])
    pay_days = [when.date() for when, _ in payments]
    paid_before = [Decimal("0")]
    for _, amount in payments:
        paid_before.append(paid_before[-1] + amount)
    paid_after = [Decimal("0")] * (len(payments) + 1)
    for k in range(len(payments) - 1, -1, -1):
        paid_after[k] = paid_after[k + 1] + payments[k][1]
    out = []
    charged = Decimal("0")
    clear_through = Decimal("0")
    incomplete = False
    for cycle, balance, left, unconverted in zip(cycles, balances, owed, has_unconverted):
        last_included = cycle["close"].date()
        charged += balance
        k = bisect_right(pay_days, last_included)
        clear_through += left
        incomplete = incomplete or unconverted
        if left <= 0:
            status = "paid"
        elif cycle["due"].date() < today:
            status = "overdue"
        else:
            status = "open"
        out.append({
            "close": cycle["close"],
            "due": cycle["due"],
            "computed_due": cycle["computed_due"],
            "due_overridden": cycle["due_overridden"],
            "balance": balance,
            "owed": left,
            "status": status,
            "outstanding": charged - paid_before[k],
            "paid_since_close": paid_after[k],
            "clear_through": clear_through,
            "incomplete": incomplete,
        })
    return out


def build_statement_payables(
    cards: List[Account],
    transactions_by_card: dict,
    start: datetime,
    end: datetime,
    unbilled_sources: frozenset = frozenset(),
    projected_by_card: Optional[dict] = None,
    normalise=None,
    due_overrides_by_card: Optional[Mapping[int, Mapping[date, date]]] = None,
    stored_by_card: Optional[Mapping[int, StoredCycles]] = None,
    recurring_by_card: Optional[Mapping[int, Sequence[tuple]]] = None,
    fx=None,
    closes_by_card: Optional[Mapping[int, Closes]] = None,
) -> List[dict]:
    """Pure core: turn cards + their transactions into dated payable events.

    ``closes_by_card`` is ``load_close_overrides``' result: each card's cycles
    close on its actual closes (none moved by default).

    ``fx`` (stored rates) puts a planned payment from another currency into
    the card's (``payment_received``); without it payments net as stored.

    ``recurring_by_card`` holds each card's recurring transfer occurrences into
    it (STU-249) as ``(date, amount in the card's currency, source account id)``:
    the occurrences the caller projects as cash, up to ``end``. They are netted
    last (``settle_projected``), so like a projected credit an occurrence only
    pays statements due on or after its date. One from a source in the unbilled
    set below is ignored, as such a posted payment is.

    ``stored_by_card`` holds a card's stored closed statements (``StoredCycles``,
    STU-601): its rows then need only the payments and the line items placed
    after ``through``, and each stored cycle's balance is added to what those
    rows put on it. The events are the same as from every row. Such a card's
    cycles close on the stored ``closes`` and are due on the stored ``dues``,
    not ``closes_by_card``'s and ``due_overrides_by_card``'s.

    ``due_overrides_by_card`` is ``load_due_overrides``'s result: each
    statement with a printed due is payable on it (none by default).

    ``normalise(card, lines)`` (``normalise_lines``) puts each card's line
    items in the card's currency; by default every stored amount is used as
    it is. A payable whose cycle holds an estimated line carries
    ``line_estimate`` (``statement_estimate``); the key is absent otherwise.

    ``transactions_by_card`` holds every row touching each card: its own charges
    and refunds, transfers out of it (cash advances, billed as charges) and
    transfers into it (payments; one from a card without cycle settings is
    ignored, see ``_split_card_rows``). Such a source is any card in ``cards``
    without cycle settings, plus the ids in ``unbilled_sources``: the caller
    names those from the source account itself, so a card outside ``cards``
    (an inactive one) counts too. ``_card_rows`` names only cards the caller
    can view: one they can't view counts as billed.

    ``projected_by_card`` holds line items that have no transaction yet (budget
    entries scheduled on the card), which the caller projects only up to ``end``.
    The recorded ledger is settled first: every cycle from the card's first line
    item onward is balanced from recorded rows alone and the payments are
    allocated across them (see ``allocate_payments``). Projected rows are applied
    to that result (see ``settle_projected``), so they never change what a
    recorded payment or credit did for an earlier statement. A cycle still owing
    something and due in ``[start, end)`` becomes a payable for the remainder.

    A projected line carrying ``settles_as_recorded`` (a reviewed card
    installment's month dated on or before ``start``'s day, STU-343 Plan B, see
    ``forecast._card_entry_charges``) is moved into the recorded lines first:
    it is balanced and paid with them, exactly as the row any recorder writes
    for that day would be, so recording it moves no payable. The set depends
    on ``start`` alone, so the invariant below still holds.

    The allocation runs over every cycle up to the one holding the card's last
    line item, even when that cycle is due on or after ``end``: a net-credit cycle
    beyond the window still pays older statements. Only the emitted events are
    limited to the window. So, given the same recorded rows, a payable inside a
    window is the same for any longer window with the same start, whatever
    projected rows the longer window adds: a projected charge dated on or after
    ``end`` lands in a cycle due after ``end`` and only draws on what the earlier
    cycles left of the pool, and a projected credit dated on or after ``end`` only
    pays statements due on or after its date.

    Line items are placed by their ``statement_day`` on ``start``'s day, which
    never reads ``end``, so the invariant above holds for unposted rows too.
    What does move with ``start`` is membership: an unposted row leaves a
    statement the day after it closes (it rolls to the open one), and returns
    if it is later posted with a ``posting_date`` before that close.

    A cycle still owing something whose due date is before ``start`` is overdue:
    like an overdue unposted transaction, it is emitted dated ``start`` with
    ``overdue`` True and its due date as ``original_date``.

    Returns timeline events shaped like the ones ``build_timeline`` /
    ``route_accounts`` already consume (negative amount = outflow).
    """
    events: List[dict] = []
    today = start.date()
    unbilled_ids = unbilled_sources | frozenset(
        c.id for c in cards if resolve_cycle_fields(c) is None)
    for card in cards:
        lines, payments = _split_card_rows(
            card.id, transactions_by_card.get(card.id, []), unbilled_ids,
            currency=getattr(card, "currency", None), fx=fx)
        stored = (stored_by_card or {}).get(card.id)
        known: Dict[int, date] = {}
        filled: List[date] = []
        if stored is not None:
            # Only the line items placed after the stored statements are replayed.
            placed_lines = [(row, statement_day(row, today)) for row in lines]
            lines = [row for row, day in placed_lines if day > stored.through]
            known = {id(row): day for row, day in placed_lines if day > stored.through}
            filled = stored.filled()
            payments = sorted(payments, key=lambda p: p[0].date())
        projected = (projected_by_card or {}).get(card.id, [])
        lines = [*lines, *(row for row in projected
                           if getattr(row, "settles_as_recorded", False))]
        projected = [row for row in projected
                     if not getattr(row, "settles_as_recorded", False)]
        amount_of, estimates = _row_amount, {}
        if normalise is not None:
            lines, amount_of, estimates, _ = normalise(card, lines)
            estimates = {**estimates, **{id(row): row.estimate for row in projected
                                         if getattr(row, "estimate", None) is not None}}
        if not lines and not projected and not filled:
            continue  # no charges -> nothing owed, whatever was paid in
        # Calendar dates: rows may mix naive and aware datetimes. Each row's
        # statement day is read once and placed once (``place_days``).
        every = [*lines, *projected]
        days = [known[id(row)] if id(row) in known else statement_day(row, today)
                for row in every]
        # A stored cycle with line items stands in for them by its close: it
        # starts and ends the walk on the same cycle as any of its lines would.
        bounds = [*days, *filled]
        cycles = list(iter_cycles_from(
            card, min(bounds), end, through=max(bounds),
            due_overrides=(stored.dues if stored is not None
                           else (due_overrides_by_card or {}).get(card.id, {})),
            closes=(stored.closes if stored is not None
                    else (closes_by_card or {}).get(card.id, {}))))
        placed = place_days(days, cycles)
        recorded = cycle_balances(lines, placed[:len(lines)], len(cycles), amount_of)
        if stored is not None:
            recorded = stored.add(cycles, recorded, 0)
        paid_in = [amount for _, amount in payments]
        settled = allocate_payments(recorded, paid_in)
        recurring = [(when, amount) for when, amount, source
                     in (recurring_by_card or {}).get(card.id, ())
                     if source not in unbilled_ids]
        remaining = settle_projected(
            cycles, settled, unspent_pool(recorded, paid_in, settled), projected, recurring)
        balances = cycle_balances(every, placed, len(cycles), amount_of)
        if stored is not None:
            balances = stored.add(cycles, balances, 0)
        on_cycle: List[list] = [[] for _ in cycles]
        if estimates:
            for row, i in zip(every, placed):
                if i is not None:
                    on_cycle[i].append(row)
        for i, (cycle, balance, owed) in enumerate(zip(cycles, balances, remaining)):
            if owed <= 0 or cycle["due"] >= end:
                continue  # nothing owed, or due after the window
            overdue = {}
            if cycle["due"] < start:
                overdue = {"overdue": True, "original_date": cycle["due"]}
            labels = {}
            if estimates:
                estimate = statement_estimate(on_cycle[i], estimates)
                if estimate is not None:
                    labels = {"line_estimate": estimate}
            events.append({
                "date": start if overdue else cycle["due"],
                "name": f"{card.name} statement",
                "amount": -owed,
                "type": "expense",
                "source": "statement",
                "source_id": card.id,
                "funding_account_id": card.payment_account_id,
                "overflow_account_id": card.payment_overflow_account_id,
                "statement_close": cycle["close"],
                "statement_balance": balance,
                **overdue,
                **labels,
            })
    return events


def _card_rows(db: Session, card_ids: List[int], viewable_ids: Iterable[int],
               lines_after: Optional[date] = None):
    """Every row touching each card (whoever entered it) and the unbilled payment sources.

    ``viewable_ids`` are the accounts the caller can view: a source card outside
    them counts as billed whatever its cycle settings, so its payment always
    nets the statement and those hidden settings change nothing the caller is
    shown (as ``collect_events`` treats it). For a user with no shares every
    source card is their own, so nothing changes.

    With ``lines_after`` (STU-601) only the rows that can be a line item placed
    after that day are read, plus every payment into the cards: a superset
    (an unposted row, or a posted one whose own day or posting day may be
    later), which the reader narrows by ``statement_day``. Every other line
    item is in the stored statements (``statements_store``).
    """
    touches_line = or_(
        Transaction.account_id.in_(card_ids),
        and_(Transaction.transaction_type == TransactionType.TRANSFER,
             Transaction.transfer_from_account_id.in_(card_ids)),
    )
    payment_in = and_(Transaction.transaction_type == TransactionType.TRANSFER,
                      Transaction.transfer_to_account_id.in_(card_ids))
    if lines_after is not None:
        after = datetime.combine(lines_after, time())
        touches_line = and_(touches_line, or_(
            Transaction.is_posted.isnot(True),
            Transaction.transaction_date >= after + timedelta(days=1),
            # A posting instant's Manila day can be a day past its UTC day.
            Transaction.posting_date >= after - timedelta(days=1),
        ))
    txns = db.query(Transaction).filter(or_(touches_line, payment_in)).all()
    by_card: dict = {cid: [] for cid in card_ids}
    for txn in txns:
        touched = {txn.account_id}
        if txn.transaction_type == TransactionType.TRANSFER:
            touched |= {txn.transfer_to_account_id, txn.transfer_from_account_id}
        for cid in touched & set(card_ids):
            by_card[cid].append(txn)

    # Whether a payment's source card is billed is a fact about that account, not
    # about this view: it is loaded by id, outside the card scope above, so a
    # payment from an out-of-scope or inactive card without cycle settings
    # still does not net the statement it was paid into.
    viewable = set(viewable_ids)
    source_ids = {
        txn.transfer_from_account_id or txn.account_id
        for txn in txns
        if txn.transaction_type == TransactionType.TRANSFER
        and txn.transfer_to_account_id in card_ids
    } & viewable
    unbilled_sources = frozenset()
    if source_ids:
        unbilled_sources = frozenset(
            a.id for a in db.query(Account).filter(Account.id.in_(source_ids))
            if a.account_type == AccountType.CREDIT and resolve_cycle_fields(a) is None
        )
    return by_card, unbilled_sources


def _cycles_of(db: Optional[Session], card: Account, today: datetime,
               viewable_ids: Iterable[int], fx, card_rows,
               due_overrides: Optional[Mapping[date, date]], *, with_lines: bool,
               stored: Optional[StoredCycles] = None, with_counts: bool = False,
               closes: Optional[Closes] = None) -> List[dict]:
    """The single pass behind ``statement_summaries`` and ``statement_history``.

    Every line is read once: its ``statement_day`` is computed once and it is
    placed on its cycle by bisecting the closes (``place_days``), so the work
    is O(rows log cycles + cycles), not O(rows x cycles). Each cycle's figures
    come from ``summarise_cycles``; with ``with_lines`` each also carries its
    ``lines`` and ``unconverted`` (see ``statement_history``).

    With ``stored`` (figures only) the lines placed on or before
    ``stored.through`` are taken from the stored statements instead of the
    rows, and only the later ones are replayed: the same figures, with
    ``card_rows`` needing only those rows and the payments
    (``statements_store.read_card_rows``). With ``with_counts`` each statement
    also carries ``window_start`` and ``line_count`` (its line items).
    ``closes`` is the card's moved closes, read for this card when None; with
    ``stored`` its ``closes`` and ``dues`` are used instead of ``closes`` and
    ``due_overrides`` (``StoredCycles``).
    """
    assert not (with_lines and stored is not None), "stored statements carry no lines"
    if resolve_cycle_fields(card) is None:
        return []
    by_card, unbilled_sources = (card_rows if card_rows is not None
                                 else _card_rows(db, [card.id], viewable_ids))
    rows = by_card.get(card.id, [])
    if fx is None and db is not None:
        from app.services.fx import FxRates

        fx = FxRates.offline(db)
    lines, payments = _split_card_rows(card.id, rows, unbilled_sources, keep_source=True,
                                       currency=getattr(card, "currency", None), fx=fx)
    lines, amount_of, estimates, unconverted = normalise_lines(db, card, lines, fx)
    day = today.date()
    line_days = [statement_day(row, day) for row in lines]
    filled: List[date] = []
    if stored is not None:
        kept = [(row, d) for row, d in zip(lines, line_days) if d > stored.through]
        lines, line_days = [row for row, _ in kept], [d for _, d in kept]
        filled = stored.filled()
        # summarise_cycles needs the payments in date order (``_split_card_rows``).
        payments = sorted(payments, key=lambda p: p[0].date())
    if not lines and not unconverted and not filled:
        return []
    unconverted_days = [statement_day(line, day) for line, _, _ in unconverted]
    # A stored cycle with line items stands in for them by its close: it
    # starts the walk on the same cycle as any of its lines would.
    days = [*line_days, *unconverted_days, *filled]
    last = max(max(days), day)
    if stored is not None:
        # The snapshot the stored balances were read under.
        closes, due_overrides = stored.closes, stored.dues
    elif closes is None:
        closes = load_close_overrides(db, [card.id])[card.id] if db is not None else {}
    if due_overrides is None:
        due_overrides = load_due_overrides(db, [card.id])[card.id]
    cycles = list(iter_cycles_from(card, min(days), datetime.min, through=last,
                                   due_overrides=due_overrides, closes=closes))
    line_at = place_days(line_days, cycles)
    unconverted_at = place_days(unconverted_days, cycles)
    has_unconverted = [False] * len(cycles)
    for i in unconverted_at:
        if i is not None:
            has_unconverted[i] = True
    balances = cycle_balances(lines, line_at, len(cycles), amount_of)
    if stored is not None:
        balances = stored.add(cycles, balances, 0)
    out = summarise_cycles(cycles, balances, payments, has_unconverted, day)
    if with_counts:
        counts = [0] * len(cycles)
        for i in line_at:
            if i is not None:
                counts[i] += 1
        if stored is not None:
            counts = stored.add(cycles, counts, 1)
        for statement, cycle, count in zip(out, cycles, counts):
            statement["window_start"] = cycle["window_start"]
            statement["line_count"] = count
    if not with_lines:
        return out
    on_cycle: List[list] = [[] for _ in cycles]
    for row, i in zip(lines, line_at):
        if i is not None:
            on_cycle[i].append(row)
    unconverted_on: List[list] = [[] for _ in cycles]
    for item, i in zip(unconverted, unconverted_at):
        if i is not None:
            unconverted_on[i].append(item)
    for statement, window, left_out in zip(out, on_cycle, unconverted_on):
        statement["lines"] = _line_items(window, amount_of, estimates)
        statement["unconverted"] = _unconverted_items(left_out)
    return out


def _line_items(window: list, amount_of, estimates: dict) -> List[dict]:
    """A statement's ``lines`` from the line items on it, by date."""
    return [{
        "date": row.transaction_date,
        "amount": (-amount_of(row)
                   if row.transaction_type == TransactionType.CREDIT
                   else amount_of(row)),
        "transaction": getattr(row, "source", row),
        **({"estimate": estimates[id(row)]} if id(row) in estimates else {}),
    } for row in sorted(window, key=lambda r: r.transaction_date)]


def _unconverted_items(left_out: list) -> List[dict]:
    """A statement's ``unconverted`` from its ``(line, face, currency)`` triples, by date."""
    return [{
        "date": line.transaction_date,
        "original_amount": (-face if line.transaction_type == TransactionType.CREDIT
                            else face),
        "original_currency": currency,
        "transaction": line,
    } for line, face, currency in sorted(left_out, key=lambda u: u[0].transaction_date)]


def open_cycle_summary(db: Session, card: Account, today: datetime,
                       viewable_ids: Iterable[int], fx=None) -> Optional[dict]:
    """The cycle open on ``today`` as a statement with no line items (balance 0),
    in ``statement_summaries(..., with_counts=True)``'s shape, with the payments
    into the card counted as there. For a card with no line item at all, where
    ``statement_summaries`` lists nothing; None when the card has no cycle."""
    if resolve_cycle_fields(card) is None:
        return None
    if fx is None:
        from app.services.fx import FxRates

        fx = FxRates.offline(db)
    by_card, unbilled = _card_rows(db, [card.id], viewable_ids)
    _, payments = _split_card_rows(card.id, by_card.get(card.id, []), unbilled,
                                   currency=getattr(card, "currency", None), fx=fx)
    payments = sorted(payments, key=lambda p: p[0].date())
    day = today.date()
    cycle = next(iter_cycles_from(card, day, datetime.min, through=day,
                                  due_overrides=load_due_overrides(db, [card.id])[card.id],
                                  closes=load_close_overrides(db, [card.id])[card.id]))
    statement = summarise_cycles([cycle], [Decimal("0")], payments, [False], day)[0]
    statement["window_start"] = cycle["window_start"]
    statement["line_count"] = 0
    return statement


def statement_summaries(db: Optional[Session], card: Account, today: datetime,
                        viewable_ids: Iterable[int], fx=None, card_rows=None,
                        due_overrides: Optional[Mapping[date, date]] = None,
                        stored: Optional[StoredCycles] = None, *,
                        with_counts: bool = False,
                        closes: Optional[Closes] = None) -> List[dict]:
    """The card's recorded statements without their lines, oldest first.

    Exactly ``statement_history`` (same arguments, same statements, same
    figures) less each statement's ``lines`` and ``unconverted``: every
    statement is ``{close, due, computed_due, due_overridden, balance, owed,
    status, outstanding, paid_since_close, clear_through, incomplete}``. For
    the callers that need figures only (closed statements, statements due,
    amount due, the deactivation check); a statement's lines are
    ``statement_lines``. ``incomplete`` is True on the first statement with a
    line left out for want of a rate and every one after it, so "some
    statement has an unconverted line" is ``any(s["incomplete"] ...)``.

    Read from the stored closed statements (STU-601): with no ``card_rows``
    the card's rows and stored statements are read here
    (``statements_store.read_card_rows``, which falls back to every row when
    the store is off); a caller passing ``card_rows`` passes the matching
    ``stored`` (None: ``card_rows`` holds every row). ``with_counts`` and
    ``closes`` as for ``_cycles_of``.
    """
    if card_rows is None and db is not None and resolve_cycle_fields(card) is not None:
        from app.services import statements_store

        card_rows, stored_by_card = statements_store.read_card_rows(
            db, [card], viewable_ids, today.date())
        stored = stored_by_card.get(card.id)
    return _cycles_of(db, card, today, viewable_ids, fx, card_rows, due_overrides,
                      with_lines=False, stored=stored, with_counts=with_counts, closes=closes)


def statement_lines(db: Optional[Session], card: Account, close: date, today: datetime,
                    viewable_ids: Iterable[int], fx=None, card_rows=None,
                    closes: Optional[Closes] = None) -> Optional[dict]:
    """``{lines, unconverted}`` of the card's statement closing on ``close``, read on ``today``.

    The same two lists ``statement_history`` gives that statement (same
    shapes, same order), from the rows whose ``statement_day`` is in its
    window ``(window_start, close]``; only those rows are normalised. Both
    are empty for a close with nothing on it. None when the card has no
    cycle settings or ``close`` is not one of its closes. ``card_rows`` as
    for ``statement_history``. Due overrides change no line, so none is read;
    ``closes`` (the card's moved closes, read when None) place the window.
    """
    if resolve_cycle_fields(card) is None:
        return None
    if closes is None:
        closes = load_close_overrides(db, [card.id])[card.id] if db is not None else {}
    if statement_close(card, close, closes=closes) != close:
        return None
    cycle = next(iter_cycles_from(card, close, datetime.min, through=close, due_overrides={},
                                  closes=closes))
    first_excluded = cycle["window_start"].date()
    by_card, unbilled_sources = (card_rows if card_rows is not None
                                 else _card_rows(db, [card.id], viewable_ids))
    lines, _ = _split_card_rows(card.id, by_card.get(card.id, []), unbilled_sources,
                                keep_source=True)
    day = today.date()
    window = [row for row in lines if first_excluded < statement_day(row, day) <= close]
    kept, amount_of, estimates, unconverted = normalise_lines(db, card, window, fx)
    return {"lines": _line_items(kept, amount_of, estimates),
            "unconverted": _unconverted_items(unconverted)}


def statement_history(db: Session, card: Account, today: datetime,
                      viewable_ids: Iterable[int], fx=None, card_rows=None,
                      due_overrides: Optional[Mapping[date, date]] = None,
                      closes: Optional[Closes] = None) -> List[dict]:
    """The card's recorded statements, oldest first, through the cycle open on ``today``.

    Each is ``{close, due, balance, owed, status, lines}``: ``balance`` is the
    line-item balance, ``owed`` what is left of it after payments (allocated
    oldest statement first, as for payables), ``status`` "paid" (nothing owed),
    "overdue" (owed and due before ``today``) or "open", and ``lines`` the
    charges and refunds in its window as ``{date, amount, transaction}``
    (a refund negative; a cash advance its amount plus fee), each placed by
    its ``statement_day`` read on ``today``'s day, so the listed lines always
    sum to ``balance``. Recorded rows only: nothing is projected.
    ``viewable_ids`` are the caller's viewable accounts (see ``_card_rows``).

    Four more keys feed the minimum amount due (STU-343 Plan C, 2.5):
    ``outstanding`` is every line whose ``statement_day`` is on or before the
    close (debits less credits) less every payment dated on or before it;
    ``paid_since_close`` every payment dated after the close; ``clear_through`` the sum of
    ``owed`` over this statement and every one before it (what clears it,
    since payments settle oldest first); and ``incomplete`` whether this or
    an earlier statement left a line out for want of a rate. Posted and
    planned rows count alike, as for every other figure here.

    Lines are in the card's currency (``normalise_lines``, at the stored rates
    of ``fx``, offline when None): a line estimated from a foreign face carries
    ``estimate``, and one with no stored rate is left out of ``balance`` and
    ``owed`` and listed in its statement's ``unconverted`` as
    ``{date, original_amount, original_currency, transaction}``.

    ``card_rows`` is a ``_card_rows`` result already read for this card (and
    possibly others), so a caller walking many cards reads them once; None
    reads this card's own. ``due_overrides`` is the card's
    ``load_due_overrides`` entry, read for this card when None; each
    statement's ``due`` is its printed due when it has one, and it also
    carries ``computed_due`` and ``due_overridden`` (``iter_cycles_from``).
    ``closes`` is the card's moved closes, read for this card when None.
    """
    return _cycles_of(db, card, today, viewable_ids, fx, card_rows, due_overrides,
                      with_lines=True, closes=closes)


def card_payments(db: Session, card: Account, viewable_ids: Iterable[int], fx=None
                  ) -> List[Tuple[datetime, Decimal]]:
    """Every payment into the card, posted or planned, as ``(date, received amount)``
    in date order: the payments ``statement_history`` nets (one from a card
    without cycle settings is not a payment, see ``_split_card_rows``; a
    planned one from another currency is estimated, ``payment_received``)."""
    if fx is None:
        from app.services.fx import FxRates

        fx = FxRates.offline(db)
    by_card, unbilled_sources = _card_rows(db, [card.id], viewable_ids)
    return _split_card_rows(card.id, by_card.get(card.id, []), unbilled_sources,
                            currency=getattr(card, "currency", None), fx=fx)[1]


def get_statement_payables(
    db: Session,
    cards: List[Account],
    start: datetime,
    end: datetime,
    projected_charges: Optional[dict] = None,
    *,
    viewable_ids: Iterable[int],
    fx=None,
    recurring_payments: Optional[Mapping[int, Sequence[tuple]]] = None,
) -> List[dict]:
    """DB wrapper: build the statement payables of ``cards``.

    ``cards`` are the credit cards in the caller's projection scope (active
    accounts the caller holds a role on, see ``collect_events``); access is
    decided there, through ``app.core.access``.

    ``projected_charges`` is ``{card_id: [line items]}`` for charges that have no
    transaction yet (budget entries scheduled on a card); each is billed on the
    cycle containing its date, after the recorded rows are settled (see
    ``build_statement_payables``). ``viewable_ids`` are the caller's viewable
    accounts (see ``_card_rows``). Lines are normalised into each card's
    currency at the stored rates of ``fx`` (``normalise_lines``). Each card's
    printed dues (``load_due_overrides``) date its payables.

    ``recurring_payments`` is ``{card_id: [(date, amount, source id)]}``: the
    recurring transfer occurrences into each card the caller projects
    (``build_statement_payables``' ``recurring_by_card``). A source card the
    caller can view that has no cycle settings is unbilled, as for a payment
    row (``_card_rows``), so its occurrences net nothing.
    """
    cards = [c for c in cards if c.account_type == AccountType.CREDIT]
    if not cards:
        return []
    return statement_settler(db, cards, start, end, viewable_ids=viewable_ids, fx=fx,
                             recurring_payments=recurring_payments)(projected_charges)


def _without_received(row: Transaction) -> SimpleNamespace:
    """A copy of the row's columns with no ``received_amount``."""
    return SimpleNamespace(**{
        **{column.key: getattr(row, column.key) for column in Transaction.__table__.columns},
        "received_amount": None})


def statement_settler(
    db: Session, cards: List[Account], start: datetime, end: datetime, *,
    viewable_ids: Iterable[int], fx=None,
    recurring_payments: Optional[Mapping[int, Sequence[tuple]]] = None,
    hides_received: Optional[Callable[[Transaction], bool]] = None, catch_up: bool = True,
) -> Callable[[Optional[dict]], List[dict]]:
    """``get_statement_payables`` as a function of ``projected_charges`` alone: what it
    reads is read once, here, so the same statements can be settled with and without
    some charges (services/spending_forecast.py). ``cards`` are credit cards, one or
    more; the other arguments as there.

    A pending payment whose ``received_amount`` ``hides_received`` says the caller
    isn't shown is settled as one that has none. Without ``catch_up`` the stored
    statements are read as they are, and the cycles closed since are replayed."""
    viewable_ids = set(viewable_ids)

    # Rows are filtered by card id ALONE, not re-scoped by user: the card itself
    # is already in the caller's scope, and a statement must include every
    # charge on it and every payment into it, whoever entered it, including a
    # transfer from an account outside the caller's scope.
    # Closed statements come from the store (STU-601): only the later rows
    # and the payments are read (every row when the store is off).
    from app.services import statements_store

    (by_card, unbilled_sources), stored_by_card = statements_store.read_card_rows(
        db, cards, viewable_ids, start.date(), catch_up_first=catch_up)
    if hides_received is not None:
        by_card = {card_id: [
            _without_received(row) if (
                row.transaction_type == TransactionType.TRANSFER and not row.is_posted
                and row.received_amount is not None and hides_received(row)) else row
            for row in rows] for card_id, rows in by_card.items()}
    sources = {source for rows in (recurring_payments or {}).values()
               for _, _, source in rows} & viewable_ids
    if sources:
        unbilled_sources = unbilled_sources | frozenset(
            a.id for a in db.query(Account).filter(Account.id.in_(sources))
            if a.account_type == AccountType.CREDIT and resolve_cycle_fields(a) is None)
    if fx is None:
        from app.services.fx import FxRates

        fx = FxRates.offline(db)
    due_overrides = load_due_overrides(db, [c.id for c in cards])
    closes = load_close_overrides(db, [c.id for c in cards])
    return lambda projected_charges: build_statement_payables(
        cards, by_card, start, end, unbilled_sources, projected_by_card=projected_charges,
        normalise=lambda card, lines: normalise_lines(db, card, lines, fx),
        due_overrides_by_card=due_overrides, closes_by_card=closes,
        stored_by_card=stored_by_card, recurring_by_card=recurring_payments, fx=fx)
