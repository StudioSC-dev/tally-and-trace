"""Named forecast periods on ``GET /forecast/timeline`` (STU-977).

``horizon`` (30d, 60d, 90d, 6m, eoy) names the window. 30d, 60d and 90d are the matching
``days`` window; 6m and eoy name their own last day, which counts. Every clock here is
fixed. Skips without a database.
"""
from datetime import date, datetime, timedelta
from itertools import groupby

import pytest

from app.tests.conftest import API, PRIVATE, sw_db_reachable, sw_post, sw_share
from app.tests.fixtures.realistic import pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

HORIZONS = ("30d", "60d", "90d", "6m", "eoy")
# What a reply to ``horizon`` has that one to ``days`` does not.
NEW = {"ends_today", "grouping"}
NEW_PER_CURRENCY = {"groups", "daily_balances", "shortfall_facts"}


def _today(monkeypatch, day: str) -> date:
    """Pin the clock to noon of ``day`` in Manila."""
    monkeypatch.undo()
    pin_clock(monkeypatch, datetime.fromisoformat(f"{day}T04:00:00"))
    return date.fromisoformat(day)


def _get(client, who, expect=200, **params):
    r = client.get(f"{API}/forecast/timeline", headers=who["headers"], params=params)
    assert r.status_code == expect, (params, r.status_code, r.text[:300])
    return r.json()


def _account(client, who, name="Bank", balance=10_000, kind="checking", **extra):
    return sw_post(client, who, "/accounts/", {
        "name": name, "account_type": kind, "balance": balance, **extra})["id"]


def _planned(client, who, account, name, amount, when, kind="debit", **extra):
    return sw_post(client, who, "/transactions/", {
        "account_id": account, "transaction_type": kind, "amount": amount, "description": name,
        "transaction_date": when if "T" in when else f"{when}T00:00:00", "is_posted": False,
        **extra})["id"]


def _names(row):
    return [e.get("name", e.get("display_name")) for e in row["events"]]


def _php(body):
    (row,) = [r for r in body["by_currency"] if r["currency"] == "PHP"]
    return row


def _without_new(body):
    """The reply less what ``horizon`` adds (each new part must be there)."""
    assert NEW <= set(body)
    rows = body["by_currency"]
    assert all(NEW_PER_CURRENCY <= set(row) for row in rows)
    return {**{k: v for k, v in body.items() if k not in NEW},
            "by_currency": [{k: v for k, v in row.items() if k not in NEW_PER_CURRENCY}
                            for row in rows]}


# --- AC1: what may be asked ----------------------------------------------------------------------

def test_allowed_values(sw_client, sw_people, monkeypatch):
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    for horizon in HORIZONS:
        assert _get(sw_client, me, horizon=horizon)["window_start"] == "2026-12-22"
    for wrong in ("", "30", "30D", "1y", "12m", "EOY", "null"):
        _get(sw_client, me, expect=422, horizon=wrong)


def test_horizon_with_days_is_refused(sw_client, sw_people, monkeypatch):
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    for days in (30, 60, 365):  # the default said aloud is refused too
        body = _get(sw_client, me, expect=422, horizon="30d", days=days)
        assert "horizon" in str(body["detail"])


def test_legacy_days_contract(sw_client, sw_people, monkeypatch):
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    _account(sw_client, me)
    default = _get(sw_client, me)
    assert (default["window_start"], default["window_end"]) == ("2026-12-22", "2027-02-20")
    assert default == _get(sw_client, me, days=60)
    assert _get(sw_client, me, days=1)["window_end"] == "2026-12-23"
    assert _get(sw_client, me, days=365)["window_end"] == "2027-12-22"
    for wrong in (0, 366, -1, "x"):
        _get(sw_client, me, expect=422, days=wrong)
    assert not (NEW | {"horizon"}) & set(default)
    assert not NEW_PER_CURRENCY & {k for row in default["by_currency"] for k in row}


# --- AC2 to AC4: which days ----------------------------------------------------------------------

