"""The saved settings of the spending estimate (STU-980): ``/forecast/estimate-settings``
and what ``GET /forecast/timeline?estimate=1`` does with them.

The books are STU-979's (``test_spending_estimate.py``): today is 1 June 2027 in Manila,
the period is June and January to May are its history. Every figure is made up.
"""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import text

from app.models.category import Category
from app.models.estimate_settings import (
    EstimateEntryChoice, EstimateLeftOutCategory, EstimateSetting,
)
from app.models.transaction import Transaction
from app.tests.conftest import API, PRIVATE, sw_db_reachable, sw_share
from app.tests.test_everyday_spending import _change, _statements
from app.tests import test_spending_estimate as estimate_books

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

Home, _today = estimate_books.Home, estimate_books._today
home = estimate_books.home  # the fixture
_source, _names = estimate_books._source, estimate_books._names

PATH = "/forecast/estimate-settings"
EMPTY = {"mode": "default", "adjust": 0, "categories_left_out": [], "entries": []}
TABLES = (EstimateSetting, EstimateLeftOutCategory, EstimateEntryChoice)


def _call(home, method, path="", who=None, expect=200, **kwargs):
    r = home.client.request(method, f"{API}{PATH}{path}",
                            headers=(who or home.who)["headers"], **kwargs)
    assert r.status_code == expect, (method, path, r.status_code, r.text[:300])
    return r.json()


def _get(home, who=None):
    return _call(home, "GET", who=who)


def _save(home, who=None, **changes):
    return _call(home, "PATCH", who=who, json=changes)


def _choose(home, txn, choice="leave_out", who=None, **kwargs):
    return _call(home, "PUT", f"/entries/{txn}", who=who, json={"choice": choice}, **kwargs)


def _clear(home, txn, who=None, **kwargs):
    return _call(home, "DELETE", f"/entries/{txn}", who=who, **kwargs)


def _leave(home, category, who=None, **kwargs):
    return _call(home, "PUT", f"/categories/{category}", who=who, **kwargs)


def _restore(home, category, who=None, **kwargs):
    return _call(home, "DELETE", f"/categories/{category}", who=who, **kwargs)


def _stored(db, who):
    db.rollback()
    return [db.query(model).filter(model.user_id == who["id"]).count() for model in TABLES]


def _version(db):
    db.rollback()
    return db.execute(text("SELECT version FROM data_version WHERE id = 1")).scalar_one()


# --- AC1 -------------------------------------------------------------------------------------


def test_saved_per_user(home, sw_people):
    bea = sw_people("Bea", "Partner")
    assert _save(home, mode="on", adjust=10) == {**EMPTY, "mode": "on", "adjust": 10}
    # One that isn't sent stays as saved.
    assert _save(home, adjust=-30)["mode"] == "on"
    assert _save(home, mode="off")["adjust"] == -30
    assert _save(home) == {**EMPTY, "mode": "off", "adjust": -30}
    assert _get(home, bea) == EMPTY
    _save(home, who=bea, adjust=30)
    assert _get(home) == {**EMPTY, "mode": "off", "adjust": -30}
    assert _get(home, bea) == {**EMPTY, "adjust": 30}


def test_first_read_does_not_write(home):
    before = _version(home.db)
    assert _get(home) == EMPTY
    assert _save(home) == EMPTY  # nothing sent
    assert _stored(home.db, home.who) == [0, 0, 0]
    assert _version(home.db) == before


@pytest.mark.parametrize("body", [
    {"mode": "sometimes"}, {"mode": None}, {"adjust": -31}, {"adjust": 31}, {"adjust": 1.5},
    {"adjust": "5"}, {"adjust": None}, {"adjustment": 5}, {"mode": "off", "adjust": 31},
])
def test_invalid_settings_are_rejected(home, body):
    saved = _save(home, mode="on", adjust=7)
    _call(home, "PATCH", expect=422, json=body)
    assert _get(home) == saved


# --- AC4 -------------------------------------------------------------------------------------


