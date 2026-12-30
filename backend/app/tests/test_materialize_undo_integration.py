"""Undo of a payment recorded with Mark paid (STU-1020).

Owner, admin and editor share "Joint account". "Water" is a monthly bill of 1,000 on it, due
2026-10-05, in the owner's Utilities budget. ``POST /budget-entries/{id}/materialize/undo``
deletes its payment and puts the bill back as it was, for the person who paid, while nothing
changed since. Skips without a database.
"""
import json
import threading
import uuid

import pytest
from sqlalchemy import text

from app.tests.conftest import API, PRIVATE, sw_db_reachable, sw_post, sw_share
from app.tests.test_balance_locking_integration import Worker, _wait_blocked
from app.tests.test_paid_elsewhere_integration import _balance, _press, _rows, _shared_card
from app.tests.test_recurring_missed_integration import REF, _debit, _entry, _put, pin_clock

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

OCT, NOV = "2026-10-05", "2026-11-05"
NOTHING = (404, {"detail": "There is nothing to undo"})
CHANGED = (409, {"detail": "This payment or its bill changed, so it can't be undone"})
NOT_FOUND = (404, {"detail": "Budget entry not found"})
TWO_LEFT = {"end_mode": "after_occurrences", "max_occurrences": 2}
ONE_LEFT = {"end_mode": "after_occurrences", "max_occurrences": 1}


@pytest.fixture
def home(sw, sw_client, sw_db, monkeypatch):
    """The shared household with a budget, on 2026-10-18 in Manila."""
    pin_clock(monkeypatch, REF)
    a = sw["a"]
    utilities = sw_post(sw_client, a, "/categories/", {"name": "Utilities", "kind": "expense"})["id"]
    sw_post(sw_client, a, "/allocations/", {
        "name": "Utilities", "allocation_type": "budget", "target_amount": 5_000,
        "period_frequency": "monthly", "period_start": "2026-10-01T00:00:00",
        "configuration": {"category_ids": [utilities]}})
    return {**sw, "client": sw_client, "db": sw_db, "utilities": utilities}


def _water(home, name="Water", account=None, **extra) -> int:
    return _entry(home["client"], home["a"], account or home["joint"], OCT, name,
                  category_id=home["utilities"], **extra)


def _pay(home, who, entry_id, day=OCT, amount=1_000, due=None, key=None, **extra):
    """Mark paid as the app sends it: ``(key, reply)``."""
    key = key or str(uuid.uuid4())
    return key, _press(home, who, f"{entry_id}/materialize", {
        "occurrence_date": f"{day}T00:00:00", "transaction_date": f"{day}T00:00:00",
        "confirmed_due_date": due or day, "confirmed_amount": amount, **extra}, key)


def _paid(home, who, entry_id, **extra):
    """A payment Mark paid created: ``(key, its id)``."""
    key, r = _pay(home, who, entry_id, **extra)
    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (201, "created"), r.text
    return key, r.json()["id"]


def _undo(home, who, entry_id, payment_key, key=None):
    return _press(home, who, f"{entry_id}/materialize/undo", {"payment_key": payment_key},
                  key or str(uuid.uuid4()))


def _said(r) -> tuple:
    return r.status_code, r.json()


