"""The marker that keeps a due payment from being made twice (STU-982).

A due list row that pays a card or loan carries ``due_marker``: a short code for what the
whole account owed when the list was read. A payment sends it back, and is refused with a
409 ``due_changed`` if anything it stands for has changed since. Payments settle the oldest
item first, whichever was tapped, so the code covers the account and not the row.

What it stands for (``Owed``), as the person asking may see it:

- the unpaid items, each with its due date and amount, whatever their date: a card's closed
  statements that still owe (``card_credit.closed_statements``), or a loan's open due dates
  after its planned payments (``loans.due_dates``, ``planned_covers``), on their forced
  dates. A loan with money owed and no due dates is one item without a date;
- a loan's open due dates before its planned payments too, so moving one they cover counts;
- for a card, what clearing it takes (``clear_through``);
- every posted and planned payment into the account that person can see: a row they can
  read, from an account they can view or entered by themselves (``missed._blocking_payment``
  has the same rule), with the account it comes from. Any other payment counts only through
  the items it changes.

Whoever may pay an account holds an edit role on it, which shows them its items.

A recurring transfer that lowers a loan's shown amount only by projection is no payment, so
changing its schedule doesn't change the marker.

The code is an HMAC over those facts and the person's id, cut to 16 hex digits: it can be
compared, never read, and one person's says nothing about another's.

The rows (``attach``) and the payments (``refuse_changed``) both build it with ``read_owed``.
A payment calls ``refuse_changed`` once it holds the account's row lock, which every write
that changes these facts takes too (core/locking.py).
"""
import hashlib
import hmac
import json
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.core.access import DIRECT_ROLES, EDIT_ROLES, MANAGE_ROLES, RecordAccess
from app.core.config import settings
from app.core.context import RequestContext
from app.core.redaction import LIMITED, Redactor
from app.core.time import manila_today
from app.models.account import Account, AccountType
from app.models.budget_entry import BudgetEntry
from app.models.transaction import Transaction, TransactionType
from app.services import card_credit, statements_store
from app.services import loans as loan_svc
from app.services.fx import FxRates
from app.services.payment_dates import effective, load_loan_overrides
from app.services.statements import load_close_overrides, load_due_overrides

DUE_CHANGED = "due_changed"
DUE_CHANGED_MESSAGE = "What is owed changed since you confirmed; check it and try again"
# How far ahead the due list looks: what ``due_changed`` shows as owed now.
WINDOW_DAYS = 30
_ZERO = Decimal("0")
_LENGTH = 16

Item = Tuple[Optional[date], Decimal]


def _money(value) -> str:
    return f"{Decimal(str(value or 0)):.2f}"


def takes_marker(account: Optional[Account]) -> bool:
    """Whether paying into ``account`` pays something due: a card or a loan."""
    return account is not None and account.account_type in (AccountType.CREDIT, AccountType.LOAN)


@dataclass(frozen=True)
class Owed:
    """What one account owes, as one person may see it (module docstring)."""
    account: Account
    items: List[Item]
    total: Decimal
    # Each payment with the account it comes from, None when the person can't view that.
    payments: List[Tuple[Transaction, Optional[int]]]
    # A loan's open due dates before its planned payments, empty on a card.
    dues: List[Item]

    def marker(self, uid: int) -> str:
        facts = [
            uid, self.account.id, getattr(self.account.currency, "value", self.account.currency),
            *([[day.isoformat() if day else None, _money(amount)] for day, amount in items]
              for items in (self.items, self.dues)),
            _money(self.total),
            [[t.id, bool(t.is_posted), t.transaction_date.date().isoformat(), _money(t.amount),
              _money(t.transfer_fee),
              None if t.received_amount is None else _money(t.received_amount), source]
             for t, source in sorted(self.payments, key=lambda p: p[0].id)],
        ]
        text = "due-marker:" + json.dumps(facts, separators=(",", ":"))
        return hmac.new(settings.SECRET_KEY.encode(), text.encode(),
                        hashlib.sha256).hexdigest()[:_LENGTH]


def _card_owed(closed: List[dict]) -> Tuple[List[Item], Decimal]:
    """A card's unpaid closed statements and what clearing them takes, by the rule of its
    ``card_statements_due`` row: nothing once a later statement's credit covers them."""
    clear = closed[-1]["clear_through"] if closed else _ZERO
    if clear <= 0:
        return [], _ZERO
    return [(s["due"].date(), s["owed"]) for s in closed if s["owed"] > 0], clear


