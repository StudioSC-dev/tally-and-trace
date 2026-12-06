"""Edit one statement's dates from the printed statement (STU-827).

``POST /cards/{account_id}/statements/{close_date}/dates`` (docs/statement-dates.md).
A statement has two boundaries: its close, and its start, which is the day after
the previous statement's close. Editing the start moves the previous close;
editing the close moves this one. Each actual close is stored per card and month
(``card_statement_close_overrides``); a close back on its usual day deletes its row.

1. Locks, in ``core/locking.py`` order (``close_day_change._lock``): the budget
   lock of every creator of a card installment charged on the close
   (``recurring_kinds.is_normalised_installment``, any state), each such entry,
   each linked row, then the card.
2. ``plan``: the statement (404 unless ``close`` is the actual close of a closed
   statement or of the open one) and the proposed closes, read fresh (never from
   the request cache). 422, nothing written, when a moved close is not in its own
   month or more than 7 days from its usual close (``statements
   .close_override_problems``), a closed statement's close would not stay before
   today, or the open statement's close would be before today.
3. ``apply``, in a savepoint: write the override rows; move each printed due,
   minimum due and reconciliation from the old close to the new close; re-date
   each linked card installment row charged on an old close onto the new close
   (``installment_redate.redate_row``; its ``occurrence_date`` is kept), except
   on an occurrence with an explicit forced date, which wins, and a row linked
   by hand with no ``occurrence_date`` (checked for its posting date, never
   re-dated); then
   ``statements_store.reset_cards`` in the same transaction. The rows are
   placed on their statements before and after (``statements.statement_history``
   under the old and the new closes), so the report shows each changed
   statement's period, total and line count, and each row that changes statement.
4. Refusals (409, the savepoint rolled back): a printed due not after its new
   close or out of order with its neighbours (``due_override_conflicts``); a
   moved row's target already taken; a re-dated row posted after its new close,
   or another linked row of the moved month's occurrence whose posting date
   moves it off the statement (posted after the new close, on or before the old);
   an explicit forced date on a neighbouring occurrence out of order with the
   new close (``payment_dates.in_order``); a new date outside the record dates;
   and, on a save without ``accept_history_shift``, a reconciled or paid closed
   statement whose rows or total change. A dry run always rolls back.
"""
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Dict, List, Optional, Tuple

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.time import manila_day
from app.models.account import Account
from app.models.budget_entry import BudgetEntry
from app.models.card_statement_close_override import CardStatementCloseOverride
from app.models.card_statement_due_override import CardStatementDueOverride
from app.models.card_statement_minimum import CardStatementMinimum
from app.models.statement_reconciliation import StatementReconciliation
from app.models.transaction import Transaction
from app.services.statements import (
    Closes, _month_step, _read_close_overrides, _read_due_overrides, actual_close,
    close_override_problems, due_override_conflicts, resolve_cycle_fields, statement_close,
    statement_history, usual_close)

Month = Tuple[int, int]

# A field the request left out (``StatementDatesChange.model_fields_set``): its boundary stays.
UNCHANGED = object()

NOT_FOUND = "Statement not found"
NO_CYCLE = "This card has no statement cycle (set its closing day)"
CLOSED_STAYS_PAST = "A closed statement's close must stay before today"
OPEN_NOT_PAST = "The open statement cannot close before today"
PREVIOUS_STAYS_PAST = "The previous statement's close must stay before today"
NEEDS_ACK = ("This changes a statement that is reconciled or paid. Confirm the change to "
             "save it")


def _text(day: date) -> str:
    return f"{day:%b} {day.day}, {day.year}"


# --- the period fields of a statement ---------------------------------------------------------

def period_fields(card: Account, close: date, closes: Closes) -> dict:
    """``{period_start, usual_start, usual_close, close_overridden, start_overridden}``
    (dates as ISO text) of the card's statement closing on ``close``, an actual
    close under ``closes``. StatementDue and the open cycle carry them."""
    close_day = resolve_cycle_fields(card)[0]
    y, m = close.year, close.month
    py, pm = _month_step(y, m, -1)
    usual = usual_close(close_day, y, m)
    previous = actual_close(close_day, closes, py, pm)
    previous_usual = usual_close(close_day, py, pm)
    return {
        "period_start": (previous + timedelta(days=1)).isoformat(),
        "usual_start": (previous_usual + timedelta(days=1)).isoformat(),
        "usual_close": usual.isoformat(),
        "close_overridden": close != usual,
        "start_overridden": previous != previous_usual,
    }


# --- locks ------------------------------------------------------------------------------------

