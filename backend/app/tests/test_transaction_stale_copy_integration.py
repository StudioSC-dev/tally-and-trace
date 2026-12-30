"""An edit, delete or Make repeat made from an old copy of a transaction is refused (STU-964).

The caller may send ``expected_updated_at``, the ``updated_at`` of the copy they saw: left
out, nothing is checked; a time must equal the row's; null says the row was never edited.
A stale copy is a 409 with ``{"code": "stale_copy"}`` and changes nothing. In a delete's
address, null is the word ``null``.

The races hold one real request inside its transaction, once it has the owner's lock,
until the other waits on it in Postgres. Every figure is made up. Skips without a database.
"""
import os
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from urllib.parse import quote

import pytest
from sqlalchemy import create_engine, text

from app.tests.conftest import API, sw_db_reachable, sw_post
from app.tests.test_card_charges_integration import pin_clock
from app.tests.test_foreign_posting_integration import (  # noqa: F401  (fp is a fixture)
    _pending_foreign, _pending_local, _pending_transfer, _revoke_c, fp,
)
from app.tests.test_receipt_cleanup_integration import _file, _upload, uploads  # noqa: F401

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

REF = datetime(2026, 11, 4, 2, 0)  # 10:00 in Manila
DAY = "2026-11-04T00:00:00"
OMIT = object()
REPEAT = {"cadence": "monthly", "end_mode": "indefinite"}
NOT_FOUND = "Transaction not found"
ALREADY_LINKED = "This transaction already belongs to a recurring entry"
NOT_CREATOR = "Only the transaction's creator can make it repeat"
KEY_REUSED = "This Idempotency-Key was already used for a different request"
WAIT = 20

STATE = {
    "transactions": "SELECT * FROM transactions WHERE user_id = ANY(:u) ORDER BY id",
    "tags": "SELECT tt.* FROM transaction_tags tt JOIN transactions t ON t.id = tt.transaction_id"
            " WHERE t.user_id = ANY(:u) ORDER BY tt.transaction_id, tt.tag_id",
    # The balance, the autopay settings and everything else on the account.
    "accounts": "SELECT * FROM accounts WHERE user_id = ANY(:u) ORDER BY id",
    "budgets": "SELECT * FROM allocations WHERE user_id = ANY(:u) ORDER BY id",
    "entries": "SELECT * FROM budget_entries WHERE user_id = ANY(:u) ORDER BY id",
    "keys": "SELECT * FROM idempotency_keys WHERE user_id = ANY(:u) ORDER BY user_id, key",
}


# --- helpers ----------------------------------------------------------------------------------

class World:
    """Requests as any of ``people``, and everything they own as stored."""

    def __init__(self, client, db, *people):
        self.client, self.db = client, db
        self.ids = [p["id"] for p in people]

    def state(self):
        self.db.rollback()
        out = {name: [tuple(r) for r in self.db.execute(text(sql), {"u": self.ids})]
               for name, sql in STATE.items()}
        self.db.rollback()
        return out

    def sql(self, statement, **params):
        self.db.rollback()
        self.db.execute(text(statement), params)
        self.db.commit()

    def stored(self, txn):
        self.db.rollback()
        row = self.db.execute(text("SELECT * FROM transactions WHERE id = :t"),
                              {"t": txn}).mappings().first()
        self.db.rollback()
        return dict(row) if row else None

    def get(self, who, txn):
        r = self.client.get(f"{API}/transactions/{txn}", headers=who["headers"])
        assert r.status_code == 200, r.text
        return r.json()

    def edit(self, who, txn, version=OMIT, **fields):
        body = fields if version is OMIT else {**fields, "expected_updated_at": version}
        return self.client.put(f"{API}/transactions/{txn}", json=body, headers=who["headers"])

    def delete(self, who, txn, version=OMIT):
        path = f"{API}/transactions/{txn}"
        if version is not OMIT:
            word = "null" if version is None else quote(version, safe="")
            path += f"?expected_updated_at={word}"
        return self.client.delete(path, headers=who["headers"])

    def repeat(self, who, txn, version=OMIT, key=None, **fields):
        edits = fields if version is OMIT else {**fields, "expected_updated_at": version}
        headers = dict(who["headers"])
        if key is not None:
            headers["Idempotency-Key"] = key
        return self.client.post(f"{API}/transactions/{txn}/repeat", headers=headers,
                                json={"transaction": edits, "repeat": REPEAT})

    def send(self, action, who, txn, version=OMIT):
        if action == "edit":
            return self.edit(who, txn, version, description="Changed", amount=70)
        if action == "delete":
            return self.delete(who, txn, version)
        return self.repeat(who, txn, version, description="Changed")

    def entries(self, who):
        self.db.rollback()
        return self.db.execute(text("SELECT count(*) FROM budget_entries WHERE user_id = :u"),
                               {"u": who["id"]}).scalar_one()


