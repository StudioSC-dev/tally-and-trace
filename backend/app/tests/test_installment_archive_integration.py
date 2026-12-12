"""Archiving finished card installments (STU-826). Skips without a database.

The world is ``test_installment_autopost_integration.make_world``: O owns Checking
(50,000) and Card C (closes on the 24th, paid from Checking, tagged with O's
Household tag); A is an admin, E an editor and V a viewer on Card C, and T holds O's
Household tag share. S is a stranger. Card installments are stored on the submitted
day (``legacy_card_installments``).

The clock: 23:59 in Manila on 2026-12-31 (``BEFORE``) and Manila midnight on
2027-01-01 (``MIDNIGHT``, still 2026-12-31 in UTC). "Tablet" is O's finished plan:
one payment left on 2026-12-10, recorded by Mark paid, so it is inactive with none
left and its last payment is 2026-12-10.
"""
import csv
import io
import json
import uuid
from datetime import datetime

import pytest
from sqlalchemy import text

from app.tests.conftest import API, sw_db_reachable, sw_post
from app.tests.test_installment_autopost_integration import make_world, pin_clock
from app.tests.test_statement_reconcile_integration import (
    _apply, _line, _pay, _row, _statement, _statements,
)

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

BEFORE = datetime(2026, 12, 31, 15, 59)    # 23:59 in Manila, 2026-12-31
MIDNIGHT = datetime(2026, 12, 31, 16, 0)   # 00:00 in Manila, 2027-01-01 (UTC: Dec 31)
MID_JANUARY = datetime(2027, 1, 15, 2, 0)  # 10:00 in Manila, 2027-01-15
LATE_JANUARY = datetime(2027, 1, 31, 15, 59)  # 23:59 in Manila, 2027-01-31
FEBRUARY = datetime(2027, 1, 31, 16, 0)    # 00:00 in Manila, 2027-02-01
LATER = datetime(2027, 6, 15, 2, 0)
NOT_FINISHED = "Only a finished installment can be archived"
STALE = "This entry changed since you opened it; reopen it to edit"


@pytest.fixture
def w(sw_client, sw_db, sw_people, monkeypatch):
    world = make_world(sw_client, sw_db, sw_people, monkeypatch)
    world["s"] = sw_people("Sam", "Stranger")
    world["mp"] = monkeypatch
    pin_clock(monkeypatch, BEFORE)
    return world


def _at(w, when):
    pin_clock(w["mp"], when)


def _entry_body(w, name="Tablet", day="2026-12-10", remaining=1, account=None, **extra):
    return {"name": name, "entry_type": "expense", "amount": 5_000, "cadence": "monthly",
            "next_occurrence": f"{day}T00:00:00", "account_id": account or w["card"],
            "end_mode": "after_occurrences", "max_occurrences": remaining, **extra}


def _create(w, who=None, **kw):
    return sw_post(w["client"], who or w["o"], "/budget-entries/", _entry_body(w, **kw))["id"]


def _mark_paid(w, entry_id, who=None):
    r = w["client"].post(f"{API}/budget-entries/{entry_id}/materialize", json={},
                         headers=(who or w["o"])["headers"])
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _finished(w, who=None, **kw):
    """A plan whose one remaining payment is recorded by Mark paid (default: Tablet,
    paid on 2026-12-10)."""
    entry_id = _create(w, who=who, **kw)
    _mark_paid(w, entry_id, who=who)
    return entry_id


def _finish_in_db(db, entry_id):
    db.rollback()
    db.execute(text("UPDATE budget_entries SET max_occurrences = 0, is_active = false "
                    "WHERE id = :e"), {"e": entry_id})
    db.commit()


