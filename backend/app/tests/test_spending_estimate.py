"""The spending estimate on the forecast timeline (STU-979): ``?horizon=...&estimate=1``.

Every figure is made up and every expected one is worked out by hand, or saved from the
spike's backtest (``test_reference_cases``). Unless a test says otherwise today is
1 June 2027 in Manila, the period is June (30 days) and January to May are its history: one
that spends the same every month has no width, so its low, estimated and high lines are one.
"""
import json
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from math import sqrt
from pathlib import Path

import pytest

from app.models.account import Account
from app.models.card_statement import CardStatementState
from app.models.tag import Tag
from app.models.transaction import Transaction
from app.schemas.forecast import SpendingEstimate
from app.services.everyday_spending import Group, SortedEntry, _net
from app.services.spending_estimate import Purchase, estimate, split_cents, surviving
from app.tests.conftest import API, PRIVATE, sw_db_reachable, sw_share
from app.tests.fixtures.realistic import pin_clock
from app.tests.test_everyday_spending import (  # noqa: F401 (paired is a fixture)
    WALLETS, Book, _change, _changes, _hidden_facts, _statements, paired,
)

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

REFERENCE = Path(__file__).parent / "data" / "spending_estimate_reference.json"
D = Decimal


def _today(monkeypatch, day):
    monkeypatch.undo()
    pin_clock(monkeypatch, datetime.fromisoformat(f"{day}T04:00:00"))


class Home(Book):
    """A book with money in the bank and a history that starts in January 2027."""

    def __init__(self, db, who, client, opened="2026-12-15"):
        super().__init__(db, who)
        self.client = client
        self.holds(self.bank, 100_000)
        self.opened(day=opened)

    def holds(self, account, balance):
        _change(self.db, Account, account, balance=balance)

    def opened(self, account=None, currency="PHP", day="2026-12-15"):
        """A purchase and its refund: history is counted from the month after them."""
        for add in (self.buy, self.credit):
            add(1, datetime.fromisoformat(f"{day}T04:00:00"), account, currency=currency)

    def spends(self, monthly, account=None, *, months=(1, 2, 3, 4, 5), rows=2, **extra):
        """``monthly`` in each month, in ``rows`` like purchases: no monthly repeat, and
        none of them a one-off."""
        extra = {"category_id": self.food, **extra}
        return [self.buy(D(monthly) / rows, f"{m:02}-{10 + n % 10}", account, **extra)
                for m in months for n in range(rows)]

    def charges(self, monthly, card, *, source=None, **extra):
        """``spends`` on a card, each month's paid in full by the 20th: nothing is owed."""
        self.spends(monthly, card, **extra)
        for m in extra.get("months", (1, 2, 3, 4, 5)):
            self.move(monthly, f"{m:02}-20", card, source)

    def tops_up(self, monthly, wallet, months=(1, 2, 3, 4, 5)):
        return [self.move(D(monthly) / 2, f"{m:02}-{day}", wallet)
                for m in months for day in (10, 20)]

    def billed(self, name="Card", close=15, due_in=10, payer=True, currency="PHP", **extra):
        """A card closing on ``close``: 15 June is due on 25 June, 15 July on 26 July."""
        return self.account(name, "credit", currency, billing_cycle_start=close,
                            days_until_due_date=due_in,
                            payment_account_id=self.bank if payer is True else payer, **extra)

    def ask(self, horizon="30d", who=None, **params):
        return _ask(self.client, who or self.who, horizon, **params)


def _timeline(client, who, **params):
    r = client.get(f"{API}/forecast/timeline", headers=who["headers"], params=params)
    assert r.status_code == 200, (params, r.status_code, r.text[:300])
    return r.json()


def _ask(client, who, horizon="30d", **params):
    """The reply's estimate. The rest of the reply is the one without it, every time."""
    scope = {k: v for k, v in params.items() if k != "adjust"}
    body = _timeline(client, who, horizon=horizon, estimate=1, **params)
    found = body.pop("estimate")
    assert body == _timeline(client, who, horizon=horizon, **scope)
    # The API file describes every field of it, and no other.
    assert SpendingEstimate.model_validate(found).model_dump(
        mode="json", exclude_unset=True) == found
    planned = {row["currency"]: [day["balance"] for day in row["daily_balances"]]
               for row in body["by_currency"]}
    for balance in found["balances"]:
        assert len(balance["days"]) == len(planned[balance["currency"]])
        for day, at_most in zip(balance["days"], planned[balance["currency"]]):
            assert day["low"] <= day["estimated"] <= day["high"] <= at_most, day
    for source in found["by_currency"]:
        if "purchases" in source:
            parts = {k: D(str(v)) for k, v in source["purchases"].items()}
            assert parts["total"] == sum(parts[k] for k in (
                "cash", "cards_in_period", "still_owed_on_cards", "absorbed"))
            assert parts["total"] == sum(D(str(m["purchases"])) for m in source["months"])
            for column, whole in (("everyday", "everyday_level"), ("one_offs", "one_off_share")):
                assert sum(D(str(c[column])) for c in source["categories"]) == D(str(source[whole]))
    return {**found, "planned": planned}


def _source(found, currency="PHP"):
    (row,) = [r for r in found["by_currency"] if r["currency"] == currency]
    return row


def _days(found, key="estimated", currency="PHP"):
    """``{"06-25": figure}`` of one balance."""
    (row,) = [r for r in found["balances"] if r["currency"] == currency]
    return {day["date"][5:]: day[key] for day in row["days"]}


def _left(found, currency="PHP"):
    """``{day: what the estimate took off the planned balance by then}``."""
    days = _days(found, currency=currency)
    return {day: round(planned - figure, 2)
            for (day, figure), planned in zip(days.items(), found["planned"][currency])}


def _names(source, column="everyday"):
    return {c["name"]: c[column] for c in source["categories"] if c[column]}


