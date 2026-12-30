"""A keyed edit or delete of a transaction, sent again, confirms the first one (STU-965).

``PUT`` and ``DELETE /transactions/{id}`` take an ``Idempotency-Key``. The first reply is
the normal one; the same request again gets a short answer (the outcome, the id and the
version the first one produced) and changes nothing. A key must come with
``expected_updated_at``. Every figure is made up. Skips without a database.
"""
import uuid
from datetime import timedelta, timezone
from decimal import Decimal

import pytest

from app.tests.conftest import API, sw_db_reachable, sw_post, sw_share
from app.tests.test_card_charges_integration import pin_clock
from app.tests.test_receipt_cleanup_integration import uploads  # noqa: F401
from app.tests.test_transaction_stale_copy_integration import (  # noqa: F401  (engine is a fixture)
    KEY_REUSED, OMIT, REF, World, _balance, _debit, _missing, _race, _rich_row, _stale, _touch,
    _utc, engine,
)

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

DELETED = {"message": "Transaction deleted successfully"}
NEEDS_VERSION = "An Idempotency-Key on an edit or delete needs expected_updated_at"
METHODS = pytest.mark.parametrize("method", ["edit", "delete"])


@pytest.fixture
def world(sw, sw_client, sw_db, monkeypatch):
    pin_clock(monkeypatch, REF)
    return World(sw_client, sw_db, sw["a"], sw["b"], sw["v"], sw["d"], sw["s"])


def _key():
    return str(uuid.uuid4())


def _with(who, key):
    """``who``, sending ``key``."""
    return {**who, "headers": {**who["headers"], "Idempotency-Key": key}}


def _short(r, outcome, txn, version):
    """``r`` is the short answer, whole: ``version`` as the API writes it, or None."""
    assert (r.status_code, r.json()) == (
        200, {"outcome": outcome, "id": txn, "updated_at": version}), r.text


def _stored_answer(world, key):
    """The key's row, whose answer must be all that is kept of the reply."""
    from app.models.idempotency_key import IdempotencyKey

    world.db.rollback()
    row = world.db.query(IdempotencyKey).filter(IdempotencyKey.key == uuid.UUID(key)).one()
    assert row.status_code == 200 and row.response_headers is None
    assert row.replay_meta == {"format": 1}
    answer = row.response_json
    world.db.rollback()
    return answer


def _send(world, method, who, txn, version=OMIT):
    if method == "edit":
        return world.edit(who, txn, version, amount=70, description="Changed")
    return world.delete(who, txn, version)


def _expire(world, key):
    """Age the key past its 7 days and run the daily purge."""
    from app.core.idempotency import purge_expired

    world.sql("UPDATE idempotency_keys SET created_at = now() - interval '8 days'"
              " WHERE key = CAST(:k AS uuid)", k=key)
    assert purge_expired(world.db) >= 1
    assert world.state()["keys"] == []


# --- AC1: the short answer --------------------------------------------------------------------

@pytest.mark.parametrize("edited", [False, True])
def test_edit_replay_is_short(world, sw, uploads, edited):  # noqa: F811
    a, joint, key = sw["a"], sw["joint"], _key()
    txn, tag, path = _rich_row(world, a, joint, uploads)
    # A never-edited row: the receipt's upload is a write, so put its version back to none.
    world.sql("UPDATE transactions SET updated_at = NULL WHERE id = :t", t=txn)
    version = _touch(world, a, txn) if edited else None
    change = dict(amount=70, description="Changed", tag_ids=[tag], receipt_url=None)

    first = world.edit(_with(a, key), txn, version, **change)
    assert first.status_code == 200, first.text
    reply = first.json()
    assert reply == world.get(a, txn) and reply["amount"] == 70 and reply["view"] == "full"
    assert not path.exists()
    assert _utc(reply["updated_at"]) == world.stored(txn)["updated_at"]
    assert _balance(world, joint) == Decimal("9930.00")
    answer = _stored_answer(world, key)
    assert answer == {"outcome": "saved", "id": txn, "updated_at": reply["updated_at"]}

    before = world.state()
    for _ in range(2):
        _short(world.edit(_with(a, key), txn, version, **change),
               "saved", txn, reply["updated_at"])
        assert world.state() == before
    # The version it gives is one to edit from.
    assert world.edit(a, txn, answer["updated_at"], amount=80).status_code == 200


