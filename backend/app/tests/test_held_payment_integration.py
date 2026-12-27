"""A bill's date that already has a held (unposted) payment (STU-1023).

The first half is the currency. A bill is paid from a peso account, and a dollar account holds
$20 for its October date, tied to it by hand. Mark paid posts that payment, so an amount sent
with it must be in dollars.

The second half is a payment held on another account, which the schedule of a bill on a shared
account doesn't count. Mark paid, Charged and "Post all N due" would record the date again, so
they refuse until the person says that they want a second payment. Autopay asks nobody, so it
waits for that payment, and tells only the person who holds it (STU-1025). Skips without a
database.
"""
import json
import re
import uuid
from contextlib import contextmanager
from datetime import datetime
from types import SimpleNamespace

import pytest
from sqlalchemy import event, text

from app.tests.conftest import API, hh_tag_share, sw_db_reachable, sw_post, sw_share
from app.tests.test_balance_locking_integration import _race, engine, holder  # noqa: F401
from app.tests.test_materialize_undo_integration import in_order  # noqa: F401
from app.tests.test_paid_elsewhere_integration import (
    _autopay_on, _balance, _bill_account, _next, _press, _results, _rows, _shared_card)
from app.tests.test_recurring_missed_integration import (
    REF, _account, _card, _debit, _entry, _put, _snapshot, pin_clock)
from app.tests.test_settlement_autopay_integration import TOKEN, _flag, _job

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


@pytest.mark.parametrize("how", ["held", "new"])
def test_an_account_moved_to_another_currency_meanwhile(home, engine, holder, how):  # noqa: F811
    """The dollar account becomes a peso one while the press is on its way. The press waits for
    that change and checks the amount against the currency it would be posted in."""
    if how == "held":
        bill = _held_in_dollars(home, "bank_bill").entry
    else:
        bill = _entry(home["client"], home["a"], home["usd"], OCT, "Water", currency="USD")
    rows = _rows(home, bill)
    holder.execute(text("UPDATE accounts SET currency = 'PHP' WHERE id = :i"), {"i": home["usd"]})

    r = _race(engine, holder, lambda: _mark(home, bill, amount=20, amount_currency="USD"))

    assert (r.status_code, r.json()["detail"]) == (400, IN_USD.replace("USD", "PHP"))
    assert _rows(home, bill) == rows and _balances(home)[2] == 500


@contextmanager
def _statements():
    """The statements the application runs inside the block."""
    from app.core import database

    seen = []

    def on_execute(conn, cursor, statement, parameters, context, executemany):
        seen.append(statement)

    event.listen(database.engine, "before_cursor_execute", on_execute)
    try:
        yield seen
    finally:
        event.remove(database.engine, "before_cursor_execute", on_execute)


@pytest.mark.parametrize("bill_on, said", [("peso", ("held_currency", "USD")),
                                           ("joint", ("held_elsewhere", True))],
                         ids=["counted", "on_another_account"])
def test_held_payments_cost_a_fixed_number_of_reads(home, bill_on, said):
    """``/occurrences`` of a bill with one held payment, and with one on every listed date,
    each on an account of its own."""
    client, a = home["client"], home["a"]

    def reads(entry_id):
        with _statements() as seen:
            rows = _occurrences(home, entry_id)
        return len(seen), [r[said[0]] for r in rows.values()].count(said[1])

    one = _entry(client, a, home[bill_on], "2026-07-05", "Water")
    _dollars(home, one, "2026-07-05")
    many = _entry(client, a, home[bill_on], "2026-07-05", "Power")
    for month in ("07", "08", "09", "10", "11"):
        account = _account(client, a, f"Dollars {month}", balance=100, currency="USD")
        _debit(client, a, account, f"2026-{month}-05", "Power", amount=20, currency="USD",
               budget_entry_id=many)
    (few, held_one), (more, held_many) = reads(one), reads(many)
    assert (held_one, held_many) == (1, 5)
    assert few == more


def test_payments_shared_by_tag_cost_a_fixed_number_of_reads(home):
    """The editor also reads what carries the owner's Household tag. On one date or on five, a
    payment is held on the shared account and another is posted on the owner's private one, which
    doesn't carry the tag. Whether it does is asked once for all of them."""
    client, a, b = home["client"], home["a"], home["b"]
    hh_tag_share(home["db"], a, b)

    def reads(name, months):
        bill = _entry(client, a, home["joint"], "2026-07-05", name)
        for month in months:
            day = f"2026-{month}-05"
            _debit(client, a, home["joint"], day, name, budget_entry_id=bill)
            _debit(client, a, home["a_private"], day, name, posted=True, budget_entry_id=bill)
        with _statements() as seen:
            rows = _occurrences(home, bill, "b")
        return len(seen), [r["held_currency"] for r in rows.values()].count("PHP")

    (few, held_one), (more, held_many) = (
        reads("Water", ["07"]), reads("Power", ["07", "08", "09", "10", "11"]))
    assert (held_one, held_many) == (1, 5)
    assert few == more


# --- A payment held on another account --------------------------------------------------------
#
# "Water" is 1,000 a month on the shared "Joint account". The owner made it, and holds a payment
# for its October date on their private account, tied to it by hand. The schedule doesn't count
# that payment, so nothing stands for the date.

