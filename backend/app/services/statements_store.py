"""Stored closed card statements, kept current by write-through (STU-601, PERF-6).

The design and the operating notes are in ``docs/statements-store.md``. In short:

- ``card_statements`` holds, per credit card, one row per **closed** cycle (close
  before the Manila day of the read) from the cycle holding its first posted line
  item through ``card_statement_state.materialized_through``, empty cycles
  included: the cycle's line-item balance and line count. A closed cycle holds
  posted rows only (an unposted row sits on the cycle open on the day it is read,
  ``statements.statement_day``), so those figures depend on no reader, no day and
  no exchange rate. Dues, payments, owed, status and the rest are computed on read.
- Reads (``read_card_rows``) take the stored cycles through a bound and replay
  only the rows placed after it, plus the payments. When the last closed cycle is
  past ``materialized_through`` (time closed a cycle; nothing was written), the
  read first catches up in its own short transaction.
- Writes are write-through: a session hook (``before_flush``/``after_flush``,
  registered on every session in ``app/core/database.py``) sees every new, changed
  or deleted ``Transaction`` and recomputes, inside the same transaction, the
  stored cycles the row was or is placed on. A change to a card's billing
  settings deletes and repopulates that card's rows. Bulk writes that bypass the
  ORM call ``reset_cards`` (a guard test keeps that list complete).
- Every writer and the catch-up serialise per card on
  ``pg_advisory_xact_lock(LOCK_NS, card_id)``, taken in card-id order. A read
  holds the same lock shared (``pg_try_advisory_xact_lock_shared``) while it
  reads the stored rows and then the rows after them, so no write commits in
  between; a card it cannot lock at once is replayed. The hold is taken after a
  savepoint and released by rolling back to it once the rows are read, so a
  transaction that reads a card and then writes it never upgrades a shared hold
  (STU-623).
- A card's moved closes (``card_statement_close_overrides``, STU-827) decide its
  cycles here as on a read (``_closes``). A write of them bypasses the hook, so
  it calls ``reset_cards`` in its transaction.
- ``STATEMENTS_STORE=off`` makes reads replay every row, as before; the write
  hook always runs, so turning the store back on is safe.
"""
from __future__ import annotations

import os
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Dict, Iterable, List, Optional, Sequence, Set, Tuple

from sqlalchemy import and_, delete, func, or_, select, text
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from app.core.time import manila_today
from app.models.account import Account, AccountType
from app.models.card_statement import CardStatement, CardStatementState
from app.models.card_statement_close_override import CardStatementCloseOverride
from app.models.transaction import Transaction, TransactionType
from app.services.statements import (
    Closes, StoredCycles, _card_rows, _split_card_rows, cycle_balances, iter_cycles_from,
    load_close_overrides, place_days, resolve_cycle_fields, statement_close, statement_day,
)

# Namespace of the per-card advisory key (the owner budget lock is 226, STU-226).
LOCK_NS = 601

_T = Transaction.__table__
_A = Account.__table__
_S = CardStatement.__table__
_ST = CardStatementState.__table__
_O = CardStatementCloseOverride.__table__

# The transaction fields that decide where a row is placed and what it adds.
_FIELDS = ("account_id", "transaction_type", "amount", "transaction_date", "is_posted",
           "posting_date", "transfer_from_account_id", "transfer_to_account_id",
           "transfer_fee")
# A change to any of these re-keys or may re-key the card's statements.
_BILLING = ("account_type", "billing_cycle_start", "due_date", "days_until_due_date",
            "currency")
_PENDING = "statements_store.pending"


def enabled() -> bool:
    """Whether reads use the stored statements (``STATEMENTS_STORE``, default on)."""
    return os.environ.get("STATEMENTS_STORE", "on").strip().lower() not in (
        "off", "0", "false", "no")


# --- cycle helpers ---------------------------------------------------------------------------

def _close_day(card) -> Optional[int]:
    fields = resolve_cycle_fields(card)
    return fields[0] if fields is not None else None


def _is_card(card) -> bool:
    return card is not None and card.account_type == AccountType.CREDIT and \
        resolve_cycle_fields(card) is not None