@pytest.mark.parametrize("edited", [False, True])
def test_delete_replay(world, sw, edited):
    a, joint, key = sw["a"], sw["joint"], _key()
    txn = _debit(world, a, joint)
    version = _touch(world, a, txn) if edited else None

    first = world.delete(_with(a, key), txn, version)
    assert (first.status_code, first.json()) == (200, DELETED), first.text
    assert world.stored(txn) is None and _balance(world, joint) == Decimal("10000.00")
    assert _stored_answer(world, key) == {"outcome": "deleted", "id": txn, "updated_at": version}

    before = world.state()
    for _ in range(2):
        _short(world.delete(_with(a, key), txn, version), "deleted", txn, version)
        assert world.state() == before
    # Another key is another request: there is nothing left to delete.
    _missing(world.delete(_with(a, _key()), txn, version))
    assert world.state() == before


def test_first_keyed_reply_is_the_unkeyed_one(world, sw):
    """Byte for byte, bar the row's id and times."""
    a = sw["a"]
    for method in ("edit", "delete"):
        plain, keyed = _debit(world, a, sw["joint"]), _debit(world, a, sw["joint"])
        r = _send(world, method, a, plain, None)
        k = _send(world, method, _with(a, _key()), keyed, None)
        assert r.status_code == k.status_code == 200, (r.text, k.text)
        assert r.headers["content-type"] == k.headers["content-type"]
        if method == "delete":
            assert r.content == k.content
            continue
        assert list(r.json()) == list(k.json())
        own = ("id", "created_at", "updated_at")
        assert ({f: v for f, v in r.json().items() if f not in own}
                == {f: v for f, v in k.json().items() if f not in own})


def test_replay_after_another_edit(world, sw):
    a, b, key = sw["a"], sw["b"], _key()
    txn = _debit(world, a, sw["joint"])
    first = world.edit(_with(a, key), txn, None, amount=70)
    assert first.status_code == 200, first.text
    later = world.edit(b, txn, first.json()["updated_at"], amount=300)
    assert later.status_code == 200, later.text
    before = world.state()
    _short(world.edit(_with(a, key), txn, None, amount=70),
           "saved", txn, first.json()["updated_at"])
    assert world.state() == before and world.stored(txn)["amount"] == Decimal("300.00")


@METHODS
def test_concurrent_matching_requests_apply_once(world, sw, engine, monkeypatch, method):  # noqa: F811
    a, joint = sw["a"], sw["joint"]
    for edited in (False, True):
        txn, key = _debit(world, a, joint), _key()
        version = _touch(world, a, txn) if edited else None
        held = _balance(world, joint)
        won, again = _race(monkeypatch, engine,
                           lambda: _send(world, method, _with(a, key), txn, version),
                           lambda: _send(world, method, _with(a, key), txn, version))
        assert won.status_code == 200, won.text
        if method == "edit":
            assert won.json()["amount"] == 70
            _short(again, "saved", txn, won.json()["updated_at"])
            assert _utc(won.json()["updated_at"]) == world.stored(txn)["updated_at"]
            assert _balance(world, joint) == held - 45
        else:
            assert won.json() == DELETED
            _short(again, "deleted", txn, version)
            assert world.stored(txn) is None
            assert _balance(world, joint) == held + 25


# --- AC2 and AC3: access at the time of the repeat --------------------------------------------

def test_replay_after_downgrade_to_viewer(world, sw):
    b, key = sw["b"], _key()
    txn = _debit(world, sw["a"], sw["joint"])
    first = world.edit(_with(b, key), txn, None, amount=70)
    assert first.status_code == 200 and first.json()["view"] == "shared_full", first.text
    world.sql("UPDATE account_shares SET role = 'viewer' WHERE id = :s", s=sw["shares"]["b"])
    before = world.state()
    _short(world.edit(_with(b, key), txn, None, amount=70),
           "saved", txn, first.json()["updated_at"])
    assert world.state() == before
    # The entry itself is read apart, as any viewer reads it now.
    seen = world.get(b, txn)
    viewer = world.get(sw["v"], txn)
    assert seen == viewer and seen["view"] == "limited"
    assert not seen["permissions"]["can_edit"] and "updated_at" not in seen


def test_replay_after_access_is_removed(world, sw):
    a, b, key = sw["a"], sw["b"], _key()
    txn = _debit(world, a, sw["joint"])
    assert world.edit(_with(b, key), txn, None, amount=70).status_code == 200
    world.sql("DELETE FROM account_shares WHERE id = :s", s=sw["shares"]["b"])
    before = world.state()
    _missing(world.edit(_with(b, key), txn, None, amount=70))
    _missing(world.client.get(f"{API}/transactions/{txn}", headers=b["headers"]))
    assert world.state() == before