ALREADY = ("You already have a payment for Oct 5 on another account. It isn't posted yet, so "
           "nothing was recorded. To add a second one, use Mark paid in the app.")
ONE_AT_A_TIME = ("You already have a payment for Oct 5 on another account. Mark these dates paid "
                 "one at a time.")
PAY_FROM_TAKEN = "This occurrence already has a transaction; it stays on its own account"
ACTIVITY = "This occurrence is already charged; post it on the Activity page"
PRESSES = pytest.mark.parametrize("press", ["confirmed", "unconfirmed", "charged"])


def _water(home, next_day=OCT, account=None, who="a", **extra) -> int:
    budget = {"category_id": home["utilities"]} if who == "a" else {}
    return _entry(home["client"], home[who], account or home["joint"], next_day, "Water",
                  **budget, **extra)


def _hold(home, entry_id, day=OCT, account=None, who="a", **extra) -> int:
    """A payment on ``who``'s private account, tied to the bill by hand."""
    return _debit(home["client"], home[who], account or home[f"{who}_private"], day, "Water",
                  **{"budget_entry_id": entry_id, **extra})


def _of_kind(home, press) -> tuple:
    """``(a bill on a shared account, the request of the press)``."""
    account = _shared_card(home) if press == "charged" else home["joint"]
    body = {"is_posted": False} if press == "charged" else {}
    return _water(home, account=account, **({"billing_kind": "bill"} if press == "charged" else {})
                  ), {**body, "shown": 1_000 if press == "confirmed" else None}


def _delete(home, txn_id) -> None:
    r = home["client"].delete(f"{API}/transactions/{txn_id}", headers=home["a"]["headers"])
    assert r.status_code == 200, r.text


def _created(r) -> int:
    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (201, "created"), r.text
    return r.json()["id"]


def _elsewhere(home, entry_id, day=OCT, who="a") -> bool:
    return _occurrences(home, entry_id, who)[day]["held_elsewhere"]


MAKER = pytest.mark.parametrize("who", ["a", "b"], ids=["the_owner", "an_editor"])


@MAKER
@pytest.mark.parametrize("day", [OCT, "2026-10-18", NOV], ids=["missed", "due_today", "later"])
def test_held_elsewhere_is_told_to_the_maker(home, who, day):
    """Whether they own the shared account or are an editor of it."""
    water = _water(home, day, who=who)
    assert _elsewhere(home, water, day, who) is False
    held = _hold(home, water, day, who=who)
    row = _occurrences(home, water, who)[day]
    assert (row["held_elsewhere"], row["linked"], row["held_currency"]) == (True, None, None)
    # Not said of any other date, and not once it is posted.
    assert [d for d, r in _occurrences(home, water, who).items() if r["held_elsewhere"]] == [day]
    r = home["client"].put(f"{API}/transactions/{held}", json={"is_posted": True},
                           headers=home[who]["headers"])
    assert r.status_code == 200, r.text
    assert _elsewhere(home, water, day, who) is False


@MAKER
def test_held_elsewhere_agrees_with_to_pay_count(home, who):
    """A date for each way a payment can be tied to it: ``(on the bill's account, on the maker's
    private one)``, each a list of ``(held or posted, payment or refund)``."""
    from app.core.redaction import Redactor
    from app.models.budget_entry import BudgetEntry
    from app.models.user import User
    from app.services.forecast import unrecorded_occurrences
    from app.services.missed import dates_to_pay

    held, posted, refund = ("debit", False), ("debit", True), ("credit", False)
    dates = {
        "2026-02-05": ([], [], False),
        "2026-03-05": ([], [held], True),
        "2026-04-05": ([], [posted], False),
        "2026-05-05": ([], [held, posted], False),
        "2026-06-05": ([], [refund], False),
        "2026-07-05": ([refund], [held], True),
        "2026-08-05": ([held], [held], False),
        "2026-09-05": ([posted], [held], False),
        "2026-10-05": ([refund], [], False),
    }
    water = _water(home, "2026-02-05", who=who)
    for day, (own, private, _) in dates.items():
        for account, rows in ((home["joint"], own), (home[f"{who}_private"], private)):
            for kind, is_posted in rows:
                _hold(home, water, day, account, who, transaction_type=kind, posted=is_posted)

    rows = _occurrences(home, water, who)
    assert {day: rows[day]["held_elsewhere"] for day in dates} == {
        day: expected for day, (_, _, expected) in dates.items()}

    db = home["db"]
    db.rollback()
    entry, user = db.get(BudgetEntry, water), db.get(User, home[who]["id"])
    for occ in unrecorded_occurrences(db, [entry], REF.date())[water]:
        day = occ.date().isoformat()
        own, private, elsewhere = dates[day]
        if own:
            continue  # what counts for the schedule has its own rule
        left = dates_to_pay(db, [entry], {water: [occ]}, Redactor(db, user))[water]
        assert left == (0 if elsewhere or posted in private else 1), day


@pytest.mark.parametrize("what", ["income", "transfer"])
def test_held_elsewhere_is_for_expenses(home, what):
    if what == "income":
        entry, tied = _entry(home["client"], home["a"], home["joint"], OCT, "Pay",
                             entry_type="income"), {"transaction_type": "credit"}
    else:
        savings = _account(home["client"], home["a"], "Savings", "savings", 0)
        entry, tied = _entry(home["client"], home["a"], home["joint"], OCT, "Save",
                             transfer_to_account_id=savings), {}
    _hold(home, entry, **tied)
    assert _elsewhere(home, entry) is False
    _created(_mark(home, entry, 1_000))