DATES = [
    # asked on, horizon, last day with bills, end date returned
    ("2026-12-22", "30d", "2027-01-20", "2027-01-21"),
    ("2026-12-22", "6m", "2027-06-22", "2027-06-22"),
    ("2027-08-31", "6m", "2028-02-29", "2028-02-29"),
    ("2026-12-22", "eoy", "2026-12-31", "2026-12-31"),
    ("2026-12-31", "eoy", "2026-12-31", "2026-12-31"),
    ("2027-01-01", "eoy", "2027-12-31", "2027-12-31"),
    ("2028-01-01", "eoy", "2028-12-31", "2028-12-31"),
]


@pytest.mark.parametrize("asked,horizon,last,end", DATES)
def test_exact_end_dates(sw_client, sw_people, monkeypatch, asked, horizon, last, end):
    first, last = _today(monkeypatch, asked), date.fromisoformat(last)
    me = sw_people()
    bank = _account(sw_client, me)
    _planned(sw_client, me, bank, "Last day", 100, last.isoformat())
    _planned(sw_client, me, bank, "Day after", 100, (last + timedelta(days=1)).isoformat())
    body = _get(sw_client, me, horizon=horizon)
    assert (body["window_start"], body["window_end"]) == (asked, end)
    assert _names(body) == _names(_php(body)) == ["Last day"]
    assert body["closing_balance"] == 9_900.0
    assert body["ends_today"] is (last == first)
    days = [d["date"] for d in _php(body)["daily_balances"]]
    assert (days[0], days[-1]) == (asked, last.isoformat())
    assert len(days) == len(set(days)) == (last - first).days + 1
    if asked == "2028-01-01":
        assert len(days) == 366


def test_end_of_year_on_the_last_day(sw_client, sw_people, monkeypatch):
    _today(monkeypatch, "2026-12-31")
    me = sw_people()
    bank = _account(sw_client, me)
    _planned(sw_client, me, bank, "Today's bill", 400, "2026-12-31")
    _planned(sw_client, me, bank, "New year's bill", 300, "2027-01-01")
    body = _get(sw_client, me, horizon="eoy")
    assert body["ends_today"] is True
    assert (body["window_start"], body["window_end"]) == ("2026-12-31", "2026-12-31")
    assert (body["opening_balance"], body["closing_balance"]) == (10_000.0, 9_600.0)
    assert _names(body) == ["Today's bill"]
    assert _php(body)["daily_balances"] == [{"date": "2026-12-31", "balance": 9_600.0}]
    assert _php(body)["groups"] == [
        {"start": "2026-12-31", "end": "2026-12-31", "money_in": 0.0, "money_out": 400.0}]
    for other in ("30d", "60d", "90d", "6m"):
        assert _get(sw_client, me, horizon=other)["ends_today"] is False


def test_date_only_and_manila_midnight(sw_client, sw_people, monkeypatch):
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    bank = _account(sw_client, me)
    # A loan's due day has no time at all.
    _account(sw_client, me, "Loan", -12_000, "loan", loan_kind="auto", loan_amortization="fixed",
             loan_annual_rate=12, loan_term_months=12, loan_payment_amount=1_000,
             loan_first_payment_date="2027-06-22", payment_account_id=bank)
    _planned(sw_client, me, bank, "Date only", 1, "2027-06-22")
    _planned(sw_client, me, bank, "Last second", 2, "2027-06-22T23:59:59")
    _planned(sw_client, me, bank, "Midnight after", 4, "2027-06-23T00:00:00")
    for name, when in (("Entry, last second", "2027-06-22T23:59:59"),
                       ("Entry, midnight after", "2027-06-23T00:00:00")):
        sw_post(sw_client, me, "/budget-entries/", {
            "name": name, "entry_type": "expense", "amount": 8, "cadence": "annual",
            "next_occurrence": when, "account_id": bank})
    body = _get(sw_client, me, horizon="6m")
    names = _names(body)
    assert sorted(n for n in names if not n.startswith("Loan")) == [
        "Date only", "Entry, last second", "Last second"]
    assert len(names) == 4  # the loan's 22 June due, not its 22 July one
    assert {e["date"] for e in body["events"]} == {"2027-06-22"}

    # 16:00 UTC is Manila midnight.
    for clock, first, end in ((datetime(2026, 12, 21, 15, 59, 59), "2026-12-21", "2027-06-21"),
                              (datetime(2026, 12, 21, 16, 0), "2026-12-22", "2027-06-22")):
        pin_clock(monkeypatch, clock)
        body = _get(sw_client, me, horizon="6m")
        assert (body["window_start"], body["window_end"]) == (first, end)
    for clock, first, end in ((datetime(2026, 12, 31, 15, 59, 59), "2026-12-31", "2026-12-31"),
                              (datetime(2026, 12, 31, 16, 0), "2027-01-01", "2027-12-31")):
        pin_clock(monkeypatch, clock)
        body = _get(sw_client, me, horizon="eoy")
        assert (body["window_start"], body["window_end"]) == (first, end)


