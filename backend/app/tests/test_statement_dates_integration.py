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
import uuid
from datetime import date, datetime, time, timedelta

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
from app.tests.test_installment_redate import AMOUNT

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


def test_new_installment_auto_posts_from_its_actual_close(world, monkeypatch):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    # Saturday Oct 3: October usually closes on Oct 2 but closes on Oct 5 this time,
    # so Oct 3 is on October's statement, still open.
    pin_clock(monkeypatch, datetime(2026, 10, 3, 2, 0))
    _override(db, card, date(2026, 10, 1), date(2026, 10, 5))
    r = client.post(f"{API}/budget-entries/", json={
        "name": "Laptop plan", "entry_type": "expense", "amount": 1_000, "cadence": "monthly",
        "next_occurrence": "2026-10-03T00:00:00", "account_id": card,
        "end_mode": "after_occurrences", "max_occurrences": 3}, headers=me["headers"])
    assert r.status_code == 201, r.text
    entry = r.json()
    # Stored on the usual close, Oct 2 (before today), yet charged on Oct 5: not
    # backdated, so it starts reviewed and auto-posting.
    assert entry["next_occurrence"][:10] == "2026-10-02"
    db.rollback()
    row = db.execute(text("SELECT auto_post_enabled, installment_reviewed_at FROM "
                          "budget_entries WHERE id = :e"), {"e": entry["id"]}).one()
    db.rollback()
    assert row.auto_post_enabled is True and row.installment_reviewed_at is not None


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

    # A card with only a legacy due day (the 23rd, 21 days after a derived close
    # on the 2nd) gets the same refusal, not the legacy one.
    legacy = _card(client, me, "Card legacy")
    db.execute(text("UPDATE accounts SET billing_cycle_start = NULL, due_date = 23 "
                    "WHERE id = :c"), {"c": legacy})
    db.commit()
    _owner_overrides(db, legacy)
    for body in ({"close_day": 5}, {"close_day": 5, "dry_run": False}):
        r = client.post(f"{API}/cards/{legacy}/closing-day", json=body, headers=me["headers"])
        assert r.status_code == 409, r.text
        reasons = " ".join(r.json()["reasons"])
        assert_refusal(reasons)
        assert "legacy due day" not in reasons, reasons
        assert _day(db, legacy) is None


# --- the edit endpoint (POST /cards/{id}/statements/{close}/dates) ------------------------------

TODAY = date(2026, 12, 5)


def _dates(world, close, body, *, who=None, key=None, card=None):
    headers = dict((who or world["me"])["headers"])
    if key is not None:
        headers["Idempotency-Key"] = key
    return world["client"].post(
        f"{API}/cards/{card or world['card']}/statements/{close}/dates", json=body,
        headers=headers)


def _save(world, close, body, status=200, **kw):
    r = _dates(world, close, {**body, "dry_run": False}, **kw)
    assert r.status_code == status, r.text
    return r.json()


def _closes(db, card):
    db.rollback()
    rows = db.execute(text("SELECT cycle_month, close_date FROM card_statement_close_overrides "
                           "WHERE account_id = :c ORDER BY cycle_month"), {"c": card}).all()
    db.rollback()
    return {(m.year, m.month): c for m, c in rows}


def _tables(db, card):
    """Every stored row an edit may write, read straight from the tables."""
    db.rollback()
    queries = {
        "card": "SELECT * FROM accounts WHERE id = :c",
        "closes": "SELECT * FROM card_statement_close_overrides WHERE account_id = :c ORDER BY id",
        "rows": "SELECT * FROM transactions WHERE account_id = :c OR transfer_to_account_id = :c "
                "ORDER BY id",
        "dues": "SELECT * FROM card_statement_due_overrides WHERE account_id = :c ORDER BY id",
        "minimums": "SELECT * FROM card_statement_minimums WHERE account_id = :c ORDER BY id",
        "reconciled": "SELECT * FROM statement_reconciliations WHERE card_id = :c ORDER BY id",
        "statements": "SELECT * FROM card_statements WHERE card_id = :c ORDER BY close",
        "state": "SELECT * FROM card_statement_state WHERE card_id = :c",
        "forced": "SELECT p.* FROM payment_date_overrides p JOIN budget_entries e "
                  "ON e.id = p.budget_entry_id WHERE e.account_id = :c ORDER BY p.id",
        "entries": "SELECT * FROM budget_entries WHERE account_id = :c ORDER BY id",
    }
    out = {name: [tuple(r) for r in db.execute(text(sql), {"c": card})]
           for name, sql in queries.items()}
    db.rollback()
    return out


def _listed(world, card=None):
    r = world["client"].get(f"{API}/cards/{card or world['card']}/statements",
                            headers=world["me"]["headers"])
    assert r.status_code == 200, r.text
    return r.json()["statements"]


def _windows(world, card=None):
    return {date.fromisoformat(s["close_date"]): (
        date.fromisoformat(s["window_start"]) + timedelta(days=1), float(s["balance"]))
        for s in _listed(world, card)}


def _verify(db, card, who):
    db.rollback()
    got = statements_store.verify_card(db, db.get(Account, card),
                                       viewable_account_ids(db, db.get(User, who["id"])), TODAY)
    db.rollback()
    return got


def _txn_dates(db, ids):
    db.rollback()
    out = {r.id: (r.transaction_date.date(),
                  r.occurrence_date.date() if r.occurrence_date else None)
           for r in db.execute(text("SELECT id, transaction_date, occurrence_date FROM "
                                    "transactions WHERE id = ANY(:i)"), {"i": list(ids)})}
    db.rollback()
    return out


def _installment(db, me, card, next_day, *, payments=6, reviewed=False):
    """A card installment charged on the close (anchored on the close day)."""
    from app.tests.test_installment_redate import _entry
    return _entry(db, me, card, next_day, payments=payments, reviewed=reviewed)


def _row(db, me, card, day, *, entry=None, posting=None):
    from app.tests.test_installment_redate import _txn
    txn = _txn(db, me, card, day, entry=entry)
    if posting is not None:
        db.execute(text("UPDATE transactions SET posting_date = :p WHERE id = :t"),
                   {"p": posting, "t": txn})
        db.commit()
    return txn


def _put(world, path, body):
    r = world["client"].put(f"{API}{path}", json=body, headers=world["me"]["headers"])
    assert r.status_code == 200, r.text


def _reconcile(db, card, close, line_balance=0, line_count=0):
    db.execute(text("INSERT INTO statement_reconciliations (card_id, statement_close, total_due, "
                    "line_balance, line_count) VALUES (:c, :s, :b, :b, :n)"),
               {"c": card, "s": close, "b": line_balance, "n": line_count})
    db.commit()


def _pay(world, amount, day):
    sw_post(world["client"], world["me"], f"/cards/{world['card']}/payments", {
        "from_account_id": world["savings"], "amount": amount, "payment_date": day})


# --- AC1: the owner's history -----------------------------------------------------------------