def _due(home, who) -> dict:
    r = home["client"].get(f"{API}/dashboard/due", headers=home[who]["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _bill(home, entry_id) -> tuple:
    """The next date, the count of payments left and whether the bill is active."""
    home["db"].rollback()
    return tuple(home["db"].execute(text(
        "SELECT next_occurrence::date::text, max_occurrences, is_active FROM budget_entries "
        "WHERE id = :e"), {"e": entry_id}).one())


def _spent(home) -> float:
    """What the owner's budget counts."""
    home["db"].rollback()
    return float(home["db"].execute(text(
        "SELECT sum(current_amount) FROM allocations WHERE user_id = :u"),
        {"u": home["a"]["id"]}).scalar_one())


def _stored(home) -> dict:
    """Every row a payment or its Undo could touch, whole."""
    home["db"].rollback()
    people = [home[k]["id"] for k in "abvds"]
    queries = {
        "bills": "SELECT * FROM budget_entries WHERE user_id = ANY(:p) ORDER BY id",
        "payments": "SELECT * FROM transactions WHERE user_id = ANY(:p) ORDER BY id",
        "accounts": "SELECT * FROM accounts WHERE user_id = ANY(:p) ORDER BY id",
        "budgets": "SELECT * FROM allocations WHERE user_id = ANY(:p) ORDER BY id",
        "moved dates": "SELECT * FROM payment_date_overrides WHERE budget_entry_id IN "
                       "(SELECT id FROM budget_entries WHERE user_id = ANY(:p)) ORDER BY id",
        "keys": "SELECT * FROM idempotency_keys WHERE user_id = ANY(:p) ORDER BY user_id, key",
    }
    return {name: [tuple(row) for row in home["db"].execute(text(sql), {"p": people})]
            for name, sql in queries.items()}


def _refused(home, who, entry_id, payment_key, answer, key=None):
    """Undo is refused with exactly ``answer`` and changes nothing."""
    before = _stored(home)
    r = _undo(home, who, entry_id, payment_key, key)
    assert _said(r) == answer
    assert _stored(home) == before
    return r


def _role(home, who, role=None) -> None:
    """``who``'s role on the joint account becomes ``role``, or goes."""
    sql = ("DELETE FROM account_shares WHERE id = :s" if role is None
           else "UPDATE account_shares SET role = :r WHERE id = :s")
    home["db"].execute(text(sql), {"s": home["shares"][who], "r": role} if role
                       else {"s": home["shares"][who]})
    home["db"].commit()


# --- AC1 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("who", ["a", "b"], ids=["owner", "editor"])
@pytest.mark.parametrize("bill", ["open", "two_left", "one_left", "end_date", "last_amount",
                                  "moved_date", "on_a_card"])
def test_undo_puts_everything_back(home, bill, who):
    extra = {"two_left": TWO_LEFT, "one_left": ONE_LEFT,
             "end_date": {"end_mode": "on_date", "end_date": "2026-10-20T00:00:00"},
             "last_amount": {**ONE_LEFT, "final_amount": 750}}.get(bill, {})
    account = _shared_card(home) if bill == "on_a_card" else home["joint"]
    water = _water(home, account=account, **extra)
    amount, due = (750 if bill == "last_amount" else 1_000), None
    if bill == "moved_date":
        due = "2026-10-08"
        r = home["client"].put(f"{API}/budget-entries/{water}/occurrences/{OCT}/date",
                               json={"effective_date": due}, headers=home["a"]["headers"])
        assert r.status_code == 200, r.text

    def look():
        return (_bill(home, water), _rows(home, water), _balance(home, account), _spent(home),
                _due(home, "a"), _due(home, "b"))

    before = look()
    key, payment = _paid(home, who, water, amount=amount, due=due)
    paid = look()
    assert paid[0] == {"two_left": (NOV, 1, True), "one_left": (OCT, 0, False),
                       "end_date": (OCT, None, False),
                       "last_amount": (OCT, 0, False)}.get(bill, (NOV, None, True))
    assert paid[2:4] == (before[2] - amount, before[3] + amount)

    r = _undo(home, who, water, key)

    assert _said(r) == (200, {"entry_id": water, "transaction_id": payment})
    assert look() == before


def test_deleting_the_payment_gives_the_bill_its_date_back(home):
    """So does Delete, which works the date out from the bill as it is (STU-1043)."""
    water = _water(home, **TWO_LEFT)
    _, payment = _paid(home, "a", water)
    r = home["client"].delete(f"{API}/transactions/{payment}", headers=home["a"]["headers"])
    assert r.status_code == 200, r.text
    assert (_rows(home, water), _balance(home, home["joint"])) == ([], 10_000)
    assert _bill(home, water) == (OCT, 2, True)


# --- AC2 ---------------------------------------------------------------------------------------

def _edit(home, payment, **body):
    r = home["client"].put(f"{API}/transactions/{payment}", json=body, headers=home["a"]["headers"])
    assert r.status_code == 200, r.text


def _tie(home, water, account, **extra) -> int:
    """A payment the owner ties to the bill by hand, on a day that isn't one of its own."""
    return _debit(home["client"], home["a"], home[account], "2026-10-12", f"{PRIVATE} payment",
                  budget_entry_id=water, **extra)


def _delete(home, water, payment):
    r = home["client"].delete(f"{API}/transactions/{payment}", headers=home["a"]["headers"])
    assert r.status_code == 200, r.text


def _receipt(home, water, payment):
    r = home["client"].post(f"{API}/transactions/{payment}/upload-receipt",
                            files={"file": ("r.png", b"\x89PNG\r\n", "image/png")},
                            headers=home["a"]["headers"])
    assert r.status_code == 200, r.text


def _move_a_date(home, water, payment):
    r = home["client"].put(f"{API}/budget-entries/{water}/occurrences/{NOV}/date",
                           json={"effective_date": "2026-11-08"}, headers=home["a"]["headers"])
    assert r.status_code == 200, r.text


# What the owner does after the editor's press.
CHANGES = {
    "payment_edited": lambda home, water, payment: _edit(home, payment, amount=900),
    "payment_note_edited": lambda home, water, payment: _edit(home, payment, description="Paid"),
    "payment_deleted": _delete,
    "payment_given_a_receipt": _receipt,
    "bill_amount_edited": lambda home, water, payment: _put(
        home["client"], home["a"], water, {"amount": 1_100}),
    "bill_name_edited": lambda home, water, payment: _put(
        home["client"], home["a"], water, {"name": "Water bill"}),
    "bill_moved": lambda home, water, payment: _put(
        home["client"], home["a"], water, {"next_occurrence": "2026-11-07T00:00:00"}),
    "bill_without_an_account": lambda home, water, payment: _put(
        home["client"], home["a"], water, {"account_id": None}),
    "paid_again": lambda home, water, payment: _paid(home, "a", water, day=NOV),
    "date_moved": _move_a_date,
    "paused": lambda home, water, payment: _put(home["client"], home["a"], water,
                                                {"is_active": False}),
    "row_tied": lambda home, water, payment: _tie(home, water, "joint", posted=True),
    "held_row_tied": lambda home, water, payment: _tie(home, water, "joint"),
    "hidden_row_tied": lambda home, water, payment: _tie(home, water, "a_private", posted=True),
}


@pytest.mark.parametrize("change", CHANGES)
def test_undo_refuses_after_a_change(home, change, tmp_path, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path))
    who = "a" if change == "bill_without_an_account" else "b"  # its creator alone reaches it
    water = _water(home)
    key, payment = _paid(home, who, water)
    CHANGES[change](home, water, payment)
    r = _refused(home, who, water, key, CHANGED)
    assert PRIVATE not in r.text + str(r.headers)


@pytest.mark.parametrize("account", ["joint", "a_private"], ids=["shared", "hidden"])
@pytest.mark.parametrize("change", ["taken_off", "posted", "moved_to_another_day"])
@pytest.mark.parametrize("tied", ["payment", "held_refund", "posted_refund"])
def test_undo_refuses_after_a_tied_row_changed(home, account, change, tied):
    """A payment or a refund that was already tied when the bill was paid."""
    water = _water(home)
    posted = tied == "posted_refund"
    row = _tie(home, water, account, posted=posted,
               **({} if tied == "payment" else {"transaction_type": "credit"}))
    key, _ = _paid(home, "b", water)
    _edit(home, row, **{"taken_off": {"budget_entry_id": None}, "posted": {"is_posted": not posted},
                        "moved_to_another_day": {"transaction_date": "2026-10-13T00:00:00"}}[change])
    r = _refused(home, "b", water, key, CHANGED)
    assert PRIVATE not in r.text + str(r.headers)


@pytest.mark.parametrize("account", ["joint", "a_private"], ids=["shared", "hidden"])
def test_a_row_tied_and_taken_off_again_is_no_change(home, account):
    water = _water(home)
    key, payment = _paid(home, "b", water)
    row = _tie(home, water, account, posted=True)
    _edit(home, row, budget_entry_id=None)
    others = [r for r in _stored(home)["payments"] if r[0] != payment]
    balance = _balance(home, home["joint"])

    assert _said(_undo(home, "b", water, key)) == (
        200, {"entry_id": water, "transaction_id": payment})

    assert _stored(home)["payments"] == others and len(others) == 1
    assert _balance(home, home["joint"]) == balance + 1_000
    assert _bill(home, water) == (OCT, None, True)


def test_what_is_kept_names_no_hidden_payment(home):
    """The editor's key says that something is tied to the bill, by a digest only."""
    water = _water(home)
    row = _tie(home, water, "a_private", posted=True)
    key, _ = _paid(home, "b", water)
    home["db"].rollback()
    kept = home["db"].execute(text("SELECT replay_meta FROM idempotency_keys WHERE key = :k"),
                              {"k": key}).scalar_one()
    said = json.dumps(kept["undo"])
    assert PRIVATE not in said
    ids = {kept["undo"]["entry_id"], *kept["undo"]["payment"].values()}
    assert not ids & {row, home["a_private"]} and "2026-10-12" not in said


# --- AC3 ---------------------------------------------------------------------------------------

def _age(home, key, interval) -> None:
    home["db"].execute(text("UPDATE idempotency_keys SET created_at = now() - "
                            "CAST(:i AS interval) WHERE key = :k"), {"i": interval, "k": key})
    home["db"].commit()


def test_nothing_to_undo(home):
    a_client, a = home["client"], home["a"]
    water, power = _water(home), _water(home, "Power")

    # Someone else's, another bill's and an unknown key.
    key, payment = _paid(home, "b", water)
    _refused(home, "a", water, key, NOTHING)
    _refused(home, "b", power, key, NOTHING)
    _refused(home, "b", water, str(uuid.uuid4()), NOTHING)

    # A key as it was saved before Undo existed, then one without any replay metadata.
    db = home["db"]
    kept = db.execute(text("SELECT replay_meta FROM idempotency_keys WHERE key = :k"),
                      {"k": key}).scalar_one()
    assert set(kept) - {"undo"} == {"format", "entry", "entry_update", "transactions"}
    for meta in ({k: v for k, v in kept.items() if k != "undo"}, None):
        db.execute(text("UPDATE idempotency_keys SET replay_meta = CAST(:m AS jsonb) "
                        "WHERE key = :k"), {"m": meta and json.dumps(meta), "k": key})
        db.commit()
        _refused(home, "b", water, key, NOTHING)
    db.execute(text("UPDATE idempotency_keys SET replay_meta = CAST(:m AS jsonb) WHERE key = :k"),
               {"m": json.dumps(kept), "k": key})
    db.commit()

    # Past its 7 days, though the daily job has not deleted it yet. Just before, it works.
    _age(home, key, "7 days 1 minute")
    _refused(home, "b", water, key, NOTHING)
    _age(home, key, "6 days 23 hours")
    assert _said(_undo(home, "b", water, key)) == (
        200, {"entry_id": water, "transaction_id": payment})

    # Held before.
    held = _water(home, "Held")
    _debit(a_client, a, home["joint"], OCT, "Planned", budget_entry_id=held)
    key, r = _pay(home, "a", held)
    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (200, "posted_pending"), r.text
    _refused(home, "a", held, key, NOTHING)

    # Already there: the other person's payment.
    there = _water(home, "There")
    _paid(home, "a", there)
    key, r = _pay(home, "b", there)
    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (200, "already_posted"), r.text
    _refused(home, "b", there, key, NOTHING)

    # From another account.
    elsewhere = _water(home, "Elsewhere")
    key, _ = _paid(home, "a", elsewhere, account_id=home["a_private"])
    _refused(home, "a", elsewhere, key, NOTHING)

    # A transfer, and money received.
    for name, more in (("Savings", {"transfer_to_account_id": home["a_private"]}),
                       ("Rent received", {"entry_type": "income"})):
        other = _entry(a_client, a, home["joint"], OCT, name, **more)
        key, _ = _paid(home, "a", other)
        _refused(home, "a", other, key, NOTHING)

    # Charged on a card: recorded, not posted.
    charged = _water(home, "Charged", account=_shared_card(home))
    key, _ = _paid(home, "a", charged, is_posted=False)
    _refused(home, "a", charged, key, NOTHING)

    # Post all due, whose key is another press's.
    several = _water(home, "Several")
    key = str(uuid.uuid4())
    assert _press(home, "a", f"{several}/materialize-due", key=key).status_code == 200
    _refused(home, "a", several, key, NOTHING)


# --- AC4 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("who", ["a", "d", "b"], ids=["owner", "admin", "editor"])
def test_who_may_undo(home, who):
    water = _water(home)
    key, payment = _paid(home, who, water)
    # A viewer and a stranger learn nothing, with a key of someone else's or with none.
    for other in ("v", "s"):
        for sent in (key, str(uuid.uuid4())):
            _refused(home, other, water, sent, NOT_FOUND)
    assert _said(_undo(home, who, water, key)) == (
        200, {"entry_id": water, "transaction_id": payment})


@pytest.mark.parametrize("role", ["viewer", None], ids=["made_a_viewer", "removed"])
def test_who_may_undo_after_losing_access(home, role):
    """The first Undo, and the repeat of one that worked."""
    first, second = _water(home), _water(home, "Power")
    first_key, _ = _paid(home, "b", first)
    second_key, payment = _paid(home, "b", second)
    undo_key = str(uuid.uuid4())
    assert _undo(home, "b", second, second_key, undo_key).status_code == 200
    _role(home, "b", role)

    _refused(home, "b", first, first_key, NOT_FOUND)
    again = _refused(home, "b", second, second_key, NOT_FOUND, key=undo_key)
    for said in (str(second), str(payment)):
        assert said not in again.text


@pytest.mark.parametrize("step", ["first", "payment_deleted", "repeated"])
def test_who_may_undo_when_the_bill_moved(home, step):
    """The bill is on an account the editor may change now. The payment was on one they have
    lost, so they are told neither that it changed nor what was undone."""
    client, a = home["client"], home["a"]
    other = sw_post(client, a, "/accounts/", {
        "name": "Bills account", "account_type": "checking", "balance": 0})["id"]
    sw_share(home["db"], other, home["b"]["id"], "editor", a["id"])
    water = _water(home)
    key, payment = _paid(home, "b", water)
    undo_key = str(uuid.uuid4())
    if step == "repeated":
        assert _undo(home, "b", water, key, undo_key).status_code == 200
    elif step == "payment_deleted":
        _delete(home, water, payment)
    _put(client, a, water, {"account_id": other})
    if step == "repeated":  # still able to delete there: the first answer
        again = _undo(home, "b", water, key, undo_key)
        assert _said(again) == (200, {"entry_id": water, "transaction_id": payment})
    else:
        _refused(home, "b", water, key, CHANGED)
    _role(home, "b")

    r = _refused(home, "b", water, key, NOT_FOUND, key=undo_key)
    assert str(water) not in r.text and str(payment) not in r.text


@pytest.mark.parametrize("step", ["first", "repeated"])
def test_who_may_undo_when_the_creator_lost_the_role(home, step):
    """The editor made the bill, so the owner's press needs the editor's role there too, as
    Mark paid does."""
    water = _entry(home["client"], home["b"], home["joint"], OCT, "Water")
    key, payment = _paid(home, "a", water)
    undo_key = str(uuid.uuid4())
    if step == "repeated":
        assert _undo(home, "a", water, key, undo_key).status_code == 200
    _role(home, "b", "viewer")
    _refused(home, "a", water, key, NOT_FOUND, key=undo_key)
    _role(home, "b", "editor")
    assert _said(_undo(home, "a", water, key, undo_key)) == (
        200, {"entry_id": water, "transaction_id": payment})


# --- AC5 ---------------------------------------------------------------------------------------

def test_undo_repeats_and_the_payment_key_after_it(home):
    water = _water(home, **TWO_LEFT)
    key, payment = _paid(home, "b", water)
    undo_key = str(uuid.uuid4())

    first = _undo(home, "b", water, key, undo_key)
    after = _stored(home)
    again = _undo(home, "b", water, key, undo_key)

    assert _said(first) == (200, {"entry_id": water, "transaction_id": payment})
    assert (again.status_code, again.content) == (200, first.content)
    assert _stored(home) == after and _bill(home, water) == (OCT, 2, True)

    # Another key, and none, after it worked.
    _refused(home, "b", water, key, CHANGED)
    before = _stored(home)
    assert _said(_press(home, "b", f"{water}/materialize/undo", {"payment_key": key})) == CHANGED
    assert _stored(home) == before

    # The payment's own request again.
    _, r = _pay(home, "b", water, key=key)
    assert _said(r) == (409, {"detail": "Transaction no longer exists; resend with a new key"})
    assert _stored(home) == before

    # A new press is a payment of its own, which the first Undo doesn't reach.
    _, second = _paid(home, "b", water)
    assert _undo(home, "b", water, key, undo_key).content == first.content
    assert [row[0] for row in _rows(home, water)] == [second]


# --- AC6 ---------------------------------------------------------------------------------------

@pytest.fixture
def in_order(home, monkeypatch):
    """Runs two requests at once, each on a session of its own. The first holds the owner's
    lock until the second, which has read the bill by then, waits for it."""
    from app.core import locking
    from app.core.database import SessionLocal

    engine = SessionLocal.kw["bind"]
    real = locking.lock_owner_budgets

    def run(first, second) -> list:
        workers = [Worker(first), Worker(second)]
        held, started, sessions = threading.Event(), threading.Event(), []

        def lock(db, owner_id):
            real(db, owner_id)
            pid = db.execute(text("SELECT pg_backend_pid()")).scalar()
            if pid not in sessions:
                sessions.append(pid)
            if not held.is_set():  # the first; the second starts after this
                held.set()
                assert started.wait(30)  # a thread not started yet reads as finished
                assert _wait_blocked(engine, pid, workers[1]), "the second did not wait"

        with monkeypatch.context() as patch:
            patch.setattr(locking, "lock_owner_budgets", lock)
            workers[0].thread.start()
            assert held.wait(30), workers[0].error
            workers[1].thread.start()
            started.set()
            for worker in workers:
                worker.thread.join(60)
        for worker in workers:
            assert not worker.thread.is_alive()
            if worker.error is not None:
                raise worker.error
        assert len(sessions) == 2
        return [worker.result for worker in workers]

    return run


def _due_of(home, entry_id) -> dict:
    """The bill's own rows of ``GET /dashboard/due``, for the owner and the editor, without
    its id."""
    def rows(value):
        items = value["items"] if isinstance(value, dict) and "items" in value else value
        return [{k: v for k, v in row.items() if k not in ("source_id", "entry_id")}
                for row in (items if isinstance(items, list) else [])
                if isinstance(row, dict) and entry_id in (row.get("source_id"), row.get("entry_id"))]

    return {who: {name: rows(value) for name, value in _due(home, who).items()} for who in "ab"}


def _agree(home, water, twin, paid_by) -> None:
    """Water, after the race, is as ``twin``, where the same was done one after the other:
    its due list, next date and count. Its payments are ``paid_by``'s, and the balance and the
    budget count each payment once."""
    assert _due_of(home, water) == _due_of(home, twin)
    assert _bill(home, water) == _bill(home, twin)
    home["db"].rollback()
    assert [tuple(row) for row in home["db"].execute(text(
        "SELECT created_by_actor, occurrence_date::date::text FROM transactions "
        "WHERE budget_entry_id = :e ORDER BY occurrence_date"), {"e": water})] == [
            (home[who]["id"], day) for who, day in paid_by]
    payments = len(_rows(home, water) + _rows(home, twin))
    assert (_balance(home, home["joint"]), _spent(home)) == (
        10_000 - 1_000 * payments, _spent_on(home, water, twin))


def _spent_on(home, *bills) -> float:
    """October's payments of the bills: what an October budget counts."""
    return 1_000.0 * sum(day == OCT for bill in bills for _, _, day, _ in _rows(home, bill))


BILL = pytest.mark.parametrize("bill", [{}, TWO_LEFT], ids=["open", "two_left"])


@BILL
def test_undo_at_the_same_time(home, in_order, bill):
    """Two Undos of one payment, each with a key of its own: twice, so either comes first."""
    water, twin = _water(home, **bill), _water(home, **bill)
    for _ in range(2):
        key, payment = _paid(home, "b", water)
        first, second = in_order(lambda: _undo(home, "b", water, key),
                                 lambda: _undo(home, "b", water, key))
        assert _said(first) == (200, {"entry_id": water, "transaction_id": payment})
        assert _said(second) == CHANGED
        _agree(home, water, twin, [])


@BILL
@pytest.mark.parametrize("first", ["paid", "undone"])
def test_undo_at_the_same_time_as_their_press_for_that_date(home, in_order, first, bill):
    water, twin = _water(home, **bill), _water(home, **bill)
    key, payment = _paid(home, "a", water)
    presses = {"undone": lambda: _undo(home, "a", water, key),
               "paid": lambda: _pay(home, "b", water)[1]}
    order = [first, "undone" if first == "paid" else "paid"]
    said = dict(zip(order, in_order(*(presses[name] for name in order)), strict=True))

    assert _said(said["undone"]) == (200, {"entry_id": water, "transaction_id": payment})
    outcome = said["paid"].headers["X-Occurrence-Outcome"]
    if first == "paid":
        assert (said["paid"].status_code, outcome, said["paid"].json()["id"]) == (
            200, "already_posted", payment)
        _agree(home, water, twin, [])
        assert _bill(home, water)[0] == OCT
    else:
        assert (said["paid"].status_code, outcome) == (201, "created")
        _paid(home, "b", twin)
        _agree(home, water, twin, [("b", OCT)])
        assert _bill(home, water)[0] == NOV


@BILL
@pytest.mark.parametrize("first", ["paid", "undone"])
def test_undo_at_the_same_time_as_their_press_for_the_next_date(home, in_order, first, bill):
    water, twin = _water(home, **bill), _water(home, **bill)
    key, payment = _paid(home, "a", water)
    presses = {"undone": lambda: _undo(home, "a", water, key),
               "paid": lambda: _pay(home, "b", water, day=NOV)[1]}
    order = [first, "undone" if first == "paid" else "paid"]
    said = dict(zip(order, in_order(*(presses[name] for name in order)), strict=True))

    if first == "paid":
        assert _said(said["undone"]) == CHANGED
        assert said["paid"].status_code == 201, said["paid"].text
        _paid(home, "a", twin)
        _paid(home, "b", twin, day=NOV)
        _agree(home, water, twin, [("a", OCT), ("b", NOV)])
        return
    # Undone first, their press is the one of a bill whose October was never paid.
    assert _said(said["undone"]) == (200, {"entry_id": water, "transaction_id": payment})
    _, today = _pay(home, "b", twin, day=NOV)
    assert said["paid"].status_code == today.status_code == (409 if bill else 201), today.text
    if bill:
        assert said["paid"].json() == json.loads(
            today.text.replace(f'"source_id":{twin}', f'"source_id":{water}'))
    else:
        for name in ("X-Occurrence-Outcome", "X-Occurrence-Recorded", "X-Occurrences-Skipped"):
            assert said["paid"].headers[name] == today.headers[name]
        assert today.headers["X-Occurrences-Skipped"] == OCT
    _agree(home, water, twin, [] if bill else [("b", NOV)])


# --- AC7 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("fails", ["between_the_steps", "after_both"])
def test_undo_is_one_commit(home, monkeypatch, fails):
    from app.routers import budget_entries
    from app.services import payment_undo

    water = _water(home, **ONE_LEFT)
    key, payment = _paid(home, "b", water)
    before, undo_key = _stored(home), str(uuid.uuid4())

    def fail(*args, **kwargs):
        raise RuntimeError("simulated failure")

    with monkeypatch.context() as patch:
        if fails == "between_the_steps":
            patch.setattr(payment_undo, "restore", fail)
        else:
            patch.setattr(budget_entries, "finish", fail)
        with pytest.raises(RuntimeError, match="simulated failure"):
            _undo(home, "b", water, key, undo_key)
    assert _stored(home) == before

    # Nothing was stored for the key either, so the same request can be sent again.
    assert _said(_undo(home, "b", water, key, undo_key)) == (
        200, {"entry_id": water, "transaction_id": payment})


# --- AC9 ---------------------------------------------------------------------------------------

def _encoded(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def test_mark_paid_and_delete_answer_as_before(home):
    """The bytes and headers of Mark paid, its repeat and Delete, written out here."""
    water = _water(home, **TWO_LEFT)
    key, first = _pay(home, "b", water)
    payment = first.json()["id"]
    headers = dict(home["b"]["headers"])
    row = home["client"].get(f"{API}/transactions/{payment}", headers=headers).json()
    _, again = _pay(home, "b", water, key=key)

    for r in (first, again):
        assert (r.status_code, r.content) == (201, _encoded(row))
        assert {k: v for k, v in r.headers.items() if k.startswith("x-occurrence")} == {
            "x-occurrence-outcome": "created", "x-occurrence-recorded": OCT,
            "x-occurrences-skipped-count": "0"}
    assert first.headers.keys() == again.headers.keys()
    home["db"].rollback()
    stored = home["db"].execute(text(
        "SELECT status_code, response_json, response_headers FROM idempotency_keys "
        "WHERE key = :k"), {"k": key}).one()
    assert (stored.status_code, stored.response_json) == (201, row)
    assert stored.response_headers == {
        "X-Occurrence-Outcome": "created", "X-Occurrence-Recorded": OCT,
        "X-Occurrences-Skipped-Count": "0"}

    # Without a key, the same reply: the last payment, and the bill has ended.
    r = _press(home, "b", f"{water}/materialize", {"occurrence_date": f"{NOV}T00:00:00"})
    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (201, "created"), r.text
    assert r.json().keys() == row.keys()

    deleted = home["client"].delete(f"{API}/transactions/{payment}", headers=headers)
    assert (deleted.status_code, deleted.content) == (
        200, b'{"message":"Transaction deleted successfully"}')
    # The last date the bill used: its delete says that it is due again, once (STU-1043).
    version, undo_key = r.json()["updated_at"], str(uuid.uuid4())
    for body in (b'{"message":"Transaction deleted successfully","bill_due_again":'
                 b'{"entry_id":%d,"due_date":"2026-11-05","autopay_off":false}}' % water,
                 {"outcome": "deleted", "id": r.json()["id"], "updated_at": version}):
        got = home["client"].delete(
            f"{API}/transactions/{r.json()['id']}", params={"expected_updated_at": version or "null"},
            headers={**headers, "Idempotency-Key": undo_key})
        assert got.status_code == 200, got.text
        assert (got.content if isinstance(body, bytes) else got.json()) == body
    assert _balance(home, home["joint"]) == 10_000 and _bill(home, water) == (NOV, 1, True)


# --- STU-1030: taking the link off a payment ---------------------------------------------------

def _owed_dates(home, water) -> list:
    """The bill's dates the due list asks for."""
    return [p["occurrence_date"] for p in _due(home, "a")["payables"]
            if p["source"] == "budget_entry" and p["source_id"] == water]


def test_unlinking_a_marked_payment_makes_its_date_due_again(home):
    water = _water(home, **TWO_LEFT)
    _, payment = _paid(home, "a", water)
    balance = _balance(home, home["joint"])

    _edit(home, payment, budget_entry_id=None)

    assert (_rows(home, water), _balance(home, home["joint"])) == ([], balance)
    assert _bill(home, water) == (OCT, 2, True)
    assert _owed_dates(home, water) == [OCT, NOV]


def test_unlinking_a_hand_linked_entry_makes_its_date_due_again(home):
    water = _water(home, **TWO_LEFT)
    payment = _debit(home["client"], home["a"], home["joint"], OCT, "Water by hand", posted=True,
                     budget_entry_id=water)
    balance = _balance(home, home["joint"])
    assert (_bill(home, water), _owed_dates(home, water)) == ((OCT, 2, True), [NOV])

    _edit(home, payment, budget_entry_id=None)

    assert (_rows(home, water), _balance(home, home["joint"])) == ([], balance)
    assert _bill(home, water) == (OCT, 2, True)
    assert _owed_dates(home, water) == [OCT, NOV]