# --- AC5: groups and each day's balance ----------------------------------------------------------

# The same for every day of one group: the day, its ISO week (Monday to Sunday), its month.
SAME_GROUP = {"day": lambda d: d, "week": lambda d: d.isocalendar()[:2],
              "month": lambda d: (d.year, d.month)}


@pytest.mark.parametrize("asked,horizon,grouping,last", [
    ("2026-12-22", "30d", "day", "2027-01-20"),
    ("2026-12-02", "eoy", "day", "2026-12-31"),  # 30 days
    ("2026-12-01", "eoy", "week", "2026-12-31"),  # 31
    ("2026-12-22", "60d", "week", "2027-02-19"),
    ("2026-12-22", "6m", "week", "2027-06-22"),
    # Six months from 1 July is 1 January; from 30 June it is 30 December.
    ("2026-07-01", "eoy", "week", "2026-12-31"),
    ("2026-06-30", "eoy", "month", "2026-12-31"),
    ("2027-01-15", "eoy", "month", "2027-12-31"),
])
def test_groups_add_up(sw_client, sw_people, monkeypatch, asked, horizon, grouping, last):
    first = _today(monkeypatch, asked)
    # The calendar, built here day by day: every day once, and every group whole
    # except where the window cuts it.
    calendar = [first]
    while calendar[-1] < date.fromisoformat(last):
        calendar.append(calendar[-1] + timedelta(days=1))
    expected = []
    for _, days in groupby(calendar, key=SAME_GROUP[grouping]):
        days = list(days)
        expected.append((days[0].isoformat(), days[-1].isoformat()))
    me = sw_people()
    php = _account(sw_client, me)
    usd = _account(sw_client, me, "Dollars", 500, currency="USD")
    for n, (account, money) in enumerate(((php, {}), (usd, {"currency": "USD"}))):
        for offset in (1, 6, 7, 8, 28, 29):  # the first day is quiet
            day = (first + timedelta(days=offset)).isoformat()
            _planned(sw_client, me, account, "Bill", 10.1 + n, day, **money)
            _planned(sw_client, me, account, "Pay", 20.23 + n, day, "credit", **money)
        sw_post(sw_client, me, "/budget-entries/", {
            "name": "Weekly", "entry_type": "expense", "amount": 3.33, "cadence": "weekly",
            "next_occurrence": f"{asked}T08:00:00", "account_id": account, **money})
    body = _get(sw_client, me, horizon=horizon)
    assert body["grouping"] == grouping
    assert [row["currency"] for row in body["by_currency"]] == ["PHP", "USD"]
    for row in body["by_currency"]:
        groups = row["groups"]
        assert [(g["start"], g["end"]) for g in groups] == expected
        assert [d["date"] for d in row["daily_balances"]] == [d.isoformat() for d in calendar]
        for g in groups:
            moved = [e["amount"] for e in row["events"] if g["start"] <= e["date"] <= g["end"]]
            assert g["money_in"] == round(sum(a for a in moved if a > 0), 2)
            assert g["money_out"] == round(-sum(a for a in moved if a < 0), 2)
        assert sum(g["money_in"] for g in groups) > 0
        net = sum(g["money_in"] - g["money_out"] for g in groups)
        assert round(row["opening_balance"] + net, 2) == row["closing_balance"]


