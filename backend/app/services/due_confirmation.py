"""Mark paid from the due list: the occurrence as it was confirmed (STU-982).

A Mark paid may say what the person saw when they confirmed: the scheduled day, its due date
and its amount. Then, before the entry's other rules, ``check_confirmed``:

1. an occurrence with a posted row that pays it (``_paying``) is already paid: that row is
   returned and nothing is written, even if the schedule has since moved on, ended or
   changed. When the caller can read none of them, it is a 409 ``due_changed`` that leaves
   the day out and mentions no payment;
2. an unpaid one whose due date or amount differs, or that the schedule no longer holds, is
   a 409 ``due_changed`` with the entry's unpaid occurrences as they are now;
3. a transfer into a card or loan is checked against that account's marker too
   (services/due_marker.py).

The due date is the occurrence's effective date (services/payment_dates.py). The amount is
the one pending row's that stands for it, when there is one the person can read (a loan
payment's with its interest), else the entry's own (``forecast.occurrence_amount``), in the
entry's currency.
"""
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Dict, List, Optional, Set

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core import locking
from app.core.access import RecordAccess
from app.core.time import manila_today
from app.models.account import Account
from app.models.budget_entry import BudgetEntry, BudgetEntryType
from app.models.transaction import Transaction, TransactionType, pending_face
from app.schemas.budget_entry import BudgetEntryMaterialize
from app.services import due_marker, posting
from app.services import forecast as fc
from app.services.forecast import _naive
from app.services.payment_dates import effective, load_entry_overrides
from app.services.recurring_kinds import is_capped


