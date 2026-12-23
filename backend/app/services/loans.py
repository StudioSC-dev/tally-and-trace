"""Loan accounts: payment splits, recorded payments and the schedule (computed on read).

A loan's balance is negative while money is owed (owed = -balance). A payment is
one TRANSFER from a funding account into the loan: ``amount`` is principal and
``transfer_fee`` is interest, so the ordinary transfer arithmetic takes
principal + interest from the funding account and reduces the owed amount by the
principal. ``loan_payment_kind`` marks it ``scheduled`` or ``prepayment``.

Two amortisation modes:

- ``fixed``: the bank's schedule. Payments left = ``loan_term_months`` minus the
  payments made. Each payment's split is the bank's figure, so upcoming rows
  carry no split. Prepayments are refused.
- ``reduce_term``: a prepayment shortens the term. Upcoming rows are an
  amortisation preview from the owed amount at the loan's rate and payment.

Payments made (``settle_posted``) are counted by amount: the due dates from
``loan_payments_made_offset`` on (the offset counts the due dates fully paid
before the loan was tracked here) each owe ``loan_payment_amount``, and the
posted scheduled payments pay them with their cash (principal + interest),
oldest open due date first, whatever each payment's date (as card statements
are settled oldest first). A due date is made once fully paid; a part payment
leaves the rest of that due date owed, so it stays the next due date (overdue
once past) until it is paid in full. Payments made = the offset + the due
dates made; the next due date is the earliest one not made.

Projection (``build_loan_payables``): each due date not yet made, while
payments are left, is a payable on the paying account (``payment_account_id``)
of what it still owes: ``loan_payment_amount`` (less any part payment), or for
``reduce_term`` that due date's amortisation-preview payment (so the last one
is only what is left). A loan with no paying account, no payment amount, no
first payment date or nothing owed has none. Payments left come from the
amortisation preview for ``reduce_term`` and from ``loan_term_months`` minus the
payments made for ``fixed``; a ``reduce_term`` loan that never repays at its
payment falls back to ``loan_term_months`` in the schedule and the projection
alike, and a loan with no term to fall back on is open-ended while money is
owed (no ``payments_left``).

Matching payments to due dates, in this order (``build_loan_payables``):

1. POSTED scheduled payments settle due dates as above (oldest open first), so
   a settled date is no longer projected.
2. One-off PLANNED payments cover what is left: every UNPOSTED transfer into
   the loan that is not a prepayment (a planned or partial scheduled payment,
   a plain transfer), whoever created it. Taken in date order, each pays the
   oldest open due date it can reach (``cover_planned``): a due date on or
   after ``PLANNED_LOOKBACK`` (31 days) before the payment's own date, so a
   catch-up a few days or weeks late pays the overdue due date, while one
   planned months ahead covers only the due dates around its date and the
   earlier ones stay projected (overdue at the window start once past).
3. Projected RECURRING occurrences (each occurrence of a recurring transfer
   entry into the loan) cover what is left after that, each from its OWN due
   date (``own_due_index``: the due date nearest its calendar date, a tie going
   to the earlier one, the first due date for one made before it), spilling any
   excess forward to the following due dates, never back to an earlier one.

A planned or recurring payment is itself a cash leg on its source account, so
its cash (amount + interest fee) is consumed once and only the covered part of
a payable is removed. Prepayments never cover one.

Forced dates (``services/payment_dates.py``): a due date's nominal date is its
identity, in settling, covering and ``loan_due_date``, since nothing above reads
a payment against anything else. Only ``build_loan_payables`` and
``build_schedule`` read the effective date, for what they show. A longer walk
adds due dates after the others, so it changes nothing about the ones before.

The result for a due date inside a window is the same for every window with
the same start: posted and planned payments are loaded whatever their date and
fill the due dates in order, so a longer window only adds due dates after the
others (each planned payment reaches every due date in a shorter window before
the ones a longer window adds, so what it leaves for the next payment inside
the shorter window is the same); a recurring occurrence never reaches a due date earlier than its own
and is at most half a month past it, and occurrences are projected
``COVER_HORIZON`` past the window end. (Recurring occurrences keep the
own-due-date rule for this reason: filled oldest first, an occurrence past a
short window's horizon would change an earlier due date in a longer window.)
"""
import logging
from calendar import monthrange
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Dict, Iterable, List, Optional, Tuple

from sqlalchemy.orm import Session

from app.core import locking
from app.core.context import context_of
from app.models.account import Account
from app.models.transaction import Transaction, TransactionType
from app.services.payment_dates import effective, extend, load_loan_overrides

SCHEDULED = "scheduled"
PREPAYMENT = "prepayment"
FIXED = "fixed"
REDUCE_TERM = "reduce_term"