def test_same_moment_saves_leave_one_row(home, sw_client):
    """Two of the same request at once: no error, one row."""
    bought = home.buy(100, "05-10", category_id=home.food)
    requests = [("PUT", f"/entries/{bought}", {"choice": "leave_out"}),
                ("PUT", f"/categories/{home.food}", None),
                ("PATCH", "", {"adjust": 5})]
    with ThreadPoolExecutor(2) as pool:
        for _ in range(10):
            for method, path, body in requests:
                together = Barrier(2)

                def send():
                    together.wait()
                    return sw_client.request(method, f"{API}{PATH}{path}",
                                             headers=home.who["headers"], json=body)

                got = [f.result() for f in [pool.submit(send), pool.submit(send)]]
                assert [r.status_code for r in got] == [200, 200], [r.text for r in got]
            assert _stored(home.db, home.who) == [1, 1, 1]
            # From nothing each time: the race is on the insert.
            for model in TABLES:
                home.db.query(model).filter(model.user_id == home.who["id"]).delete()
            home.db.commit()


# --- AC6 -------------------------------------------------------------------------------------


def test_settings_reply_uses_transaction_view(home, sw_people):
    vic, ed = sw_people("Vic", "Viewer"), sw_people("Ed", "Editor")
    sw_share(home.db, home.bank, vic["id"], "viewer")
    sw_share(home.db, home.bank, ed["id"], "editor")
    other = home.account(f"{PRIVATE} savings")
    loan = home.account(f"{PRIVATE} loan", "loan")
    bought = home.buy(100, "05-10", category_id=home.food, description="Shoes")
    moved = home.move(70, "05-11", other, fee=3, description=f"{PRIVATE} move")
    paid = home.move(50, "05-12", loan, fee=5, loan_payment_kind="scheduled",
                     description=f"{PRIVATE} payment")
    for who in (None, vic, ed):
        for txn in (bought, moved, paid):
            _choose(home, txn, who=who)

    def seen(who):
        """Each entry is what the caller's transaction view says, field for field."""
        entries = _get(home, who)["entries"]
        assert [e["transaction_id"] for e in entries] == [bought, moved, paid]
        for entry in entries:
            r = home.client.get(f"{API}/transactions/{entry['transaction_id']}",
                                headers=(who or home.who)["headers"])
            view = r.json()
            assert entry["amount"] == float(view["amount"])
            assert entry["currency"] == view["currency"]
            assert entry["description"] == view.get("display_description",
                                                    view.get("description"))
            if view["view"] == "limited":
                assert (entry["account_id"], entry["account_name"]) == (
                    view["account"]["id"], view["account"]["name"])
                assert entry["category"] == view["category_name"]
                assert entry["category_id"] is None
        return {e["transaction_id"]: e for e in entries}

    mine = seen(None)
    assert mine[bought] == {
        "transaction_id": bought, "choice": "leave_out", "date": "2027-05-10", "amount": 100.0,
        "currency": "PHP", "description": "Shoes", "account_id": home.bank,
        "account_name": "Bank", "category_id": home.food, "category": "Food"}
    assert mine[paid]["amount"] == 50.0 and mine[paid]["account_id"] == home.bank

    shared = seen(ed)
    r = home.client.get(f"{API}/transactions/{bought}", headers=ed["headers"])
    assert r.json()["view"] == "shared_full"
    assert shared[bought] == {**mine[bought], "category_id": None}

    theirs = seen(vic)
    assert (theirs[bought]["category_id"], theirs[bought]["category"]) == (None, "Food")
    assert theirs[moved]["description"] == "Transfer"
    # A payment into a loan they aren't shown: the whole amount, a neutral label.
    assert (theirs[paid]["amount"], theirs[paid]["description"]) == (55.0, "Loan payment")
    for who in (vic, ed):
        assert PRIVATE not in str(_get(home, who))


# --- AC7 -------------------------------------------------------------------------------------