def test_owner_history_jul2_oct4_dec3_windows_rows_totals_dues(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    ids = {day: _debit(client, me, card, day, amount) for day, amount in CHARGES.items()}

    # The Jul statement started Jul 2: the June statement closed on Jul 1.
    report = _save(world, "2026-08-02", {"start": "2026-07-02"})
    assert (report["changed"], report["refused"], report["reasons"]) == (True, False, [])
    assert (report["close_date_before"], report["close_date_after"], report["period_start"],
            report["usual_start"], report["usual_close"]) == (
        "2026-08-02", "2026-08-02", "2026-07-02", "2026-07-03", "2026-08-02")
    assert [(m["transaction_id"], m["from_close"], m["to_close"])
            for m in report["moved_rows"]] == [(ids["2026-07-02"], "2026-07-02", "2026-08-02")]
    # The Oct statement started Oct 4: the Sep statement closed on Oct 3.
    report = _save(world, "2026-11-02", {"start": "2026-10-04"})
    assert [(m["transaction_id"], m["from_close"], m["to_close"])
            for m in report["moved_rows"]] == [(ids["2026-10-03"], "2026-11-02", "2026-10-03")]
    assert _closes(db, card) == {(2026, 7): date(2026, 7, 1), (2026, 10): date(2026, 10, 3)}

    # The Dec statement starts on Dec 3; today is Dec 5. The windows and totals:
    windows = _windows(world)
    assert sorted(windows) == [close for _, close in WINDOWS + [OPEN]]
    assert {close: start for close, (start, _) in windows.items()} == dict(
        (close, start) for start, close in WINDOWS + [OPEN])
    assert {close: total for close, (_, total) in windows.items()} == TOTALS
    # Each row is on the statement whose window holds its day.
    for start, close in WINDOWS:
        r = client.get(f"{API}/cards/{card}/statements/{close}", headers=me["headers"])
        assert r.status_code == 200, r.text
        assert sorted(line["transaction_id"] for line in r.json()["lines"]) == sorted(
            ids[d] for d in CHARGES if start <= date.fromisoformat(d) <= close), close
    # The dues are counted from the real close.
    for s in _listed(world):
        assert s["computed_due_date"] == computed_due(
            date.fromisoformat(s["close_date"]), 21).isoformat()
        assert s["due_date"] == s["computed_due_date"]
    # Card credit carries each statement's period and where its dates come from.
    r = client.get(f"{API}/cards/{card}/credit", headers=me["headers"])
    assert r.status_code == 200, r.text
    credit = r.json()
    by_close = {s["close_date"]: s for s in credit["statements"]}
    assert {k: by_close["2026-10-03"][k] for k in (
        "period_start", "usual_start", "usual_close", "close_overridden",
        "start_overridden")} == {"period_start": "2026-09-03", "usual_start": "2026-09-03",
                                 "usual_close": "2026-10-02", "close_overridden": True,
                                 "start_overridden": False}
    assert (by_close["2026-11-02"]["period_start"], by_close["2026-11-02"]["start_overridden"],
            by_close["2026-11-02"]["close_overridden"]) == ("2026-10-04", True, False)
    assert (by_close["2026-12-02"]["period_start"], by_close["2026-12-02"]["start_overridden"]) == (
        "2026-11-03", False)
    assert {k: credit["open_cycle"][k] for k in (
        "close_date", "period_start", "usual_start", "usual_close", "close_overridden",
        "start_overridden")} == {"close_date": "2027-01-02", "period_start": "2026-12-03",
                                 "usual_start": "2026-12-03", "usual_close": "2027-01-02",
                                 "close_overridden": False, "start_overridden": False}
    assert credit["open_cycle"]["computed_due_date"] == computed_due(
        date(2027, 1, 2), 21).isoformat()
    assert _verify(db, card, me)["rows_equal"]


# --- AC3: the 7-day and same-month limits ----------------------------------------------------

def test_close_exactly_seven_days_accepted(world):
    db, card = world["db"], world["card"]
    # Sep closes on its usual Sep 2; Sep 9 is exactly 7 days later and before today.
    report = _save(world, "2026-09-02", {"close": "2026-09-09"})
    assert report["close_date_after"] == "2026-09-09"
    # A start of Oct 10 puts October's close on Oct 9, exactly 7 days after Oct 2.
    report = _save(world, "2026-11-02", {"start": "2026-10-10"})
    assert report["period_start"] == "2026-10-10"
    assert _closes(db, card) == {(2026, 9): date(2026, 9, 9), (2026, 10): date(2026, 10, 9)}


def _refused_422(world, close, body, words):
    before = _tables(world["db"], world["card"])
    for dry_run in (True, False):
        r = _dates(world, close, {**body, "dry_run": dry_run})
        assert r.status_code == 422, r.text
        assert words in r.json()["detail"], r.text
    assert _tables(world["db"], world["card"]) == before


def test_close_outside_seven_days_refused(world):
    _debit(world["client"], world["me"], world["card"], "2026-09-05", 100)
    _refused_422(world, "2026-09-02", {"close": "2026-09-10"}, "within 7 days")
    _refused_422(world, "2026-11-02", {"start": "2026-10-11"}, "within 7 days")


def test_close_in_other_month_refused(world):
    # Aug 31 is 2 days before Sep 2, but in another month.
    _refused_422(world, "2026-09-02", {"close": "2026-08-31"}, "its own month")


def test_start_edit_rejects_invalid_previous_close(world):
    # A start of Sep 1 means the Sep statement closes on Aug 31: another month.
    _refused_422(world, "2026-10-02", {"start": "2026-09-01"}, "previous statement closes on")
    _refused_422(world, "2026-10-02", {"start": "2026-09-01"}, "its own month")
    # A start of Sep 11 means Sep 10: in September, but 8 days from Sep 2.
    _refused_422(world, "2026-10-02", {"start": "2026-09-11"}, "within 7 days")
    # Both boundaries in one edit: the valid close is not written either.
    _refused_422(world, "2026-10-02", {"start": "2026-09-11", "close": "2026-10-03"},
                 "within 7 days")


# --- AC4: closes and today -------------------------------------------------------------------

def test_closed_statement_close_must_stay_past(world):
    # The Dec 2 statement is closed; today (Dec 5) or later would reopen it.
    _refused_422(world, "2026-12-02", {"close": "2026-12-05"}, "stay before today")
    _refused_422(world, "2026-12-02", {"close": "2026-12-08"}, "stay before today")
    # The open statement's start moves the Dec 2 close: it must stay before today too.
    _refused_422(world, "2027-01-02", {"start": "2026-12-06"}, "stay before today")
    report = _save(world, "2026-12-02", {"close": "2026-12-04"})
    assert report["close_date_after"] == "2026-12-04"


def _card_on_the_10th(world):
    return _account(world["client"], world["me"], "Card ten", "credit", 0, billing_cycle_start=10,
                    days_until_due_date=21, credit_limit=200_000)


def test_open_statement_close_cannot_move_before_today(world):
    card = _card_on_the_10th(world)  # open statement Nov 11 - Dec 10
    before = _tables(world["db"], card)
    for dry_run in (True, False):
        r = _dates(world, "2026-12-10", {"close": "2026-12-04", "dry_run": dry_run}, card=card)
        assert r.status_code == 422, r.text
        assert "cannot close before today" in r.json()["detail"]
    assert _tables(world["db"], card) == before


def test_open_statement_close_can_move_to_today(world):
    client, me = world["client"], world["me"]
    card = _card_on_the_10th(world)
    report = _save(world, "2026-12-10", {"close": "2026-12-05"}, card=card)
    assert report["close_date_after"] == "2026-12-05"
    assert _closes(world["db"], card) == {(2026, 12): date(2026, 12, 5)}
    r = client.get(f"{API}/cards/{card}/credit", headers=me["headers"])
    assert r.json()["open_cycle"]["close_date"] == "2026-12-05"
    assert r.json()["open_cycle"]["close_overridden"] is True


# --- AC5: start and close edits --------------------------------------------------------------

def test_start_edit_moves_previous_close_and_previews_rows(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    on_close = _debit(client, me, card, "2026-10-03", 800)
    _debit(client, me, card, "2026-10-04", 1_600)
    before = _tables(db, card)

    r = _dates(world, "2026-11-02", {"start": "2026-10-04"})
    assert r.status_code == 200, r.text
    preview = r.json()
    assert (preview["dry_run"], preview["changed"], preview["refused"]) == (True, True, False)
    assert [(s["close_before"], s["close_after"], s["period_start_before"],
             s["period_start_after"], s["total_before"], s["total_after"],
             s["line_count_before"], s["line_count_after"]) for s in preview["statements"]] == [
        ("2026-10-02", "2026-10-03", "2026-09-03", "2026-09-03", 0, 800, 0, 1),
        ("2026-11-02", "2026-11-02", "2026-10-03", "2026-10-04", 2_400, 1_600, 2, 1)]
    (moved,) = preview["moved_rows"]
    assert moved == {"transaction_id": on_close, "day": "2026-10-03", "description": "Purchase",
                     "amount": 800, "original_amount": None, "original_currency": None,
                     "from_close": "2026-11-02", "to_close": "2026-10-03"}
    assert _tables(db, card) == before

    saved = _save(world, "2026-11-02", {"start": "2026-10-04"})
    assert {k: v for k, v in saved.items() if k != "dry_run"} == {
        k: v for k, v in preview.items() if k != "dry_run"}
    assert _closes(db, card) == {(2026, 10): date(2026, 10, 3)}


def test_close_only_edit_preserves_start(world):
    db, card = world["db"], world["card"]
    _save(world, "2026-11-02", {"start": "2026-10-04"})
    report = _save(world, "2026-11-02", {"close": "2026-11-04"})
    assert (report["period_start"], report["close_date_after"]) == ("2026-10-04", "2026-11-04")
    assert [(s["close_before"], s["close_after"]) for s in report["statements"]] == [
        ("2026-11-02", "2026-11-04"), ("2026-12-02", "2026-12-02")]
    assert _closes(db, card) == {(2026, 10): date(2026, 10, 3), (2026, 11): date(2026, 11, 4)}


def test_null_restores_only_the_selected_boundary(world):
    db, card = world["db"], world["card"]
    _save(world, "2026-11-02", {"start": "2026-10-04", "close": "2026-11-04"})
    report = _save(world, "2026-11-04", {"close": None})
    assert (report["period_start"], report["close_date_after"]) == ("2026-10-04", "2026-11-02")
    assert _closes(db, card) == {(2026, 10): date(2026, 10, 3)}
    _save(world, "2026-11-04", {"close": "2026-11-04"}, status=404)
    report = _save(world, "2026-11-02", {"start": None})
    assert (report["period_start"], report["close_date_after"]) == ("2026-10-03", "2026-11-02")
    assert _closes(db, card) == {}


def test_two_boundary_edit_previews_and_saves_atomically(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    oct3 = _debit(client, me, card, "2026-10-03", 800)
    nov3 = _debit(client, me, card, "2026-11-03", 1_600)
    _debit(client, me, card, "2026-11-05", 3_200)
    body = {"start": "2026-10-04", "close": "2026-11-04"}
    before = _tables(db, card)

    r = _dates(world, "2026-11-02", body)
    assert r.status_code == 200, r.text
    preview = r.json()
    assert [(s["close_before"], s["close_after"], s["total_before"], s["total_after"])
            for s in preview["statements"]] == [
        ("2026-10-02", "2026-10-03", 0, 800), ("2026-11-02", "2026-11-04", 800, 1_600),
        ("2026-12-02", "2026-12-02", 4_800, 3_200)]
    assert sorted((m["transaction_id"], m["from_close"], m["to_close"])
                  for m in preview["moved_rows"]) == sorted([
        (oct3, "2026-11-02", "2026-10-03"), (nov3, "2026-12-02", "2026-11-04")])
    assert _tables(db, card) == before

    saved = _save(world, "2026-11-02", body)
    assert saved["statements"] == preview["statements"]
    assert _closes(db, card) == {(2026, 10): date(2026, 10, 3), (2026, 11): date(2026, 11, 4)}
    windows = _windows(world)
    assert windows[date(2026, 10, 3)][1] == 800 and windows[date(2026, 11, 4)][1] == 1_600


# --- AC6: dry run, idempotency and the path close --------------------------------------------

def test_dry_run_writes_nothing(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    _debit(client, me, card, "2026-10-03", 800)
    entry = _installment(db, me, card, date(2026, 12, 2))
    _row(db, me, card, date(2026, 10, 2), entry=entry)
    _put(world, f"/cards/{card}/statements/2026-10-02/due-date", {"due_date": "2026-10-26"})
    _put(world, f"/cards/{card}/statements/2026-10-02/minimum-due", {"amount": 50})
    _reconcile(db, card, date(2026, 10, 2))
    _listed(world)  # the store is materialised
    before = _tables(db, card)
    keys = db.execute(text("SELECT count(*) FROM idempotency_keys")).scalar()
    db.rollback()

    for key in (None, str(uuid.uuid4())):
        r = _dates(world, "2026-10-02", {"close": "2026-10-05", "dry_run": True}, key=key)
        assert r.status_code == 200, r.text
        report = r.json()
        assert report["changed"] is True and report["dry_run"] is True
        assert report["rekeyed"] == {"due": 1, "minimum": 1, "reconciliation": 1}
        assert len(report["redated_installment_rows"]) == 1
        assert _tables(db, card) == before
    assert db.execute(text("SELECT count(*) FROM idempotency_keys")).scalar() == keys
    db.rollback()


def test_statement_dates_save_retry_is_idempotent(world):
    db, card = world["db"], world["card"]
    _debit(world["client"], world["me"], card, "2026-11-03", 400)
    key = str(uuid.uuid4())
    body = {"close": "2026-11-04", "dry_run": False}
    first = _dates(world, "2026-11-02", body, key=key)
    assert first.status_code == 200, first.text
    written = _tables(db, card)
    # The close has moved: the original path names no statement now, but the
    # identical retry replays the original answer and writes nothing.
    again = _dates(world, "2026-11-02", body, key=key)
    assert (again.status_code, again.json()) == (200, first.json())
    assert _tables(db, card) == written
    assert _closes(db, card) == {(2026, 11): date(2026, 11, 4)}


def test_dates_requires_current_effective_close(world):
    db, card = world["db"], world["card"]
    before = _tables(db, card)
    # Not a close, a future statement past the open one, and not a date.
    for close in ("2026-11-03", "2027-02-02", "2026-13-02", "soon"):
        for dry_run in (True, False):
            r = _dates(world, close, {"close": None, "dry_run": dry_run})
            assert r.status_code == 404, (close, r.text)
    assert _tables(db, card) == before
    key = str(uuid.uuid4())
    first = _dates(world, "2026-11-02", {"close": "2026-11-04", "dry_run": False}, key=key)
    assert first.status_code == 200, first.text
    written = _tables(db, card)
    # Moved: Nov 2 is no longer the statement's close.
    r = _dates(world, "2026-11-02", {"close": "2026-11-05", "dry_run": False})
    assert r.status_code == 404, r.text
    assert _tables(db, card) == written
    # The identical retry, original path and key, still answers as the first time.
    again = _dates(world, "2026-11-02", {"close": "2026-11-04", "dry_run": False}, key=key)
    assert (again.status_code, again.json()) == (200, first.json())
    assert _tables(db, card) == written


def test_start_out_of_range_is_422(world):
    db, card = world["db"], world["card"]
    before = _tables(db, card)
    for dry_run in (True, False):
        r = _dates(world, "2026-11-02", {"start": "0001-01-01", "dry_run": dry_run})
        assert r.status_code == 422, r.text
        assert r.json()["detail"] == "A start of Jan 1, 1 is out of range"
        # A path at the calendar's end names no statement either.
        r = _dates(world, "9999-12-31", {"close": None, "dry_run": dry_run})
        assert r.status_code == 404, r.text
    assert _tables(db, card) == before


def test_preview_lists_moved_unconverted_rows(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    # A pending charge in yen, which has no stored rate, dated Jan 3: on the
    # statement closing Feb 2 until the open statement's close moves to Jan 4.
    txn = sw_post(client, me, "/transactions/", {
        "account_id": card, "transaction_type": "debit", "amount": 1_000,
        "description": "Foreign shop", "transaction_date": "2027-01-03T00:00:00",
        "is_posted": False, "currency": "PHP", "projected_amount": 1_000,
        "projected_currency": "JPY"})["id"]
    before = _tables(db, card)

    r = _dates(world, "2027-01-02", {"close": "2027-01-04"})
    assert r.status_code == 200, r.text
    report = r.json()
    assert report["moved_rows"] == [{
        "transaction_id": txn, "day": "2027-01-03", "description": "Foreign shop",
        "amount": None, "original_amount": 1000.0, "original_currency": "JPY",
        "from_close": "2027-02-02", "to_close": "2027-01-04"}]
    # Out of each total and line count, as on the statement.
    assert [(s["close_before"], s["total_before"], s["total_after"], s["line_count_before"],
             s["line_count_after"]) for s in report["statements"]] == [
        ("2027-01-02", 0, 0, 0, 0), ("2027-02-02", 0, 0, 0, 0)]
    assert _tables(db, card) == before


# --- AC7: reconciled or paid statements need acknowledgement ----------------------------------

@pytest.mark.parametrize("state", ["reconciled", "paid"])
@pytest.mark.parametrize("shift", [True, False], ids=["rows-move", "rows-stay"])
def test_history_shift_acknowledgement(world, state, shift):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    _debit(client, me, card, "2026-09-02", 500)
    if state == "paid":
        _pay(world, 500, "2026-09-20")
    else:
        _reconcile(db, card, date(2026, 9, 2), 500, 1)
    # Sep 1 moves the Sep 2 charge to the Oct statement; Sep 9 moves nothing.
    body = {"close": "2026-09-01"} if shift else {"close": "2026-09-09"}
    new_close = date(2026, 9, 1) if shift else date(2026, 9, 9)
    before = _tables(db, card)

    r = _dates(world, "2026-09-02", body)
    assert r.status_code == 200, r.text
    preview = r.json()
    assert preview["needs_acknowledgement"] is shift
    sep = preview["statements"][0]
    assert sep["close_before"] == "2026-09-02"
    assert (sep["reconciled"], sep["paid"]) == (state == "reconciled", state == "paid")
    assert sep["needs_acknowledgement"] is shift
    assert _tables(db, card) == before

    r = _dates(world, "2026-09-02", {**body, "dry_run": False})
    if shift:
        assert r.status_code == 409, r.text
        refused = r.json()
        assert refused["refused"] is True and refused["changed"] is False
        assert refused["statements"] == preview["statements"]
        assert any("reconciled or paid" in x for x in refused["reasons"])
        assert _tables(db, card) == before
        r = _dates(world, "2026-09-02", {**body, "dry_run": False,
                                         "accept_history_shift": True})
    assert r.status_code == 200, r.text
    assert r.json()["changed"] is True
    assert r.json()["history_shift_accepted"] is shift
    assert _closes(db, card) == {(2026, 9): new_close}
    if state == "reconciled":
        db.rollback()
        assert db.execute(text("SELECT statement_close FROM statement_reconciliations "
                               "WHERE card_id = :c"), {"c": card}).scalars().all() == [new_close]
        db.rollback()


# --- AC8: printed due, minimum and reconciliation ---------------------------------------------

def test_dependents_follow_moved_close(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    _debit(client, me, card, "2026-09-10", 100)
    _put(world, f"/cards/{card}/statements/2026-10-02/due-date", {"due_date": "2026-10-26"})
    _put(world, f"/cards/{card}/statements/2026-10-02/minimum-due", {"amount": 50})
    _reconcile(db, card, date(2026, 10, 2), 100, 1)
    report = _save(world, "2026-11-02", {"start": "2026-10-04"})
    assert report["rekeyed"] == {"due": 1, "minimum": 1, "reconciliation": 1}
    db.rollback()
    for table, key in (("card_statement_due_overrides", "account_id"),
                       ("card_statement_minimums", "account_id"),
                       ("statement_reconciliations", "card_id")):
        assert db.execute(text(f"SELECT statement_close FROM {table} WHERE {key} = :c"),
                          {"c": card}).scalars().all() == [date(2026, 10, 3)], table
    db.rollback()
    r = client.get(f"{API}/cards/{card}/statements", headers=me["headers"])
    by_close = {s["close_date"]: s for s in r.json()["statements"]}
    oct3 = by_close["2026-10-03"]
    assert (oct3["due_date"], oct3["due_overridden"], oct3["reconciled"]) == (
        "2026-10-26", True, True)
    assert oct3["computed_due_date"] == computed_due(date(2026, 10, 3), 21).isoformat()
    r = client.get(f"{API}/cards/{card}/credit", headers=me["headers"])
    (oct3,) = [s for s in r.json()["statements"] if s["close_date"] == "2026-10-03"]
    assert oct3["minimum_due"]["amount"] == 50


def test_due_order_conflict_leaves_save_unapplied(world):
    db, card = world["db"], world["card"]
    # Aug's printed due Sep 22 is just before Sep's computed due (Sep 2 + 21 = Sep 23).
    _put(world, f"/cards/{card}/statements/2026-08-02/due-date", {"due_date": "2026-09-22"})
    before = _tables(db, card)
    # Sep closing on Sep 1 would be due on Sep 22: on Aug's printed due. Both
    # boundaries of the Oct statement stay as they are.
    for dry_run in (True, False):
        r = _dates(world, "2026-10-02", {"start": "2026-09-02", "close": "2026-10-03",
                                         "dry_run": dry_run})
        assert r.status_code == 409, r.text
        report = r.json()
        assert report["refused"] is True and report["changed"] is False
        assert any("out of order" in x for x in report["reasons"]), r.text
    assert _tables(db, card) == before
    # A printed due not after the new close is refused the same way.
    _put(world, f"/cards/{card}/statements/2026-11-02/due-date", {"due_date": "2026-11-05"})
    before = _tables(db, card)
    for dry_run in (True, False):
        r = _dates(world, "2026-11-02", {"start": "2026-10-04", "close": "2026-11-06",
                                         "dry_run": dry_run})
        assert r.status_code == 409, r.text
        assert any("would not be after the new close" in x for x in r.json()["reasons"])
    assert _tables(db, card) == before


def test_printed_writes_refused_under_a_close_moved_while_waiting(world, monkeypatch):
    """A printed minimum or due written while a statement-dates save moves its close:
    the save runs (here, in its own session) just before the write takes the card's
    lock, as it would when the write waited on the lock the save held."""
    from app.core import locking
    from app.core.database import SessionLocal
    from app.services import statement_dates

    db, me, card = world["db"], world["me"], world["card"]
    real = locking.lock_accounts
    moves = []

    def save_then_lock(session, ids, *args, **kwargs):
        if moves:
            close, new_close = moves.pop()
            other = SessionLocal()
            try:
                locked, entry_ids = statement_dates.lock(other, card)
                proposal = statement_dates.plan(other, locked, close, new_close=new_close,
                                                today=TODAY)
                result = statement_dates.apply(other, other.get(User, me["id"]), locked,
                                               entry_ids, proposal, accept_history_shift=True,
                                               dry_run=False)
                assert result.status == "changed", result.reasons
                other.commit()
            finally:
                other.close()
        return real(session, ids, *args, **kwargs)

    monkeypatch.setattr(locking, "lock_accounts", save_then_lock)
    client, headers = world["client"], me["headers"]
    base = f"{API}/cards/{card}/statements"

    # The minimum PUT checked Oct 2; October now closes on Oct 3: 409, nothing written.
    moves.append((date(2026, 10, 2), date(2026, 10, 3)))
    r = client.put(f"{base}/2026-10-02/minimum-due", json={"amount": 50}, headers=headers)
    assert r.status_code == 409, r.text
    assert not moves and _closes(db, card) == {(2026, 10): date(2026, 10, 3)}
    assert _tables(db, card)["minimums"] == []

    # The clear of a minimum moved with its statement is refused too, and it stays.
    r = client.put(f"{base}/2026-10-03/minimum-due", json={"amount": 50}, headers=headers)
    assert r.status_code == 200, r.text
    moves.append((date(2026, 10, 3), date(2026, 10, 4)))
    r = client.delete(f"{base}/2026-10-03/minimum-due", headers=headers)
    assert r.status_code == 409, r.text
    db.rollback()
    assert db.execute(text("SELECT statement_close FROM card_statement_minimums "
                           "WHERE account_id = :c"), {"c": card}).scalars().all() == [
        date(2026, 10, 4)]
    db.rollback()

    # The due PUT checks the close only after the lock: the old close is not one.
    moves.append((date(2026, 10, 4), date(2026, 10, 5)))
    r = client.put(f"{base}/2026-10-04/due-date", json={"due_date": "2026-10-28"},
                   headers=headers)
    assert r.status_code == 422, r.text
    assert not moves and _tables(db, card)["dues"] == []


# --- AC9: card installments follow the real close ---------------------------------------------

def test_installment_rows_redated_to_actual_close(world):
    db, me, card = world["db"], world["me"], world["card"]
    entry = _installment(db, me, card, date(2026, 12, 2))
    octr, novr = (_row(db, me, card, date(2026, 10, 2), entry=entry),
                  _row(db, me, card, date(2026, 11, 2), entry=entry))

    report = _save(world, "2026-11-02", {"start": "2026-10-04"})
    assert report["redated_installment_rows"] == [
        {"transaction_id": octr, "old_date": "2026-10-02", "new_date": "2026-10-03"}]
    assert report["moved_rows"] == []  # still on the Oct statement, now closing Oct 3
    assert _txn_dates(db, [octr, novr]) == {
        octr: (date(2026, 10, 3), date(2026, 10, 2)),
        novr: (date(2026, 11, 2), date(2026, 11, 2))}

    # Moved again, then back to the usual dates: the row follows each time.
    _save(world, "2026-11-02", {"start": "2026-10-02"})
    assert _txn_dates(db, [octr])[octr] == (date(2026, 10, 1), date(2026, 10, 2))
    _save(world, "2026-11-02", {"start": None})
    assert _txn_dates(db, [octr])[octr] == (date(2026, 10, 2), date(2026, 10, 2))


def test_auto_post_uses_actual_close(world):
    from app.core.database import SessionLocal
    from app.services.posting import post_due_installments

    db, me, card = world["db"], world["me"], world["card"]
    entry = _installment(db, me, card, date(2026, 11, 2), payments=3, reviewed=True)
    _save(world, "2026-11-02", {"close": "2026-11-04"})

    session = SessionLocal()
    try:
        result = post_due_installments(session, through=TODAY, entry_ids=[entry])
    finally:
        session.close()
    assert result.posted == 2, result
    db.rollback()
    rows = db.execute(text("SELECT transaction_date, occurrence_date FROM transactions "
                           "WHERE budget_entry_id = :e ORDER BY occurrence_date"),
                      {"e": entry}).all()
    db.rollback()
    assert [(r.transaction_date.date(), r.occurrence_date.date()) for r in rows] == [
        (date(2026, 11, 4), date(2026, 11, 2)), (date(2026, 12, 2), date(2026, 12, 2))]
    windows = _windows(world)
    assert windows[date(2026, 11, 4)][1] == float(AMOUNT) == windows[date(2026, 12, 2)][1]


def test_auto_post_follows_a_close_moved_earlier(world):
    from app.core.database import SessionLocal
    from app.services.posting import post_due_installments

    db, me, card = world["db"], world["me"], world["card"]
    entry = _installment(db, me, card, date(2026, 10, 2), payments=3, reviewed=True)
    # October closes on Oct 1, a day before its usual Oct 2: a run through Oct 1
    # posts October's payment, though its nominal date is after the run's.
    _save(world, "2026-10-02", {"close": "2026-10-01"})

    session = SessionLocal()
    try:
        result = post_due_installments(session, through=date(2026, 10, 1), entry_ids=[entry])
    finally:
        session.close()
    assert result.posted == 1, result
    db.rollback()
    rows = db.execute(text("SELECT transaction_date, occurrence_date FROM transactions "
                           "WHERE budget_entry_id = :e"), {"e": entry}).all()
    db.rollback()
    assert [(r.transaction_date.date(), r.occurrence_date.date()) for r in rows] == [
        (date(2026, 10, 1), date(2026, 10, 2))]


def test_installment_forecast_uses_actual_close(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    entry = _installment(db, me, card, date(2027, 1, 2), payments=3)
    # The open statement closes on Jan 5 instead of Jan 2.
    _save(world, "2027-01-02", {"close": "2027-01-05"})

    r = client.get(f"{API}/budget-entries/{entry}/occurrences", headers=me["headers"])
    assert r.status_code == 200, r.text
    effective = {o["occurrence_date"]: o["effective_date"] for o in r.json()["occurrences"]}
    assert effective["2027-01-02"] == "2027-01-05"
    r = client.get(f"{API}/forecast/upcoming", params={"days": 60}, headers=me["headers"])
    assert r.status_code == 200, r.text
    dates = sorted(i["due_date"] for i in r.json()["items"]
                   if i["source"] == "budget_entry" and i["source_id"] == entry)
    assert dates and dates[0] == "2027-01-05", r.json()["items"]
    assert "2027-01-02" not in dates


# --- AC10: posting dates and explicit forced dates --------------------------------------------

def test_installment_posting_date_after_close_refused(world):
    db, me, card = world["db"], world["me"], world["card"]
    entry = _installment(db, me, card, date(2026, 12, 2))
    # Charged on Oct 2, posted by the bank on Oct 3 (10:00 in Manila).
    row = _row(db, me, card, date(2026, 10, 2), entry=entry, posting=datetime(2026, 10, 3, 2))
    before = _tables(db, card)
    for dry_run in (True, False):
        r = _dates(world, "2026-10-02", {"close": "2026-10-01", "dry_run": dry_run})
        assert r.status_code == 409, r.text
        report = r.json()
        assert report["refused"] is True
        assert any(f"Installment payment {row} was posted on Oct 3, 2026" in x
                   for x in report["reasons"]), report["reasons"]
    assert _tables(db, card) == before
    # Moving the close later, past the posting day, is fine.
    report = _save(world, "2026-10-02", {"close": "2026-10-04"})
    assert report["redated_installment_rows"] == [
        {"transaction_id": row, "old_date": "2026-10-02", "new_date": "2026-10-04"}]


def test_hand_linked_installment_row_posted_after_close_refused(world):
    from app.tests.test_installment_redate import _txn

    db, me, card = world["db"], world["me"], world["card"]
    entry = _installment(db, me, card, date(2026, 12, 2))
    # Linked to the installment by hand (no occurrence date), charged and posted on Oct 2.
    row = _txn(db, me, card, date(2026, 10, 2), entry=entry, occurrence=None)
    db.execute(text("UPDATE transactions SET posting_date = :p WHERE id = :t"),
               {"p": datetime(2026, 10, 2, 2), "t": row})
    db.commit()
    assert _txn_dates(db, [row])[row] == (date(2026, 10, 2), None)
    before = _tables(db, card)
    for dry_run in (True, False):
        r = _dates(world, "2026-10-02", {"close": "2026-10-01", "dry_run": dry_run})
        assert r.status_code == 409, r.text
        assert any(f"Installment payment {row} was posted on Oct 2, 2026" in x
                   for x in r.json()["reasons"]), r.json()["reasons"]
    assert _tables(db, card) == before
    # A later close passes the check; the row stands for no occurrence, so it stays.
    report = _save(world, "2026-10-02", {"close": "2026-10-04"})
    assert report["redated_installment_rows"] == []
    assert _txn_dates(db, [row])[row] == (date(2026, 10, 2), None)


def _force(db, entry, nominal, forced):
    db.execute(text("INSERT INTO payment_date_overrides (budget_entry_id, occurrence_date, "
                    "effective_date) VALUES (:e, :n, :f)"), {"e": entry, "n": nominal, "f": forced})
    db.commit()


def test_explicit_forced_date_wins_over_close_move(world):
    db, me, card = world["db"], world["me"], world["card"]
    entry = _installment(db, me, card, date(2026, 12, 2))
    # October's payment was forced to Oct 6, and its row posted then: later than
    # the proposed close of Oct 1, yet it is left alone.
    _force(db, entry, date(2026, 10, 2), date(2026, 10, 6))
    row = _row(db, me, card, date(2026, 10, 6), entry=entry, posting=datetime(2026, 10, 6, 2))
    db.execute(text("UPDATE transactions SET occurrence_date = '2026-10-02' WHERE id = :t"),
               {"t": row})
    db.commit()
    forced = _tables(db, card)["forced"]

    report = _save(world, "2026-10-02", {"close": "2026-10-01"})
    assert report["redated_installment_rows"] == []
    assert _txn_dates(db, [row])[row] == (date(2026, 10, 6), date(2026, 10, 2))
    assert _tables(db, card)["forced"] == forced

    # A forced date on a neighbouring payment that the new close would pass is refused.
    _force(db, entry, date(2026, 12, 2), date(2026, 11, 5))
    before = _tables(db, card)
    r = _dates(world, "2026-11-02", {"close": "2026-11-06", "dry_run": False})
    assert r.status_code == 409, r.text
    assert any("forced payment date" in x for x in r.json()["reasons"]), r.text
    assert _tables(db, card) == before


# --- AC11: back to the usual dates ------------------------------------------------------------

@pytest.mark.parametrize("moved", ["start", "close", "both"])
def test_back_to_usual_dates_restores_everything(world, moved):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    for day, amount in (("2026-10-03", 800), ("2026-10-20", 100), ("2026-11-03", 1_600)):
        _debit(client, me, card, day, amount)
    entry = _installment(db, me, card, date(2026, 12, 2))
    rows = [_row(db, me, card, date(2026, 10, 2), entry=entry),
            _row(db, me, card, date(2026, 11, 2), entry=entry)]
    _put(world, f"/cards/{card}/statements/2026-11-02/due-date", {"due_date": "2026-11-25"})
    usual = _windows(world)
    tables = _tables(db, card)
    body = {"start": {"start": "2026-10-04"}, "close": {"close": "2026-11-04"},
            "both": {"start": "2026-10-04", "close": "2026-11-04"}}[moved]
    _save(world, "2026-11-02", body)
    assert _closes(db, card) != {}
    actual = "2026-11-04" if moved != "start" else "2026-11-02"

    report = _save(world, actual, {"start": None, "close": None})
    assert (report["period_start"], report["close_date_after"]) == ("2026-10-03", "2026-11-02")
    assert _closes(db, card) == {}
    assert _windows(world) == usual
    after = _tables(db, card)
    for name in ("closes", "minimums", "reconciled", "forced", "entries", "card"):
        assert after[name] == tables[name], name
    # The printed due is back on the usual close (only its updated_at moved).
    assert [r[:5] for r in after["dues"]] == [r[:5] for r in tables["dues"]]
    assert _txn_dates(db, rows) == {rows[0]: (date(2026, 10, 2), date(2026, 10, 2)),
                                    rows[1]: (date(2026, 11, 2), date(2026, 11, 2))}
    assert _verify(db, card, me)["rows_equal"]


# --- AC13: who may edit -----------------------------------------------------------------------

def test_dates_permissions_shared_card(world):
    db, me, card, people = world["db"], world["me"], world["card"], world["people"]
    viewer, editor, stranger, admin, tagged = (
        people(n, "X") for n in ("Vi", "Ed", "Stranger", "Ad", "Tag"))
    db.execute(text("UPDATE accounts SET is_active = true WHERE id = :c"), {"c": card})
    db.commit()
    r = world["client"].put(f"{API}/accounts/{card}", json={"tag_ids": [hh_household(db, me)]},
                            headers=me["headers"])
    assert r.status_code == 200, r.text
    sw_share(db, card, viewer["id"], "viewer", me["id"])
    sw_share(db, card, editor["id"], "editor", me["id"])
    sw_share(db, card, admin["id"], "admin", me["id"])
    hh_tag_share(db, me, tagged)
    before = _tables(db, card)
    for who in (viewer, editor, stranger, tagged):
        for dry_run in (True, False):
            r = _dates(world, "2026-11-02", {"close": "2026-11-04", "dry_run": dry_run},
                       who=who)
            assert r.status_code == 404, (who["id"], r.text)
            assert r.json() == {"detail": "Account not found"}
    assert _tables(db, card) == before

    _save(world, "2026-11-02", {"close": "2026-11-04"}, who=admin)
    db.rollback()
    assert db.execute(text("SELECT created_by_actor FROM card_statement_close_overrides "
                           "WHERE account_id = :c"), {"c": card}).scalar() == admin["id"]
    db.rollback()


def test_dates_replay_after_losing_access_is_404(world):
    db, card, people = world["db"], world["card"], world["people"]
    admin = people("Ad", "X")
    sw_share(db, card, admin["id"], "admin", world["me"]["id"])
    key = str(uuid.uuid4())
    body = {"close": "2026-11-04", "dry_run": False}
    first = _dates(world, "2026-11-02", body, who=admin, key=key)
    assert first.status_code == 200, first.text
    again = _dates(world, "2026-11-02", body, who=admin, key=key)
    assert (again.status_code, again.json()) == (200, first.json())

    # No longer an admin of the card: the stored answer is not replayed.
    db.execute(text("DELETE FROM account_shares WHERE account_id = :c AND user_id = :u"),
               {"c": card, "u": admin["id"]})
    db.commit()
    r = _dates(world, "2026-11-02", body, who=admin, key=key)
    assert (r.status_code, r.json()) == (404, {"detail": "Account not found"})
    # Downgraded to a viewer: the same.
    sw_share(db, card, admin["id"], "viewer", world["me"]["id"])
    r = _dates(world, "2026-11-02", body, who=admin, key=key)
    assert (r.status_code, r.json()) == (404, {"detail": "Account not found"})


# --- AC14 / AC15: only the affected statements, and the store ---------------------------------

def test_dates_change_touches_only_affected_statements(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    other = _card(client, me, "Card D")
    for c in (card, other):
        for day in ("2026-08-20", "2026-10-03", "2026-11-03", "2026-11-20"):
            _debit(client, me, c, day, 100)
    _pay(world, 150, "2026-09-10")
    entry = _installment(db, me, card, date(2026, 12, 2))
    _force(db, entry, date(2026, 9, 2), date(2026, 9, 4))
    statements = {c: _listed(world, c) for c in (card, other)}
    other_tables = _tables(db, other)
    tables = _tables(db, card)

    report = _save(world, "2026-11-02", {"start": "2026-10-04"})
    assert [s["close_before"] for s in report["statements"]] == ["2026-10-02", "2026-11-02"]
    assert _tables(db, other) == other_tables
    assert _listed(world, other) == statements[other]
    after = _tables(db, card)
    assert after["forced"] == tables["forced"]
    db.rollback()
    paid = db.execute(text("SELECT id, transaction_date, amount FROM transactions "
                           "WHERE transfer_to_account_id = :c"), {"c": card}).all()
    db.rollback()
    assert [(p.transaction_date.date(), float(p.amount)) for p in paid] == [
        (date(2026, 9, 10), 150)]
    # Every statement but the two whose period changed reads as before (the overdue
    # carry moves with the moved row, so compare each statement's own lines).
    keep = ("close_date", "window_start", "balance", "line_count", "computed_due_date")
    was = {s["close_date"]: {k: s[k] for k in keep} for s in statements[card]}
    now = {s["close_date"]: {k: s[k] for k in keep} for s in _listed(world)}
    for close in set(was) - {"2026-10-02", "2026-11-02"}:
        assert now[close] == was[close], close
    assert set(now) == set(was) - {"2026-10-02"} | {"2026-10-03"}


def test_store_reset_and_rebuilt_after_override(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    for day in ("2026-08-20", "2026-10-03", "2026-11-03"):
        _debit(client, me, card, day, 100)
    _listed(world)
    assert _tables(db, card)["statements"]  # materialised

    _save(world, "2026-11-02", {"start": "2026-10-04", "close": "2026-11-04"})
    # Reset in the save's transaction: nothing stored until the next read.
    tables = _tables(db, card)
    assert tables["statements"] == [] and tables["state"] == []
    listed = _listed(world)
    assert any(s["close_date"] == "2026-10-03" for s in listed)
    got = _verify(db, card, me)
    assert got["materialized"] and got["rows_equal"] and got["summaries_equal"], got
    assert _tables(db, card)["statements"]


def test_store_read_replays_a_card_whose_closes_moved_before_its_lock(world, monkeypatch):
    """A read takes the moved closes (request-cached) before its shared hold on the
    store. A save that moves a close and resets the store, then a catch-up that
    rebuilds it under the new close, can both commit in between: the read must not
    take those stored rows under its older closes."""
    from app.core.database import SessionLocal
    from app.services.statements import _card_rows, load_close_overrides, statement_summaries

    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    for day, amount in (("2026-09-20", 100), ("2026-10-02", 200), ("2026-10-20", 400)):
        _debit(client, me, card, day, amount)
    _listed(world)  # stored under the usual closes
    real = statements_store._lock_and_read
    calls = []

    def save_first(conn, *args, **kwargs):
        if not calls:
            calls.append(True)
            other = SessionLocal()
            try:
                _override(other, card, date(2026, 10, 1), date(2026, 10, 1))  # Oct 2 -> Oct 1
                statements_store.catch_up(other, [other.get(Account, card)], TODAY)
            finally:
                other.close()
        return real(conn, *args, **kwargs)

    reader = SessionLocal()
    try:
        account = reader.get(Account, card)
        viewable = viewable_account_ids(reader, reader.get(User, me["id"]))
        old = load_close_overrides(reader, [card])[card]
        assert old == {}
        monkeypatch.setattr(statements_store, "_lock_and_read", save_first)
        card_rows, stored = statements_store.read_card_rows(reader, [account], viewable, TODAY)
        assert calls and card not in stored  # its rows are replayed
        midnight = datetime.combine(TODAY, time())
        got = statement_summaries(reader, account, midnight, viewable, card_rows=card_rows,
                                  stored=stored.get(card), closes=old)
        replay = statement_summaries(reader, account, midnight, viewable,
                                     card_rows=_card_rows(reader, [card], viewable), closes=old)
        assert repr(got) == repr(replay)
        totals = {s["close"].date(): s["balance"] for s in got}
        assert (totals[date(2026, 10, 2)], totals[date(2026, 11, 2)]) == (300, 400)
    finally:
        reader.rollback()
        reader.close()
    # The store itself is consistent under the new close.
    got = _verify(db, card, me)
    assert got["rows_equal"] and got["summaries_equal"], got


def test_statement_list_keeps_every_balance_when_a_close_moves_after_the_store_read(
        world, monkeypatch):
    """``GET /cards/{id}/statements`` reads the stored statements, then builds the
    cycles. A save that moves Oct 2 to Oct 1 can commit in between: the cycles must
    be built under the closes the stored balances were read under, so the Oct 2
    balance (300) is not looked up under Oct 1 and dropped."""
    from app.core.database import SessionLocal

    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    for day, amount in (("2026-09-20", 100), ("2026-10-02", 200), ("2026-10-20", 400)):
        _debit(client, me, card, day, amount)
    _listed(world)  # stored under the usual closes
    assert _tables(db, card)["statements"]
    real = statements_store.read_card_rows
    calls = []

    def save_after_read(*args, **kwargs):
        got = real(*args, **kwargs)
        if not calls:
            calls.append(got[1])
            other = SessionLocal()
            try:
                _override(other, card, date(2026, 10, 1), date(2026, 10, 1))  # Oct 2 -> Oct 1
            finally:
                other.close()
        return got

    monkeypatch.setattr(statements_store, "read_card_rows", save_after_read)
    listed = {s["close_date"]: float(s["balance"]) for s in _listed(world)}
    assert calls and card in calls[0]  # the balances came from the store
    assert (listed.get("2026-10-02"), listed.get("2026-11-02")) == (300, 400), listed
    assert sum(listed.values()) == 700, listed
    # The next read is under the moved close, every balance still there.
    monkeypatch.setattr(statements_store, "read_card_rows", real)
    listed = {s["close_date"]: float(s["balance"]) for s in _listed(world)}
    assert (listed.get("2026-10-01"), listed.get("2026-11-02")) == (100, 600), listed


def test_installment_row_dated_before_the_close_and_posted_after_the_new_close_refused(world):
    """An unforced Oct 5 occurrence, its row dated Oct 4 and posted by the bank on
    Oct 5: it is on the Oct 5 statement. Moving the close to Oct 3 would put it on
    November's, so the posting-date check refuses it, though the row is not on the
    old close."""
    from app.tests.test_installment_redate import _txn

    db, me = world["db"], world["me"]
    card = _account(world["client"], me, "Card five", "credit", 0, billing_cycle_start=5,
                    days_until_due_date=21, credit_limit=200_000)
    entry = _installment(db, me, card, date(2026, 12, 5))
    row = _txn(db, me, card, date(2026, 10, 4), entry=entry, occurrence=datetime(2026, 10, 5))
    db.execute(text("UPDATE transactions SET posting_date = :p WHERE id = :t"),
               {"p": datetime(2026, 10, 5, 2), "t": row})  # Oct 5, 10:00 in Manila
    db.commit()
    assert _txn_dates(db, [row])[row] == (date(2026, 10, 4), date(2026, 10, 5))
    before = _tables(db, card)
    for dry_run in (True, False):
        r = _dates(world, "2026-10-05", {"close": "2026-10-03", "dry_run": dry_run}, card=card)
        assert r.status_code == 409, r.text
        assert r.json()["refused"] is True
        assert any(f"Installment payment {row} was posted on Oct 5, 2026" in x
                   for x in r.json()["reasons"]), r.json()["reasons"]
    assert _tables(db, card) == before
    assert _closes(db, card) == {}


def test_forcing_an_occurrence_to_its_usual_date_under_a_moved_close_is_a_clear_422(world):
    """A Jan 2 occurrence whose statement now closes on Jan 3 is dated Jan 3. Forcing
    it back to Jan 2 cannot be stored (an override never equals its nominal date)
    and must not clear to Jan 3 either: a 422 with a sentence, nothing written."""
    client, db, me = world["client"], world["db"], world["me"]
    card = world["card"]
    entry = _installment(db, me, card, date(2027, 1, 2))
    _save(world, "2027-01-02", {"close": "2027-01-03"})
    before = _tables(db, card)
    r = client.put(f"{API}/budget-entries/{entry}/occurrences/2027-01-02/date",
                   json={"effective_date": "2027-01-02"}, headers=me["headers"])
    assert r.status_code == 422, r.text
    assert r.json() == {"detail": (
        "This payment is now dated Jan 3. Its usual date, Jan 2, can't be chosen while "
        "its statement closes on Jan 3: pick another date or change the statement's dates")}
    assert _tables(db, card) == before
    # Another date is still stored as usual.
    r = client.put(f"{API}/budget-entries/{entry}/occurrences/2027-01-02/date",
                   json={"effective_date": "2027-01-04"}, headers=me["headers"])
    assert r.status_code == 200, r.text
    assert [(f[3], f[4]) for f in _tables(db, card)["forced"]] == [
        (date(2027, 1, 2), date(2027, 1, 4))]


def test_credit_keeps_old_paid_statements_with_moved_dates_editable(world):
    """April's close moved to Apr 4, so May's start moved to Apr 5. Both are paid and
    older than the six most recent closed statements, yet ``/credit`` still lists
    them (their Edit dates control), so the moved close can be cleared."""
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    _override(db, card, date(2026, 4, 1), date(2026, 4, 4))
    _debit(client, me, card, "2026-04-01", 100)
    _debit(client, me, card, "2026-05-01", 100)
    _pay(world, 200, "2026-05-10")

    def listed():
        r = client.get(f"{API}/cards/{card}/credit", headers=me["headers"])
        assert r.status_code == 200, r.text
        return {s["close_date"]: s for s in r.json()["statements"]}

    statements = listed()
    recent = ["2026-07-02", "2026-08-02", "2026-09-02", "2026-10-02", "2026-11-02",
              "2026-12-02"]
    assert sorted(statements) == ["2026-04-04", "2026-05-02", *recent], sorted(statements)
    april, may = statements["2026-04-04"], statements["2026-05-02"]
    assert (april["status"], april["owed"], april["close_overridden"]) == ("paid", 0, True)
    assert (may["status"], may["owed"], may["start_overridden"]) == ("paid", 0, True)
    assert may["period_start"] == "2026-04-05"

    report = _save(world, "2026-04-04", {"close": None})
    assert report["close_date_after"] == "2026-04-02"
    assert _closes(db, card) == {}
    assert sorted(listed()) == recent


@pytest.mark.parametrize("change", ["demote", "revoke"])
def test_dates_save_rechecks_access_after_the_card_lock(world, monkeypatch, change):
    """An admin passes the access check, then is demoted to editor (or loses the
    share) while the save waits for the card's lock. Access is checked again under
    the lock: the same 404 as no access, and nothing is written."""
    from app.core.database import SessionLocal
    from app.services import statement_dates

    db, card, people = world["db"], world["card"], world["people"]
    _debit(world["client"], world["me"], card, "2026-11-03", 100)
    admin = people("Ad", "X")
    sw_share(db, card, admin["id"], "admin", world["me"]["id"])
    before = _tables(db, card)
    real = statement_dates.lock
    calls = []

    def demoted_while_waiting(session, card_id):
        calls.append(card_id)
        other = SessionLocal()
        try:
            sql = ("UPDATE account_shares SET role = 'editor'" if change == "demote"
                   else "DELETE FROM account_shares")
            other.execute(text(f"{sql} WHERE account_id = :c AND user_id = :u"),
                          {"c": card, "u": admin["id"]})
            other.commit()
        finally:
            other.close()
        return real(session, card_id)

    monkeypatch.setattr(statement_dates, "lock", demoted_while_waiting)
    r = _dates(world, "2026-11-02", {"close": "2026-11-04", "dry_run": False}, who=admin,
               key=str(uuid.uuid4()))
    assert calls == [card]
    assert (r.status_code, r.json()) == (404, {"detail": "Account not found"})
    after = _tables(db, card)
    assert after == before
    assert _closes(db, card) == {}
    db.rollback()
    assert db.execute(text("SELECT count(*) FROM idempotency_keys WHERE user_id = :u"),
                      {"u": admin["id"]}).scalar() == 0
    db.rollback()


def test_statement_reads_keep_the_printed_due_when_a_close_moves_after_the_store_read(
        world, monkeypatch):
    """Nov 2's statement owes 300 with a printed due of Dec 10 (computed: Nov 23). A
    real save that moves the close to Nov 1 re-keys the printed due onto Nov 1, and
    it can commit just after the store read. The read keeps the old close and its
    balance, so it must keep that close's printed due too: due Dec 10, not overdue,
    on the statement list and as the payable's date."""
    from app.core.database import SessionLocal
    from app.services import statement_dates
    from app.services.statements import get_statement_payables

    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    for day, amount in (("2026-10-20", 100), ("2026-11-02", 200), ("2026-11-20", 400)):
        _debit(client, me, card, day, amount)
    _put(world, f"/cards/{card}/statements/2026-11-02/due-date", {"due_date": "2026-12-10"})
    _listed(world)  # stored under the usual closes
    assert _tables(db, card)["statements"]
    real = statements_store.read_card_rows
    calls = []

    def save_after_read(*args, **kwargs):
        got = real(*args, **kwargs)
        if not calls:
            calls.append(got[1])
            other = SessionLocal()
            try:  # the save, as the route runs it
                locked, entry_ids = statement_dates.lock(other, card)
                proposal = statement_dates.plan(other, locked, date(2026, 11, 2),
                                                new_close=date(2026, 11, 1), today=TODAY)
                result = statement_dates.apply(
                    other, other.get(User, me["id"]), locked, entry_ids, proposal,
                    accept_history_shift=False, dry_run=False)
                assert (result.status, result.rekeyed["due"]) == ("changed", 1), result
                other.commit()
            finally:
                other.close()
        return got

    def moved_back():
        _clear_overrides(db, card)
        db.execute(text("UPDATE card_statement_due_overrides SET statement_close = :c "
                        "WHERE account_id = :a"), {"c": date(2026, 11, 2), "a": card})
        statements_store.reset_cards(db, [card])
        db.commit()
        _listed(world)
        calls.clear()

    monkeypatch.setattr(statements_store, "read_card_rows", save_after_read)
    listed = {s["close_date"]: s for s in _listed(world)}
    assert calls and card in calls[0]  # the balances came from the store
    nov = listed["2026-11-02"]
    assert (float(nov["balance"]), float(nov["owed"])) == (300, 300), nov
    assert (nov["due_date"], nov["due_overridden"], nov["status"]) == (
        "2026-12-10", True, "open"), nov

    # The payable builder reads the same way.
    monkeypatch.setattr(statements_store, "read_card_rows", real)
    moved_back()
    monkeypatch.setattr(statements_store, "read_card_rows", save_after_read)
    reader = SessionLocal()
    try:
        account = reader.get(Account, card)
        viewable = viewable_account_ids(reader, reader.get(User, me["id"]))
        start = datetime.combine(TODAY, time())
        payables = get_statement_payables(reader, [account], start, start + timedelta(days=60),
                                          viewable_ids=viewable)
    finally:
        reader.rollback()
        reader.close()
    assert calls and card in calls[0]
    nov = [p for p in payables if p["statement_close"].date() == date(2026, 11, 2)]
    assert [(p["date"].date(), float(p["amount"]), p.get("overdue")) for p in nov] == [
        (date(2026, 12, 10), -300, None)], payables


def test_installment_row_whose_statement_the_posting_does_not_change_saves(world):
    """An unforced Oct 5 occurrence, its row dated Oct 4 and posted Oct 8: on Nov 5's
    statement under a close of Oct 5 or Oct 6. Moving the close later to Oct 6 and
    back to Oct 5 leaves it there, so both save and the row is untouched. A row
    posted Oct 6 joins October's statement when its close moves later to Oct 7:
    not posted after the new close, so that saves too."""
    from app.tests.test_installment_redate import _txn

    db, me = world["db"], world["me"]
    card = _account(world["client"], me, "Card five", "credit", 0, billing_cycle_start=5,
                    days_until_due_date=21, credit_limit=200_000)
    entry = _installment(db, me, card, date(2026, 12, 5))
    row = _txn(db, me, card, date(2026, 10, 4), entry=entry, occurrence=datetime(2026, 10, 5))

    def posted(day):
        db.execute(text("UPDATE transactions SET posting_date = :p WHERE id = :t"),
                   {"p": datetime.combine(day, time(2)), "t": row})  # 10:00 in Manila
        db.commit()

    posted(date(2026, 10, 8))
    rows = _tables(db, card)["rows"]
    report = _save(world, "2026-10-05", {"close": "2026-10-06"}, card=card)
    assert (report["moved_rows"], report["redated_installment_rows"]) == ([], [])
    assert _closes(db, card) == {(2026, 10): date(2026, 10, 6)}
    report = _save(world, "2026-10-06", {"close": None}, card=card)
    assert (report["moved_rows"], report["redated_installment_rows"]) == ([], [])
    assert _closes(db, card) == {}
    assert _tables(db, card)["rows"] == rows

    posted(date(2026, 10, 6))
    report = _save(world, "2026-10-05", {"close": "2026-10-07"}, card=card)
    assert [(m["transaction_id"], m["from_close"], m["to_close"])
            for m in report["moved_rows"]] == [(row, "2026-11-05", "2026-10-07")]
    assert report["redated_installment_rows"] == []
    assert _txn_dates(db, [row])[row] == (date(2026, 10, 4), date(2026, 10, 5))


def test_forcing_a_forced_occurrence_to_its_usual_date_names_its_forced_date(world):
    """The Jan 2 occurrence is forced to Jan 4 and its statement closes on Jan 3.
    Choosing Jan 2 is the same 422, and its text names the date the payment has
    now (Jan 4), not the close."""
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    entry = _installment(db, me, card, date(2027, 1, 2))
    _save(world, "2027-01-02", {"close": "2027-01-03"})
    r = client.put(f"{API}/budget-entries/{entry}/occurrences/2027-01-02/date",
                   json={"effective_date": "2027-01-04"}, headers=me["headers"])
    assert r.status_code == 200, r.text
    before = _tables(db, card)
    r = client.put(f"{API}/budget-entries/{entry}/occurrences/2027-01-02/date",
                   json={"effective_date": "2027-01-02"}, headers=me["headers"])
    assert (r.status_code, r.json()) == (422, {"detail": (
        "This payment is now dated Jan 4. Its usual date, Jan 2, can't be chosen while "
        "its statement closes on Jan 3: pick another date or change the statement's dates")})
    assert _tables(db, card) == before


# --- STU-830: moved statements before the first recorded charge ------------------------------

def _april_moved_then_charge_moved_to_june(world):
    """Sol's case: a paid April statement's close moved to Apr 4 (so May starts on
    Apr 5), then its only charge corrected to Jun 10. No recorded row places April
    or May any more."""
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    charge = _debit(client, me, card, "2026-04-01", 100)
    _pay(world, 100, "2026-05-10")
    _save(world, "2026-04-02", {"close": "2026-04-04"})
    r = client.put(f"{API}/transactions/{charge}",
                   json={"transaction_date": "2026-06-10T00:00:00"}, headers=me["headers"])
    assert r.status_code == 200, r.text
    assert _closes(db, card) == {(2026, 4): date(2026, 4, 4)}


def _credit_statements(world, card=None):
    r = world["client"].get(f"{API}/cards/{card or world['card']}/credit",
                            headers=world["me"]["headers"])
    assert r.status_code == 200, r.text
    return r.json()["statements"]


RECENT = ["2026-07-02", "2026-08-02", "2026-09-02", "2026-10-02", "2026-11-02", "2026-12-02"]


def test_credit_lists_moved_statements_before_the_first_charge(world):
    _april_moved_then_charge_moved_to_june(world)
    statements = {s["close_date"]: s for s in _credit_statements(world)}
    assert list(statements) == ["2026-04-04", "2026-05-02", *RECENT], list(statements)
    april, may = statements["2026-04-04"], statements["2026-05-02"]
    assert {k: april[k] for k in ("period_start", "usual_start", "usual_close",
                                  "close_overridden", "start_overridden")} == {
        "period_start": "2026-03-03", "usual_start": "2026-03-03", "usual_close": "2026-04-02",
        "close_overridden": True, "start_overridden": False}
    assert {k: may[k] for k in ("period_start", "usual_start", "usual_close",
                                "close_overridden", "start_overridden")} == {
        "period_start": "2026-04-05", "usual_start": "2026-04-03", "usual_close": "2026-05-02",
        "close_overridden": False, "start_overridden": True}
    for row, close in ((april, date(2026, 4, 4)), (may, date(2026, 5, 2))):
        assert row["dates_only"] is True
        assert (row["status"], row["owed"], row["clear_through"], row["outstanding"]) == (
            "paid", 0, 0, 0)
        assert (row["minimum_due"]["amount"], row["minimum_due"]["source"]) == (
            None, "unavailable")
        assert row["due_date"] == row["computed_due_date"] == computed_due(close, 21).isoformat()
        assert row["due_overridden"] is False
    # Every recorded statement is as before: no dates_only key.
    assert all("dates_only" not in statements[c] for c in RECENT)


def test_moved_statement_before_first_charge_can_be_reset_and_closing_day_changes(world):
    client, db, me, card = world["client"], world["db"], world["me"], world["card"]
    _april_moved_then_charge_moved_to_june(world)
    r = client.post(f"{API}/cards/{card}/closing-day", json={"close_day": 5},
                    headers=me["headers"])
    assert r.status_code == 409 and any(GO_BACK in x for x in r.json()["reasons"]), r.text

    # The listed April row's Edit dates: "Go back to the usual dates".
    april = next(s for s in _credit_statements(world) if s["close_date"] == "2026-04-04")
    report = _save(world, april["close_date"], {"start": None, "close": None})
    assert (report["close_date_after"], report["changed"]) == ("2026-04-02", True)
    assert _closes(db, card) == {}
    assert [s["close_date"] for s in _credit_statements(world)] == RECENT

    r = client.post(f"{API}/cards/{card}/closing-day", json={"close_day": 5, "dry_run": False},
                    headers=me["headers"])
    assert r.status_code == 200, r.text
    assert r.json()["changed"] is True
    assert _day(db, card) == 5


def test_credit_without_overrides_lists_unchanged(world):
    """A card with no moved close lists what it always has: the six most recent
    closed statements plus any older one owed, with exactly the usual keys."""
    client, me, card = world["client"], world["me"], world["card"]
    for day, amount in (("2026-03-10", 100), ("2026-04-01", 200), ("2026-11-20", 400)):
        _debit(client, me, card, day, amount)
    _pay(world, 100, "2026-03-20")
    statements = _credit_statements(world)
    assert [s["close_date"] for s in statements] == ["2026-04-02", *RECENT]
    keys = {"close_date", "due_date", "due_overridden", "computed_due_date", "status", "owed",
            "clear_through", "outstanding", "incomplete", "minimum_due",
            "unposted_installments", "unposted_postable", "period_start", "usual_start",
            "usual_close", "close_overridden", "start_overridden"}
    assert all(set(s) == keys for s in statements), statements
    assert not any(s["close_overridden"] or s["start_overridden"] for s in statements)
    assert [(s["close_date"], s["owed"]) for s in statements if s["owed"]] == [
        ("2026-04-02", 200), ("2026-12-02", 400)]