def _cents(value) -> Decimal:
    return Decimal(str(value or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _day_of(txn: Transaction) -> date:
    return _naive(txn.occurrence_date or txn.transaction_date).date()


def _rows(db: Session, entry: BudgetEntry) -> List[Transaction]:
    """The rows of the entry's creator that name it, by id, whoever may read them."""
    return db.query(Transaction).filter(
        Transaction.budget_entry_id == entry.id, Transaction.user_id == entry.user_id,
        func.coalesce(Transaction.occurrence_date, Transaction.transaction_date).isnot(None),
    ).order_by(Transaction.id).all()


def _paying(db: Session, entry: BudgetEntry, rows: List[Transaction]
            ) -> Dict[date, List[Transaction]]:
    """The posted rows that pay each day, readable or not, those the schedule counts first.

    A transfer's day is paid only by a transfer between the entry's own two accounts
    (``posting.pays_transfer``). Any other's by a row the schedule counts
    (``forecast.occurrence_links``), and an expense's also by a debit on any other account
    (Pay from's, or one tied to the entry by hand)."""
    counted = {txn_id for _, _, txn_id, is_posted in
               fc._linked_rows(db, [entry.id], occurrence_match=True) if is_posted}
    found: Dict[date, List[Transaction]] = {}
    for txn in sorted(rows, key=lambda t: (t.id not in counted, t.id)):
        if not txn.is_posted:
            continue
        if entry.transfer_to_account_id is not None:
            pays = txn.id in counted and posting.pays_transfer(entry, txn)
        else:
            pays = txn.id in counted or (
                entry.entry_type == BudgetEntryType.EXPENSE
                and txn.transaction_type == TransactionType.DEBIT)
        if pays:
            found.setdefault(_day_of(txn), []).append(txn)
    return found


def _pending_by_day(db: Session, entry: BudgetEntry, rows: List[Transaction]
                    ) -> Dict[date, Transaction]:
    """The one unposted row standing for each day; a day with several is left out."""
    readable = {t.id: t for t in rows if not t.is_posted}
    found: Dict[date, List[Transaction]] = {}
    for _, when, txn_id, is_posted in fc._linked_rows(db, [entry.id], occurrence_match=True):
        if not is_posted and txn_id in readable:
            found.setdefault(_naive(when).date(), []).append(readable[txn_id])
    return {day: linked[0] for day, linked in found.items() if len(linked) == 1}


def _amount(entry: BudgetEntry, day: date, final_day: Optional[date],
            pending: Optional[Transaction]) -> Decimal:
    """What the occurrence on ``day`` costs, in the entry's currency (module docstring)."""
    if pending is not None:
        if pending.transaction_type == TransactionType.TRANSFER:
            fee = pending.transfer_fee if pending.loan_payment_kind else 0
            face = (Decimal(str(pending.amount or 0)) + Decimal(str(fee or 0)), pending.currency)
        else:
            face = pending_face(pending)
        if face[0] is not None and face[1] == entry.currency:
            return _cents(face[0])
    return _cents(fc.occurrence_amount(entry, day, final_day))


def _entry_changed(db: Session, entry: BudgetEntry, day: date, open_: bool, listed: bool,
                   moved, amount_of, paid: Set[date]) -> HTTPException:
    """The entry's 409: its unpaid occurrences through the due list's window, and the
    confirmed one if it is ``listed`` later than that, less the ``paid`` days. None once it
    is not ``open_``."""
    items = []
    if open_:
        through = manila_today() + timedelta(days=due_marker.WINDOW_DAYS)
        days = {occ.date() for occ in
                fc.unrecorded_occurrences(db, [entry], through)[entry.id]}
        if listed:
            days.add(day)
        items = sorted((effective(moved, d), amount_of(d)) for d in days - paid)
    return due_marker.due_changed("budget_entry", entry.id, entry.name, entry.currency, items)


def check_confirmed(db: Session, user, entry: BudgetEntry, payload: BudgetEntryMaterialize
                    ) -> Optional[Transaction]:
    """The row that already pays the confirmed occurrence, or None when it is unpaid and as
    it was confirmed; refuses otherwise (module docstring).

    The caller holds the owner's budget lock and the entry's, has checked the caller's write
    rule on the entry, and has written nothing. For a transfer into a card or loan the
    pending row, then every account the payment touches, is locked here, in the global lock
    order, and stays locked for the payment."""
    day = posting.requested_day(payload.occurrence_date)
    access = RecordAccess(db, user)
    rows = _rows(db, entry)
    paying = _paying(db, entry, rows)
    for txn in paying.get(day, []):
        if access.readable(txn):
            return txn

    posting.refuse_far_occurrence(day)
    open_ = entry.is_active and not (is_capped(entry) and entry.max_occurrences <= 0)
    listed = open_ and any(occ.date() == day for occ in posting.schedule_walk(entry, day))
    moved = load_entry_overrides(db, [entry.id]).get(entry.id)
    pending = _pending_by_day(db, entry, [t for t in rows if access.readable(t)])
    final_day = fc.final_occurrence_day(entry)

    def amount_of(when: date) -> Decimal:
        return _amount(entry, when, final_day, pending.get(when))

    # A payment the caller can't read refuses like any other change.
    if not (day not in paying and listed and effective(moved, day) == payload.confirmed_due_date
            and amount_of(day) == _cents(payload.confirmed_amount)):
        refusal = _entry_changed(db, entry, day, open_, listed, moved, amount_of,
                                 set(paying))
        db.rollback()  # lets go of the locks
        raise refusal

    _check_marker(db, user, entry, day, payload.due_marker)
    return None


def _check_marker(db: Session, user, entry: BudgetEntry, day: date, sent: Optional[str]) -> None:
    """The marker of the card or loan a recurring transfer pays."""
    destination = (db.get(Account, entry.transfer_to_account_id)
                   if entry.transfer_to_account_id is not None else None)
    if not due_marker.takes_marker(destination):
        if sent is not None:
            raise HTTPException(status_code=422,
                                detail="due_marker is only for a payment into a card or loan")
        return
    if sent is None:
        raise HTTPException(
            status_code=422,
            detail="Send due_marker too: this entry pays a card or loan")

    touched = [entry.account_id, entry.transfer_to_account_id]
    links = posting.confirmed_links(db, entry, day)
    if len(links) == 1:
        txn = locking.lock_transaction(db, links[0][0])
        if txn is not None:
            touched += [txn.account_id, txn.transfer_from_account_id, txn.transfer_to_account_id]
    locking.lock_accounts(db, touched)

    def still_allowed(now: RecordAccess) -> None:
        if not now.permissions(entry)["can_edit"]:
            raise HTTPException(status_code=404, detail="Budget entry not found")

    due_marker.refuse_changed(db, user, destination, sent, still_allowed)