_CENTS = Decimal("0.01")
_ZERO = Decimal("0")
# Upper bound on preview rows (50 years of monthly payments).
_MAX_ROWS = 600
# How far past a window's end recurring payments are projected to find covers:
# a payment belongs to its nearest due date, so it is never more than half a
# month after the due date it covers.
COVER_HORIZON = timedelta(days=31)
# How far before its own date a one-off planned payment may reach back to cover
# an open due date (one month at most; see ``cover_planned``).
PLANNED_LOOKBACK = timedelta(days=31)
logger = logging.getLogger(__name__)


class LoanError(ValueError):
    """A loan request that cannot be honoured (reported as a 400)."""


def _money(value) -> Decimal:
    return Decimal(str(value)).quantize(_CENTS, rounding=ROUND_HALF_UP)


def cents(value) -> Optional[Decimal]:
    """``value`` as a Decimal of whole cents; refused if non-finite or finer than a cent.

    None passes through. Every check, the persisted row and the balance
    arithmetic use this one normalised value.
    """
    if value is None:
        return None
    amount = Decimal(str(value))
    if not amount.is_finite():
        raise LoanError("Money values must be finite numbers")
    quantized = amount.quantize(_CENTS)
    if quantized != amount:
        raise LoanError("Money values can have at most 2 decimal places")
    return quantized


def default_amortization(loan_kind: Optional[str]) -> str:
    """Home loans shorten their term on prepayment by default; others follow the bank."""
    return REDUCE_TERM if loan_kind == "home" else FIXED


def loan_settlement(loan) -> str:
    """The wire value of ``auto_post_enabled``: an owner's or admin's to see."""
    return "autopay" if loan.auto_post_enabled else "manual"


def _number(value) -> Optional[Decimal]:
    return None if value is None else Decimal(str(value))


def due_terms(loan) -> dict:
    """What decides which of the loan's due dates are open (``opens_due_dates``).
    ``amortization_of`` carries ``loan_kind`` where no mode is stored."""
    return {"schedule": (loan.loan_first_payment_date, _number(loan.loan_payment_amount),
                         _number(loan.loan_annual_rate), loan.loan_term_months,
                         loan.loan_payments_made_offset or 0, amortization_of(loan)),
            "routed": loan.payment_account_id is not None,
            "owed": owed(loan),
            "active": bool(loan.is_active)}


def opens_due_dates(before: dict, after: dict) -> bool:
    """Whether an edit from ``before`` to ``after`` (``due_terms``) can open past due
    dates, which would post with no confirmed count: any change to the schedule's
    terms, in either direction, set and cleared included; a paying account set or
    cleared, which lifts or lays a block; more owed; or the loan reopened."""
    return (after["schedule"] != before["schedule"]
            or after["routed"] != before["routed"]
            or after["owed"] > before["owed"]
            or (after["active"] and not before["active"]))


def amortization_of(loan) -> str:
    return loan.loan_amortization or default_amortization(loan.loan_kind)


def owed(loan) -> Decimal:
    """What is still owed: the negated balance, never below zero."""
    return max(-_money(loan.balance or 0), _ZERO)


def _monthly_rate(annual_rate) -> Decimal:
    return Decimal(str(annual_rate or 0)) / Decimal("1200")


def due_date(first: date, n: int) -> date:
    """The ``n``-th monthly step after ``first``, clamped to the month's last day."""
    index = first.month - 1 + n
    year, month = first.year + index // 12, index % 12 + 1
    return date(year, month, min(first.day, monthrange(year, month)[1]))


def own_due_index(first: date, day: date) -> int:
    """The due date a payment dated ``day`` belongs to, as a step from ``first``.

    The nearest due date, a tie going to the earlier one; ``first`` itself for a
    payment made on or before it.
    """
    if day <= first:
        return 0
    k = (day.year - first.year) * 12 + day.month - first.month
    if due_date(first, k) > day:
        k -= 1
    before, after = due_date(first, k), due_date(first, k + 1)
    return k + 1 if (after - day) < (day - before) else k


def due_step(loan, day: date) -> Optional[int]:
    """The step of the nominal due date ``day``, None when it is not one."""
    first = loan.loan_first_payment_date
    if first is None:
        return None
    step = own_due_index(first, day)
    return step if due_date(first, step) == day else None


def fill_oldest_first(amounts: List[Decimal], cash: Decimal) -> List[Decimal]:
    """What each amount still owes after ``cash`` pays them in order, oldest first."""
    remaining: List[Decimal] = []
    for amount in amounts:
        paid = min(max(cash, _ZERO), amount)
        cash -= paid
        remaining.append(amount - paid)
    return remaining


