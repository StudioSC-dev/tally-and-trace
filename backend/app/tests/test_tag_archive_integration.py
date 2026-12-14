"""Temporary tags: kinds, dates, archive and unarchive (STU-903). Skips without a database.

O owns Checking and has their Household tag; S is a stranger. The clock: 23:59 in
Manila on 2027-02-11 (``BEFORE``) and Manila midnight on 2027-02-12 (``MIDNIGHT``,
still 2027-02-11 in UTC). Everything goes through the HTTP layer; stored values are
read back with SQL through a fresh transaction.
"""
import csv
import io
import json
import uuid
from datetime import date, datetime, timezone

import pytest
from sqlalchemy import text

from app.tests.conftest import API, hh_household, sw_db_reachable, sw_post
from app.tests.test_installment_autopost_integration import pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

BEFORE = datetime(2027, 2, 11, 15, 59)    # 23:59 in Manila, 2027-02-11
MIDNIGHT = datetime(2027, 2, 11, 16, 0)   # 00:00 in Manila, 2027-02-12 (UTC: Feb 11)
LATER = datetime(2027, 3, 1, 2, 0)        # 10:00 in Manila, 2027-03-01
END = "2027-02-11"

KIND_LOCKED = "The Household tag is always long-lived"
DATES_NEED_TEMPORARY = "Only a temporary tag has dates"
START_NEEDS_END = "A start date needs an end date"
START_AFTER_END = "The start date must be on or before the end date"
NOT_TEMPORARY = "Only a temporary tag can be archived"
ALREADY = "Tag is already archived"
NOT_ARCHIVED = "Tag is not archived"


@pytest.fixture
def w(sw_client, sw_db, sw_people, monkeypatch):
    o = sw_people("Olive", "Owner")
    s = sw_people("Sam", "Stranger")
    household = hh_household(sw_db, o)
    checking = sw_post(sw_client, o, "/accounts/", {
        "name": "Checking", "account_type": "checking", "balance": 10_000})["id"]
    pin_clock(monkeypatch, BEFORE)
    return {"client": sw_client, "db": sw_db, "o": o, "s": s, "household": household,
            "checking": checking, "mp": monkeypatch}


def _at(w, when):
    pin_clock(w["mp"], when)


def _create(w, expect=201, who=None, **body):
    r = w["client"].post(f"{API}/tags/", json=body, headers=(who or w["o"])["headers"])
    assert r.status_code == expect, (body, r.status_code, r.text)
    return r.json()


def _put(w, tag_id, expect=200, who=None, **body):
    r = w["client"].put(f"{API}/tags/{tag_id}", json=body, headers=(who or w["o"])["headers"])
    assert r.status_code == expect, (body, r.status_code, r.text)
    return r.json()


def _action(w, tag_id, action, who=None):
    return w["client"].post(f"{API}/tags/{tag_id}/{action}", headers=(who or w["o"])["headers"])