def test_choice_needs_access(home, sw_people):
    vic = sw_people("Vic", "Viewer")
    theirs = Home(home.db, vic, home.client)
    bought = home.buy(100, "05-10")
    income, transfer = home.category("Pay", "income"), home.category("Moves", "transfer")
    gone = home.category("Gone")
    _change(home.db, Category, gone, is_active=False)

    for send in (lambda i, who: _choose(home, i, who=who, expect=404),
                 lambda i, who: _clear(home, i, who=who, expect=404)):
        missing = send(2_000_000_000, vic)
        assert send(bought, vic) == missing == {"detail": "Transaction not found"}
    for send in (lambda i, who=None: _leave(home, i, who=who, expect=404),
                 lambda i, who=None: _restore(home, i, who=who, expect=404)):
        missing = send(2_000_000_000)
        assert missing == {"detail": "Category not found"}
        for refused in (theirs.food, income, transfer, gone):
            assert send(refused) == missing, refused
        assert send(home.food, vic) == missing
    assert _stored(home.db, vic) == _stored(home.db, home.who) == [0, 0, 0]
    # Signed out, every route says so.
    for method, path in (("GET", ""), ("PATCH", ""), ("POST", "/reset"),
                         ("PUT", "/categories/1"), ("DELETE", "/categories/1"),
                         ("PUT", "/entries/1"), ("DELETE", "/entries/1")):
        assert home.client.request(method, f"{API}{PATH}{path}").status_code == 401
    # Reading is enough to choose.
    sw_share(home.db, home.bank, vic["id"], "viewer")
    assert [e["transaction_id"] for e in _choose(home, bought, who=vic)["entries"]] == [bought]


# --- What the estimate does with them --------------------------------------------------------


def _taken(found):
    """Each past entry's total by why it was left out."""
    return {row["reason"]: (row["entries"], row["amount"])
            for row in _source(found)["left_out"]}


def _total(found):
    return _source(found)["purchases"]["total"]


def _level(found):
    return _source(found)["everyday_level"]


def _listed(found):
    return [e["transaction_id"] for e in _source(found)["monthly_repeats"]]


# --- AC2 -------------------------------------------------------------------------------------


def test_saved_and_sent_adjustment(home):
    home.spends(3_000)
    assert (home.ask()["adjust"], _total(home.ask())) == (0, 3_000)
    _save(home, adjust=10)
    for sent, used, total in (({}, 10, 3_300), ({"adjust": 0}, 0, 3_000),
                              ({"adjust": -20}, -20, 2_400), ({}, 10, 3_300)):
        found = home.ask(**sent)
        assert (found["adjust"], _total(found)) == (used, total), sent
    assert _get(home)["adjust"] == 10
    tag = home.ask(tag=2_000_000_000)
    assert tag["adjust"] == 10 and home.ask(tag=2_000_000_000, adjust=0)["adjust"] == 0


@pytest.mark.parametrize("mode, rough, ok", [
    ("default", False, True), ("on", True, True), ("off", False, False)])
def test_default_follows_history(home, mode, rough, ok):
    """Two full months are a rough guess, three are ok."""
    if mode != "default":
        _save(home, mode=mode)
    dollars = home.account("Dollars", currency="USD")
    home.spends(3_000, months=(3, 4, 5))
    home.opened(dollars, "USD", "2027-03-15")  # April is its first full month
    home.spends(50, dollars, months=(4, 5), currency="USD")
    # The pesos' book: opened in December, so five months.
    found = home.ask()
    assert [(s["currency"], s["status"], s["months_used"], s["counts_by_default"])
            for s in found["by_currency"]] == [
        ("PHP", "ok", 5, ok), ("USD", "rough_guess", 2, rough)]
    # Three months exactly.
    home.opened(dollars, "USD", "2027-02-15")
    assert [(s["status"], s["months_used"], s["counts_by_default"])
            for s in home.ask()["by_currency"]] == [("ok", 5, ok), ("ok", 3, ok)]


@pytest.mark.parametrize("mode", ["default", "on", "off"])
def test_unavailable_never_counts(home, mode):
    _save(home, mode=mode)
    euros = home.account("Euros", currency="EUR")
    home.holds(euros, 1_000)
    home.spends(3_000)
    home.opened(euros, "EUR", "2027-05-10")
    for params, statuses in (
            ({}, {"PHP": "ok", "EUR": "not_enough_history"}),
            ({"tag": 2_000_000_000}, {"PHP": "not_available", "EUR": "not_available"})):
        got = {s["currency"]: s for s in home.ask(**params)["by_currency"]}
        assert {c: s["status"] for c, s in got.items()} == statuses
        assert [s["counts_by_default"] for s in got.values()
                if s["status"] != "ok"] == [False] * (1 if not params else 2)