def _debit(world, who, account, posted=True, **extra):
    return sw_post(world.client, who, "/transactions/", {
        "account_id": account, "amount": 25, "transaction_type": "debit",
        "description": "Lunch", "transaction_date": DAY, "is_posted": posted, **extra})["id"]


def _touch(world, who, txn, description="Edited elsewhere"):
    """Someone's edit after the copy was read; the row's new version."""
    r = world.edit(who, txn, description=description)
    assert r.status_code == 200, r.text
    return r.json()["updated_at"]


def _stale(r):
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == "stale_copy"
    assert r.json()["detail"]["message"]


def _missing(r, detail=NOT_FOUND):
    assert (r.status_code, r.json()) == (404, {"detail": detail}), r.text


def _utc(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


@pytest.fixture
def world(sw, sw_client, sw_db, monkeypatch):
    pin_clock(monkeypatch, REF)
    return World(sw_client, sw_db, sw["a"], sw["b"], sw["v"], sw["d"], sw["s"])


def _rich_row(world, a, account, uploads):  # noqa: F811
    """A posted debit with a tag, a stored receipt and a budget it counts toward."""
    client = world.client
    food = sw_post(client, a, "/categories/", {"name": "Food"})["id"]
    sw_post(client, a, "/allocations/", {
        "name": "Food budget", "allocation_type": "budget", "account_id": account,
        "target_amount": 900, "configuration": {"category_ids": [food]}})
    tag, other_tag = (sw_post(client, a, "/tags/", {"name": n})["id"] for n in ("Trip", "Work"))
    txn = _debit(world, a, account, category_id=food, tag_ids=[tag])
    _upload(client, a, txn)
    return txn, other_tag, _file(uploads, world.stored(txn)["receipt_url"])


def _loan_payment(world, a, sw_loan, funding, posted=True):
    """A payment into the loan, with the loan's autopay on."""
    txn = sw_post(world.client, a, f"/accounts/{sw_loan}/loan-payment", {
        "from_account_id": funding, "transaction_date": DAY, "is_posted": posted})["id"]
    world.sql("UPDATE accounts SET auto_post_enabled = TRUE WHERE id = :a", a=sw_loan)
    return txn


def _autopay(world, loan):
    world.db.rollback()
    return world.db.execute(text("SELECT auto_post_enabled FROM accounts WHERE id = :a"),
                            {"a": loan}).scalar_one()


# --- AC1: edits -------------------------------------------------------------------------------

def test_edit_with_current_version_saves(world, sw):
    a = sw["a"]
    txn = _debit(world, a, sw["joint"])
    assert world.get(a, txn)["updated_at"] is None
    first = world.edit(a, txn, None, amount=30)
    assert first.status_code == 200, first.text
    second = world.edit(a, txn, first.json()["updated_at"], amount=40)
    assert second.status_code == 200, second.text
    body = second.json()
    assert "expected_updated_at" not in body
    assert body["amount"] == 40 and body["updated_at"] != first.json()["updated_at"]
    assert _utc(body["updated_at"]) == world.stored(txn)["updated_at"]
    assert world.get(a, txn) == body
    # An editor who isn't the creator is checked the same way.
    _stale(world.edit(sw["b"], txn, first.json()["updated_at"], amount=50))
    r = world.edit(sw["b"], txn, body["updated_at"], amount=50)
    assert r.status_code == 200 and r.json()["view"] == "shared_full", r.text


@pytest.mark.parametrize("case", ["row", "autopay", "receipt"])
def test_edit_with_old_version_changes_nothing(world, sw, uploads, case):  # noqa: F811
    a, joint, loan = sw["a"], sw["joint"], sw["a_loan"]
    path = None
    if case == "autopay":
        txn = _loan_payment(world, a, loan, sw["a_private"])
        fields = {"is_posted": False}
    else:
        txn, tag, path = _rich_row(world, a, joint, uploads)
        fields = ({"receipt_url": None} if case == "receipt" else
                  {"amount": 400, "account_id": sw["a_private"], "category_id": None,
                   "tag_ids": [tag], "description": "Old copy"})
    old = world.get(a, txn)["updated_at"]
    current = _touch(world, a, txn)
    before = world.state()

    _stale(world.edit(a, txn, old, **fields))
    assert world.state() == before
    assert path is None or path.is_file()
    assert case != "autopay" or _autopay(world, loan) is True

    # The same edit from the current copy does all of it.
    r = world.edit(a, txn, current, **fields)
    assert r.status_code == 200, r.text
    after = world.state()
    if case == "autopay":
        assert _autopay(world, loan) is False
    elif case == "receipt":
        assert not path.exists() and world.stored(txn)["receipt_url"] is None
    else:
        for name in ("transactions", "accounts", "budgets", "tags"):
            assert after[name] != before[name], name


# --- AC2: the rule ----------------------------------------------------------------------------

@pytest.mark.parametrize("action", ["edit", "delete", "repeat"])
def test_left_out_null_and_time(world, sw, action):
    a = sw["a"]
    ok = 201 if action == "repeat" else 200
    for edited in (False, True):
        # What is sent, from the row's own version, and whether it is accepted.
        cases = [("left out", lambda v: OMIT, True), ("null", lambda v: None, not edited),
                 ("a different time", lambda v: "2026-01-02T03:04:05.678901+00:00", False)]
        if edited:
            cases += [
                ("the time", lambda v: v, True),
                ("the same instant elsewhere", lambda v: _utc(v).astimezone(
                    timezone(timedelta(hours=8))).isoformat(), True),
                ("a microsecond off", lambda v: (
                    _utc(v) + timedelta(microseconds=1)).isoformat(), False),
                ("cut to the second", lambda v: (
                    _utc(v) + timedelta(microseconds=1)).replace(microsecond=0).isoformat(), False),
                ("out of range as UTC", lambda v: "0001-01-01T00:00:00+14:00", False)]
        for name, sent, accepted in cases:
            txn = _debit(world, a, sw["joint"])
            version = _touch(world, a, txn) if edited else None
            if edited:  # never on a whole second, so "cut to the second" differs
                world.sql("UPDATE transactions SET updated_at = date_trunc('second', updated_at)"
                          " + interval '123456 microseconds' WHERE id = :t", t=txn)
                version = world.get(a, txn)["updated_at"]
            before = world.state()
            r = world.send(action, a, txn, sent(version))
            if accepted:
                assert r.status_code == ok, (name, edited, r.text)
                assert world.state() != before
            else:
                _stale(r)
                assert world.state() == before, (name, edited)


def test_make_repeat_with_omitted_and_null_version(world, sw):
    a = sw["a"]
    fresh, edited, unchecked = (_debit(world, a, sw["joint"]) for _ in range(3))
    _touch(world, a, edited)
    _touch(world, a, unchecked)

    before = world.state()
    _stale(world.repeat(a, edited, None, amount=90))
    assert world.state() == before

    for txn, version in ((fresh, None), (unchecked, OMIT)):
        r = world.repeat(a, txn, version)
        assert r.status_code == 201, r.text
        assert world.stored(txn)["budget_entry_id"] == r.json()["entry"]["id"]
    assert world.entries(a) == 2


@pytest.mark.parametrize("bad", ["yesterday", "", "2026-13-40T00:00:00Z"])
def test_invalid_version_changes_nothing(world, sw, bad):
    a = sw["a"]
    txn = _debit(world, a, sw["joint"])
    _touch(world, a, txn)
    before = world.state()
    for action in ("edit", "delete", "repeat"):
        r = world.send(action, a, txn, bad)
        assert r.status_code == 422, (action, r.text)
        assert world.state() == before, action
    # A "+" sent unencoded in an address is a space, so the time is malformed.
    raw = _utc(world.get(a, txn)["updated_at"]).isoformat()
    assert "+00:00" in raw
    r = world.client.delete(f"{API}/transactions/{txn}?expected_updated_at={raw}",
                            headers=a["headers"])
    assert r.status_code == 422, r.text
    assert world.state() == before


# --- AC3: delete and limited rows -------------------------------------------------------------

@pytest.mark.parametrize("case", ["row", "autopay", "limited"])
def test_delete_with_current_and_old_version(world, sw, uploads, case):  # noqa: F811
    a, b, joint = sw["a"], sw["b"], sw["joint"]
    path = None
    if case == "autopay":
        txn = _loan_payment(world, a, sw["a_loan"], sw["a_private"])
    elif case == "row":
        txn, _, path = _rich_row(world, a, joint, uploads)
    else:
        # Bea's planned transfer out of her own bank: Alice sees it limited, and may
        # delete it as an owner of one side.
        txn = sw_post(world.client, b, "/transactions/", {
            "account_id": sw["b_private"], "transfer_from_account_id": sw["b_private"],
            "transfer_to_account_id": joint, "amount": 60, "transaction_type": "transfer",
            "transaction_date": DAY, "is_posted": False})["id"]
    editor = b if case == "limited" else a
    _touch(world, editor, txn)
    seen = world.get(a, txn)
    assert seen["view"] == ("limited" if case == "limited" else "full")
    old = _utc(seen["updated_at"]).isoformat()
    _touch(world, editor, txn, "And again")
    current = _utc(world.get(a, txn)["updated_at"]).isoformat()
    assert old.endswith("+00:00") and "." in old and current != old
    before = world.state()

    _stale(world.delete(a, txn, old))
    assert world.state() == before
    assert path is None or path.is_file()
    assert case != "autopay" or _autopay(world, sw["a_loan"]) is True

    r = world.delete(a, txn, current)
    assert r.status_code == 200, r.text
    assert world.stored(txn) is None
    assert path is None or not path.exists()
    assert case != "autopay" or _autopay(world, sw["a_loan"]) is False


def test_limited_row_has_a_version(world, sw, monkeypatch):
    from app.core.access import RecordAccess

    a, b, d, joint = sw["a"], sw["b"], sw["d"], sw["joint"]
    planned = sw_post(world.client, b, "/transactions/", {
        "account_id": sw["b_private"], "transfer_from_account_id": sw["b_private"],
        "transfer_to_account_id": joint, "amount": 60, "transaction_type": "transfer",
        "transaction_date": DAY, "is_posted": False})["id"]

    def listed(who):
        r = world.client.get(f"{API}/transactions/", params={"ids": [planned]},
                             headers=who["headers"])
        assert r.status_code == 200, r.text
        (row,) = r.json()["items"]
        assert row == world.get(who, planned) and row["view"] == "limited"
        return row

    flags = ("can_delete", "can_post", "can_revert")
    row = listed(a)
    assert [row["permissions"][f] for f in flags] == [True, False, False]
    assert "updated_at" in row and row["updated_at"] is None  # never edited
    # Dee may do none of the three, so she is given no version at all.
    assert "updated_at" not in listed(d)

    version = _touch(world, b, planned)
    assert listed(a)["updated_at"] == version
    assert "updated_at" not in listed(d)

    # Any one of the three is enough. Today's rules only ever give a limited row
    # ``can_delete``, so the flags are set here.
    real = RecordAccess.permissions
    for chosen in (*flags, "can_tag"):
        with monkeypatch.context() as m:
            m.setattr(RecordAccess, "permissions", lambda self, record: {
                **dict.fromkeys(real(self, record), False), chosen: True})
            assert ("updated_at" in listed(d)) is (chosen in flags), chosen

    # Never a field the limited schema hides from its reader.
    schema = world.client.get(f"{API}/openapi.json").json()["components"]["schemas"]
    assert {"updated_at", "display_description"} <= set(
        schema["LimitedTransaction"]["properties"])


# --- AC4: the owner's exception ---------------------------------------------------------------

@pytest.mark.parametrize("case", [
    "post", "revert", "foreign debit", "foreign credit", "transfer"])
def test_owner_exception_is_checked(sw_client, sw_db, fp, case):  # noqa: F811
    a, c = fp["a"], fp["c"]
    world = World(sw_client, sw_db, a, c)
    body = {"is_posted": True}
    if case in ("post", "revert"):
        txn = _pending_local(sw_client, c, fp["php"])
        if case == "revert":
            assert world.edit(c, txn, is_posted=True).status_code == 200
            body = {"is_posted": False}
    elif case == "transfer":
        txn = _pending_transfer(sw_client, c, fp["php"], fp["usd"], 5_800)
        body["received_amount"] = 100
    else:
        txn = _pending_foreign(sw_client, c, fp["php"])
        if case == "foreign credit":
            assert world.edit(c, txn, transaction_type="credit").status_code == 200
        body["amount"] = 4_700
    old = world.get(a, txn)["updated_at"]
    _touch(world, c, txn)
    _revoke_c(sw_db, fp)
    seen = world.get(a, txn)
    assert seen["permissions"]["can_edit"] is False
    before = world.state()

    _stale(world.edit(a, txn, old, **body))
    assert world.state() == before
    # The version widens nothing: any other field is still refused, whatever is sent.
    _missing(world.edit(a, txn, seen["updated_at"], **body, description="No"))
    assert world.state() == before

    r = world.edit(a, txn, seen["updated_at"], **body)
    assert r.status_code == 200, r.text
    row = world.stored(txn)
    assert row["is_posted"] is body["is_posted"]
    assert _utc(r.json()["updated_at"]) == row["updated_at"]
    for field, value in body.items():
        assert row[field] == value
    assert world.state()["accounts"] != before["accounts"]


# --- AC5: no access ---------------------------------------------------------------------------

def test_no_access_gets_404_before_the_check(world, sw):
    a, b, joint = sw["a"], sw["b"], sw["joint"]
    old = "2026-01-02T03:04:05.678901+00:00"
    theirs = _debit(world, a, joint)
    lost = _debit(world, b, joint)  # Bea's own row, posted, before she is demoted
    current = {txn: _touch(world, b, txn) for txn in (theirs, lost)}
    world.sql("UPDATE account_shares SET role = 'viewer' WHERE id = :s", s=sw["shares"]["b"])
    before = world.state()
    for txn, who in ((theirs, sw["v"]), (theirs, sw["s"]), (theirs, b), (lost, b)):
        for version in (old, None, current[txn], OMIT):
            for action in ("edit", "delete", "repeat"):
                _missing(world.send(action, who, txn, version))
    assert world.state() == before


# --- AC6: races -------------------------------------------------------------------------------

@pytest.fixture
def engine():
    e = create_engine(os.environ["DATABASE_URL"])
    yield e
    e.dispose()


def _race(monkeypatch, engine, first, second):
    """``(first's reply, second's)``: ``first`` takes the owner's lock and holds it, its
    transaction open, until ``second``, which has already read the row, waits on it in
    Postgres."""
    from app.core import locking

    real = locking.lock_owner_budgets
    counter, guard = [0], threading.Lock()
    locked = threading.Event()
    blocked = []

    def gated(db, owner_id):
        with guard:
            counter[0] += 1
            turn = counter[0]
        real(db, owner_id)
        if turn != 1:
            return
        pid = db.execute(text("SELECT pg_backend_pid()")).scalar()
        locked.set()
        deadline = time.monotonic() + WAIT
        with engine.connect() as probe:
            while not blocked and time.monotonic() < deadline:
                if probe.execute(text("SELECT count(*) FROM pg_stat_activity WHERE "
                                      "pg_blocking_pids(pid) @> ARRAY[CAST(:p AS integer)]"),
                                 {"p": pid}).scalar():
                    blocked.append(True)
                probe.rollback()
                time.sleep(0.02)

    replies, errors = {}, []

    def run(name, call):
        try:
            replies[name] = call()
        except BaseException as exc:  # re-raised in the test thread
            errors.append(exc)

    with monkeypatch.context() as m:
        m.setattr(locking, "lock_owner_budgets", gated)
        threads = [threading.Thread(target=run, args=args, daemon=True)
                   for args in (("first", first), ("second", second))]
        threads[0].start()
        assert locked.wait(WAIT), errors
        threads[1].start()
        for t in threads:
            t.join(WAIT * 2)
        assert not any(t.is_alive() for t in threads), "a request did not finish"
    if errors:
        raise errors[0]
    assert blocked, "the second request never waited on the first"
    return replies["first"], replies["second"]


def _balance(world, account):
    world.db.rollback()
    return world.db.execute(text("SELECT balance FROM accounts WHERE id = :a"),
                            {"a": account}).scalar_one()


@pytest.mark.parametrize("edited", [False, True])
def test_two_edits_at_once_one_wins(world, sw, engine, monkeypatch, edited):
    a, b, joint = sw["a"], sw["b"], sw["joint"]
    txn = _debit(world, a, joint)
    version = _touch(world, a, txn) if edited else None
    won, lost = _race(monkeypatch, engine,
                      lambda: world.edit(a, txn, version, amount=100),
                      lambda: world.edit(b, txn, version, amount=300))
    assert won.status_code == 200, won.text
    _stale(lost)
    row = world.stored(txn)
    assert row["amount"] == Decimal("100.00")
    assert _utc(won.json()["updated_at"]) == row["updated_at"]
    assert _balance(world, joint) == Decimal("9900.00")


def test_edit_racing_delete(world, sw, engine, monkeypatch):
    a, b, joint = sw["a"], sw["b"], sw["joint"]
    for version_of in (lambda txn: None, lambda txn: _touch(world, a, txn)):
        # The edit wins: the delete is stale.
        txn = _debit(world, a, joint)
        version = version_of(txn)
        won, lost = _race(monkeypatch, engine,
                          lambda: world.edit(a, txn, version, amount=100),
                          lambda: world.delete(b, txn, version))
        assert won.status_code == 200, won.text
        _stale(lost)
        assert world.stored(txn)["amount"] == Decimal("100.00")
        assert _balance(world, joint) == Decimal("9900.00")
        assert world.delete(a, txn, won.json()["updated_at"]).status_code == 200

        # The delete wins: there is nothing left to edit.
        txn = _debit(world, a, joint)
        version = version_of(txn)
        won, lost = _race(monkeypatch, engine,
                          lambda: world.delete(b, txn, version),
                          lambda: world.edit(a, txn, version, amount=100))
        assert won.status_code == 200, won.text
        _missing(lost)
        assert world.stored(txn) is None
        assert _balance(world, joint) == Decimal("10000.00")


@pytest.mark.parametrize("action", ["edit", "delete"])
def test_edit_race_rechecks_access_after_account_move(world, sw, engine, monkeypatch, action):
    a, b, joint, private = sw["a"], sw["b"], sw["joint"], sw["a_private"]
    txn = _debit(world, a, joint)
    version = _touch(world, a, txn)
    won, lost = _race(monkeypatch, engine,
                      lambda: world.edit(a, txn, version, account_id=private),
                      lambda: world.send(action, b, txn, version))
    assert won.status_code == 200, won.text
    _missing(lost)
    row = world.stored(txn)
    assert (row["account_id"], row["amount"]) == (private, Decimal("25.00"))
    assert (_balance(world, joint), _balance(world, private)) == (
        Decimal("10000.00"), Decimal("4975.00"))


@pytest.mark.parametrize("after", ["edit", "delete"])
def test_reply_has_its_own_version(world, sw, monkeypatch, after):
    """Another request lands between this edit's commit and its reply."""
    from sqlalchemy.orm import Session

    a, b = sw["a"], sw["b"]
    txn = _debit(world, a, sw["joint"])
    version = _touch(world, a, txn)
    real = Session.commit
    later, saved = [], []

    def commit(self):
        real(self)
        if not later:
            later.append(None)
            saved.append(world.stored(txn)["updated_at"])  # before the other request runs
            later[0] = (world.edit(b, txn, amount=300) if after == "edit"
                        else world.delete(b, txn))

    with monkeypatch.context() as m:
        m.setattr(Session, "commit", commit)
        first = world.edit(a, txn, version, amount=100)
    assert later[0].status_code == 200, later[0].text
    assert first.status_code == 200, first.text
    assert first.json()["amount"] == 100
    assert _utc(first.json()["updated_at"]) == saved[0]
    if after == "delete":
        assert world.stored(txn) is None
        return
    assert first.json()["updated_at"] != later[0].json()["updated_at"]
    assert _utc(later[0].json()["updated_at"]) == world.stored(txn)["updated_at"]
    # So the first caller's copy is stale, and says so.
    _stale(world.edit(a, txn, first.json()["updated_at"], amount=120))
    assert world.edit(a, txn, later[0].json()["updated_at"], amount=120).status_code == 200


def _clock(m, when):
    """Fix the clock an edit takes its version from (not the database's own)."""
    for module in ("app.routers.transactions", "app.core.stale_copy"):
        m.setattr(f"{module}.utc_now", lambda: when, raising=False)


@pytest.fixture
def ahead(world, sw):
    """A row whose version is later than the server's clock and the database's."""
    txn = _debit(world, sw["a"], sw["joint"])
    _touch(world, sw["a"], txn)
    world.sql("UPDATE transactions SET updated_at = now() + interval '1 hour' WHERE id = :t",
              t=txn)
    return txn, world.stored(txn)["updated_at"]


@pytest.mark.parametrize("behind", [timedelta(0), timedelta(microseconds=1), timedelta(hours=1)],
                         ids=["at the stored time", "just behind", "an hour behind"])
def test_an_edit_always_moves_the_version_forward(world, sw, monkeypatch, ahead, behind):
    a, b = sw["a"], sw["b"]
    txn, stored = ahead
    version = stored.isoformat()
    with monkeypatch.context() as m:
        _clock(m, stored - behind)
        first = world.edit(a, txn, version, amount=100)
        assert first.status_code == 200, first.text
        _stale(world.edit(b, txn, version, amount=300))
        assert _utc(first.json()["updated_at"]) == stored + timedelta(microseconds=1)
        # Nor does a later edit come back to a version already handed out.
        _clock(m, stored)
        second = world.edit(a, txn, first.json()["updated_at"], amount=200)
        assert second.status_code == 200, second.text
        for action in ("edit", "delete", "repeat"):
            for old in (version, first.json()["updated_at"]):
                _stale(world.send(action, a, txn, old))
    row = world.stored(txn)
    assert (row["amount"], row["updated_at"]) == (
        Decimal("200.00"), stored + timedelta(microseconds=2))


def test_an_old_version_never_becomes_current_again(world, sw, monkeypatch, ahead):
    """A clock that steps back and then recovers: the first copy stays stale."""
    a, b = sw["a"], sw["b"]
    txn, stored = ahead
    with monkeypatch.context() as m:
        _clock(m, stored - timedelta(hours=1))
        assert world.edit(a, txn, stored.isoformat(), amount=100).status_code == 200
        _clock(m, stored)
        assert world.edit(a, txn, amount=200).status_code == 200
        _stale(world.edit(b, txn, stored.isoformat(), amount=300))
    assert world.stored(txn)["amount"] == Decimal("200.00")


@pytest.mark.parametrize("behind", [timedelta(0), timedelta(hours=1)])
def test_make_repeat_moves_the_version_forward(world, sw, monkeypatch, ahead, behind):
    """Its link is a second write to the row, which must not put an older time back."""
    a = sw["a"]
    txn, stored = ahead
    with monkeypatch.context() as m:
        _clock(m, stored - behind)
        r = world.repeat(a, txn, stored.isoformat(), amount=90)
        assert r.status_code == 201, r.text
        saved = _utc(r.json()["transaction"]["updated_at"])
        assert saved == world.stored(txn)["updated_at"] and saved > stored
        _stale(world.repeat(a, txn, stored.isoformat(), amount=95))
        _stale(world.edit(a, txn, stored.isoformat(), amount=95))
        assert world.edit(a, txn, saved.isoformat(), amount=95).status_code == 200


# --- AC7: Make repeat -------------------------------------------------------------------------

def test_stale_make_repeat_changes_nothing(world, sw):
    a = sw["a"]
    edited, linked = _debit(world, a, sw["joint"]), _debit(world, a, sw["joint"])
    old = {txn: _touch(world, a, txn) for txn in (edited, linked)}
    _touch(world, a, edited, "Once more")
    done = world.repeat(a, linked, old[linked])  # another request links this one first
    assert done.status_code == 201, done.text
    before = world.state()
    for txn in (edited, linked):
        for version in (old[txn], None):
            _stale(world.repeat(a, txn, version, amount=90))
            assert world.state() == before
    # From the current copy, a linked row is refused for being linked, as before.
    r = world.repeat(a, linked, done.json()["transaction"]["updated_at"])
    assert (r.status_code, r.json()["detail"]) == (409, ALREADY_LINKED)
    assert world.state() == before


def test_make_repeat_race_checks_the_version_after_the_other_links(world, sw, engine,
                                                                   monkeypatch):
    a = sw["a"]
    txn = _debit(world, a, sw["joint"])
    version = _touch(world, a, txn)
    won, lost = _race(monkeypatch, engine,
                      lambda: world.repeat(a, txn, version, key=str(uuid.uuid4())),
                      lambda: world.repeat(a, txn, version, key=str(uuid.uuid4())))
    assert won.status_code == 201, won.text
    _stale(lost)
    assert world.entries(a) == 1 and len(world.state()["keys"]) == 1


def test_make_repeat_with_current_version_and_key_replays(world, sw):
    a = sw["a"]
    txn = _debit(world, a, sw["joint"])
    version = _touch(world, a, txn)
    key = str(uuid.uuid4())
    first = world.repeat(a, txn, version, key=key, amount=90)
    assert first.status_code == 201, first.text
    saved = first.json()["transaction"]
    assert saved["amount"] == 90 and saved["updated_at"] != version
    assert _utc(saved["updated_at"]) == world.stored(txn)["updated_at"]
    before = world.state()
    # The version it names is old by now; the stored reply comes back all the same.
    again = world.repeat(a, txn, version, key=key, amount=90)
    assert (again.status_code, again.content) == (201, first.content)
    assert world.state() == before and world.entries(a) == 1
    # The version it returned is the one to edit from.
    assert world.edit(a, txn, saved["updated_at"], amount=95).status_code == 200


@pytest.mark.parametrize("change,detail", [
    ("deleted", NOT_FOUND), ("lost edit access", NOT_FOUND),
    ("lost stored account", "Account not found")])
def test_make_repeat_versioned_replay_rechecks_access(world, sw, change, detail):
    b, joint = sw["b"], sw["joint"]
    txn = _debit(world, b, joint)
    version = _touch(world, b, txn)
    key = str(uuid.uuid4())
    assert world.repeat(b, txn, version, key=key).status_code == 201
    if change == "deleted":
        assert world.delete(b, txn).status_code == 200
    elif change == "lost edit access":
        world.sql("UPDATE account_shares SET role = 'viewer' WHERE id = :s", s=sw["shares"]["b"])
    else:  # the row moves to Bea's own account, then she loses the one it was on
        assert world.edit(b, txn, account_id=sw["b_private"]).status_code == 200
        world.sql("DELETE FROM account_shares WHERE id = :s", s=sw["shares"]["b"])
    before = world.state()
    _missing(world.repeat(b, txn, version, key=key), detail)
    assert world.state() == before


def test_make_repeat_checks_permissions_before_version(world, sw):
    a, joint = sw["a"], sw["joint"]
    txn = _debit(world, a, joint)
    old = _touch(world, a, txn)
    _touch(world, a, txn, "Once more")
    before = world.state()
    for who, status, detail in ((sw["v"], 404, NOT_FOUND), (sw["s"], 404, NOT_FOUND),
                                (sw["b"], 400, NOT_CREATOR), (sw["d"], 400, NOT_CREATOR)):
        for key in (None, str(uuid.uuid4())):
            r = world.repeat(who, txn, old, key=key, amount=90)
            assert (r.status_code, r.json()) == (status, {"detail": detail}), r.text
    assert world.state() == before


def test_make_repeat_same_key_with_changed_version_gets_422(world, sw):
    a = sw["a"]
    txn = _debit(world, a, sw["joint"])
    version = _touch(world, a, txn)
    key = str(uuid.uuid4())
    done = world.repeat(a, txn, version, key=key)
    assert done.status_code == 201, done.text
    before = world.state()
    for changed in (done.json()["transaction"]["updated_at"], None, OMIT):
        r = world.repeat(a, txn, changed, key=key)
        assert (r.status_code, r.json()["detail"]) == (422, KEY_REUSED), r.text
    assert world.state() == before


def test_stale_make_repeat_leaves_key_available(world, sw):
    a = sw["a"]
    txn = _debit(world, a, sw["joint"])
    old = _touch(world, a, txn)
    current = _touch(world, a, txn, "Once more")
    key = str(uuid.uuid4())
    _stale(world.repeat(a, txn, old, key=key))
    assert world.state()["keys"] == []
    r = world.repeat(a, txn, current, key=key)
    assert r.status_code == 201, r.text
    assert len(world.state()["keys"]) == 1 and world.entries(a) == 1


# --- AC8: nothing else ------------------------------------------------------------------------

def test_without_the_field_as_before(world, sw):
    """Requests that send no version: the last one to arrive still wins."""
    a, b, joint = sw["a"], sw["b"], sw["joint"]
    txn = _debit(world, a, joint)
    seen = world.get(a, txn)
    assert world.edit(b, txn, amount=100).status_code == 200
    r = world.edit(a, txn, amount=300)
    assert r.status_code == 200, r.text
    assert set(r.json()) == set(seen)
    assert {k: v for k, v in r.json().items() if k not in ("amount", "updated_at")} == {
        k: v for k, v in seen.items() if k not in ("amount", "updated_at")}
    assert _balance(world, joint) == Decimal("9700.00")
    # An empty edit still saves, and moves the version.
    empty = world.edit(a, txn)
    assert empty.status_code == 200 and empty.json()["updated_at"] != r.json()["updated_at"]
    done = world.repeat(a, txn)
    assert done.status_code == 201, done.text
    again = world.repeat(a, txn)
    assert (again.status_code, again.json()["detail"]) == (409, ALREADY_LINKED)
    r = world.delete(b, txn)
    assert (r.status_code, r.json()) == (200, {
        "message": "Transaction deleted successfully",
        # The first payment of the entry that Repeat started: its date is due again (STU-1043).
        "bill_due_again": {"entry_id": done.json()["entry"]["id"], "autopay_off": False,
                           "due_date": seen["transaction_date"][:10]}})
    assert _balance(world, joint) == Decimal("10000.00")
    assert world.stored(txn) is None
    _missing(world.delete(b, txn))
