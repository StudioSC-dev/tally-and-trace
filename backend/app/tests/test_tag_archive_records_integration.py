"""Archived tags on records: shown, copied and filtered as before (STU-903).

Skips without a database. ``archive_world`` is pinned to 10:00 in Manila on
2027-02-01: O has a temporary tag "Taiwan Trip" (no dates) on the "Trip wallet"
account and explicitly on records in the period, a future transaction and a
recurring entry; H holds O's Household tag share.
"""
from datetime import datetime

import pytest
from sqlalchemy import text

from app.tests.conftest import (
    API, hh_household, hh_tag_share, sw_db_reachable, sw_post,
)
from app.tests.test_installment_autopost_integration import (
    MONTHS, _installment, _txn, make_world, pin_clock,
)
from app.tests.test_installment_review_integration import _review
from app.tests.test_tag_filter_integration import FILTERED_ROUTES, _get

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

PINNED = datetime(2027, 2, 1, 2, 0)  # 10:00 in Manila, 2027-02-01
FIXED_PERIOD = {"start_date": "2027-01-25T00:00:00", "end_date": "2027-02-28T00:00:00"}
# ``FILTERED_ROUTES`` with the period summary on a fixed period (its own is wall time).
ARCHIVE_FILTER_ROUTES = [
    (path, FIXED_PERIOD if path == "/transactions/summary/period" else params)
    for path, params in FILTERED_ROUTES
] + [("/transactions/scheduled", {"limit": 100}),
     ("/budget-entries/upcoming-occurrences", {})]
UNUSED_TAG = 2_000_000_000


