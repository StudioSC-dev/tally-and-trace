"""The planned payment that holds a loan's autopay back, named on its ``autopay_due``
row (STU-828). Skips without a database.

The world is ``test_loan_autopay_integration``'s: reference Sunday 2026-10-18 in
Manila, O owns Checking (50,000) and the "Auto" loan (10,000 a month from Checking).
"""
import json

import pytest

from app.tests.conftest import API, sw_db_reachable, sw_post, sw_share
from app.tests.test_loan_autopay_integration import (
    REF, TOKEN, _bank, _due_row, _job, _loan, _rows, _snapshot, _turn_on, on_day, pin_clock,
)

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")


@pytest.fixture
def world(sw_client, sw_db, sw_people, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "JOB_TOKEN", TOKEN)
    o = sw_people("Olive", "Owner")
    checking = sw_post(sw_client, o, "/accounts/", {
        "name": "Checking", "account_type": "checking", "balance": 50_000})["id"]
    pin_clock(monkeypatch, REF)
    return {"client": sw_client, "db": sw_db, "o": o, "checking": checking}


def _planned(w, source, loan, day, amount, description, who=None) -> int:
    """A pending transfer from ``source`` into ``loan`` on ``day``, as the Transactions
    form saves one."""
    return sw_post(w["client"], who or w["o"], "/transactions/", {
        "account_id": source, "transfer_from_account_id": source,
        "transfer_to_account_id": loan, "amount": amount, "transaction_type": "transfer",
        "transaction_date": f"{day}T00:00:00", "description": description,
        "is_posted": False})["id"]


def _hidden_source(w, sw_people, loan):
    """An editor of the loan, with a bank of their own O cannot view."""
    editor = sw_people("Eddie", "Editor")
    sw_share(w["db"], loan, editor["id"], "editor", w["o"]["id"])
    bank = sw_post(w["client"], editor, "/accounts/", {
        "name": "Eddie private bank", "account_type": "checking", "balance": 90_000})["id"]
    return editor, bank


def test_a_held_loan_names_the_planned_payment_that_holds_it(world, monkeypatch):
    """AC1 and AC2: the 2026-12-05 case. A Dec 19 transfer from another account holds the
    Dec 4 due date: nothing posts, the reason stays planned_payment, and the row names
    the Dec 19 transfer."""
    w = world
    all_access = _bank(w, "All Access", 80_000)
    loan = _loan(w, name="Auto Loan - Sealion 6", loan_first_payment_date="2026-12-04")
    _turn_on(w, loan)
    insurance = _planned(w, all_access, loan, "2026-12-19", "36803.29", "Car Insurance")
    on_day(monkeypatch, "2026-12-05")
    assert _job(w["client"]) == {"dry_run": False, "posted": 0,
                                 "skipped": {"planned_payment": 1}}
    assert [row[3] for row in _rows(w["db"], loan)] == [False]
    row = _due_row(w, loan)
    assert (row["state"], row["block_reason"]) == ("held", "planned_payment")
    assert row["blocking_payment"] == {
        "id": insurance, "description": "Car Insurance", "amount": 36803.29,
        "currency": "PHP", "date": "2026-12-19", "source_account_name": "All Access",
        "others": 0}


def test_a_named_row_from_a_source_the_caller_cannot_view_is_not_named(
        world, sw_people, monkeypatch):
    """AC3: the only contributor comes from a bank O cannot view, so nothing is named."""
    w = world
    loan = _loan(w)
    _turn_on(w, loan)
    editor, bank = _hidden_source(w, sw_people, loan)
    secret = _planned(w, bank, loan, "2026-10-24", 4_000, "Eddie secret", who=editor)
    on_day(monkeypatch, "2026-10-25")
    row = _due_row(w, loan)
    assert (row["state"], row["block_reason"]) == ("held", "planned_payment")
    assert row["blocking_payment"] is None
    serialized = json.dumps(_snapshot(w)["autopay_due"])
    assert "Eddie secret" not in serialized
    assert "Eddie private bank" not in serialized
    # Once O may view that bank, the same row is named.
    sw_share(w["db"], bank, w["o"]["id"], "viewer", editor["id"])
    assert _due_row(w, loan)["blocking_payment"]["id"] == secret