# --- AC3 -------------------------------------------------------------------------------------


def test_categories_left_out(home):
    travel, savings = home.category("Travel"), home.account("Savings")
    wallet = home.wallet()
    home.spends(3_000)
    home.spends(900, months=(1, 2, 3, 4, 5), category_id=travel)
    # A top-up with the category, a fee with it, and a refund of it.
    for month in (3, 4, 5):
        home.move(200 + month, f"{month:02}-05", wallet, category_id=travel, fee=month)
        home.move(100 + month, f"{month:02}-25", savings, category_id=travel, fee=month)
    home.credit(150, "05-28", category_id=travel)
    before = home.ask()
    assert "Travel" in _names(_source(before))

    assert _leave(home, travel)["categories_left_out"] == [{"category_id": travel, "name": "Travel"}]
    _leave(home, travel)  # twice is once
    after = home.ask()
    source = _source(after)
    assert _names(source) == {"Food": 3_000.0} and source["one_offs"] == []
    assert (source["everyday_level"], _total(after)) == (3_000, 3_000)
    # Ten purchases, the refund, three top-ups and three moves to savings (their fees).
    assert _taken(after)["left_out"] == (17, 5_574.0)

    # A planned purchase in it lowers nothing: it has no estimate of its own. In a category
    # that counts, it does.
    home.buy(500, "06-15", is_posted=False, category_id=travel)
    assert _total(home.ask()) == 3_000
    assert _source(home.ask())["months"][0]["planned"] == 0
    home.buy(400, "06-16", is_posted=False, category_id=home.food)
    assert _total(home.ask()) == 2_600

    assert _restore(home, travel)["categories_left_out"] == []
    restored = _source(home.ask())
    assert _names(restored)["Travel"] == _names(_source(before))["Travel"]
    assert restored["months"][0]["planned"] > 400  # Travel's planned 500 counts again

    # A planned top-up or fee in it lowers nothing either, though other categories still
    # build "Money to wallets" and "Transfer fees".
    for month in (3, 4, 5):
        home.move(100 + month, f"{month:02}-07", wallet)
        home.move(50 + month, f"{month:02}-23", savings, fee=20 + month)
    _leave(home, travel)
    unplanned = home.ask()
    assert {"Money to wallets", "Transfer fees"} <= set(_names(_source(unplanned)))
    assert _source(unplanned)["months"][0]["planned"] == 400
    top_up = home.move(80, "06-18", wallet, is_posted=False, category_id=travel)
    fee = home.move(60, "06-19", savings, fee=9, is_posted=False, category_id=travel)
    found = home.ask()
    assert _source(found)["months"] == _source(unplanned)["months"]
    assert _total(found) == _total(unplanned)
    # In a category that counts, the same two do.
    for txn in (top_up, fee):
        _change(home.db, Transaction, txn, category_id=home.food)
    assert _source(home.ask())["months"][0]["planned"] == 489


def test_reset(home):
    home.spends(3_000)
    bought = home.buy(100, "05-10", category_id=home.food)
    _save(home, mode="off", adjust=20)
    _leave(home, home.food)
    _choose(home, bought)
    got = _call(home, "POST", "/reset")
    assert (got["mode"], got["adjust"], got["categories_left_out"]) == ("off", 0, [])
    assert [(e["transaction_id"], e["choice"]) for e in got["entries"]] == [(bought, "leave_out")]
    assert _get(home) == got
    assert _total(home.ask()) == 3_000


def test_reset_with_nothing_saved(home):
    assert _call(home, "POST", "/reset") == EMPTY
    assert _stored(home.db, home.who) == [0, 0, 0]


# --- AC4 -------------------------------------------------------------------------------------


