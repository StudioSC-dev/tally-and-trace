"""Undo of a payment recorded with Mark paid (STU-1020).

What the schedule was is known only when the payment is recorded, so Mark paid keeps it with
its ``Idempotency-Key``, in the private replay metadata (``record``). Undo reads it there. A
key without it can't be undone: a payment that was held, already there, on another account
or a transfer, or one saved before this existed. The state from before is never worked out
from the entry as it is. Deleting the payment does that instead (``bill_due_again.py``):
it gives back only the payment's own date, and turns autopay off.

Undo is refused once the payment or the entry changed. That is what ``posting.undo_cascade``
compares, with two differences: the payment's own ``updated_at`` counts too, and so does
every payment tied to the entry, whatever account it is on. The caller may not see all of
those, so only a digest of them is kept and the refusal says nothing about them.
"""
import hashlib
import json
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.access import RecordAccess
from app.core.idempotency import RETENTION
from app.core.time import utc_now
from app.models.budget_entry import BudgetEntry
from app.models.idempotency_key import IdempotencyKey
from app.models.transaction import Transaction, TransactionType
from app.models.user import User
from app.services.forecast import _linked_rows, _naive
from app.services.posting import _forced, _iso, _schedule_state

NOTHING_MESSAGE = "There is nothing to undo"
CHANGED_MESSAGE = "This payment or its bill changed, so it can't be undone"
META = "undo"  # the part of a Mark paid key's replay metadata this module writes and reads


def before(entry: BudgetEntry) -> dict:
    """What a payment changes on ``entry``, as it is before one is recorded."""
    return {"next_occurrence": _naive(entry.next_occurrence).isoformat(),
            "max_occurrences": entry.max_occurrences, "is_active": entry.is_active}


def _tied(db: Session, entry: BudgetEntry) -> str:
    """A digest of the payments tied to ``entry``: which, on what day, posted or not."""
    rows = sorted([txn_id, _naive(when).date().isoformat(), is_posted]
                  for _, when, txn_id, is_posted in _linked_rows(db, [entry.id], any_account=True))
    return hashlib.sha256(json.dumps(rows).encode()).hexdigest()


def _entry_state(db: Session, entry: BudgetEntry) -> dict:
    return {"version": _iso(entry.updated_at), "is_active": entry.is_active,
            "schedule": _schedule_state(entry, _forced(db, entry)), "tied": _tied(db, entry)}


def payment_ref(txn: Transaction) -> dict:
    """What ``may_delete`` needs once the payment is gone."""
    return {"id": txn.id, "account_id": txn.account_id, "creator": txn.user_id}


def record(db: Session, entry: BudgetEntry, txn: Transaction, previous: dict) -> dict:
    """What Mark paid keeps with its key: the entry as it was (``before``) and as the
    payment left it, and the payment. Both are flushed, and ``txn`` is as stored."""
    db.refresh(entry)
    return {"entry_id": entry.id, "before": previous, "after": _entry_state(db, entry),
            "payment": payment_ref(txn), "payment_version": _iso(txn.updated_at)}


def find(db: Session, user: User, key: uuid.UUID, entry_id: int) -> Optional[dict]:
    """The ``record`` kept with ``user``'s ``key`` for a payment of the entry, or None. The
    age is checked here: an old key stays until the daily job deletes it."""
    meta = db.execute(
        select(IdempotencyKey.replay_meta)
        .where(IdempotencyKey.user_id == user.id, IdempotencyKey.key == key,
               IdempotencyKey.created_at >= func.now() - RETENTION)
    ).scalar_one_or_none()
    kept = (meta or {}).get(META)
    return kept if kept is not None and kept["entry_id"] == entry_id else None


def may_delete(db: Session, user: User, txn: Optional[Transaction], ref: dict) -> bool:
    """Whether ``user`` may delete the payment now: the row's own rule, or once it is gone
    (``txn`` None) the same rule on the account and creator it had."""
    if txn is None:
        txn = Transaction(user_id=ref["creator"], account_id=ref["account_id"],
                          transaction_type=TransactionType.DEBIT, is_posted=True)
    return RecordAccess(db, user).permissions(txn)["can_delete"]


def changed(db: Session, entry: BudgetEntry, txn: Optional[Transaction], kept: dict) -> bool:
    """Whether the payment or the entry is no longer as Mark paid left them."""
    return (txn is None or _iso(txn.updated_at) != kept["payment_version"]
            or _entry_state(db, entry) != kept["after"])


def restore(entry: BudgetEntry, previous: dict) -> None:
    """Put back what ``before`` kept."""
    entry.next_occurrence = datetime.fromisoformat(previous["next_occurrence"])
    entry.max_occurrences = previous["max_occurrences"]
    entry.is_active = previous["is_active"]
    entry.updated_at = utc_now()
