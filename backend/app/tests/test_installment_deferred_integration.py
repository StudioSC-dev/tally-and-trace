"""Buy now, pay later: a card installment whose first charge is a later statement
close (STU-805). The web form saves it with ``POST /budget-entries/`` alone (no
transaction): every test here goes through that create path, then reads what
follows from it. Skips without a database.

Reference Wednesday 2026-11-04, 10:00 in Manila. O owns Checking (50,000) and
Card C (closes on the 24th, due 21 days later, limit 100,000, the BDO minimum
due rule, paid from Checking), with posted charges of 3,000 on 10 Oct (the
statement closing 24 Oct, already closed) and 2,000 on 1 Nov (the open cycle,
closing 24 Nov). The purchase's own close is 24 Nov; the form offers 24 Dec,
24 Jan and 24 Feb as the first charge. "Laptop" is 10,000 over 6 payments
(5 x 1,666.67 and a last 1,666.65) with its first charge on 24 Jan 2027, sent
with the card's close day (24) as ``anchor_day``.
"""
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from app.tests.conftest import API, sw_db_reachable, sw_post
from app.tests.test_installment_autopost_integration import TOKEN, pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

REF = datetime(2026, 11, 4, 2, 0)  # Wednesday, 10:00 in Manila
CLOSE_DAY = 24
CHOSEN = date(2027, 1, 24)  # the second close offered after the purchase's own
PAYMENTS = 6
EACH = 1_666.67
LAST = 1_666.65
PRICE = 10_000.0  # 5 x 1,666.67 + 1,666.65
LIMIT = 100_000
CLOSE_MESSAGE = "This installment is charged on the statement close"
BDO = {"version": 1, "preset": "bdo", "base_percent": "3",
       "base_excludes": ["installments", "overlimit"], "installment_percent": "3",
       "floor": {"PHP": "850", "USD": "17"}, "floored_terms": [],
       "added_terms": ["installments", "overdue", "overlimit"], "annual_fee": None,
       "rounding": "down"}


# --- the world --------------------------------------------------------------------------------

def _at(monkeypatch, day: date, minute: int = 0) -> None:
    """Pin every clock to 10:00 (plus ``minute``) in Manila on ``day``: the naive one
    Manila's today reads and the aware one the page-open claim reads."""
    from app.services import posting

    when = datetime.combine(day, datetime.min.time()) + timedelta(hours=2, minutes=minute)
    pin_clock(monkeypatch, when)
    monkeypatch.setattr(posting, "utc_now", lambda: when.replace(tzinfo=timezone.utc))


def _account(client, who, name, account_type, balance=0, **extra):
    return sw_post(client, who, "/accounts/", {
        "name": name, "account_type": account_type, "balance": balance, **extra})["id"]


def _card(client, who, checking, name):
    card = _account(client, who, name, "credit", billing_cycle_start=CLOSE_DAY,
                    days_until_due_date=21, payment_account_id=checking,
                    credit_limit=LIMIT, minimum_due_rule=BDO)
    # Earlier statement activity: one closed statement and the open cycle.
    for day, amount, description in (("2026-10-10", 3_000, "Groceries"),
                                     ("2026-11-01", 2_000, "Fuel")):
        sw_post(client, who, "/transactions/", {
            "account_id": card, "transaction_type": "debit", "amount": amount,
            "description": description, "transaction_date": f"{day}T00:00:00",
            "is_posted": True})
    return card


@pytest.fixture
def world(sw_client, sw_db, sw_people, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "JOB_TOKEN", TOKEN)
    _at(monkeypatch, REF.date())
    client = sw_client
    o = sw_people("Olive", "Owner")
    checking = _account(client, o, "Checking", "checking", 50_000)
    card = _card(client, o, checking, "Card C")
    category = sw_post(client, o, "/categories/", {
        "name": "Gadgets", "category_type": "expense"})["id"]
    allocation = sw_post(client, o, "/allocations/", {
        "account_id": checking, "name": "Gadget fund", "allocation_type": "budget",
        "target_amount": 20_000, "period_frequency": "monthly",
        "period_start": "2026-11-01T00:00:00", "period_end": "2026-12-01T00:00:00"})["id"]
    tags = [sw_post(client, o, "/tags/", {"name": name})["id"] for name in ("Promo", "Work")]
    return {"client": client, "db": sw_db, "o": o, "checking": checking, "card": card,
            "category": category, "allocation": allocation, "tags": tags,
            "monkeypatch": monkeypatch, "people": sw_people}


