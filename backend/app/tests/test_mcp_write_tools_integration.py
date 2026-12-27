"""The three write tools at ``/mcp`` (STU-919, AC1 to AC14).

``add_transaction``, ``pay_card`` and ``mark_bill_paid`` call their REST routes in-process as
the token's user, so the routes' access rules, money logic and idempotency decide every
write. ``request_id`` is the route's ``Idempotency-Key``; before a new ``add_transaction`` or
``pay_card`` the tool looks for the same account, amount and Manila date created in the last
10 minutes and answers ``possible_duplicate`` instead of posting.

The expected values are written in this file, independently of the tool code, from the
routes' own answers for the same user. The clock is pinned to Friday 2027-01-01, 10:00 in
Manila (02:00 UTC) unless a scenario moves it. Every token and figure here is made up.
"""
import json
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import httpx
import pytest
from sqlalchemy import text

from app.tests import test_mcp_transport_integration as transport
from app.tests.conftest import API, PRIVATE, sw_db_reachable, sw_post, sw_share
from app.tests.fixtures.realistic import pin_clock
from app.tests.test_mcp_list_accounts_integration import LIMIT, _wire_result, amount, compact
from app.tests.test_mcp_read_tools_integration import FIVE, failure, listed, token_for, tool

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

mcp_client = transport.mcp_client
mcp_on = transport.mcp_on

NOW = datetime(2027, 1, 1, 2, 0)  # Manila 10:00, Friday 1 January 2027
TODAY = "2027-01-01"
MIDNIGHT = "2027-01-01T00:00:00"
WRITE_TOOLS = ["add_transaction", "pay_card", "mark_bill_paid"]
EIGHT = FIVE + WRITE_TOOLS

# The tool's fixed texts, as the ticket and the descriptions state them.
NOT_WRITE = "This token cannot write."
CARD_REFUSED = "A transfer into a credit card can't be recorded here: use pay_card to pay a card."
LOAN_REFUSED = "Loan payments are not available from Claude."
OTHER_INPUT = (
    "This Idempotency-Key was already used for a different request. Nothing was recorded. If "
    "this retries an earlier call, send the same request_id with that call's arguments and give "
    "its date explicitly; do not switch to a new request_id for the same purchase.")
AMOUNT_INVALID = ("{} must be a decimal number greater than 0 with at most 13 digits before the "
                  "point and 2 after it, such as \"450.10\".")
ARGS_INVALID = "These arguments are missing or not valid: {}."
UNCONFIRMED_NOTE = ("Could not confirm whether this bill is charged to a credit card. If it is, a "
                    "charge was recorded on the card and the card was not paid.")
RECEIVED_UNREAD = ("The currency of received_amount could not be read, so it is shown as the "
                   "server returned it.")
MARKER = "Zq9Marker"
LOOKUP_FAILED = ("The duplicate check could not read recent transactions, so nothing was "
                 "recorded. Try again.")
SERVER_FAILED = "The server failed."
DUPLICATE = (
    "A transaction on the same account with the same amount and Manila date was created in the "
    "last 10 minutes, so nothing was recorded. If this really is another one, ask the user, then "
    "call again with allow_duplicate true.")
CHARGE_NOTE = ("This bill is charged to a credit card, so a charge was recorded on the card. "
               "The card was not paid.")
FRESH_ID = "Use a fresh request_id (a new UUID) for each new purchase, payment or bill."
RETRY = "When you retry, send the same request_id with the same arguments and give the date explicitly."
RACE = "The duplicate check is a warning, not a lock: two simultaneous calls can both pass it."
CARD_BILL = "A bill charged to a credit card records a charge on that card; it does not pay the card."


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    pin_clock(monkeypatch, NOW)


# ---- helpers ---------------------------------------------------------------------------------


def rid() -> str:
    return str(uuid.uuid4())


def writer(db, who):
    return token_for(db, who, "read,write")


def bank(client, who, name="Bank", balance=10_000, currency="PHP"):
    return sw_post(client, who, "/accounts/", {
        "name": name, "account_type": "checking", "balance": balance, "currency": currency})["id"]


def card(client, who, name="Card", currency="PHP"):
    return sw_post(client, who, "/accounts/", {
        "name": name, "account_type": "credit", "balance": 0, "currency": currency,
        "billing_cycle_start": 15, "days_until_due_date": 21, "credit_limit": 100_000})["id"]


def loan(client, who, payer, name="Loan"):
    return sw_post(client, who, "/accounts/", {
        "name": name, "account_type": "loan", "loan_kind": "auto", "balance": -100_000,
        "loan_annual_rate": 12, "loan_term_months": 24, "loan_payment_amount": 5_000,
        "loan_first_payment_date": "2026-10-20", "payment_account_id": payer})["id"]


def bill(client, who, account, value=1200, day="2026-12-25", **extra):
    return sw_post(client, who, "/budget-entries/", {
        "name": "Internet bill", "entry_type": "expense", "amount": value, "cadence": "monthly",
        "next_occurrence": f"{day}T00:00:00", "account_id": account, **extra})["id"]


def post_txn(client, who, account, value, when=MIDNIGHT, kind="debit", **extra):
    return sw_post(client, who, "/transactions/", {
        "account_id": account, "transaction_type": kind, "amount": value,
        "transaction_date": when, "description": "Seeded", **extra})


def balance(client, who, account) -> Decimal:
    r = client.get(f"{API}/accounts/{account}", headers=who["headers"])
    assert r.status_code == 200, r.text
    return Decimal(str(r.json()["balance"]))