def test_replay_after_move_to_unshared_account(world, sw):
    a, b, key = sw["a"], sw["b"], _key()
    txn = _debit(world, a, sw["joint"])
    first = world.edit(_with(b, key), txn, None, amount=70)
    assert first.status_code == 200, first.text
    assert world.edit(a, txn, account_id=sw["a_private"]).status_code == 200
    before = world.state()
    _missing(world.edit(_with(b, key), txn, None, amount=70))
    assert world.state() == before
    # Back within reach, the same key answers again.
    assert world.edit(a, txn, account_id=sw["joint"]).status_code == 200
    _short(world.edit(_with(b, key), txn, None, amount=70),
           "saved", txn, first.json()["updated_at"])


def test_edit_replay_after_transaction_is_deleted(world, sw):
    a, key = sw["a"], _key()
    txn = _debit(world, a, sw["joint"])
    assert world.edit(_with(a, key), txn, None, amount=70).status_code == 200
    assert world.delete(a, txn).status_code == 200
    before = world.state()
    _missing(world.edit(_with(a, key), txn, None, amount=70))
    assert world.state() == before


@METHODS
def test_key_tells_a_caller_without_access_nothing(world, sw, method):
    """A row out of reach and a row that never was: the same 404, whoever used the key."""
    a, key = sw["a"], _key()
    txn = _debit(world, a, sw["joint"])
    assert world.edit(_with(a, key), txn, None, amount=50).status_code == 200
    current = world.get(a, txn)["updated_at"]
    before = world.state()
    for who in (sw["v"], sw["s"]):
        for sent in (key, _key()):
            for version in (None, current):
                _missing(_send(world, method, _with(who, sent), txn, version))
                _missing(_send(world, method, _with(who, sent), 2**31 - 1, version))
        for target in (txn, 2**31 - 1):
            r = _send(world, method, _with(who, _key()), target)
            assert (r.status_code, r.json()["detail"]) == (422, NEEDS_VERSION), r.text
    assert world.state() == before


# --- AC4: the same key for something else -----------------------------------------------------

def test_key_with_other_content(world, sw):
    a, key = sw["a"], _key()
    txn, other = _debit(world, a, sw["joint"]), _debit(world, a, sw["joint"])
    version = _touch(world, a, txn)
    first = world.edit(_with(a, key), txn, version, amount=70)
    assert first.status_code == 200, first.text
    before = world.state()
    who, saved = _with(a, key), first.json()["updated_at"]
    for r in (world.edit(who, txn, version, amount=71),
              world.edit(who, txn, version, amount=70, description="More"),
              world.edit(who, txn, saved, amount=70),
              world.edit(who, txn, None, amount=70),
              world.edit(who, txn, OMIT, amount=70),
              world.edit(who, other, version, amount=70),
              world.delete(who, txn, version),
              world.delete(who, txn, saved)):
        assert (r.status_code, r.json()["detail"]) == (422, KEY_REUSED), r.text
        assert world.state() == before


def test_delete_key_with_other_version(world, sw):
    a = sw["a"]
    for edited in (False, True):
        txn, key = _debit(world, a, sw["joint"]), _key()
        version = _touch(world, a, txn) if edited else None
        assert world.delete(_with(a, key), txn, version).status_code == 200
        before = world.state()
        for other in ("2026-01-02T03:04:05.678901+00:00", None if edited else "2026-01-02", OMIT):
            r = world.delete(_with(a, key), txn, other)
            assert (r.status_code, r.json()["detail"]) == (422, KEY_REUSED), r.text
            assert world.state() == before
        _short(world.delete(_with(a, key), txn, version), "deleted", txn, version)


@METHODS
def test_key_with_the_same_instant_written_otherwise(world, sw, method):
    """Versions are matched as written: the same time at another offset is another request."""
    a, key = sw["a"], _key()
    txn = _debit(world, a, sw["joint"])
    version = _touch(world, a, txn)
    elsewhere = _utc(version).astimezone(timezone(timedelta(hours=8))).isoformat()
    assert _utc(elsewhere) == _utc(version) and elsewhere != version
    first = _send(world, method, _with(a, key), txn, version)
    assert first.status_code == 200, first.text
    before = world.state()
    r = _send(world, method, _with(a, key), txn, elsewhere)
    assert (r.status_code, r.json()["detail"]) == (422, KEY_REUSED), r.text
    assert world.state() == before


