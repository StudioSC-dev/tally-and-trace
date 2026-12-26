"""A bill's date that already has a held (unposted) payment (STU-1023).

The first half is the currency. A bill is paid from a peso account, and a dollar account holds
$20 for its October date, tied to it by hand. Mark paid posts that payment, so an amount sent
with it must be in dollars. Skips without a database.
"""
import uuid
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import event, text

from app.tests.conftest import API, sw_db_reachable, sw_post, sw_share
from app.tests.test_paid_elsewhere_integration import _next, _press
from app.tests.test_recurring_missed_integration import (
    REF, _account, _card, _debit, _entry, _put, pin_clock)

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

OCT, NOV, DEC = "2026-10-05", "2026-11-05", "2026-12-05"
IN_USD = "This payment is in USD. Enter the amount in USD."
IN_PHP = "This payment is in PHP. Enter the amount in PHP."
HELD_IN_USD = ("This payment is held in USD. Leave the amount out to keep the held one, or "
               "change it in Activity.")
CONFIRMED = pytest.mark.parametrize("confirmed", [True, False], ids=["confirmed", "unconfirmed"])


@pytest.fixture
def home(sw, sw_client, sw_db, monkeypatch):
    """The shared household on 2026-10-18 in Manila. The owner also has a peso account, a peso
    card, a dollar account with $500 and a Utilities budget, none of them shared."""
    pin_clock(monkeypatch, REF)
    a = sw["a"]
    utilities = sw_post(sw_client, a, "/categories/", {"name": "Utilities", "kind": "expense"})["id"]
    sw_post(sw_client, a, "/allocations/", {
        "name": "Utilities", "allocation_type": "budget", "target_amount": 5_000,
        "period_frequency": "monthly", "period_start": "2026-10-01T00:00:00",
        "configuration": {"category_ids": [utilities]}})
    peso = _account(sw_client, a, "Peso account", balance=10_000)
    return {**sw, "client": sw_client, "db": sw_db, "utilities": utilities, "peso": peso,
            "card": _card(sw_client, a, peso, "Peso card"),
            "usd": _account(sw_client, a, "Dollar account", balance=500, currency="USD")}


def _stored(home, keys=True) -> dict:
    """Every row a payment could touch, whole: a refusal leaves all of it as it was."""
    home["db"].rollback()
    people = [home[k]["id"] for k in "abvds"]
    tables = ["budget_entries", "transactions", "accounts", "allocations"]
    if keys:
        tables.append("idempotency_keys")
    return {name: sorted((tuple(row) for row in home["db"].execute(
                text(f"SELECT * FROM {name} WHERE user_id = ANY(:p)"), {"p": people})), key=repr)
            for name in tables}


def _payment(home, txn_id) -> tuple:
    """``(account, amount, currency, posted)`` of a stored payment."""
    home["db"].rollback()
    row = home["db"].execute(text(
        "SELECT account_id, amount, currency, is_posted FROM transactions WHERE id = :t"),
        {"t": txn_id}).one()
    return row.account_id, float(row.amount), row.currency, row.is_posted


def _balances(home) -> tuple:
    """The peso account, the peso card and the dollar account."""
    home["db"].rollback()
    found = dict(home["db"].execute(text("SELECT id, balance FROM accounts WHERE id = ANY(:i)"),
                                    {"i": [home["peso"], home["card"], home["usd"]]}).all())
    return tuple(float(found[home[k]]) for k in ("peso", "card", "usd"))


def _occurrences(home, entry_id, who="a", **params) -> dict:
    """``{scheduled day: its row}`` of ``/occurrences``."""
    r = home["client"].get(f"{API}/budget-entries/{entry_id}/occurrences", params=params,
                           headers=home[who]["headers"])
    assert r.status_code == 200, r.text
    return {row["occurrence_date"]: row for row in r.json()["occurrences"]}