def test_a_companion_from_a_hidden_source_is_not_counted(world, sw_people, monkeypatch):
    """AC3: O's own payment is named; the editor's, from a bank O cannot view, also pays
    part of the same due date but is not counted in others."""
    w = world
    loan = _loan(w)
    _turn_on(w, loan)
    editor, bank = _hidden_source(w, sw_people, loan)
    mine = _planned(w, w["checking"], loan, "2026-10-23", 3_000, "My part")
    _planned(w, bank, loan, "2026-10-24", 3_000, "Eddie secret", who=editor)
    on_day(monkeypatch, "2026-10-25")
    row = _due_row(w, loan)
    assert row["block_reason"] == "planned_payment"
    assert row["blocking_payment"] == {
        "id": mine, "description": "My part", "amount": 3_000.0, "currency": "PHP",
        "date": "2026-10-23", "source_account_name": "Checking", "others": 0}
    serialized = json.dumps(_snapshot(w)["autopay_due"])
    assert "Eddie secret" not in serialized
    assert "Eddie private bank" not in serialized
    # Once O may view that bank, the same companion is counted.
    sw_share(w["db"], bank, w["o"]["id"], "viewer", editor["id"])
    assert _due_row(w, loan)["blocking_payment"]["others"] == 1


def test_two_payments_tied_on_date_and_cash_name_the_lower_id(world, monkeypatch):
    """AC4 (a): both pay part of the held due date; the lower id is named, the other
    counted."""
    w = world
    loan = _loan(w)
    _turn_on(w, loan)
    first = _planned(w, w["checking"], loan, "2026-10-24", 3_000, "First half")
    second = _planned(w, w["checking"], loan, "2026-10-24", 3_000, "Second half")
    assert first < second
    on_day(monkeypatch, "2026-10-25")
    payment = _due_row(w, loan)["blocking_payment"]
    assert (payment["id"], payment["others"]) == (first, 1)


def test_an_earlier_due_date_out_of_reach_posts_and_the_held_one_names_its_payment(
        world, monkeypatch):
    """AC4 (c): a Dec 20 payment reaches back to Nov 19 only, so Oct 25 is postable and
    the held due date is Nov 25, which names it."""
    w = world
    loan = _loan(w)
    _turn_on(w, loan)
    later = _planned(w, w["checking"], loan, "2026-12-20", 4_000, "December pay")
    on_day(monkeypatch, "2026-11-25")
    row = _due_row(w, loan)
    assert (row["due_count"], row["postable_count"]) == (2, 1)
    assert row["block_reason"] == "planned_payment"
    assert row["blocking_payment"]["id"] == later
    assert row["blocking_payment"]["date"] == "2026-12-20"


def test_other_reasons_carry_no_blocking_payment_and_cash_rows_no_key(world, monkeypatch):
    """AC5: a loan held for funds has blocking_payment null; a cash autopay row has no
    such key."""
    w = world
    poor = _bank(w, "Poor", 1_000)
    loan = _loan(w, payment_account_id=poor)
    _turn_on(w, loan)
    rent = sw_post(w["client"], w["o"], "/budget-entries/", {
        "name": "Rent", "entry_type": "expense", "amount": 5_000, "cadence": "monthly",
        "next_occurrence": "2026-10-25T00:00:00", "account_id": poor})["id"]
    r = w["client"].post(f"{API}/budget-entries/{rent}/auto-post", json={"enabled": True},
                         headers=w["o"]["headers"])
    assert r.status_code == 200, r.text
    on_day(monkeypatch, "2026-10-25")
    rows = {row["source"]: row for row in _snapshot(w)["autopay_due"]}
    assert rows["loan"]["block_reason"] == "insufficient_funds"
    assert rows["loan"]["blocking_payment"] is None
    assert rows["budget_entry"]["block_reason"] == "insufficient_funds"
    assert "blocking_payment" not in rows["budget_entry"]