def last_close_before(card, day: date, *, closes: Closes) -> date:
    """The card's last close strictly before ``day``: the start of the window
    holding ``day``, under the card's moved ``closes``."""
    cycle = next(iter_cycles_from(card, day, datetime.min, through=day, due_overrides={},
                                  closes=closes))
    return cycle["window_start"].date()


def _closes(conn, ids: Iterable[int]) -> Dict[int, Dict[Tuple[int, int], date]]:
    """``{card id: moved closes}`` (``statements.load_close_overrides``' shape) read
    on ``conn``, every id a key; one query."""
    ids = sorted(set(ids))
    out: Dict[int, Dict[Tuple[int, int], date]] = {cid: {} for cid in ids}
    if not ids:
        return out
    for row in conn.execute(select(_O.c.account_id, _O.c.cycle_month, _O.c.close_date)
                            .where(_O.c.account_id.in_(ids))):
        out[row.account_id][(row.cycle_month.year, row.cycle_month.month)] = row.close_date
    return out


def _midnight(day: date) -> datetime:
    return datetime.combine(day, time())


def _cards(conn, ids: Iterable[int]) -> Dict[int, object]:
    ids = list(set(ids))
    if not ids:
        return {}
    cols = [_A.c.id, *(_A.c[name] for name in _BILLING)]
    return {row.id: row for row in conn.execute(select(*cols).where(_A.c.id.in_(ids)))}


def _states(conn, ids: Iterable[int]) -> Dict[int, object]:
    ids = list(set(ids))
    if not ids:
        return {}
    return {row.card_id: row for row in conn.execute(select(_ST).where(_ST.c.card_id.in_(ids)))}


def _per_transaction(db: Session, key: str) -> Set[int]:
    """A set of card ids kept for ``db``'s current transaction; a new transaction
    starts with an empty one."""
    tx = db.get_transaction()
    entry = db.info.get(key)
    if entry is None or entry[0] is not tx:
        entry = (tx, set())
        db.info[key] = entry
    return entry[1]


def _held(db: Session) -> Set[int]:
    """The cards whose lock ``db``'s current transaction holds shared (``load``);
    a new transaction starts with none (the locks went with the last one)."""
    return _per_transaction(db, "statements_store_held")


# The savepoint a read's shared holds are taken after (``read_card_rows``).
_READ_SAVEPOINT = "statements_store_read"

# One round trip, three statements (each its own snapshot): the savepoint (when
# asked), the shared holds taken without waiting (a card whose lock a writer or a
# catch-up holds is left out), then, under them, every card this transaction now
# holds the lock of (``pg_locks``: these holds, earlier ones, its own writes')
# with its moved closes, its printed dues, its state and its stored rows. The read
# is a statement after the holds, so it sees every write committed before them and
# none after: the moved closes and printed dues it reads are the ones the stored
# rows were kept under (a statement-dates save resets the store under the card's
# lock, STU-827).
_LOCK_AND_READ = """
SELECT count(*) FROM unnest(CAST(:fresh AS integer[])) AS t(id)
WHERE pg_try_advisory_xact_lock_shared(:ns, id);
SELECT k.id AS card_id, mc.months AS moved_months, mc.closes AS moved_closes,
       pd.closes AS due_closes, pd.dues AS due_dates, st.card_id AS state_of, st.materialized_through, st.close_day, s.close, s.line_balance,
       s.line_count
FROM (SELECT DISTINCT objid::integer AS id FROM pg_locks
      WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
        AND classid = CAST(:ns AS oid) AND objsubid = 2
        AND objid = ANY(CAST(:ids AS oid[]))) AS k
CROSS JOIN LATERAL (SELECT array_agg(o.cycle_month ORDER BY o.cycle_month) AS months,
                           array_agg(o.close_date ORDER BY o.cycle_month) AS closes
                    FROM card_statement_close_overrides AS o WHERE o.account_id = k.id) AS mc
CROSS JOIN LATERAL (SELECT array_agg(d.statement_close ORDER BY d.statement_close) AS closes,
                           array_agg(d.due_date ORDER BY d.statement_close) AS dues
                    FROM card_statement_due_overrides AS d WHERE d.account_id = k.id) AS pd
LEFT JOIN card_statement_state AS st ON st.card_id = k.id
LEFT JOIN card_statements AS s ON s.card_id = k.id
"""