def _close_installments(db: Session, card: Optional[Account]) -> List[BudgetEntry]:
    """Every card installment on ``card`` charged on the close, any state, any
    creator's, in id order: the entries whose rows may sit on a moved close."""
    from app.services.recurring_kinds import is_normalised_installment

    if card is None:
        return []
    rows = (db.query(BudgetEntry).filter(BudgetEntry.account_id == card.id)
            .order_by(BudgetEntry.id).all())
    return [e for e in rows if is_normalised_installment(e, card)]


def lock(db: Session, card_id: int) -> Tuple[Account, List[int]]:
    """Take every lock the edit needs (module docstring, step 1); ``(card, entry
    ids)``. 409 when the installments or their rows changed while being locked."""
    from app.services import close_day_change

    try:
        card, entry_ids = close_day_change._lock(db, card_id, _close_installments)
    except close_day_change._Refused as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    if card is None:
        raise HTTPException(status_code=404, detail="Account not found")
    return card, entry_ids


# --- the proposal -----------------------------------------------------------------------------

@dataclass
class Proposal:
    """The statement and its closes before and after the edit."""
    card_id: int
    close_day: int
    today: date
    month: Month
    previous: Month
    before: Dict[Month, date]
    after: Dict[Month, date]

    def close(self, closes: Closes, key: Month) -> date:
        return actual_close(self.close_day, closes, *key)

    @property
    def changed(self) -> List[Month]:
        """The months whose actual close moves, oldest first."""
        return [key for key in (self.previous, self.month)
                if self.close(self.before, key) != self.close(self.after, key)]

    @property
    def affected(self) -> List[Month]:
        """The months whose statement period changes: each moved close's own and the next."""
        out = set()
        for key in self.changed:
            out.update((key, _month_step(*key, 1)))
        return sorted(out)


def plan(db: Session, card: Account, close: Optional[date], *, start=UNCHANGED,
         new_close=UNCHANGED, today: date) -> Proposal:
    """The proposed closes for the statement closing on ``close``. ``start`` and
    ``new_close`` are dates, None (the usual date) or ``UNCHANGED``. 400 for a card
    without a cycle, 404 unless ``close`` is a current statement's actual close,
    422 for a date the card cannot have (module docstring, step 2)."""
    fields = resolve_cycle_fields(card)
    if fields is None:
        raise HTTPException(status_code=400, detail=NO_CYCLE)
    close_day = fields[0]
    before = _read_close_overrides(db, [card.id])[card.id]
    try:
        current = close is not None and statement_close(card, close, closes=before) == close
    except (OverflowError, ValueError):  # a date at the calendar's end: no statement closes it
        current = False
    if not current or close > statement_close(card, today, closes=before):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    month = (close.year, close.month)
    previous = _month_step(*month, -1)
    after = dict(before)

    def put(key: Month, value: Optional[date]) -> None:
        if value is None or value == usual_close(close_day, *key):
            after.pop(key, None)
        else:
            after[key] = value

    if start is not UNCHANGED:
        if start == date.min:  # no day before it: a start no statement can have
            raise HTTPException(status_code=422, detail=(
                f"A start of {_text(start)} is out of range"))
        put(previous, None if start is None else start - timedelta(days=1))
    if new_close is not UNCHANGED:
        put(month, new_close)
    proposal = Proposal(card.id, close_day, today, month, previous, before, after)

    for key in proposal.changed:
        moved = proposal.close(after, key)
        usual = usual_close(close_day, *key)
        problems = close_override_problems(card, {key: moved}) if key in after else []
        for _, reason in problems:
            if key == previous:
                raise HTTPException(status_code=422, detail=(
                    f"A start of {_text(moved + timedelta(days=1))} means the previous "
                    f"statement closes on {_text(moved)}. {reason} ({_text(usual)})"))
            raise HTTPException(status_code=422, detail=f"{reason} ({_text(usual)})")
        if key == previous and moved >= today:
            raise HTTPException(status_code=422, detail=PREVIOUS_STAYS_PAST)
        if key == month and close < today and moved >= today:
            raise HTTPException(status_code=422, detail=CLOSED_STAYS_PAST)
        if key == month and close >= today and moved < today:
            raise HTTPException(status_code=422, detail=OPEN_NOT_PAST)
    return proposal


# --- the edit ---------------------------------------------------------------------------------