def cover_planned(dues: List[Tuple[date, Decimal]],
                  payments: List[Tuple[date, Decimal]]) -> List[Decimal]:
    """What each due date still owes after the one-off planned ``payments``.

    ``dues`` are ``(due date, amount owed)`` in date order; ``payments``
    ``(date, cash)``. The payments are taken in date order, and each pays the
    open due dates oldest first, from the first one on or after its date less
    ``PLANNED_LOOKBACK`` (an earlier due date is out of its reach), forward to
    the last. Cash left after the last due date pays nothing.
    """
    remaining = [amount for _, amount in dues]
    for day, cash in sorted(payments):
        reach = day - PLANNED_LOOKBACK
        for i, (due, _) in enumerate(dues):
            if cash <= 0:
                break
            if due < reach:
                continue
            paid = min(cash, remaining[i])
            remaining[i] -= paid
            cash -= paid
    return remaining


def cover_contributors(dues: List[Tuple[date, Decimal]],
                       payments: List[Tuple[date, Decimal, int]]) -> List[List[int]]:
    """For each due date, the ids of the planned ``payments`` that pay a nonzero
    part of it, in the order they pay it.

    The allocation is ``cover_planned``'s, with ``payments`` ``(date, cash, id)``
    taken in date, then cash, then id order: payments tied on date and cash are
    interchangeable there, so the id only names which one pays first and moves no
    total. What it reports stands beside ``cover_planned``, which it never changes.
    """
    remaining = [amount for _, amount in dues]
    paid_by: List[List[int]] = [[] for _ in dues]
    for day, cash, payment_id in sorted(payments):
        reach = day - PLANNED_LOOKBACK
        for i, (due, _) in enumerate(dues):
            if cash <= 0:
                break
            if due < reach:
                continue
            paid = min(cash, remaining[i])
            if paid > 0:
                paid_by[i].append(payment_id)
            remaining[i] -= paid
            cash -= paid
    return paid_by


def allocate_to_due_dates(first: date, dues: List[Tuple[int, Decimal]],
                          payments: List[Tuple[date, Decimal]]) -> List[Decimal]:
    """What each due date still owes after ``payments``.

    ``dues`` are ``(step from first, amount owed)`` in step order; ``payments``
    ``(date, cash)``. Each payment is consumed once: from its own due date
    (``own_due_index``), or the first due date in ``dues`` after it when that one
    is not listed, forward only. Cash left after the last due date pays nothing.
    """
    pending = sorted((own_due_index(first, day), cash) for day, cash in payments)
    remaining: List[Decimal] = []
    carry, j = _ZERO, 0
    for index, amount in dues:
        while j < len(pending) and pending[j][0] <= index:
            carry += pending[j][1]
            j += 1
        paid = min(carry, amount)
        carry -= paid
        remaining.append(amount - paid)
    return remaining


def propose_split(loan, total: Optional[Decimal] = None, principal: Optional[Decimal] = None,
                  interest: Optional[Decimal] = None) -> Tuple[Decimal, Decimal]:
    """``(principal, interest)`` for a scheduled payment.

    The bank's own figures win: both given are used as is; one given with the
    total (``total``, else the loan's payment amount) leaves the other as the
    difference. Otherwise interest is a month at the loan rate on the owed
    amount, and principal the rest of the payment, capped at what is owed.
    """
    if principal is not None and interest is not None:
        return _money(principal), _money(interest)
    payment = total if total is not None else loan.loan_payment_amount
    if payment is None:
        raise LoanError("Give the payment amount (or principal and interest): "
                        "the loan has no payment amount")
    payment = _money(payment)
    if principal is not None:
        principal = _money(principal)
        return principal, payment - principal
    if interest is not None:
        interest = _money(interest)
        return payment - interest, interest
    interest = _money(owed(loan) * _monthly_rate(loan.loan_annual_rate))
    return min(payment - interest, owed(loan)), interest


def split_payment(loan, total) -> Tuple[Decimal, Decimal]:
    """``(principal, interest)`` of a scheduled payment of ``total`` cash, given no split.

    Interest is ``propose_split``'s (a month at the loan rate on the owed
    amount), capped at ``total``; principal is the rest, so the cash moved is
    exactly ``total``. Used for a transfer into a loan recorded without a fee.

    Principal never exceeds what is owed (as in ``propose_split``). A ``total``
    above what is owed plus that interest (a recurring payment's usual amount
    on the final, smaller payment) cannot be split without inventing interest,
    so it is refused: the caller enters the final payment amount, or gives the
    principal as the amount and the interest as the fee.
    """
    total = cents(total)
    _, interest = propose_split(loan, total=total)
    interest = min(max(interest, _ZERO), max(total, _ZERO))
    if total - interest > owed(loan):
        raise LoanError(
            f"This payment ({total}) is more than what is owed ({owed(loan)}) plus this "
            f"month's interest ({interest}): enter the final payment amount, or give the "
            "principal as the amount and the interest as the fee")
    return total - interest, interest