def _lock_and_read(conn, cards: Sequence, day: date, fresh: List[int], savepoint: bool,
                   closes: Optional[Dict[int, Closes]] = None
                   ) -> Tuple[Set[int], dict, Dict[int, StoredCycles]]:
    """``(locked, states, stored)``: the cards whose lock this transaction holds
    after taking ``fresh``'s shared (``_LOCK_AND_READ``), their states, and
    ``load``'s result. With ``savepoint`` the holds are taken after
    ``_READ_SAVEPOINT``, set in the same round trip, and released when the
    caller rolls back to it (``_release_read``).

    ``closes`` is the moved closes the caller reads the cards under (read
    before the holds, possibly from the request cache); None takes the ones read
    under the holds. A card whose moved closes under the holds differ from
    ``closes`` (a statement-dates save committed in between, and its store was
    rebuilt under the new closes) is left out of ``stored``: its stored rows are
    keyed by closes the caller does not use, so the read replays its rows.
    Each ``StoredCycles`` carries the closes and printed dues read under the
    holds, which the caller builds the card's cycles under (a save may commit
    after the holds)."""
    # Several statements in one parameterised execute: this relies on psycopg2 (the
    # app's driver, ``requirements.txt``), which binds parameters on the client and
    # sends one simple query; no server-side prepared statements are configured
    # (``core/database.py::make_engine``). A driver that prepares on the server
    # (asyncpg, psycopg 3 past its prepare threshold) would refuse it.
    sql = (f"SAVEPOINT {_READ_SAVEPOINT};" if savepoint else "") + _LOCK_AND_READ
    if savepoint:
        # Set before the execute: a failure part-way may leave the savepoint set.
        conn.info[_READ_SAVEPOINT] = True
    locked, states = set(), {}
    held_closes: Dict[int, Closes] = {}
    held_dues: Dict[int, Dict[date, date]] = {}
    found: Dict[int, Dict[date, Tuple[Decimal, int]]] = {}
    for row in conn.execute(text(sql), {"ns": LOCK_NS, "fresh": sorted(set(fresh)),
                                        "ids": sorted({c.id for c in cards})}):
        locked.add(row.card_id)
        held_closes[row.card_id] = {(month.year, month.month): close for month, close in
                                    zip(row.moved_months or (), row.moved_closes or ())}
        held_dues[row.card_id] = dict(zip(row.due_closes or (), row.due_dates or ()))
        if row.state_of is None:
            continue  # held, nothing stored
        states[row.card_id] = row
        if row.close is not None:
            found.setdefault(row.card_id, {})[row.close] = (Decimal(row.line_balance),
                                                            row.line_count)
    if closes is None:
        closes = held_closes
    bounds = {c.id: min(states[c.id].materialized_through,
                        last_close_before(c, day, closes=closes.get(c.id, {})))
              for c in cards if _usable(c, states)
              and held_closes.get(c.id, {}) == closes.get(c.id, {})}
    return locked, states, {
        cid: StoredCycles(through=bounds[cid],
                          cycles={close: v for close, v in found.get(cid, {}).items()
                                  if close <= bounds[cid]},
                          closes=held_closes.get(cid, {}), dues=held_dues.get(cid, {}))
        for cid in bounds}


def _release_read(conn) -> None:
    """Roll back to ``_READ_SAVEPOINT`` (releasing the shared holds taken after it)
    and release it, in one round trip; nothing when it is not set."""
    if not conn.info.pop(_READ_SAVEPOINT, False):
        return
    conn.exec_driver_sql(f"ROLLBACK TO SAVEPOINT {_READ_SAVEPOINT}; "
                         f"RELEASE SAVEPOINT {_READ_SAVEPOINT}")


def _lock(conn, card_ids: Iterable[int]) -> None:
    for card_id in sorted(set(card_ids)):
        conn.execute(text("SELECT pg_advisory_xact_lock(:ns, :id)"),
                     {"ns": LOCK_NS, "id": card_id})


