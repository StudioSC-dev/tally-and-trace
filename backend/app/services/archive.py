"""Archiving finished card installments (STU-826).

A finished installment is a card installment (``recurring_kinds.is_card_installment``)
whose last payment is recorded: ``end_mode`` "after_occurrences", no payment left
(``max_occurrences`` 0) and inactive. It is archived when the user archived it
(``archive_state`` "archived"), or automatically when ``archive_state`` is null and
Manila's month is later than the month of its last payment. "kept" (Unarchive) never
archives automatically.

Automatic archiving is computed when a response is built: no job writes it, and the
stored ``archive_state`` stays null. The last payment day is the later of the
entry's latest linked day (``forecast.latest_linked_days``, the rows
``occurrences_paid`` counts) and its ``next_occurrence``, both read as calendar dates.

A budget-entry edit or a statement unpost that leaves the schedule live again
(``forget_if_live``), or an edit that makes the entry a bill
(``forget_unless_finished``), clears the stored choice, so a revived plan is never hidden and
starts automatic when it finishes again. Only the schedule decides that: an account
change that makes the entry another kind keeps the choice, and while the entry is not
an installment it is simply never archived.
"""
from datetime import date
from typing import Dict, Optional

from sqlalchemy.orm import Session

from app.core.context import context_of
from app.core.time import manila_today
from app.models.account import Account
from app.models.budget_entry import BudgetEntry
from app.services.forecast import latest_linked_days
from app.services.recurring_kinds import is_card_installment

ARCHIVED = "archived"
KEPT = "kept"


def _schedule_finished(entry: BudgetEntry) -> bool:
    return (entry.end_mode == "after_occurrences" and entry.max_occurrences == 0
            and not entry.is_active)


def is_finished(entry: BudgetEntry, account: Optional[Account]) -> bool:
    """Whether ``entry`` is a finished card installment, the only entry that archives."""
    return _schedule_finished(entry) and is_card_installment(entry, account)


def last_payment_day(entry: BudgetEntry, latest_linked: Optional[date]) -> date:
    """The later of the latest linked day and ``next_occurrence``, as calendar dates."""
    scheduled = entry.next_occurrence.replace(tzinfo=None).date()
    return scheduled if latest_linked is None else max(scheduled, latest_linked)


def is_archived(entry: BudgetEntry, last_day: date, today: date) -> bool:
    """Whether a finished installment is archived on Manila's ``today``."""
    if entry.archive_state == ARCHIVED:
        return True
    if entry.archive_state == KEPT:
        return False
    return (today.year, today.month) > (last_day.year, last_day.month)


def today_of(db: Session) -> date:
    """The request's Manila day (``RequestContext.today``), else Manila's today."""
    ctx = context_of(db)
    return ctx.today if ctx is not None else manila_today()


def archived_flags(db: Session, entries) -> Dict[int, bool]:
    """``{entry id: archived}`` for ``entries``. Accounts and linked days are read
    only for the entries whose schedule has finished, in one query each."""
    entries = list(entries)
    flags = {e.id: False for e in entries}
    candidates = [e for e in entries if _schedule_finished(e)]
    if not candidates:
        return flags
    account_ids = {e.account_id for e in candidates if e.account_id is not None}
    accounts = ({a.id: a for a in db.query(Account).filter(Account.id.in_(account_ids))}
                if account_ids else {})
    finished = [e for e in candidates if is_finished(e, accounts.get(e.account_id))]
    if not finished:
        return flags
    latest = latest_linked_days(db, finished)
    today = today_of(db)
    for e in finished:
        flags[e.id] = is_archived(e, last_payment_day(e, latest[e.id]), today)
    return flags


def forget_if_live(entry: BudgetEntry) -> None:
    """Clear the stored archive choice when the schedule is no longer finished."""
    if entry.archive_state is not None and not _schedule_finished(entry):
        entry.archive_state = None


def forget_unless_finished(entry: BudgetEntry, account: Optional[Account]) -> None:
    """Clear the stored archive choice when ``entry`` is no longer a finished installment
    (a budget-entry edit that revived it or made it a bill)."""
    if entry.archive_state is not None and not is_finished(entry, account):
        entry.archive_state = None