def test_leave_out_each_kind(home):
    card, savings, wallet = home.billed(), home.account("Savings"), home.wallet()
    home.spends(3_000)
    purchase = home.buy(150, "05-02", category_id=home.food)
    top_up = home.move(200, "05-03", wallet, fee=10)
    payment = home.move(600, "05-04", card, fee=30)
    refund = home.credit(90, "05-05", category_id=home.food)
    saved = home.move(200, "05-06", savings, fee=12)
    base = home.ask()

    def names(found):
        return _names(_source(found))

    # Over the level's three months: March to May.
    for txn, category, off in ((purchase, "Food", 150), (top_up, "Money to wallets", 210),
                               (payment, "Transfer fees", 30), (refund, "Food", -90),
                               (saved, "Transfer fees", 12)):
        _choose(home, txn)
        without = home.ask()
        assert round(_level(base) - _level(without), 2) == pytest.approx(off / 3, abs=0.01), txn
        assert names(without).get(category, 0) == pytest.approx(
            names(base)[category] - off / 3, abs=0.02), txn
        _clear(home, txn)
        assert home.ask() == base, txn

    # Money back from the wallet, beside the top-up: the difference, then the whole top-up.
    for txn in (purchase, payment, refund, saved):
        home.db.query(Transaction).filter(Transaction.id == txn).delete()
    home.db.commit()
    back = home.move(100, "05-20", home.bank, source=wallet)
    assert names(home.ask())["Money to wallets"] == pytest.approx((210 - 100) / 3, abs=0.01)
    _choose(home, back)
    assert names(home.ask())["Money to wallets"] == pytest.approx(210 / 3, abs=0.01)
    assert _taken(home.ask())["left_out"] == (1, 100.0)
    _clear(home, back)
    assert names(home.ask())["Money to wallets"] == pytest.approx((210 - 100) / 3, abs=0.01)


def test_choice_replaced_and_repeated(home):
    home.spends(3_000)
    bought = home.buy(150, "05-02", category_id=home.food)
    base = home.ask()
    first = _choose(home, bought)
    assert _choose(home, bought) == first
    without = home.ask()
    assert _level(without) == 3_000 and _level(base) == 3_050

    kept = _choose(home, bought, "keep")
    assert [(e["transaction_id"], e["choice"]) for e in kept["entries"]] == [(bought, "keep")]
    assert home.ask() == base
    assert _choose(home, bought)["entries"] == first["entries"]
    assert home.ask() == without
    assert _clear(home, bought)["entries"] == []
    assert _clear(home, bought)["entries"] == []  # nothing to clear
    assert home.ask() == base
    assert _stored(home.db, home.who)[2] == 0


def test_choices_apply_to_past_months_only(home):
    """What is already planned is treated as without any choice."""
    travel = home.category("Travel")
    home.spends(3_000)
    home.spends(900, category_id=travel)
    planned = home.buy(400, "06-15", is_posted=False, category_id=home.food)
    base = home.ask()
    assert _source(base)["months"][0]["planned"] == 400
    _choose(home, planned)
    assert home.ask() == base
    # A planned one that repeats two posted months is taken out as a repeat: "keep" on it
    # changes nothing either.
    for month in (4, 5):
        home.buy(70, f"{month:02}-15", category_id=travel)
    upcoming = home.buy(70, "06-15", is_posted=False, category_id=travel)
    base = home.ask()
    _choose(home, upcoming, "keep")
    assert home.ask() == base


# --- AC5 -------------------------------------------------------------------------------------


def test_monthly_repeat_list(home):
    home.spends(3_000)
    assert _source(home.ask())["monthly_repeats"] == []
    rent = home.category("Rent")
    rows = [home.buy(90, f"{m:02}-15", category_id=rent) for m in (3, 4, 5)]
    plain = [home.buy(45, f"{m:02}-03") for m in (3, 4, 5)]
    found = home.ask()
    listed = _source(found)["monthly_repeats"]
    assert [e["transaction_id"] for e in listed] == [
        plain[0], rows[0], plain[1], rows[1], plain[2], rows[2]]
    assert listed[1] == {
        "transaction_id": rows[0], "date": "2027-03-15", "amount": 90.0,
        "account_id": home.bank, "category_id": rent, "category": "Rent"}
    assert (listed[0]["category_id"], listed[0]["category"]) == (None, "No category")
    assert _taken(found)["repeated"] == (6, 405.0)
    # After the choices: one left out by hand is still a repeat, a kept one isn't listed.
    _choose(home, rows[0])
    _choose(home, rows[1], "keep")
    assert _listed(home.ask()) == [plain[0], rows[0], plain[1], plain[2], rows[2]]


