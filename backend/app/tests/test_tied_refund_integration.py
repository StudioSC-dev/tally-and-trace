"""A refund tied to a bill is no payment of it (STU-1027).

"Water" is a monthly bill of 1,000 due October 5, on a shared account, and today is October 18.
Its owner ties 300 coming in to that date by hand. Autopay and every press pay the bill as if the
refund wasn't there, the lists and the forecast keep it with its full amount, and the refund
itself stays as it is. Skips without a database.
"""
import uuid
from datetime import date, datetime

import pytest
from sqlalchemy import text

from app.tests import test_close_day_change as close_day
from app.tests import test_held_payment_integration as held_payment
from app.tests import test_mcp_transport_integration as transport
from app.tests.conftest import API, sw_db_reachable, sw_post
from app.tests.test_held_payment_integration import (
    NOV, OCT, RUNS, _due_row, _hold, _mark, _occurrences, _reason, _stored, _water)
from app.tests.test_installment_redate import _txn
from app.tests.test_mcp_read_tools_integration import token_for, tool
from app.tests.test_paid_elsewhere_integration import (
    _autopay_on, _balance, _bill_account, _next, _press, _rows, _shared_card)
from app.tests.test_recurring_missed_integration import _account, _entry, _missed, _snapshot
from app.tests.test_settlement_autopay_integration import _flag

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

home = held_payment.home
world = close_day.world
mcp_client = transport.mcp_client
mcp_on = transport.mcp_on

REFUND = pytest.mark.parametrize("posted", [False, True], ids=["held", "posted"])
CAPPED = {"end_mode": "after_occurrences", "max_occurrences": 6}


def _refund(home, entry_id, posted, account=None, day=OCT) -> int:
    """300 coming in on the bill's own account, tied to it by hand."""
    return _hold(home, entry_id, day, account or _bill_account(home, entry_id), amount=300,
                 transaction_type="credit", posted=posted)


def _row(home, txn_id) -> tuple:
    """The stored transaction, whole."""
    home["db"].rollback()
    return tuple(home["db"].execute(text("SELECT * FROM transactions WHERE id = :t"),
                                    {"t": txn_id}).one())


def _others(home, entry_id, *known) -> list:
    """``(account, day, posted, type, amount)`` of the rows tied to the bill but ``known``."""
    home["db"].rollback()
    return [(row[1], row[2], row[3], row[4], float(row[5])) for row in home["db"].execute(text(
        "SELECT id, account_id, coalesce(occurrence_date, transaction_date)::date::text, "
        "is_posted, lower(transaction_type::text), amount FROM transactions "
        "WHERE budget_entry_id = :e ORDER BY id"), {"e": entry_id}) if row[0] not in known]


def _paid(home, entry_id) -> int:
    r = home["client"].get(f"{API}/budget-entries/{entry_id}", headers=home["a"]["headers"])
    assert r.status_code == 200, r.text
    return r.json()["occurrences_paid"]


# --- AC1, AC2: autopay ------------------------------------------------------------------------

def _turned_on(home, water, who) -> None:
    r = _press(home, who, f"{water}/auto-post", {"enabled": True, "expected_due": 1})
    assert (r.status_code, r.json()["auto_post_enabled"]) == (200, True), r.text


STARTS = {**RUNS,
          "turned_on_by_maker": lambda home, water: _turned_on(home, water, "a"),
          "turned_on_by_editor": lambda home, water: _turned_on(home, water, "b")}
# The bill's account and the refund's. An editor reads only the shared bill.
PLACES = {"shared": ("joint", "joint"), "not_shared": ("peso", "peso"),
          "not_shared_refund_elsewhere": ("peso", "a_private")}


@REFUND
@pytest.mark.parametrize("place, start", [
    (place, start) for place in PLACES for start in STARTS
    if place == "shared" or "editor" not in start])
def test_autopay_pays_a_date_that_has_a_refund(home, place, start, posted):
    account, refund_on = (home[name] for name in PLACES[place])
    water = _water(home, account=account)
    refund = _refund(home, water, posted, refund_on)
    if not start.startswith("turned_on"):
        _autopay_on(home, water)
    before, balance = _row(home, refund), _balance(home, account)

    STARTS[start](home, water)

    assert _others(home, water, refund) == [(account, OCT, True, "debit", 1_000)]
    assert (_balance(home, account), _next(home, water)) == (balance - 1_000, NOV)
    assert _row(home, refund) == before
    after = _stored(home)
    STARTS["job"](home, water)
    STARTS["maker_opens_the_page"](home, water)
    assert _stored(home) == after