def split_due(loan, total) -> Tuple[Decimal, Decimal]:
    """``(principal, interest)`` of a due date's ``total``, as the schedule says it.

    ``split_payment``, except that the amount a ``reduce_term`` schedule says
    clears the loan is all the principal left and only the rest interest: on a
    part-paid last due date ``_reduce_term_rows`` nets the part payment off the
    month's interest, so a month's interest here would leave a balance to pay
    again.
    """
    left = owed(loan)
    if amortization_of(loan) == REDUCE_TERM and cents(total) >= left:
        return propose_split(loan, principal=left, interest=cents(total) - left)
    return split_payment(loan, total)


def amortize(balance: Decimal, annual_rate, payment: Decimal, first_due: date) -> Optional[List[dict]]:
    """Monthly rows paying ``balance`` down at ``payment``; None if it never repays."""
    rate = _monthly_rate(annual_rate)
    payment = _money(payment)
    remaining = _money(balance)
    rows: List[dict] = []
    while remaining > 0:
        interest = _money(remaining * rate)
        principal = min(payment - interest, remaining)
        if principal <= 0 or len(rows) >= _MAX_ROWS:
            return None
        remaining -= principal
        rows.append({
            "number": len(rows) + 1,
            "due_date": due_date(first_due, len(rows)),
            "payment": principal + interest,
            "principal": principal,
            "interest": interest,
            "balance_after": remaining,
        })
    return rows


def _payments_into(db: Session, loan) -> List[Transaction]:
    """Posted transfers into the loan, oldest first."""
    return (
        db.query(Transaction)
        .filter(
            Transaction.transaction_type == TransactionType.TRANSFER,
            Transaction.transfer_to_account_id == loan.id,
            Transaction.is_posted.is_(True),
        )
        .order_by(Transaction.transaction_date, Transaction.id)
        .all()
    )


def transfers_into(db: Session, loan_ids: Iterable[int]) -> Dict[int, List[Transaction]]:
    """``{loan id: rows}``: every transfer into each loan, posted or planned, oldest first,
    in one query (read once per request inside a request's context)."""
    def load(ids) -> Dict[int, List[Transaction]]:
        found: Dict[int, List[Transaction]] = {i: [] for i in ids}
        if found:
            for txn in db.query(Transaction).filter(
                    Transaction.transaction_type == TransactionType.TRANSFER,
                    Transaction.transfer_to_account_id.in_(list(found)),
            ).order_by(Transaction.transaction_date, Transaction.id):
                found[txn.transfer_to_account_id].append(txn)
        return found

    ctx = context_of(db)
    return load(loan_ids) if ctx is None else ctx.by_id("transfers_into", loan_ids, load)


def settle_posted(loan, payments: List[Transaction]) -> dict:
    """Which due dates the posted scheduled payments settle, by amount.

    The due dates are the steps from ``loan_payments_made_offset`` on (earlier
    ones were paid before the loan was tracked here), up to the term for a
    ``fixed`` loan. Each owes ``loan_payment_amount``; the posted scheduled
    payments' cash (principal + interest) pays them oldest first
    (``fill_oldest_first``), whatever each payment's date, so a late payment
    pays the overdue due date. A due date counts as made once fully paid; one only partly paid keeps the rest owed. Once nothing
    is owed on the loan, a due date that received any payment counts as made
    (the last payment can be smaller than the others).

    Returns ``made`` (the offset plus the due dates made), ``open`` (``(step,
    still owed)`` of every due date not made, in order) and ``next_due``. A loan
    without a payment amount cannot be settled by amount: each posted scheduled
    payment then counts as one payment made, oldest due date first, and
    ``open`` lists the steps after them with nothing known owed (``None``).
    """
    offset = loan.loan_payments_made_offset or 0
    first = loan.loan_first_payment_date
    scheduled = [t for t in payments if t.loan_payment_kind == SCHEDULED]
    term = loan.loan_term_months
    fixed_term = term if amortization_of(loan) == FIXED and term is not None else None
    limit = max(fixed_term, offset) if fixed_term is not None else offset + _MAX_ROWS

    if first is None or loan.loan_payment_amount is None:
        made = offset + len(scheduled)
        steps = range(made, max(term, made) if term is not None else made + _MAX_ROWS)
        return {"made": made, "open": [(step, None) for step in steps],
                "next_due": due_date(first, made) if first else None}

    payment = _money(loan.loan_payment_amount)
    dues = [(step, payment) for step in range(offset, limit)]
    remaining = fill_oldest_first(
        [payment] * len(dues),
        sum((_money(t.amount) + _money(t.transfer_fee or 0) for t in scheduled), _ZERO))
    paid_off = owed(loan) <= 0
    open_ = [(step, left) for (step, _), left in zip(dues, remaining)
             if left > 0 and not (paid_off and left < payment)]
    made = offset + len(dues) - len(open_)
    next_due = due_date(first, open_[0][0] if open_ else made)
    return {"made": made, "open": open_, "next_due": next_due}