@pytest.fixture
def home(sw_client, sw_db, sw_people, monkeypatch):
    who = sw_people("Alice", "Owner")
    _today(monkeypatch, "2027-06-01")
    return Home(sw_db, who, sw_client)


# --- AC1 -------------------------------------------------------------------------------------


@pytest.mark.parametrize("case", json.loads(REFERENCE.read_text()),
                         ids=lambda c: f"{c['months']} months")
def test_reference_cases(case):
    """The spike's ``bt.refunds``, ``proj.D`` and ``bt.py`` line 93 on made-up rows,
    against this path: STU-978's refund totals, then the estimate."""
    used = min(12, case["months"])
    skip = case["months"] - used
    months = [(2020 + (i // 12), i % 12 + 1) for i in range(used)]
    entries = [SortedEntry(
        transaction_id=i, day=date(*months[m - skip], 1), account_id=1, currency="PHP",
        amount=abs(D(str(a))), rule=None, counted=D(str(a)), group=Group("category", c))
        for i, (m, c, a) in enumerate(case["rows"]) if m >= skip]
    net = {(group.name, months.index(month)): amount
           for group, by_month in _net(entries, tuple(months))["PHP"].items()
           for month, amount in by_month.items()}
    found = estimate(surviving(
        [Purchase(e.transaction_id, months.index((e.day.year, e.day.month)), e.group.name, 1,
                  e.counted) for e in entries if e.counted > 0], net), case["calendar"][skip:])

    want = case["expected"]
    def cent(figure):
        return float(figure.quantize(D("0.01"), ROUND_HALF_UP))

    assert cent(found.level) == want["level"]
    assert cent(found.share) == want["one_off_share"]
    assert sorted([p.month, p.category, cent(p.amount)]
                  for p in found.one_offs) == want["one_offs"]
    assert {str(m): float(round(f, 6)) for m, f in found.seasons.items()} == want["season"]
    assert [cent(found.month(m)) for m in range(1, 13)] == want["months"]
    assert {h: cent(found.width(D(h), D(0))) for h in want["width"]} == want["width"]
    # Each case shows what it is for.
    assert found.one_offs and bool(found.share) == (used >= 6)
    assert (len(set(found.seasons.values())) > 1) == (used == 12)


def test_refund_netting_and_split(home):
    card = home.billed()
    fun, travel = home.category("Fun"), home.category("Travel")
    home.spends(3_000)
    bought = home.buy(2_000, "04-12", card, category_id=fun)
    source = _source(home.ask())
    assert [o["transaction_id"] for o in source["one_offs"]] == [bought]
    assert (source["everyday_level"], _names(source)) == (3_000.0, {"Food": 3_000.0})

    # Money back on the bank lowers the purchase on the card. 100 is under 10% of the
    # usual month, so it is everyday spending now: 9,100 in three months.
    home.credit(1_900, "04-20", category_id=fun)
    source = _source(home.ask())
    assert source["one_offs"] == []
    assert source["everyday_level"] == 3_033.33
    # 9,000 and 100 of 9,100, in cents that add up.
    assert _names(source) == {"Food": 3_000.0, "Fun": 33.33}
    assert (source["purchases"]["cash"], source["purchases"]["total"]) == (3_000.0, 3_033.33)

    # It takes from the largest purchase first, then the lowest id, whatever the dates
    # and accounts: the first 500 goes, the card's stays.
    first = home.buy(500, "05-03", category_id=travel)
    second = home.buy(500, "05-02", card, category_id=travel)
    third = home.buy(499, "05-01", category_id=travel)
    home.credit(500, "05-28", card, category_id=travel)
    assert first < second < third
    source = _source(home.ask())
    assert {(o["transaction_id"], o["account_id"], o["amount"]) for o in source["one_offs"]} == {
        (second, card, 500.0), (third, home.bank, 499.0)}
    # From six months they are spread in, 999 / 6 a month, by what they were spent on.
    home.opened(day="2026-11-20")
    source = _source(home.ask())
    assert source["one_off_share"] == 166.5 and _names(source, "one_offs") == {"Travel": 166.5}
    assert source["purchases"]["total"] == 3_199.83
    assert source["purchases"]["cash"] == pytest.approx(3_000 + 499 / 6, abs=0.01)

    # Cents that don't divide go to the parts that lost most.
    assert split_cents(D("100.00"), [D(1), D(1), D(1)]) == [D("33.34"), D("33.33"), D("33.33")]
    assert split_cents(D("0.05"), [D(3), D(3), D(1)]) == [D("0.02"), D("0.02"), D("0.01")]
    assert split_cents(D(0), [D(3), D(0)]) == [D(0), D(0)] == split_cents(D(0), [D(0), D(0)])


def test_unseen_account_stays_unassigned(home, sw_people):
    """A share of the card alone: who pays it isn't shown, so its cash has no account."""
    card = home.billed()
    home.charges(3_000, card)
    vic = sw_people("Vic", "Viewer")
    sw_share(home.db, card, vic["id"], "viewer")
    home.buy(1, "01-01", card)  # what Vic's history starts from
    mine = Home(home.db, vic, home.client)
    found = mine.ask()
    assert _source(found)["categories"] == [{
        "kind": "category", "category_id": None, "name": "Food", "everyday": 3_000.0,
        "one_offs": 0.0}]
    assert _left(found)["06-24"] == 0 and _left(found)["06-25"] == 1_500.0
    # It is no part of Vic's own bank.
    assert _source(mine.ask(account_id=mine.bank))["purchases"]["total"] == 0


# --- AC2 -------------------------------------------------------------------------------------

# One purchase of 6,000 in February 2026, 3,000 of everyday spending a month, and 6,600 in
# December. From twelve months December's factor is 1 + (6,600 / 3,300 - 1) / 2 = 1.5, an
# ordinary month's 1 + (3,000 / 3,300 - 1) / 2 = 21/22, and the level 12,600 / (1.5 + 42/22).
OF_HISTORY = [
    # today, months used, status, level, share of a one-off a month, one-offs, this month
    ("2026-02-10", 0, "not_enough_history", None, None, None, None),
    ("2026-03-01", 1, "rough_guess", 9_000.0, 0.0, 0, 9_000.0),
    ("2026-04-01", 2, "rough_guess", 6_000.0, 0.0, 0, 6_000.0),
    ("2026-05-01", 3, "ok", 3_000.0, 0.0, 1, 3_000.0),
    ("2026-07-01", 5, "ok", 3_000.0, 0.0, 1, 3_000.0),
    ("2026-08-01", 6, "ok", 3_000.0, 1_000.0, 1, 4_000.0),
    ("2027-01-01", 11, "ok", 4_200.0, 545.45, 1, 4_745.45),
    ("2027-02-01", 12, "ok", 3_696.0, 500.0, 1, 4_028.0),
    ("2027-03-01", 12, "ok", 3_696.0, 0.0, 0, 3_528.0),  # the 13th month back is not used
]


def test_months_of_history(sw_client, sw_db, sw_people, monkeypatch):
    who = sw_people("Alice", "Owner")
    book = Book(sw_db, who)
    for i in range(1, 14):
        year, month = 2026 + i // 12, i % 12 + 1
        for n in range(12):
            book.buy(550 if month == 12 else 250, datetime(year, month, 10 + n, 4),
                     category_id=book.food)
    book.buy(6_000, datetime(2026, 2, 5, 4), category_id=book.category("Travel"))
    book.opened = Home.opened.__get__(book)
    book.opened(day="2026-01-15")
    for today, months, status, level, share, one_offs, this_month in OF_HISTORY:
        _today(monkeypatch, today)
        found = _ask(sw_client, who)
        source = _source(found)
        assert source["status"] == status, today
        if not months:
            assert source == {"currency": "PHP", "status": status, "starts_on": "2026-03-01",
                              "counts_by_default": False}
            assert found["balances"] == []
            continue
        assert (source["months_used"], source["everyday_level"], source["one_off_share"],
                len(source["one_offs"]), source["months"][0]["estimate"]) == (
            months, level, share, one_offs, this_month), today


def test_missing_and_zero_months(home, monkeypatch):
    # 6,000 in February, March and April. January, May and June have nothing: they count
    # as zero, and April is no full month until it is over.
    home.spends(6_000, months=(2, 3, 4), rows=40)
    for today, months, level in (("2027-04-20", 3, 4_000.0), ("2027-05-01", 4, 6_000.0),
                                 ("2027-06-01", 5, 4_000.0), ("2027-07-01", 6, 2_000.0)):
        _today(monkeypatch, today)
        source = _source(home.ask())
        assert (source["months_used"], source["everyday_level"], source["one_offs"]) == (
            months, level, []), today
    # The months before the first entry aren't zero: they aren't there.
    home.opened(day="2026-10-02")
    assert _source(home.ask())["months_used"] == 8

    # Months with no spending at all: known to be nothing, so a figure of zero.
    savings = home.account("Savings")
    home.opened(savings)
    found = home.ask(account_id=savings)
    source = _source(found)
    assert (source["status"], source["months_used"], source["everyday_level"]) == ("ok", 6, 0.0)
    assert source["purchases"]["total"] == 0 and source["categories"] == []
    assert set(_left(found).values()) == {0.0}


# --- AC3 -------------------------------------------------------------------------------------


def test_estimated_spending_reconciles(home):
    partly, credited = home.billed("Partly"), home.billed("Credited")
    dollars = home.billed("Dollars", currency="USD")
    home.opened(dollars, "USD")
    for card in (partly, credited):
        home.charges(200, card)  # 100 is due on 25 June, 100 in July
    home.spends(20, dollars, currency="USD")
    home.credit(100, "05-20", dollars, currency="USD", category_id=home.category("Pay", "income"))
    home.spends(600)
    home.tops_up(300, home.wallet())
    home.move(60, "06-20", partly, is_posted=False)
    home.move(500, "05-25", credited)  # more than it will owe
    found = home.ask()
    assert _source(found)["purchases"] == {
        "total": 1_300.0, "cash": 900.0, "cards_in_period": 40.0, "still_owed_on_cards": 100.0,
        "absorbed": 260.0, "unconverted": 0.0}
    assert _source(found, "USD")["purchases"] == {
        "total": 20.0, "cash": 0.0, "cards_in_period": 10.0, "still_owed_on_cards": 10.0,
        "absorbed": 0.0, "unconverted": 0.0}
    # Only the first two lower the balance: 900 and 40, and 10 dollars at 58.
    assert _left(found)["06-30"] == 1_520.0
    assert [r["currency"] for r in found["balances"]] == ["PHP"]

    # 10% more, less 60 of Food already planned. Food is 660 on the bank and 220 on each
    # card, so they keep 624, 208 and 208; wallets get 330. A card's half is 104.
    home.buy(60, "06-12", category_id=home.food, is_posted=False)
    found = home.ask(adjust=10)
    assert _source(found)["months"] == [
        {"month": "2027-06", "estimate": 1_430.0, "planned": 60.0, "purchases": 1_370.0}]
    assert _source(found)["purchases"] == {
        "total": 1_370.0, "cash": 954.0, "cards_in_period": 44.0, "still_owed_on_cards": 104.0,
        "absorbed": 268.0, "unconverted": 0.0}
    assert _left(found)["06-30"] == 954 + 44 + 11 * 58

    # Parts that aren't whole cents still add up (``_ask`` checks it), over a part month.
    home.buy(33.33, "05-12", partly, category_id=home.food)
    for horizon in ("60d", "90d", "eoy"):
        for adjust in (-7, 13):
            home.ask(horizon, adjust=adjust)


def test_surplus_credit_absorbs_it_all(home):
    card = home.billed()
    home.charges(3_000, card)
    home.credit(9_000, "05-25", card, category_id=home.category("Pay", "income"))
    found = home.ask()
    assert _source(found)["purchases"] == {
        "total": 3_000.0, "cash": 0.0, "cards_in_period": 0.0, "still_owed_on_cards": 0.0,
        "absorbed": 3_000.0, "unconverted": 0.0}
    assert set(_left(found).values()) == {0.0}


# --- AC4 -------------------------------------------------------------------------------------


def test_card_statement_timing(home):
    home.charges(3_000, home.billed())
    found = home.ask("60d")  # through 30 July
    left = _left(found)
    # 1 to 15 June: 15 x 100, due on 25 June. Then 15 x 100 and 15 of July's 31 days, due
    # on Monday 26 July. What is bought after 15 July is due in August.
    assert (left["06-24"], left["06-25"], left["07-25"]) == (0, 1_500, 1_500)
    assert left["07-26"] == left["07-30"] == 4_451.61
    assert _source(found)["purchases"] == {
        "total": 5_903.23, "cash": 0.0, "cards_in_period": 4_451.61,
        "still_owed_on_cards": 1_451.62, "absorbed": 0.0, "unconverted": 0.0}
    assert _source(found)["notes"] == []


def test_planned_payment_covers_part(home):
    card = home.billed()
    home.charges(3_000, card)
    home.move(600, "06-20", card, is_posted=False)
    found = home.ask()
    # The 600 is in the planned balance already: the estimate adds the other 900.
    assert _left(found)["06-24"] == 0 and _left(found)["06-25"] == 900
    assert _source(found)["purchases"]["absorbed"] == 600
    # A planned charge is billed with or without the estimate, and is no part of it.
    home.buy(250, "06-05", card, is_posted=False, category_id=home.category("Gifts"))
    found = home.ask()
    assert _left(found)["06-25"] == 1_150 and _source(found)["purchases"]["absorbed"] == 350


def test_card_without_dates(home):
    card = home.billed("No dates", close=None, due_in=None)
    home.charges(3_000, card)
    found = home.ask()
    assert _left(found)["06-01"] == 100 and _left(found)["06-30"] == 3_000
    assert _source(found)["notes"] == [
        {"kind": "card_on_purchase_day", "account_id": card, "account_name": "No dates"}]
    # Only the due day it was given long ago: it closes 21 days before, on the 4th.
    _change(home.db, Account, card, due_date=25)
    found = home.ask()
    assert (_left(found)["06-24"], _left(found)["06-25"]) == (0, 400)
    assert _source(found)["notes"] == []


# --- AC5 -------------------------------------------------------------------------------------


def test_wallet_pays_card_once(home):
    wallet = home.wallet()
    card = home.billed(payer=wallet)
    home.tops_up(300, wallet)
    home.charges(200, card, source=wallet)
    found = home.ask()
    source = _source(found)
    assert _names(source) == {WALLETS: 300.0} and source["everyday_level"] == 300
    assert source["purchases"]["cash"] == source["purchases"]["total"] == 300
    assert _left(found)["06-30"] == 300
    assert _days(found, "low") == _days(found) == _days(found, "high")  # the same every month

    # A large top-up, spent at once on the card: one one-off, the top-up.
    top_up = home.move(5_000, "04-15", wallet)
    home.buy(5_000, "04-16", card, category_id=home.food)
    home.move(5_000, "04-18", card, wallet)
    source = _source(home.ask())
    assert [o["transaction_id"] for o in source["one_offs"]] == [top_up]
    assert source["everyday_level"] == 300


def test_two_past_payers(home):
    savings = home.account("Savings")
    home.holds(savings, 50_000)
    home.opened(savings)
    card = home.billed()
    home.spends(3_000, card)
    for month in (1, 2, 3, 4, 5):
        home.move(3_000, f"{month:02}-20", card, savings if month % 2 else home.bank)
    for scope, by_25_june in ((None, 1_500), (home.bank, 1_500), (savings, 0)):
        found = home.ask(**({} if scope is None else {"account_id": scope}))
        assert (_left(found)["06-24"], _left(found)["06-25"]) == (0, by_25_june), scope
        assert _source(found)["purchases"]["total"] == (3_000 if by_25_june else 0)


def test_hidden_payer_changes_nothing(home, sw_people):
    card = home.billed()
    home.charges(3_000, card)
    home.opened(card)
    people = {role: sw_people(role.title(), "Person") for role in ("editor", "viewer")}
    for role, who in people.items():
        Home(home.db, who, home.client)
        sw_share(home.db, card, who["id"], role)
    other, wallet = home.account(f"{PRIVATE} other"), home.wallet(f"{PRIVATE} wallet")
    dollars = home.account(f"{PRIVATE} dollars", currency="USD")

    def replies():
        return {role: home.ask(who=who) for role, who in people.items()}

    base = replies()
    for role, found in base.items():
        assert (_left(found)["06-24"], _left(found)["06-25"]) == (0, 1_500), role
        assert PRIVATE not in json.dumps(found) and _source(found)["purchases"]["total"] == 3_000
    for hidden in (dict(payment_account_id=other), dict(payment_account_id=wallet),
                   dict(payment_account_id=dollars), dict(payment_account_id=None),
                   dict(payment_overflow_account_id=other)):
        old = _change(home.db, Account, card, **hidden)
        assert replies() == base, hidden
        _change(home.db, Account, card, **old)

    # The editor shares the paying account too, and 600 is planned on the card. It is in
    # their planned balance while the shared account pays, and it isn't once a hidden one
    # does: STU-977's figures differ, the estimate doesn't.
    editor = people["editor"]
    sw_share(home.db, home.bank, editor["id"], "editor")
    home.buy(600, "06-05", card, is_posted=False, category_id=home.food)
    told = {}
    for payer in (home.bank, other, wallet, None):
        _change(home.db, Account, card, payment_account_id=payer)
        found = home.ask(who=editor)
        source = _source(found)
        # 3,000 a month less the 600: 2,400, half of it by the close of 15 June.
        assert source["everyday_level"] == 3_000
        assert _planned_and_left(source) == {"06": (600.0, 2_400.0)}
        assert (_left(found)["06-24"], _left(found)["06-25"]) == (0, 1_200), payer
        told[payer] = (found["by_currency"], _left(found))
        # Both parts of the 25 June statement when the shared account pays: 600 + 1,200.
        assert found["planned"]["PHP"][-1] == 200_000 - (600 if payer == home.bank else 0)
        if payer == home.bank:
            assert _days(found)["06-30"] == 200_000 - 1_800
    assert all(figures == told[home.bank] for figures in told.values())

    # The owner does see it: a card paid from a wallet adds nothing.
    _change(home.db, Account, card, payment_account_id=wallet)
    assert _source(home.ask())["purchases"]["total"] == 0


def test_account_scope_and_currency(home):
    savings = home.account("Savings")
    home.holds(savings, 50_000)
    home.opened(savings)
    home.spends(3_000)
    home.spends(1_000, savings)
    fun = home.buy(350, "05-05", savings, category_id=home.category("Fun"))
    # 350 is under 10% of what is spent in all, 4,000 a month, and over 10% of Savings'.
    pooled, own = _source(home.ask()), _source(home.ask(account_id=savings))
    assert (pooled["everyday_level"], pooled["one_offs"]) == (4_116.67, [])
    assert own["everyday_level"] == 1_000
    assert [o["transaction_id"] for o in own["one_offs"]] == [fun]

    # A card is its payer's, not the overflow account's.
    card = home.billed(payment_overflow_account_id=savings)
    home.charges(600, card)
    assert _source(home.ask(account_id=savings)) == own
    assert _source(home.ask(account_id=home.bank))["everyday_level"] == 3_600

    # Paid from dollars at the stored 58, and from euros with no rate.
    dollars = home.account("Dollars", currency="USD")
    home.holds(dollars, 1_000)
    _change(home.db, Account, card, payment_account_id=dollars)
    found = home.ask()
    assert _left(found, "USD")["06-24"] == 0 and _left(found, "USD")["06-25"] == 5.17  # 300 / 58
    assert _source(found)["purchases"]["cards_in_period"] == 300
    assert [(r["base"], r["quote"]) for r in found["fx"]["rates"]] == [("PHP", "USD")]
    # The account's own estimate is in its own currency: no dollars were spent.
    assert [s["currency"] for s in home.ask(account_id=dollars)["by_currency"]] == ["USD"]

    euros = home.account("Euros", currency="EUR")
    home.holds(euros, 1_000)
    _change(home.db, Account, card, payment_account_id=euros)
    found = home.ask()
    assert _source(found)["purchases"]["cards_in_period"] == 300
    assert _source(found)["purchases"]["unconverted"] == 300
    assert found["fx"]["unconverted_count"] == 1
    assert "EUR" not in [r["currency"] for r in found["balances"]]
    assert _left(found)["06-30"] == _source(found)["purchases"]["cash"]


def test_card_cash_without_a_planned_balance(home, sw_people):
    """A share of a dollar card alone. Nothing planned on it reaches a dollar balance of
    theirs, so there is none to take the estimate off: a note says so."""
    card = home.billed(currency="USD")
    home.opened(card, "USD")
    home.charges(20, card, currency="USD")
    home.buy(7, "06-05", card, currency="USD", is_posted=False)
    vic = sw_people("Vic", "Viewer")
    sw_share(home.db, card, vic["id"], "viewer")
    found = Home(home.db, vic, home.client).ask()
    assert list(found["planned"]) == ["PHP"] and "USD" not in [
        r["currency"] for r in found["balances"]]
    source = _source(found, "USD")
    assert source["purchases"]["cards_in_period"] == 10
    assert source["notes"] == [{"kind": "no_planned_balance", "currency": "USD"}]


def test_estimated_statement_like_a_planned_one(home, sw_people):
    """1,500 due on 25 June from 1,000 in the bank, with 5,000 in the overflow account:
    estimated or planned, every balance is the same."""
    planned = Home(home.db, sw_people("Bea", "Planner"), home.client)
    scopes = {}
    for book in (home, planned):
        savings = book.account("Savings")
        book.opened(savings)
        book.holds(savings, 5_000)
        book.holds(book.bank, 1_000)
        card = book.billed(payment_overflow_account_id=savings)
        scopes[book] = [{}, {"account_id": book.bank}, {"account_id": savings}]
        if book is home:
            book.charges(3_000, card)
        else:
            book.buy(1_500, "06-05", card, is_posted=False)
    for estimated, same, at_the_end in zip(scopes[home], scopes[planned], (4_500, -500, 5_000)):
        days = list(_days(home.ask(**estimated)).values())
        assert days == planned.ask(**same)["planned"]["PHP"], estimated
        assert days[-1] == at_the_end


# --- AC6 -------------------------------------------------------------------------------------


def _planned_and_left(source):
    return {m["month"][5:]: (m["planned"], m["purchases"]) for m in source["months"]}


def test_unposted_purchase_offsets(home):
    card = home.billed()
    home.spends(2_000)
    home.charges(1_000, card)
    assert _planned_and_left(_source(home.ask("60d"))) == {
        "06": (0.0, 3_000.0), "07": (0.0, 2_903.23)}

    home.buy(600, "06-28", category_id=home.food, is_posted=False)
    found = home.ask("60d")
    # June's 3,000 less 600, evenly over its days whatever the day of the purchase, and
    # each account's share less a fifth.
    assert _planned_and_left(_source(found)) == {"06": (600.0, 2_400.0), "07": (0.0, 2_903.23)}
    assert _left(found)["06-10"] == round(1_600 / 3, 2)
    assert _left(found)["06-24"] == 1_280
    assert _left(found)["06-25"] == round(1_600 / 30 * 25 + 400, 2)

    # One on the card counts, one that is overdue counts as today, one in July is July's.
    home.buy(150, "06-03", card, category_id=home.food, is_posted=False)
    home.buy(50, "05-20", category_id=home.food, is_posted=False)
    home.buy(103.23, "07-04", category_id=home.food, is_posted=False)
    offsets = {"06": (800.0, 2_200.0), "07": (103.23, 2_800.0)}
    assert _planned_and_left(_source(home.ask("60d"))) == offsets
    # The bank alone, with the card it pays: the same, for all of it is theirs.
    assert _planned_and_left(_source(home.ask("60d", account_id=home.bank))) == offsets
    # None of these is everyday spending planned in its category.
    home.move(900, "06-20", card, is_posted=False)
    home.buy(500, "06-10", category_id=home.category("Fun"), is_posted=False)
    home.credit(80, "06-11", category_id=home.food, is_posted=False)
    home.buy(70, "06-12", category_id=home.food, is_posted=False,
             budget_entry_id=home.entry(70, "06-12", category_id=home.food))
    home.buy(40, "08-15", category_id=home.food, is_posted=False)
    assert _planned_and_left(_source(home.ask("60d"))) == offsets


def test_unposted_purchase_after_the_last_day(home, monkeypatch):
    """18:00 UTC on 30 June is 1 July in Manila: it is July's, or no month's here."""
    home.spends(3_000)
    home.buy(600, datetime(2027, 6, 30, 18), category_id=home.food, is_posted=False)
    assert _planned_and_left(_source(home.ask("30d"))) == {"06": (0.0, 3_000.0)}
    assert _planned_and_left(_source(home.ask("60d"))) == {
        "06": (0.0, 3_000.0), "07": (600.0, 2_303.23)}  # 3,000 x 30 / 31, less 600

    # The same where the last day, 9 July, is followed by more of its month.
    home.buy(70, datetime(2027, 7, 9, 18), category_id=home.food, is_posted=False)
    _today(monkeypatch, "2027-06-10")
    assert _planned_and_left(_source(home.ask("30d"))) == {
        "06": (0.0, 2_100.0), "07": (600.0, 270.97)}  # 3,000 x 9 / 31, less 600


def test_reverted_foreign_purchase(home, sw_people):
    """10 dollars at 58: 580 is planned, whatever the actual figure it once had, which is
    the only one a viewer's row shows."""
    home.spends(3_000)
    home.buy(1_000, "06-10", category_id=home.food, is_posted=False, projected_amount=10,
             projected_currency="USD")
    vic = sw_people("Vic", "Viewer")
    sw_share(home.db, home.bank, vic["id"], "viewer")
    Home(home.db, vic, home.client)
    for who in (home.who, vic):
        found = home.ask(who=who)
        assert found["planned"]["PHP"][0] - found["planned"]["PHP"][-1] == 580
        assert _planned_and_left(_source(found)) == {"06": (580.0, 2_420.0)}


def test_days_left_this_month(home, monkeypatch):
    home.spends(3_000)
    _today(monkeypatch, "2027-06-21")
    found = home.ask()  # 21 June to 20 July
    assert _planned_and_left(_source(found)) == {"06": (0.0, 1_000.0), "07": (0.0, 1_935.48)}
    assert _left(found)["06-21"] == 100 and _left(found)["06-30"] == 1_000
    assert _left(found)["07-01"] == 1_096.77
    # More than is left of June: nothing more this month, and July keeps all of its own.
    home.buy(1_500, "06-25", category_id=home.food, is_posted=False)
    found = home.ask()
    assert _planned_and_left(_source(found)) == {"06": (1_000.0, 0.0), "07": (0.0, 1_935.48)}
    assert _left(found)["06-30"] == 0 and _left(found)["07-01"] == 96.77


# --- AC7 -------------------------------------------------------------------------------------


def _facts(found):
    (row,) = found["balances"]
    return (row["estimated_below_zero_on"], row["low_below_zero_on"],
            row["estimate_only_shortfall"])


def test_will_and_could_go_below_zero(home, sw_people):
    home.spends(3_000)
    home.holds(home.bank, 1_000)
    # 100 a day: nothing is left on the 10th, and it is short on the 11th.
    assert _facts(home.ask()) == ("2027-06-11", "2027-06-11", True)
    planned = _timeline(home.client, home.who, horizon="30d")
    assert planned["shortfall"] is False and planned["by_currency"][0]["shortfall_facts"] == {
        "status": "no_events"}
    # A bill makes the planned balance short too, later: STU-977's facts tell of that one.
    home.buy(1_200, "06-20", category_id=home.category("Rent"), is_posted=False)
    assert _facts(home.ask()) == ("2027-06-11", "2027-06-11", False)

    # Two months of history: 3,000 with half either way. The low line alone is short.
    rough = Home(home.db, sw_people("Bea", "Rough"), home.client, opened="2027-03-15")
    rough.spends(3_000, months=(4, 5))
    rough.holds(rough.bank, 3_200)
    found = rough.ask()
    assert _facts(found) == (None, "2027-06-22", False)
    assert (_days(found, "low")["06-30"], _days(found)["06-30"], _days(found, "high")["06-30"]) == (
        -1_300, 200, 1_700)


def _width(h):
    """Of a history of 1,000, 5,000 and 1,000: a level of 7,000 / 3 and, with 2 degrees of
    freedom, 1.886 deviations of sqrt(16,000,000 / 3)."""
    return 1.886 * sqrt(16_000_000 / 3) * sqrt(2 * (h + h * h / 3))


def test_high_never_above_planned(home, sw_people):
    book = Home(home.db, sw_people("Bea", "Uneven"), home.client, opened="2027-02-15")
    for month, amount in ((3, 1_000), (4, 5_000), (5, 1_000)):
        book.spends(amount, months=(month,), rows=40)
    found = book.ask()
    # 7,112 either way on 2,333: spending can't be negative, so high stops at the planned.
    assert _days(found)["06-30"] == 97_666.67
    assert set(_days(found, "high").values()) == {100_000.0}
    assert _days(found, "low")["06-30"] == pytest.approx(97_666.67 - _width(1), abs=0.01)
    assert _days(found, "low")["06-01"] == pytest.approx(
        100_000 - 7_000 / 90 - _width(1 / 30), abs=0.01)


def test_daily_range_and_adjustment(home, sw_people, monkeypatch):
    _today(monkeypatch, "2027-06-21")
    # Half of it on the bank, half on a card whose statement of 15 July is due on Monday 19.
    book = Home(home.db, sw_people("Bea", "Uneven"), home.client, opened="2027-02-15")
    card = book.billed(due_in=3)
    for month, amount in ((3, 500), (4, 2_500), (5, 500)):
        book.spends(amount, months=(month,), rows=40)
        book.charges(amount, card, months=(month,), rows=40)
    level = 7_000 / 3

    def line(h, on_bank, on_card):
        """(estimated, low) with that much of ``h`` months in cash."""
        cash = level * (on_bank + on_card)
        return 100_000 - cash, 100_000 - cash - _width(h) * (on_bank + on_card) / h

    for adjust, change in ((0, 1), (20, 1.2), (-30, 0.7)):
        found = book.ask(adjust=adjust)
        estimated, low = _days(found), _days(found, "low")
        june, by_15_july = 10 / 30, 10 / 30 + 15 / 31
        for day, h, on_card in (("06-21", 1 / 30, 0), ("06-30", june, 0),
                                ("07-10", june + 10 / 31, 0),
                                ("07-19", june + 19 / 31, by_15_july / 2)):
            middle, lowest = line(h, h / 2, on_card)
            assert estimated[day] == pytest.approx(
                100_000 - (100_000 - middle) * change, abs=0.011), (day, adjust)
            assert estimated[day] - low[day] == pytest.approx(middle - lowest, abs=0.05), (
                day, adjust)

    # All on a card: until its statement is paid no cash has moved, so there is no range.
    only = Home(home.db, sw_people("Cy", "Card"), home.client, opened="2027-02-15")
    card = only.billed(due_in=3)
    for month, amount in ((3, 1_000), (4, 5_000), (5, 1_000)):
        only.charges(amount, card, months=(month,), rows=40)
    found = only.ask()
    for key in ("estimated", "low", "high"):
        assert {_days(found, key)[day] for day in ("06-21", "06-30", "07-18")} == {100_000.0}
    assert _days(found, "low")["07-19"] < _days(found)["07-19"] < 100_000

    # A rough guess: half of the estimate before the adjustment.
    rough = Home(home.db, sw_people("Dee", "Rough"), home.client, opened="2027-03-15")
    rough.spends(3_000, months=(4, 5))
    found = rough.ask(adjust=20)
    assert (_days(found)["06-30"], _days(found, "low")["06-30"], _days(found, "high")["06-30"]) == (
        98_800, 98_300, 99_300)


# --- AC8 -------------------------------------------------------------------------------------


def test_statuses(home):
    dollars, euros, pounds = (home.account(c, currency=c) for c in ("USD", "EUR", "GBP"))
    for account in (dollars, euros, pounds):
        home.holds(account, 1_000)
    home.spends(3_000)
    home.opened(dollars, "USD", "2027-03-31")
    home.spends(50, dollars, months=(4,), currency="USD")  # nothing in May
    home.opened(euros, "EUR", "2027-05-10")
    found = home.ask()
    by = {s["currency"]: s for s in found["by_currency"]}
    assert {c: s["status"] for c, s in by.items()} == {
        "PHP": "ok", "USD": "rough_guess", "EUR": "not_enough_history", "GBP": "not_enough_history"}
    assert (by["PHP"]["months_used"], by["USD"]["months_used"]) == (5, 2)
    assert by["USD"]["everyday_level"] == 25 and by["USD"]["one_offs"] == []
    # June is the first full month in euros: it is complete on 1 July.
    unused = {"status": "not_enough_history", "counts_by_default": False}
    assert by["EUR"] == {"currency": "EUR", **unused, "starts_on": "2027-07-01"}
    assert by["GBP"] == {"currency": "GBP", **unused, "starts_on": None}
    assert [r["currency"] for r in found["balances"]] == ["PHP", "USD"]
    assert _days(found, currency="USD")["06-30"] == 975

    tag = home.add(Tag, name="Trip")
    for tagged in (tag, 2_000_000_000):
        found = home.ask(tag=tagged)
        assert found["by_currency"] and found["balances"] == []
        assert all(s == {"currency": s["currency"], "status": "not_available", "reason": "tag",
                         "counts_by_default": False}
                   for s in found["by_currency"])


def test_what_was_left_out(home):
    home.spends(3_000)
    home.credit(9_000, "05-01", category_id=home.category("Pay", "income"))
    home.move(400, "05-08", home.account("Savings"), fee=5)
    home.buy(80, "05-06")
    home.entry(80, "06-06")
    left_out = {row["reason"]: (row["entries"], row["amount"])
                for row in _source(home.ask())["left_out"]}
    # The entries that opened the book are before the first full month.
    assert left_out == {"not_spending": (1, 9_000.0), "scheduled": (1, 80.0),
                        "own_move": (1, 400.0)}


def test_explanation_paired_books(paired):  # noqa: F811
    """What a book keeps to itself changes nothing in what anyone else is told, with one
    month of history and with four (then every purchase here is a one-off)."""
    db, people, joint = paired["db"], paired["people"], paired["joint"]
    pa, card = paired["pa"], paired["shared_card"]
    _change(db, Account, card, billing_cycle_start=15, days_until_due_date=10)
    # Unposted: a move to an account and a category only Alice sees, and a purchase on
    # the card, whose payer the editor, viewer and tag share aren't shown.
    move = paired["a"].move(45, "06-15", pa["bank"], is_posted=False, category_id=pa["category"])
    paired["a"].buy(20, "06-12", card, is_posted=False, category_id=paired["a"].food)
    more = [("an unposted move's account", _changes(
                db, Transaction, move, transfer_to_account_id=pa["other"])),
            ("an unposted move's category", _changes(db, Transaction, move, category_id=None))]
    # From dollars only Alice sees, into the card: a planned payment, whose row says 1
    # dollar and not what the card gets, and a recurring one. The card owes 20 by then, so
    # the rest of what it gets goes to the estimate alone.
    paired["a"].move(60, "05-20", card)
    dollars = paired["a"].account(f"{PRIVATE} dollars", currency="USD")
    payment = paired["a"].move(1, "06-14", card, dollars, is_posted=False, currency="USD",
                               received_amount=25)
    paired["a"].entry(0.1, "06-13", currency="USD", account_id=dollars,
                      transfer_to_account_id=card)
    received = [_changes(db, Transaction, payment, received_amount=figure) for figure in (29, None)]
    more += [*(("what the card gets", change) for change in received),
             ("the payer a wallet", _changes(db, Account, dollars, is_spending_wallet=True)),
             ("the payer inactive", _changes(db, Account, dollars, is_active=False))]

    def reply(role):
        """The estimate, each day as what it takes off the planned balance: that one is
        STU-977's, and has its own paired test."""
        body = _timeline(paired["client"], people[role], horizon="60d", estimate=1)
        planned = {row["currency"]: row["daily_balances"] for row in body["by_currency"]}
        for row in body["estimate"]["balances"]:
            row["days"] = [
                [round(p["balance"] - day[key], 2) for key in ("estimated", "low", "high")]
                for p, day in zip(planned[row["currency"]], row["days"])]
        return body["estimate"]

    for opened, status in (("04-10", "rough_guess"), ("01-10", "ok")):
        paired["a"].credit(1, opened, joint)
        _change(db, Account, joint, balance=50_000)
        base = {role: reply(role) for role in people}
        for role in ("owner", "admin", "editor", "viewer", "tag"):
            source = _source(base[role])
            assert source["status"] == status and source["categories" if status != "ok"
                                                         else "one_offs"], role
            if role != "owner":
                assert PRIVATE not in json.dumps(base[role]), role
        assert base["none"]["by_currency"] == [
            {"currency": "PHP", "status": "not_enough_history", "starts_on": None,
             "counts_by_default": False}]
        for fact, change, hidden_from in (*_hidden_facts(paired), *(
                (*fact, ("admin", "editor", "viewer", "tag")) for fact in more)):
            undo = change()
            for role in (*hidden_from, "none"):
                assert reply(role) == base[role], (fact, role, opened)
            undo()
        if status == "rough_guess":  # with the card's purchases in it
            for change in received:  # Alice sees what the card gets: hers goes by it
                undo = change()
                assert reply("owner") != base["owner"]
                undo()
        assert {role: reply(role) for role in people} == base
    # An own category has its id; another person's is only a name.
    snacks = {role: {o["category_id"] for o in _source(base[role])["one_offs"]
                     if o["category"] == "Snacks"} for role in ("owner", "editor")}
    assert snacks == {"owner": {None}, "editor": {paired["snacks"]}}


# --- AC9 -------------------------------------------------------------------------------------


def test_adjust_range(home):
    home.spends(3_000)
    for adjust, total in ((-30, 2_100), (0, 3_000), (30, 3_900)):
        found = home.ask(adjust=adjust)
        assert found["adjust"] == adjust and _source(found)["purchases"]["total"] == total
        assert _source(found)["everyday_level"] == 3_000  # as it was: the change is a month's
    for wrong in (-31, 31, 1.5, "x"):
        r = home.client.get(f"{API}/forecast/timeline", headers=home.who["headers"],
                            params={"horizon": "30d", "estimate": 1, "adjust": wrong})
        assert r.status_code == 422, wrong


def test_reads_do_not_grow(home):
    """The same number of database reads with more entries, accounts, cards and months."""
    def fill(n):
        for i in range(n):
            account = home.account(f"Account {n}.{i}")
            card = home.billed(f"Card {n}.{i}", payer=account)
            home.spends(100 + i, account)
            home.charges(100 + i, card, source=account)
            home.buy(10, "06-15", card, is_posted=False, category_id=home.food)

    def reads(horizon):
        _timeline(home.client, home.who, horizon=horizon)  # stores the new cards' statements
        return len(_statements(lambda: _timeline(
            home.client, home.who, horizon=horizon, estimate=1)))

    fill(1)
    few = reads("30d")
    fill(6)
    home.opened(day="2026-01-15")
    assert reads("30d") == few == reads("eoy")


def test_reads_do_not_grow_with_inactive_cards(home, sw_people):
    """Cards the timeline skips, whose statements nobody has stored: the first request
    reads no more for four of them than for one, and stores none."""
    def first_request(name, inactive):
        book = Home(home.db, sw_people(name, "Cards"), home.client)
        cards = [book.billed(f"Card {i}") for i in range(inactive + 1)]
        for card in cards:
            book.charges(3_000, card)
        for card in cards[1:]:
            _change(home.db, Account, card, is_active=False)
        body = {}
        reads = _statements(lambda: body.update(_timeline(
            home.client, book.who, horizon="30d", estimate=1)))
        assert _source(body["estimate"])["purchases"]["cards_in_period"] == 1_500 * len(cards)
        stored = {card_id for card_id, in home.db.query(CardStatementState.card_id).filter(
            CardStatementState.card_id.in_(cards))}
        assert stored == {cards[0]}
        return len(reads)

    assert first_request("Bea", 1) == first_request("Cy", 4)