def test_held_elsewhere_is_not_told_of_an_account_they_lost(home):
    """The payment is on someone's account that was shared with the maker, and no longer is.
    Nothing tells them of it, as ``to_pay_count`` doesn't, and the date is recorded."""
    share = sw_share(home["db"], home["b_private"], home["a"]["id"], "editor", home["b"]["id"])
    water = _water(home)
    _hold(home, water, account=home["b_private"])
    assert _elsewhere(home, water) is True
    home["db"].execute(text("DELETE FROM account_shares WHERE id = :s"), {"s": share})
    home["db"].commit()
    assert _elsewhere(home, water) is False
    _created(_mark(home, water, 1_000))


@pytest.mark.parametrize("who, sees_it", [("b", False), ("d", True), ("v", False), ("s", False)],
                         ids=["editor", "admin_who_sees_the_account", "viewer", "stranger"])
def test_held_elsewhere_is_only_its_makers(home, who, sees_it):
    """Two bills alike but for the owner's held payment: every reply about them is the same."""
    if sees_it:
        sw_share(home["db"], home["a_private"], home[who]["id"], "editor", home["a"]["id"])
    client, headers = home["client"], home[who]["headers"]
    without, water = (_water(home, "2026-09-05") for _ in range(2))

    def replies(entry_id):
        path = f"{API}/budget-entries/{entry_id}"
        day = {"occurrence_date": "2026-09-05T00:00:00"}
        sent = [
            client.get(f"{path}/occurrences", headers=headers),
            client.post(f"{path}/materialize", headers=headers, json={
                **day, "confirmed_due_date": "2026-09-05", "confirmed_amount": 1_000}),
            client.post(f"{path}/materialize-due", headers=headers)]
        home["db"].rollback()
        rows = [str(i) for (i,) in home["db"].execute(text(
            "SELECT id FROM transactions WHERE budget_entry_id = :e AND account_id = :j "
            "ORDER BY id"), {"e": entry_id, "j": home["joint"]})]
        return [_plain(r, str(entry_id), rows) for r in sent], len(rows)

    # A date the first press records and one that "Post all N due" does.
    _hold(home, water, "2026-09-05")
    _hold(home, water, OCT)
    expected, answers = replies(without), replies(water)

    assert answers == expected
    assert [status for status, *_ in expected[0]] == (
        [200, 201, 200] if who in "bd" else [404, 404, 404])
    assert expected[1] == (2 if who in "bd" else 0)


def _plain(r, entry_id, rows) -> tuple:
    """A reply as sent, with the ids and the times of writing, which no two rows share, named."""
    body = re.sub(r'"(created_at|updated_at)":"[^"]+"', r'"\1":"T"', r.text)
    for number, name in [(entry_id, "ENTRY"), *((t, f"ROW{i}") for i, t in enumerate(rows))]:
        body = re.sub(rf'(id":){number}\b', rf"\1{name}", body)
    return r.status_code, body, {k: v for k, v in r.headers.items() if k.startswith("x-occ")}


@PRESSES
def test_a_second_payment_is_refused(home, press):
    """The payment is tied after the dates were read."""
    water, sent = _of_kind(home, press)
    held = _hold(home, None)
    assert _elsewhere(home, water) is False
    _tie(home, held, water)
    assert _elsewhere(home, water) is True
    before, key = _stored(home), str(uuid.uuid4())

    for _ in range(2):
        _refused(home, before, _mark(home, water, key=key, **sent), 409, ALREADY)
    # Decided before the currency of the amount.
    r = _mark(home, water, key=key, amount=900, amount_currency="USD", **sent)
    _refused(home, before, r, 409, ALREADY)
    _delete(home, held)

    _created(_mark(home, water, key=key, **sent))
    assert _next(home, water) == NOV


@pytest.mark.parametrize("press", ["mark_paid", "post_all", "amount"])
def test_a_payment_tied_while_the_press_waits(home, in_order, press):  # noqa: F811
    """The two arrive together. The press waits for the one who ties the payment, then sees it."""
    water = _water(home, account=home["peso"] if press == "amount" else None)
    held = _dollars(home, None)
    path, body, status, sentence = {
        "mark_paid": ("materialize", {"occurrence_date": f"{OCT}T00:00:00"}, 409, ALREADY),
        "post_all": ("materialize-due", None, 409, ONE_AT_A_TIME),
        "amount": ("materialize", {"occurrence_date": f"{OCT}T00:00:00", "amount": 900}, 400,
                   HELD_IN_USD)}[press]

    _, r = in_order(lambda: _tie(home, held, water),
                    lambda: _press(home, "a", f"{water}/{path}", body, str(uuid.uuid4())))

    assert (r.status_code, r.json()) == (status, {"detail": sentence})
    assert [(row[0], row[3]) for row in _rows(home, water)] == [(held, False)]
    assert _next(home, water) == OCT


def test_a_second_payment_is_refused_after_what_changed(home):
    """The date confirmed another amount: ``due_changed``, as today."""
    water = _water(home)
    _hold(home, water)
    before = _stored(home)
    r = _mark(home, water, 900, str(uuid.uuid4()))
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "due_changed")
    assert _stored(home) == before