def test_delete_key_with_other_body(world, sw):
    """A delete's body is unused, but it is part of the request a repeat must match."""
    a, key = sw["a"], _key()
    txn = _debit(world, a, sw["joint"])

    def delete(**kwargs):
        return world.client.request(
            "DELETE", f"{API}/transactions/{txn}?expected_updated_at=null",
            headers=_with(a, key)["headers"], **kwargs)

    first = delete(json={"note": "one"})
    assert (first.status_code, first.json()) == (200, DELETED), first.text
    before = world.state()
    for other in ({"json": {"note": "two"}}, {}):
        r = delete(**other)
        assert (r.status_code, r.json()["detail"]) == (422, KEY_REUSED), r.text
        assert world.state() == before
    _short(delete(json={"note": "one"}), "deleted", txn, None)


def test_edit_replay_ignores_the_address_query(world, sw):
    """An edit's version is in its body: the same name in the address is unused, so adding,
    changing or dropping it is still the same request."""
    a = sw["a"]
    queries = ("", "?expected_updated_at=null", "?expected_updated_at=2026-01-02")
    for sent in queries:
        txn, key = _debit(world, a, sw["joint"]), _key()

        def edit(query):
            return world.client.put(f"{API}/transactions/{txn}{query}",
                                    headers=_with(a, key)["headers"],
                                    json={"amount": 70, "expected_updated_at": None})

        first = edit(sent)
        assert first.status_code == 200, first.text
        before = world.state()
        for query in queries:
            _short(edit(query), "saved", txn, first.json()["updated_at"])
            assert world.state() == before


# --- AC5: a key needs a version, and what is left without one ---------------------------------

@METHODS
def test_key_needs_a_version(world, sw, method):
    a, key = sw["a"], _key()
    txn = _debit(world, a, sw["joint"])
    before = world.state()
    r = _send(world, method, _with(a, key), txn)
    assert (r.status_code, r.json()["detail"]) == (422, NEEDS_VERSION), r.text
    assert world.state() == before
    # Null is a version: this row was never edited. The refusal left the key usable.
    r = _send(world, method, _with(a, key), txn, None)
    assert r.status_code == 200, r.text
    assert len(world.state()["keys"]) == 1


@pytest.mark.parametrize("case", ["can still edit", "now a viewer", "lost the new account", "gone"])
def test_expired_key_falls_back_to_version(world, sw, case):
    a, b, joint, key = sw["a"], sw["b"], sw["joint"], _key()
    other = sw_post(world.client, a, "/accounts/", {
        "name": "Second joint", "account_type": "checking", "balance": 2_000})["id"]
    share = sw_share(world.db, other, b["id"], "editor", a["id"])
    txn = _debit(world, a, joint)

    def edit():
        return world.edit(_with(b, key), txn, None, account_id=other, amount=70)

    first = edit()
    assert first.status_code == 200, first.text
    if case == "now a viewer":
        world.sql("UPDATE account_shares SET role = 'viewer' WHERE id = :s", s=share)
    elif case == "lost the new account":
        # The row is moved back, so Bea passes the checks on it as it is now.
        assert world.edit(a, txn, account_id=joint).status_code == 200
        world.sql("DELETE FROM account_shares WHERE id = :s", s=share)
    elif case == "gone":
        assert world.delete(a, txn).status_code == 200
    else:
        _short(edit(), "saved", txn, first.json()["updated_at"])
    _expire(world, key)
    before = world.state()
    r = edit()
    if case in ("now a viewer", "gone"):
        _missing(r)
    else:
        _stale(r)
    assert world.state() == before  # no key is stored either


def test_expired_delete_key_returns_404(world, sw):
    a = sw["a"]
    for edited in (False, True):
        txn, key = _debit(world, a, sw["joint"]), _key()
        version = _touch(world, a, txn) if edited else None
        assert world.delete(_with(a, key), txn, version).status_code == 200
        _expire(world, key)
        before = world.state()
        _missing(world.delete(_with(a, key), txn, version))
        assert world.state() == before


@METHODS
@pytest.mark.parametrize("failure", ["stale", "no access", "invalid", "commit fails",
                                     "key not stored"])