BESIDE = {  # The payment's account, whether it is posted, and the run's (posted, reason)
    "held_here": ("joint", False, (1, None)), "posted_here": ("joint", True, (0, None)),
    "posted_elsewhere": ("a_private", True, (0, None)),
    "held_elsewhere": ("a_private", False, (0, "planned_payment"))}


@REFUND
@pytest.mark.parametrize("beside", BESIDE)
@pytest.mark.parametrize("start", ["job", "maker_posts_now"])
def test_autopay_with_a_refund_beside_a_payment(home, start, beside, posted):
    account, paid, said = BESIDE[beside]
    water = _water(home)
    refund = _refund(home, water, posted)
    payment = _hold(home, water, account=home[account], posted=paid)
    _autopay_on(home, water)
    before, balance = _row(home, refund), _balance(home, home["joint"])

    assert _reason(STARTS[start](home, water), water)[:2] == said

    waits = beside == "held_elsewhere"
    assert _others(home, water, refund) == [(home[account], OCT, not waits, "debit", 1_000)]
    assert {row[0] for row in _rows(home, water)} == {refund, payment}
    assert _next(home, water) == (OCT if waits else NOV)
    assert _balance(home, home["joint"]) == balance - (1_000 if beside == "held_here" else 0)
    assert _row(home, refund) == before


# --- AC3: a press -----------------------------------------------------------------------------

def _post_all(home, water, _) -> tuple:
    r = _press(home, "a", f"{water}/materialize-due")
    return r.status_code, [(row["occurrence_date"], row["outcome"]) for row in r.json()["results"]]


def _connector(home, water, client) -> tuple:
    token = token_for(home["db"], home["a"], "read,write")
    _, _, said = tool(client, token, "mark_bill_paid", {
        "request_id": str(uuid.uuid4()), "entry_id": water, "occurrence_date": OCT})
    return said["status"], said["outcome"]


def _mark_paid(**sent):
    def press(home, water, _) -> tuple:
        r = _mark(home, water, **sent)
        return r.status_code, r.headers.get("X-Occurrence-Outcome") or r.json()["detail"]
    return press


CHARGED, RECORDED = ("This occurrence is already charged; post it on the Activity page",
                     "This occurrence is already recorded")
PRESSES = {  # The press, and what it says alone, beside a held payment and beside a posted one
    "post_all": (_post_all, (200, [(OCT, "created")]), (200, [(OCT, "posted_pending")]),
                 (200, [(OCT, "already_posted")])),
    "connector": (_connector, ("recorded", "created"), ("recorded", "posted_pending"),
                  ("recorded", "already_posted")),
    "confirmed": (_mark_paid(shown=1_000), (201, "created"), (200, "posted_pending"),
                  (200, "already_posted")),
    "unconfirmed": (_mark_paid(), (201, "created"), (200, "posted_pending"),
                    (200, "already_posted")),
    "charged": (_mark_paid(is_posted=False), (201, "created"), (409, CHARGED), (409, RECORDED))}


@REFUND
@pytest.mark.parametrize("beside", ["alone", "held", "posted"])
@pytest.mark.parametrize("press", PRESSES)
def test_every_press_ignores_a_refund(home, mcp_client, mcp_on, press, beside, posted):
    """What each does and says without the refund, and the same with it."""
    act, *said = PRESSES[press]
    # Charged is refused beside a payment, and the app's Mark paid finds the date paid already.
    stays = beside != "alone" and press == "charged" or (press, beside) == ("confirmed", "posted")
    seen = []
    for tied in (False, True):
        account = _shared_card(home) if press == "charged" else home["joint"]
        water = _water(home, account=account,
                       **({"billing_kind": "bill"} if press == "charged" else {}))
        refund = _refund(home, water, posted) if tied else None
        payment = (None if beside == "alone" else
                   _hold(home, water, account=account, posted=beside == "posted"))
        before = refund and _row(home, refund)
        balance = _balance(home, account)
        answer = act(home, water, mcp_client)
        assert (refund and _row(home, refund)) == before
        if payment:  # the same row, still tied to the bill on its account
            assert [row for row in _rows(home, water) if row[0] != refund] == [
                (payment, account, OCT, beside == "posted" or press != "charged")]
        seen.append((answer, [row[1:] for row in _others(home, water, refund)],
                     _balance(home, account) - balance, _next(home, water)))

    assert seen[0] == seen[1]
    answer, rows, spent, following = seen[1]
    assert answer == said[["alone", "held", "posted"].index(beside)]
    assert rows == [(OCT, beside == "posted" or press != "charged", "debit", 1_000)]
    assert spent == (0 if press == "charged" or beside == "posted" else -1_000)
    assert following == (OCT if stays else NOV)


