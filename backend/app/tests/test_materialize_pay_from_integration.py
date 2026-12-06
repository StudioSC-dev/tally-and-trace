"""Pay from in Mark paid (STU-843): one occurrence recorded on another account.

``POST /budget-entries/{id}/materialize`` with an ``account_id`` other than the
entry's records the occurrence's one new row on that account and advances the
schedule; ``make_entry_account`` also makes it the entry's account, through the
same update an Account edit (``PUT``) makes, in the same commit. Only the
creator of an open-ended expense may, the occurrence must have no row on any
account, and the account must be one the creator may change, not a loan, and
active (checked again under its lock). Without ``account_id``, or with the
entry's own account, Mark paid is unchanged. Skips without a database.

Reference: Sunday 2026-10-18, 02:00 UTC (10:00 in Manila). The bill's first
occurrence is Tuesday 2026-10-20; the cards' cycles close on the 24th.
"""
import os
import uuid
from datetime import datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import create_engine, text

from app.tests.conftest import API, sw_db_reachable, sw_post, sw_share
from app.tests.test_materialize_charged_integration import pin_clock

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

REF = datetime(2026, 10, 18, 2, 0)
FIRST, SECOND = "2026-10-20", "2026-11-20"
CREATOR_ONLY = "Only the recurring entry's creator can pay it from another account"
OPEN_ENDED_ONLY = "Pay from is only for open-ended expenses"
ALWAYS_ADVANCES = "A payment from another account always advances the schedule"
TAKEN = "This occurrence already has a transaction; it stays on its own account"
INACTIVE = "This account is inactive"
LOAN = "A budget entry cannot be paid from a loan; use a recurring transfer into the loan instead"
CHARGED_NEEDS_CARD = "Only a card expense can be recorded as charged"
OVERFLOW_CURRENCY = "overflow_account_id must be in the same currency as the entry's account"


@pytest.fixture
def engine():
    e = create_engine(os.environ["DATABASE_URL"])
    yield e
    e.dispose()


# --- builders -----------------------------------------------------------------------------

def _account(client, who, name, account_type="checking", balance=50_000, **extra):
    return sw_post(client, who, "/accounts/", {
        "name": name, "account_type": account_type, "balance": balance, **extra})["id"]


def _card(client, who, checking, name, **extra):
    return _account(client, who, name, "credit", 0, billing_cycle_start=24,
                    days_until_due_date=21, payment_account_id=checking, **extra)


def _loan(client, who, checking):
    return _account(client, who, "Car loan", "loan", -100_000, loan_kind="auto",
                    loan_annual_rate=12, loan_term_months=24, loan_payment_amount=5_000,
                    loan_first_payment_date="2026-10-20", payment_account_id=checking)


def _entry(client, who, account_id, name="Globe at Home", amount=1500, next_day=FIRST,
           **extra):
    return sw_post(client, who, "/budget-entries/", {
        "name": name, "entry_type": "expense", "amount": amount, "cadence": "monthly",
        "next_occurrence": f"{next_day}T00:00:00", "account_id": account_id, **extra})["id"]


def _bill(client, who, account_id, **extra):
    return _entry(client, who, account_id, billing_kind="bill", **extra)


@pytest.fixture
def world(sw_client, sw_db, sw_people, monkeypatch):
    """The creator with PHP checking, PHP cards A and B (cycles close on the 24th),
    a USD account, a loan and an inactive account; a stranger with an account of
    their own. The clock is frozen at REF."""
    pin_clock(monkeypatch, REF)
    client = sw_client
    me = sw_people("Paz", "Payer")
    stranger = sw_people("Sol", "Stranger")
    checking = _account(client, me, "Checking")
    w = {
        "client": client, "db": sw_db, "me": me, "stranger": stranger, "people": sw_people,
        "mp": monkeypatch, "checking": checking,
        "a": _card(client, me, checking, "Metrobank World"),
        "b": _card(client, me, checking, "BPI Gold"),
        "usd": _account(client, me, "USD Savings", currency="USD", balance=1_000),
        "loan": _loan(client, me, checking),
        "theirs": _account(client, stranger, "Stranger bank"),
    }
    return w


def _occ_headers(r) -> dict:
    return {k.lower(): v for k, v in r.headers.items() if k.lower().startswith("x-occ")}


