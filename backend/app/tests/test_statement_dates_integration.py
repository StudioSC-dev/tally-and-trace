"""Per-statement close dates (STU-827): the read path and its callers.

A card's month may close on the date the bank printed (``card_statement_close_overrides``,
one row per card and month). Every statement consumer reads the actual closes:
the stored statements, the statement history, card credit, a new installment,
the account payload, and the closing-day change, which is refused while any
close is moved. The rows are inserted directly here; the edit endpoint is
tested on its own. Skips without a database.

Reference: Saturday 2026-12-05, 02:00 UTC (10:00 in Manila). The card closes on
the 2nd with its due 21 days later. July's close moved to Jul 1 and October's
to Oct 3, so the windows are Jun 3-Jul 1, Jul 2-Aug 2, Aug 3-Sep 2, Sep 3-Oct 3,
Oct 4-Nov 2, Nov 3-Dec 2 and the open Dec 3-Jan 2.
"""
from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import text

from app.core.access import viewable_account_ids
from app.core.time import manila_midnight
from app.models.account import Account
from app.models.user import User
from app.services import statements_store
from app.services.statements import computed_due, statement_history
from app.tests.conftest import API, hh_household, hh_tag_share, sw_db_reachable, sw_post, sw_share
from app.tests.test_card_charges_integration import pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

REF = datetime(2026, 12, 5, 2, 0)
GO_BACK = "Go back to the usual dates first"

# (window start, close) of each closed statement, then the open one.
WINDOWS = [
    (date(2026, 6, 3), date(2026, 7, 1)),
    (date(2026, 7, 2), date(2026, 8, 2)),
    (date(2026, 8, 3), date(2026, 9, 2)),
    (date(2026, 9, 3), date(2026, 10, 3)),
    (date(2026, 10, 4), date(2026, 11, 2)),
    (date(2026, 11, 3), date(2026, 12, 2)),
]
OPEN = (date(2026, 12, 3), date(2027, 1, 2))

# A posted charge on each side of every moved close and of the last close.
CHARGES = {
    "2026-06-10": 100, "2026-07-01": 200, "2026-07-02": 400, "2026-10-03": 800,
    "2026-10-04": 1_600, "2026-12-02": 3_200, "2026-12-03": 6_400,
}
TOTALS = {
    date(2026, 7, 1): 300, date(2026, 8, 2): 400, date(2026, 9, 2): 0,
    date(2026, 10, 3): 800, date(2026, 11, 2): 1_600, date(2026, 12, 2): 3_200,
    date(2027, 1, 2): 6_400,
}


# --- helpers ----------------------------------------------------------------------------------

def _account(client, who, name, account_type="checking", balance=0, **extra):
    return sw_post(client, who, "/accounts/", {
        "name": name, "account_type": account_type, "balance": balance, **extra})["id"]


def _card(client, who, name="Card C", **extra):
    return _account(client, who, name, "credit", 0, billing_cycle_start=2,
                    days_until_due_date=21, credit_limit=200_000, **extra)


def _debit(client, who, card, day, amount):
    return sw_post(client, who, "/transactions/", {
        "account_id": card, "transaction_type": "debit", "amount": amount,
        "description": "Purchase", "transaction_date": f"{day}T00:00:00",
        "is_posted": True})["id"]


def _override(db, card, month, close):
    """One moved close, as the edit endpoint stores it: the row, then the card's
    stored statements forgotten in the same transaction."""
    db.execute(text("INSERT INTO card_statement_close_overrides "
                    "(account_id, cycle_month, close_date) VALUES (:a, :m, :c)"),
               {"a": card, "m": month, "c": close})
    statements_store.reset_cards(db, [card])
    db.commit()


def _clear_overrides(db, card):
    db.execute(text("DELETE FROM card_statement_close_overrides WHERE account_id = :a"),
               {"a": card})
    statements_store.reset_cards(db, [card])
    db.commit()


def _owner_overrides(db, card):
    _override(db, card, date(2026, 7, 1), date(2026, 7, 1))
    _override(db, card, date(2026, 10, 1), date(2026, 10, 3))


def _day(db, card):
    db.rollback()
    return db.execute(text("SELECT billing_cycle_start FROM accounts WHERE id = :c"),
                      {"c": card}).scalar()