def money_allocated(loan, state: dict, step: int) -> bool:
    """Whether ``settle_posted`` (``state``) has allocated any money to ``step``:
    the due date is made, or still owes less than the payment amount. A loan's
    due date has no linked row, so this is what recorded means for it."""
    if (loan.loan_payments_made_offset or 0) <= step < state["made"]:
        return True
    left = dict(state["open"]).get(step)
    return left is not None and left < _money(loan.loan_payment_amount)


def _reduce_term_rows(balance: Decimal, annual_rate, payment: Decimal,
                      paid: List[Decimal]) -> Optional[List[dict]]:
    """The amortisation preview from ``balance``, given ``paid[i]`` already toward payment ``i``.

    ``paid`` holds what each remaining due date has already received (zero for
    one not paid at all). A payment with nothing paid toward it is ``amortize``'s:
    a month's interest on the balance and principal for the rest. One part paid
    owes only what is left of it: the month's interest less what was paid
    (interest is paid first), and principal for the rest of the payment, capped
    at the balance. ``balance`` is what is owed now, after the part payments'
    principal, so the rows' principal adds up to it. None if the loan never
    repays at ``payment``. Due dates are filled in by the caller.
    """
    rate = _monthly_rate(annual_rate)
    payment = _money(payment)
    remaining = _money(balance)
    rows: List[dict] = []
    while remaining > 0:
        if len(rows) >= _MAX_ROWS:
            return None
        already = paid[len(rows)] if len(rows) < len(paid) else _ZERO
        interest = _money(remaining * rate)
        if already > 0:
            interest = max(interest - already, _ZERO)
            principal = min(max(payment - already - interest, _ZERO), remaining)
        else:
            principal = min(payment - interest, remaining)
            if principal <= 0:
                return None
        remaining -= principal
        rows.append({"payment": principal + interest, "principal": principal,
                     "interest": interest, "balance_after": remaining})
    return rows


def scheduled_dues(loan, state: dict) -> Optional[List[dict]]:
    """The loan's remaining due dates and what each still owes; None when open-ended.

    Each row is ``{number, step, due_date, payment, principal, interest,
    balance_after}`` over the due dates ``settle_posted`` left open. A
    ``reduce_term`` loan with a payment amount takes its amounts from the
    amortisation preview of the owed amount (``_reduce_term_rows``), keeping
    what each open due date has already been paid, so the last payment is only
    what is left. Otherwise, and for a ``reduce_term`` loan that
    never repays at its payment, each due date owes what ``settle_posted`` left of
    it (no split), up to ``loan_term_months``; with no term the loan is
    open-ended (None), and its due dates run on while money is owed. A loan
    with nothing owed has no due dates left ([]), whatever the payments made.
    """
    first = loan.loan_first_payment_date
    if first is None or owed(loan) <= 0:
        return []
    open_ = state["open"]

    def row(step, payment, principal=None, interest=None, balance_after=None):
        return {"number": step + 1, "step": step, "due_date": due_date(first, step),
                "payment": payment, "principal": principal, "interest": interest,
                "balance_after": balance_after}

    if amortization_of(loan) == REDUCE_TERM and loan.loan_payment_amount is not None:
        payment = _money(loan.loan_payment_amount)
        paid = [payment - left for _, left in open_]
        rows = _reduce_term_rows(owed(loan), loan.loan_annual_rate, payment, paid)
        if rows is not None and len(rows) <= len(open_):
            return [row(open_[i][0], r["payment"], r["principal"], r["interest"],
                        r["balance_after"]) for i, r in enumerate(rows)]
    if loan.loan_term_months is None:
        return None
    return [row(step, left) for step, left in open_ if step < loan.loan_term_months]