def _try_lock_all(conn, card_ids: Iterable[int]) -> List[int]:
    """The cards whose lock this transaction got (in id order, one statement);
    a card whose lock is held elsewhere is left out, without waiting."""
    ids = sorted(set(card_ids))
    if not ids:
        return []
    rows = conn.execute(text(
        "SELECT id FROM unnest(CAST(:ids AS integer[])) WITH ORDINALITY AS t(id, n) "
        "WHERE pg_try_advisory_xact_lock(:ns, id) ORDER BY n"), {"ns": LOCK_NS, "ids": ids})
    return [row.id for row in rows]


# --- materialising ---------------------------------------------------------------------------

def posted_lines(conn, card_id: int, after: Optional[date], through: date
                 ) -> List[Tuple[object, date]]:
    """The card's posted line items placed in ``(after, through]`` (from its first
    with no ``after``), each with its ``statement_day``. Lines exactly as the
    replay splits them (``_split_card_rows``): charges and refunds on the card and
    transfers out of it, whoever entered them; a payment into it is no line."""
    query = select(_T.c.id, *(_T.c[name] for name in _FIELDS)).where(
        or_(_T.c.account_id == card_id,
            and_(_T.c.transaction_type == TransactionType.TRANSFER,
                 _T.c.transfer_from_account_id == card_id)),
        _T.c.is_posted.is_(True),
        _T.c.transaction_date < _midnight(through + timedelta(days=1)),
    )
    if after is not None:
        query = query.where(or_(
            _T.c.transaction_date >= _midnight(after + timedelta(days=1)),
            _T.c.posting_date >= _midnight(after - timedelta(days=1)),
        ))
    lines, _ = _split_card_rows(card_id, conn.execute(query).all())
    out = []
    for line in lines:
        day = statement_day(line, through)  # posted: the day of the read is not used
        if (after is None or day > after) and day <= through:
            out.append((line, day))
    return out


def cycle_rows(card, lines: Sequence[Tuple[object, date]], first: Optional[date],
               through: date, *, closes: Closes) -> List[dict]:
    """``card_statements`` rows for every cycle from the one holding ``first`` (with
    None, the one holding the earliest of ``lines``) through the one closing on
    ``through``, empty ones included, from ``lines`` (``posted_lines``), under the
    card's moved ``closes``."""
    starts = [day for _, day in lines] + ([first] if first is not None else [])
    if not starts:
        return []
    cycles = list(iter_cycles_from(card, min(starts), datetime.min, through=through,
                                   due_overrides={}, closes=closes))
    cycles = [c for c in cycles if c["close"].date() <= through]
    placed = place_days([day for _, day in lines], cycles)
    balances = cycle_balances([line for line, _ in lines], placed, len(cycles))
    counts = [0] * len(cycles)
    for i in placed:
        if i is not None:
            counts[i] += 1
    close_day = _close_day(card)
    return [{"card_id": card.id, "close": c["close"].date(),
             "window_start": c["window_start"].date(), "line_balance": balance,
             "line_count": count, "close_day": close_day}
            for c, balance, count in zip(cycles, balances, counts)]


def _upsert(conn, rows: List[dict]) -> None:
    if not rows:
        return
    stmt = pg_insert(_S).values(rows)
    stmt = stmt.on_conflict_do_update(
        index_elements=[_S.c.card_id, _S.c.close],
        set_={"window_start": stmt.excluded.window_start,
              "line_balance": stmt.excluded.line_balance,
              "line_count": stmt.excluded.line_count,
              "close_day": stmt.excluded.close_day,
              "computed_at": func.now()})
    conn.execute(stmt)


def _set_state(conn, card_id: int, through: Optional[date], close_day: Optional[int]) -> None:
    stmt = pg_insert(_ST).values(card_id=card_id, materialized_through=through,
                                 close_day=close_day)
    conn.execute(stmt.on_conflict_do_update(
        index_elements=[_ST.c.card_id],
        set_={"materialized_through": stmt.excluded.materialized_through,
              "close_day": stmt.excluded.close_day}))


def _forget(conn, card_id: int) -> None:
    conn.execute(delete(_S).where(_S.c.card_id == card_id))
    conn.execute(delete(_ST).where(_ST.c.card_id == card_id))