def _get(w, entry_id, who=None):
    r = w["client"].get(f"{API}/budget-entries/{entry_id}", headers=(who or w["o"])["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _action(w, entry_id, action, who=None):
    return w["client"].post(f"{API}/budget-entries/{entry_id}/{action}",
                            headers=(who or w["o"])["headers"])


def _stored(db, entry_id):
    """``(archive_state, updated_at)`` as stored."""
    db.rollback()
    row = db.execute(text("SELECT archive_state, updated_at FROM budget_entries WHERE id = :e"),
                     {"e": entry_id}).one()
    db.rollback()
    return tuple(row)


def _list_item(w, entry_id, who=None, headers=None):
    r = w["client"].get(f"{API}/budget-entries/?limit=200",
                        headers={**(who or w["o"])["headers"], **(headers or {})})
    return r, (next(i for i in r.json()["items"] if i["id"] == entry_id)
               if r.status_code == 200 else None)


def _txn(w, who=None, account=None, day="2026-12-01"):
    return sw_post(w["client"], who or w["o"], "/transactions/", {
        "account_id": account or w["card"], "amount": 5_000, "transaction_type": "debit",
        "description": "Card charge", "transaction_date": f"{day}T00:00:00"})["id"]


def _link(db, txn_id, entry_id, transaction_date, occurrence_date=None):
    db.rollback()
    db.execute(text(
        "UPDATE transactions SET budget_entry_id = :e, is_recurring = true, "
        "transaction_date = :t, occurrence_date = :o WHERE id = :id"),
        {"e": entry_id, "t": transaction_date, "o": occurrence_date, "id": txn_id})
    db.commit()


def _last_day(db, entry_id):
    from app.models.budget_entry import BudgetEntry
    from app.services import archive
    from app.services.forecast import latest_linked_days

    db.rollback()
    entry = db.get(BudgetEntry, entry_id)
    day = archive.last_payment_day(entry, latest_linked_days(db, [entry])[entry_id])
    db.rollback()
    return day


# --- AC1, AC2: archive and unarchive -----------------------------------------------------------

def test_archive_moves_finished_plan(w):
    entry = _finished(w)
    body = _get(w, entry)
    assert (body["kind"], body["is_active"], body["max_occurrences"]) == ("installment", False, 0)
    assert (body["archived"], body["archive_state"]) == (False, None)

    r = _action(w, entry, "archive")
    assert r.status_code == 200, r.text
    assert (r.json()["archived"], r.json()["archive_state"]) == (True, "archived")
    assert _stored(w["db"], entry)[0] == "archived"
    _, item = _list_item(w, entry)
    assert (item["archived"], item["archive_state"]) == (True, "archived")


def test_unarchive_keeps_plan_visible(w):
    entry = _finished(w)
    assert _action(w, entry, "archive").status_code == 200
    r = _action(w, entry, "unarchive")
    assert r.status_code == 200, r.text
    assert (r.json()["archived"], r.json()["archive_state"]) == (False, "kept")
    assert _stored(w["db"], entry)[0] == "kept"
    _, item = _list_item(w, entry)
    assert (item["archived"], item["archive_state"]) == (False, "kept")


# --- AC3, AC4: automatic archiving --------------------------------------------------------------

def test_auto_archives_after_last_payment_month(w):
    from app.core.data_version import current_version

    entry = _finished(w)
    db = w["db"]
    stored = _stored(db, entry)
    assert stored[0] is None
    db.rollback()
    version = current_version(db)
    db.rollback()

    r, item = _list_item(w, entry)
    assert r.status_code == 200
    assert (item["archived"], item["archive_state"]) == (False, None)
    etag = r.headers["ETag"]
    assert _list_item(w, entry, headers={"If-None-Match": etag})[0].status_code == 304

    _at(w, MIDNIGHT)
    r, item = _list_item(w, entry, headers={"If-None-Match": etag})
    assert r.status_code == 200, r.status_code
    assert (item["archived"], item["archive_state"]) == (True, None)
    assert (_get(w, entry)["archived"], _get(w, entry)["archive_state"]) == (True, None)

    assert _stored(db, entry) == stored
    assert current_version(db) == version
    db.rollback()


def test_unarchive_of_auto_archived_sticks(w):
    entry = _finished(w)
    _at(w, MIDNIGHT)
    assert _get(w, entry)["archived"] is True
    r = _action(w, entry, "unarchive")
    assert r.status_code == 200, r.text
    assert (r.json()["archived"], r.json()["archive_state"]) == (False, "kept")
    for when in (MID_JANUARY, FEBRUARY, LATER):
        _at(w, when)
        assert (_get(w, entry)["archived"], _get(w, entry)["archive_state"]) == (False, "kept")
        assert _list_item(w, entry)[1]["archived"] is False


# --- AC5: the last payment day ------------------------------------------------------------------

def test_last_payment_day_rules(w):
    from datetime import date

    db = w["db"]

    # 1. Offset only, no linked row: next_occurrence.
    offset_only = _create(w, name="Offset", occurrences_paid_offset=6)
    _finish_in_db(db, offset_only)
    assert _last_day(db, offset_only) == date(2026, 12, 10)

    # 2. A later eligible link with no occurrence_date: its transaction_date.
    by_hand = _create(w, name="By hand", day="2026-11-10")
    _finish_in_db(db, by_hand)
    _link(db, _txn(w), by_hand, "2026-12-05")
    assert _last_day(db, by_hand) == date(2026, 12, 5)

    # 3. occurrence_date stored as 2026-12-31 23:30 (a January transaction_date): December.
    late = _create(w, name="Late")
    _finish_in_db(db, late)
    _link(db, _txn(w), late, "2027-01-02", "2026-12-31 23:30:00")
    assert _last_day(db, late) == date(2026, 12, 31)

    # 4. A stale January link of another user's, on the entry's own shared card: ignored.
    stale = _create(w, name="Stale")
    _finish_in_db(db, stale)
    _link(db, _txn(w, who=w["e"]), stale, "2027-01-05", "2027-01-05")
    assert _last_day(db, stale) == date(2026, 12, 10)

    # 5. A January link on the creator's private account, on a shared plan: ignored.
    private = _create(w, name="Private")
    _finish_in_db(db, private)
    _link(db, _txn(w, account=w["checking"]), private, "2027-01-05", "2027-01-05")
    assert _last_day(db, private) == date(2026, 12, 10)

    # 6. An eligible December link and a January next_occurrence: January.
    january = _create(w, name="January", day="2027-01-10")
    _finish_in_db(db, january)
    _link(db, _txn(w), january, "2026-12-10", "2026-12-10")
    assert _last_day(db, january) == date(2027, 1, 10)

    def archived():
        return {e: _get(w, e)["archived"]
                for e in (offset_only, by_hand, late, stale, private, january)}

    assert archived() == dict.fromkeys(
        (offset_only, by_hand, late, stale, private, january), False)
    _at(w, MIDNIGHT)
    assert archived() == {offset_only: True, by_hand: True, late: True, stale: True,
                          private: True, january: False}
    for when in (MID_JANUARY, LATE_JANUARY):
        _at(w, when)
        assert archived()[january] is False
        assert archived()[stale] is True and archived()[private] is True
    _at(w, FEBRUARY)
    assert archived()[january] is True


# --- AC6: only a finished installment ----------------------------------------------------------

def test_archive_refuses_unfinished_409(w):
    active = _create(w, name="Active", day="2027-01-10", remaining=3)
    paused = _create(w, name="Paused", day="2027-01-10", remaining=3)
    r = w["client"].put(f"{API}/budget-entries/{paused}", json={"is_active": False},
                        headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    for entry in (active, paused):
        before = _stored(w["db"], entry)
        body = _get(w, entry)
        for action in ("archive", "unarchive"):
            r = _action(w, entry, action)
            assert r.status_code == 409, r.text
            assert r.json()["detail"] == NOT_FINISHED
        assert _stored(w["db"], entry) == before
        assert _get(w, entry) == body
        assert body["archived"] is False


def test_archive_refuses_other_entry_kinds(w):
    bill = _finished(w, name="Power bill", billing_kind="bill")
    cash = _finished(w, name="Gym", account=w["checking"])
    assert _get(w, bill)["kind"] == "bill" and _get(w, cash)["kind"] == "cash"
    for when in (BEFORE, MIDNIGHT, LATER):
        _at(w, when)
        for entry in (bill, cash):
            body = _get(w, entry)
            assert (body["is_active"], body["max_occurrences"]) == (False, 0)
            assert (body["archived"], body["archive_state"]) == (False, None)
            assert _list_item(w, entry)[1]["archived"] is False
    for entry in (bill, cash):
        before = _stored(w["db"], entry)
        for action in ("archive", "unarchive"):
            r = _action(w, entry, action)
            assert r.status_code == 409, r.text
            assert r.json()["detail"] == NOT_FINISHED
        assert _stored(w["db"], entry) == before


# --- AC7: revived plans ------------------------------------------------------------------------

UNPOST_REF = datetime(2027, 3, 18, 2, 0)


def _revive_by_unpost(w, state):
    """A finished plan on a fresh card, its last payment unposted by a statement apply
    (``_give_back``)."""
    _at(w, UNPOST_REF)
    rw = {"client": w["client"], "db": w["db"], "me": w["o"], "checking": w["checking"]}
    rw["card"] = sw_post(w["client"], w["o"], "/accounts/", {
        "name": "Card R", "account_type": "credit", "balance": 0, "billing_cycle_start": 24,
        "days_until_due_date": 21, "payment_account_id": w["checking"]})["id"]
    entry = sw_post(w["client"], w["o"], "/budget-entries/", _entry_body(
        w, name="Laptop", day="2027-02-10", account=rw["card"]))["id"]
    _pay(rw, entry)
    _row(rw, "2027-02-01", 100)
    _statements(rw)
    _set_state(w, entry, state)
    _apply(rw, _statement([_line(1, "2027-02-01", "100.00")], close="2027-02-24"))
    return entry


def _set_state(w, entry, state):
    assert _action(w, entry, "archive").status_code == 200
    if state == "kept":
        assert _action(w, entry, "unarchive").status_code == 200
    assert _stored(w["db"], entry)[0] == state


def _revive_by_put(w, state, body):
    entry = _finished(w)
    _at(w, MIDNIGHT)
    _set_state(w, entry, state)
    r = w["client"].put(f"{API}/budget-entries/{entry}", json=body, headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    return entry


@pytest.mark.parametrize("state", ["archived", "kept"])
@pytest.mark.parametrize("path", ["unpost", "reactivate", "raise_paused"])
def test_revived_plan_is_never_hidden(w, state, path):
    if path == "unpost":
        entry = _revive_by_unpost(w, state)
    elif path == "reactivate":
        entry = _revive_by_put(w, state, {"is_active": True, "max_occurrences": 2})
    else:
        entry = _revive_by_put(w, state, {"max_occurrences": 2})
    body = _get(w, entry)
    assert body["max_occurrences"] > 0
    assert body["is_active"] is (path != "raise_paused")
    assert (body["archived"], body["archive_state"]) == (False, None)
    assert _stored(w["db"], entry)[0] is None
    assert _list_item(w, entry)[1]["archived"] is False


@pytest.mark.parametrize("state", ["archived", "kept"])
def test_put_kind_change_clears_archive_state(w, state):
    entry = _finished(w)
    _at(w, MIDNIGHT)
    _set_state(w, entry, state)

    def put_kind(kind):
        r = w["client"].put(f"{API}/budget-entries/{entry}", json={"billing_kind": kind},
                            headers=w["o"]["headers"])
        assert r.status_code == 200, r.text

    put_kind("bill")
    body = _get(w, entry)
    assert (body["archived"], body["archive_state"]) == (False, None)
    assert _stored(w["db"], entry)[0] is None

    put_kind("subscription")
    body = _get(w, entry)
    assert (body["archived"], body["archive_state"]) == (True, None)
    assert _stored(w["db"], entry)[0] is None


def test_account_type_change_preserves_archive_state(w):
    card = sw_post(w["client"], w["o"], "/accounts/", {
        "name": "Card K", "account_type": "credit", "balance": 0, "billing_cycle_start": 24,
        "days_until_due_date": 21})["id"]
    entry = _finished(w, account=card)
    assert _action(w, entry, "archive").status_code == 200

    def put_account(body):
        r = w["client"].put(f"{API}/accounts/{card}", json=body, headers=w["o"]["headers"])
        assert r.status_code == 200, r.text

    put_account({"account_type": "checking"})
    body = _get(w, entry)
    assert (body["kind"], body["archived"], body["archive_state"]) == ("cash", False, "archived")
    assert _list_item(w, entry)[1]["archived"] is False
    for action in ("archive", "unarchive"):
        assert _action(w, entry, action).status_code == 409
    assert _stored(w["db"], entry)[0] == "archived"

    put_account({"account_type": "credit", "billing_cycle_start": 24, "days_until_due_date": 21})
    body = _get(w, entry)
    assert (body["kind"], body["archived"], body["archive_state"]) == (
        "installment", True, "archived")


# --- AC8: multi-user ---------------------------------------------------------------------------

def test_archive_permissions_multi_user(w):
    entry = _finished(w)
    for who in ("o", "a", "e"):
        r = _action(w, entry, "archive", who=w[who])
        assert r.status_code == 200, (who, r.text)
        assert (r.json()["archived"], r.json()["archive_state"]) == (True, "archived")
        owner_view = _get(w, entry)
        for viewer in ("a", "e"):
            shared = _get(w, entry, who=w[viewer])
            assert shared["view"] == "shared_full"
            assert (shared["archived"], shared["archive_state"]) == (
                owner_view["archived"], owner_view["archive_state"]) == (True, "archived")
        r = _action(w, entry, "unarchive", who=w[who])
        assert r.status_code == 200, (who, r.text)
        assert (r.json()["archived"], r.json()["archive_state"]) == (False, "kept")
        for viewer in ("a", "e"):
            assert _get(w, entry, who=w[viewer])["archive_state"] == "kept"

    before = _stored(w["db"], entry)
    for who in ("v", "t", "s"):
        for action in ("archive", "unarchive"):
            r = _action(w, entry, action, who=w[who])
            assert r.status_code == 404, (who, action, r.text)
    assert _stored(w["db"], entry) == before

    # A limited viewer (the card's viewer, the tag viewer): no archive field, in the
    # detail or the list.
    _at(w, MIDNIGHT)
    for who in ("v", "t"):
        body = _get(w, entry, who=w[who])
        assert body["view"] == "limited", who
        assert not {"archived", "archive_state"} & set(body)
    _, item = _list_item(w, entry, who=w["v"])
    assert item["view"] == "limited" and not {"archived", "archive_state"} & set(item)

    # A creator demoted to viewer keeps the full view, auto-archived, with no action.
    from app.models.account_share import AccountShare

    _at(w, BEFORE)
    own = _finished(w, who=w["e"], name="Eli phone")
    db = w["db"]
    db.rollback()
    share = db.query(AccountShare).filter_by(account_id=w["card"], user_id=w["e"]["id"]).one()
    share.role = "viewer"
    db.commit()
    _at(w, MID_JANUARY)
    body = _get(w, own, who=w["e"])
    assert body["view"] == "full"
    assert (body["archived"], body["archive_state"]) == (True, None)
    assert body["permissions"]["can_edit"] is False
    for action in ("archive", "unarchive"):
        assert _action(w, own, action, who=w["e"]).status_code == 404
    assert _get(w, own)["archived"] is True


# --- AC9: a stale copy -------------------------------------------------------------------------

def test_archive_trips_stale_copy(w):
    entry = _finished(w)
    for action in ("archive", "unarchive"):
        opened = _get(w, entry)["updated_at"]
        r = _action(w, entry, action)
        assert r.status_code == 200, r.text
        assert r.json()["updated_at"] != opened
        r = w["client"].put(f"{API}/budget-entries/{entry}",
                            json={"name": "Tablet 2", "expected_updated_at": opened},
                            headers=w["o"]["headers"])
        assert r.status_code == 409, r.text
        assert r.json()["detail"] == STALE
        assert _get(w, entry)["name"] == "Tablet"


# --- AC10: nothing else changed ----------------------------------------------------------------

def test_archive_changes_no_other_response(w):
    entry = _finished(w)
    paths = ["/forecast/cashflow", "/forecast/upcoming", "/forecast/timeline",
             "/dashboard/due", f"/cards/{w['card']}/credit",
             "/budget-entries/installment-plans"]

    def bodies():
        out = {}
        for path in paths:
            r = w["client"].get(f"{API}{path}", headers=w["o"]["headers"])
            assert r.status_code == 200, (path, r.text)
            out[path] = r.json()
        return out

    expected = bodies()
    for action in ("archive", "unarchive"):
        detail = _get(w, entry)
        assert _action(w, entry, action).status_code == 200
        after = _get(w, entry)
        assert {k for k in set(detail) | set(after) if detail.get(k) != after.get(k)} == {
            "archived", "archive_state", "updated_at"}
        assert bodies() == expected


def _replay_checks(w, path, body, strip):
    """The same request under one key twice (new body), and under another key whose
    stored answer is rewritten to a pre-deploy body (no archive fields)."""
    from app.core.idempotency import _encode

    headers = dict(w["o"]["headers"])
    key = str(uuid.uuid4())
    first = w["client"].post(f"{API}{path}", json=body,
                             headers={**headers, "Idempotency-Key": key})
    assert first.status_code == 201, first.text
    entry = first.json()["entry"] if "entry" in first.json() else first.json()
    assert (entry["archived"], entry["archive_state"]) == (False, None)
    again = w["client"].post(f"{API}{path}", json=body,
                             headers={**headers, "Idempotency-Key": key})
    assert (again.status_code, again.content) == (201, first.content)

    db = w["db"]
    db.rollback()
    db.execute(text(f"UPDATE idempotency_keys SET response_json = response_json {strip} "
                    "WHERE user_id = :u AND key = :k"), {"u": w["o"]["id"], "k": key})
    db.commit()
    old = json.loads(first.content)
    target = old["entry"] if "entry" in old else old
    del target["archived"], target["archive_state"]
    replay = w["client"].post(f"{API}{path}", json=body,
                              headers={**headers, "Idempotency-Key": key})
    assert replay.status_code == 201
    assert replay.content == _encode(old)
    assert b"archived" not in replay.content and b"archive_state" not in replay.content
    return first


def test_archive_fields_preserve_idempotent_replays(w):
    top = "- 'archived' - 'archive_state'"
    nested = "#- '{entry,archived}' #- '{entry,archive_state}'"
    _replay_checks(w, "/budget-entries/", _entry_body(w, name="Idem", day="2027-01-10",
                                                      remaining=3), top)
    txn = {"account_id": w["checking"], "transaction_type": "debit", "amount": 549,
           "description": "Gym", "transaction_date": "2026-12-31T00:00:00", "is_posted": True}
    repeat = {"cadence": "monthly", "end_mode": "indefinite"}
    _replay_checks(w, "/transactions/repeating", {"transaction": txn, "repeat": repeat}, nested)
    row = sw_post(w["client"], w["o"], "/transactions/", {**txn, "description": "Netflix"})["id"]
    _replay_checks(w, f"/transactions/{row}/repeat", {"repeat": repeat}, nested)


def test_repeating_responses_include_archive_fields(w):
    txn = {"account_id": w["checking"], "transaction_type": "debit", "amount": 549,
           "description": "Gym", "transaction_date": "2026-12-31T00:00:00", "is_posted": True}
    repeat = {"cadence": "monthly", "end_mode": "indefinite"}
    created = sw_post(w["client"], w["o"], "/transactions/repeating",
                      {"transaction": txn, "repeat": repeat})
    row = sw_post(w["client"], w["o"], "/transactions/", {**txn, "description": "Netflix"})["id"]
    made = sw_post(w["client"], w["o"], f"/transactions/{row}/repeat", {"repeat": repeat})
    for body in (created, made):
        assert body["entry"]["view"] == "full"
        assert (body["entry"]["archived"], body["entry"]["archive_state"]) == (False, None)


def test_archive_state_export_visibility(w):
    archived = _finished(w, name="Archived plan")
    kept = _finished(w, name="Kept plan")
    automatic = _finished(w, name="Automatic plan")
    assert _action(w, archived, "archive").status_code == 200
    assert _action(w, kept, "archive").status_code == 200
    assert _action(w, kept, "unarchive").status_code == 200
    _at(w, MIDNIGHT)  # the automatic plan is archived now, but nothing is stored
    want = {archived: "archived", kept: "kept", automatic: None}

    r = w["client"].get(f"{API}/data/export.json", headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    rows = {row["id"]: row for row in r.json()["budget_entries"]}
    assert {e: rows[e]["archive_state"] for e in want} == want
    assert all("archived" not in row for row in rows.values())

    r = w["client"].get(f"{API}/data/export.csv", params={"table": "budget_entries"},
                        headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    reader = csv.DictReader(io.StringIO(r.text))
    assert "archive_state" in reader.fieldnames and "archived" not in reader.fieldnames
    csv_rows = {int(row["id"]): row for row in reader}
    assert {e: csv_rows[e]["archive_state"] for e in want} == {
        archived: "archived", kept: "kept", automatic: ""}

    # The viewer's export lists them limited: neither field.
    r = w["client"].get(f"{API}/data/export.json", headers=w["v"]["headers"])
    assert r.status_code == 200, r.text
    others = {row["id"]: row for row in r.json()["others_budget_entries"]}
    assert set(want) <= set(others)
    for e in want:
        assert not {"archived", "archive_state"} & set(others[e])
    r = w["client"].get(f"{API}/data/export.csv", params={"table": "others_budget_entries"},
                        headers=w["v"]["headers"])
    assert r.status_code == 200, r.text
    header = next(csv.reader(io.StringIO(r.text)))
    assert "archive_state" not in header and "archived" not in header