def test_a_second_payment_is_refused_by_the_day_it_falls_on(home):
    """The date was moved, so the sentence names the day the person sees in their lists."""
    water = _water(home)
    r = home["client"].put(f"{API}/budget-entries/{water}/occurrences/{OCT}/date",
                           json={"effective_date": "2026-10-08"}, headers=home["a"]["headers"])
    assert r.status_code == 200, r.text
    _hold(home, water)
    before = _stored(home)
    _refused(home, before, _mark(home, water), 409, ALREADY.replace("Oct 5", "Oct 8"))


@pytest.mark.parametrize("earlier", ["no_payment", "pending"])
def test_a_second_payment_is_refused_by_post_all_due(home, earlier):
    """September is due too, and has no payment or one that waits on the bill's account."""
    water = _water(home, "2026-09-05")
    pending = (_hold(home, water, "2026-09-05", home["joint"]) if earlier == "pending" else None)
    held = _hold(home, water)
    before, key = _stored(home), str(uuid.uuid4())

    def post_all():
        return _press(home, "a", f"{water}/materialize-due", key=key)

    for _ in range(2):
        _refused(home, before, post_all(), 409, ONE_AT_A_TIME)
    _delete(home, held)
    r = post_all()

    assert r.status_code == 200, r.text
    assert _results(r.json()) == [
        ("2026-09-05", "posted_pending" if pending else "created"), (OCT, "created")]
    assert [row[1:] for row in _rows(home, water)] == [
        (home["joint"], "2026-09-05", True), (home["joint"], OCT, True)]
    assert _balance(home, home["joint"]) == 8_000 and _next(home, water) == NOV


def test_post_all_due_ignores_a_later_date(home):
    """Only what is due now is posted, so November's held payment is in nobody's way."""
    water = _water(home)
    _hold(home, water, NOV)
    r = _press(home, "a", f"{water}/materialize-due")
    assert (r.status_code, _results(r.json())) == (200, [(OCT, "created")])


def test_post_all_due_at_midnight(home, monkeypatch):
    """October becomes due while the press is being answered: it wasn't checked, so it isn't
    recorded. The next press is refused."""
    from app.services import posting

    water = _water(home, "2026-09-05")
    held = _hold(home, water)
    pin_clock(monkeypatch, datetime(2026, 10, 4, 15, 59))  # 23:59 on October 4 in Manila
    real = posting.refuse_held_elsewhere

    def then_midnight(*args):
        real(*args)
        pin_clock(monkeypatch, datetime(2026, 10, 4, 16, 0))

    monkeypatch.setattr(posting, "refuse_held_elsewhere", then_midnight)
    r = _press(home, "a", f"{water}/materialize-due")

    assert (r.status_code, _results(r.json())) == (200, [("2026-09-05", "created")])
    assert [(row[2], row[3]) for row in _rows(home, water) if row[0] == held] == [(OCT, False)]
    assert len(_rows(home, water)) == 2 and _next(home, water) == OCT
    before = _stored(home)
    r = _press(home, "a", f"{water}/materialize-due", key=str(uuid.uuid4()))
    _refused(home, before, r, 409, ONE_AT_A_TIME)


@PRESSES
def test_a_second_payment_on_purpose(home, press):
    water, sent = _of_kind(home, press)
    held, key = _hold(home, water), str(uuid.uuid4())

    first = _mark(home, water, key=key, second_payment=True, **sent)
    after = _stored(home)
    again = _mark(home, water, key=key, second_payment=True, **sent)

    second = _created(first)
    assert (again.status_code, again.content) == (201, first.content)
    assert _stored(home) == after
    assert [(row[0], row[2], row[3]) for row in _rows(home, water)] == [
        (held, OCT, False), (second, OCT, press != "charged")]
    assert _payment(home, held) == (home["a_private"], 1_000, "PHP", False)
    assert _balance(home, home["a_private"]) == 5_000 and _next(home, water) == NOV


@PRESSES
def test_a_second_payment_that_is_the_first(home, press):
    """Without a held payment the field changes nothing."""
    replies = []
    for field in ({}, {"second_payment": True}):
        water, sent = _of_kind(home, press)
        r = _mark(home, water, key=str(uuid.uuid4()), **field, **sent)
        account = _bill_account(home, water)
        rows = [str(_created(r))]
        status, body, headers = _plain(r, str(water), rows)
        replies.append((status, re.sub(rf'(account_id":){account}\b', r"\1ACCOUNT", body), headers))
        assert len(_rows(home, water)) == 1
    assert replies[0] == replies[1]


@pytest.mark.parametrize("field", [{}, {"second_payment": True}], ids=["without", "with"])
def test_a_second_payment_from_another_account(home, field):
    """Pay from has its own refusal, and no way past it."""
    water = _water(home)
    _hold(home, water)
    before = _stored(home)
    r = _mark(home, water, 1_000, str(uuid.uuid4()), account_id=home["peso"], **field)
    _refused(home, before, r, 409, PAY_FROM_TAKEN)