@dataclass
class Placed:
    """One statement as the rows place it: its total, rows and status.
    ``unconverted`` holds its foreign-currency rows with no stored rate (out of
    the total and the line count, as on the statement), each as
    ``(day, original amount, original currency)``."""
    total: Decimal = Decimal("0")
    rows: Dict[int, Tuple[date, Decimal]] = field(default_factory=dict)
    status: Optional[str] = None
    unconverted: Dict[int, Tuple[date, Decimal, str]] = field(default_factory=dict)


@dataclass
class Result:
    proposal: Proposal
    dry_run: bool
    status: str = "refused"  # "changed", "unchanged" or "refused"
    reasons: List[str] = field(default_factory=list)
    statements: List[dict] = field(default_factory=list)
    moved_rows: List[dict] = field(default_factory=list)
    redated: List[dict] = field(default_factory=list)
    rekeyed: Dict[str, int] = field(default_factory=lambda: {
        "due": 0, "minimum": 0, "reconciliation": 0})
    needs_acknowledgement: bool = False
    history_accepted: bool = False


def _placed(db: Session, card: Account, user, closes: Closes, due_overrides, today: date
            ) -> Tuple[Dict[Month, Placed], Dict[int, Transaction]]:
    """Each statement's total, rows, unconverted rows and status under ``closes``,
    by month, and the rows by id. A fresh walk of the card's rows
    (``statement_history``)."""
    from app.core.access import viewable_account_ids

    history = statement_history(db, card, datetime.combine(today, time()),
                                viewable_account_ids(db, user), due_overrides=due_overrides,
                                closes=closes)
    out: Dict[Month, Placed] = {}
    txns: Dict[int, Transaction] = {}
    for statement in history:
        close = statement["close"].date()
        placed = Placed(total=statement["balance"], status=statement["status"])
        for line in statement["lines"]:
            txn = line["transaction"]
            txns[txn.id] = txn
            placed.rows[txn.id] = (line["date"].date(), line["amount"])
        for line in statement.get("unconverted", ()):
            txn = line["transaction"]
            txns[txn.id] = txn
            placed.unconverted[txn.id] = (line["date"].date(), line["original_amount"],
                                          line["original_currency"])
        out[(close.year, close.month)] = placed
    return out, txns


def _rekey(db: Session, card: Account, proposal: Proposal, due_overrides: Dict[date, date],
           result: Result) -> Dict[date, date]:
    """Move each printed due, minimum due and reconciliation from its old close to
    the new close of the same month (refusals added to ``result``); the printed
    dues after the move."""
    moves = {proposal.close(proposal.before, key): proposal.close(proposal.after, key)
             for key in proposal.changed}
    new_dues = {moves.get(close, close): due for close, due in due_overrides.items()}
    reasons = result.reasons
    late = False
    for old, new in moves.items():
        if old in due_overrides and due_overrides[old] <= new:
            late = True
            reasons.append(f"The printed due date {_text(due_overrides[old])} would not be "
                           f"after the new close {_text(new)}. Change the due date first")
    if not late:
        for close in due_override_conflicts(card, new_dues, closes=proposal.after):
            reasons.append(f"The printed due date of the statement closing {_text(close)} "
                           "would be out of order with the statements before and after it. "
                           "Change that due date first")
    tables = (("due", "printed due date", CardStatementDueOverride,
               CardStatementDueOverride.account_id),
              ("minimum", "minimum amount due", CardStatementMinimum,
               CardStatementMinimum.account_id),
              ("reconciliation", "reconciliation", StatementReconciliation,
               StatementReconciliation.card_id))
    for kind, label, model, owner in tables:
        for old, new in moves.items():
            rows = db.query(model).filter(owner == card.id, model.statement_close == old)
            count = rows.count()
            if not count:
                continue
            taken = db.query(model).filter(owner == card.id,
                                           model.statement_close == new).count()
            if taken:
                reasons.append(f"A {label} is already stored for the statement closing "
                               f"{_text(new)}")
                continue
            result.rekeyed[kind] += count
            if not reasons:
                rows.update({model.statement_close: new}, synchronize_session=False)
    return new_dues


def _write_closes(db: Session, user, card: Account, proposal: Proposal) -> None:
    for key in proposal.changed:
        cycle_month = date(key[0], key[1], 1)
        if key not in proposal.after:
            db.query(CardStatementCloseOverride).filter(
                CardStatementCloseOverride.account_id == card.id,
                CardStatementCloseOverride.cycle_month == cycle_month,
            ).delete(synchronize_session=False)
            continue
        statement = pg_insert(CardStatementCloseOverride).values(
            account_id=card.id, cycle_month=cycle_month, close_date=proposal.after[key],
            created_by_actor=user.id)
        db.execute(statement.on_conflict_do_update(
            constraint="uq_card_statement_close_overrides_account_month",
            set_={"close_date": statement.excluded.close_date,
                  "created_by_actor": statement.excluded.created_by_actor,
                  "updated_at": func.now()}))


