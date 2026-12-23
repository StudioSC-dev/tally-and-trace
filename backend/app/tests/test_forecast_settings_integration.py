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
from app.tests.conftest import API, PRIVATE, sw_db_reachable, sw_share
from app.tests.test_everyday_spending import _change
from app.tests import test_spending_estimate as estimate_books

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

Home, _today = estimate_books.Home, estimate_books._today
home = estimate_books.home  # the fixture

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