def materialize(conn, card, state, today: date, closes: Optional[Closes] = None) -> None:
    """Bring the card's stored rows up to its last close before ``today``. The
    caller holds the card's lock and read ``state`` after taking it.

    From ``materialized_through`` on when the state is current; from scratch
    (its old rows deleted) when there is none or it was kept under another close
    day (settings changed by a path the hook did not see). ``closes`` is the
    card's moved closes, read on ``conn`` when None."""
    if closes is None:
        closes = _closes(conn, [card.id])[card.id]
    close_day = _close_day(card)
    target = last_close_before(card, today, closes=closes)
    through = None
    if state is not None and state.close_day == close_day:
        through = state.materialized_through
    else:
        conn.execute(delete(_S).where(_S.c.card_id == card.id))
    if through is not None and through >= target:
        return
    lines = posted_lines(conn, card.id, through, target)
    first = through + timedelta(days=1) if through is not None else None
    _upsert(conn, cycle_rows(card, lines, first, target, closes=closes))
    _set_state(conn, card.id, target, close_day)


def repopulate(conn, card_id: int, card, today: date, closes: Optional[Closes] = None) -> None:
    """Delete the card's stored statements and recompute every closed cycle under
    its current settings (none when it is no longer a modellable credit card).
    The caller holds the card's lock."""
    _forget(conn, card_id)
    if _is_card(card):
        materialize(conn, card, None, today, closes)


def recompute(conn, card, targets: Set[date], *, closes: Closes) -> None:
    """Recompute the stored cycles closing on ``targets`` from the rows, under the
    card's moved ``closes``. The caller holds the card's lock."""
    if not targets:
        return
    windows = {close: next(iter_cycles_from(card, close, datetime.min, through=close,
                                            due_overrides={}, closes=closes)
                           )["window_start"].date()
               for close in targets}
    low, high = min(windows.values()), max(targets)
    rows = cycle_rows(card, posted_lines(conn, card.id, low, high),
                      low + timedelta(days=1), high, closes=closes)
    _upsert(conn, [row for row in rows if row["close"] in targets])


# --- reads -----------------------------------------------------------------------------------

def catch_up(db: Session, cards: Sequence, today: date) -> None:
    """Materialise the cards' newly closed cycles in a short transaction of its
    own, committed at once. A card whose lock is held (a writer, possibly this
    request's own session, or another catch-up) is skipped: the read then
    replays those cycles from the rows, which is the same answer."""
    bind = db.get_bind()
    if not isinstance(bind, Engine) or bind.dialect.name != "postgresql":
        return
    with Session(bind) as own:
        conn = own.connection()
        locked = _try_lock_all(conn, {c.id for c in cards})
        fresh, states = _cards(conn, locked), _states(conn, locked)
        closes = _closes(conn, [cid for cid in locked if _is_card(fresh.get(cid))])
        for card_id in locked:
            card = fresh.get(card_id)
            if _is_card(card):
                materialize(conn, card, states.get(card_id), today, closes[card_id])
        own.commit()


def _usable(card, states) -> bool:
    state = states.get(card.id)
    return (state is not None and state.materialized_through is not None
            and state.close_day == _close_day(card))


def _behind(card, states, today: date, closes: Closes) -> bool:
    return (not _usable(card, states)
            or states[card.id].materialized_through
            < last_close_before(card, today, closes=closes))