def build_schedule(db: Session, loan: Account) -> dict:
    """The loan's state and upcoming payments, computed from its terms and recorded payments.

    ``payments_made`` / ``next_due_date`` come from ``settle_posted`` and the
    upcoming rows from ``scheduled_dues``; ``payments_left`` is the number of
    upcoming rows, or None for an open-ended loan (no term, and for
    ``reduce_term`` one that never repays at its payment). A loan without a
    first payment date has no upcoming rows; its payments left are the term
    minus the payments made. A loan with nothing owed has no payments left and
    no next due date. ``due_date`` and ``next_due_date`` stay nominal; each
    upcoming row's ``effective_date`` and ``next_due_effective_date`` are the
    forced date when there is one, and these dates otherwise.
    """
    moved = load_loan_overrides(db, [loan.id]).get(loan.id)
    payments = _payments_into(db, loan)
    state = settle_posted(loan, payments)
    mode = amortization_of(loan)
    first = loan.loan_first_payment_date
    balance = owed(loan)

    proposed = None
    if loan.loan_payment_amount is not None and balance > 0:
        principal, interest = propose_split(loan)
        proposed = {"principal": float(principal), "interest": float(interest)}

    dues = scheduled_dues(loan, state)
    payments_left = len(dues) if dues is not None else None
    upcoming = [{k: v for k, v in r.items() if k != "step"} for r in dues or []]
    if first is None:
        # No due dates to list, but the term still says how many payments are left.
        term = loan.loan_term_months
        payments_left = max(term - state["made"], 0) if term is not None else None
    next_due = state["next_due"]
    if balance <= 0:
        payments_left, next_due = 0, None

    def money(x):
        return float(x) if isinstance(x, Decimal) else x

    return {
        "account_id": loan.id,
        "name": loan.name,
        "loan_kind": loan.loan_kind,
        "amortization": mode,
        "owed": float(balance),
        "annual_rate": (float(loan.loan_annual_rate)
                        if loan.loan_annual_rate is not None else None),
        "payment_amount": (float(_money(loan.loan_payment_amount))
                           if loan.loan_payment_amount is not None else None),
        "term_months": loan.loan_term_months,
        "first_payment_date": first,
        "payments_made": state["made"],
        "payments_left": payments_left,
        "next_due_date": next_due,
        "next_due_effective_date": effective(moved, next_due) if next_due else None,
        "proposed_split": proposed,
        "settlement": loan_settlement(loan),
        "payments": [{
            "transaction_id": t.id,
            "date": t.transaction_date,
            "kind": t.loan_payment_kind,
            "principal": float(_money(t.amount)),
            "interest": float(_money(t.transfer_fee or 0)),
        } for t in payments],
        "upcoming": [{**{k: money(v) for k, v in row.items()},
                      "effective_date": effective(moved, row["due_date"])} for row in upcoming],
    }


def check_edited_payment(loan, *, old_principal, old_posted: bool, posted: bool,
                         principal, interest) -> Tuple[Decimal, Decimal]:
    """Re-validate an edited loan payment against the loan with its old effect reversed.

    ``(principal, interest)`` in whole cents, once each is non-negative, together
    they move some money, and (when the edited payment is ``posted``) the
    principal fits what is owed before this payment.
    """
    if principal is None:
        raise LoanError("A loan payment needs an amount (its principal)")
    principal, interest = cents(principal), cents(interest or 0)
    if principal < 0 or interest < 0:
        raise LoanError("Principal and interest cannot be negative")
    if principal + interest <= 0:
        raise LoanError("A loan payment must move some money")
    if not posted:
        return principal, interest
    balance = _money(loan.balance or 0) - (_money(old_principal) if old_posted else _ZERO)
    if principal > max(-balance, _ZERO):
        raise LoanError("Principal exceeds what is owed on the loan")
    return principal, interest


def check_currency(loan, funding) -> None:
    """A loan is paid only from an account in its own currency."""
    if funding.currency != loan.currency:
        raise LoanError("The funding account's currency must match the loan's currency")


def record_payment(db: Session, *, user_id: int, loan: Account, funding: Account,
                   principal: Decimal, interest: Decimal, kind: str,
                   when: datetime, is_posted: bool, description: Optional[str]) -> Transaction:
    """Add the transfer funding -> loan and apply it to both balances (not committed).

    ``user_id`` is the caller: the row's owner and its ``created_by_actor``.
    """
    principal, interest = cents(principal), cents(interest)
    check_currency(loan, funding)
    if principal < 0 or interest < 0:
        raise LoanError("Principal and interest cannot be negative")
    if principal + interest <= 0:
        raise LoanError("A loan payment must move some money")
    if principal > owed(loan):
        raise LoanError("Principal exceeds what is owed on the loan")

    txn = Transaction(
        user_id=user_id,
        created_by_actor=user_id,
        account_id=funding.id,
        transfer_from_account_id=funding.id,
        transfer_to_account_id=loan.id,
        transaction_type=TransactionType.TRANSFER,
        amount=principal,
        transfer_fee=interest,
        currency=loan.currency,
        description=description or (
            f"Loan payment: {loan.name}" if kind == SCHEDULED else f"Extra principal: {loan.name}"
        ),
        transaction_date=when,
        is_posted=is_posted,
        is_recurring=False,
        loan_payment_kind=kind,
    )
    db.add(txn)
    if is_posted:
        funding.balance = _money(funding.balance) - (principal + interest)
        loan.balance = _money(loan.balance) + principal
    return txn