def _loan_owed(db: Session, loan: Account, payments: List[Transaction], moved,
               fx) -> Tuple[List[Item], Decimal, List[Item]]:
    """A loan's open due dates after its planned payments, on their forced dates, what they
    come to, and those due dates before the planned payments (``Owed.dues``)."""
    left = loan_svc.owed(loan)
    if left <= 0:
        return [], _ZERO, []
    posted = [t for t in payments if t.is_posted]
    dues = [(day, amount) for _, day, amount in
            loan_svc.due_dates(db, loan, datetime.max, posted)]
    if not dues:
        return [(None, left)], left, []
    planned = loan_svc.planned_covers(db, loan, fx, [t for t in payments if not t.is_posted])
    rest = loan_svc.cover_planned(dues, planned)
    dues = [(effective(moved, day), amount) for day, amount in dues]
    items = sorted((day, amount) for (day, _), amount in zip(dues, rest) if amount > 0)
    return items, sum((amount for _, amount in items), _ZERO), sorted(dues)


def read_owed(db: Session, user, accounts: Sequence[Account], *, redactor: Redactor,
              today: date, fx, closed: Optional[Dict[int, tuple]] = None,
              catch_up_first: bool = True) -> Dict[int, Owed]:
    """``{account id: Owed}`` for ``accounts`` (cards and loans), in a fixed number of reads.

    ``closed`` holds the cards another list of this request has read already
    (``card_credit.statements_due``): ``{card id: (closed statements, card rows)}``.
    ``catch_up_first`` False leaves the stored statements as they are, for a caller that
    holds the account's lock."""
    closed = dict(closed or {})
    cards = [a for a in accounts if a.account_type == AccountType.CREDIT]
    unread = [c for c in cards if c.id not in closed]
    if unread:
        viewable = redactor.access.access_map().ids(DIRECT_ROLES)
        rows, stored = statements_store.read_card_rows(db, unread, viewable, today,
                                                       catch_up_first=catch_up_first)
        dues = load_due_overrides(db, [c.id for c in unread])
        closes = load_close_overrides(db, [c.id for c in unread])
        for card in unread:
            closed[card.id] = (card_credit.closed_statements(
                db, user, card, fx, viewable_ids=viewable, card_rows=rows,
                due_overrides=dues[card.id], stored=stored.get(card.id), today=today,
                closes=closes[card.id]), rows[0][card.id])

    loans = [a for a in accounts if a.account_type == AccountType.LOAN]
    into: Dict[int, List[Transaction]] = {
        c.id: [t for t in closed[c.id][1] if t.transaction_type == TransactionType.TRANSFER
               and t.transfer_to_account_id == c.id] for c in cards}
    if loans:
        into.update(loan_svc.transfers_into(db, [loan.id for loan in loans]))
        # ``planned_covers`` asks for each source by id: read here at once, and held by
        # ``redactor.access`` so the session answers.
        sources = {t.transfer_from_account_id or t.account_id
                   for loan in loans for t in into[loan.id] if not t.is_posted}
        redactor.access.load(sources)
        for source_id in sources:
            redactor.access.account(source_id)
    moved = load_loan_overrides(db, [loan.id for loan in loans]) if loans else {}

    access = redactor.access

    def seen(txns: List[Transaction]) -> List[Tuple[Transaction, Optional[int]]]:
        out = []
        for txn in txns:
            source = txn.transfer_from_account_id or txn.account_id
            viewed = redactor.can_view(source)
            if txn.user_id == access.uid or (viewed and access.readable(txn)):
                out.append((txn, source if viewed else None))
        return out

    out = {}
    for account in accounts:
        items, total, dues = (
            (*_card_owed(closed[account.id][0]), []) if account.id in closed else
            _loan_owed(db, account, into[account.id], moved.get(account.id), fx))
        out[account.id] = Owed(account, items, total, seen(into[account.id]), dues)
    return out


# --- refusing a payment --------------------------------------------------------------------------

def due_changed(source: str, source_id: int, name: Optional[str], currency,
                items: Iterable[Item], total=None) -> HTTPException:
    """The 409 (``schemas/due_payment.py: DueChanged``): what is owed now."""
    items = list(items)
    if total is None:
        total = sum((Decimal(str(amount)) for _, amount in items), _ZERO)
    return HTTPException(status_code=409, detail={
        "code": DUE_CHANGED,
        "message": DUE_CHANGED_MESSAGE,
        "source": source,
        "source_id": source_id,
        "name": name,
        "currency": getattr(currency, "value", currency),
        "items": [{"due_date": day.isoformat() if day else None,
                   "amount": round(float(amount), 2)} for day, amount in items],
        "total": round(float(total), 2),
    })


def _account_changed(owed: Owed, today: date) -> HTTPException:
    """A card's or loan's 409. A card's items are its unpaid closed statements; a loan's are
    its due dates through the due list's window, overdue ones included, else the next one:
    never none while the loan owes anything."""
    account = owed.account
    source = "loan" if account.account_type == AccountType.LOAN else "statement"
    if source == "statement":
        return due_changed(source, account.id, account.name, account.currency, owed.items,
                           owed.total)
    last = today + timedelta(days=WINDOW_DAYS)
    items = ([i for i in owed.items if i[0] is None or i[0] <= last]
             or owed.items[:1] or owed.dues[:1])
    return due_changed(source, account.id, account.name, account.currency, items)