@pytest.fixture
def world(sw_client, sw_db, sw_people, monkeypatch):
    pin_clock(monkeypatch, REF)
    me = sw_people()
    savings = _account(sw_client, me, "Savings", "savings", balance=100_000)
    card = _card(sw_client, me, payment_account_id=savings)
    return {"client": sw_client, "db": sw_db, "me": me, "savings": savings, "card": card,
            "people": sw_people}


# --- the read path ----------------------------------------------------------------------------

def test_override_windows_read_path(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    _owner_overrides(db, card)
    for day, amount in CHARGES.items():
        _debit(client, me, card, day, amount)

    # The statement history (computed fresh from the rows).
    db.rollback()
    owner = db.get(User, me["id"])
    history = statement_history(db, db.get(Account, card), manila_midnight(),
                                viewable_account_ids(db, owner))
    assert [s["close"].date() for s in history] == [close for _, close in WINDOWS + [OPEN]]
    assert {s["close"].date(): s["balance"] for s in history} == TOTALS
    # Each charge is on the statement whose window holds its day.
    for s, (start, close) in zip(history, WINDOWS + [OPEN]):
        days = [line["date"].date() if isinstance(line["date"], datetime) else line["date"]
                for line in s["lines"]]
        assert all(start <= d <= close for d in days), (close, days)
        assert sorted(d.isoformat() for d in days) == sorted(
            d for d in CHARGES if start <= date.fromisoformat(d) <= close)
    for s in history:
        assert s["computed_due"].date() == computed_due(s["close"].date(), 21)
    db.rollback()

    # The stored statements (GET /cards/{id}/statements), rebuilt after the reset.
    r = client.get(f"{API}/cards/{card}/statements", headers=me["headers"])
    assert r.status_code == 200, r.text
    listed = r.json()["statements"]
    assert [(date.fromisoformat(s["window_start"]) + timedelta(days=1),
             date.fromisoformat(s["close_date"])) for s in listed] == WINDOWS + [OPEN]
    assert {date.fromisoformat(s["close_date"]): float(s["balance"]) for s in listed} == TOTALS
    assert [s["computed_due_date"] for s in listed] == [
        computed_due(close, 21).isoformat() for _, close in WINDOWS + [OPEN]]

    # Card credit: closed statements keyed by their actual close, and the open cycle.
    r = client.get(f"{API}/cards/{card}/credit", headers=me["headers"])
    assert r.status_code == 200, r.text
    credit = r.json()
    closes = [s["close_date"] for s in credit["statements"]]
    assert {"2026-07-01", "2026-10-03", "2026-12-02"} <= set(closes)
    assert set(closes) <= {close.isoformat() for _, close in WINDOWS}
    assert credit["open_cycle"]["close_date"] == "2027-01-02"
    for s in credit["statements"]:
        assert s["computed_due_date"] == computed_due(
            date.fromisoformat(s["close_date"]), 21).isoformat()

    # The store, rebuilt under the moved closes, matches a fresh computation.
    db.rollback()
    got = statements_store.verify_card(db, db.get(Account, card),
                                       viewable_account_ids(db, db.get(User, me["id"])),
                                       date(2026, 12, 5))
    db.rollback()
    assert got["materialized"] and got["rows_equal"] and got["summaries_equal"], got


# --- a new installment ------------------------------------------------------------------------

def test_new_installment_stores_usual_close(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    # January's close moved later, to Jan 4: Jan 3 is on January's statement.
    _override(db, card, date(2027, 1, 1), date(2027, 1, 4))
    r = client.post(f"{API}/budget-entries/", json={
        "name": "Laptop plan", "entry_type": "expense", "amount": 1_000, "cadence": "monthly",
        "next_occurrence": "2027-01-03T00:00:00", "account_id": card,
        "end_mode": "after_occurrences", "max_occurrences": 3}, headers=me["headers"])
    assert r.status_code == 201, r.text
    entry = r.json()
    # Stored on January's usual close (its nominal date), anchored on the close day.
    assert (entry["next_occurrence"][:10], entry["anchor_day"]) == ("2027-01-02", 2)

    r = client.get(f"{API}/budget-entries/{entry['id']}/occurrences",
                   params={"include": "2027-01-02"}, headers=me["headers"])
    assert r.status_code == 200, r.text
    occurrences = {o["occurrence_date"]: o["effective_date"] for o in r.json()["occurrences"]}
    # Effective on the actual close.
    assert occurrences["2027-01-02"] == "2027-01-04"

    # Without the override the same day is past January's close: February's.
    _clear_overrides(db, card)
    r = client.post(f"{API}/budget-entries/", json={
        "name": "Phone plan", "entry_type": "expense", "amount": 1_000, "cadence": "monthly",
        "next_occurrence": "2027-01-03T00:00:00", "account_id": card,
        "end_mode": "after_occurrences", "max_occurrences": 3}, headers=me["headers"])
    assert r.status_code == 201, r.text
    assert r.json()["next_occurrence"][:10] == "2027-02-02"


# --- the account payload ----------------------------------------------------------------------

def _payload(client, who, account_id):
    r = client.get(f"{API}/accounts/{account_id}", headers=who["headers"])
    assert r.status_code == 200, r.text
    listed = client.get(f"{API}/accounts/", params={"limit": 1000}, headers=who["headers"])
    assert listed.status_code == 200, listed.text
    (row,) = [a for a in listed.json()["items"] if a["id"] == account_id]
    return r.json(), row


def test_account_payload_statement_closes(world):
    client, db, me, card, savings = (world["client"], world["db"], world["me"], world["card"],
                                     world["savings"])
    expected = [{"month": "2026-07", "close": "2026-07-01"},
                {"month": "2026-10", "close": "2026-10-03"}]
    plain = _card(client, me, "Card without moves")
    shared = _card(client, me, "Card shared", tag_ids=[hh_household(db, me)])
    _owner_overrides(db, card)
    _owner_overrides(db, shared)

    for detail, row in (_payload(client, me, card),):
        assert detail["statement_closes"] == expected
        assert row["statement_closes"] == expected
    for detail, row in (_payload(client, me, plain),):
        assert detail["statement_closes"] == [] and row["statement_closes"] == []
    for detail, row in (_payload(client, me, savings),):
        assert detail.get("statement_closes") is None and row.get("statement_closes") is None

    # Every direct role sees them; a tag viewer does not.
    viewer, editor, admin, tagged = (world["people"](n, "X") for n in ("Vi", "Ed", "Ad", "Tag"))
    sw_share(db, shared, viewer["id"], "viewer", me["id"])
    sw_share(db, shared, editor["id"], "editor", me["id"])
    sw_share(db, shared, admin["id"], "admin", me["id"])
    for who in (me, viewer, editor, admin):
        detail, row = _payload(client, who, shared)
        assert detail["statement_closes"] == expected, who
        assert row["statement_closes"] == expected, who
    hh_tag_share(db, me, tagged)
    detail, row = _payload(client, tagged, shared)
    assert "statement_closes" not in detail and "statement_closes" not in row


# --- the closing-day change -------------------------------------------------------------------

def test_closing_day_change_refused_with_overrides(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    _debit(client, me, card, "2026-11-10", 500)
    _owner_overrides(db, card)
    months = ("July 2026", "October 2026")

    def assert_refusal(message):
        for month in months:
            assert month in message, message
        assert GO_BACK in message, message

    # POST /cards/{id}/closing-day, dry run and apply.
    for body in ({"close_day": 5}, {"close_day": 5, "dry_run": False}):
        r = client.post(f"{API}/cards/{card}/closing-day", json=body, headers=me["headers"])
        assert r.status_code == 409, r.text
        report = r.json()
        assert report["refused"] is True and report["changed"] is False
        assert_refusal(" ".join(report["reasons"]))
        assert _day(db, card) == 2

    # PUT /accounts/{id} with a new close day.
    r = client.put(f"{API}/accounts/{card}", json={"billing_cycle_start": 5},
                   headers=me["headers"])
    assert r.status_code == 409, r.text
    assert_refusal(r.json()["detail"])
    assert _day(db, card) == 2
    # Both closes are still moved.
    db.rollback()
    assert db.execute(text("SELECT close_date FROM card_statement_close_overrides "
                           "WHERE account_id = :c ORDER BY cycle_month"),
                      {"c": card}).scalars().all() == [date(2026, 7, 1), date(2026, 10, 3)]
    db.rollback()

    # Back on the usual dates, the same change is no longer refused for them.
    _clear_overrides(db, card)
    r = client.post(f"{API}/cards/{card}/closing-day", json={"close_day": 5},
                    headers=me["headers"])
    assert r.status_code == 200, r.text
    assert not any(GO_BACK in x for x in r.json()["reasons"])
    r = client.put(f"{API}/accounts/{card}", json={"billing_cycle_start": 5},
                   headers=me["headers"])
    assert r.status_code == 200, r.text
    assert _day(db, card) == 5