def _body(w, *, first=CHOSEN, payments=PAYMENTS, amount=EACH, final=LAST,
          anchor=CLOSE_DAY, **extra) -> dict:
    """What the form sends for a deferred card installment."""
    return {"name": "Laptop", "entry_type": "expense", "amount": amount, "final_amount": final,
            "currency": "PHP", "account_id": w["card"], "category_id": w["category"],
            "allocation_id": w["allocation"], "tag_ids": w["tags"], "cadence": "monthly",
            "next_occurrence": f"{first.isoformat()}T00:00:00", "anchor_day": anchor,
            "lead_time_days": 0, "is_active": True, "end_mode": "after_occurrences",
            "max_occurrences": payments, **extra}


def _save(w, body=None, key=None, expect=201):
    headers = dict(w["o"]["headers"])
    if key is not None:
        headers["Idempotency-Key"] = key
    r = w["client"].post(f"{API}/budget-entries/", json=body or _body(w), headers=headers)
    assert r.status_code == expect, r.text
    return r


# --- reads ------------------------------------------------------------------------------------

def _entry(db, entry_id):
    db.rollback()
    return db.execute(text(
        "SELECT next_occurrence, anchor_day, max_occurrences, is_active, auto_post_enabled, "
        "installment_reviewed_at FROM budget_entries WHERE id = :e"), {"e": entry_id}).one()


def _state(db, entry_id):
    row = _entry(db, entry_id)
    return (row.next_occurrence.date(), row.max_occurrences)


def _entry_ids(db, who) -> list:
    db.rollback()
    return [r for (r,) in db.execute(text(
        "SELECT id FROM budget_entries WHERE user_id = :u ORDER BY id"), {"u": who["id"]})]


def _rows(db, entry_id):
    """``[(transaction day, occurrence day, is_posted, amount, id)]`` linked to the entry."""
    db.rollback()
    return [(r.transaction_date.date(), r.occurrence_date.date() if r.occurrence_date else None,
             r.is_posted, float(r.amount), r.id)
            for r in db.execute(text(
                "SELECT id, transaction_date, occurrence_date, is_posted, amount "
                "FROM transactions WHERE budget_entry_id = :e ORDER BY transaction_date, id"),
                {"e": entry_id})]


def _card_txns(db, card):
    """Every row on the card: ``[(id, day, amount, is_posted, budget_entry_id)]``."""
    db.rollback()
    return [tuple(r) for r in db.execute(text(
        "SELECT id, transaction_date::date, amount, is_posted, budget_entry_id FROM transactions "
        "WHERE account_id = :c OR transfer_to_account_id = :c ORDER BY id"), {"c": card})]


def _keys(db, who, key) -> int:
    db.rollback()
    return db.execute(text(
        "SELECT count(*) FROM idempotency_keys WHERE user_id = :u AND key = :k"),
        {"u": who["id"], "k": key}).scalar()