def refuse_changed(db: Session, user, account: Account, sent: str,
                   still_allowed: Optional[Callable[[RecordAccess], None]] = None) -> None:
    """409 ``due_changed`` unless ``sent`` is ``account``'s marker for ``user`` now.

    The caller holds the account's row lock and has written nothing. ``still_allowed`` gets
    the caller's roles as they are now and raises the route's own refusal if they may no
    longer pay: a role lost while the payment waited says nothing about what is owed. A
    route that has checked them again under the lock itself leaves it out."""
    # The rows are read again under the lock: a copy loaded before it could be old.
    for held in list(db.identity_map.values()):
        if isinstance(held, Transaction) and held not in db.dirty:
            db.expire(held)
    access = RecordAccess(db, user)
    if still_allowed is not None:
        try:
            still_allowed(access)
        except HTTPException:
            db.rollback()  # lets go of the locks
            raise
    today = manila_today()
    owed = read_owed(db, user, [account], redactor=Redactor(db, user, access),
                     today=today, fx=FxRates.offline(db), catch_up_first=False)[account.id]
    if not hmac.compare_digest(owed.marker(access.uid).encode(), sent.encode()):
        refusal = _account_changed(owed, today)
        db.rollback()
        raise refusal


# --- the due list's rows -------------------------------------------------------------------------

def _entry_rows(due: dict, upcoming: list, occurrences: Iterable[dict]) -> List[Tuple[dict, int]]:
    """The rows a recurring entry can be marked paid from, with the entry's id."""
    out = [(row, row["source_id"]) for row in (*upcoming, *due["payables"])
           if row.get("source") == "budget_entry" and row.get("can_mark_paid")]
    out += [(row, row["entry_id"]) for row in (*due["missed"], *occurrences)
            if row["is_transfer"] and row["can_mark_paid"]]
    return out + [(row, row["source_id"]) for row in due["autopay_due"]
                  if row["source"] == "budget_entry"]


def attach(ctx: RequestContext, due: dict, upcoming: list, *, occurrences: Iterable[dict] = (),
           transactions: Iterable[Tuple[dict, Transaction]] = ()) -> None:
    """Add ``due_marker``, in place, to each row this person can pay a card or loan from.

    ``due`` is ``routers/dashboard._due_lists``' result and ``upcoming`` the list it was
    given; ``occurrences`` and ``transactions`` (each serialised row with its record) are
    ``/dashboard/due``'s own lists. The rows: a card's statement for its owner or admin, a
    loan's due date for whoever may edit the loan, a recurring transfer into one that can be
    marked paid, and a planned transfer into one that can be posted. Never a limited row."""
    db, redactor = ctx.db, ctx.redactor
    access, roles = redactor.access, ctx.access
    into: List[Tuple[dict, int]] = [(row, row["account_id"])
                                    for row in due["card_statements_due"]]
    listed = [r for r in (*upcoming, *due["payables"], *due["autopay_due"])
              if r.get("view") != LIMITED and r.get("source_id") is not None]
    may_pay = {"statement": MANAGE_ROLES, "loan": EDIT_ROLES}
    into += [(row, row["source_id"]) for row in listed if row["source"] in may_pay
             and roles.roles.get(row["source_id"]) in may_pay[row["source"]]]

    entry_rows = _entry_rows(due, upcoming, occurrences)
    if entry_rows:
        entries = {i: e for i, e in ctx.records(BudgetEntry, {i for _, i in entry_rows}).items()
                   if e.transfer_to_account_id is not None}
        access.load(e.transfer_to_account_id for e in entries.values())
        into += [(row, entries[i].transfer_to_account_id) for row, i in entry_rows
                 if i in entries and access.permissions(entries[i])["can_post"]]

    planned = [(row, row["source_id"]) for row in (
        *listed, *(c for card in due["card_charges"] for c in card["charges"]
                   if c["view"] != LIMITED)) if row["source"] == "transaction"]
    records = ctx.records(Transaction, {i for _, i in planned})
    rows = [(row, records[i]) for row, i in planned if i in records]
    rows += [(row, txn) for row, txn in transactions if row["view"] != LIMITED]
    rows = [(row, t) for row, t in rows if t.transaction_type == TransactionType.TRANSFER]
    access.load(t.transfer_to_account_id for _, t in rows)
    into += [(row, t.transfer_to_account_id) for row, t in rows
             if takes_marker(access.account(t.transfer_to_account_id))
             and access.permissions(t)["can_post"]]

    access.load(account_id for _, account_id in into)
    accounts = {i: access.account(i) for i in dict.fromkeys(i for _, i in into)}
    paid = [a for a in accounts.values() if takes_marker(a)]
    if not paid:
        return
    owed = read_owed(db, ctx.user, paid, redactor=redactor, today=ctx.today, fx=ctx.fx,
                     closed=card_credit.closed_read(ctx))
    markers = {i: facts.marker(ctx.uid) for i, facts in owed.items()}
    for row, account_id in into:
        if account_id in markers:
            row["due_marker"] = markers[account_id]
