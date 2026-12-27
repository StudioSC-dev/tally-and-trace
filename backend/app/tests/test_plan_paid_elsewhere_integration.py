"""A plan's date paid from another account uses up one of its payments (STU-1029).

A plan has a number of payments left: a cash bill with a last payment, or a card installment.
Water is 1,000 a month with 6 left, on a shared account or a shared card, and today is October
18. A payment for a date it has passed counts on whatever account it is. Skips without a
database.
"""
import pytest

from app.tests import test_held_payment_integration as held_payment
from app.tests.conftest import API, sw_db_reachable
from app.tests.test_held_payment_integration import (
    DEC, NOV, OCT, _created, _hold, _mark, _put_payment, _statements, _stored, _water)
from app.tests.test_paid_elsewhere_integration import _rows, _shared_card
from app.tests.test_recurring_missed_integration import _put
from app.tests.test_statement_reconcile_integration import _dry, _line, _post, _row, _statement

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

home = held_payment.home

SEP = "2026-09-05"
BOTH = pytest.mark.parametrize("kind", ["cash", "card"])


def _plan(home, kind, first=OCT, left=6, account=None, **extra) -> tuple:
    """``(Water with payments left, its account)``, shared unless ``account`` is given."""
    account = account or (_shared_card(home) if kind == "card" else home["joint"])
    return _water(home, first, account, end_mode="after_occurrences", max_occurrences=left,
                  **extra), account


def _state(home, plan) -> tuple:
    """``(payments left, payments made, next date, active)``."""
    r = home["client"].get(f"{API}/budget-entries/{plan}", headers=home["a"]["headers"])
    assert r.status_code == 200, r.text
    body = r.json()
    return (body["max_occurrences"], body["occurrences_paid"], body["next_occurrence"][:10],
            body["is_active"])


@BOTH
def test_a_payment_made_a_refund_elsewhere_counts_no_more(home, kind):
    plan, _ = _plan(home, kind)
    payment = _created(_mark(home, plan, 1_000))
    _put_payment(home, payment, {"account_id": home["a_private"]})
    assert _state(home, plan) == (5, 1, NOV, True)

    _put_payment(home, payment, {"transaction_type": "credit"})

    assert _state(home, plan) == (5, 0, NOV, True)


def _as_reconciler(home, card) -> dict:
    """What the reconcile tests' helpers read."""
    return {"client": home["client"], "db": home["db"], "me": home["a"], "card": card}


CLOSE = "2026-09-24"  # the statement that has September 5


@BOTH
@pytest.mark.parametrize("case", ["passed_by_hand", "passed_and_moved", "finished_and_moved"])
def test_plans_from_before(home, kind, case):
    plan, _ = _plan(home, kind, NOV if case == "passed_by_hand" else OCT,
                    left=1 if case == "finished_and_moved" else 6)
    if case == "passed_by_hand":
        _hold(home, plan, posted=True)
        assert _state(home, plan) == (6, 0, NOV, True)
        _created(_mark(home, plan, 1_000, day=NOV))
        assert _state(home, plan) == (5, 1, DEC, True)
    else:
        payment = _created(_mark(home, plan, 1_000))
        _put_payment(home, payment, {"account_id": home["a_private"]})
        assert _state(home, plan) == (
            (0, 1, OCT, False) if case == "finished_and_moved" else (5, 1, NOV, True))


@BOTH
def test_reconcile_gives_back_only_a_passed_date(home, kind):
    """September's payment is on another card of the maker's, whose statement doesn't list it.
    The plan is set back to September by hand, so September is still to pay."""
    plan, _ = _plan(home, kind, SEP)
    payment = _created(_mark(home, plan, 1_000, day=SEP))
    _put_payment(home, payment, {"account_id": home["card"]})
    world = _as_reconciler(home, home["card"])
    _row(world, SEP, 100)
    statement = _statement([_line(1, SEP, 100)], close=CLOSE)

    def reconcile() -> tuple:
        dry = _dry(world, statement)
        r = _post(world, statement, False, dry["fingerprint"])
        return r.status_code, " ".join(dry["notes"]), r.json()

    def form(day, count):
        _put(home["client"], home["a"], plan, {
            "next_occurrence": f"{day}T00:00:00", "max_occurrences": count})

    form(SEP, 6)
    assert _state(home, plan) == (6, 0, SEP, True)
    before = _stored(home)
    status, note, answer = reconcile()
    refused = (f"Row {payment} pays {SEP} of installment {plan}, which hasn't used a payment "
               "for that date: there is nothing to give back. Handle this row by hand and "
               "run the dry run again")
    assert (status, answer["detail"]["message"]) == (409, refused) and refused in note
    assert _stored(home) == before
    form(OCT, 5)
    assert _state(home, plan) == (5, 1, OCT, True)

    status, note, _ = reconcile()

    assert (status, "is given back" in note) == (200, True)
    assert _state(home, plan) == (6, 0, SEP, True)
    assert _rows(home, plan) == []


# --- AC11, AC12 -------------------------------------------------------------------------------

def test_plans_cost_a_fixed_number_of_reads(home):
    """One shared plan and ten. Each has used a payment for October, on another account."""
    client, a, card = home["client"], home["a"], _shared_card(home)
    plans = []

    def add():
        plan, _ = _plan(home, "card", account=card)
        payment = _created(_mark(home, plan, 1_000))
        _put_payment(home, payment, {"account_id": home["a_private"]})
        plans.append(plan)

    def read(path, row):
        with _statements() as seen:
            r = client.get(f"{API}/{path}", headers=a["headers"])
        assert r.status_code == 200, r.text
        assert row(r.json()) == {plan: (5, 1) for plan in plans}
        return len(seen)

    def both() -> tuple:
        return (read("budget-entries/", lambda body: {
                    e["id"]: (e["max_occurrences"], e["occurrences_paid"]) for e in body["items"]}),
                read("budget-entries/installment-plans", lambda body: {
                    e["entry_id"]: (e["payments_left"], e["payments_total"] - e["payments_left"])
                    for e in body["items"]}))

    add()
    both()
    few = both()
    for _ in range(9):
        add()
    assert both() == few