def _archive(client, who, tag_id, action="archive"):
    r = client.post(f"{API}/tags/{tag_id}/{action}", headers=who["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _links(db, kind, record_id):
    table, column = {
        "account": ("account_tags", "account_id"),
        "transaction": ("transaction_tags", "transaction_id"),
        "entry": ("budget_entry_tags", "budget_entry_id"),
    }[kind]
    db.rollback()
    rows = sorted(r[0] for r in db.execute(
        text(f"SELECT tag_id FROM {table} WHERE {column} = :r"), {"r": record_id}))
    db.rollback()
    return rows


@pytest.fixture
def archive_world(sw_client, sw_db, sw_people, monkeypatch):
    client, db = sw_client, sw_db
    o = sw_people("Olive", "Owner")
    h = sw_people("Hana", "Holder")
    household = hh_household(db, o)
    hh_tag_share(db, o, h)
    pin_clock(monkeypatch, PINNED)
    trip = sw_post(client, o, "/tags/", {"name": "Taiwan Trip", "kind": "temporary"})["id"]
    checking = sw_post(client, o, "/accounts/", {
        "name": "Checking", "account_type": "checking", "balance": 10_000})["id"]
    wallet = sw_post(client, o, "/accounts/", {
        "name": "Trip wallet", "account_type": "savings", "balance": 3_000,
        "tag_ids": [trip, household]})["id"]

    def txn(account, amount, when, posted=True, tags=(), description="Trip"):
        return sw_post(client, o, "/transactions/", {
            "account_id": account, "amount": amount, "transaction_type": "debit",
            "description": description, "transaction_date": f"{when}T00:00:00",
            "is_posted": posted, "tag_ids": list(tags)})["id"]

    t = {
        "hotel": txn(checking, 120, "2027-01-28", tags=[trip]),          # explicit
        "souvenir": txn(wallet, 45, "2027-01-30"),                       # via its account
        "future": txn(checking, 300, "2027-02-05", posted=False, tags=[trip]),
        "plain": txn(checking, 60, "2027-01-29"),
    }
    entry = sw_post(client, o, "/budget-entries/", {
        "name": "Trip fund", "entry_type": "expense", "amount": 500, "cadence": "monthly",
        "next_occurrence": "2027-02-10T00:00:00", "account_id": checking,
        "tag_ids": [trip, household]})["id"]
    return {"client": client, "db": db, "o": o, "h": h, "household": household, "trip": trip,
            "checking": checking, "wallet": wallet, "t": t, "entry": entry,
            "mp": monkeypatch}


# --- AC8: records keep showing archived tags ------------------------------------------------

def test_archived_tag_still_on_records(archive_world):
    w = archive_world
    client, o, trip, household = w["client"], w["o"], w["trip"], w["household"]
    _archive(client, o, trip)

    def tags(path):
        r = client.get(f"{API}{path}", headers=o["headers"])
        assert r.status_code == 200, (path, r.text)
        return [(t["id"], t["archived"]) for t in r.json()["tags"]]

    want = [(household, False), (trip, True)]
    assert tags(f"/accounts/{w['wallet']}") == want
    assert tags(f"/transactions/{w['t']['hotel']}") == [(trip, True)]
    assert tags(f"/budget-entries/{w['entry']}") == want

    def listed(path, record_id, who=o):
        page = _get(client, who, path, limit=100)
        (item,) = [i for i in page["items"] if i["id"] == record_id]
        return [(t["id"], t["archived"]) for t in item["tags"]]

    assert listed("/accounts/", w["wallet"]) == want
    assert listed("/transactions/", w["t"]["hotel"]) == [(trip, True)]
    assert listed("/budget-entries/", w["entry"]) == want
    # The holder of O's Household tag sees it on O's account, never archived, and
    # never O's private tag.
    assert listed("/accounts/", w["wallet"], who=w["h"]) == [(household, False)]


# --- AC9: recurring entries keep copying ----------------------------------------------------

def test_recurring_copies_archived_tag(archive_world):
    w = archive_world
    client, o, trip, household = w["client"], w["o"], w["trip"], w["household"]
    _archive(client, o, trip)
    r = client.post(f"{API}/budget-entries/{w['entry']}/materialize", json={},
                    headers=o["headers"])
    assert r.status_code == 201, r.text
    made = r.json()
    assert _links(w["db"], "transaction", made["id"]) == sorted([trip, household])
    assert sorted((t["id"], t["archived"]) for t in made["tags"]) == sorted(
        [(trip, True), (household, False)])


@pytest.mark.usefixtures("legacy_card_installments")
def test_installment_review_copies_archived_tag_to_linked_charge(sw_client, sw_db, sw_people,
                                                                monkeypatch):
    w = make_world(sw_client, sw_db, sw_people, monkeypatch)
    gadgets = sw_post(w["client"], w["o"], "/tags/", {"name": "Gadgets",
                                                     "kind": "temporary"})["id"]
    tablet = _installment(w, tag_ids=[gadgets])
    aug7 = _txn(w, "2026-08-07")
    _archive(w["client"], w["o"], gadgets)

    _review(w, w["o"], tablet, [(aug7, MONTHS[1])])

    db = w["db"]
    db.rollback()
    rows = [r[0] for r in db.execute(text(
        "SELECT tag_id FROM transaction_tags WHERE transaction_id = :t"), {"t": aug7})]
    db.rollback()
    assert rows == [gadgets]


# --- AC10: the filter -----------------------------------------------------------------------

def _without_tag_flags(node):
    """``node`` with ``archived`` dropped from every tag a record carries."""
    if isinstance(node, dict):
        return {k: ([{f: v for f, v in t.items() if f != "archived"} for t in v]
                    if k == "tags" and isinstance(v, list) else _without_tag_flags(v))
                for k, v in node.items()}
    if isinstance(node, list):
        return [_without_tag_flags(v) for v in node]
    return node


def _matches(path, body):
    """What a route reports for the tag: ids, occurrence keys and totals."""
    if path in ("/transactions/", "/budget-entries/", "/accounts/"):
        return {"ids": sorted(i["id"] for i in body["items"]), "total": body["total"]}
    if path == "/transactions/scheduled":
        rows = body["items"]
        return {"transactions": sorted(r["transaction"]["id"] for r in rows
                                       if r["kind"] == "transaction"),
                "occurrences": sorted((r["occurrence"]["entry_id"],
                                       r["occurrence"]["occurrence_date"])
                                      for r in rows if r["kind"] == "occurrence"),
                "totals": (body["total"], body["transactions_total"],
                           body["occurrences_total"])}
    if path == "/budget-entries/upcoming-occurrences":
        return {"occurrences": sorted((i["entry_id"], i["occurrence_date"])
                                      for i in body["items"]), "total": body["total"]}
    if path == "/transactions/summary/period":
        return body["summary"]
    if path == "/forecast/upcoming":
        return sorted((i["source"], i["source_id"], i["amount"]) for i in body["items"])
    if path == "/forecast/timeline":
        return {"events": sorted((e["source"], e["source_id"], e["date"])
                                 for e in body["events"]),
                "closing": body["closing_balance"]}
    if path == "/forecast/cashflow":
        return [(p["net"], p["expenses"], p["unposted_expenses"]) for p in body["periods"]]
    if path == "/forecast/disposable":
        return (body["monthly_income"], body["monthly_expenses"], body["monthly_disposable"])
    if path == "/dashboard/snapshot":
        return {"upcoming": sorted((i["source"], i["source_id"])
                                   for i in body["upcoming_this_month"]),
                "payables": sorted(p["name"] for p in body["payables"])}
    raise AssertionError(path)


def test_filter_by_archived_tag(archive_world):
    w = archive_world
    client, o, trip, t = w["client"], w["o"], w["trip"], w["t"]

    def run():
        return {path: _get(client, o, path, tag=trip, **params)
                for path, params in ARCHIVE_FILTER_ROUTES}

    before = run()
    # Every route matches something for the tag: not what a tag with no records gets.
    for path, params in ARCHIVE_FILTER_ROUTES:
        empty = _get(client, o, path, tag=UNUSED_TAG, **params)
        assert _matches(path, before[path]) != _matches(path, empty), path
    assert _matches("/transactions/", before["/transactions/"])["ids"] == sorted(
        [t["hotel"], t["souvenir"], t["future"]])
    assert _matches("/accounts/", before["/accounts/"])["ids"] == [w["wallet"]]
    assert _matches("/budget-entries/", before["/budget-entries/"])["ids"] == [w["entry"]]
    scheduled = _matches("/transactions/scheduled", before["/transactions/scheduled"])
    assert scheduled["transactions"] == [t["future"]]
    assert scheduled["occurrences"] and all(e == w["entry"] for e, _ in scheduled["occurrences"])
    upcoming = _matches("/budget-entries/upcoming-occurrences",
                        before["/budget-entries/upcoming-occurrences"])
    assert upcoming["occurrences"][0] == (w["entry"], "2027-02-10")

    _archive(client, o, trip)
    after = run()
    for path, _ in ARCHIVE_FILTER_ROUTES:
        assert _matches(path, after[path]) == _matches(path, before[path]), path
        # Only the tags' archived flags differ.
        assert _without_tag_flags(after[path]) == _without_tag_flags(before[path]), path
    hotel = [i for i in after["/transactions/"]["items"] if i["id"] == t["hotel"]][0]
    assert [(x["id"], x["archived"]) for x in hotel["tags"]] == [(trip, True)]


# --- AC7: records refuse adding an archived tag ---------------------------------------------

RECORDS = {
    "account": ("/accounts/", "accounts",
                lambda w, name: {"name": name, "account_type": "checking", "balance": 0},
                {"name": "Edited"}),
    "transaction": ("/transactions/", "transactions",
                    lambda w, name: {"account_id": w["checking"], "amount": 75,
                                     "transaction_type": "debit", "description": name,
                                     "transaction_date": "2027-01-27T00:00:00",
                                     "is_posted": True},
                    {"amount": 11}),
    "entry": ("/budget-entries/", "budget_entries",
              lambda w, name: {"name": name, "entry_type": "expense", "amount": 75,
                               "cadence": "monthly", "next_occurrence": "2027-02-15T00:00:00",
                               "account_id": w["checking"]},
              {"amount": 11}),
}
NAME_COLUMN = {"accounts": "name", "transactions": "description", "budget_entries": "name"}


@pytest.fixture
def refusal_world(archive_world, sw_people):
    """``archive_world`` plus two more of O's temporary tags, archived after records
    took them ("Old trip", "Older trip"), and a stranger's archived tag."""
    w = archive_world
    client, o = w["client"], w["o"]
    s = sw_people("Sam", "Stranger")
    w["s"] = s
    w["old"] = sw_post(client, o, "/tags/", {"name": "Old trip", "kind": "temporary"})["id"]
    w["older"] = sw_post(client, o, "/tags/", {"name": "Older trip", "kind": "temporary"})["id"]
    w["secret"] = sw_post(client, s, "/tags/", {"name": "Zq7Secret", "kind": "temporary"})["id"]
    # An account carrying "Old trip": records on it match it only through the account.
    w["old_wallet"] = sw_post(client, o, "/accounts/", {
        "name": "Old wallet", "account_type": "savings", "balance": 0,
        "tag_ids": [w["old"]]})["id"]
    return w


def _count(db, table, uid, name):
    db.rollback()
    n = db.execute(text(f"SELECT count(*) FROM {table} WHERE user_id = :u "
                        f"AND {NAME_COLUMN[table]} = :n"), {"u": uid, "n": name}).scalar()
    db.rollback()
    return n


@pytest.mark.parametrize("kind", sorted(RECORDS))
def test_archived_tag_refused_on_records(refusal_world, kind):
    w = refusal_world
    client, o, db = w["client"], w["o"], w["db"]
    base, table, body, edit = RECORDS[kind]
    trip, old, older, secret = w["trip"], w["old"], w["older"], w["secret"]

    carrying = sw_post(client, o, base, {**body(w, "Carrying"), "tag_ids": [old, older]})["id"]
    bare = sw_post(client, o, base, {**body(w, "Bare"), "tag_ids": [trip]})["id"]
    via_account = None
    if kind != "account":
        via_account = sw_post(client, o, base, {**body(w, "Via account"),
                                                "account_id": w["old_wallet"]})["id"]
    for tag_id in (old, older):
        _archive(client, o, tag_id)
    _archive(client, w["s"], secret)

    def create(tag_ids):
        return client.post(f"{API}{base}", headers=o["headers"],
                           json={**body(w, "Refused"), "tag_ids": tag_ids})

    def update(record_id, tag_ids):
        return client.put(f"{API}{base}{record_id}", headers=o["headers"],
                          json={**edit, "tag_ids": tag_ids})

    def read(record_id):
        r = client.get(f"{API}{base}{record_id}", headers=o["headers"])
        assert r.status_code == 200, r.text
        return r.json()

    def refused(r, name):
        assert (r.status_code, r.json()) == (400, {"detail": f'Tag "{name}" is archived'})

    # Create: refused, naming the first archived tag submitted; no record is made.
    refused(create([old]), "Old trip")
    refused(create([trip, older, old]), "Older trip")
    assert _count(db, table, o["id"], "Refused") == 0

    # Update adding an archived tag: refused; the record's fields and links stay.
    snapshots = {r: (read(r), _links(db, kind, r)) for r in (bare, carrying, via_account)
                 if r is not None}
    refused(update(bare, [trip, old]), "Old trip")
    refused(update(bare, [older, old]), "Older trip")
    if via_account is not None:
        # Matching "Old trip" through its account does not count as carrying it.
        refused(update(via_account, [old]), "Old trip")
    for r, (got, links) in snapshots.items():
        assert (read(r), _links(db, kind, r)) == (got, links)

    # Another user's archived tag and an unknown id: the same 404, without its name;
    # ownership is checked before archive status.
    for tag_ids in ([secret], [2_000_000_000], [old, secret], [2_000_000_000, old]):
        for r in (create(tag_ids), update(bare, tag_ids)):
            assert (r.status_code, r.json()) == (404, {"detail": "Tag not found"})
            assert "Zq7Secret" not in r.text
    assert _count(db, table, o["id"], "Refused") == 0
    for r, (got, links) in snapshots.items():
        assert (read(r), _links(db, kind, r)) == (got, links)

    # An update of a record already carrying them: kept, then one removed.
    r = update(carrying, [older, trip, old])
    assert r.status_code == 200, r.text
    assert _links(db, kind, carrying) == sorted([trip, old, older])
    assert sorted((t["id"], t["archived"]) for t in r.json()["tags"]) == sorted(
        [(trip, False), (old, True), (older, True)])
    r = update(carrying, [older])
    assert r.status_code == 200, r.text
    assert _links(db, kind, carrying) == [older]
    # Once removed it is no longer on the record, so adding it back is refused.
    refused(update(carrying, [older, old]), "Old trip")
    assert _links(db, kind, carrying) == [older]
    assert update(carrying, []).status_code == 200
    assert _links(db, kind, carrying) == []


def test_make_transaction_repeat_with_archived_tag(refusal_world):
    w = refusal_world
    client, o, db = w["client"], w["o"], w["db"]
    trip, old = w["trip"], w["old"]
    repeat = {"cadence": "monthly", "end_mode": "indefinite"}

    def saved(name):
        return sw_post(client, o, "/transactions/", {
            "account_id": w["checking"], "amount": 549, "transaction_type": "debit",
            "description": name, "transaction_date": "2027-01-27T00:00:00",
            "is_posted": True, "tag_ids": [trip, old]})["id"]

    gym, netflix, spotify = saved("Gym"), saved("Netflix"), saved("Spotify")
    _archive(client, o, old)

    made = sw_post(client, o, f"/transactions/{gym}/repeat", {"repeat": repeat})
    assert _links(db, "transaction", gym) == sorted([trip, old])
    assert _links(db, "entry", made["entry"]["id"]) == [trip]
    assert [(t["id"], t["archived"]) for t in made["entry"]["tags"]] == [(trip, False)]

    # An edit that keeps the archived link keeps it; one that removes it removes it.
    made = sw_post(client, o, f"/transactions/{netflix}/repeat",
                   {"transaction": {"tag_ids": [old, trip]}, "repeat": repeat})
    assert _links(db, "transaction", netflix) == sorted([trip, old])
    assert _links(db, "entry", made["entry"]["id"]) == [trip]
    made = sw_post(client, o, f"/transactions/{spotify}/repeat",
                   {"transaction": {"tag_ids": [trip]}, "repeat": repeat})
    assert _links(db, "transaction", spotify) == [trip]
    assert _links(db, "entry", made["entry"]["id"]) == [trip]


def test_create_repeating_transaction_refuses_archived_tag(refusal_world):
    w = refusal_world
    client, o, db = w["client"], w["o"], w["db"]
    _archive(client, o, w["old"])

    def balance():
        db.rollback()
        value = db.execute(text("SELECT balance FROM accounts WHERE id = :a"),
                           {"a": w["checking"]}).scalar()
        db.rollback()
        return value

    def links():
        db.rollback()
        n = db.execute(text(
            "SELECT (SELECT count(*) FROM transaction_tags WHERE tag_id = :t) + "
            "(SELECT count(*) FROM budget_entry_tags WHERE tag_id = :t)"),
            {"t": w["old"]}).scalar()
        db.rollback()
        return n

    before = (balance(), links())
    r = client.post(f"{API}/transactions/repeating", headers=o["headers"], json={
        "transaction": {"account_id": w["checking"], "amount": 549,
                        "transaction_type": "debit", "description": "Zq7Repeat",
                        "transaction_date": "2027-01-27T00:00:00", "is_posted": True,
                        "tag_ids": [w["trip"], w["old"]]},
        "repeat": {"cadence": "monthly", "end_mode": "indefinite"}})
    assert (r.status_code, r.json()) == (400, {"detail": 'Tag "Old trip" is archived'})
    assert _count(db, "transactions", o["id"], "Zq7Repeat") == 0
    assert _count(db, "budget_entries", o["id"], "Zq7Repeat") == 0
    assert (balance(), links()) == before