def test_day_balance_inside_a_group(sw_client, sw_people, monkeypatch):
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    bank = _account(sw_client, me, balance=1_000)
    dollars = _account(sw_client, me, "Dollars", 50, currency="USD")
    _planned(sw_client, me, bank, "Pay", 500, "2026-12-24", "credit")
    _planned(sw_client, me, bank, "Rent", 1_200, "2026-12-24")
    _planned(sw_client, me, bank, "Power", 40.25, "2026-12-24")
    _planned(sw_client, me, bank, "Water", 9.75, "2026-12-26")
    _planned(sw_client, me, dollars, "Hosting", 5, "2026-12-23", currency="USD")
    body = _get(sw_client, me, horizon="60d")
    php, usd = body["by_currency"]
    assert php["groups"][0] == {"start": "2026-12-22", "end": "2026-12-27",
                                "money_in": 500.0, "money_out": 1_250.0}
    assert php["groups"][1] == {"start": "2026-12-28", "end": "2027-01-03",
                                "money_in": 0.0, "money_out": 0.0}
    # Quiet days keep the opening, then the balance after the last event of the 24th.
    assert [d["balance"] for d in php["daily_balances"][:6]] == [
        1_000.0, 1_000.0, 259.75, 259.75, 250.0, 250.0]
    assert php["daily_balances"][-1] == {"date": "2027-02-19", "balance": php["closing_balance"]}
    assert [d["balance"] for d in usd["daily_balances"][:3]] == [50.0, 45.0, 45.0]
    # A currency with nothing planned keeps its opening balance every day.
    euros = _account(sw_client, me, "Euros", 75, currency="EUR")
    every_day = [{"date": (date(2026, 12, 22) + timedelta(days=n)).isoformat(), "balance": 75.0}
                 for n in range(60)]
    for params in ({}, {"account_id": euros}):
        rows = _get(sw_client, me, horizon="60d", **params)["by_currency"]
        (quiet,) = [r for r in rows if r["currency"] == "EUR"]
        assert quiet["events"] == []
        assert quiet["daily_balances"] == every_day
        assert {(g["money_in"], g["money_out"]) for g in quiet["groups"]} == {(0.0, 0.0)}


def test_groups_of_limited_rows_count_the_cash_moved(sw, sw_client, monkeypatch):
    """A viewer's groups sum ``cash_delta``: a transfer's fee is in it, not in ``face_amount``."""
    _today(monkeypatch, "2026-12-22")
    a, v, joint, private = sw["a"], sw["v"], sw["joint"], sw["a_private"]
    _planned(sw_client, a, joint, "Out", 1_000, "2026-12-23", "transfer", transfer_fee=25,
             transfer_from_account_id=joint, transfer_to_account_id=private)
    _planned(sw_client, a, joint, "Rent", 12_000, "2026-12-25")
    _planned(sw_client, a, private, "In", 400, "2026-12-27", "transfer",
             transfer_from_account_id=private, transfer_to_account_id=joint)
    _planned(sw_client, a, joint, "Pay", 500, "2026-12-30", "credit")
    row = _php(_get(sw_client, v, horizon="60d", account_id=joint))
    assert [(e["view"], e["kind"], e["face_amount"], e["cash_delta"]) for e in row["events"]] == [
        ("limited", "transfer", 1_000.0, -1_025.0), ("limited", "expense", 12_000.0, -12_000.0),
        ("limited", "transfer", 400.0, 400.0), ("limited", "income", 500.0, 500.0)]
    assert row["groups"][:2] == [
        {"start": "2026-12-22", "end": "2026-12-27", "money_in": 400.0, "money_out": 13_025.0},
        {"start": "2026-12-28", "end": "2027-01-03", "money_in": 500.0, "money_out": 0.0}]
    # A Limited transfer in isn't income either: the pay on the 30th is, 5 days on.
    assert row["shortfall_facts"]["first"]["days_until_income"] == 5


# --- AC6: the facts behind the warning -----------------------------------------------------------

def _facts(client, who, horizon="30d", **params):
    return _php(_get(client, who, horizon=horizon, **params))["shortfall_facts"]


def _bills(facts):
    return [(b["name"], b["amount"]) for b in facts["first"]["bills"]]