@PRESSES
def test_a_second_payment_beside_a_refund(home, press):
    """A refund waits on the bill's account. It is what is linked to the date, and no payment."""
    water, sent = _of_kind(home, press)
    refund = _hold(home, water, account=_bill_account(home, water), transaction_type="credit")
    held, key = _hold(home, water), str(uuid.uuid4())
    row = _occurrences(home, water)[OCT]
    assert (row["linked"], row["held_elsewhere"]) == ("pending", True)
    before = _stored(home)
    _refused(home, before, _mark(home, water, key=key, **sent), 409, ALREADY)

    r = _mark(home, water, key=key, second_payment=True, **sent)

    if press == "charged":
        _refused(home, before, r, 409, ACTIVITY)
        return
    rows = {row[0]: row[3] for row in _rows(home, water)}
    if press == "confirmed":
        assert rows == {refund: False, held: False, _created(r): True}
    else:
        assert (r.status_code, r.json()["id"]) == (200, refund), r.text
        assert rows == {refund: True, held: False}


# --- Autopay waits for a payment held on another account --------------------------------------
#
# "Water" is 1,000 a week on the shared account, on autopay, with October 1, 8 and 15 due. Its
# maker holds a payment for the 8th on their private account, tied to it by hand.

FIRST, HELD, THIRD, NEXT = "2026-10-01", "2026-10-08", "2026-10-15", "2026-10-22"


def _weekly(home, first=FIRST, account=None, who="a", **extra) -> int:
    water = _water(home, first, account, who, cadence="weekly", **extra)
    _autopay_on(home, water)
    return water


def _started(home, who, trigger="button") -> dict:
    """The reply of the run ``who`` starts: "Post now", or the page's own as it opens."""
    r = _press(home, who, "post-due-installments", {"trigger": trigger})
    assert r.status_code == 200, r.text
    return r.json()


def _daily(home, **params) -> dict:
    from app.core.config import settings

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(settings, "JOB_TOKEN", TOKEN)
        return _job(home["client"], **params)


def _reason(body, entry_id) -> tuple:
    """``(posted, its reason, every reason counted)`` of a run's reply about one bill. The daily
    job's names no bill, so its reason is the one it counts."""
    if "entries" not in body:
        (reason, counted), = body["skipped"].items() or [(None, 0)]
        assert counted == (reason is not None)
        return body["posted"], reason, body["skipped"]
    line, = [line for line in body["entries"] if line["entry_id"] == entry_id]
    return line["posted"], line["skipped_reason"], body["skipped"]


def _due_row(home, entry_id, who="a") -> dict:
    row, = [row for row in _snapshot(home["client"], home[who])["autopay_due"]
            if row["source_id"] == entry_id] or [None]
    return row


def _due_dates(home, entry_id) -> list:
    """``(account, day)`` of the bill's posted payments, by day."""
    return sorted(((account, day) for _, account, day, posted in _rows(home, entry_id) if posted),
                  key=lambda row: row[1])


def _spent(home) -> float:
    """What the owner's Utilities budget has used."""
    r = home["client"].get(f"{API}/allocations/", headers=home["a"]["headers"])
    assert r.status_code == 200, r.text
    budget, = [row for row in r.json()["items"] if row["name"] == "Utilities"]
    return float(budget["current_amount"])


RUNS = {
    "job": lambda home, _: _daily(home),
    "maker_opens_the_page": lambda home, _: _started(home, "a", "page_open"),
    "maker_posts_now": lambda home, _: _started(home, "a"),
    "editor_opens_the_page": lambda home, _: _started(home, "b", "page_open"),
    "editor_posts_now": lambda home, _: _started(home, "b"),
    "turned_on_by_maker": lambda home, water: _turned_on(home, water, "a"),
    "turned_on_by_editor": lambda home, water: _turned_on(home, water, "b"),
}


def _turned_on(home, water, who) -> None:
    r = _press(home, who, f"{water}/auto-post", {"enabled": True, "expected_due": 3})
    assert r.status_code == 200, r.text
    assert r.json()["auto_post_enabled"] is True


@pytest.mark.parametrize("start", RUNS)
def test_autopay_waits_for_a_payment_held_elsewhere(home, start):
    """The date before it is paid. It and the one after wait, whoever starts the run."""
    water = _weekly(home)
    if start.startswith("turned_on"):
        home["db"].execute(text("UPDATE budget_entries SET auto_post_enabled = FALSE "
                                "WHERE id = :e"), {"e": water})
        home["db"].commit()
    held = _hold(home, water, HELD)
    payment = [row for row in _stored(home)["transactions"] if row[0] == held]
    assert len(payment) == 1 and _spent(home) == 0

    RUNS[start](home, water)

    assert _due_dates(home, water) == [(home["joint"], FIRST)]
    assert _next(home, water) == HELD
    assert [row for row in _stored(home)["transactions"] if row[0] == held] == payment
    assert (_balance(home, home["joint"]), _balance(home, home["a_private"])) == (9_000, 5_000)
    assert _spent(home) == 1_000
    after = _stored(home)
    _daily(home, dry_run=True)
    _daily(home)
    for who in "ab":
        _started(home, who)
    assert _stored(home) == after


@MAKER
def test_the_maker_sees_why_autopay_waits(home, who):
    """Whether they own the shared account or are an editor of it."""
    water = _weekly(home, who=who)
    _hold(home, water, HELD, who=who)

    def seen():
        row = _due_row(home, water, who)
        return row["state"], row["block_reason"], row["due_count"], row["postable_count"]

    assert seen() == ("held", "planned_payment", 3, 1)
    assert _reason(_started(home, who), water) == (1, "planned_payment", {"planned_payment": 1})
    assert seen() == ("held", "planned_payment", 2, 0)
    assert _reason(_daily(home), water) == (0, "planned_payment", {"planned_payment": 1})
    assert _due_dates(home, water) == [(home["joint"], FIRST)]