def _detail(w, card=None):
    r = w["client"].get(f"{API}/cards/{card or w['card']}/credit", headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _credit(w, card=None):
    """``(available_now, balance_owed, pending_total, installment_hold, missed_total)``."""
    credit = _detail(w, card)["credit"]
    opening = credit["opening"]
    return (credit["available_now"], opening["balance_owed"], opening["pending_total"],
            opening["installment_hold"], opening["missed_total"])


def _closed(w, card=None) -> dict:
    """The card's closed statements with their minimum due, by close."""
    return {s["close_date"]: s for s in _detail(w, card)["statements"]}


def _cycles(w, card=None) -> dict:
    """``GET /cards/{id}/statements``: closed statements and the open cycle, by close."""
    r = w["client"].get(f"{API}/cards/{card or w['card']}/statements",
                        headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    return {s["close_date"]: s for s in r.json()["statements"]}


def _lines(w, close: date) -> list:
    r = w["client"].get(f"{API}/cards/{w['card']}/statements/{close.isoformat()}",
                        headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    return [(line.get("transaction_id"), line["amount"]) for line in r.json()["lines"]]


def _plans(w) -> list:
    r = w["client"].get(f"{API}/budget-entries/installment-plans", headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    return r.json()["items"]


def _plan_row(w, entry_id) -> dict:
    rows = [i for i in _plans(w) if i["entry_id"] == entry_id]
    assert len(rows) == 1, rows
    return rows[0]


def _page_open(w) -> dict:
    r = w["client"].post(f"{API}/budget-entries/post-due-installments",
                         json={"trigger": "page_open"}, headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["throttled"] is False, body
    return body


def _job(w) -> dict:
    r = w["client"].post(f"{API}/jobs/post-due-installments", headers={"X-Job-Token": TOKEN})
    assert r.status_code == 200, r.text
    return r.json()


def _run(w, trigger) -> int:
    """One auto-post run of ``trigger``; how many payments it recorded."""
    return (_page_open(w) if trigger == "page_open" else _job(w))["posted"]


def _r2(value) -> float:
    return round(value, 2)


# --- AC5, AC9: save ---------------------------------------------------------------------------

def test_deferred_save_creates_reviewed_plan_and_holds_full_price(world):
    w, db = world, world["db"]
    txns_before = _card_txns(db, w["card"])
    available, owed, pending, hold, missed = _credit(w)
    assert (available, owed, pending, hold, missed) == (95_000.0, 5_000.0, 0.0, 0.0, 0.0)

    saved = _save(w).json()

    assert (saved["next_occurrence"][:10], saved["anchor_day"], saved["day_rule"],
            saved["cadence"], saved["end_mode"], saved["max_occurrences"]) == (
        CHOSEN.isoformat(), CLOSE_DAY, None, "monthly", "after_occurrences", PAYMENTS)
    assert (saved["amount"], float(saved["final_amount"]), saved["currency"]) == (
        EACH, LAST, "PHP")
    assert (saved["name"], saved["account_id"], saved["category_id"],
            saved["allocation_id"]) == ("Laptop", w["card"], w["category"], w["allocation"])
    assert sorted(t["id"] for t in saved["tags"]) == sorted(w["tags"])
    assert _entry_ids(db, w["o"]) == [saved["id"]]
    row = _entry(db, saved["id"])
    assert row.installment_reviewed_at is not None and row.auto_post_enabled is True
    # No transaction: no row linked to the plan, and the card's rows are as they were.
    assert _rows(db, saved["id"]) == []
    assert _card_txns(db, w["card"]) == txns_before
    # The full price is held at once; no pending or posted charge for the purchase.
    assert _credit(w) == (_r2(available - PRICE), owed, pending, PRICE, missed)


# --- AC5: retry -------------------------------------------------------------------------------

def test_retry_after_lost_response_preserves_one_plan_and_hold(world):
    w, db = world, world["db"]
    txns_before = _card_txns(db, w["card"])
    available = _credit(w)[0]
    key = str(uuid.uuid4())
    body = _body(w)

    first = _save(w, body, key)  # committed; its response is lost
    retry = _save(w, body, key)

    assert retry.content == first.content  # the stored answer, byte for byte
    assert _entry_ids(db, w["o"]) == [first.json()["id"]]
    assert _keys(db, w["o"], key) == 1
    assert _rows(db, first.json()["id"]) == []
    assert _card_txns(db, w["card"]) == txns_before
    assert _credit(w)[0] == _r2(available - PRICE)
    assert _credit(w)[3] == PRICE


# --- AC6: stale close day ---------------------------------------------------------------------

def test_changed_close_day_returns_422_without_writes(world):
    w, db, client = world, world["db"], world["client"]
    body = _body(w)  # built while the card closed on the 24th
    r = client.put(f"{API}/accounts/{w['card']}", json={"billing_cycle_start": 20},
                   headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    txns_before = _card_txns(db, w["card"])
    credit_before = _credit(w)
    key = str(uuid.uuid4())

    r = _save(w, body, key, expect=422)

    assert r.json()["detail"] == CLOSE_MESSAGE
    assert _entry_ids(db, w["o"]) == []
    assert _card_txns(db, w["card"]) == txns_before
    assert _keys(db, w["o"], key) == 0  # a failed save stores no answer
    assert _credit(w) == credit_before
    assert credit_before[3] == 0.0


# --- AC10: the Installments tab ---------------------------------------------------------------

def test_deferred_plan_reports_all_payments_left_and_next_charge(world):
    w = world
    entry_id = _save(w).json()["id"]

    row = _plan_row(w, entry_id)
    assert (row["name"], row["account_name"], row["currency"]) == ("Laptop", "Card C", "PHP")
    assert (row["payments_left"], row["payments_total"]) == (PAYMENTS, PAYMENTS)
    assert (row["next_charge"], row["effective_date"], row["missed"]) == (
        CHOSEN.isoformat(), CHOSEN.isoformat(), 0)
    assert (row["amount"], row["remaining_total"]) == (EACH, PRICE)
    assert (row["auto_post"], row["block_reason"]) == ("on", None)


# --- AC11: auto-post --------------------------------------------------------------------------

@pytest.mark.parametrize("first_run", ["page_open", "job"])
def test_page_open_and_scheduled_auto_post_respect_first_close_and_skip_reruns(world, first_run):
    w, db, mp = world, world["db"], world["monkeypatch"]
    entry_id = _save(w).json()["id"]

    # Before the chosen close: the purchase's own close, the close between, the day before.
    for day in (date(2026, 11, 24), date(2026, 12, 24), CHOSEN - timedelta(days=1)):
        _at(mp, day)
        body = _page_open(w)
        assert (body["posted"], body["entries"]) == (0, []), day
        assert _job(w) == {"dry_run": False, "posted": 0, "skipped": {}}, day
        assert _rows(db, entry_id) == [], day
        assert _state(db, entry_id) == (CHOSEN, PAYMENTS), day

    # On the chosen close: the first run records one payment.
    _at(mp, CHOSEN)
    available, owed, pending, hold, missed = _credit(w)
    assert hold == PRICE
    assert _run(w, first_run) == 1
    (row,) = _rows(db, entry_id)
    assert row[:4] == (CHOSEN, CHOSEN, True, EACH)
    assert _state(db, entry_id) == (date(2027, 2, 24), PAYMENTS - 1)
    # The hold drops by one payment and the balance rises by it: available credit is
    # not reduced twice.
    assert _credit(w) == (available, _r2(owed + EACH), pending, _r2(hold - EACH), missed)
    # On the chosen close's statement, and no other.
    assert (row[4], EACH) in _lines(w, CHOSEN)
    assert row[4] not in [t for t, _ in _lines(w, date(2026, 12, 24))]

    # Later runs that day, of both kinds, record nothing more.
    for minute, trigger in ((20, "page_open"), (25, "job"), (40, "page_open"), (45, "job")):
        _at(mp, CHOSEN, minute)
        assert _run(w, trigger) == 0, (minute, trigger)
    assert [r[4] for r in _rows(db, entry_id)] == [row[4]]
    assert _state(db, entry_id) == (date(2027, 2, 24), PAYMENTS - 1)
    assert _credit(w) == (available, _r2(owed + EACH), pending, _r2(hold - EACH), missed)


def test_earlier_statement_totals_and_minimum_due_are_unchanged(world):
    """Card D is Card C's twin (same rule, limit and charges) with no plan: every
    statement before the chosen close reads the same on both, figure for figure."""
    w, mp = world, world["monkeypatch"]
    twin = _card(w["client"], w["o"], w["checking"], "Card D")

    def earlier(statements: dict) -> dict:
        return {close: s for close, s in statements.items() if close < CHOSEN.isoformat()}

    def same_as_twin():
        closed, cycles = _closed(w), _cycles(w)
        assert earlier(closed) == earlier(_closed(w, twin))
        assert earlier(cycles) == earlier(_cycles(w, twin))
        return closed, cycles

    closed_0, cycles_0 = same_as_twin()
    assert list(closed_0) == ["2026-10-24"]
    assert closed_0["2026-10-24"]["owed"] == 3_000.0
    assert closed_0["2026-10-24"]["minimum_due"] is not None
    assert cycles_0["2026-11-24"]["is_closed"] is False

    _save(w)

    # Right after Save: the same figures.
    assert (_closed(w), _cycles(w)) == (closed_0, cycles_0)
    same_as_twin()

    # The day before the chosen close: three closed statements, none touched.
    _at(mp, CHOSEN - timedelta(days=1))
    closed_1, _ = same_as_twin()
    assert {k: (s["owed"], s["outstanding"], s["minimum_due"]["amount"],
                s["minimum_due"]["inputs"]["installments"], s["unposted_installments"])
            for k, s in closed_1.items()} == {
        "2026-10-24": (3_000.0, 3_000.0, 850.0, 0.0, 0),
        "2026-11-24": (2_000.0, 5_000.0, 1_700.0, 0.0, 0),
        "2026-12-24": (0.0, 5_000.0, 2_550.0, 0.0, 0)}
    assert closed_1["2026-10-24"]["minimum_due"] == closed_0["2026-10-24"]["minimum_due"]

    # The first payment posts on the chosen close; once that closes, the earlier ones
    # still read as before and the chosen one carries exactly one payment more.
    _at(mp, CHOSEN)
    assert _job(w)["posted"] == 1
    _at(mp, CHOSEN + timedelta(days=1))
    closed_2, _ = same_as_twin()
    assert sorted(earlier(closed_2)) == sorted(closed_1)
    assert {k: closed_2[k]["owed"] for k in closed_1} == {
        k: closed_1[k]["owed"] for k in closed_1}
    assert {k: closed_2[k]["minimum_due"] for k in closed_1} == {
        k: closed_1[k]["minimum_due"] for k in closed_1}
    chosen = CHOSEN.isoformat()
    assert _r2(closed_2[chosen]["owed"] - _closed(w, twin)[chosen]["owed"]) == EACH
    assert closed_2[chosen]["minimum_due"]["inputs"]["installments"] == EACH


def test_manual_payment_can_be_recorded_early(world):
    w, db, mp, client = world, world["db"], world["monkeypatch"], world["client"]
    entry_id = _save(w).json()["id"]
    available, owed, pending, hold, missed = _credit(w)

    # Mark paid, today, for the first payment (24 Jan).
    r = client.post(f"{API}/budget-entries/{entry_id}/materialize",
                    json={"occurrence_date": f"{CHOSEN.isoformat()}T00:00:00"},
                    headers=w["o"]["headers"])
    assert r.status_code == 201, r.text
    (paid,) = _rows(db, entry_id)
    assert paid[:4] == (CHOSEN, CHOSEN, True, EACH)
    assert _state(db, entry_id) == (date(2027, 2, 24), PAYMENTS - 1)
    assert _credit(w) == (available, _r2(owed + EACH), pending, _r2(hold - EACH), missed)

    # Charged, today, for the second (24 Feb): one pending row.
    r = client.post(f"{API}/budget-entries/{entry_id}/materialize",
                    json={"occurrence_date": "2027-02-24T00:00:00", "is_posted": False},
                    headers=w["o"]["headers"])
    assert r.status_code == 201, r.text
    rows = _rows(db, entry_id)
    assert [r[:4] for r in rows] == [(CHOSEN, CHOSEN, True, EACH),
                                     (date(2027, 2, 24), date(2027, 2, 24), False, EACH)]
    assert _state(db, entry_id) == (date(2027, 3, 24), PAYMENTS - 2)
    assert _credit(w)[3] == _r2(hold - 2 * EACH)
    plan = _plan_row(w, entry_id)
    assert (plan["payments_left"], plan["payments_total"], plan["next_charge"]) == (
        PAYMENTS - 2, PAYMENTS, "2027-03-24")

    # Auto-post on the chosen close finds nothing left to record for it.
    _at(mp, CHOSEN)
    assert _job(w)["posted"] == 0
    assert _page_open(w)["posted"] == 0
    assert [r[4] for r in _rows(db, entry_id)] == [r[4] for r in rows]
    assert _state(db, entry_id) == (date(2027, 3, 24), PAYMENTS - 2)


def test_missed_first_close_catches_up_once_on_the_chosen_close(world):
    w, db, mp = world, world["db"], world["monkeypatch"]
    entry_id = _save(w).json()["id"]

    # No run on the chosen close; the next one is two days later, before the next close.
    _at(mp, CHOSEN + timedelta(days=2))
    body = _page_open(w)
    assert (body["posted"], body["entries"]) == (
        1, [{"entry_id": entry_id, "posted": 1, "skipped_reason": None}])
    (row,) = _rows(db, entry_id)
    assert row[:4] == (CHOSEN, CHOSEN, True, EACH)
    assert _state(db, entry_id) == (date(2027, 2, 24), PAYMENTS - 1)
    assert (row[4], EACH) in _lines(w, CHOSEN)

    for minute, trigger in ((20, "job"), (40, "page_open")):
        _at(mp, CHOSEN + timedelta(days=2), minute)
        assert _run(w, trigger) == 0, trigger
    assert [r[4] for r in _rows(db, entry_id)] == [row[4]]
    assert _state(db, entry_id) == (date(2027, 2, 24), PAYMENTS - 1)


# --- AC13: one month --------------------------------------------------------------------------

def test_deferred_one_month_save_creates_one_payment_without_transaction(world):
    w, db, mp = world, world["db"], world["monkeypatch"]
    first = date(2026, 12, 24)
    txns_before = _card_txns(db, w["card"])
    available = _credit(w)[0]

    saved = _save(w, _body(w, first=first, payments=1, amount=PRICE, final=PRICE)).json()

    assert (saved["next_occurrence"][:10], saved["anchor_day"], saved["max_occurrences"]) == (
        first.isoformat(), CLOSE_DAY, 1)
    row = _entry(db, saved["id"])
    assert row.installment_reviewed_at is not None and row.auto_post_enabled is True
    assert _rows(db, saved["id"]) == []
    assert _card_txns(db, w["card"]) == txns_before
    assert _credit(w)[0] == _r2(available - PRICE)
    assert _credit(w)[3] == PRICE
    plan = _plan_row(w, saved["id"])
    assert (plan["payments_left"], plan["payments_total"], plan["next_charge"]) == (
        1, 1, first.isoformat())

    _at(mp, first)
    assert _job(w)["posted"] == 1
    assert [r[:4] for r in _rows(db, saved["id"])] == [(first, first, True, PRICE)]
    assert _entry(db, saved["id"]).max_occurrences == 0
    assert _job(w)["posted"] == 0
    assert len(_rows(db, saved["id"])) == 1


# --- AC14: the cycle removed while the form was open ------------------------------------------

def test_removed_cycle_preserves_selected_date_and_blocks_auto_post(world):
    w, db, mp, client = world, world["db"], world["monkeypatch"], world["client"]
    body = _body(w)  # built while the card had its cycle
    r = client.put(f"{API}/accounts/{w['card']}",
                   json={"billing_cycle_start": None, "due_date": None},
                   headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    txns_before = _card_txns(db, w["card"])

    saved = _save(w, body).json()

    assert (saved["next_occurrence"][:10], saved["anchor_day"], saved["max_occurrences"]) == (
        CHOSEN.isoformat(), CLOSE_DAY, PAYMENTS)
    row = _entry(db, saved["id"])
    assert row.installment_reviewed_at is None and row.auto_post_enabled is False
    assert _rows(db, saved["id"]) == []
    assert _card_txns(db, w["card"]) == txns_before
    plan = _plan_row(w, saved["id"])
    assert (plan["auto_post"], plan["next_charge"], plan["payments_left"]) == (
        "unreviewed", CHOSEN.isoformat(), PAYMENTS)

    _at(mp, CHOSEN + timedelta(days=2))
    assert _job(w) == {"dry_run": False, "posted": 0, "skipped": {}}
    assert _page_open(w)["posted"] == 0
    assert _rows(db, saved["id"]) == []
    # Even reviewed and switched on (no writer does this here), it is blocked while the
    # card has no statement cycle.
    db.execute(text("UPDATE budget_entries SET installment_reviewed_at = now(), "
                    "auto_post_enabled = true WHERE id = :id"), {"id": saved["id"]})
    db.commit()
    assert _job(w) == {"dry_run": False, "posted": 0, "skipped": {"no_statement_cycle": 1}}
    assert _rows(db, saved["id"]) == []
    assert _state(db, saved["id"]) == (CHOSEN, PAYMENTS)