# --- AC4: a card installment ------------------------------------------------------------------

@REFUND
@pytest.mark.parametrize("how", ["reviewed_job", "review"])
def test_an_installment_ignores_a_refund(home, how, posted):
    """A phone in 1,000 a month with 6 payments left, and the same without a refund."""
    counts = []
    for tied in (True, False):
        card = _shared_card(home)
        plan = _water(home, account=card, **CAPPED)
        refund = _refund(home, plan, posted) if tied else None
        before, start = refund and _row(home, refund), _paid(home, plan)
        balance = _balance(home, card)
        if how == "reviewed_job":
            _flag(home["db"], plan, reviewed=True)
            assert _reason(RUNS["job"](home, plan), plan)[:2] == (1, None)
        else:
            r = home["client"].get(f"{API}/budget-entries/{plan}/auto-post-review",
                                   headers=home["a"]["headers"])
            assert r.json()["missed"] == [
                {"occurrence_date": OCT, "linked": None, "not_recorded": None}]
            r = _press(home, "a", f"{plan}/auto-post-review", {
                k: r.json()[k] for k in ("entry_version", "review_token")})
            assert r.status_code == 200, r.text
        assert _others(home, plan, refund) == [(card, OCT, True, "debit", 1_000)]
        assert (refund and _row(home, refund)) == before
        assert _balance(home, card) == balance - 1_000
        home["db"].rollback()
        left = home["db"].execute(text("SELECT max_occurrences FROM budget_entries WHERE id = :e"),
                                  {"e": plan}).scalar_one()
        counts.append((start, _paid(home, plan), left, _next(home, plan)))
    assert counts == [(0, 1, 5, NOV)] * 2


@REFUND
def test_an_installment_ignores_a_refund_on_a_new_close_day(world, posted):
    """The card's closing day goes from the 14th to the 15th. The charges move with it, and
    a refund keeps its two dates and its tie."""
    db, me, card, plan = world["db"], world["me"], world["card"], world["entry"]
    # One dated on a close, and one tied to the plan's own date.
    refunds = [_txn(db, me, card, date(2026, 11, 14), entry=plan, amount=300, posted=posted,
                    occurrence=None),
               _txn(db, me, card, date(2026, 11, 17), entry=plan, amount=300, posted=posted,
                    occurrence=datetime(2026, 12, 14))]
    db.execute(text("UPDATE transactions SET transaction_type = 'credit' WHERE id = ANY(:i)"),
               {"i": refunds})
    db.commit()

    def dates(ids) -> list:
        db.rollback()
        return db.execute(text(
            "SELECT transaction_date::date::text, occurrence_date::date::text, budget_entry_id "
            "FROM transactions WHERE id = ANY(:i) ORDER BY id"), {"i": ids}).all()

    before = dates(refunds)
    result = close_day._run(card, 15, accept=True)

    assert result.status == "changed", result.lines()
    assert dates(world["paid"]) == [(day, day, plan) for day in ("2026-10-15", "2026-11-15")]
    assert dates(refunds) == before and before[0][2] == plan


# --- AC5: the lists ---------------------------------------------------------------------------