def _look_alike(home, day) -> int:
    """A payment on the shared account that looks like the one of ``day``, tied to no bill."""
    return _debit(home["client"], home["a"], home["joint"], day, "Something", posted=True)


@pytest.mark.parametrize("who", ["b", "d"], ids=["editor", "admin_who_sees_the_account"])
@pytest.mark.parametrize("case, posted, reason", [
    ("only_held", 1, None), ("possible_duplicate", 1, "possible_duplicate"),
    ("cannot_pay_all", 1, "insufficient_funds"),
    ("paid_privately", 0, "insufficient_funds")])
def test_only_the_maker_sees_why_autopay_waits(home, who, case, posted, reason):
    """Anyone else's row and reply are what they would be if nothing was held."""
    if who == "d":
        sw_share(home["db"], home["a_private"], home["d"]["id"], "admin", home["a"]["id"])
    # The shared account's 10,000 covers two payments of 4,000, not the three that are listed.
    water = _weekly(home, amount=1_000 if case in ("only_held", "possible_duplicate") else 4_000)
    if case == "possible_duplicate":
        _look_alike(home, "2026-10-16")
    elif case == "paid_privately":
        _hold(home, water, FIRST, posted=True)
    before = _due_row(home, water, who)
    assert (before["state"], before["block_reason"], before["due_count"]) == (
        "on" if reason is None else "held", reason, 3)

    _hold(home, water, HELD)

    assert _due_row(home, water, who) == before
    assert _due_row(home, water, "a")["block_reason"] == "planned_payment"
    assert _due_row(home, water, "v") is _due_row(home, water, "s") is None

    body = _started(home, who)

    assert _reason(body, water) == (posted, reason, {} if reason is None else {reason: 1})
    assert "planned" not in json.dumps(body)
    assert _next(home, water) == HELD
    after = _due_row(home, water, who)
    assert "blocking_payment" not in after and after["block_reason"] != "planned_payment"
    if case == "only_held":
        assert (after["state"], after["block_reason"], after["postable_count"]) == ("on", None, 2)


@pytest.mark.parametrize("who", ["b", "d"], ids=["editor", "admin"])
def test_only_the_maker_sees_why_autopay_waits_beside_a_like_bill(home, who):
    plain, water = _weekly(home), _weekly(home)
    _hold(home, water, HELD)
    rows = [_due_row(home, bill, who) for bill in (plain, water)]
    assert [row.pop("source_id") for row in rows] == [plain, water]
    assert rows[0] == rows[1]


ENDS = {
    # What the maker does: (the dates paid after the next run, by the bill's account or the
    # held payment's; the next date; whether the bill still waits).
    "posted": (["joint", "held", "joint"], NEXT),
    "moved": (["joint", "joint"], THIRD),
    "untied": (["joint", "joint", "joint"], NEXT),
    "deleted": (["joint", "joint", "joint"], NEXT),
    "account_closed": (["joint"], HELD),
    "second_payment": (["joint", "joint", "joint"], NEXT),
}


@pytest.mark.parametrize("change", ENDS)
def test_what_ends_the_wait(home, change):
    client, a = home["client"], home["a"]
    savings = _account(client, a, "Savings", balance=5_000)
    water = _weekly(home)
    held = _hold(home, water, HELD, savings, category_id=home["utilities"])
    _daily(home)
    assert _due_dates(home, water) == [(home["joint"], FIRST)]

    if change == "deleted":
        _delete(home, held)
    elif change == "account_closed":
        r = client.put(f"{API}/accounts/{savings}", json={"is_active": False},
                       headers=a["headers"])
        assert r.status_code == 200, r.text
    elif change == "second_payment":
        _created(_mark(home, water, 1_000, day=HELD, second_payment=True))
    else:
        body = {"posted": {"is_posted": True}, "untied": {"budget_entry_id": None},
                "moved": {"transaction_date": f"{THIRD}T00:00:00"}}[change]
        r = client.put(f"{API}/transactions/{held}", json=body, headers=a["headers"])
        assert r.status_code == 200, r.text
    _daily(home)

    accounts, day = ENDS[change]
    assert _due_dates(home, water) == [
        (savings if on == "held" else home["joint"], paid)
        for on, paid in zip(accounts, (FIRST, HELD, THIRD))]
    assert _next(home, water) == day
    joint = accounts.count("joint")
    assert _balance(home, home["joint"]) == 10_000 - 1_000 * joint
    assert _balance(home, savings) == (4_000 if change == "posted" else 5_000)
    assert _spent(home) == 1_000 * len(accounts)
    row = _due_row(home, water)
    if day == NEXT:
        assert row is None
    else:
        assert (row["block_reason"], row["postable_count"]) == ("planned_payment", 0)
    if change in ("second_payment", "account_closed", "moved"):
        assert _payment(home, held) == (savings, 1_000, "PHP", False)