def _materialize(w, entry_id, body=None, who=None, key=None):
    who = who or w["me"]
    headers = dict(who["headers"])
    if key:
        headers["Idempotency-Key"] = key
    return w["client"].post(f"{API}/budget-entries/{entry_id}/materialize", json=body or {},
                            headers=headers)


def _put(w, entry_id, body, who=None):
    r = w["client"].put(f"{API}/budget-entries/{entry_id}", json=body,
                        headers=(who or w["me"])["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _get(w, entry_id, who=None) -> dict:
    r = w["client"].get(f"{API}/budget-entries/{entry_id}", headers=(who or w["me"])["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _hand_row(w, account_id, entry_id, day=FIRST, posted=False, who=None):
    """A row linked to the entry by hand (``occurrence_date`` null)."""
    return sw_post(w["client"], who or w["me"], "/transactions/", {
        "account_id": account_id, "transaction_type": "debit", "amount": 1500,
        "description": "Linked by hand", "transaction_date": f"{day}T00:00:00",
        "is_posted": posted, "budget_entry_id": entry_id})["id"]


def _deactivate(engine, account_id):
    with engine.begin() as c:
        c.execute(text("UPDATE accounts SET is_active = false WHERE id = :a"), {"a": account_id})


def _rows(engine, entry_id) -> list:
    """``(id, account_id, is_posted, occurrence day)`` of every row naming the entry."""
    with engine.connect() as c:
        return [(r[0], r[1], r[2], r[3].date().isoformat() if r[3] else None)
                for r in c.execute(text(
                    "SELECT id, account_id, is_posted, occurrence_date FROM transactions "
                    "WHERE budget_entry_id = :e ORDER BY id"), {"e": entry_id})]


def _entry_row(engine, entry_id) -> dict:
    with engine.connect() as c:
        row = c.execute(text(
            "SELECT account_id, next_occurrence, is_active, max_occurrences, billing_kind, "
            "updated_at, installment_reviewed_at, auto_post_enabled "
            "FROM budget_entries WHERE id = :e"), {"e": entry_id}).mappings().one()
    return dict(row)


def _balances(engine, user_id) -> dict:
    with engine.connect() as c:
        return {r[0]: Decimal(str(r[1])) for r in c.execute(text(
            "SELECT id, balance FROM accounts WHERE user_id = :u"), {"u": user_id})}


def _ledger(engine, user_id) -> list:
    """Every transaction of the user, as stored."""
    with engine.connect() as c:
        return [tuple(r) for r in c.execute(text(
            "SELECT id, account_id, amount, is_posted, occurrence_date, transaction_date "
            "FROM transactions WHERE user_id = :u ORDER BY id"), {"u": user_id})]


def _state(engine, w, entry_id) -> tuple:
    me = w["me"]["id"]
    return _ledger(engine, me), _balances(engine, me), _entry_row(engine, entry_id)


def _tags(engine, txn_id) -> set:
    with engine.connect() as c:
        return {r[0] for r in c.execute(text(
            "SELECT tag_id FROM transaction_tags WHERE transaction_id = :t"), {"t": txn_id})}


def _events(w, entry_id, days=70) -> list:
    """``(day, funding account)`` of the entry's projected occurrences from REF."""
    from app.services.forecast import collect_events

    db = w["db"]
    db.expire_all()
    return sorted((e["date"].date().isoformat(), e["funding_account_id"])
                  for e in collect_events(db, REF, REF + timedelta(days=days),
                                          user_id=w["me"]["id"])
                  if e["source"] == "budget_entry" and e["source_id"] == entry_id)


# --- AC2 ------------------------------------------------------------------------------------

def test_pay_from_records_on_the_chosen_account(world, engine):
    w, client, me = world, world["client"], world["me"]
    category = sw_post(client, me, "/categories/", {"name": "Internet"})["id"]
    allocation = sw_post(client, me, "/allocations/", {
        "account_id": w["checking"], "name": "Bills", "allocation_type": "goal",
        "target_amount": 10_000})["id"]
    tag = sw_post(client, me, "/tags/", {"name": "Home"}, expect=(201,))["id"]
    bill = _bill(client, me, w["a"], category_id=category, allocation_id=allocation,
                 tag_ids=[tag])
    before = _balances(engine, me["id"])

    r = _materialize(w, bill, {"account_id": w["b"], "amount": 1789.5,
                               "transaction_date": "2026-10-17T00:00:00"})

    assert r.status_code == 201, r.text
    assert r.headers["X-Occurrence-Outcome"] == "created"
    assert r.headers["X-Occurrence-Recorded"] == FIRST
    txn = r.json()
    assert (txn["account_id"], txn["transaction_type"], txn["is_posted"]) == (
        w["b"], "debit", True)
    assert txn["amount"] == pytest.approx(1789.5)
    assert txn["transaction_date"][:10] == "2026-10-17"
    assert (txn["budget_entry_id"], txn["category_id"], txn["allocation_id"]) == (
        bill, category, allocation)
    assert _rows(engine, bill) == [(txn["id"], w["b"], True, FIRST)]
    assert _tags(engine, txn["id"]) == {tag}

    after = _balances(engine, me["id"])
    assert abs(after[w["b"]] - before[w["b"]]) == Decimal("1789.50")
    assert after[w["a"]] == before[w["a"]]
    state = _get(w, bill)
    assert state["account_id"] == w["a"]
    assert state["next_occurrence"][:10] == SECOND


def test_pay_from_final_occurrence_ends_the_entry(world, engine):
    w = world
    bill = _bill(w["client"], w["me"], w["a"], end_mode="on_date",
                 end_date="2026-11-10T00:00:00")
    assert _events(w, bill) == [(FIRST, w["a"])]

    r = _materialize(w, bill, {"account_id": w["b"], "amount": 1500})

    assert r.status_code == 201, r.text
    assert _rows(engine, bill) == [(r.json()["id"], w["b"], True, FIRST)]
    state = _get(w, bill)
    assert state["is_active"] is False
    assert state["account_id"] == w["a"]
    assert _events(w, bill) == []


# --- AC3 ------------------------------------------------------------------------------------

def test_pay_from_currency_and_charged_follow_the_chosen_account(world, engine):
    w, client, me = world, world["client"], world["me"]
    bill = _bill(client, me, w["a"])

    # USD account: the figure charged is required, and Charged needs a card.
    r = _materialize(w, bill, {"account_id": w["usd"]})
    assert (r.status_code, r.json()["detail"]) == (400, "Enter the amount charged in USD"), r.text
    r = _materialize(w, bill, {"account_id": w["usd"], "amount": 27, "is_posted": False})
    assert (r.status_code, r.json()["detail"]) == (400, CHARGED_NEEDS_CARD), r.text
    # A card bill paid from a bank account (PHP): Charged is refused there too.
    r = _materialize(w, bill, {"account_id": w["checking"], "is_posted": False})
    assert (r.status_code, r.json()["detail"]) == (400, CHARGED_NEEDS_CARD), r.text
    assert _rows(engine, bill) == []

    r = _materialize(w, bill, {"account_id": w["usd"], "amount": 27})
    assert r.status_code == 201, r.text
    txn = r.json()
    assert (txn["account_id"], txn["currency"], txn["amount"]) == (w["usd"], "USD", 27)
    assert (txn["projected_amount"], txn["projected_currency"]) == (1500, "PHP")

    # A cash expense on checking, paid from card B: Charged is one pending debit on B.
    cash = _entry(client, me, w["checking"], name="Groceries", amount=800)
    r = _materialize(w, cash, {"is_posted": False})
    assert (r.status_code, r.json()["detail"]) == (400, CHARGED_NEEDS_CARD), r.text
    before = _balances(engine, me["id"])
    r = _materialize(w, cash, {"account_id": w["b"], "is_posted": False})
    assert r.status_code == 201, r.text
    assert _rows(engine, cash) == [(r.json()["id"], w["b"], False, FIRST)]
    assert r.json()["transaction_type"] == "debit"
    with engine.connect() as conn:
        stored = conn.execute(text("SELECT transaction_type FROM transactions WHERE id = :t"),
                              {"t": r.json()["id"]}).scalar_one()
    assert str(stored).lower() == "debit"
    assert _balances(engine, me["id"]) == before
    assert _get(w, cash)["next_occurrence"][:10] == SECOND


# --- AC4 ------------------------------------------------------------------------------------

def _setup_not_found(w):
    return _bill(w["client"], w["me"], w["a"]), w["theirs"], {}


def _setup_loan(w):
    return _bill(w["client"], w["me"], w["a"]), w["loan"], {}


def _setup_inactive(w, engine):
    _deactivate(engine, w["b"])
    return _bill(w["client"], w["me"], w["a"]), w["b"], {}


def _setup_lock_race(w, engine):
    """``locking.lock_accounts`` deactivates B in its own committed session just
    before it returns: the first check passed, the locked row is inactive."""
    from app.core import locking

    real = locking.lock_accounts
    fired = []

    def racing(db, ids):
        ids = list(ids)
        if w["b"] in ids and not fired:
            fired.append(True)
            _deactivate(engine, w["b"])
        return real(db, ids)

    bill = _bill(w["client"], w["me"], w["a"])
    w["arm"] = lambda: w["mp"].setattr(locking, "lock_accounts", racing)
    return bill, w["b"], {}


def _setup_income(w):
    return _entry(w["client"], w["me"], w["checking"], name="Salary",
                  entry_type="income"), w["b"], {}


def _setup_transfer(w):
    return _entry(w["client"], w["me"], w["checking"], name="To savings",
                  transfer_to_account_id=_account(w["client"], w["me"], "Savings")), w["b"], {}


def _setup_capped(w):
    capped = _entry(w["client"], w["me"], w["a"], name="Laptop", end_mode="after_occurrences",
                    max_occurrences=6, billing_kind="bill")
    # A valid later occurrence, which resolve_occurrence alone answers with a 409.
    return capped, w["b"], {"occurrence_date": f"{SECOND}T00:00:00"}


def _setup_advance_false(w):
    return _bill(w["client"], w["me"], w["a"]), w["b"], {"advance": False}


def _setup_pending_on_a(w):
    bill = _bill(w["client"], w["me"], w["a"])
    r = _materialize(w, bill, {"is_posted": False, "advance": False})
    assert r.status_code == 201, r.text
    return bill, w["b"], {}


def _setup_hand_pending_on_a(w):
    bill = _bill(w["client"], w["me"], w["a"])
    _hand_row(w, w["a"], bill)
    return bill, w["b"], {}


def _setup_posted_on_a(w):
    bill = _bill(w["client"], w["me"], w["a"])
    r = _materialize(w, bill, {"advance": False})
    assert r.status_code == 201, r.text
    return bill, w["b"], {}


def _setup_materialised_on_b(w):
    bill = _bill(w["client"], w["me"], w["a"])
    r = _materialize(w, bill, {"account_id": w["b"]})
    assert r.status_code == 201, r.text
    _put(w, bill, {"next_occurrence": f"{FIRST}T00:00:00"})
    return bill, w["b"], {}


def _setup_hand_on_b_shared(w):
    partner = w["people"]("Pia", "Partner")
    sw_share(w["db"], w["a"], partner["id"], "editor", w["me"]["id"])
    bill = _bill(w["client"], w["me"], w["a"])
    _hand_row(w, w["b"], bill)
    return bill, w["b"], {}


def _setup_taken_and_inactive(w, engine):
    bill, chosen, body = _setup_hand_pending_on_a(w)
    _deactivate(engine, chosen)
    return bill, chosen, body


TAKEN_SETUPS = {
    "pending_on_a": _setup_pending_on_a,
    "hand_pending_on_a": _setup_hand_pending_on_a,
    "posted_on_a": _setup_posted_on_a,
    "materialised_on_b": _setup_materialised_on_b,
    "hand_pending_on_b_a_shared": _setup_hand_on_b_shared,
}

REFUSALS = {
    "not_found": (_setup_not_found, 404, "Account not found"),
    "loan": (_setup_loan, 400, LOAN),
    "inactive": (_setup_inactive, 400, INACTIVE),
    "lock_race": (_setup_lock_race, 400, INACTIVE),
    "income": (_setup_income, 400, OPEN_ENDED_ONLY),
    "transfer": (_setup_transfer, 400, OPEN_ENDED_ONLY),
    "capped": (_setup_capped, 400, OPEN_ENDED_ONLY),
    "advance_false": (_setup_advance_false, 400, ALWAYS_ADVANCES),
    **{f"taken_{name}": (setup, 409, TAKEN) for name, setup in TAKEN_SETUPS.items()},
    # The order: the taken check comes before the account checks.
    "taken_and_inactive": (_setup_taken_and_inactive, 409, TAKEN),
}
NEEDS_ENGINE = {_setup_inactive, _setup_lock_race, _setup_taken_and_inactive}


@pytest.mark.parametrize("make_entry_account", [False, True], ids=["once", "default"])
@pytest.mark.parametrize("case", list(REFUSALS))
def test_pay_from_refusals_write_nothing(world, engine, case, make_entry_account):
    w = world
    setup, status, detail = REFUSALS[case]
    entry, chosen, extra = setup(w, engine) if setup in NEEDS_ENGINE else setup(w)
    stored_account = _entry_row(engine, entry)["account_id"]
    rows_before = _rows(engine, entry)
    ledger, balances, entry_before = _state(engine, w, entry)
    if "arm" in w:
        w["arm"]()

    r = _materialize(w, entry, {"account_id": chosen, "amount": 1500,
                                "make_entry_account": make_entry_account, **extra})

    assert (r.status_code, r.json()["detail"]) == (status, detail), r.text
    assert _ledger(engine, w["me"]["id"]) == ledger
    assert _balances(engine, w["me"]["id"]) == balances
    assert _entry_row(engine, entry) == entry_before
    assert _entry_row(engine, entry)["account_id"] == stored_account
    # A pending row stays pending.
    assert _rows(engine, entry) == rows_before


# --- AC5 ------------------------------------------------------------------------------------

def test_pay_from_multi_user(world, engine):
    from app.services import posting

    w, client, me, db = world, world["client"], world["me"], world["db"]
    editor = w["people"]("Eda", "Editor")
    viewer = w["people"]("Vic", "Viewer")
    sw_share(db, w["a"], editor["id"], "editor", me["id"])
    sw_share(db, w["a"], viewer["id"], "viewer", me["id"])
    # C: writable by both.
    c = _account(client, me, "Joint wallet")
    sw_share(db, c, editor["id"], "editor", me["id"])
    bill = _bill(client, me, w["a"])

    calls = []
    real_resolve, real_taken = posting.resolve_occurrence, posting.occurrence_taken
    w["mp"].setattr(posting, "resolve_occurrence",
                    lambda *a, **k: calls.append("resolve") or real_resolve(*a, **k))
    w["mp"].setattr(posting, "occurrence_taken",
                    lambda *a, **k: calls.append("taken") or real_taken(*a, **k))

    # The editor's Pay from: the same 400 whether or not the creator's private
    # debit on B exists, before any row is read.
    ledger, balances, entry_before = _state(engine, w, bill)
    editor_ledger = _ledger(engine, editor["id"])
    first = _materialize(w, bill, {"account_id": c}, who=editor)
    assert (first.status_code, first.json()["detail"]) == (400, CREATOR_ONLY), first.text
    assert _state(engine, w, bill) == (ledger, balances, entry_before)
    assert _ledger(engine, editor["id"]) == editor_ledger
    _hand_row(w, w["b"], bill)
    ledger, balances, entry_before = _state(engine, w, bill)
    editor_ledger = _ledger(engine, editor["id"])
    second = _materialize(w, bill, {"account_id": c, "make_entry_account": True}, who=editor)
    assert (second.status_code, second.content) == (first.status_code, first.content)
    assert calls == []
    assert _state(engine, w, bill) == (ledger, balances, entry_before)
    assert _ledger(engine, editor["id"]) == editor_ledger

    # The viewer: today's 404, with or without Pay from.
    plain = _materialize(w, bill, who=viewer)
    paid_from = _materialize(w, bill, {"account_id": c}, who=viewer)
    assert plain.status_code == 404, plain.text
    assert (paid_from.status_code, paid_from.content) == (plain.status_code, plain.content)
    assert calls == []

    # The creator, from an account they hold no role on (on another bill: this
    # one's occurrence is taken by the debit on B, a 409 first).
    other = _bill(client, me, w["a"], name="PLDT")
    other_state = _state(engine, w, other)
    r = _materialize(w, other, {"account_id": w["theirs"], "amount": 1500})
    assert (r.status_code, r.json()["detail"]) == (404, "Account not found"), r.text
    assert _state(engine, w, other) == other_state

    # The editor's plain Mark paid works as today, on the entry's account; so does
    # one naming the entry's own account.
    r = _materialize(w, bill, {"amount": 1500}, who=editor)
    assert r.status_code == 201, r.text
    assert r.json()["account_id"] == w["a"]
    r = _materialize(w, bill, {"amount": 1500, "account_id": w["a"]}, who=editor)
    assert r.status_code == 201, r.text
    assert _get(w, bill)["account_id"] == w["a"]


# --- AC6 ------------------------------------------------------------------------------------

def test_make_entry_account_moves_the_entry_and_records_once(world, engine):
    w, me = world, world["me"]
    bill = _bill(w["client"], me, w["a"])
    before = _balances(engine, me["id"])

    r = _materialize(w, bill, {"account_id": w["b"], "make_entry_account": True,
                               "amount": 1610})

    assert r.status_code == 201, r.text
    assert r.headers["X-Occurrence-Outcome"] == "created"
    assert _rows(engine, bill) == [(r.json()["id"], w["b"], True, FIRST)]
    after = _balances(engine, me["id"])
    assert abs(after[w["b"]] - before[w["b"]]) == Decimal("1610.00")
    assert after[w["a"]] == before[w["a"]]
    state = _get(w, bill)
    assert state["account_id"] == w["b"]
    assert state["next_occurrence"][:10] == SECOND
    # The next occurrence now projects on B, the paid one nowhere.
    assert _events(w, bill, days=40) == [(SECOND, w["b"])]


# Fields a payment changes, which an Account-only PUT does not.
PAID_FIELDS = {"id", "created_at", "updated_at", "next_occurrence", "next_occurrence_amount",
               "occurrences_paid"}


@pytest.mark.parametrize("twin", ["card_to_card", "bill_to_bank"])
def test_make_entry_account_matches_an_account_edit(world, engine, twin):
    w, client, me = world, world["client"], world["me"]
    target = w["b"] if twin == "card_to_card" else w["checking"]
    edited, paid = _bill(client, me, w["a"]), _bill(client, me, w["a"])

    put = _put(w, edited, {"account_id": target})
    r = _materialize(w, paid, {"account_id": target, "make_entry_account": True,
                               "amount": 1500})
    assert r.status_code == 201, r.text

    got = {k: v for k, v in _get(w, paid).items() if k not in PAID_FIELDS}
    want = {k: v for k, v in put.items() if k not in PAID_FIELDS}
    assert got == want
    assert got["account_id"] == target
    stored = {k: v for k, v in _entry_row(engine, paid).items()
              if k not in ("updated_at", "next_occurrence")}
    assert stored == {k: v for k, v in _entry_row(engine, edited).items()
                      if k not in ("updated_at", "next_occurrence")}
    if twin == "bill_to_bank":
        # The stored kind stays (the PUT defaults it only when null); the derived one is cash.
        assert (stored["billing_kind"], got["kind"]) == ("bill", "cash")


def test_make_entry_account_refused_writes_nothing(world, engine):
    w, me = world, world["me"]
    bill = _bill(w["client"], me, w["a"], overflow_account_id=w["checking"])
    state = _state(engine, w, bill)

    r = _materialize(w, bill, {"account_id": w["usd"], "make_entry_account": True,
                               "amount": 27})

    assert (r.status_code, r.json()["detail"]) == (400, OVERFLOW_CURRENCY), r.text
    assert _state(engine, w, bill) == state
    assert _get(w, bill)["account_id"] == w["a"]


def test_make_entry_account_rolls_back_when_recording_fails(world, engine):
    w, me = world, world["me"]
    bill = _bill(w["client"], me, w["a"])
    state = _state(engine, w, bill)

    r = _materialize(w, bill, {"account_id": w["usd"], "make_entry_account": True})

    assert (r.status_code, r.json()["detail"]) == (400, "Enter the amount charged in USD"), r.text
    assert _state(engine, w, bill) == state
    assert _get(w, bill)["account_id"] == w["a"]


# --- AC9 ------------------------------------------------------------------------------------

def _statement_lines(w, card) -> dict:
    """``{close day: {transaction ids}}`` of every statement the card lists."""
    client, headers = w["client"], w["me"]["headers"]
    r = client.get(f"{API}/cards/{card}/statements", headers=headers)
    assert r.status_code == 200, r.text
    out = {}
    for s in r.json()["statements"]:
        detail = client.get(f"{API}/cards/{card}/statements/{s['close_date']}", headers=headers)
        assert detail.status_code == 200, detail.text
        out[s["close_date"]] = ({line.get("transaction_id") for line in detail.json()["lines"]}
                                - {None})
    return out


def test_pay_from_forecast_moves_on(world, engine):
    w, me = world, world["me"]
    bill = _bill(w["client"], me, w["a"])
    assert _events(w, bill, days=40) == [(FIRST, w["a"]), (SECOND, w["a"])]
    before = _balances(engine, me["id"])

    # Today (18 Oct) is inside B's open cycle (25 Sep to 24 Oct: billing_cycle_start 24 is
    # the close day); paid on the 17th.
    r = _materialize(w, bill, {"account_id": w["b"], "amount": 1500,
                               "transaction_date": "2026-10-17T00:00:00"})
    assert r.status_code == 201, r.text
    txn = r.json()["id"]

    assert _events(w, bill, days=40) == [(SECOND, w["a"])]
    after = _balances(engine, me["id"])
    assert abs(after[w["b"]] - before[w["b"]]) == Decimal("1500.00")
    assert after[w["a"]] == before[w["a"]]

    on_b = _statement_lines(w, w["b"])
    assert txn in on_b["2026-10-24"]
    assert [close for close, ids in on_b.items() if txn in ids] == ["2026-10-24"]
    assert all(txn not in ids for ids in _statement_lines(w, w["a"]).values())


# --- AC10 -----------------------------------------------------------------------------------

# Fields that differ between two otherwise identical rows of two twin entries.
ROW_IDENTITY = {"id", "budget_entry_id", "created_at", "updated_at"}


def test_materialize_without_pay_from_unchanged(world, engine):
    w, client, me = world, world["client"], world["me"]
    plain, own = _bill(client, me, w["a"]), _bill(client, me, w["a"])
    before = _balances(engine, me["id"])

    r1 = _materialize(w, plain, {"amount": 1500})
    after_plain = _balances(engine, me["id"])
    r2 = _materialize(w, own, {"amount": 1500, "account_id": w["a"], "make_entry_account": True})
    after_own = _balances(engine, me["id"])

    for r in (r1, r2):
        assert r.status_code == 201, r.text
        assert r.json()["account_id"] == w["a"]
    assert ({k: v for k, v in r1.json().items() if k not in ROW_IDENTITY}
            == {k: v for k, v in r2.json().items() if k not in ROW_IDENTITY})
    occurrence_headers = _occ_headers(r1)
    assert occurrence_headers == _occ_headers(r2)
    assert occurrence_headers["x-occurrence-outcome"] == "created"
    assert after_plain[w["a"]] - before[w["a"]] == after_own[w["a"]] - after_plain[w["a"]]
    assert after_own[w["b"]] == before[w["b"]]
    for entry, r in ((plain, r1), (own, r2)):
        assert _rows(engine, entry) == [(r.json()["id"], w["a"], True, FIRST)]
        state = _get(w, entry)
        assert (state["account_id"], state["next_occurrence"][:10]) == (w["a"], SECOND)

    # The entry's own account still takes Mark paid's linked-row path: a
    # pending row on the occurrence is posted, not doubled.
    third = _bill(client, me, w["a"])
    pending = _hand_row(w, w["a"], third)
    r = _materialize(w, third, {"account_id": w["a"], "amount": 1500})
    assert r.status_code == 200, r.text
    assert r.headers["X-Occurrence-Outcome"] == "posted_pending"
    assert _rows(engine, third) == [(pending, w["a"], True, FIRST)]


def test_pay_from_idempotent_replay(world, engine):
    w, me = world, world["me"]
    bill = _bill(w["client"], me, w["a"])
    key = str(uuid.uuid4())
    body = {"account_id": w["b"], "make_entry_account": True, "amount": 1500}
    before = _balances(engine, me["id"])

    first = _materialize(w, bill, body, key=key)
    again = _materialize(w, bill, body, key=key)

    assert first.status_code == 201, first.text
    assert (again.status_code, again.content) == (first.status_code, first.content)
    assert _occ_headers(again) == _occ_headers(first)
    assert _rows(engine, bill) == [(first.json()["id"], w["b"], True, FIRST)]
    assert abs(_balances(engine, me["id"])[w["b"]] - before[w["b"]]) == Decimal("1500.00")
    assert _get(w, bill)["next_occurrence"][:10] == SECOND

    # The new fields are part of the request the key stands for.
    r = _materialize(w, bill, {**body, "account_id": w["checking"]}, key=key)
    assert r.status_code == 422, r.text
    r = _materialize(w, bill, {**body, "make_entry_account": False}, key=key)
    assert r.status_code == 422, r.text
    assert len(_rows(engine, bill)) == 1