def _mark(home, entry_id, shown=None, key=None, who="a", day=OCT, **extra):
    """Mark paid as the app sends it, confirming the amount ``shown`` unless that is None."""
    body = {"occurrence_date": f"{day}T00:00:00", "transaction_date": f"{day}T00:00:00", **extra}
    if shown is not None:
        body.update(confirmed_due_date=day, confirmed_amount=shown)
    return _press(home, who, f"{entry_id}/materialize", body, key)


def _refused(home, before, r, status, sentence) -> None:
    """Exactly ``sentence``, and nothing is written or stored for the key."""
    assert (r.status_code, r.json()) == (status, {"detail": sentence})
    assert _stored(home) == before


def _tie(home, txn_id, entry_id, who="a") -> None:
    """Tie a payment to a bill, or untie it, as the transaction form does."""
    r = home["client"].put(f"{API}/transactions/{txn_id}", json={"budget_entry_id": entry_id},
                           headers=home[who]["headers"])
    assert r.status_code == 200, r.text


# --- The currency ------------------------------------------------------------------------------

BILLS = {
    # The bill, the account it is on, and what the form asks for today.
    "card_bill": ("card", {"amount": 1_000, "billing_kind": "bill"}, 1_000),
    "income": ("peso", {"amount": 1_000, "entry_type": "income"}, 1_000),
    "foreign_bill": ("peso", {"amount": 20, "currency": "USD"}, 1_100),
    "foreign_subscription": ("card", {"amount": 20, "currency": "USD",
                                      "billing_kind": "subscription"}, 1_100),
    "bank_bill": ("peso", {"amount": 1_000, "billing_kind": "bill"}, 1_000),
}
EACH_BILL = pytest.mark.parametrize("kind", BILLS)


def _held_in_dollars(home, kind) -> SimpleNamespace:
    """The bill of ``kind`` due October 5, and the $20 held for it on the dollar account."""
    account, extra, typed = BILLS[kind]
    income = kind == "income"
    entry = _entry(home["client"], home["a"], home[account], OCT, "Water",
                   **({} if income else {"category_id": home["utilities"]}), **extra)
    held = _dollars(home, entry, transaction_type="credit" if income else "debit")
    return SimpleNamespace(entry=entry, held=held, typed=typed, shown=extra["amount"],
                           sign=1 if income else -1)


def _dollars(home, entry_id, day=OCT, amount=20, **extra) -> int:
    """A payment held on the dollar account, tied to the bill by hand."""
    return _debit(home["client"], home["a"], home["usd"], day, "Water", amount=amount,
                  currency="USD", budget_entry_id=entry_id, **extra)


@CONFIRMED
@EACH_BILL
def test_an_amount_in_another_currency_is_refused(home, kind, confirmed):
    bill = _held_in_dollars(home, kind)
    before = _stored(home)

    r = _mark(home, bill.entry, bill.shown if confirmed else None, str(uuid.uuid4()),
              amount=bill.typed)

    _refused(home, before, r, 400, HELD_IN_USD)


@CONFIRMED
@EACH_BILL
def test_the_amount_is_posted_in_the_held_currency(home, kind, confirmed):
    bill = _held_in_dollars(home, kind)
    shown = bill.shown if confirmed else None
    before = _stored(home)
    r = _mark(home, bill.entry, shown, str(uuid.uuid4()), amount=bill.typed,
              amount_currency="PHP")
    _refused(home, before, r, 400, IN_USD)

    r = _mark(home, bill.entry, shown, str(uuid.uuid4()), amount=22.5, amount_currency="USD")

    assert (r.status_code, r.headers["X-Occurrence-Outcome"], r.json()["id"]) == (
        200, "posted_pending", bill.held), r.text
    assert _payment(home, bill.held) == (home["usd"], 22.5, "USD", True)
    assert _balances(home) == (10_000, 0, 500 + bill.sign * 22.5)
    assert _next(home, bill.entry) == NOV