def test_autopay_and_a_change_at_the_same_time_another_run(home, in_order):  # noqa: F811
    water = _weekly(home)
    held = _hold(home, water, HELD)
    opened, daily = in_order(lambda: _started(home, "a", "page_open"), lambda: _daily(home))
    assert _reason(opened, water) == (1, "planned_payment", {"planned_payment": 1})
    assert _reason(daily, water) == (0, "planned_payment", {"planned_payment": 1})
    assert _due_dates(home, water) == [(home["joint"], FIRST)]
    assert _payment(home, held) == (home["a_private"], 1_000, "PHP", False)
    assert (_next(home, water), _balance(home, home["joint"])) == (HELD, 9_000)


@pytest.mark.parametrize("change", ["tied", "posted", "second_payment"])
def test_autopay_and_a_change_at_the_same_time(home, in_order, change):  # noqa: F811
    """The run waits for the change to finish, then goes by it."""
    water = _weekly(home, HELD)
    held = _hold(home, None if change == "tied" else water, HELD)

    def posted():
        r = home["client"].put(f"{API}/transactions/{held}", json={"is_posted": True},
                               headers=home["a"]["headers"])
        assert r.status_code == 200, r.text

    _, body = in_order({
        "tied": lambda: _tie(home, held, water), "posted": posted,
        "second_payment": lambda: _created(
            _mark(home, water, 1_000, day=HELD, second_payment=True))}[change],
        lambda: _daily(home))

    joint, private = home["joint"], home["a_private"]
    expected = {"tied": [], "posted": [(private, HELD), (joint, THIRD)],
                "second_payment": [(joint, HELD), (joint, THIRD)]}[change]
    assert _due_dates(home, water) == expected
    assert _reason(body, water)[:2] == (
        (0, "planned_payment") if change == "tied" else (1, None))
    assert _next(home, water) == (HELD if change == "tied" else NEXT)
    assert _balance(home, joint) == 10_000 - 1_000 * [on for on, _ in expected].count(joint)
    assert _balance(home, private) == (4_000 if change == "posted" else 5_000)


@pytest.mark.parametrize("held", [
    "on_the_bills_account", "bill_not_shared", "refund", "beside_a_posted_one",
    "for_a_date_not_due", "on_an_account_they_lost", "by_someone_else"])
def test_what_does_not_make_autopay_wait(home, held):
    db = home["db"]
    home_account = home["peso"] if held == "bill_not_shared" else home["joint"]
    water = _weekly(home, account=home_account)
    paid = [(home_account, day) for day in (FIRST, HELD, THIRD)]
    if held == "on_the_bills_account":
        # The schedule counts it, so the run posts it.
        payment = _hold(home, water, HELD, home["joint"])
    elif held == "bill_not_shared":
        payment = _hold(home, water, HELD)
        paid[1] = (home["a_private"], HELD)
    elif held == "refund":
        payment = _hold(home, water, HELD, transaction_type="credit")
    elif held == "beside_a_posted_one":
        payment = _hold(home, water, HELD)
        _hold(home, water, HELD, posted=True)
        paid[1] = (home["a_private"], HELD)
    elif held == "for_a_date_not_due":
        payment = _hold(home, water, NEXT)
    elif held == "on_an_account_they_lost":
        share = sw_share(db, home["b_private"], home["a"]["id"], "editor", home["b"]["id"])
        payment = _hold(home, water, HELD, home["b_private"])
        db.execute(text("DELETE FROM account_shares WHERE id = :s"), {"s": share})
        db.commit()
    else:
        # Someone else's payment can't be tied to the bill, so it is written here.
        payment = _hold(home, None, HELD, who="b")
        db.execute(text("UPDATE transactions SET budget_entry_id = :e WHERE id = :t"),
                   {"e": water, "t": payment})
        db.commit()
    assert _due_row(home, water)["block_reason"] is None

    body = _daily(home)

    posts_it = held in ("on_the_bills_account", "bill_not_shared")
    assert _reason(body, water) == (2 if held == "beside_a_posted_one" else 3, None, {})
    assert _due_dates(home, water) == paid
    assert _payment(home, payment)[3] is posts_it
    assert _next(home, water) == NEXT
    assert _balance(home, home_account) == 10_000 - 1_000 * [on for on, _ in paid].count(
        home_account)


@pytest.mark.parametrize("look_alike, amount, reason, posted", [
    ("2026-10-02", 1_000, "possible_duplicate", 0), ("2026-10-09", 1_000, "planned_payment", 1),
    ("2026-10-16", 1_000, "planned_payment", 1), (None, 12_000, "insufficient_funds", 0),
    (None, 6_000, "planned_payment", 1)],
    ids=["duplicate_on_an_earlier_date", "duplicate_on_the_same_date",
         "duplicate_on_a_later_date", "cannot_pay_an_earlier_date", "cannot_pay_the_held_date"])
def test_the_first_date_that_waits_gives_the_reason(home, look_alike, amount, reason, posted):
    water = _weekly(home, amount=amount)
    if look_alike is not None:
        _look_alike(home, look_alike)
    balance = _balance(home, home["joint"])
    _hold(home, water, HELD)
    row = _due_row(home, water)
    assert (row["state"], row["block_reason"], row["postable_count"]) == ("held", reason, posted)

    assert _reason(_daily(home), water) == (posted, reason, {reason: 1})
    assert _next(home, water) == (HELD if posted else FIRST)
    assert _balance(home, home["joint"]) == balance - amount * posted