@pytest.fixture
def short(sw_client, sw_people, monkeypatch):
    """1,500 in the bank on 22 December, and a shortfall on the 26th ("Last straw")."""
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    bank = _account(sw_client, me, balance=1_500)
    wallet = _account(sw_client, me, "Wallet", 5_000, is_spending_wallet=True)

    def planned(name, amount, when, kind="debit", account=bank, **extra):
        return _planned(sw_client, me, account, name, amount, when, kind, **extra)

    def moved(name, amount, when, source, target, **extra):
        return planned(name, amount, when, "transfer", source, transfer_from_account_id=source,
                       transfer_to_account_id=target, **extra)

    planned("Small", 100, "2026-12-22")
    planned("Tie Z", 300, "2026-12-23")  # equal, the same day, against the alphabet
    planned("Tie M", 300, "2026-12-23")
    planned("Tie A", 300, "2026-12-23")
    planned("Early pay", 700, "2026-12-24", "credit")
    planned("Middle", 200, "2026-12-25")
    moved("Top up", 950, "2026-12-25", bank, wallet)  # larger than any bill, but no bill
    planned("Last straw", 250, "2026-12-26")
    planned("Too late", 900, "2026-12-27")
    moved("From the wallet", 60, "2026-12-27", wallet, bank)  # cash in, but no income
    return {"me": me, "bank": bank, "wallet": wallet, "planned": planned, "moved": moved}


def test_shortfall_facts(short, sw_client):
    me, planned, moved = short["me"], short["planned"], short["moved"]
    body = _get(sw_client, me, horizon="30d")
    row = _php(body)
    facts = row["shortfall_facts"]
    assert facts["status"] == "shortfall"
    first = facts["first"]
    # The reply's own first shortfall.
    assert {k: first[k] for k in row["shortfalls"][0]} == row["shortfalls"][0]
    assert (first["date"], first["name"], first["balance_after"]) == (
        "2026-12-26", "Last straw", -200.0)
    # No income left: the wallet's transfer brings cash in, and isn't income.
    assert first["days_until_income"] is None
    # At most three, largest first, the tie in the reply's own order; never the top-up
    # of 950 nor what comes after the shortfall.
    tied = [e["name"] for e in row["events"] if e["amount"] == -300.0]
    assert tied == ["Tie Z", "Tie M", "Tie A"]
    assert first["bills"] == [
        {"date": "2026-12-23", "name": name, "amount": 300.0} for name in tied]

    # The next income, past the transfer in; then a recurring one; then one the same day.
    planned("Late pay", 5, "2027-01-02", "credit")
    assert _facts(sw_client, me)["first"]["days_until_income"] == 7
    sw_post(sw_client, me, "/budget-entries/", {
        "name": "Salary", "entry_type": "income", "amount": 50, "cadence": "monthly",
        "next_occurrence": "2026-12-28T00:00:00", "account_id": short["bank"]})
    assert _facts(sw_client, me)["first"]["days_until_income"] == 2
    planned("Same-day pay", 5, "2026-12-26", "credit")
    assert _facts(sw_client, me)["first"]["days_until_income"] == 0

    # Card and loan payments count, whether planned as a transfer or worked out as due.
    card = _account(sw_client, me, "Card", 0, "credit", billing_cycle_start=1,
                    days_until_due_date=21, payment_account_id=short["bank"])
    loan = _account(sw_client, me, "Loan", -9_000, "loan", loan_kind="auto",
                    loan_amortization="fixed", loan_annual_rate=12, loan_term_months=12,
                    loan_payment_amount=310, loan_first_payment_date="2026-12-23",
                    payment_account_id=short["bank"])
    assert _bills(_facts(sw_client, me))[0][1] == 310.0  # the loan's due
    moved("Card payment", 320, "2026-12-22", short["bank"], card)
    moved("Loan payment", 325, "2026-12-22", short["bank"], loan, transfer_fee=5)
    assert _bills(_facts(sw_client, me))[:2] == [("Loan payment", 330.0), ("Card payment", 320.0)]
    planned("Shoes", 700, "2026-11-20", account=card, is_posted=True)
    facts = _facts(sw_client, me)
    assert [b["amount"] for b in facts["first"]["bills"]] == [
        380.0, 330.0, 320.0]  # what the statement leaves unpaid comes first