def load(db: Session, cards: Sequence, day: date, *, catch_up_first: bool = True,
         _savepoint: bool = False) -> Dict[int, StoredCycles]:
    """``{card id: StoredCycles}`` for the read of ``cards`` on ``day``, catching
    up first (unless ``catch_up_first`` is False: then nothing is written). A
    card is left out when it has no usable stored rows (the read then replays
    every row); ``through`` is the earlier of ``materialized_through`` and the
    card's last close before ``day``.

    The shared holds last to the transaction's end; with ``_savepoint``
    (``read_card_rows``) they are taken after ``_READ_SAVEPOINT``, which the
    caller rolls back to once it has read the rows."""
    cards = [c for c in cards if _is_card(c)]
    if not cards or db is None:
        return {}
    conn = db.connection()
    today = manila_today()
    held = _held(db)
    kept = set(held)
    # The moved closes decide every bound below (request-cached in a context), and
    # the read's caller places rows under the same ones. They are read before the
    # holds, so ``_lock_and_read`` compares them with the closes read under the
    # holds and replays a card whose closes moved in between (STU-827).
    closes = load_close_overrides(db, [c.id for c in cards])

    # The stored rows and the rows the read then takes (``_card_rows``) must be one
    # view: a writer committing between the two would leave a cycle it changed
    # stale here, its rows dropped there. A writer holds the card's lock to its
    # commit, so a shared hold keeps one out until the read is done; a card whose
    # lock a writer holds now is replayed instead. Taken without waiting, so a read
    # never joins a lock wait. A card already held is read at once (no catch-up can
    # take it).
    fresh = [c.id for c in cards if c.id not in held]
    if fresh and catch_up_first and not _savepoint:
        first = _states(conn, fresh)
        behind = [c for c in cards if c.id in fresh and _behind(c, first, today, closes[c.id])]
        if behind:
            catch_up(db, behind, today)
    locked, states, stored = _lock_and_read(conn, cards, day, fresh, _savepoint, closes)
    held.update(locked)
    if not (_savepoint and catch_up_first):
        return stored
    # Under a savepoint the state read under the lock decides the catch-up: a card
    # behind is released (rolled back to the savepoint) for the catch-up's
    # exclusive lock, then locked and read again. Once per card per transaction: a
    # card still behind later (its catch-up skipped) has those cycles replayed.
    checked = _per_transaction(db, "statements_store_checked")
    behind = [c for c in cards if c.id in fresh and c.id in locked and c.id not in checked
              and _behind(c, states, today, closes[c.id])]
    checked.update(c.id for c in cards if c.id in locked)
    if not behind:
        return stored
    _release_read(conn)
    held.intersection_update(kept)
    catch_up(db, behind, today)
    locked, _, stored = _lock_and_read(conn, cards, day, fresh, True, closes)
    held.update(locked)
    return stored


def read_card_rows(db: Session, cards: Sequence, viewable_ids: Iterable[int], day: date, *,
                   catch_up_first: bool = True):
    """``(card_rows, stored_by_card)`` for reading ``cards`` on ``day``.

    ``card_rows`` is a ``statements._card_rows`` result: with the store on and
    every modellable card stored, only the rows that can be placed after the
    earliest stored bound plus every payment; otherwise every row.
    ``stored_by_card`` is ``load``'s result ({} with the store off). Pass both to
    ``statement_summaries`` / ``build_statement_payables``."""
    viewable_ids = list(viewable_ids)
    modelled = [c for c in cards if _is_card(c)]
    if not enabled() or not modelled or db is None or not _postgres(db):
        return _card_rows(db, [c.id for c in cards], viewable_ids), {}
    if db.autoflush:
        db.flush()  # what the reads' autoflush would do, before the savepoint
    conn = db.connection()
    conn.info.pop(_READ_SAVEPOINT, None)  # left by a transaction that ended mid-read
    held = _held(db)
    kept = set(held)
    # The shared holds last only to the end of these two reads (STU-623): ``load``
    # takes them after a savepoint, and rolling back to it releases them (Postgres
    # frees a lock taken after a savepoint when the savepoint is rolled back to).
    # Held to the transaction's end, a read that its transaction follows with a
    # write of the card would wait, holding them, for the writer's exclusive lock,
    # and two such transactions deadlock. Nothing is written in between (no flush;
    # a catch-up commits on its own connection), so the rollback undoes nothing else.
    # On any exception too: the holds are released before it propagates.
    try:
        with db.no_autoflush:
            stored = load(db, cards, day, catch_up_first=catch_up_first, _savepoint=True)
            after = None
            if all(c.id in stored for c in modelled):
                after = min(stored[c.id].through for c in modelled)
            card_rows = _card_rows(db, [c.id for c in cards], viewable_ids, lines_after=after)
    except BaseException:
        try:
            _release_read(conn)
        except Exception:
            pass  # the connection is gone: its transaction and holds went with it
        raise
    finally:
        held.intersection_update(kept)
    _release_read(conn)
    return card_rows, stored


