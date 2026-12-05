"""Forced payment dates (``payment_date_overrides``).

The schedule's date (the nominal date) is an occurrence's identity and never
moves: every link, the schedule's advance and every loan settlement read it. A
forced date is the occurrence's effective date, which alone decides when it is
due, shown, overdue and posted.

A forced date stays within ``OVERRIDE_REACH`` of the nominal date and strictly
between the effective dates of the neighbouring occurrences, so the due
occurrences of a schedule are always a prefix of it and "oldest first" holds.
A walker extends by the reach, on records that have overrides only, and then
filters on the effective date, so an occurrence forced into a window is found.

A card's moved statement close (``card_statement_close_overrides``, STU-827) acts
as a forced date for every card installment charged on the close
(``recurring_kinds.is_normalised_installment``): its occurrence on the usual close
of that month is effective on the actual close. ``load_entry_overrides`` merges
those moves in, so every reader of effective dates follows the real close; an
explicit forced date on the same nominal day wins. ``load_forced_dates`` reads the
explicit ones only, for the code that sets, clears or refuses them.

Nothing here imports the forecast: the forecast and the loans service read it.
"""
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Dict, Iterable, List, Optional

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.record_dates import refuse_record_date
from app.models.payment_date_override import PaymentDateOverride

OVERRIDE_REACH = timedelta(days=31)

OUTSIDE_REACH = "A forced date must stay within 31 days of the scheduled date"
OUT_OF_ORDER = "A forced date must fall between the dates of the payments before and after it"
CLEAR_OUT_OF_ORDER = ("Clearing it would put this payment on or past a neighbouring payment's "
                      "forced date; change that one first")

Moved = Dict[date, date]  # nominal date -> effective date, for one entry or loan


def _load(db: Session, column, ids: Iterable[Optional[int]]) -> Dict[int, Moved]:
    ids = {i for i in ids if i is not None}
    out: Dict[int, Moved] = defaultdict(dict)
    if not ids:
        return out
    rows = db.query(column, PaymentDateOverride.occurrence_date,
                    PaymentDateOverride.effective_date).filter(column.in_(ids)).all()
    for owner, nominal, forced in rows:
        out[owner][nominal] = forced
    return out


def _load_once(db: Session, kind: str, column, ids: Iterable[Optional[int]],
               universe=None) -> Dict[int, Moved]:
    """``_load``, each id read once per request with a context
    (``app/core/context.py``), the request's ``universe`` read with the first."""
    from app.core.context import context_of

    ctx = context_of(db)
    if ctx is None:
        return _load(db, column, ids)
    found = ctx.by_id(kind, ids, lambda wanted: _load(db, column, wanted),
                      universe=(lambda: universe(ctx)) if universe is not None else None)
    out: Dict[int, Moved] = defaultdict(dict)
    for owner, moved in found.items():
        if moved:
            out[owner] = dict(moved)
    return out


def load_forced_dates(db: Session, entry_ids: Iterable[int]) -> Dict[int, Moved]:
    """The explicit forced dates (``payment_date_overrides``) only:
    ``{entry id: {nominal: effective}}``; an entry with none is missing or empty.
    In a request with a context, every entry the request may walk is read at once
    (``_entry_dates``)."""
    found = _entry_dates(db, entry_ids)
    if found is None:
        return _load(db, PaymentDateOverride.budget_entry_id, entry_ids)
    out: Dict[int, Moved] = defaultdict(dict)
    for owner, held in found.items():
        if held and held[0]:
            out[owner] = dict(held[0])
    return out


def _entry_dates(db: Session, entry_ids: Iterable[Optional[int]]):
    """In a request with a context, ``{entry id: (explicit forced dates, whether its
    card has a moved close)}`` (None for an entry with neither), each entry read
    once and every entry the request may walk (``RequestContext.entry_ids``) with
    the first, both in one query; None without a context."""
    from app.core.context import context_of

    ctx = context_of(db)
    if ctx is None:
        return None
    return ctx.by_id("entry_dates", entry_ids, lambda wanted: _read_entry_dates(db, wanted),
                     universe=lambda: ctx.entry_ids())