def test_the_shortfall_is_not_its_own_income(sw_client, sw_people, monkeypatch):
    """An account already below zero: a credit that leaves it there is its first shortfall,
    and the income counted is the one after."""
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    bank = _account(sw_client, me, balance=-1_000)
    _planned(sw_client, me, bank, "Part pay", 200, "2026-12-23", "credit")
    _planned(sw_client, me, bank, "Rest of pay", 300, "2026-12-24", "credit")
    first = _facts(sw_client, me)["first"]
    assert (first["date"], first["name"], first["balance_after"]) == (
        "2026-12-23", "Part pay", -800.0)
    assert first["days_until_income"] == 1
    assert first["bills"] == []


def test_a_balance_of_exactly_zero_is_no_shortfall(sw_client, sw_people, monkeypatch):
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    bank = _account(sw_client, me, balance=100)
    _planned(sw_client, me, bank, "To zero", 100, "2026-12-23")
    assert _facts(sw_client, me) == {"status": "no_shortfall"}
    _planned(sw_client, me, bank, "Below", 10, "2026-12-25")
    _planned(sw_client, me, bank, "Pay", 50, "2026-12-26", "credit")
    first = _facts(sw_client, me)["first"]
    assert (first["date"], first["days_until_income"]) == ("2026-12-25", 1)
    assert [b["name"] for b in first["bills"]] == ["To zero", "Below"]


def test_facts_of_an_account_or_a_tag(short, sw_client):
    """They describe the filtered timeline, like the rest of that reply."""
    me, bank = short["me"], short["bank"]
    savings = _account(sw_client, me, "Savings", 100)
    short["moved"]("To savings", 1_350, "2026-12-22", bank, savings)
    tag = sw_post(sw_client, me, "/tags/", {"name": "Trip", "color": "#336699"})["id"]
    short["planned"]("Flight", 1_700, "2026-12-29", tag_ids=[tag])

    facts = _facts(sw_client, me, account_id=bank)
    # The bank alone runs out on the 23rd; the transfer out is still no bill.
    assert (facts["first"]["date"], facts["first"]["days_until_income"]) == ("2026-12-23", 1)
    assert _bills(facts) == [("Tie Z", 300.0), ("Small", 100.0)]
    assert _facts(sw_client, me, account_id=savings) == {"status": "no_shortfall"}
    # A tag's timeline starts from today's balances, moved by the tagged events alone.
    row = _php(_get(sw_client, me, horizon="30d", tag=tag))
    assert row["opening_balance"] == row["daily_balances"][0]["balance"] == 1_600.0
    assert (row["shortfall_facts"]["first"]["date"], _bills(row["shortfall_facts"])) == (
        "2026-12-29", [("Flight", 1_700.0)])


def test_no_shortfall_and_no_events(sw_client, sw_people, monkeypatch):
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    bank = _account(sw_client, me)
    dollars = _account(sw_client, me, "Dollars", 5, currency="USD")
    assert _facts(sw_client, me) == {"status": "no_events"}
    _planned(sw_client, me, bank, "Bill", 100, "2026-12-23")
    assert _facts(sw_client, me) == {"status": "no_shortfall"}
    # Each currency says its own.
    _planned(sw_client, me, dollars, "Hosting", 9, "2026-12-24", currency="USD")
    body = _get(sw_client, me, horizon="30d")
    php, usd = (r["shortfall_facts"] for r in body["by_currency"])
    assert php == {"status": "no_shortfall"}
    assert (usd["status"], usd["first"]["currency"], _bills(usd)) == (
        "shortfall", "USD", [("Hosting", 9.0)])


# --- AC7: only what the caller is sent -----------------------------------------------------------