def due_dates(db: Session, loan: Account, end: datetime,
              payments: Optional[List[Transaction]] = None) -> List[Tuple[int, date, Decimal]]:
    """``(step, due date, still owed)`` of the loan's open due dates before ``end``.

    ``step`` counts monthly steps from the first payment date. What each owes
    comes from ``scheduled_dues``; an open-ended loan's due dates each owe what
    ``settle_posted`` left of them. Empty while nothing is owed, or without a
    first payment date or payment amount. ``payments`` are ``_payments_into``'s rows
    when the caller has them.
    """
    first = loan.loan_first_payment_date
    if first is None or owed(loan) <= 0 or loan.loan_payment_amount is None:
        return []
    state = settle_posted(loan, _payments_into(db, loan) if payments is None else payments)
    dues = scheduled_dues(loan, state)
    rows = ([(r["step"], r["due_date"], r["payment"]) for r in dues] if dues is not None
            else [(step, due_date(first, step), left) for step, left in state["open"]])
    return [r for r in rows if datetime(r[1].year, r[1].month, r[1].day) < end]


def cash_paid(txn: Transaction, account_id: Optional[int]) -> Decimal:
    """What a posted row took off ``account_id``'s debt, negative where it added to
    it: the cash of a transfer into it, or a credit or debit on it. Less of this
    raises what is owed, which can open a past due date (``stop_autopay``)."""
    if not txn.is_posted or account_id is None:
        return _ZERO
    if txn.transaction_type == TransactionType.TRANSFER:
        if txn.transfer_to_account_id != account_id:
            return _ZERO
        return _money(txn.amount) + _money(txn.transfer_fee or 0)
    if txn.account_id != account_id:
        return _ZERO
    amount = _money(txn.amount)
    return amount if txn.transaction_type == TransactionType.CREDIT else -amount


def planned_cover(txn: Transaction) -> Optional[Tuple[int, date]]:
    """``(destination, day)`` of a row ``planned_covers`` counts, which holds a loan's
    due dates back from a run; None on any other row."""
    if (txn.is_posted or txn.transaction_type != TransactionType.TRANSFER
            or not txn.transfer_to_account_id or txn.loan_payment_kind == PREPAYMENT):
        return None
    return txn.transfer_to_account_id, txn.transaction_date.date()


def stop_autopay(db: Session, loan_id: Optional[int]) -> None:
    """Clear the loan's autopay, without committing: the cash paid into it fell, or a
    recurring transfer or planned payment that held it back went, so a due date may
    stand open and it must post only with a confirmed count. A failed bank debit is
    when an owner deletes a payment. The caller holds the account lock, which a run
    reads the flag under."""
    loan = db.get(Account, loan_id) if loan_id else None
    if loan is not None and loan.auto_post_enabled:
        loan.auto_post_enabled = False


def transfers_stopped(db: Session, account_ids: Iterable[Optional[int]]) -> None:
    """Active recurring transfers into these accounts stopped: lock them and clear
    autopay on any that is a flagged loan, without committing. The transfer's
    ``recurring_entry`` block held the job off, so without this a date that fell
    due behind it would post unconfirmed. The caller holds any owner, entry and
    transaction locks; the accounts come next in the ledger's order."""
    for account_id in locking.lock_accounts(db, account_ids):
        stop_autopay(db, account_id)


def planned_covers(db: Session, loan: Account, fx=None,
                   rows: Optional[List[Transaction]] = None) -> List[Tuple[date, Decimal]]:
    """``(date, cash)`` of every unposted non-prepayment transfer into the loan.

    Loaded by the loan alone, whatever the row's date or creator, so a payable
    does not depend on the window, and a payment another user recorded still
    covers this loan's due date.

    Each cover's ``amount + transfer_fee`` is in its source account's
    currency. A legacy cover from another currency is first normalised into
    the loan's currency at the stored rate (``fx``, offline when None); one
    with no rate is not netted at all (the due date stays whole) and is logged.
    ``rows`` are the unposted transfers into the loan when the caller has them.
    """
    return [(day, cash) for _, day, cash in planned_cover_rows(db, loan, fx, rows)]