@CONFIRMED
@EACH_BILL
def test_the_held_amount_is_posted_without_one(home, kind, confirmed):
    """The currency alone says nothing: without an amount it isn't read."""
    bill = _held_in_dollars(home, kind)
    r = _mark(home, bill.entry, bill.shown if confirmed else None, amount_currency="PHP")
    assert (r.status_code, r.json()["id"]) == (200, bill.held), r.text
    assert _payment(home, bill.held) == (home["usd"], 20, "USD", True)
    assert _balances(home) == (10_000, 0, 500 + bill.sign * 20)


@pytest.mark.parametrize("currency", ["USD", "PHP"])
@EACH_BILL
def test_a_paid_date_reads_no_currency(home, kind, currency):
    """A posted payment on a third account pays the date: today's answer, and $20 stays held."""
    bill = _held_in_dollars(home, kind)
    other = _account(home["client"], home["a"], "Another account", balance=3_000)
    posted = _debit(home["client"], home["a"], other, OCT, "Water", posted=True,
                    budget_entry_id=bill.entry,
                    transaction_type="credit" if kind == "income" else "debit")
    before = _stored(home)

    r = _mark(home, bill.entry, bill.shown, amount=bill.typed, amount_currency=currency)

    assert (r.status_code, r.headers["X-Occurrence-Outcome"], r.json()["id"]) == (
        200, "already_posted", posted), r.text
    assert _stored(home) == before


def _new_payment(home, how) -> tuple:
    """``(bill, the request, the account it is recorded on, its currency, the amount)``."""
    client, a = home["client"], home["a"]
    if how == "own_account":
        return _entry(client, a, home["peso"], OCT, "Water"), {}, "peso", "PHP", 900
    if how == "foreign_bill":
        entry = _entry(client, a, home["peso"], OCT, "Water", amount=20, currency="USD")
        return entry, {}, "peso", "PHP", 1_100
    if how in ("pay_from", "pay_from_and_move"):
        body = {"account_id": home["usd"], "make_entry_account": how == "pay_from_and_move"}
        return _entry(client, a, home["peso"], OCT, "Water"), body, "usd", "USD", 21
    if how == "charged":
        entry = _entry(client, a, home["card"], OCT, "Water", billing_kind="bill")
        return entry, {"is_posted": False}, "card", "PHP", 900
    assert how == "foreign_transfer"
    entry = _entry(client, a, home["peso"], OCT, "Savings", transfer_to_account_id=home["usd"])
    return entry, {"received_amount": 16}, "peso", "PHP", 900


@CONFIRMED
@pytest.mark.parametrize("how", ["own_account", "foreign_bill", "pay_from", "pay_from_and_move",
                                 "charged", "foreign_transfer"])
def test_a_new_payment_checks_the_currency(home, how, confirmed):
    entry, body, account, currency, amount = _new_payment(home, how)
    if confirmed:
        body["confirmed_due_date"] = OCT
        body["confirmed_amount"] = 20 if how == "foreign_bill" else 1_000
    other, sentence = ("PHP", IN_USD) if currency == "USD" else ("USD", IN_PHP)
    before = _stored(home)

    r = _mark(home, entry, key=str(uuid.uuid4()), amount=amount, amount_currency=other, **body)
    _refused(home, before, r, 400, sentence)
    r = _mark(home, entry, amount=amount, amount_currency=currency, **body)

    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (201, "created"), r.text
    assert _payment(home, r.json()["id"]) == (home[account], amount, currency, how != "charged")
    assert _next(home, entry) == NOV


def _to_loan(home) -> tuple:
    """``(a monthly transfer of 5,000 into a loan, its held October payment)``."""
    client, a = home["client"], home["a"]
    loan = _account(client, a, "Car loan", "loan", -100_000, loan_kind="auto",
                    loan_annual_rate=12, loan_term_months=24, loan_payment_amount=5_000,
                    loan_first_payment_date="2026-10-20", payment_account_id=home["peso"])
    entry = _entry(client, a, home["peso"], OCT, "Car loan", 5_000, transfer_to_account_id=loan)
    held = sw_post(client, a, "/transactions/", {
        "account_id": home["peso"], "transaction_type": "transfer", "amount": 5_000,
        "transfer_from_account_id": home["peso"], "transfer_to_account_id": loan,
        "loan_payment_kind": "scheduled", "description": "Car loan", "is_posted": False,
        "transaction_date": f"{OCT}T00:00:00", "budget_entry_id": entry})["id"]
    return entry, held