def _to_post(home, who, txn_id) -> tuple:
    """How often Due and Activity have the unposted row, as money coming in."""
    client, headers = home["client"], home[who]["headers"]
    due = client.get(f"{API}/dashboard/due", headers=headers).json()
    activity = client.get(f"{API}/transactions/", headers=headers,
                          params={"is_posted": False, "limit": 100}).json()
    found = [[(row["transaction_type"], row["amount"]) for row in rows if row["id"] == txn_id]
             for rows in (due["unposted"]["items"] + due["linked_pending"], activity["items"])]
    return tuple(found)


@REFUND
@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
def test_the_lists_ignore_a_refund(home, who, posted):
    water = _water(home)
    _autopay_on(home, water)
    refund = _refund(home, water, posted)

    def seen() -> tuple:
        row = _missed(_snapshot(home["client"], home[who]))[water]
        due = _due_row(home, water, who)
        return (row["count"], row["to_pay_count"], row["amount"], row["pending_transaction_ids"],
                _occurrences(home, water, who)[OCT]["linked"],
                (due["state"], due["due_count"], due["postable_count"]))

    assert seen() == (1, 1, 1_000, [], None, ("on", 1, 1))
    once = [] if posted else [("credit", 300)]
    assert _to_post(home, who, refund) == (once, once)

    payment = _hold(home, water, account=home["joint"])
    named = [payment] if who == "a" else []  # an editor's list names only what they may post
    assert seen() == (1, 0, None, named, "pending", ("on", 1, 1))
    assert _to_post(home, who, refund) == (once, once)


@REFUND
@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
def test_the_lists_ignore_a_refund_on_a_card(home, who, posted):
    """The charge is in the card's next bill, less the 300 that came in."""
    card = _shared_card(home)
    water = _water(home, account=card, billing_kind="bill")
    _refund(home, water, posted)
    body = _snapshot(home["client"], home[who])
    charge, = [row for group in body["card_charges"] for row in group["missed"]]
    assert (charge["entry_id"], charge["count"], charge["pending_transaction_ids"]) == (
        water, 1, [])
    assert [row["amount"] for row in body["payables"] if row["source"] == "statement"] == [700]


# --- AC6: the forecast ------------------------------------------------------------------------

@REFUND
def test_the_forecast_ignores_a_refund(home, posted):
    """Water is due October 25. The month and what is coming up are as without the refund, and a
    held one is there once, as 300 coming in."""
    later = "2026-10-25"
    water = _water(home, later)

    def seen() -> tuple:
        body = _snapshot(home["client"], home["a"])
        month = body["forecast_next_3_months"][0]
        return (month["expenses"], month["net"], month["unposted_expenses"],
                [row["amount"] for row in body["payables"] if row["name"] == "Water"],
                sorted(row["amount"] for row in body["upcoming_this_month"]
                       if row["name"] == "Water"))

    without = seen()
    assert without[0] == 1_000 and without[3:] == ([1_000], [1_000])
    _refund(home, water, posted, day=later)
    expected = (without if posted
                else (1_000, without[1] + 300, -300, [1_000], [300, 1_000]))
    assert seen() == expected


# --- AC7: what still counts -------------------------------------------------------------------

@pytest.mark.parametrize("bill, kind, counts", [
    ("expense", "debit", True), ("income", "credit", True), ("income", "debit", True),
    ("transfer", "transfer", True), ("transfer", "debit", True), ("transfer", "credit", False)])
@REFUND
def test_what_still_stands_for_a_date(home, bill, kind, counts, posted):
    client, a, peso = home["client"], home["a"], home["peso"]
    savings = _account(client, a, "Savings", "savings", 0)
    entry = _entry(client, a, peso, OCT, "Water", **{
        "expense": {}, "income": {"entry_type": "income"},
        "transfer": {"transfer_to_account_id": savings}}[bill])
    legs = ({"transfer_from_account_id": peso, "transfer_to_account_id": savings}
            if kind == "transfer" else {})
    sw_post(client, a, "/transactions/", {
        "account_id": peso, "transaction_type": kind, "amount": 1_000, "description": "Water",
        "transaction_date": f"{OCT}T00:00:00", "is_posted": posted, "budget_entry_id": entry,
        **legs})
    linked = ("posted" if posted else "pending") if counts else None
    assert _occurrences(home, entry)[OCT]["linked"] == linked
    row = _missed(_snapshot(client, a)).get(entry)
    assert (row is None) if counts and posted else row["unlinked_count"] == (0 if counts else 1)