# --- bulk paths ------------------------------------------------------------------------------

def reset_cards(db: Session, card_ids: Iterable[Optional[int]]) -> None:
    """Forget the cards' stored statements (the next read rebuilds them). For a
    write that bypasses the ORM (raw SQL, ``query(...).delete()``): call it in the
    same transaction, before or after that write."""
    ids = sorted({i for i in card_ids if i})
    if not ids or db.get_bind().dialect.name != "postgresql":
        return
    conn = db.connection()
    _lock(conn, ids)
    for card_id in ids:
        _forget(conn, card_id)


def user_card_ids(db: Session, user_ids: Iterable[int]) -> List[int]:
    """The credit cards the users own or their transactions touch: what a bulk
    delete of the users' transactions or accounts can change (``reset_cards``)."""
    ids = list(user_ids)
    if not ids:
        return []
    touched = select(_T.c.account_id).where(_T.c.user_id.in_(ids)).union(
        select(_T.c.transfer_from_account_id).where(_T.c.user_id.in_(ids)))
    return [i for (i,) in db.execute(select(_A.c.id).where(
        _A.c.account_type == AccountType.CREDIT,
        or_(_A.c.user_id.in_(ids), _A.c.id.in_(touched))).order_by(_A.c.id))]


# --- write-through ---------------------------------------------------------------------------

def _identity(obj) -> Optional[int]:
    key = sa_inspect(obj).identity
    return key[0] if key else None


def _txn_states(conn, ids: Iterable[int]) -> Dict[int, tuple]:
    ids = list(set(ids))
    if not ids:
        return {}
    cols = [_T.c[name] for name in _FIELDS]
    return {row.id: row for row in conn.execute(select(_T.c.id, *cols).where(_T.c.id.in_(ids)))}


def _billing(conn, ids: Iterable[int]) -> Dict[int, tuple]:
    return {cid: tuple(getattr(row, name) for name in _BILLING)
            for cid, row in _cards(conn, ids).items()}


def placement(state) -> Optional[Tuple[int, date]]:
    """``(card id, statement_day)`` of a stored transaction state when it is a
    posted line item, else None: exactly where ``_split_card_rows`` puts it (a
    transfer is a line of its source unless it is paid into that same account).
    An unposted row is on no closed cycle, so it is never stored."""
    if state.is_posted is not True:
        return None
    if state.transaction_type == TransactionType.TRANSFER:
        source = state.transfer_from_account_id or state.account_id
        if state.transfer_to_account_id == source:
            return None
        card_id = source
    else:
        card_id = state.account_id
    if card_id is None:
        return None
    return card_id, statement_day(state, date.min)


def _postgres(session: Session) -> bool:
    try:
        return session.get_bind().dialect.name == "postgresql"
    except Exception:
        return False


def before_flush(session: Session, flush_context, instances) -> None:
    txns_old = [i for i in (_identity(o) for o in (*session.dirty, *session.deleted)
                            if isinstance(o, Transaction)) if i is not None]
    txns_new = [o for o in session.new if isinstance(o, Transaction)]
    accounts = [i for i in (_identity(o) for o in session.dirty if isinstance(o, Account))
                if i is not None]
    if not (txns_old or txns_new or accounts) or not _postgres(session):
        return
    # The rows still hold their state before this flush.
    conn = session.connection()
    session.info.setdefault(_PENDING, []).append({
        "old": _txn_states(conn, txns_old),
        "dirty": [i for i in (_identity(o) for o in session.dirty
                              if isinstance(o, Transaction)) if i is not None],
        "new": txns_new,
        "billing": _billing(conn, accounts),
    })


def after_flush(session: Session, flush_context) -> None:
    pending = session.info.pop(_PENDING, None)
    if not pending:
        return
    conn = session.connection()
    touched: Dict[int, Set[date]] = {}
    repop: Set[int] = set()
    for batch in pending:
        # A new row's key is in its dict once inserted (its identity is set later).
        ids = batch["dirty"] + [i for i in (sa_inspect(o).dict.get("id") for o in batch["new"])
                                if i is not None]
        new = _txn_states(conn, ids)
        for txn_id in set(batch["old"]) | set(new):
            before, after = batch["old"].get(txn_id), new.get(txn_id)
            if before is not None and after is not None and tuple(before) == tuple(after):
                continue
            for state in (before, after):
                placed = placement(state) if state is not None else None
                if placed is not None:
                    touched.setdefault(placed[0], set()).add(placed[1])
        now = _billing(conn, batch["billing"])
        repop |= {cid for cid, old in batch["billing"].items()
                  if cid in now and now[cid] != old}
    apply_changes(conn, touched, repop)