def _read_entry_dates(db: Session, ids: List[int]) -> Dict[int, tuple]:
    from sqlalchemy import Date, literal, select, union_all

    from app.models.budget_entry import BudgetEntry
    from app.models.card_statement_close_override import CardStatementCloseOverride

    if not ids:
        return {}
    forced, moved = PaymentDateOverride, CardStatementCloseOverride
    query = union_all(
        select(forced.budget_entry_id, forced.occurrence_date, forced.effective_date)
        .where(forced.budget_entry_id.in_(ids)),
        select(BudgetEntry.id, literal(None, Date), literal(None, Date)).where(
            BudgetEntry.id.in_(ids),
            select(moved.id).where(moved.account_id == BudgetEntry.account_id).exists()))
    out: Dict[int, tuple] = {}
    for owner, nominal, effective_on in db.execute(query):
        explicit, flagged = out.get(owner, ({}, False))
        if nominal is None:
            flagged = True
        else:
            explicit[nominal] = effective_on
        out[owner] = (explicit, flagged)
    return out


def load_entry_overrides(db: Session, entry_ids: Iterable[int]) -> Dict[int, Moved]:
    """``{entry id: {nominal: effective}}``: the explicit forced dates
    (``load_forced_dates``) over the close moves (``load_close_moves``), so an
    explicit forced date on a nominal day wins. An entry with neither is missing
    or empty."""
    entry_ids = list(entry_ids)
    explicit = load_forced_dates(db, entry_ids)
    moves = load_close_moves(db, entry_ids)
    if not moves:
        return explicit
    out: Dict[int, Moved] = defaultdict(dict)
    for owner, moved in explicit.items():
        if moved:
            out[owner] = dict(moved)
    for owner, moved in moves.items():
        out[owner] = {**moved, **out.get(owner, {})}
    return out


def load_close_moves(db: Session, entry_ids: Iterable[Optional[int]]) -> Dict[int, Moved]:
    """``{entry id: {usual close: actual close}}`` for each card installment charged
    on the close (``recurring_kinds.is_normalised_installment``) whose card has a
    moved close (STU-827), every moved month of the card; other entries are missing.

    In a request with a context whether an entry's card has a moved close is read
    with its forced dates (``_entry_dates``), so a request whose cards have none
    reads nothing more.
    """
    from app.core.context import context_of
    from app.models.budget_entry import BudgetEntry
    from app.models.card_statement_close_override import CardStatementCloseOverride

    ids = list(dict.fromkeys(i for i in entry_ids if i is not None))
    if not ids:
        return {}
    found = _entry_dates(db, ids)
    if found is None:
        flagged = [i for (i,) in db.query(BudgetEntry.id).filter(
            BudgetEntry.id.in_(ids),
            db.query(CardStatementCloseOverride.id).filter(
                CardStatementCloseOverride.account_id == BudgetEntry.account_id).exists())]
        return _moves_for(db, flagged)
    flagged = [i for i in ids if found.get(i) and found[i][1]]
    if not flagged:
        return {}
    moves = context_of(db).by_id("close_moves", flagged,
                                 lambda wanted: _moves_for(db, wanted))
    return {i: dict(m) for i, m in moves.items() if m}


def _moves_for(db: Session, ids: List[int]) -> Dict[int, Moved]:
    """The close moves of the entries ``ids``, whose cards have a moved close."""
    from app.models.account import Account
    from app.models.budget_entry import BudgetEntry
    from app.services.recurring_kinds import is_normalised_installment
    from app.services.statements import (
        load_close_overrides, resolve_cycle_fields, usual_close)

    if not ids:
        return {}
    entries = [e for e in (db.get(BudgetEntry, i) for i in ids) if e is not None]
    closes = load_close_overrides(db, {e.account_id for e in entries})
    out: Dict[int, Moved] = {}
    for entry in entries:
        card = db.get(Account, entry.account_id)
        if not is_normalised_installment(entry, card):
            continue
        close_day = resolve_cycle_fields(card)[0]
        moved = {usual: actual for usual, actual in (
            (usual_close(close_day, y, m), actual)
            for (y, m), actual in closes.get(card.id, {}).items()) if actual != usual}
        if moved:
            out[entry.id] = moved
    return out