def test_keep_a_monthly_repeat(home):
    rent = home.category("Rent")
    home.spends(3_000)
    rows = [home.buy(90, f"{m:02}-15", category_id=rent) for m in (3, 4, 5)]
    base = home.ask()
    assert _listed(base) == rows and _level(base) == 3_000

    _choose(home, rows[1], "keep")
    kept = home.ask()
    assert _listed(kept) == [rows[0], rows[2]] and _level(kept) == 3_030
    assert _names(_source(kept))["Rent"] == 30

    # Its category left out: off the list, and not counted.
    _leave(home, rent)
    left = home.ask()
    assert _listed(left) == rows[::2] and _level(left) == 3_000
    assert "Rent" not in _names(_source(left))
    _restore(home, rent)

    _clear(home, rows[1])
    assert home.ask() == base


def test_keep_brings_back_only_a_repeat(home):
    """Another rule's entry stays out."""
    home.spends(3_000)
    scheduled = home.buy(80, "05-06")
    home.entry(80, "06-06")
    base = home.ask()
    _choose(home, scheduled, "keep")
    assert home.ask() == base


# --- AC6 -------------------------------------------------------------------------------------


def test_choices_are_personal(home, sw_people):
    """A co-owner of the account: each one's choices move only their own estimate."""
    bea = sw_people("Bea", "Partner")
    sw_share(home.db, home.bank, bea["id"], "admin")
    home.spends(3_000)
    home.opened()
    bought = home.buy(150, "05-02", category_id=home.food)
    theirs, mine = home.ask(who=bea), home.ask()
    _save(home, mode="off", adjust=20)
    _choose(home, bought)
    _leave(home, home.food)
    assert home.ask(who=bea) == theirs and home.ask() != mine
    assert _get(home, bea) == EMPTY
    # Theirs over the same entry is theirs, and clearing theirs leaves mine.
    settled = _get(home)
    _choose(home, bought, "keep", who=bea)
    _clear(home, bought, who=bea)
    _call(home, "POST", "/reset", who=bea)
    assert _get(home) == settled
    # They can't reach my category.
    _restore(home, home.food, who=bea, expect=404)
    assert _get(home) == settled


# --- AC8 -------------------------------------------------------------------------------------


def test_lost_access(home, sw_people):
    vic = sw_people("Vic", "Viewer")
    home.spends(3_000)
    bought = home.buy(150, "05-02", category_id=home.food)
    share = sw_share(home.db, home.bank, vic["id"], "viewer")
    base = home.ask(who=vic)
    _choose(home, bought, who=vic)
    without = home.ask(who=vic)
    assert _level(without) == 3_000 != _level(base)

    home.db.execute(text("DELETE FROM account_shares WHERE id = :id"), {"id": share})
    home.db.commit()
    assert _get(home, vic)["entries"] == []
    # Ignored everywhere: the same answer as with no choice stored.
    lost = home.ask(who=vic)
    assert lost["by_currency"] == [{
        "currency": "PHP", "status": "not_enough_history", "starts_on": None,
        "counts_by_default": False}]
    assert _stored(home.db, vic)[2] == 1
    _clear(home, bought, who=vic, expect=404)

    sw_share(home.db, home.bank, vic["id"], "viewer")
    assert [e["transaction_id"] for e in _get(home, vic)["entries"]] == [bought]
    assert home.ask(who=vic) == without