def route_row(client, who, txn_id) -> dict:
    r = client.get(f"{API}/transactions/{txn_id}", headers=who["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def entry_of(client, who, entry_id) -> dict:
    r = client.get(f"{API}/budget-entries/{entry_id}", headers=who["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def rows_touching(db, *accounts) -> list:
    db.rollback()
    return [r for (r,) in db.execute(text(
        "SELECT id FROM transactions WHERE account_id = ANY(:a) OR transfer_from_account_id = ANY(:a) "
        "OR transfer_to_account_id = ANY(:a) ORDER BY id"), {"a": list(accounts)})]


def keys_of(db, *users) -> int:
    db.rollback()
    return db.execute(text("SELECT count(*) FROM idempotency_keys WHERE user_id = ANY(:u)"),
                      {"u": list(users)}).scalar()


def state(client, db, owner, accounts, entries=(), users=()) -> dict:
    """Balances (read as ``owner``), every row touching ``accounts``, the entries' schedules
    and the users' stored keys."""
    return {
        "balances": {a: balance(client, owner, a) for a in accounts},
        "rows": rows_touching(db, *accounts),
        "entries": {e: (entry_of(client, owner, e)["next_occurrence"],
                        entry_of(client, owner, e)["is_active"]) for e in entries},
        "keys": keys_of(db, *users) if users else None,
    }


def age_rows(db, ids, minutes):
    db.rollback()
    db.execute(text("UPDATE transactions SET created_at = created_at - make_interval(mins => :m) "
                    "WHERE id = ANY(:i)"), {"m": minutes, "i": list(ids)})
    db.commit()


def exp_row(row, received_currency=None) -> dict:
    """A route transaction as the write tools show it, written independently of the tool."""
    currency = row["currency"]
    if row["view"] == "limited":
        return {"id": row["id"], "view": "limited", "date": row["date"],
                "description": row["display_description"], "transaction_type": row["transaction_type"],
                "amount": amount(row["amount"], currency), "currency": currency,
                "is_posted": row["is_posted"]}
    out = {
        "id": row["id"], "view": row["view"], "transaction_date": row["transaction_date"],
        "description": row["description"], "transaction_type": row["transaction_type"],
        "amount": amount(row["amount"], currency), "currency": currency,
        "is_posted": row["is_posted"], "account_id": row["account_id"],
        "transfer_from_account_id": row["transfer_from_account_id"],
        "transfer_to_account_id": row["transfer_to_account_id"],
        "transfer_fee": amount(row["transfer_fee"], currency),
        "received_amount": (amount(row["received_amount"], received_currency)
                            if row["received_amount"] is not None else None),
        "received_currency": received_currency if row["received_amount"] is not None else None,
        "loan_payment_kind": row["loan_payment_kind"], "created_at": row["created_at"],
    }
    if row["view"] == "full":
        out["category_id"] = row["category_id"]
    else:
        out["category_name"] = row["category_name"]
    return out


def recorded(client, token, name, args) -> dict:
    """The payload of a write that posted (or replayed)."""
    _, _, payload = tool(client, token, name, args)
    assert payload["status"] == "recorded", payload
    return payload


def held(client, token, name, args) -> dict:
    _, _, payload = tool(client, token, name, args)
    assert payload["status"] == "possible_duplicate", payload
    assert payload["message"] == DUPLICATE
    return payload


@pytest.fixture
def inner(monkeypatch):
    """Every request the tools make to the app in-process (the test client uses its own
    transport, so only the tools' calls are counted)."""
    seen = []
    original = httpx.ASGITransport.handle_async_request

    async def counting(self, request):
        seen.append((request.method, request.url.path))
        return await original(self, request)

    monkeypatch.setattr(httpx.ASGITransport, "handle_async_request", counting)
    return seen


def direct(client, who, path, body, key):
    return client.post(f"{API}{path}", json=body, headers={**who["headers"], "Idempotency-Key": key})


def twin_rows(first, second, mapping) -> None:
    """Two route rows equal but for ids, times and the accounts ``mapping`` pairs."""
    def norm(row, swap):
        out = {k: v for k, v in row.items() if k not in ("id", "created_at", "updated_at", "permissions")}
        for key in ("account_id", "transfer_from_account_id", "transfer_to_account_id"):
            if out.get(key) is not None:
                out[key] = swap.get(out[key], out[key])
        return out

    assert norm(first, mapping) == norm(second, {})


# ---- AC1 ---------------------------------------------------------------------------------------


def test_read_only_token_cannot_call_a_write_tool(mcp_client, mcp_on, sw_client, sw_db, sw, inner,
                                                  monkeypatch):
    from app.mcp_server import write_tools

    # the write tools' direct database reads: the stored-key read and the two access checks
    reads = []
    for boundary in ("stored_key", "add_access", "payment_access"):
        real = getattr(write_tools, boundary)
        monkeypatch.setattr(write_tools, boundary,
                            lambda *a, _name=boundary, _real=real: reads.append(_name) or _real(*a))
    a = sw["a"]
    entry = bill(sw_client, a, sw["joint"])
    accounts = [sw["joint"], sw["a_private"], sw["a_card"]]
    before = state(sw_client, sw_db, a, accounts, [entry], [a["id"]])
    token = token_for(sw_db, a, "read")
    for name, args in (
        ("add_transaction", {"request_id": rid(), "account_id": sw["joint"],
                             "transaction_type": "debit", "amount": "450.10"}),
        ("pay_card", {"request_id": rid(), "account_id": sw["a_card"],
                      "from_account_id": sw["a_private"], "amount": "100"}),
        ("mark_bill_paid", {"request_id": rid(), "entry_id": entry, "occurrence_date": "2026-12-25"}),
    ):
        _, message = failure(mcp_client, token, name, args)
        assert message == NOT_WRITE, name
    assert inner == []
    assert reads == []
    assert state(sw_client, sw_db, a, accounts, [entry], [a["id"]]) == before
    # the instruments do see those reads for a token that may write
    recorded(mcp_client, writer(sw_db, a), "add_transaction", {
        "request_id": rid(), "account_id": sw["joint"], "transaction_type": "debit", "amount": "1"})
    recorded(mcp_client, writer(sw_db, a), "pay_card", {
        "request_id": rid(), "account_id": sw["a_card"], "from_account_id": sw["a_private"], "amount": "1"})
    assert reads == ["stored_key", "add_access", "stored_key", "payment_access"]


# ---- AC2 ---------------------------------------------------------------------------------------


def test_add_transaction_matches_the_transactions_route(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    me = sw_people("Twin", "Writer")
    token = writer(sw_db, me)
    food = sw_post(sw_client, me, "/categories/", {"name": "Food", "kind": "expense"})["id"]
    pay = sw_post(sw_client, me, "/categories/", {"name": "Pay", "kind": "income"})["id"]
    cases = (
        ("debit", {"amount": "450.10", "description": "Lunch", "category_id": food},
         {"amount": 450.1, "description": "Lunch", "category_id": food}),
        ("credit", {"amount": "20000.50", "description": "Salary", "category_id": pay,
                    "transaction_date": "2026-12-30", "currency": "PHP"},
         {"amount": 20000.5, "description": "Salary", "category_id": pay,
          "transaction_date": "2026-12-30T00:00:00", "currency": "PHP"}),
        ("transfer", {"amount": "1500", "description": "Savings"},
         {"amount": 1500, "description": "Savings"}),
    )
    for kind, tool_args, route_body in cases:
        x, y = bank(sw_client, me, "X"), bank(sw_client, me, "Y")
        x_to = y_to = None
        if kind == "transfer":
            x_to, y_to = bank(sw_client, me, "X to", 500), bank(sw_client, me, "Y to", 500)
            tool_args = {**tool_args, "transfer_to_account_id": x_to}
            route_body = {**route_body, "transfer_from_account_id": y, "transfer_to_account_id": y_to}
        payload = recorded(mcp_client, token, "add_transaction", {
            "request_id": rid(), "account_id": x, "transaction_type": kind, **tool_args})
        r = direct(sw_client, me, "/transactions/", {
            "account_id": y, "transaction_type": kind, "transaction_date": MIDNIGHT, **route_body}, rid())
        assert r.status_code == 200, r.text
        x_accounts = [i for i in (x, x_to) if i]
        y_accounts = [i for i in (y, y_to) if i]
        (x_row,) = rows_touching(sw_db, *x_accounts)
        (y_row,) = rows_touching(sw_db, *y_accounts)
        assert payload["transaction"]["id"] == x_row
        assert r.json()["id"] == y_row
        for xa, ya in zip(x_accounts, y_accounts):
            assert balance(sw_client, me, xa) == balance(sw_client, me, ya), kind
        twin_rows(route_row(sw_client, me, x_row), route_row(sw_client, me, y_row),
                  {x: y, **({x_to: y_to} if x_to else {})})
        assert payload["transaction"] == exp_row(route_row(sw_client, me, x_row)), kind


def test_pay_card_matches_the_card_payments_route(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    me = sw_people("Twin", "Payer")
    token = writer(sw_db, me)
    for currency, tool_extra, route_extra in (
        ("PHP", {}, {}),
        ("USD", {"received_amount": "5600.25"}, {"received_amount": "5600.25"}),
    ):
        x_card, y_card = card(sw_client, me, "X card"), card(sw_client, me, "Y card")
        x_pay = bank(sw_client, me, "X payer", 9_000, currency)
        y_pay = bank(sw_client, me, "Y payer", 9_000, currency)
        payload = recorded(mcp_client, token, "pay_card", {
            "request_id": rid(), "account_id": x_card, "from_account_id": x_pay, "amount": "100.50",
            "description": "Pay the card", **tool_extra})
        r = direct(sw_client, me, f"/cards/{y_card}/payments", {
            "amount": "100.50", "from_account_id": y_pay, "payment_date": TODAY,
            "description": "Pay the card", **route_extra}, rid())
        assert r.status_code == 201, r.text
        (x_row,) = rows_touching(sw_db, x_card, x_pay)
        (y_row,) = rows_touching(sw_db, y_card, y_pay)
        for xa, ya in ((x_card, y_card), (x_pay, y_pay)):
            assert balance(sw_client, me, xa) == balance(sw_client, me, ya), currency
        twin_rows(route_row(sw_client, me, x_row), route_row(sw_client, me, y_row),
                  {x_card: y_card, x_pay: y_pay})
        assert payload["transaction"] == exp_row(route_row(sw_client, me, x_row),
                                                 "PHP" if currency == "USD" else None)


def test_mark_bill_paid_matches_the_materialize_route(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    me = sw_people("Twin", "Biller")
    token = writer(sw_db, me)
    # a recurring bill on a bank account
    x, y = bank(sw_client, me, "X"), bank(sw_client, me, "Y")
    x_bill, y_bill = bill(sw_client, me, x), bill(sw_client, me, y)
    # one occurrence of a recurring transfer into a loan
    xl_pay, yl_pay = bank(sw_client, me, "X loan payer", 50_000), bank(sw_client, me, "Y loan payer", 50_000)
    x_loan, y_loan = loan(sw_client, me, xl_pay, "X loan"), loan(sw_client, me, yl_pay, "Y loan")
    x_lbill = bill(sw_client, me, xl_pay, 5_000, transfer_to_account_id=x_loan)
    y_lbill = bill(sw_client, me, yl_pay, 5_000, transfer_to_account_id=y_loan)

    for (xe, ye, x_accounts, y_accounts) in ((x_bill, y_bill, [x], [y]),
                                             (x_lbill, y_lbill, [xl_pay, x_loan], [yl_pay, y_loan])):
        payload = recorded(mcp_client, token, "mark_bill_paid", {
            "request_id": rid(), "entry_id": xe, "occurrence_date": "2026-12-25"})
        r = direct(sw_client, me, f"/budget-entries/{ye}/materialize", {
            "occurrence_date": "2026-12-25T00:00:00", "transaction_date": MIDNIGHT}, rid())
        assert r.status_code == 201, r.text
        (x_row,) = rows_touching(sw_db, *x_accounts)
        (y_row,) = rows_touching(sw_db, *y_accounts)
        for xa, ya in zip(x_accounts, y_accounts):
            assert balance(sw_client, me, xa) == balance(sw_client, me, ya)
        mapping = dict(zip(x_accounts, y_accounts))
        x_txn, y_txn = route_row(sw_client, me, x_row), route_row(sw_client, me, y_row)
        assert x_txn["budget_entry_id"] == xe and y_txn["budget_entry_id"] == ye
        twin_rows({**x_txn, "budget_entry_id": None}, {**y_txn, "budget_entry_id": None}, mapping)
        xs, ys = entry_of(sw_client, me, xe), entry_of(sw_client, me, ye)
        assert xs["next_occurrence"] == ys["next_occurrence"] == "2027-01-25T00:00:00Z"
        assert payload["transaction"] == exp_row(x_txn)
        assert payload["outcome"] == "created"
        assert payload["occurrence_date"] == "2026-12-25"
        if xe == x_lbill:
            assert x_txn["loan_payment_kind"] == "scheduled" == y_txn["loan_payment_kind"]
            assert x_txn["transfer_to_account_id"] == x_loan
            assert balance(sw_client, me, x_loan) == balance(sw_client, me, y_loan) > Decimal(-100_000)


# ---- AC3 ---------------------------------------------------------------------------------------


def test_same_request_id_replays_the_first_result(mcp_client, mcp_on, sw_client, sw_db, sw_people, monkeypatch,
                                                 inner):
    me = sw_people("Replay", "Writer")
    token = writer(sw_db, me)
    spend, payer, the_card = bank(sw_client, me, "Spend"), bank(sw_client, me, "Payer"), card(sw_client, me)
    billed = bank(sw_client, me, "Billed")
    entry = bill(sw_client, me, billed)
    cases = (
        ("add_transaction", {"account_id": spend, "transaction_type": "debit", "amount": "450.10"}, [spend]),
        ("pay_card", {"account_id": the_card, "from_account_id": payer, "amount": "300"}, [the_card, payer]),
        ("mark_bill_paid", {"entry_id": entry, "occurrence_date": "2026-12-25"}, [billed]),
    )
    paths = {"add_transaction": f"{API}/transactions/", "pay_card": f"{API}/cards/{the_card}/payments",
             "mark_bill_paid": f"{API}/budget-entries/{entry}/materialize"}
    for name, args, accounts in cases:
        args = {"request_id": rid(), **args}
        first = recorded(mcp_client, token, name, args)
        after_first = state(sw_client, sw_db, me, accounts, [entry], [me["id"]])
        assert len(after_first["rows"]) == 1
        if name != "mark_bill_paid":
            # a fresh id with the same input would be held back: the row matches
            held(mcp_client, token, name, {**args, "request_id": rid()})
        inner.clear()
        second = recorded(mcp_client, token, name, args)
        assert second == first, name
        # a stored key goes to the route: no duplicate lookup runs
        assert ("GET", f"{API}/transactions/") not in inner, name
        assert [c for c in inner if c[0] == "POST"] == [("POST", paths[name])], name
        assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == after_first
        if name == "pay_card":
            # the card closed since: a new payment would be refused, the replay is not
            sw_db.rollback()
            sw_db.execute(text("UPDATE accounts SET is_active = false WHERE id = :i"), {"i": the_card})
            sw_db.commit()
            assert recorded(mcp_client, token, name, args) == first
            assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == after_first

    # the date left out on both sides of Manila midnight, for each tool
    late, late_payer, late_card, late_billed = (bank(sw_client, me, "Late"), bank(sw_client, me, "Late payer"),
                                                card(sw_client, me, "Late card"), bank(sw_client, me, "Late billed"))
    late_entry = bill(sw_client, me, late_billed)
    for name, args, accounts, date_key in (
        ("add_transaction", {"account_id": late, "transaction_type": "debit", "amount": "99.95"}, [late],
         "transaction_date"),
        ("pay_card", {"account_id": late_card, "from_account_id": late_payer, "amount": "88.80"},
         [late_card, late_payer], "payment_date"),
        ("mark_bill_paid", {"entry_id": late_entry, "occurrence_date": "2026-12-25"}, [late_billed],
         "transaction_date"),
    ):
        pin_clock(monkeypatch, datetime(2026, 12, 31, 15, 55))
        args = {"request_id": rid(), **args}
        first = recorded(mcp_client, token, name, args)
        assert first["transaction"]["transaction_date"] == "2026-12-31T00:00:00Z", name
        after_first = state(sw_client, sw_db, me, accounts, [late_entry], [me["id"]])
        assert len(after_first["rows"]) == 1, name
        pin_clock(monkeypatch, datetime(2026, 12, 31, 16, 5))
        _, message = failure(mcp_client, token, name, args)
        assert message == OTHER_INPUT, name
        assert state(sw_client, sw_db, me, accounts, [late_entry], [me["id"]]) == after_first
        again = recorded(mcp_client, token, name, {**args, date_key: "2026-12-31"})
        assert again == first, name
        assert state(sw_client, sw_db, me, accounts, [late_entry], [me["id"]]) == after_first


def test_same_request_id_with_other_input_is_refused(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    me = sw_people("Other", "Input")
    token = writer(sw_db, me)
    spend, payer, the_card = bank(sw_client, me, "Spend"), bank(sw_client, me, "Payer"), card(sw_client, me)
    billed = bank(sw_client, me, "Billed")
    entry = bill(sw_client, me, billed)
    accounts = [spend, payer, the_card, billed]
    for name, args, other in (
        ("add_transaction", {"account_id": spend, "transaction_type": "debit", "amount": "450.10"},
         {"amount": "450.11"}),
        ("pay_card", {"account_id": the_card, "from_account_id": payer, "amount": "300"},
         {"amount": "301"}),
        ("mark_bill_paid", {"entry_id": entry, "occurrence_date": "2026-12-25"}, {"amount": "1300"}),
    ):
        args = {"request_id": rid(), **args}
        recorded(mcp_client, token, name, args)
        before = state(sw_client, sw_db, me, accounts, [entry], [me["id"]])
        _, message = failure(mcp_client, token, name, {**args, **other})
        assert message == OTHER_INPUT, name
        assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before
    # amounts one cent apart are two requests; one amount written three ways is one request
    args = {"request_id": rid(), "account_id": spend, "transaction_type": "debit", "amount": "100.01"}
    recorded(mcp_client, token, "add_transaction", args)
    before = state(sw_client, sw_db, me, accounts, [entry], [me["id"]])
    _, message = failure(mcp_client, token, "add_transaction", {**args, "amount": "100.02"})
    assert message == OTHER_INPUT
    assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before
    args = {"request_id": rid(), "account_id": spend, "transaction_type": "debit", "amount": "100"}
    first = recorded(mcp_client, token, "add_transaction", args)
    before = state(sw_client, sw_db, me, accounts, [entry], [me["id"]])
    for same in ("100.0", "100.00"):
        assert recorded(mcp_client, token, "add_transaction", {**args, "amount": same}) == first, same
    # a JSON number is not a decimal string: refused, whatever its value
    _, message = failure(mcp_client, token, "add_transaction", {**args, "amount": 100})
    assert message == ARGS_INVALID.format("amount")
    assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before


def test_replay_honors_current_route_access(mcp_client, mcp_on, sw_client, sw_db, sw, monkeypatch):
    from app.mcp_server import write_tools
    from app.models.account_share import AccountShare

    posted = []
    real_post = write_tools.post_route

    async def recording(client, jwt, path, body, key):
        response = await real_post(client, jwt, path, body, key)
        posted.append((path, key, response.status_code))
        return response

    monkeypatch.setattr(write_tools, "post_route", recording)

    a, b, d = sw["a"], sw["b"], sw["d"]
    joint, the_card = sw["joint"], sw["a_card"]
    card_share = sw_share(sw_db, the_card, d["id"], "admin", a["id"])
    d_bank = bank(sw_client, d, "Dee bank")
    entry = bill(sw_client, a, joint)
    accounts = [joint, the_card, sw["a_private"]]

    def downgrade(share_id, role):
        sw_db.rollback()
        sw_db.query(AccountShare).filter(AccountShare.id == share_id).update({"role": role})
        sw_db.commit()

    def check(who, name, args, path, body, share_id, role, detail):
        token = writer(sw_db, who)
        recorded(mcp_client, token, name, args)
        downgrade(share_id, role)
        before = state(sw_client, sw_db, a, accounts, [entry], [who["id"]])
        before_d = balance(sw_client, d, d_bank)
        posted.clear()
        _, message = failure(mcp_client, token, name, args)
        assert message == detail, name
        # the refusal is the keyed route's: one POST, with the request_id as its key
        assert posted == [(f"{API}{path}", args["request_id"], 404)], name
        # the route itself, sent the same key and body, refuses the same way
        r = direct(sw_client, who, path, body, args["request_id"])
        assert (r.status_code, r.json()) == (404, {"detail": detail}), name
        assert state(sw_client, sw_db, a, accounts, [entry], [who["id"]]) == before
        assert balance(sw_client, d, d_bank) == before_d

    key = rid()
    check(b, "add_transaction",
          {"request_id": key, "account_id": joint, "transaction_type": "debit", "amount": "75.25"},
          "/transactions/", {"account_id": joint, "transaction_type": "debit", "amount": 75.25,
                             "transaction_date": MIDNIGHT},
          sw["shares"]["b"], "viewer", "Account not found")
    downgrade(sw["shares"]["b"], "editor")
    # a card admin downgraded to editor, their funding account untouched
    key = rid()
    check(d, "pay_card",
          {"request_id": key, "account_id": the_card, "from_account_id": d_bank, "amount": "250"},
          f"/cards/{the_card}/payments", {"amount": 250.0, "from_account_id": d_bank, "payment_date": TODAY},
          card_share, "editor", "Account not found")
    key = rid()
    check(b, "mark_bill_paid", {"request_id": key, "entry_id": entry, "occurrence_date": "2026-12-25"},
          f"/budget-entries/{entry}/materialize",
          {"occurrence_date": "2026-12-25T00:00:00", "transaction_date": MIDNIGHT},
          sw["shares"]["b"], "viewer", "Budget entry not found")


def test_same_request_id_replays_when_first_call_commits_during_lookup(mcp_client, mcp_on, sw_client, sw_db,
                                                                       sw_people, monkeypatch):
    from app.mcp_server import write_tools

    me = sw_people("Race", "Writer")
    token = writer(sw_db, me)
    spend, payer, the_card = bank(sw_client, me, "Spend"), bank(sw_client, me, "Payer"), card(sw_client, me)
    real_stored, real_list = write_tools.stored_key, write_tools.list_page

    for name, args, accounts in (
        ("add_transaction", {"account_id": spend, "transaction_type": "debit", "amount": "450.10"}, [spend]),
        ("pay_card", {"account_id": the_card, "from_account_id": payer, "amount": "300"}, [the_card, payer]),
    ):
        args = {"request_id": rid(), **args}
        events, first = [], {}
        armed = [True]

        def pausing(user_id, key):
            found = real_stored(user_id, key)
            events.append(("key", found))
            if armed[0] and not found:
                armed[0] = False
                # the retry is paused here, just after it saw no stored key: the first call
                # (the same input and key, through the tool, on its own connection) commits now
                first["payload"] = recorded(mcp_client, token, name, args)
                events.append(("first committed",))
            return found

        async def listing(client, jwt, params):
            events.append(("list",))
            return await real_list(client, jwt, params)

        monkeypatch.setattr(write_tools, "stored_key", pausing)
        monkeypatch.setattr(write_tools, "list_page", listing)
        before = state(sw_client, sw_db, me, accounts)
        retry = recorded(mcp_client, token, name, args)
        monkeypatch.setattr(write_tools, "stored_key", real_stored)
        monkeypatch.setattr(write_tools, "list_page", real_list)

        assert retry == first["payload"], name
        # retry: no key; first call: no key, an empty lookup, its post; then the retry's
        # lookup sees the first row, and its second key check finds the first call's key
        assert events == [("key", False), ("key", False), ("list",), ("first committed",),
                          ("list",), ("key", True)], name
        after = state(sw_client, sw_db, me, accounts)
        assert len(after["rows"]) == len(before["rows"]) + 1 == 1 + len(before["rows"])
        assert after["rows"][-1] == retry["transaction"]["id"]
        moved = {a: after["balances"][a] - before["balances"][a] for a in accounts}
        expected = Decimal("-450.10") if name == "add_transaction" else None
        if expected is not None:
            assert moved == {spend: expected}
        else:
            assert moved[payer] == Decimal("-300.00")
            assert moved[the_card] == Decimal("300.00")

    # an earlier payment between currencies matches; the first call (sent past that warning with
    # allow_duplicate, which the route body leaves out) commits while the retry reads the card's
    # currency for its possible_duplicate answer
    import anyio.to_thread

    from app.mcp_server import read_tools

    usd, fx_card = bank(sw_client, me, "USD payer", 5_000, "USD"), card(sw_client, me, "FX card")
    pay = {"account_id": fx_card, "from_account_id": usd, "amount": "100", "received_amount": "5600"}
    earlier = recorded(mcp_client, token, "pay_card", {"request_id": rid(), **pay})
    args = {"request_id": rid(), **pay}
    real_fetch, armed, first = read_tools.fetch, [True], {}

    def first_call():
        first["payload"] = recorded(mcp_client, token, "pay_card", {**args, "allow_duplicate": True})

    async def enriching(client, jwt, path, params):
        if armed[0] and path == f"{API}/accounts/{fx_card}":
            armed[0] = False
            await anyio.to_thread.run_sync(first_call)
        return await real_fetch(client, jwt, path, params)

    monkeypatch.setattr(read_tools, "fetch", enriching)
    retry = recorded(mcp_client, token, "pay_card", args)
    monkeypatch.setattr(read_tools, "fetch", real_fetch)
    assert armed == [False]
    assert retry == first["payload"]
    assert rows_touching(sw_db, fx_card) == [earlier["transaction"]["id"], retry["transaction"]["id"]]


def test_request_id_is_fresh_after_the_existing_purge(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    from app.core.idempotency import purge_expired

    me = sw_people("Purge", "Writer")
    token = writer(sw_db, me)
    spend = bank(sw_client, me, "Spend")
    args = {"request_id": rid(), "account_id": spend, "transaction_type": "debit", "amount": "450.10"}
    first = recorded(mcp_client, token, "add_transaction", args)
    (row,) = rows_touching(sw_db, spend)
    sw_db.execute(text("UPDATE idempotency_keys SET created_at = created_at - interval '8 days' "
                       "WHERE user_id = :u AND key = :k"), {"u": me["id"], "k": args["request_id"]})
    sw_db.execute(text("UPDATE transactions SET created_at = created_at - interval '8 days' WHERE id = :i"),
                  {"i": row})
    sw_db.commit()
    # still stored: the same request replays the first row
    assert recorded(mcp_client, token, "add_transaction", args) == first
    assert rows_touching(sw_db, spend) == [row]
    assert balance(sw_client, me, spend) == Decimal("9549.90")
    sw_db.rollback()
    assert purge_expired(sw_db) >= 1
    assert keys_of(sw_db, me["id"]) == 0
    # purged: the same request_id is a new request and posts a second row
    again = recorded(mcp_client, token, "add_transaction", args)
    assert again["transaction"]["id"] != first["transaction"]["id"]
    assert rows_touching(sw_db, spend) == [row, again["transaction"]["id"]]
    assert balance(sw_client, me, spend) == Decimal("9099.80")


# ---- AC4 ---------------------------------------------------------------------------------------


def _seed_rows(db, user_id, account, count, start):
    """``count`` posted debits of 1.00 on ``account``, one second apart from ``start``."""
    from app.models.transaction import Transaction, TransactionType

    db.rollback()
    db.add_all([Transaction(user_id=user_id, account_id=account, amount=Decimal("1.00"),
                            currency="PHP", transaction_type=TransactionType.DEBIT, is_posted=True,
                            transfer_fee=0, description="Filler",
                            transaction_date=start + timedelta(seconds=i)) for i in range(count)])
    db.commit()


def test_possible_duplicate_blocks_until_allowed(mcp_client, mcp_on, sw_client, sw_db, sw, sw_people,
                                                 monkeypatch):
    from app.mcp_server import write_tools

    me = sw_people("Dupe", "Writer")
    token = writer(sw_db, me)

    # add_transaction
    spend = bank(sw_client, me, "Spend")
    args = {"account_id": spend, "transaction_type": "debit", "amount": "450.10"}
    first = recorded(mcp_client, token, "add_transaction", {"request_id": rid(), **args})
    before = state(sw_client, sw_db, me, [spend], (), [me["id"]])
    key = rid()
    hit = held(mcp_client, token, "add_transaction", {"request_id": key, **args, "amount": "450.1"})
    assert hit["transaction"] == first["transaction"]
    assert state(sw_client, sw_db, me, [spend], (), [me["id"]]) == before
    allowed = recorded(mcp_client, token, "add_transaction",
                       {"request_id": key, **args, "allow_duplicate": True})
    assert allowed["transaction"]["id"] != first["transaction"]["id"]
    assert rows_touching(sw_db, spend) == [first["transaction"]["id"], allowed["transaction"]["id"]]
    assert balance(sw_client, me, spend) == Decimal("9099.80")

    # pay_card between currencies: matched on the paying side's amount
    the_card, usd = card(sw_client, me, "PHP card"), bank(sw_client, me, "USD", 5_000, "USD")
    pay = {"account_id": the_card, "from_account_id": usd, "amount": "100", "received_amount": "5600"}
    first = recorded(mcp_client, token, "pay_card", {"request_id": rid(), **pay})
    assert (first["transaction"]["amount"], first["transaction"]["currency"]) == ("100.00", "USD")
    assert (first["transaction"]["received_amount"], first["transaction"]["received_currency"]) == ("5600.00", "PHP")
    before = state(sw_client, sw_db, me, [the_card, usd], (), [me["id"]])
    key = rid()
    hit = held(mcp_client, token, "pay_card", {"request_id": key, **pay, "received_amount": "5650"})
    assert hit["transaction"] == first["transaction"]
    assert state(sw_client, sw_db, me, [the_card, usd], (), [me["id"]]) == before
    allowed = recorded(mcp_client, token, "pay_card",
                       {"request_id": key, **pay, "received_amount": "5650", "allow_duplicate": True})
    assert len(rows_touching(sw_db, the_card)) == 2
    assert allowed["transaction"]["received_amount"] == "5650.00"

    # a match that is not on the first page of the transactions route
    pages = []
    real_list = write_tools.list_page

    async def listing(client, jwt, params):
        pages.append(dict(params))
        return await real_list(client, jwt, params)

    monkeypatch.setattr(write_tools, "list_page", listing)
    busy, busy_card, busy_payer = bank(sw_client, me, "Busy"), card(sw_client, me, "Busy card"), bank(sw_client, me, "Busy payer")
    first_add = recorded(mcp_client, token, "add_transaction", {
        "request_id": rid(), "account_id": busy, "transaction_type": "debit", "amount": "77.70"})
    first_pay = recorded(mcp_client, token, "pay_card", {
        "request_id": rid(), "account_id": busy_card, "from_account_id": busy_payer, "amount": "88.80"})
    for account in (busy, busy_card):
        _seed_rows(sw_db, me["id"], account, 1000, datetime(2027, 1, 1, 1, 0))
    for name, args, first_row in (
        ("add_transaction", {"account_id": busy, "transaction_type": "debit", "amount": "77.70"}, first_add),
        ("pay_card", {"account_id": busy_card, "from_account_id": busy_payer, "amount": "88.80"}, first_pay),
    ):
        pages.clear()
        before = state(sw_client, sw_db, me, [busy, busy_card, busy_payer], (), [me["id"]])
        hit = held(mcp_client, token, name, {"request_id": rid(), **args})
        assert hit["transaction"] == first_row["transaction"], name
        assert [p["offset"] for p in pages] == [0, 1000], name
        assert all(p["limit"] == 1000 for p in pages)
        assert state(sw_client, sw_db, me, [busy, busy_card, busy_payer], (), [me["id"]]) == before
    monkeypatch.setattr(write_tools, "list_page", real_list)

    # a shared_full row stored at 2026-12-31T16:00:00 is on 2027-01-01 in Manila
    a, b, d = sw["a"], sw["b"], sw["d"]
    joint = sw["joint"]
    seeded = post_txn(sw_client, a, joint, 321, "2026-12-31T16:00:00")
    assert route_row(sw_client, b, seeded["id"])["view"] == "shared_full"
    before = state(sw_client, sw_db, a, [joint], (), [b["id"]])
    hit = held(mcp_client, writer(sw_db, b), "add_transaction", {
        "request_id": rid(), "account_id": joint, "transaction_type": "debit", "amount": "321"})
    assert hit["transaction"] == exp_row(route_row(sw_client, b, seeded["id"]))
    assert state(sw_client, sw_db, a, [joint], (), [b["id"]]) == before
    sw_share(sw_db, sw["a_card"], d["id"], "admin", a["id"])
    paid = post_txn(sw_client, a, joint, 654, "2026-12-31T16:00:00", kind="transfer",
                    transfer_from_account_id=joint, transfer_to_account_id=sw["a_card"])
    assert route_row(sw_client, d, paid["id"])["view"] == "shared_full"
    d_bank = bank(sw_client, d, "Dee bank")
    before = state(sw_client, sw_db, a, [joint, sw["a_card"]], (), [b["id"], d["id"]])
    hit = held(mcp_client, writer(sw_db, d), "pay_card", {
        "request_id": rid(), "account_id": sw["a_card"], "from_account_id": d_bank, "amount": "654"})
    assert hit["transaction"] == exp_row(route_row(sw_client, d, paid["id"]))
    assert state(sw_client, sw_db, a, [joint, sw["a_card"]], (), [b["id"], d["id"]]) == before


# ---- AC5 ---------------------------------------------------------------------------------------


def test_duplicate_check_ignores_rows_that_differ_or_are_older(mcp_client, mcp_on, sw_client, sw_db, sw,
                                                               sw_people):
    me = sw_people("Near", "Miss")
    token = writer(sw_db, me)

    def posts(name, args, accounts):
        before = rows_touching(sw_db, *accounts)
        payload = recorded(mcp_client, token, name, {"request_id": rid(), **args})
        assert rows_touching(sw_db, *accounts) == before + [payload["transaction"]["id"]], (name, args)
        return payload

    # add_transaction: a candidate row of 450.10 on 2027-01-01, then one difference each
    for change in ("account", "other leg", "amount", "date", "older", "before Manila midnight"):
        x, other = bank(sw_client, me, "X"), bank(sw_client, me, "Other")
        when = "2026-12-31T15:59:59" if change == "before Manila midnight" else MIDNIGHT
        if change == "other leg":  # a transfer from X into Other: on Other's list, but X's row
            seeded = post_txn(sw_client, me, x, 450.10, kind="transfer", transfer_from_account_id=x,
                              transfer_to_account_id=other)["id"]
        else:
            seeded = post_txn(sw_client, me, x, 450.10, when)["id"]
        if change == "older":
            age_rows(sw_db, [seeded], 11)
        args = {"account_id": x, "transaction_type": "debit", "amount": "450.10"}
        if change in ("account", "other leg"):
            args["account_id"] = other
        elif change == "amount":
            args["amount"] = "450.11"
        elif change == "date":
            args["transaction_date"] = "2027-01-02"
        posts("add_transaction", args, [x, other])

    # pay_card: a payment of 100 USD (5,600 PHP received) on 2027-01-01, then one difference each
    for change in ("card", "amount", "date", "older", "received amount", "before Manila midnight",
                   "not a payment"):
        the_card, other_card = card(sw_client, me, "Card"), card(sw_client, me, "Other card")
        usd = bank(sw_client, me, "USD payer", 5_000, "USD")
        if change == "not a payment":
            # a charge on the card and a cash advance out of it, same amount and day: only a
            # transfer into the card is a payment
            php = bank(sw_client, me, "PHP payer", 20_000)
            post_txn(sw_client, me, the_card, 100)
            post_txn(sw_client, me, the_card, 100, kind="transfer", transfer_from_account_id=the_card,
                     transfer_to_account_id=php)
            posts("pay_card", {"account_id": the_card, "from_account_id": php, "amount": "100"},
                  [the_card, other_card, usd, php])
            continue
        if change == "before Manila midnight":
            seeded = post_txn(sw_client, me, usd, 100, "2026-12-31T15:59:59", kind="transfer",
                              transfer_from_account_id=usd, transfer_to_account_id=the_card,
                              received_amount=5600)["id"]
        else:
            seeded = recorded(mcp_client, token, "pay_card", {
                "request_id": rid(), "account_id": the_card, "from_account_id": usd, "amount": "100",
                "received_amount": "5600"})["transaction"]["id"]
        if change == "older":
            age_rows(sw_db, [seeded], 11)
        args = {"account_id": the_card, "from_account_id": usd, "amount": "100", "received_amount": "5600"}
        if change == "card":  # the same paying account and amount, to another card
            args["account_id"] = other_card
        elif change == "amount":
            args["amount"] = "100.01"
        elif change == "date":
            args["payment_date"] = "2026-12-31"
        elif change == "received amount":  # the earlier payment's received_amount, not its amount
            args["amount"] = "5600"
            args["from_account_id"] = bank(sw_client, me, "PHP payer", 20_000)
            args.pop("received_amount")
        posts("pay_card", args, [the_card, other_card, usd])

    # a recent candidate the caller sees only in the limited view is skipped
    a, b, d = sw["a"], sw["b"], sw["d"]
    joint, the_card = sw["joint"], sw["a_card"]
    hidden = post_txn(sw_client, a, joint, 333, kind="transfer", transfer_from_account_id=joint,
                      transfer_to_account_id=sw["a_private"])["id"]
    assert route_row(sw_client, b, hidden)["view"] == "limited"
    before = rows_touching(sw_db, joint)
    payload = recorded(mcp_client, writer(sw_db, b), "add_transaction", {
        "request_id": rid(), "account_id": joint, "transaction_type": "debit", "amount": "333"})
    assert rows_touching(sw_db, joint) == before + [payload["transaction"]["id"]]
    sw_share(sw_db, the_card, d["id"], "admin", a["id"])
    hidden = post_txn(sw_client, a, sw["a_private"], 444, kind="transfer",
                      transfer_from_account_id=sw["a_private"], transfer_to_account_id=the_card)["id"]
    assert route_row(sw_client, d, hidden)["view"] == "limited"
    d_bank = bank(sw_client, d, "Dee bank")
    before = rows_touching(sw_db, the_card)
    payload = recorded(mcp_client, writer(sw_db, d), "pay_card", {
        "request_id": rid(), "account_id": the_card, "from_account_id": d_bank, "amount": "444"})
    assert rows_touching(sw_db, the_card) == before + [payload["transaction"]["id"]]


# ---- AC6 ---------------------------------------------------------------------------------------


def test_write_where_the_user_cannot_edit_is_refused(mcp_client, mcp_on, sw_client, sw_db, sw, monkeypatch):
    from app.mcp_server import read_tools
    from app.models.account_share import AccountShare

    a, v, s = sw["a"], sw["v"], sw["s"]
    joint, the_card = sw["joint"], sw["a_card"]
    entry = bill(sw_client, a, joint)
    # recent rows the viewer reads in full, matching each request below: Vic recorded them
    # while an editor of the joint account and an admin of the card, then became a viewer of both
    card_share = sw_share(sw_db, the_card, v["id"], "admin", a["id"])
    shares = [sw["shares"]["v"], card_share]
    sw_db.query(AccountShare).filter(AccountShare.id == sw["shares"]["v"]).update({"role": "editor"})
    sw_db.commit()
    seen = post_txn(sw_client, v, joint, 450.10)["id"]
    paid = sw_post(sw_client, v, f"/cards/{the_card}/payments",
                   {"amount": "250", "from_account_id": joint, "payment_date": TODAY})["id"]
    sw_db.query(AccountShare).filter(AccountShare.id.in_(shares)).update({"role": "viewer"})
    sw_db.commit()
    assert route_row(sw_client, v, seen)["view"] == "full"
    assert route_row(sw_client, v, paid)["view"] == "full"
    s_bank = sw["s_bank"]
    accounts = [joint, the_card, sw["a_private"]]
    theirs = sw_post(sw_client, a, "/categories/", {"name": "Not yours", "kind": "expense"})["id"]
    for who, payer in ((v, joint), (s, s_bank)):
        token = writer(sw_db, who)
        before = state(sw_client, sw_db, a, accounts, [entry], [who["id"]])
        before_s = balance(sw_client, s, s_bank)
        for name, args, path, body in (
            ("add_transaction", {"account_id": joint, "transaction_type": "debit", "amount": "450.10"},
             "/transactions/", {"account_id": joint, "transaction_type": "debit", "amount": 450.1,
                                "transaction_date": MIDNIGHT}),
            ("pay_card", {"account_id": the_card, "from_account_id": payer, "amount": "250"},
             f"/cards/{the_card}/payments", {"amount": "250", "from_account_id": payer, "payment_date": TODAY}),
            ("mark_bill_paid", {"entry_id": entry, "occurrence_date": "2026-12-25"},
             f"/budget-entries/{entry}/materialize",
             {"occurrence_date": "2026-12-25T00:00:00", "transaction_date": MIDNIGHT}),
        ):
            r = sw_client.post(f"{API}{path}", json=body, headers=who["headers"])
            assert r.status_code == 404, (name, r.text)
            _, message = failure(mcp_client, token, name, {"request_id": rid(), **args})
            assert message == r.json()["detail"], name
        # no edit access and another user's category: the access check answers first
        r = sw_client.post(f"{API}/transactions/", json={
            "account_id": joint, "transaction_type": "debit", "amount": 450.1, "transaction_date": MIDNIGHT,
            "category_id": theirs}, headers=who["headers"])
        assert r.status_code == 404
        _, message = failure(mcp_client, token, "add_transaction", {
            "request_id": rid(), "account_id": joint, "transaction_type": "debit", "amount": "450.10",
            "category_id": theirs})
        assert message == "Account not found"
        # STU-927: the refusal comes first, even where the account lookup would fail too, with
        # posted left out (the card default would need the lookup) and with posted false
        real_fetch = read_tools.fetch

        async def accounts_down(client, jwt, path, params):
            if path.startswith(f"{API}/accounts/"):
                return httpx.Response(500, json={"detail": "down"})
            return await real_fetch(client, jwt, path, params)

        with monkeypatch.context() as patched:
            patched.setattr(read_tools, "fetch", accounts_down)
            for extra in ({}, {"posted": False}):
                _, message = failure(mcp_client, token, "add_transaction", {
                    "request_id": rid(), "account_id": joint, "transaction_type": "debit", "amount": "450.10",
                    **extra})
                assert message == "Account not found", extra
        assert state(sw_client, sw_db, a, accounts, [entry], [who["id"]]) == before
        assert balance(sw_client, s, s_bank) == before_s


# ---- AC7 ---------------------------------------------------------------------------------------


def test_tools_list_shows_exactly_the_eight_tools(mcp_client, mcp_on, sw_db, sw_people):
    who = sw_people("Eight", "Tools")
    for scopes in ("read", "read,write"):
        tools_ = listed(mcp_client, token_for(sw_db, who, scopes))
        assert sorted(t["name"] for t in tools_) == sorted(EIGHT), scopes
        assert len(tools_) == 8
        hints = {t["name"]: t["annotations"]["readOnlyHint"] for t in tools_}
        assert hints == {**{n: True for n in FIVE}, **{n: False for n in WRITE_TOOLS}}
        described = {t["name"]: t["description"] for t in tools_}
        for name in WRITE_TOOLS:
            assert FRESH_ID in described[name], name
            assert RETRY in described[name], name
        for name in ("add_transaction", "pay_card"):
            assert RACE in described[name], name
        assert RACE not in described["mark_bill_paid"]
        assert CARD_BILL in described["mark_bill_paid"]


# ---- AC8 ---------------------------------------------------------------------------------------


def test_add_transaction_refuses_a_transfer_into_a_card_or_loan(mcp_client, mcp_on, sw_client, sw_db, sw,
                                                                inner):
    a, s = sw["a"], sw["s"]
    source = sw["a_private"]
    s_card = card(sw_client, s, "Sam card")
    s_loan = loan(sw_client, s, sw["s_bank"], "Sam loan")
    token = writer(sw_db, a)
    accounts = [source, sw["a_card"], sw["a_loan"]]
    for destination, value, refusal in ((sw["a_card"], "610", CARD_REFUSED), (sw["a_loan"], "620", LOAN_REFUSED)):
        # a readable recent row matching the source account, amount and Manila date
        post_txn(sw_client, a, source, float(value))
        before = state(sw_client, sw_db, a, accounts, (), [a["id"]])
        for extra in ({}, {"allow_duplicate": True}):
            inner.clear()
            _, message = failure(mcp_client, token, "add_transaction", {
                "request_id": rid(), "account_id": source, "transaction_type": "transfer",
                "amount": value, "transfer_to_account_id": destination, **extra})
            assert message == refusal, (destination, extra)
            # refused before any transaction list is read, and nothing is posted
            assert inner == [], (destination, extra)
        assert state(sw_client, sw_db, a, accounts, (), [a["id"]]) == before
    # a destination the caller cannot see: the same answer as an id that does not exist
    before = state(sw_client, sw_db, a, accounts, (), [a["id"]])
    s_before = (balance(sw_client, s, s_card), balance(sw_client, s, s_loan))
    answers = []
    for destination in (s_card, s_loan, 2_000_000_000):
        _, message = failure(mcp_client, token, "add_transaction", {
            "request_id": rid(), "account_id": source, "transaction_type": "transfer",
            "amount": "610", "transfer_to_account_id": destination})
        answers.append(message)
    assert answers == ["Destination account not found"] * 3
    assert state(sw_client, sw_db, a, accounts, (), [a["id"]]) == before
    assert (balance(sw_client, s, s_card), balance(sw_client, s, s_loan)) == s_before


# ---- AC9 ---------------------------------------------------------------------------------------


def test_mark_bill_paid_twice_records_one_payment(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    me = sw_people("Twice", "Payer")
    token = writer(sw_db, me)
    billed = bank(sw_client, me, "Billed")
    entry = bill(sw_client, me, billed)
    first = recorded(mcp_client, token, "mark_bill_paid",
                     {"request_id": rid(), "entry_id": entry, "occurrence_date": "2026-12-25"})
    after = state(sw_client, sw_db, me, [billed], [entry], [me["id"]])
    assert after["rows"] == [first["transaction"]["id"]]
    assert after["balances"][billed] == Decimal("8800.00")
    assert after["entries"][entry] == ("2027-01-25T00:00:00Z", True)
    _, message = failure(mcp_client, token, "mark_bill_paid",
                         {"request_id": rid(), "entry_id": entry, "occurrence_date": "2026-12-25"})
    assert message == "Not an occurrence of this schedule"
    assert state(sw_client, sw_db, me, [billed], [entry], [me["id"]]) == after
    # the next occurrence is still unpaid: nothing links to it
    sw_db.rollback()
    linked = sw_db.execute(text("SELECT occurrence_date FROM transactions WHERE budget_entry_id = :e"),
                           {"e": entry}).all()
    assert [r[0] for r in linked] == [datetime(2026, 12, 25, tzinfo=timezone.utc)]


# ---- AC10 --------------------------------------------------------------------------------------


def test_mark_bill_paid_on_a_card_backed_bill_records_a_charge(mcp_client, mcp_on, sw_client, sw_db,
                                                               sw_people, monkeypatch):
    me = sw_people("Card", "Biller")
    token = writer(sw_db, me)
    the_card, payer = card(sw_client, me), bank(sw_client, me, "Payer")
    entry = bill(sw_client, me, the_card, 799)
    payload = recorded(mcp_client, token, "mark_bill_paid",
                       {"request_id": rid(), "entry_id": entry, "occurrence_date": "2026-12-25"})
    (row,) = rows_touching(sw_db, the_card, payer)
    txn = route_row(sw_client, me, row)
    assert (txn["transaction_type"], txn["account_id"], txn["transfer_to_account_id"]) == ("debit", the_card, None)
    assert balance(sw_client, me, the_card) == Decimal("-799.00")
    assert balance(sw_client, me, payer) == Decimal("10000.00")
    assert payload["transaction"] == exp_row(txn)
    assert payload["recorded_as"] == "card_charge"
    assert payload["notes"] == [CHARGE_NOTE]
    # a bill on a bank account says nothing of the kind
    plain = recorded(mcp_client, token, "mark_bill_paid", {
        "request_id": rid(), "entry_id": bill(sw_client, me, payer), "occurrence_date": "2026-12-25"})
    assert "recorded_as" not in plain and "notes" not in plain
    # the account cannot be read: the answer says the kind of record is unconfirmed, never
    # that it was an ordinary payment
    from app.mcp_server import read_tools

    real_fetch = read_tools.fetch

    async def accounts_down(client, jwt, path, params):
        if path.startswith(f"{API}/accounts/"):
            return httpx.Response(500, json={"detail": "down"})
        return await real_fetch(client, jwt, path, params)

    monkeypatch.setattr(read_tools, "fetch", accounts_down)
    other = bill(sw_client, me, the_card, 45.5)
    unsure = recorded(mcp_client, token, "mark_bill_paid",
                      {"request_id": rid(), "entry_id": other, "occurrence_date": "2026-12-25"})
    assert unsure["recorded_as"] == "unconfirmed"
    assert unsure["notes"] == [UNCONFIRMED_NOTE]
    assert (unsure["transaction"]["amount"], unsure["transaction"]["currency"]) == ("45.50", "PHP")


# ---- AC11 --------------------------------------------------------------------------------------


def test_write_tools_refuse_bad_input(mcp_client, mcp_on, sw_client, sw_db, sw_people, inner):
    me = sw_people("Bad", "Input")
    token = writer(sw_db, me)
    spend, other, payer, the_card = (bank(sw_client, me, "Spend"), bank(sw_client, me, "Other"),
                                     bank(sw_client, me, "Payer"), card(sw_client, me))
    billed = bank(sw_client, me, "Billed")
    entry = bill(sw_client, me, billed)
    accounts = [spend, other, payer, the_card, billed]
    before = state(sw_client, sw_db, me, accounts, [entry], [me["id"]])
    add = {"account_id": spend, "transaction_type": "debit", "amount": "10"}
    pay = {"account_id": the_card, "from_account_id": payer, "amount": "10"}
    mark = {"entry_id": entry, "occurrence_date": "2026-12-25"}
    bad = [
        ("add_transaction", {"request_id": "not-a-uuid", **add}),
        ("pay_card", {"request_id": "12345", **pay}),
        ("mark_bill_paid", {"request_id": "", **mark}),
        ("mark_bill_paid", {"request_id": rid(), "entry_id": entry}),
        ("mark_bill_paid", {"request_id": rid(), "entry_id": entry, "occurrence_date": "25 Dec"}),
        ("add_transaction", {"request_id": rid(), **add, "transaction_date": "tomorrow"}),
        ("pay_card", {"request_id": rid(), **pay, "payment_date": "2027/01/01"}),
    ]
    for value in ("0", "0.00", "-5", "abc", "NaN", "Infinity", "1e3x", 0, -5, "450.105", "0.001",
                  "12345678901234", "12345678901234.5", "0.0000000000000000001", 1e-19, 12345678901234.0,
                  "1e2"):
        bad += [("add_transaction", {"request_id": rid(), **add, "amount": value}),
                ("pay_card", {"request_id": rid(), **pay, "amount": value}),
                ("mark_bill_paid", {"request_id": rid(), **mark, "amount": value})]
    bad += [("pay_card", {"request_id": rid(), **pay, "received_amount": "-1"}),
            ("pay_card", {"request_id": rid(), **pay, "received_amount": "1.001"}),
            ("mark_bill_paid", {"request_id": rid(), **mark, "received_amount": "x"}),
            ("mark_bill_paid", {"request_id": rid(), **mark, "received_amount": "99999999999999"})]
    for kind in ("debit", "credit"):
        bad.append(("add_transaction", {"request_id": rid(), **add, "transaction_type": kind,
                                        "transfer_to_account_id": other}))
    bad.append(("add_transaction", {"request_id": rid(), **add, "transaction_type": "transfer"}))
    bad.append(("add_transaction", {"request_id": rid(), **add, "transaction_type": "refund"}))
    for name, args in bad:
        failure(mcp_client, token, name, args)
    assert inner == []
    # occurrence_date sent as JSON null: refused before the materialize route is called
    failure(mcp_client, token, "mark_bill_paid", {"request_id": rid(), "entry_id": entry, "occurrence_date": None})
    assert inner == []
    assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before
    assert before["entries"][entry] == ("2026-12-25T00:00:00Z", True)
    for name, field in (("add_transaction", "amount"), ("pay_card", "received_amount")):
        args = {"request_id": rid(), **(add if name == "add_transaction" else pay), field: "5.555"}
        _, message = failure(mcp_client, token, name, args)
        assert message == AMOUNT_INVALID.format(field), name

    # arguments the SDK refuses: a fixed message naming the argument, never its value
    for name, args, field in (
        ("add_transaction", {"request_id": rid(), **add, "transaction_type": MARKER}, "transaction_type"),
        ("add_transaction", {"request_id": rid(), **add, "account_id": MARKER}, "account_id"),
        ("pay_card", {"request_id": rid(), **pay, "from_account_id": [MARKER]}, "from_account_id"),
        ("pay_card", {"request_id": [MARKER], **{k: v for k, v in pay.items()}}, "request_id"),
        ("mark_bill_paid", {"request_id": rid(), **mark, "amount": {"x": MARKER}}, "amount"),
        ("mark_bill_paid", {"request_id": rid(), "entry_id": entry, "occurrence_date": None}, "occurrence_date"),
        ("mark_bill_paid", {"request_id": rid(), "entry_id": entry, "note": MARKER}, "occurrence_date"),
        ("add_transaction", {"request_id": MARKER * 3_000, "account_id": MARKER, "transaction_type": MARKER,
                             "amount": [MARKER] * 3_000}, "account_id, amount, transaction_type"),
        # STU-927: posted is a JSON boolean or null, never coerced from a string or a number
        ("add_transaction", {"request_id": rid(), **add, "posted": "false"}, "posted"),
        ("add_transaction", {"request_id": rid(), **add, "posted": 0}, "posted"),
    ):
        r, message = failure(mcp_client, token, name, args)
        assert message == ARGS_INVALID.format(field), (name, field)
        assert MARKER not in r.text, (name, field)
        assert len(_wire_result(r)) < LIMIT
    assert inner == []
    assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before

    # a retry whose amount differs only beyond the second decimal is refused before the route
    args = {"request_id": rid(), **add, "amount": "100.00"}
    first = recorded(mcp_client, token, "add_transaction", args)
    before = state(sw_client, sw_db, me, accounts, [entry], [me["id"]])
    inner.clear()
    _, message = failure(mcp_client, token, "add_transaction", {**args, "amount": "100.001"})
    assert message == AMOUNT_INVALID.format("amount")
    assert inner == []
    assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before
    assert recorded(mcp_client, token, "add_transaction", args) == first

    # the largest accepted amount reaches the row exactly
    largest = bank(sw_client, me, "Largest", 0)
    top = recorded(mcp_client, token, "add_transaction", {
        "request_id": rid(), "account_id": largest, "transaction_type": "debit", "amount": "9999999999999.99"})
    assert top["transaction"]["amount"] == "9999999999999.99"
    sw_db.rollback()
    assert sw_db.execute(text("SELECT amount FROM transactions WHERE id = :i"),
                         {"i": top["transaction"]["id"]}).scalar() == Decimal("9999999999999.99")
    assert balance(sw_client, me, largest) == Decimal("-9999999999999.99")

    # amounts are decimal strings only: a JSON number (decoded before any check could see its
    # digits) is refused with a fixed message, before any read or route call, for each tool
    before = state(sw_client, sw_db, me, accounts + [largest], [entry], [me["id"]])
    inner.clear()
    for name, args, field in (
        ("add_transaction", {"request_id": rid(), **add, "amount": 450.1}, "amount"),
        ("pay_card", {"request_id": rid(), **pay, "amount": 450.1}, "amount"),
        ("mark_bill_paid", {"request_id": rid(), **mark, "amount": 450.1}, "amount"),
        ("pay_card", {"request_id": rid(), **pay, "received_amount": 450.1}, "received_amount"),
        ("mark_bill_paid", {"request_id": rid(), **mark, "received_amount": 450.1}, "received_amount"),
        ("add_transaction", {"request_id": rid(), **add, "amount": 1.00000000000000001}, "amount"),
    ):
        r, message = failure(mcp_client, token, name, args)
        assert message == ARGS_INVALID.format(field), (name, field)
        assert "450.1" not in r.text
    assert inner == []
    assert state(sw_client, sw_db, me, accounts + [largest], [entry], [me["id"]]) == before
    # and the advertised schema says string, nothing else
    for listed_tool in listed(mcp_client, token):
        for field in ("amount", "received_amount"):
            if listed_tool["name"] in ("add_transaction", "pay_card", "mark_bill_paid") and \
                    field in listed_tool["inputSchema"]["properties"]:
                prop = listed_tool["inputSchema"]["properties"][field]
                assert prop["type"] == "string" and "anyOf" not in prop, (listed_tool["name"], field)

    # undeclared arguments are dropped before the route request is built
    payload = recorded(mcp_client, token, "add_transaction", {
        "request_id": rid(), **add, "receipt_url": "https://example.test/r.png", "budget_entry_id": entry})
    sw_db.rollback()
    stored = sw_db.execute(text("SELECT receipt_url, budget_entry_id FROM transactions WHERE id = :i"),
                           {"i": payload["transaction"]["id"]}).one()
    assert tuple(stored) == (None, None)


def test_mark_bill_paid_advertises_only_the_contract_arguments(mcp_client, mcp_on, sw_db, sw_people):
    who = sw_people("Six", "Arguments")
    (mark,) = [t for t in listed(mcp_client, token_for(sw_db, who, "read,write")) if t["name"] == "mark_bill_paid"]
    schema = mark["inputSchema"]
    assert sorted(schema["properties"]) == sorted(
        ["request_id", "entry_id", "occurrence_date", "amount", "received_amount", "transaction_date"])
    assert sorted(schema["required"]) == ["entry_id", "occurrence_date", "request_id"]


def test_mark_bill_paid_cannot_use_unadvertised_route_options(mcp_client, mcp_on, sw_client, sw_db,
                                                             sw_people, inner, monkeypatch):
    from app.mcp_server import write_tools

    bodies = []
    real_post = write_tools.post_route

    async def recording(client, jwt, path, body, key):
        bodies.append(json.loads(json.dumps(body)))
        return await real_post(client, jwt, path, body, key)

    monkeypatch.setattr(write_tools, "post_route", recording)
    me = sw_people("Hidden", "Options")
    token = writer(sw_db, me)
    the_card, elsewhere = card(sw_client, me), bank(sw_client, me, "Elsewhere")
    entry = bill(sw_client, me, the_card, 500)
    extras = {"account_id": elsewhere, "make_entry_account": True, "is_posted": False,
              "advance": False, "transfer_fee": 25}
    payload = recorded(mcp_client, token, "mark_bill_paid", {
        "request_id": rid(), "entry_id": entry, "occurrence_date": "2026-12-25", **extras})
    posts = [path for method, path in inner if method == "POST"]
    assert posts == [f"{API}/budget-entries/{entry}/materialize"]
    # only the contract's arguments reach the route
    assert bodies == [{"occurrence_date": "2026-12-25T00:00:00", "transaction_date": MIDNIGHT}]
    (row,) = rows_touching(sw_db, the_card, elsewhere)
    txn = route_row(sw_client, me, row)
    # the entry's own account, posted, no fee, and the schedule advanced
    assert (txn["account_id"], txn["is_posted"], amount(txn["transfer_fee"], "PHP")) == (the_card, True, "0.00")
    assert balance(sw_client, me, the_card) == Decimal("-500.00")
    assert balance(sw_client, me, elsewhere) == Decimal("10000.00")
    got = entry_of(sw_client, me, entry)
    assert (got["account_id"], got["next_occurrence"]) == (the_card, "2027-01-25T00:00:00Z")
    assert payload["transaction"]["id"] == row


# ---- AC12 --------------------------------------------------------------------------------------


def test_dates_default_to_today_in_manila(mcp_client, mcp_on, sw_client, sw_db, sw_people, monkeypatch):
    pin_clock(monkeypatch, datetime(2026, 12, 31, 16, 30))  # 2027-01-01 00:30 in Manila
    me = sw_people("Manila", "Today")
    token = writer(sw_db, me)
    spend, payer, the_card, billed = (bank(sw_client, me, "Spend"), bank(sw_client, me, "Payer"),
                                      card(sw_client, me), bank(sw_client, me, "Billed"))
    entry = bill(sw_client, me, billed, day="2026-12-20")
    add = recorded(mcp_client, token, "add_transaction", {
        "request_id": rid(), "account_id": spend, "transaction_type": "debit", "amount": "12"})
    pay = recorded(mcp_client, token, "pay_card", {
        "request_id": rid(), "account_id": the_card, "from_account_id": payer, "amount": "34"})
    mark = recorded(mcp_client, token, "mark_bill_paid", {
        "request_id": rid(), "entry_id": entry, "occurrence_date": "2026-12-20"})
    for payload in (add, pay, mark):
        assert route_row(sw_client, me, payload["transaction"]["id"])["transaction_date"] == MIDNIGHT + "Z"
    sw_db.rollback()
    occurred = sw_db.execute(text("SELECT transaction_date, occurrence_date FROM transactions WHERE id = :i"),
                             {"i": mark["transaction"]["id"]}).one()
    assert tuple(occurred) == (datetime(2027, 1, 1, tzinfo=timezone.utc),
                              datetime(2026, 12, 20, tzinfo=timezone.utc))
    assert route_row(sw_client, me, pay["transaction"]["id"])["is_posted"] is True


# ---- AC14 --------------------------------------------------------------------------------------


def test_write_tools_format_money_and_bound_responses(mcp_client, mcp_on, sw_client, sw_db, sw_people,
                                                     monkeypatch):
    me = sw_people("Money", "Format")
    token = writer(sw_db, me)
    spend, yen = bank(sw_client, me, "Spend"), bank(sw_client, me, "Yen", 100_000, "JPY")
    payer, the_card = bank(sw_client, me, "Payer"), card(sw_client, me)
    billed = bank(sw_client, me, "Billed")

    php = recorded(mcp_client, token, "add_transaction", {
        "request_id": rid(), "account_id": spend, "transaction_type": "debit", "amount": "450.1"})
    assert (php["transaction"]["amount"], php["transaction"]["currency"]) == ("450.10", "PHP")
    assert php["transaction"]["transfer_fee"] == "0.00"
    jpy = recorded(mcp_client, token, "add_transaction", {
        "request_id": rid(), "account_id": yen, "transaction_type": "debit", "amount": "1200"})
    assert (jpy["transaction"]["amount"], jpy["transaction"]["currency"]) == ("1200", "JPY")
    paid = recorded(mcp_client, token, "pay_card", {
        "request_id": rid(), "account_id": the_card, "from_account_id": payer, "amount": "99.9"})
    assert paid["transaction"]["amount"] == "99.90"
    r, _, marked = tool(mcp_client, token, "mark_bill_paid", {
        "request_id": rid(), "entry_id": bill(sw_client, me, billed, 1200.5), "occurrence_date": "2026-12-25"})
    assert marked["status"] == "recorded"
    assert marked["transaction"]["amount"] == "1200.50"
    assert len(_wire_result(r)) < LIMIT
    hit = held(mcp_client, token, "add_transaction", {
        "request_id": rid(), "account_id": spend, "transaction_type": "debit", "amount": "450.10"})
    assert hit["transaction"]["amount"] == "450.10"
    assert hit["transaction"] == php["transaction"]

    # a description too long for the budget is cut, and the answer says so
    huge = f"{PRIVATE} 説明 ünïcödé " * 2_000
    big = bank(sw_client, me, "Big")
    for name, args in (
        ("add_transaction", {"account_id": big, "transaction_type": "debit", "amount": "5",
                             "description": huge}),
        ("pay_card", {"account_id": the_card, "from_account_id": payer, "amount": "6", "description": huge[:255]}),
    ):
        r, result, payload = tool(mcp_client, token, name, {"request_id": rid(), **args})
        assert len(_wire_result(r)) < LIMIT
        if name == "add_transaction":
            assert payload["truncated"] is True
            cut = payload["transaction"]["description"]
            assert cut.endswith("…") and huge.startswith(cut[:-1]) and len(cut) < len(huge)
            assert compact(result).encode("utf-8") == _wire_result(r)
            # the same row returned with possible_duplicate is cut the same way
            r, _, hit = tool(mcp_client, token, name, {"request_id": rid(), **args})
            assert hit["status"] == "possible_duplicate" and hit["truncated"] is True
            shown = hit["transaction"]["description"]
            assert shown.endswith("…") and huge.startswith(shown[:-1])
            assert {**hit["transaction"], "description": None} == {**payload["transaction"], "description": None}
            assert len(_wire_result(r)) < LIMIT
        else:
            assert "truncated" not in payload

    # a payment between currencies whose card cannot be read: the route's received figure
    # unchanged, its currency null, and a note saying so (no assumed decimals)
    from app.mcp_server import read_tools

    real_fetch = read_tools.fetch

    async def accounts_down(client, jwt, path, params):
        if path.startswith(f"{API}/accounts/"):
            return httpx.Response(500, json={"detail": "down"})
        return await real_fetch(client, jwt, path, params)

    usd, fx_card = bank(sw_client, me, "USD", 5_000, "USD"), card(sw_client, me, "FX card")
    monkeypatch.setattr(read_tools, "fetch", accounts_down)
    unread = recorded(mcp_client, token, "pay_card", {
        "request_id": rid(), "account_id": fx_card, "from_account_id": usd, "amount": "10",
        "received_amount": "560.5"})
    monkeypatch.setattr(read_tools, "fetch", real_fetch)
    txn = route_row(sw_client, me, unread["transaction"]["id"])
    assert unread["transaction"]["received_amount"] == str(txn["received_amount"]) == "560.5"
    assert unread["transaction"]["received_currency"] is None
    assert unread["notes"] == [RECEIVED_UNREAD]
    assert (unread["transaction"]["amount"], unread["transaction"]["currency"]) == ("10.00", "USD")


def test_write_tools_report_route_errors(mcp_client, mcp_on, sw_client, sw_db, sw_people, monkeypatch,
                                        inner):
    from app.mcp_server import write_tools
    from app.routers import transactions as transactions_router
    from app.services import posting

    me = sw_people("Route", "Errors")
    stranger = sw_people("Other", "Owner")
    token = writer(sw_db, me)
    spend, payer, the_card, billed = (bank(sw_client, me, "Spend"), bank(sw_client, me, "Payer"),
                                      card(sw_client, me), bank(sw_client, me, "Billed"))
    entry = bill(sw_client, me, billed)
    theirs = sw_post(sw_client, stranger, "/categories/", {"name": "Theirs", "kind": "expense"})["id"]
    accounts = [spend, payer, the_card, billed]
    before = state(sw_client, sw_db, me, accounts, [entry], [me["id"]])

    # a refusal: the route's own message
    _, message = failure(mcp_client, token, "add_transaction", {
        "request_id": rid(), "account_id": spend, "transaction_type": "debit", "amount": "5",
        "category_id": theirs})
    assert message == "Category not found"
    _, message = failure(mcp_client, token, "pay_card", {
        "request_id": rid(), "account_id": spend, "from_account_id": payer, "amount": "5"})
    assert message == "Only a credit card takes a card payment"
    _, message = failure(mcp_client, token, "mark_bill_paid", {
        "request_id": rid(), "entry_id": entry, "occurrence_date": "2026-12-26"})
    assert message == "Not an occurrence of this schedule"
    assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before

    # an unhandled error in the route: exactly "The server failed.", nothing written
    def broken(*args, **kwargs):
        raise RuntimeError(f"{PRIVATE} internal detail /srv/secret/path")

    with monkeypatch.context() as patched:
        patched.setattr(transactions_router, "add_transaction", broken)
        patched.setattr(posting, "record_occurrence", broken)
        for name, args in (
            ("add_transaction", {"account_id": spend, "transaction_type": "debit", "amount": "5"}),
            ("pay_card", {"account_id": the_card, "from_account_id": payer, "amount": "5"}),
            ("mark_bill_paid", {"entry_id": entry, "occurrence_date": "2026-12-25"}),
        ):
            r, message = failure(mcp_client, token, name, {"request_id": rid(), **args})
            assert message == SERVER_FAILED, name
            for leak in (PRIVATE, "internal detail", "RuntimeError", "Traceback", "File \"", "/srv/"):
                assert leak not in r.text, (name, leak)
    assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before

    # the duplicate lookup fails: a tool error before anything is posted
    async def failing(client, jwt, params):
        return httpx.Response(500, json={"detail": f"{PRIVATE} lookup detail"})

    async def raising(client, jwt, params):
        raise httpx.ConnectError(f"{PRIVATE} connect detail")

    async def garbled(client, jwt, params):
        return httpx.Response(200, content=b"not json")

    # valid JSON that is not a usable page; seen_row is a full row of the lookup's kind, a
    # payment into the card from the spending account, made just now
    seen_row = {"id": 1, "view": "full", "account_id": spend, "transaction_type": "transfer",
                "transfer_from_account_id": spend, "transfer_to_account_id": the_card, "amount": 5.0,
                "currency": "PHP", "transaction_date": "2027-01-01T00:00:00Z", "is_posted": True,
                "created_at": datetime.now(timezone.utc).isoformat()}
    def page(body):
        async def answer(client, jwt, params):
            # json.dumps writes NaN and Infinity as the tokens JSON parsers read back
            return httpx.Response(200, content=json.dumps(body).encode())
        answer.__name__ = json.dumps(body)
        return answer

    def pages(*bodies):
        """One body per page: the page at offset n is the one after n rows."""
        async def answer(client, jwt, params):
            offset, seen = dict(params)["offset"], 0
            for body in bodies:
                if seen == offset:
                    return httpx.Response(200, content=json.dumps(body).encode())
                seen += len(body["items"])
            raise AssertionError("no page at that offset")
        answer.__name__ = json.dumps(bodies)
        return answer

    def one(**changes):
        return page({"items": [{**seen_row, **changes}], "total": 1, "has_more": False})

    shaped = [page({"items": {}, "total": 0, "has_more": False}),
              page({"items": [1], "total": 1, "has_more": False}),
              page({"items": [], "total": 1, "has_more": "no"}),
              page({"items": [], "total": 3, "has_more": True}),
              page({"items": None, "total": 0, "has_more": False}),
              page([]),
              page({"items": [{}], "total": 1, "has_more": False}),
              page({"items": [{**seen_row, "view": "partial"}], "total": 1, "has_more": False}),
              page({"items": [{k: v for k, v in seen_row.items() if k != "account_id"}], "total": 1,
                    "has_more": False}),
              # a full row any value of which the matcher cannot read fails the whole lookup,
              # whether or not it would have matched
              one(transaction_type="refund"),
              one(created_at="not a time", amount=6.0),
              one(transaction_date="31/12/2026"),
              one(amount="5"),
              one(amount=float("nan")),
              one(amount=float("inf")),
              one(currency="XYZ"),
              # a clean first page (no match on it) and a bad row on the second
              pages({"items": [{**seen_row, "amount": 999.0}], "total": 2, "has_more": True},
                    {"items": [{**seen_row, "transaction_type": "refund"}], "total": 2, "has_more": False})]
    for broken_list in (failing, raising, garbled, *shaped):
        monkeypatch.setattr(write_tools, "list_page", broken_list)
        for name, args in (
            ("add_transaction", {"account_id": spend, "transaction_type": "debit", "amount": "5"}),
            ("pay_card", {"account_id": the_card, "from_account_id": payer, "amount": "5"}),
        ):
            inner.clear()
            r, message = failure(mcp_client, token, name, {"request_id": rid(), **args})
            assert message == LOOKUP_FAILED, (name, broken_list.__name__)
            assert PRIVATE not in r.text
            assert [c for c in inner if c[0] == "POST"] == [], (name, broken_list.__name__)
    assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before


# ---- STU-927: the optional ``posted`` argument of add_transaction -------------------------------

NOT_READ = ("The account could not be read, so nothing was recorded. Try again, or say whether "
            "the purchase has posted by giving posted true or false.")
TXNS = f"{API}/transactions/"


def watch(monkeypatch):
    """Every body the tool sends to a write route, and every account read it makes (path and the
    token's user, as the inner request's JWT names it)."""
    from jose import jwt as jose_jwt

    from app.core.auth import ALGORITHM, SECRET_KEY
    from app.mcp_server import read_tools, write_tools

    # "calls" is every request to the transactions route (the duplicate lookup's GET and the
    # POST, with its answer's status) and every account read, in the order they were made
    seen = {"posts": [], "reads": [], "calls": []}
    real_post, real_fetch, real_list = write_tools.post_route, read_tools.fetch, write_tools.list_page

    async def posting(client, jwt, path, body, key):
        seen["posts"].append((path, json.loads(json.dumps(body)), key))
        response = await real_post(client, jwt, path, body, key)
        seen["calls"].append(("post", path, key, response.status_code))
        return response

    async def listing(client, jwt, params):
        seen["calls"].append(("list",))
        return await real_list(client, jwt, params)

    async def fetching(client, jwt, path, params):
        if path.startswith(f"{API}/accounts/"):
            who = jose_jwt.decode(jwt, SECRET_KEY, algorithms=[ALGORITHM])["sub"]
            seen["reads"].append((path, who))
            seen["calls"].append(("read", path, who))
        return await real_fetch(client, jwt, path, params)

    monkeypatch.setattr(write_tools, "post_route", posting)
    monkeypatch.setattr(write_tools, "list_page", listing)
    monkeypatch.setattr(read_tools, "fetch", fetching)
    return seen


def txn_body(account, value, kind="debit", **extra) -> dict:
    """The body the tool sends for a plain add_transaction dated today in Manila."""
    return {"account_id": account, "transaction_type": kind, "amount": value,
            "transaction_date": MIDNIGHT, **extra}


def key_records(db, user_id, key) -> list:
    """The stored request-id record(s), whole."""
    db.rollback()
    return [tuple(r) for r in db.execute(text("SELECT * FROM idempotency_keys WHERE user_id = :u AND key = :k"),
                                         {"u": user_id, "k": key})]


def test_add_transaction_card_debit_defaults_to_not_posted(mcp_client, mcp_on, sw_client, sw_db, sw_people,
                                                          monkeypatch):
    me = sw_people("Card", "Default")
    token = writer(sw_db, me)
    the_card = card(sw_client, me)
    for given, value, number in (({}, "450.10", 450.1), ({"posted": None}, "451.10", 451.1)):
        seen = watch(monkeypatch)
        args = {"request_id": rid(), "account_id": the_card, "transaction_type": "debit", "amount": value,
                **given}
        before = rows_touching(sw_db, the_card)
        payload = recorded(mcp_client, token, "add_transaction", args)
        assert payload["transaction"]["is_posted"] is False, given
        (new,) = [i for i in rows_touching(sw_db, the_card) if i not in before]
        assert payload["transaction"] == exp_row(route_row(sw_client, me, new)), given
        assert route_row(sw_client, me, new)["is_posted"] is False, given
        assert balance(sw_client, me, the_card) == Decimal("0.00"), given
        # the card was read once through the accounts route, as the token's user
        assert seen["reads"] == [(f"{API}/accounts/{the_card}", me["email"])], given
        assert seen["posts"] == [(TXNS, txn_body(the_card, number, is_posted=False), args["request_id"])], given


def test_add_transaction_other_defaults_stay_posted(mcp_client, mcp_on, sw_client, sw_db, sw_people,
                                                   monkeypatch):
    me = sw_people("Other", "Defaults")
    token = writer(sw_db, me)
    spend, the_card, dest = bank(sw_client, me, "Spend"), card(sw_client, me), bank(sw_client, me, "Dest", 500)
    cases = (
        ("debit on checking", {"account_id": spend, "transaction_type": "debit", "amount": "100"},
         txn_body(spend, 100), True, {spend: Decimal("9900.00")}),
        ("credit on a card", {"account_id": the_card, "transaction_type": "credit", "amount": "250"},
         txn_body(the_card, 250, kind="credit"), False, {the_card: Decimal("250.00")}),
        ("transfer out of checking",
         {"account_id": spend, "transaction_type": "transfer", "amount": "300", "transfer_to_account_id": dest},
         txn_body(spend, 300, kind="transfer", transfer_from_account_id=spend, transfer_to_account_id=dest),
         False, {spend: Decimal("9600.00"), dest: Decimal("800.00")}),
    )
    for label, args, body, looks_up, balances in cases:
        seen = watch(monkeypatch)
        args = {"request_id": rid(), **args}
        payload = recorded(mcp_client, token, "add_transaction", args)
        assert payload["transaction"]["is_posted"] is True, label
        assert route_row(sw_client, me, payload["transaction"]["id"])["is_posted"] is True, label
        for account, expected in balances.items():
            assert balance(sw_client, me, account) == expected, label
        # no is_posted key at all: the body is what the tool sent before this change
        assert seen["posts"] == [(TXNS, body, args["request_id"])], label
        assert "is_posted" not in seen["posts"][0][1], label
        # only a debit looks the account type up
        assert seen["reads"] == ([(f"{API}/accounts/{spend}", me["email"])] if looks_up else []), label


def test_add_transaction_posted_argument_overrides_the_default(mcp_client, mcp_on, sw_client, sw_db, sw_people,
                                                              monkeypatch):
    me = sw_people("Posted", "Override")
    token = writer(sw_db, me)
    spend, the_card, dest = bank(sw_client, me, "Spend"), card(sw_client, me), bank(sw_client, me, "Dest", 500)
    cases = (
        ("posted true on a card debit",
         {"account_id": the_card, "transaction_type": "debit", "amount": "75.25", "posted": True},
         txn_body(the_card, 75.25), True, {the_card: Decimal("-75.25")}),
        ("posted false on a checking debit",
         {"account_id": spend, "transaction_type": "debit", "amount": "60", "posted": False},
         txn_body(spend, 60, is_posted=False), False, {spend: Decimal("10000.00")}),
        ("posted false on a card credit",
         {"account_id": the_card, "transaction_type": "credit", "amount": "40", "posted": False},
         txn_body(the_card, 40, kind="credit", is_posted=False), False, {the_card: Decimal("-75.25")}),
        ("posted false on a transfer",
         {"account_id": spend, "transaction_type": "transfer", "amount": "30", "transfer_to_account_id": dest,
          "posted": False},
         txn_body(spend, 30, kind="transfer", transfer_from_account_id=spend, transfer_to_account_id=dest,
                  is_posted=False), False, {spend: Decimal("10000.00"), dest: Decimal("500.00")}),
        ("posted true on a checking debit",
         {"account_id": spend, "transaction_type": "debit", "amount": "20", "posted": True},
         txn_body(spend, 20), True, {spend: Decimal("9980.00")}),
    )
    for label, args, body, is_posted, balances in cases:
        seen = watch(monkeypatch)
        args = {"request_id": rid(), **args}
        payload = recorded(mcp_client, token, "add_transaction", args)
        assert payload["transaction"]["is_posted"] is is_posted, label
        assert route_row(sw_client, me, payload["transaction"]["id"])["is_posted"] is is_posted, label
        for account, expected in balances.items():
            assert balance(sw_client, me, account) == expected, label
        assert seen["reads"] == [], label  # the account type is never looked up
        assert seen["posts"] == [(TXNS, body, args["request_id"])], label
        assert ("is_posted" in seen["posts"][0][1]) is (not is_posted), label


def test_not_posted_request_replays_and_refuses_other_input(mcp_client, mcp_on, sw_client, sw_db, sw, sw_people,
                                                           monkeypatch):
    from app.models.account_share import AccountShare

    me = sw_people("Not", "Posted")
    token = writer(sw_db, me)
    the_card, spend = card(sw_client, me), bank(sw_client, me, "Spend")
    accounts = [the_card, spend]
    args = {"account_id": the_card, "transaction_type": "debit", "amount": "450.10"}

    # a card debit: leaving posted out and giving posted false are one request; posted true is another
    first_args = {"request_id": rid(), **args}
    first = recorded(mcp_client, token, "add_transaction", first_args)
    assert first["transaction"]["is_posted"] is False
    after = state(sw_client, sw_db, me, accounts, (), [me["id"]])
    record = key_records(sw_db, me["id"], first_args["request_id"])
    assert len(record) == 1 and len(after["rows"]) == 1
    for same in ({}, {"posted": False}, {"posted": None}):
        seen = watch(monkeypatch)
        again = recorded(mcp_client, token, "add_transaction", {**first_args, **same})
        assert again == first, same
        assert again["transaction"]["created_at"] == first["transaction"]["created_at"], same
        assert seen["posts"] == [(TXNS, txn_body(the_card, 450.1, is_posted=False), first_args["request_id"])], same
        assert state(sw_client, sw_db, me, accounts, (), [me["id"]]) == after, same
        assert key_records(sw_db, me["id"], first_args["request_id"]) == record, same
    _, message = failure(mcp_client, token, "add_transaction", {**first_args, "posted": True})
    assert message == OTHER_INPUT
    assert state(sw_client, sw_db, me, accounts, (), [me["id"]]) == after
    assert key_records(sw_db, me["id"], first_args["request_id"]) == record

    # a checking debit recorded posted (nothing given): posted false is another request, true the same
    bank_args = {"request_id": rid(), "account_id": spend, "transaction_type": "debit", "amount": "99.50"}
    posted_first = recorded(mcp_client, token, "add_transaction", bank_args)
    assert posted_first["transaction"]["is_posted"] is True
    after = state(sw_client, sw_db, me, accounts, (), [me["id"]])
    _, message = failure(mcp_client, token, "add_transaction", {**bank_args, "posted": False})
    assert message == OTHER_INPUT
    assert state(sw_client, sw_db, me, accounts, (), [me["id"]]) == after
    for same in ({}, {"posted": True}, {"posted": None}):
        assert recorded(mcp_client, token, "add_transaction", {**bank_args, **same}) == posted_first, same
        assert state(sw_client, sw_db, me, accounts, (), [me["id"]]) == after, same

    # a card debit made before this change: posted, by the REST route, with the old body and the same
    # caller and request id
    old = {"request_id": rid(), "account_id": the_card, "transaction_type": "debit", "amount": "320.75"}
    r = direct(sw_client, me, "/transactions/", txn_body(the_card, 320.75), old["request_id"])
    assert r.status_code == 200, r.text
    original = r.json()
    assert original["is_posted"] is True
    after = state(sw_client, sw_db, me, accounts, (), [me["id"]])
    record = key_records(sw_db, me["id"], old["request_id"])
    assert len(record) == 1
    seen = watch(monkeypatch)
    _, message = failure(mcp_client, token, "add_transaction", old)
    assert message == OTHER_INPUT
    # the body differs from the stored one only by is_posted false, and the route refused it
    assert seen["posts"] == [(TXNS, txn_body(the_card, 320.75, is_posted=False), old["request_id"])]
    assert state(sw_client, sw_db, me, accounts, (), [me["id"]]) == after
    assert key_records(sw_db, me["id"], old["request_id"]) == record
    seen = watch(monkeypatch)
    replay = recorded(mcp_client, token, "add_transaction", {**old, "posted": True})
    assert replay["transaction"] == exp_row(route_row(sw_client, me, original["id"]))
    assert replay["transaction"]["id"] == original["id"]
    assert replay["transaction"]["created_at"] == original["created_at"]
    assert replay["transaction"]["is_posted"] is True
    assert seen["posts"] == [(TXNS, txn_body(the_card, 320.75), old["request_id"])]
    assert state(sw_client, sw_db, me, accounts, (), [me["id"]]) == after
    assert key_records(sw_db, me["id"], old["request_id"]) == record

    # access lost after the first call: the retry gets the route's refusal and nothing changes
    a, d, shared_card = sw["a"], sw["d"], sw["a_card"]
    share = sw_share(sw_db, shared_card, d["id"], "admin", a["id"])
    lost = {"request_id": rid(), "account_id": shared_card, "transaction_type": "debit", "amount": "75.25"}
    d_token = writer(sw_db, d)
    original = recorded(mcp_client, d_token, "add_transaction", lost)
    assert original["transaction"]["is_posted"] is False
    sw_db.rollback()
    sw_db.query(AccountShare).filter(AccountShare.id == share).update({"role": "viewer"})
    sw_db.commit()
    before = state(sw_client, sw_db, a, [shared_card], (), [d["id"]])
    record = key_records(sw_db, d["id"], lost["request_id"])
    assert len(record) == 1

    def whole_row():
        sw_db.rollback()
        return [tuple(r) for r in sw_db.execute(text("SELECT * FROM transactions WHERE id = :i"),
                                                {"i": original["transaction"]["id"]})]

    row_before = whole_row()
    assert len(row_before) == 1
    seen = watch(monkeypatch)
    _, message = failure(mcp_client, d_token, "add_transaction", lost)
    assert message == "Account not found"
    # in order: the card read as the caller, then one keyed POST to the transactions route that
    # the route itself refused with 404 (so the refusal is not a local check); no lookup
    assert seen["calls"] == [("read", f"{API}/accounts/{shared_card}", d["email"]),
                             ("post", TXNS, lost["request_id"], 404)]
    assert seen["posts"] == [(TXNS, txn_body(shared_card, 75.25, is_posted=False), lost["request_id"])]
    assert whole_row() == row_before
    assert state(sw_client, sw_db, a, [shared_card], (), [d["id"]]) == before
    assert before["rows"] == [original["transaction"]["id"]]
    assert before["balances"][shared_card] == Decimal("0.00")
    assert key_records(sw_db, d["id"], lost["request_id"]) == record


def test_duplicate_check_counts_not_posted_rows(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    me = sw_people("Dupe", "NotPosted")
    token = writer(sw_db, me)
    the_card = card(sw_client, me)
    args = {"account_id": the_card, "transaction_type": "debit", "amount": "450.10"}
    first = recorded(mcp_client, token, "add_transaction", {"request_id": rid(), **args})
    assert first["transaction"]["is_posted"] is False
    before = state(sw_client, sw_db, me, [the_card], (), [me["id"]])
    assert len(before["rows"]) == 1
    # held back whether the new request would be posted or not (or says nothing)
    for extra in ({}, {"posted": True}, {"posted": False}):
        hit = held(mcp_client, token, "add_transaction", {"request_id": rid(), **args, **extra})
        assert hit["transaction"] == first["transaction"], extra
        assert state(sw_client, sw_db, me, [the_card], (), [me["id"]]) == before, extra
    # allowed: recorded, as the request says
    key = rid()
    allowed = recorded(mcp_client, token, "add_transaction", {"request_id": key, **args, "allow_duplicate": True})
    assert allowed["transaction"]["id"] != first["transaction"]["id"]
    assert allowed["transaction"]["is_posted"] is False
    assert rows_touching(sw_db, the_card) == [first["transaction"]["id"], allowed["transaction"]["id"]]
    posted_one = recorded(mcp_client, token, "add_transaction", {
        "request_id": rid(), **args, "posted": True, "allow_duplicate": True})
    assert posted_one["transaction"]["is_posted"] is True
    assert balance(sw_client, me, the_card) == Decimal("-450.10")


def test_card_default_refuses_when_the_account_cannot_be_read(mcp_client, mcp_on, sw_client, sw_db, sw_people,
                                                             monkeypatch, inner):
    from app.mcp_server import read_tools

    me = sw_people("Unreadable", "Account")
    token = writer(sw_db, me)
    the_card = card(sw_client, me)
    path = f"{API}/accounts/{the_card}"
    real_fetch = read_tools.fetch
    answer = {}

    async def reading(client, jwt, p, params):
        if p == path and "answer" in answer:
            if isinstance(answer["answer"], Exception):
                raise answer["answer"]
            return answer["answer"]
        return await real_fetch(client, jwt, p, params)

    monkeypatch.setattr(read_tools, "fetch", reading)
    seen = watch(monkeypatch)  # wraps the stub above, so reads are still counted
    good = {"id": the_card, "name": "Card", "currency": "PHP"}
    failures = (
        ("the read raises", httpx.ConnectError(f"{MARKER} down"), NOT_READ),
        ("account_type missing", httpx.Response(200, json=good), NOT_READ),
        ("account_type null", httpx.Response(200, json={**good, "account_type": None}), NOT_READ),
        ("account_type unknown", httpx.Response(200, json={**good, "account_type": "mortgage"}), NOT_READ),
        ("account_type of the wrong kind", httpx.Response(200, json={**good, "account_type": 7}), NOT_READ),
        ("account_type in other case", httpx.Response(200, json={**good, "account_type": "CREDIT"}), NOT_READ),
        ("answer is a list", httpx.Response(200, json=[good]), NOT_READ),
        ("answer is not JSON", httpx.Response(200, content=b"not json"), NOT_READ),
        ("the route refuses", httpx.Response(404, json={"detail": f"{MARKER} detail"}), f"{MARKER} detail"),
        ("the route fails", httpx.Response(500, json={"detail": f"{MARKER} internal"}), SERVER_FAILED),
    )
    for label, response, expected in failures:
        answer["answer"] = response
        before = state(sw_client, sw_db, me, [the_card], (), [me["id"]])
        seen["posts"].clear()
        seen["calls"].clear()
        inner.clear()
        r, message = failure(mcp_client, token, "add_transaction", {
            "request_id": rid(), "account_id": the_card, "transaction_type": "debit", "amount": "450.10",
            "description": f"{MARKER} lunch"})
        assert message == expected, label
        if expected == NOT_READ:
            assert "recorded" in message and MARKER not in r.text, label
        # the transactions route is never called: neither the duplicate lookup's GET nor the POST
        assert [c for c in seen["calls"] if c[0] in ("list", "post")] == [], label
        assert seen["posts"] == [], label
        # and at the transport every in-process call goes through: no request of any method
        assert [c for c in inner if c[1].startswith(f"{API}/transactions")] == [], label
        assert state(sw_client, sw_db, me, [the_card], (), [me["id"]]) == before, label
        assert before["rows"] == [] and before["keys"] == 0, label
    # any 2xx with a usable type is an answer, not only 200: the default applies. The capture at
    # the transport sees the lookup's GET and the POST of each of these normal calls, so the
    # "none" assertions above cannot be passing because it is blind.
    for status, number in ((200, 460.1), (201, 461.1), (203, 462.1), (299, 463.1)):
        answer["answer"] = httpx.Response(status, json={**good, "account_type": "credit"})
        seen["posts"].clear()
        inner.clear()
        key = rid()
        payload = recorded(mcp_client, token, "add_transaction", {
            "request_id": key, "account_id": the_card, "transaction_type": "debit",
            "amount": f"{number:.2f}"})
        assert payload["transaction"]["is_posted"] is False, status
        assert seen["posts"] == [(TXNS, txn_body(the_card, number, is_posted=False), key)], status
        assert ("GET", TXNS) in inner and ("POST", TXNS) in inner, status
        assert balance(sw_client, me, the_card) == Decimal("0.00"), status
    answer.clear()
    # with posted given, the same debit skips the lookup and is recorded
    seen["reads"].clear()
    for given, number in ((True, 450.1), (False, 451.1)):
        seen["posts"].clear()
        payload = recorded(mcp_client, token, "add_transaction", {
            "request_id": rid(), "account_id": the_card, "transaction_type": "debit",
            "amount": f"{number:.2f}", "posted": given})
        assert payload["transaction"]["is_posted"] is given
        assert [b for _, b, _ in seen["posts"]] == [txn_body(the_card, number, **({} if given else {"is_posted": False}))]
    assert seen["reads"] == []
    assert len(rows_touching(sw_db, the_card)) == 6


def test_add_transaction_advertises_posted(mcp_client, mcp_on, sw_db, sw_people):
    who = sw_people("Advertises", "Posted")
    for scopes in ("read", "read,write"):
        (add,) = [t for t in listed(mcp_client, token_for(sw_db, who, scopes)) if t["name"] == "add_transaction"]
        schema = add["inputSchema"]
        assert "posted" in schema["properties"] and "posted" not in schema["required"]
        prop = schema["properties"]["posted"]
        assert sorted(o["type"] for o in prop["anyOf"]) == ["boolean", "null"]
        assert prop["default"] is None
        description = add["description"]
        for sentence in (
            "posted true records the transaction as posted, so it changes the account balance",
            "posted false records it as not posted, so it leaves the account balance alone",
            # the default, in one passage: left out or null, a card debit is not posted and
            # everything else is posted
            "Leave posted out (or null) and a debit on a credit card is recorded as not posted, "
            "because a card purchase often has not posted yet; everything else is recorded as posted.",
        ):
            assert sentence in description, sentence
        assert "posted" in description
    # the other tools are what origin/main advertised, word for word
    by_name = {t["name"]: t for t in listed(mcp_client, token_for(sw_db, who, "read,write"))}
    for name, expected in ORIGIN_MAIN_TOOLS.items():
        assert by_name[name]["description"] == expected["description"], name
        assert by_name[name]["inputSchema"] == expected["inputSchema"], name
# Literal copies of the origin/main tools/list entries (STU-927 AC7), captured from a run at the base commit.
ORIGIN_MAIN_TOOLS = {
    "pay_card": {'description': "Pay a credit card (account_id) from one of the user's bank, cash or e-wallet "
                    'accounts (from_account_id): one transfer into the card. amount is what leaves '
                    'the paying account, a decimal string greater than 0 in its currency; '
                    'received_amount is what the card receives in its own currency, needed only '
                    'when the two currencies differ. payment_date (YYYY-MM-DD) defaults to today '
                    'in Manila; a later date records a planned payment. Use a fresh request_id (a '
                    'new UUID) for each new purchase, payment or bill. When you retry, send the '
                    'same request_id with the same arguments and give the date explicitly. The '
                    'date here is payment_date. Before recording under a new request_id, the tool '
                    'looks for a payment into the same card with the same amount and Manila date '
                    'created in the last 10 minutes; if it finds one it records nothing and '
                    'answers status possible_duplicate with that row. Ask the user, then call '
                    'again with allow_duplicate true to record it anyway. The duplicate check is a '
                    'warning, not a lock: two simultaneous calls can both pass it. The answer is '
                    'the recorded row, its amounts decimal strings with their currency.',
     'inputSchema': {'properties': {'account_id': {'description': 'The credit card.',
                                                   'title': 'Account Id',
                                                   'type': 'integer'},
                                    'allow_duplicate': {'default': False,
                                                        'title': 'Allow Duplicate',
                                                        'type': 'boolean'},
                                    'amount': {'description': 'A decimal string greater than 0, in '
                                                              "the paying account's currency.",
                                               'title': 'Amount',
                                               'type': 'string'},
                                    'description': {'anyOf': [{'type': 'string'}, {'type': 'null'}],
                                                    'default': None,
                                                    'title': 'Description'},
                                    'from_account_id': {'description': 'The bank, cash or e-wallet '
                                                                       'account paying.',
                                                        'title': 'From Account Id',
                                                        'type': 'integer'},
                                    'payment_date': {'anyOf': [{'type': 'string'},
                                                               {'type': 'null'}],
                                                     'default': None,
                                                     'description': 'A date, YYYY-MM-DD. Defaults '
                                                                    'to today in Manila.',
                                                     'title': 'Payment Date'},
                                    'received_amount': {'default': None,
                                                        'description': 'What the card receives, in '
                                                                       'its currency, when the '
                                                                       'currencies differ.',
                                                        'title': 'Received Amount',
                                                        'type': 'string'},
                                    'request_id': {'description': 'A UUID: a fresh one per new '
                                                                  'purchase, payment or bill, the '
                                                                  'same one on every retry of it.',
                                                   'title': 'Request Id',
                                                   'type': 'string'}},
                     'required': ['request_id', 'account_id', 'from_account_id', 'amount'],
                     'title': 'pay_cardArguments',
                     'type': 'object'}},
    "mark_bill_paid": {'description': 'Mark one occurrence of a recurring bill paid: entry_id and occurrence_date '
                    '(YYYY-MM-DD) come from upcoming_bills. occurrence_date is required, so a '
                    'retry can never pay the next occurrence, and one occurrence is recorded only '
                    "once. amount (defaults to the bill's amount) and received_amount (for a "
                    'transfer between currencies) are decimal strings; transaction_date '
                    '(YYYY-MM-DD) defaults to today in Manila. A bill charged to a credit card '
                    'records a charge on that card; it does not pay the card. There are no '
                    'pay-from, charged-only or no-advance options. Use a fresh request_id (a new '
                    'UUID) for each new purchase, payment or bill. When you retry, send the same '
                    'request_id with the same arguments and give the date explicitly. The date '
                    'here is transaction_date. The answer is the recorded row with the occurrence '
                    'recorded and its outcome.',
     'inputSchema': {'properties': {'amount': {'default': None,
                                               'description': 'A decimal string; defaults to the '
                                                              "bill's amount.",
                                               'title': 'Amount',
                                               'type': 'string'},
                                    'entry_id': {'title': 'Entry Id', 'type': 'integer'},
                                    'occurrence_date': {'description': "The occurrence's date, "
                                                                       'YYYY-MM-DD, from '
                                                                       'upcoming_bills.',
                                                        'title': 'Occurrence Date',
                                                        'type': 'string'},
                                    'received_amount': {'default': None,
                                                        'description': 'What the destination '
                                                                       'receives, in its currency, '
                                                                       'for a transfer between '
                                                                       'currencies.',
                                                        'title': 'Received Amount',
                                                        'type': 'string'},
                                    'request_id': {'description': 'A UUID: a fresh one per new '
                                                                  'purchase, payment or bill, the '
                                                                  'same one on every retry of it.',
                                                   'title': 'Request Id',
                                                   'type': 'string'},
                                    'transaction_date': {'anyOf': [{'type': 'string'},
                                                                   {'type': 'null'}],
                                                         'default': None,
                                                         'description': 'A date, YYYY-MM-DD. '
                                                                        'Defaults to today in '
                                                                        'Manila.',
                                                         'title': 'Transaction Date'}},
                     'required': ['request_id', 'entry_id', 'occurrence_date'],
                     'title': 'mark_bill_paidArguments',
                     'type': 'object'}},
}


# ---- STU-1023 ----------------------------------------------------------------------------------

def test_mark_bill_paid_held_in_another_currency(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    """The bill is on a peso account and $20 is held for its date on a dollar one."""
    me = sw_people("Held", "Biller")
    token = writer(sw_db, me)
    pesos, dollars = bank(sw_client, me), bank(sw_client, me, "Dollars", 500, "USD")
    entry = bill(sw_client, me, pesos)
    waiting = post_txn(sw_client, me, dollars, 20, "2026-12-25T00:00:00", currency="USD",
                       is_posted=False, budget_entry_id=entry)["id"]
    before = state(sw_client, sw_db, me, [pesos, dollars], [entry], [me["id"]])
    args = {"entry_id": entry, "occurrence_date": "2026-12-25"}

    _, said = failure(mcp_client, token, "mark_bill_paid",
                      {"request_id": rid(), "amount": "1200", **args})

    assert said == ("This payment is held in USD. Leave the amount out to keep the held one, or "
                    "change it in Activity.")
    assert state(sw_client, sw_db, me, [pesos, dollars], [entry], [me["id"]]) == before
    assert route_row(sw_client, me, waiting)["is_posted"] is False

    payload = recorded(mcp_client, token, "mark_bill_paid", {"request_id": rid(), **args})
    assert payload["outcome"] == "posted_pending"
    assert (payload["transaction"]["id"], payload["transaction"]["amount"],
            payload["transaction"]["currency"]) == (waiting, "20.00", "USD")
    assert balance(sw_client, me, dollars) == Decimal("480.00")
    assert balance(sw_client, me, pesos) == Decimal("10000.00")


def test_mark_bill_paid_with_a_payment_held_elsewhere(mcp_client, mcp_on, sw_client, sw_db, sw):
    """The bill is on the shared account, and its maker holds a payment on a private one."""
    me = sw["a"]
    token = writer(sw_db, me)
    entry = bill(sw_client, me, sw["joint"])
    waiting = post_txn(sw_client, me, sw["a_private"], 1200, "2026-12-25T00:00:00",
                       is_posted=False, budget_entry_id=entry)["id"]
    accounts = [sw["joint"], sw["a_private"]]
    before = state(sw_client, sw_db, me, accounts, [entry], [me["id"]])
    args = {"entry_id": entry, "occurrence_date": "2026-12-25"}

    for more in ({}, {"amount": "1200"}):
        _, said = failure(mcp_client, token, "mark_bill_paid", {"request_id": rid(), **args, **more})
        assert said == ("You already have a payment for Dec 25 on another account. It isn't posted "
                        "yet, so nothing was recorded. To add a second one, use Mark paid in the "
                        "app.")

    assert state(sw_client, sw_db, me, accounts, [entry], [me["id"]]) == before
    assert route_row(sw_client, me, waiting)["is_posted"] is False