def _redate_installments(db: Session, card: Account, entry_ids: List[int], proposal: Proposal,
                         result: Result) -> None:
    """Re-date each linked row of a card installment charged on an old close onto
    the new close of that month (module docstring, steps 3 and 4)."""
    from app.core.record_dates import refuse_record_date
    from app.services.forecast import _linked_rows
    from app.services.installment_redate import _on, redate_row
    from app.services.payment_dates import in_order, load_forced_dates
    from app.services.recurrence import canon

    forced = load_forced_dates(db, entry_ids)
    for entry_id in entry_ids:
        explicit = forced.get(entry_id) or {}
        linked = _linked_rows(db, [entry_id], occurrence_match=True)
        for key in proposal.changed:
            nominal = usual_close(proposal.close_day, *key)
            old, new = proposal.close(proposal.before, key), proposal.close(proposal.after, key)
            if nominal in explicit:  # an explicit forced date wins; its rows stay
                continue
            around = [_month_step(*key, -1), _month_step(*key, 1)]
            nominals = [usual_close(proposal.close_day, *k) for k in around]
            if any(n in explicit for n in nominals):
                before_it, after_it = (explicit.get(n, proposal.close(proposal.after, k))
                                       for n, k in zip(nominals, around))
                if not in_order(before_it, new, after_it):
                    result.reasons.append(
                        f"A forced payment date of installment {entry_id} next to "
                        f"{_text(nominal)} would be out of order with the new close "
                        f"{_text(new)}. Change that payment date first")
            for _, day, txn_id, _ in linked:
                # ``day`` is the occurrence the row stands for, else its own date.
                if canon(day).date() not in (nominal, old):
                    continue
                txn = db.get(Transaction, txn_id)
                if txn is None or txn.account_id != card.id:
                    continue
                on_old = canon(txn.transaction_date).date() == old
                if txn.occurrence_date is not None:
                    # Every row standing for this month's occurrence, whatever its own
                    # date: one dated before the close can still be posted after it.
                    if canon(txn.occurrence_date).date() != nominal:
                        continue
                elif not on_old:
                    continue  # linked by hand: only a row on the old close is this month's
                posted = (manila_day(txn.posting_date)
                          if txn.is_posted and txn.posting_date is not None else None)
                # A row on the old close is re-dated onto the new one: refused when
                # posted after it. A row dated off the close keeps its date: refused
                # only when its posting date (the day that bills it, not before its
                # own) is what moves it off this statement, from on or before the old
                # close to after the new one.
                if posted is not None and (
                        posted > new if on_old
                        else (new < posted <= old
                              and posted >= canon(txn.transaction_date).date())):
                    result.reasons.append(
                        f"Installment payment {txn.id} was posted on "
                        f"{_text(posted)}, after the new close "
                        f"{_text(new)}")
                    continue
                if txn.occurrence_date is None or not on_old:
                    # Linked by hand, standing for no occurrence (which occurrence it
                    # pays is not known), or dated off the close: checked above, never
                    # re-dated.
                    continue
                try:
                    refuse_record_date(new)
                except HTTPException as exc:
                    result.reasons.append(f"{exc.detail} ({_text(new)})")
                    continue
                result.redated.append({"transaction_id": txn.id, "old_date": old,
                                       "new_date": new})
                redate_row(db, txn, _on(txn.transaction_date, new))