def apply_changes(conn, touched: Dict[int, Set[date]], repop: Set[int]) -> None:
    """Under each card's lock, in card-id order: repopulate the cards in
    ``repop`` and recompute, on every other stored card, the stored cycles
    holding the ``touched`` statement days. Every touched credit card is locked,
    stored or not, so a catch-up never commits a cycle computed from rows this
    transaction is changing."""
    cards = _cards(conn, set(touched) | repop)
    ids = sorted(cid for cid, card in cards.items()
                 if card.account_type == AccountType.CREDIT or cid in repop)
    if not ids:
        return
    _lock(conn, ids)
    today = manila_today()
    states = _states(conn, ids)
    closes = _closes(conn, ids)
    for cid in ids:
        card = cards[cid]
        state = states.get(cid)
        if cid in repop:
            if state is not None or _is_card(card):
                repopulate(conn, cid, card, today, closes[cid])
            continue
        if not _is_card(card) or state is None or state.materialized_through is None:
            continue
        if state.close_day != _close_day(card):
            repopulate(conn, cid, card, today, closes[cid])
            continue
        through = state.materialized_through
        recompute(conn, card, {statement_close(card, day, closes=closes[cid])
                               for day in touched.get(cid, ()) if day <= through},
                  closes=closes[cid])


# --- verification (the statements_store command, tests) -------------------------------------

def verify_card(db: Session, card, viewable_ids: Iterable[int], today: date, fx=None) -> dict:
    """Whether the card's stored statements match its rows. Reads only.

    ``rows_equal``: every stored row through ``materialized_through`` holds the
    balance and line count the rows give (empty cycles may be missing or zero),
    under the card's current close day, and no row is past it.
    ``summaries_equal``: ``statement_summaries`` on ``today`` from the stored
    rows as they are (no catch-up) equals the replay of every row.
    Counts and booleans only: no amount leaves this function.
    """
    from app.services.statements import statement_summaries

    conn = db.connection()
    state = _states(conn, [card.id]).get(card.id)
    rows = list(conn.execute(select(_S).where(_S.c.card_id == card.id)))
    through = state.materialized_through if state is not None else None
    close_day = _close_day(card)
    closes = _closes(conn, [card.id])[card.id]
    rows_equal = True
    if through is not None:
        expected = {r["close"]: (Decimal(r["line_balance"]), r["line_count"])
                    for r in cycle_rows(card, posted_lines(conn, card.id, None, through),
                                        None, through, closes=closes)}
        found = {r.close: (Decimal(r.line_balance), r.line_count) for r in rows}
        rows_equal = (
            state.close_day == close_day
            and all(r.close_day == close_day and r.close <= through for r in rows)
            and all(balance == 0 for balance, count in found.values() if count == 0)
            and {k: v for k, v in found.items() if v[1]}
            == {k: v for k, v in expected.items() if v[1]})
    else:
        rows_equal = not rows
    viewable_ids = list(viewable_ids)
    midnight = datetime.combine(today, time())
    card_rows, stored = read_card_rows(db, [card], viewable_ids, today, catch_up_first=False)
    from_store = statement_summaries(db, card, midnight, viewable_ids, fx=fx,
                                     card_rows=card_rows, stored=stored.get(card.id))
    replay = statement_summaries(db, card, midnight, viewable_ids, fx=fx,
                                 card_rows=_card_rows(db, [card.id], viewable_ids))
    return {
        "card_id": card.id,
        "stored_rows": len(rows),
        "materialized": through is not None,
        "behind": through is None or through < last_close_before(card, today, closes=closes),
        "rows_equal": rows_equal,
        "summaries_equal": repr(from_store) == repr(replay),
    }