def test_a_held_loan_payment_checks_the_currency(home):
    entry, held = _to_loan(home)
    assert _occurrences(home, entry)[OCT]["held_currency"] == "PHP"
    before = _stored(home)
    r = _mark(home, entry, key=str(uuid.uuid4()), amount=6_000, amount_currency="USD")
    _refused(home, before, r, 400, IN_PHP)

    r = _mark(home, entry, amount=6_000, amount_currency="PHP")

    assert (r.status_code, r.json()["id"]) == (200, held), r.text
    assert _balances(home) == (4_000, 0, 500)  # the whole 6,000, interest included


def _said(home, entry_id, day=OCT, who="a") -> tuple:
    """``(linked, held_currency)`` of a day."""
    row = _occurrences(home, entry_id, who)[day]
    return row["linked"], row["held_currency"]


def test_which_currency_is_held(home):
    client, a = home["client"], home["a"]

    def water(account="peso", **extra):
        return _entry(client, a, home[account], OCT, "Water", **extra)

    # On the bill's own account, and on another one.
    own = water()
    assert _said(home, own) == (None, None)
    _debit(client, a, home["peso"], OCT, "Water", budget_entry_id=own)
    assert _said(home, own) == ("pending", "PHP")
    # Two of one bill on two dates, each its own.
    _dollars(home, own, NOV)
    assert (_said(home, own), _said(home, own, NOV)) == (("pending", "PHP"), ("pending", "USD"))

    # Entered for October, dated on November's day.
    dollar_card = _account(client, a, "Dollar card", "credit", 0, currency="USD",
                           billing_cycle_start=24, days_until_due_date=21)
    charged = _entry(client, a, dollar_card, OCT, "Films", billing_kind="bill")
    r = _mark(home, charged, is_posted=False, advance=False, amount=20,
              transaction_date=f"{NOV}T00:00:00")
    assert r.status_code == 201, r.text
    assert (_said(home, charged), _said(home, charged, NOV)) == (("pending", "USD"), (None, None))

    # Two on one date, a posted one, a refund.
    two = water()
    _dollars(home, two), _dollars(home, two)
    assert _said(home, two) == ("ambiguous", None)
    posted = water()
    _dollars(home, posted, posted=True)
    assert _said(home, posted) == ("posted", None)
    refund = water()
    _dollars(home, refund, transaction_type="credit")
    assert _said(home, refund) == ("pending", None)

    # A payment beside a refund: a confirmed Mark paid posts the payment, in its currency.
    held = _dollars(home, refund)
    assert _said(home, refund) == ("ambiguous", "USD")
    r = _mark(home, refund, 1_000, amount=21, amount_currency="USD")
    assert (r.status_code, r.json()["id"]) == (200, held), r.text
    assert _payment(home, held) == (home["usd"], 21, "USD", True)