def _compare(db: Session, user, proposal: Proposal, before: Dict[Month, Placed],
             after: Dict[Month, Placed], txns: Dict[int, Transaction],
             reconciled: set, result: Result) -> None:
    """The report's statements and moved rows; whether the edit needs acknowledgement."""
    from app.core.redaction import Redactor

    today = proposal.today
    where_before = {txn: key for key, placed in before.items()
                    for txn in (*placed.rows, *placed.unconverted)}
    where_after = {txn: key for key, placed in after.items()
                   for txn in (*placed.rows, *placed.unconverted)}
    moved = sorted(txn for txn in set(where_before) | set(where_after)
                   if where_before.get(txn) != where_after.get(txn))
    redactor = Redactor(db, user)
    redactor.prepare([txns[t] for t in moved if t in txns])
    for txn in moved:
        if txn not in where_before or txn not in where_after:
            continue
        now = after[where_after[txn]]
        if txn in now.rows:
            day, amount = now.rows[txn]
            figures = {"amount": float(amount)}
        else:  # no stored rate: its face, as the statement detail's unconverted lines
            day, original, currency = now.unconverted[txn]
            figures = {"amount": None, "original_amount": float(original),
                       "original_currency": getattr(currency, "value", currency)}
        result.moved_rows.append({
            "transaction_id": txn, "day": day,
            "description": redactor.display_description(txns[txn]) or "",
            **figures,
            "from_close": proposal.close(proposal.before, where_before[txn]),
            "to_close": proposal.close(proposal.after, where_after[txn])})
    empty = Placed()
    for key in proposal.affected:
        was, now = before.get(key, empty), after.get(key, empty)
        close_before = proposal.close(proposal.before, key)
        previous = _month_step(*key, -1)
        closed = close_before < today
        is_reconciled = closed and close_before in reconciled
        # An empty statement owes nothing either; only one that held rows counts as paid.
        paid = closed and was.status == "paid" and bool(was.rows)
        shifted = (set(was.rows) != set(now.rows) or was.total != now.total
                   or set(was.unconverted) != set(now.unconverted))
        needs = (is_reconciled or paid) and shifted
        result.needs_acknowledgement = result.needs_acknowledgement or needs
        result.statements.append({
            "close_before": close_before,
            "close_after": proposal.close(proposal.after, key),
            "period_start_before": proposal.close(proposal.before, previous) + timedelta(days=1),
            "period_start_after": proposal.close(proposal.after, previous) + timedelta(days=1),
            "total_before": float(was.total), "total_after": float(now.total),
            "line_count_before": len(was.rows), "line_count_after": len(now.rows),
            "reconciled": is_reconciled, "paid": paid, "needs_acknowledgement": needs})


def apply(db: Session, user, card: Account, entry_ids: List[int], proposal: Proposal, *,
          accept_history_shift: bool, dry_run: bool) -> Result:
    """Make the edit inside a savepoint of the caller's transaction (module
    docstring, steps 3 and 4): kept for a save that is not refused, rolled back
    for a dry run or a refusal. Nothing is committed here."""
    from app.services import statements_store
    from app.services.statement_reconcile_apply import reconciled_closes

    result = Result(proposal=proposal, dry_run=dry_run,
                    history_accepted=accept_history_shift)
    if not proposal.changed:
        result.status = "unchanged"
        return result
    due_overrides = _read_due_overrides(db, [card.id])[card.id]
    reconciled = set(reconciled_closes(db, card.id))
    before, txns = _placed(db, card, user, proposal.before, due_overrides, proposal.today)
    savepoint = db.begin_nested()
    try:
        _write_closes(db, user, card, proposal)
        new_dues = _rekey(db, card, proposal, due_overrides, result)
        _redate_installments(db, card, entry_ids, proposal, result)
        db.flush()
        statements_store.reset_cards(db, [card.id])
        db.expire_all()  # the "after" walk reads the written rows as stored
        after, txns_after = _placed(db, card, user, proposal.after, new_dues, proposal.today)
        _compare(db, user, proposal, before, after, {**txns, **txns_after}, reconciled, result)
    except Exception:
        savepoint.rollback()
        raise
    if result.needs_acknowledgement and not accept_history_shift and not dry_run:
        result.reasons.append(NEEDS_ACK)
    if result.reasons or dry_run:
        savepoint.rollback()
        db.expire_all()
    else:
        savepoint.commit()
    result.status = "refused" if result.reasons else "changed"
    return result


def report(result: Result) -> dict:
    """The ``StatementDatesReport`` body of ``result``."""
    proposal = result.proposal
    usual = usual_close(proposal.close_day, *proposal.month)
    usual_previous = usual_close(proposal.close_day, *proposal.previous)
    return {
        "card_id": proposal.card_id,
        "dry_run": result.dry_run,
        "changed": result.status == "changed",
        "refused": result.status == "refused",
        "reasons": list(result.reasons),
        "close_date_before": proposal.close(proposal.before, proposal.month),
        "close_date_after": proposal.close(proposal.after, proposal.month),
        "period_start": proposal.close(proposal.after, proposal.previous) + timedelta(days=1),
        "usual_start": usual_previous + timedelta(days=1),
        "usual_close": usual,
        "statements": result.statements,
        "moved_rows": result.moved_rows,
        "redated_installment_rows": result.redated,
        "rekeyed": dict(result.rekeyed),
        "needs_acknowledgement": result.needs_acknowledgement,
        "history_shift_accepted": result.history_accepted,
    }
