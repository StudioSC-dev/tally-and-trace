"""A deleted or unlinked payment gives its bill the date back (STU-1043).

Mark paid moves a bill past the date it paid. ``DELETE /transactions/{id}`` and a ``PUT`` that
takes the row off the bill put the bill back on that date, in the same commit, when it is the
last one the schedule used and nothing else pays it. Any other payment goes as asked and the
bill stays as it is.

Only for those two routes: the statement reconcile, Repeat and Undo call the same
``apply_transaction_*`` helpers and settle the bill themselves.
"""
from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import locking
from app.core.access import RecordAccess
from app.models.budget_entry import BudgetEntry
from app.models.transaction import Transaction
from app.models.user import User
from app.schemas.transaction import BillDueAgain
from app.services.payment_dates import effective, load_entry_overrides
from app.services.posting import (
    _scheduled_within, can_stand_for, give_back, is_last_passed, paid_from_any_account,
    payment_rows,
)
from app.services.recurring_kinds import MAX_PAYMENTS, is_capped


@dataclass
class DateToGive:
    """A bill and the date (``occurrence_date``) its payment is about to free."""
    entry: BudgetEntry
    occurrence: datetime


def lock_bill(db: Session, txn_id: int) -> None:
    """Lock the bill the row is tied to, if any. The caller holds the row's owner's budget
    lock, under which the link can't change, and has not locked the row yet."""
    entry_id = db.execute(
        select(Transaction.budget_entry_id).where(Transaction.id == txn_id)).scalar_one_or_none()
    if entry_id is not None:
        locking.lock_entry(db, entry_id)


def date_to_give(db: Session, user: User, txn: Transaction) -> Optional[DateToGive]:
    """The date the bill gets back when ``txn`` is deleted or taken off it, or None when the
    bill stays as it is. Read before the change, under ``lock_bill`` and the row's lock."""
    if txn.budget_entry_id is None or txn.occurrence_date is None:
        return None
    entry = db.get(BudgetEntry, txn.budget_entry_id)
    # A row of anyone but the bill's creator stands for nothing (``linked_transactions``).
    if entry is None or entry.user_id != txn.user_id:
        return None
    if not paid_from_any_account(entry) or not can_stand_for(entry, txn):
        return None
    if is_capped(entry) and entry.max_occurrences >= MAX_PAYMENTS:
        return None
    if not is_last_passed(entry, txn.occurrence_date):
        return None
    if payment_rows(db, entry, Transaction.id != txn.id,
                    *_scheduled_within([txn.occurrence_date.date()])):
        return None
    if not RecordAccess(db, user).permissions(entry)["can_edit"]:
        return None
    return DateToGive(entry, txn.occurrence_date)


def give(db: Session, found: Optional[DateToGive]) -> Optional[BillDueAgain]:
    """Give the date back once the payment is gone, uncommitted. What the app is told."""
    if found is None:
        return None
    entry, day = found.entry, found.occurrence.date()
    autopay_was_on = bool(entry.auto_post_enabled)
    give_back(entry, found.occurrence)
    db.flush()
    moved = load_entry_overrides(db, [entry.id]).get(entry.id)
    return BillDueAgain(entry_id=entry.id, due_date=effective(moved, day),
                        autopay_off=autopay_was_on)