def test_facts_paired_books(sw, sw_client, sw_db, monkeypatch):
    """The viewer's reply on a book whose hidden parts change one at a time."""
    from app.models.account import Account
    from app.models.category import Category, CategoryKind
    from app.models.transaction import Transaction

    _today(monkeypatch, "2026-12-22")
    a, v, joint = sw["a"], sw["v"], sw["joint"]
    groceries, gifts = (Category(user_id=a["id"], name=f"{PRIVATE} {n}", kind=CategoryKind.EXPENSE,
                                 is_expense=True) for n in ("groceries", "gifts"))
    sw_db.add_all([groceries, gifts])
    sw_db.commit()
    before, after = groceries.id, gifts.id
    out = {"transfer_from_account_id": joint}
    loan = _planned(sw_client, a, joint, f"{PRIVATE} car", 6_000, "2026-12-23", "transfer",
                    transfer_to_account_id=sw["a_loan"], transfer_fee=500, **out)
    card = _planned(sw_client, a, joint, f"{PRIVATE} card", 1_500, "2026-12-24", "transfer",
                    transfer_to_account_id=sw["a_card"], **out)
    own = _planned(sw_client, a, joint, f"{PRIVATE} savings", 1_900, "2026-12-24", "transfer",
                   transfer_to_account_id=sw["a_private"], **out)
    food = _planned(sw_client, a, joint, "Food", 1_800, "2026-12-26", category_id=before)
    _planned(sw_client, a, joint, "Pay", 9_000, "2026-12-29", "credit")

    def reply():
        return {h: _get(sw_client, v, horizon=h) for h in HORIZONS}

    book = reply()
    assert PRIVATE not in str(book)
    facts = _php(book["30d"])["shortfall_facts"]
    assert {e["view"] for e in book["30d"]["events"]} == {"limited"}
    assert facts["first"]["days_until_income"] == 3
    # The interest is hidden, the whole payment isn't; the move to savings is no bill.
    assert _bills(facts) == [("Loan payment", 6_500.0), ("Food", 1_800.0),
                             ("Card payment", 1_500.0)]

    for model, row_id, change in (
        (Transaction, loan, {"description": f"{PRIVATE} other"}),
        (Transaction, card, {"description": f"{PRIVATE} other"}),
        (Transaction, own, {"description": None}),
        (Account, sw["a_loan"], {"name": f"{PRIVATE} other loan"}),
        (Account, sw["a_card"], {"name": f"{PRIVATE} other card"}),
        (Transaction, food, {"category_id": after}),
        (Transaction, food, {"category_id": None}),
        (Transaction, loan, {"amount": 5_200, "transfer_fee": 1_300}),
        (Transaction, loan, {"amount": 6_500, "transfer_fee": 0}),
    ):
        row = sw_db.get(model, row_id)
        kept = {k: getattr(row, k) for k in change}
        for values in (change, kept):
            for k, value in values.items():
                setattr(row, k, value)
            sw_db.commit()
            assert reply() == book, (model.__name__, values)
    # The comparison does see a change in what the viewer is shown.
    sw_db.get(Transaction, food).description = "Feast"
    sw_db.commit()
    assert _bills(_php(reply()["30d"])["shortfall_facts"])[1] == ("Feast", 1_800.0)


def test_a_viewer_of_the_card_sees_its_payment_as_a_transfer(sw, sw_client, sw_db, monkeypatch):
    """A limited row is judged by its ``kind`` alone: a payment into a card the viewer can
    see reads "transfer", so it is no bill of theirs, though it is one of the owner's."""
    _today(monkeypatch, "2026-12-22")
    a, v, joint = sw["a"], sw["v"], sw["joint"]
    card = _account(sw_client, a, "Shared card", 0, "credit", billing_cycle_start=15,
                    days_until_due_date=21, payment_account_id=sw["a_private"])
    sw_share(sw_db, card, v["id"], "viewer", a["id"])
    _planned(sw_client, a, joint, "Pay the card", 9_000, "2026-12-23", "transfer",
             transfer_from_account_id=joint, transfer_to_account_id=card)
    _planned(sw_client, a, joint, "Food", 1_800, "2026-12-26")

    row = _php(_get(sw_client, v, horizon="30d"))
    (paid,) = [e for e in row["events"] if e["display_name"] == "Pay the card"]
    assert (paid["view"], paid["kind"], paid["cash_delta"]) == ("limited", "transfer", -9_000.0)
    assert _bills(row["shortfall_facts"]) == [("Food", 1_800.0)]
    owner = _facts(sw_client, a, account_id=joint)
    assert _bills(owner) == [("Pay the card", 9_000.0), ("Food", 1_800.0)]