def test_which_currency_is_held_when_shared(home):
    client, a, b = home["client"], home["a"], home["b"]
    # Held on an account of the owner's, the bill's own being shared: no payment stands for it.
    elsewhere = _entry(client, a, home["joint"], OCT, "Water")
    _dollars(home, elsewhere)
    assert _said(home, elsewhere) == _said(home, elsewhere, who="b") == (None, None)

    # Held on an account the owner may only look at now.
    savings = _account(client, b, "Dollar savings", "savings", 500, currency="USD")
    share = sw_share(home["db"], savings, a["id"], "editor", b["id"])
    lost = _entry(client, a, home["peso"], OCT, "Water")
    _debit(client, a, savings, OCT, "Water", amount=20, currency="USD", budget_entry_id=lost)
    assert _said(home, lost) == ("pending", "USD")
    home["db"].execute(text("UPDATE account_shares SET role = 'viewer' WHERE id = :s"),
                       {"s": share})
    home["db"].commit()
    assert _said(home, lost) == ("pending", None)

    # Held on the shared account, and paid from the owner's private one. Only the owner, who can
    # read that payment, is told that there is nothing left to post.
    paid = _entry(client, a, home["joint"], OCT, "Water")
    _debit(client, a, home["joint"], OCT, "Water", budget_entry_id=paid)
    without = _occurrences(home, paid, "b")
    assert _said(home, paid) == _said(home, paid, who="b") == ("pending", "PHP")
    _debit(client, a, home["a_private"], OCT, "Water", posted=True, budget_entry_id=paid)
    assert _said(home, paid) == ("pending", None)
    assert _occurrences(home, paid, "b") == without

    # The same with a refund beside the held one.
    _debit(client, a, home["joint"], OCT, "Water", budget_entry_id=paid,
           transaction_type="credit")
    assert _said(home, paid) == ("ambiguous", None)
    assert _said(home, paid, who="b") == ("ambiguous", "PHP")


@pytest.mark.parametrize("currency, sentence", [("PHP", IN_USD), (None, HELD_IN_USD)],
                         ids=["with_its_currency", "alone"])
def test_a_payment_held_meanwhile(home, currency, sentence):
    """The form read a date with nothing held. Someone ties $20 to it before the amount is sent."""
    bill = _entry(home["client"], home["a"], home["card"], OCT, "Water", billing_kind="bill")
    held = _dollars(home, None)
    assert _said(home, bill) == (None, None)
    _tie(home, held, bill)
    before, key = _stored(home), str(uuid.uuid4())
    sent = {"amount": 900, **({"amount_currency": currency} if currency else {})}

    for _ in range(2):
        _refused(home, before, _mark(home, bill, 1_000, key, **sent), 400, sentence)
    _tie(home, held, None)
    r = _mark(home, bill, 1_000, key, **sent)

    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (201, "created"), r.text
    assert _payment(home, r.json()["id"]) == (home["card"], 900, "PHP", True)
    assert _payment(home, held) == (home["usd"], 20, "USD", False)


def test_a_bill_moved_to_another_currency_meanwhile(home):
    """An amount that names its currency is refused. One that doesn't is read in the new one,
    which the server can't tell from an amount typed after the move."""
    bill = _entry(home["client"], home["a"], home["peso"], OCT, "Water", billing_kind="bill")
    _put(home["client"], home["a"], bill, {"account_id": home["usd"]})
    before = _stored(home)
    r = _mark(home, bill, 1_000, str(uuid.uuid4()), amount=900, amount_currency="PHP")
    _refused(home, before, r, 400, IN_USD)
    r = _mark(home, bill, 1_000, amount=90)
    assert r.status_code == 201, r.text
    assert _payment(home, r.json()["id"]) == (home["usd"], 90, "USD", True)


@contextmanager
def _statements():
    """The statements the application runs inside the block."""
    from app.core.database import engine

    seen = []

    def on_execute(conn, cursor, statement, parameters, context, executemany):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", on_execute)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", on_execute)


def test_held_payments_cost_a_fixed_number_of_reads(home):
    """``/occurrences`` of a bill with one held payment, and with one on every listed date,
    each on an account of its own."""
    client, a = home["client"], home["a"]

    def reads(entry_id):
        with _statements() as seen:
            rows = _occurrences(home, entry_id)
        return len(seen), [r["held_currency"] for r in rows.values()].count("USD")

    one = _entry(client, a, home["peso"], "2026-07-05", "Water")
    _dollars(home, one, "2026-07-05")
    many = _entry(client, a, home["peso"], "2026-07-05", "Power")
    for month in ("07", "08", "09", "10", "11"):
        account = _account(client, a, f"Dollars {month}", balance=100, currency="USD")
        _debit(client, a, account, f"2026-{month}-05", "Power", amount=20, currency="USD",
               budget_entry_id=many)
    (few, held_one), (more, held_many) = reads(one), reads(many)
    assert (held_one, held_many) == (1, 5)
    assert few == more