def test_a_varying_bill_on_autopay(home):
    """"Bill (amount varies)" pays its saved amount, and waits like any other."""
    water = _weekly(home, billing_kind="bill")
    held = _hold(home, water, HELD, amount=700)
    assert _reason(_daily(home), water)[:2] == (1, "planned_payment")
    assert _payment(home, held) == (home["a_private"], 700, "PHP", False)
    _delete(home, held)
    assert _reason(_daily(home), water)[:2] == (2, None)
    assert _due_dates(home, water) == [(home["joint"], day) for day in (FIRST, HELD, THIRD)]
    assert _balance(home, home["joint"]) == 7_000


@pytest.mark.parametrize("posted", [False, True], ids=["held", "posted"])
@pytest.mark.parametrize("bill", ["cash", "card_installment", "card_installment_at_review"])
def test_a_plan_with_a_last_payment_is_unchanged(home, bill, posted):
    """Its count of payments left doesn't know the payment, so every date is still recorded."""
    capped = {"end_mode": "after_occurrences", "max_occurrences": 6}
    if bill == "cash":
        water = _weekly(home, **capped)
        payment = _hold(home, water, HELD, posted=posted)
        assert _due_row(home, water)["block_reason"] is None
        assert _reason(_daily(home), water)[:2] == (3, None)
        account, days = home["joint"], [FIRST, HELD, THIRD]
    else:
        account = _shared_card(home)
        water = _water(home, "2026-08-05", account, **capped)
        payment = _hold(home, water, "2026-09-05", posted=posted)
        days = ["2026-08-05", "2026-09-05", OCT]
        if bill == "card_installment":
            _flag(home["db"], water, reviewed=True)
            assert _reason(_daily(home), water)[:2] == (3, None)
        else:
            r = home["client"].get(f"{API}/budget-entries/{water}/auto-post-review",
                                   headers=home["a"]["headers"])
            r = _press(home, "a", f"{water}/auto-post-review", {
                k: r.json()[k] for k in ("entry_version", "review_token")})
            assert r.status_code == 200, r.text
    assert [row for row in _due_dates(home, water) if row[0] == account] == [
        (account, day) for day in days]
    assert _payment(home, payment)[3] is posted


def test_the_row_names_the_held_payment(home):
    """The snapshot and the due list name it to the maker, as they do a loan's planned payment."""
    client, a = home["client"], home["a"]
    savings = _account(client, a, "Savings", balance=5_000)
    water = _weekly(home)

    def rows(who="a"):
        due = client.get(f"{API}/dashboard/due", headers=home[who]["headers"])
        assert due.status_code == 200, due.text
        listed, = [row for row in due.json()["autopay_due"] if row["source_id"] == water]
        assert listed == _due_row(home, water, who)
        return listed

    assert "blocking_payment" not in rows()
    later = _hold(home, water, THIRD)
    second, first = _hold(home, water, HELD, savings), _hold(home, water, HELD)
    named = {"id": second, "description": "Water", "amount": 1_000, "currency": "PHP",
             "date": HELD, "source_account_name": "Savings", "others": 1}
    assert second < first and rows()["blocking_payment"] == named
    _daily(home)
    assert rows()["blocking_payment"] == named
    assert "blocking_payment" not in rows("b")

    _put_payment(home, second, {"amount": 20.5, "description": "Water from savings"})
    _delete(home, first)
    assert rows()["blocking_payment"] == {
        **named, "description": "Water from savings", "amount": 20.5, "others": 0}
    # Dated on another day, and scheduled for this one.
    home["db"].execute(text(
        "UPDATE transactions SET occurrence_date = transaction_date, "
        "transaction_date = '2026-10-10' WHERE id = :t"), {"t": second})
    home["db"].commit()
    assert rows()["blocking_payment"]["date"] == "2026-10-10"
    _delete(home, second)
    assert rows()["blocking_payment"]["id"] == later

    # Any other reason names none, though one is still held.
    _look_alike(home, "2026-10-09")
    row = rows()
    assert row["block_reason"] == "possible_duplicate" and "blocking_payment" not in row


def _put_payment(home, txn_id, body) -> None:
    r = home["client"].put(f"{API}/transactions/{txn_id}", json=body,
                           headers=home["a"]["headers"])
    assert r.status_code == 200, r.text


def test_waiting_bills_cost_a_fixed_number_of_reads(home):
    """The maker's one shared bill and their ten, each waiting for a payment of its own on
    another account."""
    client, a = home["client"], home["a"]
    expected = {}

    def bill(number):
        account = _account(client, a, f"Savings {number}", balance=5_000)
        water = _weekly(home)
        expected[water] = (_hold(home, water, HELD, account), f"Savings {number}")

    def read(path):
        with _statements() as seen:
            r = client.get(f"{API}/dashboard/{path}", headers=a["headers"])
        assert r.status_code == 200, r.text
        assert {row["source_id"]: (row["blocking_payment"]["id"],
                                   row["blocking_payment"]["source_account_name"])
                for row in r.json()["autopay_due"]
                if row["block_reason"] == "planned_payment"} == expected
        return len(seen)

    bill(1)
    read("snapshot")  # the first one also stores the cards' statements
    few = {path: read(path) for path in ("snapshot", "due")}
    for number in range(2, 11):
        bill(number)
    assert len(expected) == 10
    assert {path: read(path) for path in few} == few