def _get(w, tag_id, who=None):
    r = w["client"].get(f"{API}/tags/{tag_id}", headers=(who or w["o"])["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _listed(w, tag_id):
    r = w["client"].get(f"{API}/tags/", headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    (row,) = [t for t in r.json() if t["id"] == tag_id]
    return row


def _stored(db, tag_id):
    """``(name, color, kind, starts_on, ends_on, archive_state, archived_at)``."""
    db.rollback()
    row = db.execute(text(
        "SELECT name, color, kind, starts_on, ends_on, archive_state, archived_at "
        "FROM tags WHERE id = :t"), {"t": tag_id}).one()
    db.rollback()
    return tuple(row)


def _all_stored(w):
    w["db"].rollback()
    rows = w["db"].execute(text(
        "SELECT id, name, color, is_system, kind, starts_on, ends_on, archive_state, "
        "archived_at FROM tags WHERE user_id = :u ORDER BY id"), {"u": w["o"]["id"]}).all()
    w["db"].rollback()
    return [tuple(r) for r in rows]


def _state(body):
    return (body["kind"], body["starts_on"], body["ends_on"], body["archive_state"],
            body["archived"], body["archived_on"])


ACTIVE_LONG = ("long_lived", None, None, None, False, None)


# --- AC1: create and edit kinds and dates -----------------------------------------------------

def test_tag_kind_and_dates_validation(w):
    # Create: the default kind, and a temporary tag with and without each date.
    plain = _create(w, name="Plain")
    assert _state(plain) == ACTIVE_LONG
    assert set(plain) == {"id", "name", "color", "is_system", "archived", "created_at", "kind",
                          "starts_on", "ends_on", "archive_state", "archived_on"}
    assert _state(_create(w, name="Open trip", kind="temporary")) == (
        "temporary", None, None, None, False, None)
    assert _state(_create(w, name="Ends", kind="temporary", ends_on="2027-03-01")) == (
        "temporary", None, "2027-03-01", None, False, None)
    assert _state(_create(w, name="Both", kind="temporary", starts_on="2027-02-01",
                          ends_on="2027-03-01")) == (
        "temporary", "2027-02-01", "2027-03-01", None, False, None)
    assert _state(_create(w, name="One day", kind="temporary", starts_on="2027-02-20",
                          ends_on="2027-02-20")) == (
        "temporary", "2027-02-20", "2027-02-20", None, False, None)
    assert _state(_create(w, name="Explicit", kind="long_lived")) == ACTIVE_LONG

    # Create refusals: 400 for the date rules, 422 for the schema; nothing is stored.
    before = _all_stored(w)
    for body, detail in [
        ({"ends_on": "2027-03-01"}, DATES_NEED_TEMPORARY),
        ({"kind": "long_lived", "starts_on": "2027-02-01", "ends_on": "2027-03-01"},
         DATES_NEED_TEMPORARY),
        ({"kind": "long_lived", "starts_on": "2027-02-01"}, DATES_NEED_TEMPORARY),
        ({"kind": "temporary", "starts_on": "2027-02-01"}, START_NEEDS_END),
        ({"kind": "temporary", "starts_on": "2027-03-02", "ends_on": "2027-03-01"},
         START_AFTER_END),
    ]:
        assert _create(w, expect=400, name="Refused", **body)["detail"] == detail
    for body in [{"kind": "forever"}, {"kind": None}, {"kind": "temporary", "ends_on": "soon"},
                 {"kind": "temporary", "ends_on": "2027-02-30"},
                 {"kind": "temporary", "starts_on": "x", "ends_on": "2027-03-01"}]:
        _create(w, expect=422, name="Refused", **body)
    assert _all_stored(w) == before

    # Edit: omitted fields are kept, null clears a date, the resulting pair is checked.
    trip = _create(w, name="Trip", kind="temporary", ends_on="2027-03-01")["id"]
    assert _state(_put(w, trip, starts_on="2027-02-15")) == (
        "temporary", "2027-02-15", "2027-03-01", None, False, None)
    renamed = _put(w, trip, name="Taiwan Trip", color="#2563EB")
    assert (renamed["name"], renamed["color"]) == ("Taiwan Trip", "#2563EB")
    assert _state(renamed)[:3] == ("temporary", "2027-02-15", "2027-03-01")
    assert _state(_put(w, trip, starts_on="2027-03-01"))[1:3] == ("2027-03-01", "2027-03-01")
    assert _state(_put(w, trip, starts_on=None, ends_on=None)) == (
        "temporary", None, None, None, False, None)
    assert _state(_put(w, trip, ends_on="2027-04-01")) == (
        "temporary", None, "2027-04-01", None, False, None)
    assert _state(_put(w, trip, ends_on=None))[1:3] == (None, None)
    _put(w, trip, starts_on="2027-02-15", ends_on="2027-03-01")

    before = _all_stored(w)
    for tag_id, body, detail in [
        (trip, {"ends_on": None}, START_NEEDS_END),                # leaves a start alone
        (trip, {"starts_on": "2027-03-02"}, START_AFTER_END),       # after the stored end
        (trip, {"ends_on": "2027-02-14"}, START_AFTER_END),         # before the stored start
        (trip, {"kind": "long_lived", "ends_on": "2027-03-01"}, DATES_NEED_TEMPORARY),
        (trip, {"kind": "long_lived", "name": "Changed", "starts_on": "2027-02-15"},
         DATES_NEED_TEMPORARY),
        (plain["id"], {"ends_on": "2027-03-01"}, DATES_NEED_TEMPORARY),
        (plain["id"], {"kind": "temporary", "starts_on": "2027-03-01"}, START_NEEDS_END),
        (plain["id"], {"kind": "temporary", "starts_on": "2027-03-02", "ends_on": "2027-03-01"},
         START_AFTER_END),
    ]:
        assert _put(w, tag_id, expect=400, **body)["detail"] == detail
    for tag_id, body in [(trip, {"kind": None}), (trip, {"kind": "forever"}),
                         (trip, {"ends_on": "not a date"}), (plain["id"], {"starts_on": "2027-02-30"})]:
        _put(w, tag_id, expect=422, **body)
    assert _all_stored(w) == before
    assert _state(_get(w, trip))[:3] == ("temporary", "2027-02-15", "2027-03-01")

    # Switching to long-lived clears both dates (null dates may be resent).
    assert _state(_put(w, trip, kind="long_lived")) == ACTIVE_LONG
    assert _stored(w["db"], trip)[2:] == ("long_lived", None, None, None, None)
    _put(w, trip, kind="temporary", starts_on="2027-02-15", ends_on="2027-03-01")
    assert _state(_put(w, trip, kind="long_lived", starts_on=None, ends_on=None)) == ACTIVE_LONG
    # A temporary tag switched on keeps its dates.
    assert _state(_put(w, plain["id"], kind="temporary", ends_on="2027-03-01")) == (
        "temporary", None, "2027-03-01", None, False, None)

    # Household: any change to its kind or dates is refused; a recolour still works.
    household = w["household"]
    before = _all_stored(w)
    for body in [{"kind": "temporary"}, {"ends_on": "2027-03-01"},
                 {"starts_on": "2027-02-01"},
                 {"kind": "temporary", "starts_on": "2027-02-01", "ends_on": "2027-03-01"},
                 {"color": "#111111", "kind": "temporary"}]:
        assert _put(w, household, expect=400, **body)["detail"] == KIND_LOCKED
    assert _all_stored(w) == before
    assert _state(_get(w, household)) == ACTIVE_LONG
    recoloured = _put(w, household, color="#123456", kind="long_lived", starts_on=None,
                      ends_on=None)
    assert (recoloured["color"], _state(recoloured)) == ("#123456", ACTIVE_LONG)
    assert recoloured["is_system"] is True


# --- AC2: archive by hand -------------------------------------------------------------------

def test_archive_temporary_tag(w):
    trip = _create(w, name="Taiwan Trip", kind="temporary")["id"]
    dated = _create(w, name="Dated", kind="temporary", ends_on="2027-03-01")["id"]

    r = _action(w, trip, "archive")
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["archived"], body["archive_state"], body["archived_on"]) == (
        True, "archived", "2027-02-11")
    assert _stored(w["db"], trip)[5:] == (
        "archived", BEFORE.replace(tzinfo=timezone.utc))
    assert _get(w, trip) == body
    assert _listed(w, trip) == body

    # A dated tag archived by hand before its end: archived on the day it was archived.
    _at(w, MIDNIGHT)
    body = _action(w, dated, "archive").json()
    assert (body["archived"], body["archive_state"], body["archived_on"], body["ends_on"]) == (
        True, "archived", "2027-02-12", "2027-03-01")
    assert _stored(w["db"], dated)[6] == MIDNIGHT.replace(tzinfo=timezone.utc)


# --- AC3: unarchive ---------------------------------------------------------------------------

def test_unarchive_temporary_tag(w):
    trip = _create(w, name="Taiwan Trip", kind="temporary")["id"]
    assert _action(w, trip, "archive").status_code == 200
    assert _stored(w["db"], trip)[6] is not None

    r = _action(w, trip, "unarchive")
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["archived"], body["archive_state"], body["archived_on"]) == (False, "kept", None)
    # Read back through a fresh transaction and a fresh GET.
    assert _stored(w["db"], trip)[5:] == ("kept", None)
    assert _get(w, trip) == body
    assert _listed(w, trip) == body


# --- AC4: automatic archive -----------------------------------------------------------------

def _first_tag(item, tag_id):
    (tag,) = [t for t in item["tags"] if t["id"] == tag_id]
    return tag


def test_tag_auto_archives_after_end_date(w):
    from app.core.data_version import current_version

    client, o = w["client"], w["o"]
    trip = _create(w, name="Taiwan Trip", kind="temporary", ends_on=END)["id"]
    account = sw_post(client, o, "/accounts/", {
        "name": "Trip wallet", "account_type": "savings", "balance": 0, "tag_ids": [trip]})["id"]
    txn = sw_post(client, o, "/transactions/", {
        "account_id": w["checking"], "amount": 120, "transaction_type": "debit",
        "description": "Hotel", "transaction_date": "2027-02-09T00:00:00", "is_posted": True,
        "tag_ids": [trip]})["id"]
    pending = sw_post(client, o, "/transactions/", {
        "account_id": w["checking"], "amount": 80, "transaction_type": "debit",
        "description": "Taxi", "transaction_date": "2027-02-10T00:00:00", "is_posted": False,
        "tag_ids": [trip]})["id"]
    entry = sw_post(client, o, "/budget-entries/", {
        "name": "Trip fund", "entry_type": "expense", "amount": 500, "cadence": "monthly",
        "next_occurrence": "2027-02-20T00:00:00", "account_id": w["checking"],
        "tag_ids": [trip]})["id"]

    def records(headers=None):
        """``{path: (response, the tag on the record)}`` for each conditional record GET."""
        out = {}
        for path, params, pick in [
            ("/accounts/", {"limit": 100}, lambda b: b["items"]),
            ("/transactions/", {"limit": 100}, lambda b: b["items"]),
            ("/budget-entries/", {}, lambda b: b["items"]),
            ("/dashboard/due", {}, lambda b: b["unposted"]["items"]),
        ]:
            r = client.get(f"{API}{path}", params=params,
                           headers={**o["headers"], **(headers or {}).get(path, {})})
            if r.status_code == 304:
                out[path] = (r, None)
                continue
            assert r.status_code == 200, (path, r.text)
            want = {"/accounts/": account, "/transactions/": txn, "/budget-entries/": entry,
                    "/dashboard/due": pending}[path]
            (item,) = [i for i in pick(r.json()) if i["id"] == want]
            out[path] = (r, _first_tag(item, trip))
        return out

    w["db"].rollback()
    version = current_version(w["db"])
    w["db"].rollback()
    stored = _stored(w["db"], trip)

    before = records()
    assert {p: tag["archived"] for p, (_, tag) in before.items()} == dict.fromkeys(before, False)
    etags = {p: {"If-None-Match": r.headers["ETag"]} for p, (r, _) in before.items()}
    assert {p: r.status_code for p, (r, _) in records(etags).items()} == dict.fromkeys(
        before, 304)
    assert (_get(w, trip)["archived"], _listed(w, trip)["archived"]) == (False, False)
    assert _get(w, trip)["archived_on"] is None

    _at(w, MIDNIGHT)
    after = records(etags)
    assert {p: r.status_code for p, (r, _) in after.items()} == dict.fromkeys(before, 200)
    assert {p: tag["archived"] for p, (_, tag) in after.items()} == dict.fromkeys(before, True)
    for got in (_get(w, trip), _listed(w, trip)):
        assert (got["archived"], got["archive_state"], got["archived_on"]) == (
            True, None, "2027-02-12")

    # Nothing was written.
    assert _stored(w["db"], trip) == stored
    assert stored[5:] == (None, None)
    w["db"].rollback()
    assert current_version(w["db"]) == version
    w["db"].rollback()


# --- AC5: kept and end-date changes ---------------------------------------------------------

def test_tag_kept_and_end_date_changes(w):
    trip = _create(w, name="Taiwan Trip", kind="temporary", ends_on=END)["id"]
    _at(w, MIDNIGHT)
    assert _get(w, trip)["archived"] is True
    body = _action(w, trip, "unarchive").json()
    assert (body["archived"], body["archive_state"]) == (False, "kept")
    _at(w, LATER)
    assert (_get(w, trip)["archived"], _get(w, trip)["archive_state"]) == (False, "kept")
    # Resending the same end date keeps the choice; a new one makes it automatic again.
    assert _put(w, trip, ends_on=END, name="Taiwan")["archive_state"] == "kept"
    assert _put(w, trip, starts_on="2027-02-01")["archive_state"] == "kept"
    body = _put(w, trip, ends_on="2027-02-20")
    assert (body["archive_state"], body["archived"], body["archived_on"]) == (
        None, True, "2027-02-21")
    assert _stored(w["db"], trip)[5] is None
    body = _put(w, trip, ends_on="2027-03-10")
    assert (body["archive_state"], body["archived"], body["archived_on"]) == (None, False, None)

    # A hand-archived tag stays archived when its end date changes.
    hand = _create(w, name="Hand", kind="temporary", ends_on="2027-04-01")["id"]
    assert _action(w, hand, "archive").status_code == 200
    archived_at = _stored(w["db"], hand)[6]
    for end in ("2027-05-01", None):
        body = _put(w, hand, ends_on=end, starts_on=None)
        assert (body["archive_state"], body["archived"], body["archived_on"]) == (
            "archived", True, "2027-03-01")
    assert _stored(w["db"], hand)[5:] == ("archived", archived_at)

    # Switching to long-lived clears the dates, the archive state and archived_at.
    _put(w, hand, ends_on="2027-05-01", starts_on="2027-04-01")
    body = _put(w, hand, kind="long_lived")
    assert _state(body) == ACTIVE_LONG
    assert _stored(w["db"], hand)[2:] == ("long_lived", None, None, None, None)
    body = _put(w, trip, kind="long_lived")
    assert _state(body) == ACTIVE_LONG
    assert _stored(w["db"], trip)[2:] == ("long_lived", None, None, None, None)
    # Back to temporary: active and automatic.
    assert _state(_put(w, hand, kind="temporary")) == ("temporary", None, None, None, False, None)


# --- AC6: refusals and permissions ----------------------------------------------------------

def test_tag_archive_refusals_and_permissions(w):
    plain = _create(w, name="Plain")["id"]
    open_trip = _create(w, name="Open trip", kind="temporary")["id"]
    hand = _create(w, name="Hand", kind="temporary")["id"]
    auto = _create(w, name="Auto", kind="temporary", ends_on=END)["id"]
    assert _action(w, hand, "archive").status_code == 200
    _at(w, MIDNIGHT)
    assert _get(w, auto)["archived"] is True
    before = _all_stored(w)

    for tag_id, action, status, detail in [
        (plain, "archive", 409, NOT_TEMPORARY),
        (w["household"], "archive", 409, NOT_TEMPORARY),
        (hand, "archive", 409, ALREADY),
        (auto, "archive", 409, ALREADY),
        (open_trip, "unarchive", 409, NOT_ARCHIVED),
        (plain, "unarchive", 409, NOT_ARCHIVED),
        (w["household"], "unarchive", 409, NOT_ARCHIVED),
    ]:
        r = _action(w, tag_id, action)
        assert (r.status_code, r.json()["detail"]) == (status, detail), (tag_id, action)

    # Another user's tag and an unknown id: the same 404, for both actions.
    for tag_id in (plain, open_trip, hand, auto, w["household"], 2_000_000_000):
        for action in ("archive", "unarchive"):
            r = _action(w, tag_id, action, who=w["s"])
            assert (r.status_code, r.json()) == (404, {"detail": "Tag not found"})
    assert _all_stored(w) == before


# --- AC11: export ---------------------------------------------------------------------------

def test_tag_export_archive_fields(w):
    hand = _create(w, name="Hand", kind="temporary", starts_on="2027-02-01",
                   ends_on="2027-03-01")["id"]
    auto = _create(w, name="Auto", kind="temporary", ends_on=END)["id"]
    assert _action(w, hand, "archive").status_code == 200
    _at(w, MIDNIGHT)
    assert _get(w, auto)["archived"] is True  # archived now, but nothing is stored
    stamp = BEFORE.replace(tzinfo=timezone.utc)
    want = {
        hand: {"kind": "temporary", "starts_on": "2027-02-01", "ends_on": "2027-03-01",
               "archive_state": "archived"},
        auto: {"kind": "temporary", "starts_on": None, "ends_on": END, "archive_state": None},
        w["household"]: {"kind": "long_lived", "starts_on": None, "ends_on": None,
                         "archive_state": None},
    }
    fields = ("kind", "starts_on", "ends_on", "archive_state")

    r = w["client"].get(f"{API}/data/export.json", headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    rows = {row["id"]: row for row in r.json()["tags"]}
    assert {t: {f: rows[t][f] for f in fields} for t in want} == want
    assert datetime.fromisoformat(rows[hand]["archived_at"]) == stamp
    assert rows[auto]["archived_at"] is None and rows[w["household"]]["archived_at"] is None
    assert all("archived" not in row and "archived_on" not in row for row in rows.values())

    r = w["client"].get(f"{API}/data/export.csv", params={"table": "tags"},
                        headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    reader = csv.DictReader(io.StringIO(r.text))
    assert {"kind", "starts_on", "ends_on", "archive_state", "archived_at"} <= set(
        reader.fieldnames)
    assert not {"archived", "archived_on"} & set(reader.fieldnames)
    csv_rows = {int(row["id"]): row for row in reader}
    assert {t: {f: csv_rows[t][f] for f in fields} for t in want} == {
        t: {f: ("" if v is None else v) for f, v in row.items()} for t, row in want.items()}
    assert datetime.fromisoformat(csv_rows[hand]["archived_at"]) == stamp
    assert csv_rows[auto]["archived_at"] == "" and csv_rows[w["household"]]["archived_at"] == ""


# --- AC13: nothing else changed -------------------------------------------------------------

def test_tag_archive_leaves_forecast_payloads_unchanged(w):
    client, o = w["client"], w["o"]
    trip = _create(w, name="Taiwan Trip", kind="temporary")["id"]
    wallet = sw_post(client, o, "/accounts/", {
        "name": "Trip wallet", "account_type": "savings", "balance": 2_000,
        "tag_ids": [trip]})["id"]
    sw_post(client, o, "/budget-entries/", {
        "name": "Trip fund", "entry_type": "expense", "amount": 500, "cadence": "monthly",
        "next_occurrence": "2027-02-20T00:00:00", "account_id": w["checking"],
        "tag_ids": [trip]})
    sw_post(client, o, "/budget-entries/", {
        "name": "Wallet top-up", "entry_type": "income", "amount": 300, "cadence": "monthly",
        "next_occurrence": "2027-02-25T00:00:00", "account_id": wallet})
    sw_post(client, o, "/transactions/", {
        "account_id": w["checking"], "amount": 90, "transaction_type": "debit",
        "description": "Visa", "transaction_date": "2027-02-14T00:00:00", "is_posted": False,
        "tag_ids": [trip]})
    paths = ["/forecast/cashflow", "/forecast/upcoming", "/forecast/timeline",
             "/forecast/disposable"]

    def bodies():
        out = {}
        for path in paths:
            r = client.get(f"{API}{path}", headers=o["headers"])
            assert r.status_code == 200, (path, r.text)
            out[path] = r.json()
        return out

    expected = bodies()
    assert expected["/forecast/upcoming"]["items"] and expected["/forecast/timeline"]["events"]
    assert _action(w, trip, "archive").status_code == 200
    assert bodies() == expected
    assert _action(w, trip, "unarchive").status_code == 200
    assert bodies() == expected


def test_tag_archive_preserves_idempotent_replays(w):
    from app.core.idempotency import _encode

    client, o = w["client"], w["o"]
    trip = _create(w, name="Taiwan Trip", kind="temporary")["id"]
    body = {"account_id": w["checking"], "transaction_type": "debit", "amount": 549,
            "description": "Gym", "transaction_date": "2027-02-10T00:00:00", "is_posted": True,
            "tag_ids": [trip]}

    def post(key):
        return client.post(f"{API}/transactions/", json=body,
                           headers={**o["headers"], "Idempotency-Key": key})

    # A pre-deploy answer (its tags lack ``archived``) replays byte for byte.
    old_key = str(uuid.uuid4())
    first = post(old_key)
    assert first.status_code == 200, first.text
    assert first.json()["tags"] == [{"id": trip, "name": "Taiwan Trip", "color": None,
                                     "is_system": False, "archived": False}]
    db = w["db"]
    db.rollback()
    db.execute(text("UPDATE idempotency_keys SET response_json = "
                    "response_json #- '{tags,0,archived}' WHERE user_id = :u AND key = :k"),
               {"u": o["id"], "k": old_key})
    db.commit()
    old = json.loads(first.content)
    del old["tags"][0]["archived"]
    replay = post(old_key)
    assert replay.status_code == 200
    assert replay.content == _encode(old)
    assert b'"archived"' not in replay.content

    # A fresh tagged create replays byte for byte after its tag is archived; a fresh
    # GET shows the tag archived.
    key = str(uuid.uuid4())
    created = post(key)
    assert created.status_code == 200, created.text
    assert created.json()["tags"][0]["archived"] is False
    assert _action(w, trip, "archive").status_code == 200
    again = post(key)
    assert (again.status_code, again.content) == (200, created.content)
    r = client.get(f"{API}/transactions/{created.json()['id']}", headers=o["headers"])
    assert r.status_code == 200, r.text
    assert r.json()["tags"][0]["archived"] is True
    assert date.fromisoformat(_get(w, trip)["archived_on"]) == date(2027, 2, 11)


def test_archive_answers_with_the_state_it_wrote(w):
    """A write that commits right after an archive (or unarchive) commits cannot
    change that request's answer: it is built while the row is still locked."""
    import os

    from sqlalchemy import create_engine, event
    from sqlalchemy.orm import Session

    trip = _create(w, name="Taiwan Trip", kind="temporary")["id"]
    other = create_engine(os.environ["DATABASE_URL"])
    pending = []  # the next commit's overlapping write, run once

    def after_commit(session):
        if pending:
            with other.begin() as c:
                c.execute(text(pending.pop()), {"t": trip})

    def overlap(sql):
        pending.append(sql)

    event.listen(Session, "after_commit", after_commit)
    try:
        overlap("UPDATE tags SET archive_state = 'kept', archived_at = NULL WHERE id = :t")
        body = _action(w, trip, "archive").json()
        assert (body["archived"], body["archive_state"], body["archived_on"]) == (
            True, "archived", "2027-02-11")
        assert _stored(w["db"], trip)[5:] == ("kept", None)  # the overlapping write landed

        assert _action(w, trip, "archive").status_code == 200
        overlap("UPDATE tags SET archive_state = 'archived', archived_at = now() WHERE id = :t")
        body = _action(w, trip, "unarchive").json()
        assert (body["archived"], body["archive_state"], body["archived_on"]) == (
            False, "kept", None)
        assert _stored(w["db"], trip)[5] == "archived"
    finally:
        event.remove(Session, "after_commit", after_commit)
        other.dispose()