# --- AC9: nothing else changed -------------------------------------------------------------------

def _views(world, db):
    """Every caller of the realistic book, unfiltered, and with an account or a tag."""
    from app.core.tags import ensure_household_tag

    household = ensure_household_tag(db, world.callers["owner"].id).id
    db.commit()
    acc = world.accounts
    for caller, filters in (
        ("owner", [{}, {"account_id": acc["bank0"]}, {"account_id": acc["bank1"]},
                   {"tag": household}, {"tag": household, "account_id": acc["bank2"]}]),
        ("editor", [{}, {"account_id": acc["bank0"]}]),
        ("viewer", [{}, {"account_id": acc["bank0"]}]),
        ("household", [{}, {"tag": household}]),
    ):
        for params in filters:
            yield {"headers": world.callers[caller].headers}, params


def test_presets_match_days(realistic, sw_client, sw_db):
    seen = 0
    for who, params in _views(realistic, sw_db):
        for days in (30, 60, 90):
            legacy = _get(sw_client, who, days=days, **params)
            named = _get(sw_client, who, horizon=f"{days}d", **params)
            assert _without_new(named) == legacy, (params, days)
            seen += len(legacy["events"])
    assert seen > 100


def test_horizon_keeps_overlapping_events(realistic, sw_client, sw_db):
    def told(row, until):
        return [{k: v for k, v in e.items() if k not in ("public_id", "event_id")}
                for e in row["events"] if e["date"] <= until]

    for who, params in _views(realistic, sw_db):
        days = {n: _get(sw_client, who, days=n, **params) for n in (60, 365)}
        for horizon, end in (("6m", "2027-05-13"), ("eoy", "2026-12-31")):
            named = _get(sw_client, who, horizon=horizon, **params)
            assert named["window_end"] == end
            for n, legacy in days.items():
                last = date.fromisoformat(legacy["window_end"]) - timedelta(days=1)
                until = min(last.isoformat(), named["window_end"])
                assert [r["currency"] for r in named["by_currency"]] == [
                    r["currency"] for r in legacy["by_currency"]]
                for a, b in ((named, legacy), *zip(named["by_currency"], legacy["by_currency"])):
                    assert told(a, until) == told(b, until), (params, horizon, n)


# --- STU-979: the estimate is asked for, never there otherwise -----------------------------------

FIELDS = {
    "account", "account_shortfalls", "by_account", "by_currency", "closing_balance",
    "currencies", "events", "fx", "lowest_balance", "opening_balance", "overflow_moves",
    "shortfall", "shortfalls", "trough_date", "unassigned_closing", "window_end",
    "window_start",
}


def test_without_estimate_unchanged(realistic, sw_client, sw_db):
    """Not asked for, there is no ``estimate`` and the fields are STU-977's; asked for,
    every other field has the same value. (The values themselves are the golden files'.)"""
    for who, params in _views(realistic, sw_db):
        for window, new in (({}, set()), ({"days": 90}, set()), ({"horizon": "90d"}, NEW),
                            ({"horizon": "eoy"}, NEW)):
            plain = _get(sw_client, who, **window, **params)
            assert set(plain) == FIELDS | new, (params, window)
            assert plain == _get(sw_client, who, estimate=0, adjust=20, **window, **params)
            if new:
                asked = _get(sw_client, who, estimate=1, **window, **params)
                assert asked.pop("estimate")["by_currency"] and asked == plain, (params, window)


def test_estimate_requires_horizon(sw_client, sw_people, monkeypatch):
    _today(monkeypatch, "2026-12-22")
    me = sw_people()
    for params in ({}, {"days": 30}):
        body = _get(sw_client, me, expect=422, estimate=1, **params)
        assert "horizon" in str(body["detail"])
    assert "estimate" in _get(sw_client, me, estimate=1, horizon="30d")