def planned_cover_rows(db: Session, loan: Account, fx=None,
                       rows: Optional[List[Transaction]] = None
                       ) -> List[Tuple[Transaction, date, Decimal]]:
    """``(row, date, cash)`` of each cover ``planned_covers`` counts, the row
    beside the figures it gives."""
    if rows is None:
        rows = (
            db.query(Transaction)
            .filter(
                Transaction.transaction_type == TransactionType.TRANSFER,
                Transaction.transfer_to_account_id == loan.id,
                Transaction.is_posted.is_(False),
            )
            .all()
        )
    covers = []
    for t in rows:
        if t.loan_payment_kind == PREPAYMENT:
            continue
        cash = _money(t.amount) + _money(t.transfer_fee or 0)
        source = db.get(Account, t.transfer_from_account_id or t.account_id)
        cash = normalise_cover(db, loan, cash, getattr(source, "currency", None), fx)
        if cash is not None:
            covers.append((t, t.transaction_date.date(), cash))
    return covers


def normalise_cover(db: Session, loan: Account, cash: Decimal, currency, fx=None
                    ) -> Optional[Decimal]:
    """``cash`` (in ``currency``) in the loan's currency, or None with no stored rate.

    Same currency (always, for a cover written under the loan rule): unchanged.
    """
    from app.services.fx import FxRates, convert

    base = getattr(currency, "value", currency)
    quote = getattr(loan.currency, "value", loan.currency)
    if base is None or base == quote:
        return cash
    rate = (fx or FxRates.offline(db)).rate(base, quote)
    if rate is None:
        logger.warning("No exchange rate from %s to %s: a cover of loan %s is not netted",
                       base, quote, loan.id)
        return None
    return convert(cash, rate.rate)


def build_loan_payables(db: Session, loans: List[Account], start: datetime, end: datetime,
                        projected_by_loan: dict, fx=None) -> List[dict]:
    """Dated payable events for the loans' due dates before ``end``.

    A due date owes its payment less what the planned payments cover (see the
    module docstring): first the loan's unposted non-prepayment transfers
    (``planned_covers``), each from the oldest open due date within
    ``PLANNED_LOOKBACK`` of its date (``cover_planned``), then
    ``projected_by_loan``, ``{loan_id: [(date, cash)]}``, the recurring transfer
    occurrences into each loan up to ``end`` plus ``COVER_HORIZON``, each from
    its own due date forward (``allocate_to_due_dates``). A due date before
    ``start`` is overdue: emitted on ``start`` with ``overdue`` True and its due
    date as ``original_date``. A forced date moves all of that: a loan with
    overrides walks its due dates the reach past ``end``, covers run on the
    nominal dates as ever, and the event's date, the overdue test, the ``end``
    filter and ``original_date`` read the effective date; ``loan_due_date`` stays
    nominal. Covers are in the loan's currency: the planned
    ones are normalised here (``planned_covers``, with ``fx``), the projected
    ones by the caller, and the payable is in the loan's currency.

    Each event names the paying account as ``funding_account_id``; the caller
    decides whether that leg is cash (``forecast.collect_events``). Its handling
    of a spending wallet as the paying account (a non-cash leg) is defensive:
    routing rejects a wallet as a loan's ``payment_account_id``, and an account
    a loan is paid from cannot be made a wallet (routers/accounts.py).
    """
    events: List[dict] = []
    forced = load_loan_overrides(db, [loan.id for loan in loans])
    into = transfers_into(db, [loan.id for loan in loans])
    for loan in loans:
        if loan.payment_account_id is None or loan.loan_payment_amount is None:
            continue
        moved = forced.get(loan.id)
        dates = due_dates(db, loan, extend(end) if moved else end,
                          [t for t in into[loan.id] if t.is_posted])
        if not dates:
            continue
        after_planned = cover_planned([(due, amount) for _, due, amount in dates],
                                      planned_covers(db, loan, fx, [
                                          t for t in into[loan.id] if not t.is_posted]))
        dues = allocate_to_due_dates(
            loan.loan_first_payment_date,
            [(step, left) for (step, _, _), left in zip(dates, after_planned)],
            list(projected_by_loan.get(loan.id, [])))
        for (_, due, _), remaining in zip(dates, dues):
            if remaining <= 0:
                continue
            day = effective(moved, due)
            when = datetime(day.year, day.month, day.day)
            if when >= end:
                continue
            overdue = {"overdue": True, "original_date": when} if when < start else {}
            events.append({
                "date": start if overdue else when,
                "name": f"{loan.name} payment",
                "amount": -remaining,
                "type": "expense",
                "source": "loan",
                "source_id": loan.id,
                "funding_account_id": loan.payment_account_id,
                "overflow_account_id": None,
                "loan_due_date": due,
                **overdue,
            })
    return events