def test_failed_mutation_leaves_key_reusable(world, sw, monkeypatch, uploads, method,  # noqa: F811
                                             failure):
    from sqlalchemy.orm import Session

    a, b, joint, key = sw["a"], sw["b"], sw["joint"], _key()
    txn, _, path = _rich_row(world, a, joint, uploads)
    old, current = _touch(world, a, txn), _touch(world, a, txn, "Once more")
    who, change = a, {"amount": 70, "receipt_url": None}
    if failure in ("no access", "invalid"):
        # Refused by the permission check, or (an edit) by one that comes after it.
        who = b
        change = {"amount": 70}
        if failure == "no access":
            world.sql("UPDATE account_shares SET role = 'viewer' WHERE id = :s",
                      s=sw["shares"]["b"])

    def send(version, **fields):
        if method == "edit":
            return world.edit(_with(who, key), txn, version, **{**change, **fields})
        return world.delete(_with(who, key), txn, version)

    before = world.state()
    if failure == "stale":
        _stale(send(old))
    elif failure == "no access":
        _missing(send(current))
    elif failure == "invalid":
        if method == "edit":
            _missing(send(current, account_id=sw["s_bank"]), "Account not found")
        else:
            assert send("yesterday").status_code == 422
    elif failure == "commit fails":
        def commit(self):
            self.rollback()
            raise RuntimeError("the database went away")

        with monkeypatch.context() as m:
            m.setattr(Session, "commit", commit)
            with pytest.raises(RuntimeError):
                send(current)
    else:  # the handler lost its key: the change must not commit unguarded
        from app.core import locking
        real = locking.lock_owner_budgets

        def losing(db, owner_id):
            from sqlalchemy import text
            real(db, owner_id)
            db.execute(text("DELETE FROM idempotency_keys WHERE key = CAST(:k AS uuid)"),
                       {"k": key})

        with monkeypatch.context() as m:
            m.setattr(locking, "lock_owner_budgets", losing)
            assert send(current).status_code == 500
    assert world.state() == before and path.is_file()

    if failure == "no access":
        world.sql("UPDATE account_shares SET role = 'editor' WHERE id = :s", s=sw["shares"]["b"])
    r = send(current)
    assert r.status_code == 200, r.text
    after = world.state()
    assert len(after["keys"]) == 1 and after["accounts"] != before["accounts"]
    assert path.exists() is (method == "edit" and who is b)
    version = r.json()["updated_at"] if method == "edit" else current
    _short(send(current), "saved" if method == "edit" else "deleted", txn, version)
    assert world.state() == after


# --- the API description ----------------------------------------------------------------------

def test_openapi_describes_both_replies():
    """Each route's 200 is its own first reply or the short answer, told apart."""
    from app.main import app

    spec = app.openapi()
    models, item = spec["components"]["schemas"], spec["paths"][API + "/transactions/{transaction_id}"]

    def ref(name):
        return {"$ref": f"#/components/schemas/{name}"}

    def success(method):
        schema = dict(item[method]["responses"]["200"]["content"]["application/json"]["schema"])
        schema.pop("title", None)
        return schema

    # The entry in whichever view the caller has, as GET describes it. The owner's says more
    # when a bill is due again (STU-1043).
    first = success("get")
    assert first["oneOf"] == [ref("TransactionResponse"), ref("SharedFullTransaction"),
                              ref("LimitedTransaction")]
    first["oneOf"][0] = ref("EditedTransaction")
    first["discriminator"]["mapping"]["full"] = ref("EditedTransaction")["$ref"]
    assert success("put") == {"oneOf": [first, ref("ChangeOutcome")]}
    plain, edited = models["TransactionResponse"], models["EditedTransaction"]
    assert {k: v for k, v in edited["properties"].items() if k != "bill_due_again"} == plain["properties"]
    assert edited["required"] == plain["required"]
    assert success("delete") == {"oneOf": [ref("TransactionDeleted"), ref("ChangeOutcome")]}

    deleted, outcome = models["TransactionDeleted"], models["ChangeOutcome"]
    assert deleted["required"] == ["message"]
    assert set(deleted["properties"]) == {"message", "bill_due_again"}
    assert edited["properties"]["bill_due_again"] == deleted["properties"]["bill_due_again"]
    assert "anyOf" not in deleted["properties"]["bill_due_again"]
    due_again = models["BillDueAgain"]
    assert (set(due_again["properties"]) == set(due_again["required"])
            == {"entry_id", "due_date", "autopay_off"})
    assert deleted["properties"]["message"]["type"] == "string"
    fields = outcome["properties"]
    assert set(fields) == set(outcome["required"]) == {"outcome", "id", "updated_at"}
    assert fields["outcome"]["enum"] == ["saved", "deleted"]
    assert fields["id"]["type"] == "integer"
    # Not ``anyOf: [X, null]``, which Apple's Swift generator drops.
    assert (fields["updated_at"]["type"], fields["updated_at"]["format"]) == (
        ["string", "null"], "date-time")
    assert "anyOf" not in fields["updated_at"]