def default_effective(db: Session, entry_id: int, day: date) -> date:
    """The effective date of the occurrence on the nominal ``day`` with no explicit
    forced date: its close move (``load_close_moves``), else ``day`` itself."""
    return load_close_moves(db, [entry_id]).get(entry_id, {}).get(day, day)


def load_loan_overrides(db: Session, loan_ids: Iterable[int]) -> Dict[int, Moved]:
    """``{loan id: {nominal due date: effective}}``; a loan with none is missing or empty."""
    return _load_once(db, "loan_overrides", PaymentDateOverride.loan_account_id, loan_ids)


def effective(moved: Optional[Moved], day: date) -> date:
    """The effective date of the occurrence on the nominal ``day``."""
    return moved.get(day, day) if moved else day


def effective_at(moved: Optional[Moved], when: datetime) -> datetime:
    """``effective`` of a datetime occurrence, keeping its time of day."""
    return datetime.combine(effective(moved, when.date()), when.time())


def extend(end: datetime) -> datetime:
    """``end`` plus the reach, clamped so ``datetime.max`` cannot overflow."""
    try:
        return end + OVERRIDE_REACH
    except OverflowError:
        return datetime.max


def in_order(previous: Optional[date], day: date, following: Optional[date],
             overlap: bool = False) -> bool:
    """Whether ``day`` falls strictly between its neighbours (None: no neighbour).
    With ``overlap`` it may also equal the following one's date, never the previous."""
    return ((previous is None or previous < day)
            and (following is None or day < following or (overlap and day == following)))


def refuse_forced_date(nominal: date, forced: date, previous: Optional[date],
                       following: Optional[date], overlap: bool = False) -> None:
    """422 for a forced date past the reach, out of order or outside the record dates.
    ``overlap`` lets it land on the following occurrence's date."""
    if abs(forced - nominal) > OVERRIDE_REACH:
        raise HTTPException(status_code=422, detail=OUTSIDE_REACH)
    if not in_order(previous, forced, following, overlap):
        raise HTTPException(status_code=422, detail=OUT_OF_ORDER)
    refuse_record_date(forced)


def _owner_filter(budget_entry_id: Optional[int], loan_account_id: Optional[int]):
    if budget_entry_id is not None:
        return PaymentDateOverride.budget_entry_id == budget_entry_id
    return PaymentDateOverride.loan_account_id == loan_account_id


def set_override(db: Session, actor_id: int, nominal: date, forced: date, *,
                 budget_entry_id: Optional[int] = None,
                 loan_account_id: Optional[int] = None) -> None:
    """Insert or replace one override, without committing. The caller holds the record's lock."""
    statement = pg_insert(PaymentDateOverride).values(
        budget_entry_id=budget_entry_id, loan_account_id=loan_account_id,
        occurrence_date=nominal, effective_date=forced, created_by_actor=actor_id)
    db.execute(statement.on_conflict_do_update(
        constraint=("uq_payment_date_overrides_entry_occurrence" if budget_entry_id is not None
                    else "uq_payment_date_overrides_loan_occurrence"),
        set_={"effective_date": statement.excluded.effective_date,
              "created_by_actor": statement.excluded.created_by_actor,
              "updated_at": func.now()}))


def clear_override(db: Session, nominal: date, *, budget_entry_id: Optional[int] = None,
                   loan_account_id: Optional[int] = None) -> None:
    """Delete one override if it exists, without committing."""
    db.query(PaymentDateOverride).filter(
        _owner_filter(budget_entry_id, loan_account_id),
        PaymentDateOverride.occurrence_date == nominal,
    ).delete(synchronize_session=False)


def clear_all(db: Session, *, budget_entry_id: Optional[int] = None,
              loan_account_id: Optional[int] = None) -> None:
    """Delete a record's overrides, without committing: its schedule changed, so
    the dates they were validated against are gone."""
    db.query(PaymentDateOverride).filter(
        _owner_filter(budget_entry_id, loan_account_id),
    ).delete(synchronize_session=False)