@pytest.mark.parametrize("unfit, fit", [
    ({"is_active": False}, {"is_active": True}),
    ({"kind": "income", "is_expense": False}, {"kind": "expense", "is_expense": True}),
    ({"kind": "transfer", "is_expense": False}, {"kind": "expense", "is_expense": True}),
])
def test_category_no_longer_fits(home, unfit, fit):
    travel = home.category("Travel")
    home.spends(3_000)
    home.spends(900, category_id=travel)
    # The estimate with nothing stored, while the category doesn't fit.
    _change(home.db, Category, travel, **unfit)
    nothing_stored = home.ask()
    _change(home.db, Category, travel, **fit)

    _leave(home, travel)
    without = home.ask()
    assert _level(without) == 3_000

    _change(home.db, Category, travel, **unfit)
    assert _get(home)["categories_left_out"] == []
    assert home.ask() == nothing_stored
    assert _stored(home.db, home.who) == [0, 1, 0]
    _change(home.db, Category, travel, **fit)
    assert home.ask() == without
    assert [c["category_id"] for c in _get(home)["categories_left_out"]] == [travel]


def test_cleanup(home, sw_people):
    """A deleted transaction, category or user takes its rows with it."""
    travel = home.category("Travel")
    bought = home.buy(150, "05-02", category_id=home.food)
    other = home.buy(10, "05-03")
    _save(home, adjust=5)
    _leave(home, travel)
    _leave(home, home.food)
    _choose(home, bought)
    _choose(home, other, "keep")
    r = home.client.delete(f"{API}/transactions/{bought}", headers=home.who["headers"])
    assert r.status_code == 200, r.text
    assert _stored(home.db, home.who) == [1, 2, 1]
    home.db.execute(text("DELETE FROM categories WHERE id = :id"), {"id": travel})
    home.db.commit()
    assert _stored(home.db, home.who) == [1, 1, 1]

    # A user with settings of their own, and nothing else.
    gone = sw_people("Gus", "Gone")
    _save(home, who=gone, mode="on")
    sw_share(home.db, home.bank, gone["id"], "viewer")
    _choose(home, other, who=gone)
    # A category choice written directly: with a category of their own, deleting that one
    # first would take the row, and the user's delete would prove nothing.
    home.db.add(EstimateLeftOutCategory(user_id=gone["id"], category_id=home.food))
    home.db.commit()
    assert _stored(home.db, gone) == [1, 1, 1]
    home.db.execute(text("DELETE FROM account_shares WHERE user_id = :id"), {"id": gone["id"]})
    home.db.execute(text("DELETE FROM refresh_tokens WHERE user_id = :id"), {"id": gone["id"]})
    home.db.execute(text("DELETE FROM users WHERE id = :id"), {"id": gone["id"]})
    home.db.commit()
    assert _stored(home.db, gone) == [0, 0, 0]


# --- AC10 ------------------------------------------------------------------------------------


def test_nothing_saved_changes_nothing(home):
    """With choices saved the timeline without the estimate is the same (``ask`` checks
    it), and with them all undone the estimate is what it was with none."""
    home.spends(3_000)
    bought = home.buy(150, "05-02", category_id=home.food)
    before = home.ask()
    assert before["adjust"] == 0 and _source(before)["counts_by_default"] is True

    def planned():
        return home.client.get(f"{API}/forecast/timeline", headers=home.who["headers"],
                               params={"horizon": "30d"}).json()

    without = planned()
    _save(home, mode="on", adjust=30)
    _choose(home, bought)
    _leave(home, home.food)
    assert planned() == without
    _clear(home, bought)
    _restore(home, home.food)
    _save(home, mode="default", adjust=0)
    assert home.ask() == before


def test_reads_do_not_grow_with_choices(home):
    travel = home.category("Travel")
    home.spends(3_000)
    ids = [home.buy(10 + n, "05-02", category_id=home.food) for n in range(12)]

    def reads():
        return len(_statements(lambda: home.client.get(
            f"{API}/forecast/timeline", headers=home.who["headers"],
            params={"horizon": "30d", "estimate": 1})))

    none = reads()
    _leave(home, travel)
    _choose(home, ids[0])
    one = reads()
    for txn in ids[1:]:
        _choose(home, txn)
    _leave(home, home.food)
    assert reads() <= one == none
