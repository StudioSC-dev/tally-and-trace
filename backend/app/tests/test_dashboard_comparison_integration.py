"""Liquidity on the snapshot, and ``GET /dashboard/comparison`` (STU-966).

Each test makes fresh users, records entries through the API with the clock pinned to
noon in Manila on 15 Nov 2026 (``TODAY``), and compares the reply with figures worked
out by hand in the test. Unless a test says otherwise its first posted entry is in
January 2026, so the compared day is 31 January 2026: later than 15 November 2025.

``figure(now, then)`` is a figure that can be compared, ``blocked(reason, ...)`` one
that cannot. Skips without a database.
"""
from datetime import date, datetime, timezone

import pytest
from sqlalchemy import event, text

from app.tests.conftest import API, hh_household, hh_tag_share, sw_db_reachable, sw_post, sw_share
from app.tests.fixtures.realistic import pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

TODAY = date(2026, 11, 15)
NOW = datetime(2026, 11, 15, 4)  # naive UTC: noon in Manila
JAN_31 = "2026-01-31"
LONG_AGO = datetime(2020, 1, 1, tzinfo=timezone.utc)
CLOSED, CHANGED = "closed_with_balance", "currency_changed"


def figure(now, then):
    return {"now": now, "then": then, "change": round(now - then, 2), "blocked_by": []}


def blocked(*reasons):
    return {"now": None, "then": None, "change": None, "blocked_by": list(reasons)}


class World:
    def __init__(self, client, db, people, monkeypatch):
        self.client, self.db, self.people, self.patch = client, db, people, monkeypatch
        self.me = people("Mo", "Money")

    # --- records ---------------------------------------------------------------------

    def account(self, kind="checking", balance=0, currency="PHP", *, who=None, opened=LONG_AGO,
                **extra) -> int:
        body = {"name": f"{kind} {currency}", "account_type": kind, "balance": balance,
                "currency": currency, **extra}
        if kind == "loan":
            body = {"loan_kind": "auto", "loan_annual_rate": 12, "loan_term_months": 24,
                    "loan_payment_amount": 5_000, "loan_first_payment_date": "2027-01-20", **body}
        made = sw_post(self.client, who or self.me, "/accounts/", body)["id"]
        self.opened(made, opened)
        return made

    def opened(self, account, when):
        self.db.execute(text("UPDATE accounts SET created_at = :w WHERE id = :i"),
                        {"w": when, "i": account})
        self.db.commit()

    def entry(self, account, kind, amount, day, *, who=None, posted=True, **extra) -> int:
        day = day if "T" in day else f"{day}T00:00:00"
        return sw_post(self.client, who or self.me, "/transactions/", {
            "account_id": account, "transaction_type": kind, "amount": amount,
            "description": "row", "transaction_date": day, "is_posted": posted, **extra})["id"]

    def move(self, source, to, amount, day, *, fee=0, **extra) -> int:
        return self.entry(source, "transfer", amount, day, transfer_from_account_id=source,
                          transfer_to_account_id=to, transfer_fee=fee, **extra)

    def edit(self, account, *, who=None, **fields):
        r = self.client.put(f"{API}/accounts/{account}", json=fields,
                            headers=(who or self.me)["headers"])
        assert r.status_code == 200, r.text

    def close(self, account, *, who=None):
        self.edit(account, who=who, is_active=False)

    # --- replies ---------------------------------------------------------------------

    def get(self, path, who=None):
        r = self.client.get(f"{API}{path}", headers=(who or self.me)["headers"])
        assert r.status_code == 200, r.text
        return r.json()

    def reply(self, who=None):
        return self.get("/dashboard/comparison", who)

    def rows(self, who=None):
        """``{currency: (liquidity, net worth)}``."""
        return {r["currency"]: (r["liquidity"], r["net_worth"])
                for r in self.reply(who)["by_currency"]}

    def today(self, now: datetime):
        pin_clock(self.patch, now)


@pytest.fixture
def w(sw_client, sw_db, sw_people, monkeypatch):
    pin_clock(monkeypatch, NOW)
    return World(sw_client, sw_db, sw_people, monkeypatch)


# --- AC1: liquidity ---------------------------------------------------------------------------

def test_liquidity_counts_wallets_and_leaves_out_debts(w):
    w.account("checking", 1_000.10)
    w.account("savings", 200)
    w.account("cash", 50.05, is_spending_wallet=True)
    w.account("e_wallet", 25, is_spending_wallet=True)
    w.account("credit", -300)
    w.account("loan", -5_000)
    w.account("checking", 40, "USD", is_spending_wallet=True)
    w.close(w.account("checking", 777))
    snapshot = w.get("/dashboard/snapshot")
    # PHP liquidity 1,000.10 + 200 + 50.05 + 25; total 5,300 of debt less; cash without wallets.
    assert snapshot["balances"]["by_currency"] == [
        {"currency": "PHP", "total": -4_024.85, "available_cash": 1_200.10, "liquidity": 1_275.15},
        {"currency": "USD", "total": 40.0, "available_cash": 0.0, "liquidity": 40.0}]
    assert snapshot["balances"]["total"] == -4_024.85
    assert snapshot["available_cash"] == 1_200.10
    # The comparison's net worth now is the same total, its liquidity the same figure.
    w.entry(w.account("checking", 0), "credit", 0.01, "2026-01-05")
    php = w.rows()["PHP"]
    assert (php[0]["now"], php[1]["now"]) == (1_275.16, -4_024.84)


# --- AC2: past figures ------------------------------------------------------------------------

def test_past_figure_matches_a_hand_worked_ledger(w):
    bank, savings = w.account("checking", 1_000), w.account("savings", 200)
    w.entry(bank, "credit", 500, "2026-01-10")
    w.entry(bank, "debit", 50, "2026-01-31")               # the compared day itself
    w.entry(bank, "credit", 300.25, "2026-02-01")          # the day after it
    w.entry(bank, "debit", 120.10, "2026-03-03")
    w.move(bank, savings, 100, "2026-04-01", fee=15)
    w.move(savings, bank, 40, "2026-05-01")
    w.entry(bank, "debit", 7, "2026-11-15")                # today
    w.entry(bank, "debit", 999, "2026-06-01", posted=False)
    w.entry(bank, "credit", 888, "2026-06-02", posted=False)
    w.move(bank, savings, 77, "2026-06-03", fee=5, posted=False)
    reply = w.reply()
    # Bank on 31 Jan: 1,000 + 500 - 50 = 1,450. Savings: 200. Together 1,650.
    # Bank today: 1,450 + 300.25 - 120.10 - 115 + 40 - 7 = 1,548.15. Savings: 260.
    assert reply == {
        "today": "2026-11-15", "compared_day": JAN_31, "status": "compared",
        "by_currency": [{"currency": "PHP", "liquidity": figure(1_808.15, 1_650.0),
                         "net_worth": figure(1_808.15, 1_650.0)}],
        "opened_later": 0, "left_out": 0,
        "headline": [{"currency": "PHP", "total": 1_808.15, "liquidity": 1_808.15}]}
    assert reply["by_currency"][0]["net_worth"]["change"] == 158.15


def test_old_transfer_without_a_stored_source_leaves_its_account(w):
    """An old transfer names its source in ``account_id`` alone."""
    bank, savings = w.account("checking", 1_000), w.account("savings", 200)
    card = w.account("credit", -500)
    old = [w.move(bank, savings, 50, "2026-01-10"),          # the first entry of all
           w.move(bank, savings, 100, "2026-04-01", fee=15),
           w.move(bank, card, 300, "2026-05-01")]
    w.db.execute(text("UPDATE transactions SET transfer_from_account_id = NULL "
                      "WHERE id = ANY(:ids)"), {"ids": old})
    w.db.commit()
    # On 31 Jan: bank 950, savings 250, card -500. Now: bank 950 - 115 - 300 = 535,
    # savings 350, card -200. Liquidity 1,200 to 885; net worth 700 to 685, the fee.
    assert w.reply()["compared_day"] == JAN_31
    assert w.rows() == {"PHP": (figure(885.0, 1_200.0), figure(685.0, 700.0))}
    # Such a row shows its source's changed currency too. Savings: 350 now, 250 then.
    w.edit(bank, currency="USD")
    assert w.rows() == {"PHP": (figure(350.0, 250.0), figure(150.0, -250.0)),
                        "USD": (blocked(CHANGED), blocked(CHANGED))}


# --- AC3: what is not growth ------------------------------------------------------------------

def test_later_account_with_opening_is_not_growth(w):
    bank = w.account("checking", 1_000)
    w.entry(bank, "debit", 100, "2026-01-10")
    # Opened in Manila at 00:30 on 1 Feb (16:30 UTC on 31 Jan), and at 23:30 on 31 Jan.
    w.account("savings", 5_000, opened=datetime(2026, 1, 31, 16, 30, tzinfo=timezone.utc))
    w.account("savings", 300, opened=datetime(2026, 1, 31, 15, 30, tzinfo=timezone.utc))
    card = w.account("credit", -400, opened=datetime(2026, 6, 1, tzinfo=timezone.utc))
    w.entry(card, "debit", 25, "2026-06-02")
    later_closed = w.account("checking", 0, opened=datetime(2026, 7, 1, tzinfo=timezone.utc))
    w.close(later_closed)
    # Not counted: closed with money left in it, though opened later too.
    w.close(w.account("checking", 60, opened=datetime(2026, 7, 1, tzinfo=timezone.utc)))
    reply = w.reply()
    assert reply["compared_day"] == JAN_31
    assert reply["by_currency"] == [{
        "currency": "PHP", "liquidity": figure(6_200.0, 6_200.0),
        "net_worth": figure(5_775.0, 5_800.0)}]
    assert reply["opened_later"] == 3  # the first savings, the card and the closed account


def test_hand_edited_balance_is_not_growth(w):
    bank = w.account("checking", 1_000)
    w.entry(bank, "debit", 100, "2026-01-10")
    w.entry(bank, "debit", 50, "2026-03-10")
    w.edit(bank, balance=9_000)
    # Today 9,000 as edited; only the 50 spent since moved it.
    assert w.rows() == {"PHP": (figure(9_000.0, 9_050.0), figure(9_000.0, 9_050.0))}


def test_new_share_is_not_growth(w):
    bank = w.account("checking", 1_000)
    w.entry(bank, "debit", 100, "2026-01-10")
    other = w.people("Oli", "Other")
    shared = w.account("savings", 4_000, who=other)
    w.entry(shared, "credit", 250, "2026-05-05", who=other)
    assert w.rows()["PHP"][0] == figure(900.0, 900.0)
    share = sw_share(w.db, shared, w.me["id"], "viewer", other["id"])
    # 4,250 joins both dates; only the 250 paid in since is a change.
    assert w.rows()["PHP"][0] == figure(5_150.0, 4_900.0)
    before = w.reply()
    w.db.execute(text("UPDATE account_shares SET role = 'admin' WHERE id = :i"), {"i": share})
    w.db.commit()
    assert w.reply() == before


# --- AC4: debts -------------------------------------------------------------------------------

@pytest.mark.parametrize("case, liquidity, net_worth", [
    # Now, then. Bank 10,000, cards -2,000 and -500, loan -50,000: liquidity 10,000,
    # net worth -42,500 before the one move.
    ("card payment", (9_250.0, 10_000.0), (-42_500.0, -42_500.0)),
    ("card to card", (10_000.0, 10_000.0), (-42_500.0, -42_500.0)),
    ("loan payment", (8_850.0, 10_000.0), (-42_650.0, -42_500.0)),
    ("loan payment from a card", (10_000.0, 10_000.0), (-42_650.0, -42_500.0)),
])
def test_card_payment_and_loan_interest(w, case, liquidity, net_worth):
    bank = w.account("checking", 10_000)
    # A card pays a loan only once it has cycle settings.
    card = w.account("credit", -2_000, billing_cycle_start=20, days_until_due_date=10)
    second = w.account("credit", -500)
    loan = w.account("loan", -50_000)
    w.entry(w.account("cash", 0), "debit", 0.01, "2026-01-10")
    w.entry(w.account("cash", 0), "credit", 0.01, "2026-01-10")
    source, to, amount, fee = {
        "card payment": (bank, card, 750, 0),
        "card to card": (card, second, 200, 0),
        "loan payment": (bank, loan, 1_000, 150),
        "loan payment from a card": (card, loan, 1_000, 150),
    }[case]
    w.move(source, to, amount, "2026-06-10", fee=fee)
    assert w.rows() == {"PHP": (figure(*liquidity), figure(*net_worth))}


# --- AC5: closed accounts ---------------------------------------------------------------------

def test_closed_at_zero(w):
    bank, old = w.account("checking", 1_000), w.account("savings", 500)
    w.entry(old, "credit", 100, "2026-01-10")
    w.move(old, bank, 600, "2026-06-01")
    w.close(old)
    assert w.rows() == {"PHP": (figure(1_600.0, 1_600.0), figure(1_600.0, 1_600.0))}


@pytest.mark.parametrize("kind", ["credit", "checking"])
def test_closed_with_leftover_gives_no_comparison(w, kind):
    bank, dollars = w.account("checking", 1_000), w.account("checking", 80, "USD")
    old = w.account(kind, 0)
    w.entry(bank, "credit", 100, "2026-01-10")
    w.entry(dollars, "debit", 5, "2026-06-01")
    w.move(bank, old, 300, "2026-06-01")
    w.close(old)
    # Bank 1,100 on 31 Jan, 800 now. The closed account keeps 300 that no figure shows.
    liquidity = figure(800.0, 1_100.0) if kind == "credit" else blocked(CLOSED)
    assert w.rows() == {"PHP": (liquidity, blocked(CLOSED)),
                        "USD": (figure(75.0, 80.0), figure(75.0, 80.0))}


def test_closed_with_leftover_is_named_without_another_account_in_its_currency(w):
    w.entry(w.account("checking", 1_000), "credit", 100, "2026-01-10")
    old = w.account("checking", 50, "USD")
    w.entry(old, "debit", 5, "2026-06-01")
    w.close(old)
    assert w.rows() == {"PHP": (figure(1_100.0, 1_100.0), figure(1_100.0, 1_100.0)),
                        "USD": (blocked(CLOSED), blocked(CLOSED))}


@pytest.mark.parametrize("kind", ["credit", "checking"])
def test_closed_before_the_compared_day(w, kind):
    bank, old = w.account("checking", 1_000), w.account(kind, 0)
    w.entry(bank, "credit", 100, "2026-01-10")
    w.move(bank, old, 300, "2026-01-31")   # its last side: the compared day itself
    w.entry(bank, "debit", 20, "2026-06-01")
    w.close(old)
    assert w.rows() == {"PHP": (figure(780.0, 800.0), figure(780.0, 800.0))}


# --- AC6: future and back-dated entries -------------------------------------------------------

def test_future_dated_is_not_growth(w):
    bank, savings = w.account("checking", 1_000), w.account("savings", 200)
    w.entry(bank, "credit", 100, "2026-01-10")
    w.entry(bank, "debit", 30, "2026-06-01")
    w.entry(bank, "debit", 400, "2026-11-16")             # tomorrow
    w.move(bank, savings, 50, "2027-01-05", fee=5)
    # The app already took 400 and 5 off today's stored balance: they are in both amounts.
    # Now 1,000 + 100 - 30 - 400 - 5 + 200 = 865; then 30 more.
    assert w.rows() == {"PHP": (figure(865.0, 895.0), figure(865.0, 895.0))}


def test_future_row_on_closed_account(w):
    bank, old = w.account("checking", 1_000), w.account("checking", 0)
    zero = w.account("checking", 40)
    w.entry(bank, "credit", 100, "2026-01-10")
    w.entry(old, "credit", 70, "2026-12-01")   # money left, but no side up to today
    w.entry(zero, "debit", 40, "2026-12-01")   # at zero because of it
    w.close(old)
    w.close(zero)
    assert w.rows() == {"PHP": (figure(1_100.0, 1_100.0), figure(1_100.0, 1_100.0))}
    # A currency change shown only by a future entry stops nothing either.
    euro = w.account("savings", 10)
    w.entry(euro, "credit", 5, "2026-12-01")
    w.edit(euro, currency="EUR")
    assert w.rows()["EUR"] == (figure(15.0, 15.0), figure(15.0, 15.0))


def test_back_dated_entry(w):
    bank = w.account("checking", 1_000)
    w.entry(bank, "credit", 100, "2026-01-10")
    w.entry(bank, "debit", 60, "2026-01-20")   # entered today, dated before the compared day
    w.entry(bank, "debit", 25, "2026-02-20")
    assert w.rows()["PHP"][1] == figure(1_015.0, 1_040.0)


# --- AC7: the compared day --------------------------------------------------------------------

@pytest.mark.parametrize("first, now, day", [
    ("2026-11-01", datetime(2026, 11, 15, 4), None),            # the first month
    ("2026-11-15", datetime(2026, 11, 30, 4), None),            # and its last day
    ("2026-11-15", datetime(2026, 12, 1, 4), "2026-11-30"),     # the day after it
    ("2026-01-10", datetime(2026, 11, 15, 4), JAN_31),
    ("2025-11-03", datetime(2026, 11, 15, 4), "2025-11-30"),    # last year's date is in it
    ("2025-10-31", datetime(2026, 11, 15, 4), "2025-11-15"),    # the first month ended before it
    ("2025-11-30", datetime(2026, 11, 30, 4), "2025-11-30"),    # both days are the same
    ("2020-02-10", datetime(2026, 11, 15, 4), "2025-11-15"),
    ("2026-02-28", datetime(2026, 3, 31, 4), "2026-02-28"),
])
def test_which_day_is_compared(w, first, now, day):
    w.today(now)
    w.entry(w.account("checking", 1_000), "credit", 100, first)
    reply = w.reply()
    assert (reply["status"], reply["compared_day"]) == (
        "first_month" if day is None else "compared", day)
    if day is None:
        assert reply["by_currency"] == [] and reply["opened_later"] is None
        assert reply["left_out"] == 0
        assert reply["headline"] == [{"currency": "PHP", "total": 1_100.0, "liquidity": 1_100.0}]
    else:
        assert reply["by_currency"][0]["liquidity"] == figure(1_100.0, 1_100.0)


def test_debt_only_first_month(w):
    owner = w.people("Ola", "Owner")
    hidden, card = w.account("checking", 900, who=owner), w.account("credit", -500, who=owner)
    sw_share(w.db, card, w.me["id"], "viewer", owner["id"])
    w.move(hidden, card, 200, "2026-03-05", who=owner)     # the first counted entry
    w.entry(w.account("checking", 1_000), "debit", 10, "2026-05-05")
    # Nothing before March, though the hidden account has an older entry.
    w.entry(hidden, "credit", 1, "2025-01-05", who=owner)
    reply = w.reply()
    assert reply["compared_day"] == "2026-03-31"
    assert reply["by_currency"] == [{"currency": "PHP", "liquidity": figure(990.0, 1_000.0),
                                     "net_worth": figure(690.0, 700.0)}]


@pytest.mark.parametrize("now, day", [
    (datetime(2028, 2, 29, 4), "2027-02-28"),
    (datetime(2029, 2, 28, 4), "2028-02-28"),   # not the 29th
])
def test_leap_day(w, now, day):
    w.today(now)
    bank = w.account("checking", 1_000)
    w.entry(bank, "credit", 100, "2026-01-10")
    after = "2027-03-01" if now.year == 2028 else "2028-02-29"
    w.entry(bank, "debit", 40, after)
    reply = w.reply()
    assert reply["compared_day"] == day
    assert reply["by_currency"][0]["net_worth"] == figure(1_060.0, 1_100.0)


def test_manila_day_edge(w):
    bank = w.account("checking", 1_000)
    # The first entry, 23:59 on 31 Jan in Manila: January is the first month.
    w.entry(bank, "debit", 1, "2026-01-31T15:59:59")
    # Midnight on 1 Feb in Manila, still 31 Jan in UTC: after the compared day.
    w.entry(bank, "debit", 20, "2026-01-31T16:00:00")
    # The last second of today and midnight tomorrow.
    w.entry(bank, "debit", 300, "2026-11-15T15:59:59")
    w.entry(bank, "debit", 4, "2026-11-15T16:00:00")
    reply = w.reply()
    assert reply["compared_day"] == JAN_31
    # Now 1,000 - 325 = 675. Then + 20 + 300; the 4 of tomorrow stays in both.
    assert reply["by_currency"][0]["net_worth"] == figure(675.0, 995.0)
    # Today turns at Manila midnight as well: 16:00 UTC is already the 16th, a day on
    # which tomorrow's 4 has happened.
    w.today(datetime(2026, 11, 15, 16))
    reply = w.reply()
    assert reply["today"] == "2026-11-16"
    assert reply["by_currency"][0]["net_worth"] == figure(675.0, 999.0)


# --- AC8: currencies --------------------------------------------------------------------------

def test_each_currency_alone(w):
    w.db.execute(text("UPDATE users SET default_currency = 'USD' WHERE id = :i"),
                 {"i": w.me["id"]})
    w.db.commit()
    php, usd = w.account("checking", 1_000), w.account("checking", 50, "USD")
    w.account("savings", 7, "EUR")
    w.entry(php, "credit", 100, "2026-01-10")
    w.entry(php, "debit", 30, "2026-06-01")
    w.entry(usd, "credit", 5, "2026-06-01")
    reply = w.reply()
    # The default currency first, then by name; nothing is a sum of two.
    assert reply["by_currency"] == [
        {"currency": "USD", "liquidity": figure(55.0, 50.0), "net_worth": figure(55.0, 50.0)},
        {"currency": "EUR", "liquidity": figure(7.0, 7.0), "net_worth": figure(7.0, 7.0)},
        {"currency": "PHP", "liquidity": figure(1_070.0, 1_100.0),
         "net_worth": figure(1_070.0, 1_100.0)}]
    assert [r["currency"] for r in reply["headline"]] == ["USD", "EUR", "PHP"]


@pytest.mark.parametrize("day, stops", [("2026-06-01", True), ("2026-01-20", False)])
def test_currency_changed_after_spending(w, day, stops):
    php, other = w.account("checking", 1_000), w.account("checking", 500)
    w.account("savings", 9, "USD")
    w.entry(php, "credit", 100, "2026-01-10")
    w.entry(other, "debit", 40, day)
    w.edit(other, currency="USD")
    usd = blocked(CHANGED) if stops else figure(469.0, 469.0)
    assert w.rows() == {"PHP": (figure(1_100.0, 1_100.0), figure(1_100.0, 1_100.0)),
                        "USD": (usd, usd)}


@pytest.mark.parametrize("kind", ["credit", "checking"])
def test_closed_with_leftover_and_a_changed_currency(w, kind):
    """Both reasons are named, and a changed card stops liquidity as an open one does."""
    php, usd = w.account("checking", 1_000), w.account("checking", 80, "USD")
    old = w.account(kind, 500)
    w.entry(old, "debit", 5, "2025-12-10")     # not counted: it doesn't set the first month
    w.entry(php, "credit", 100, "2026-01-10")
    w.entry(old, "debit", 40, "2026-06-01")
    w.edit(old, currency="USD")
    w.close(old)
    w.entry(usd, "debit", 5, "2026-06-01")
    liquidity = blocked(CHANGED) if kind == "credit" else blocked(CLOSED, CHANGED)
    assert w.reply()["compared_day"] == JAN_31
    assert w.rows() == {"PHP": (figure(1_100.0, 1_100.0), figure(1_100.0, 1_100.0)),
                        "USD": (liquidity, blocked(CLOSED, CHANGED))}


def test_closed_with_leftover_and_a_changed_currency_before_the_compared_day(w):
    php, old = w.account("checking", 1_000), w.account("credit", -500)
    usd = w.account("checking", 80, "USD")
    w.entry(php, "credit", 100, "2026-01-10")
    w.entry(old, "debit", 40, "2026-01-31")
    w.edit(old, currency="USD")
    w.close(old)
    w.entry(usd, "debit", 5, "2026-06-01")
    assert w.rows()["USD"] == (figure(75.0, 80.0), figure(75.0, 80.0))


@pytest.mark.parametrize("side", ["received", "sent"])
def test_currency_changed_after_same_currency_transfer(w, side):
    php, other = w.account("checking", 1_000), w.account("checking", 500)
    w.entry(php, "credit", 100, "2026-01-10")
    source, to = (php, other) if side == "received" else (other, php)
    w.move(source, to, 60, "2026-06-01")
    w.edit(other, currency="USD")
    was, now = (1_100.0, 1_040.0) if side == "received" else (1_100.0, 1_160.0)
    # Pesos keep their own side of the move; the changed account has no comparison.
    assert w.rows() == {"PHP": (figure(now, was), figure(now, was)),
                        "USD": (blocked(CHANGED), blocked(CHANGED))}


@pytest.mark.parametrize("later", [True, False])
def test_currency_changed_after_cross_currency_receipt(w, later):
    php, usd = w.account("checking", 10_000), w.account("checking", 100, "USD")
    w.entry(php, "credit", 100, "2026-01-10")
    w.move(php, usd, 580, "2026-06-01" if later else "2026-01-31", received_amount=10)
    w.edit(usd, currency="PHP")
    # 10,000 + 100 - 580 = 9,520 pesos and the 110 now called pesos.
    php_row = blocked(CHANGED) if later else figure(9_630.0, 9_630.0)
    assert w.rows() == {"PHP": (php_row, php_row)}
    # A later entry in its new currency is a side in the window as well.
    w.entry(usd, "debit", 10, "2026-07-01")
    assert w.rows() == {"PHP": (blocked(CHANGED), blocked(CHANGED))}


def test_transfer_between_currencies_is_compared(w):
    php, usd = w.account("checking", 10_000), w.account("checking", 100, "USD")
    w.entry(php, "credit", 100, "2026-01-10")
    w.move(php, usd, 580, "2026-06-01", fee=20, received_amount=9.75)
    w.move(usd, php, 5, "2026-07-01", fee=1, received_amount=285.5)
    reply = {r["currency"]: r for r in w.reply()["by_currency"]}
    # Pesos: - 600 + 285.50 = - 314.50. Dollars: + 9.75 - 6 = + 3.75.
    for name in ("liquidity", "net_worth"):
        assert reply["PHP"][name] == figure(9_785.5, 10_100.0)
        assert reply["PHP"][name]["change"] == -314.5
        assert reply["USD"][name] == figure(103.75, 100.0)
        assert reply["USD"][name]["change"] == 3.75


# --- AC9: which accounts ----------------------------------------------------------------------

@pytest.mark.parametrize("role", ["admin", "editor", "viewer"])
def test_shared_roles_count(w, role):
    owner = w.people("Ola", "Owner")
    opened, closed = (w.account("checking", 1_000, who=owner), w.account("savings", 300, who=owner))
    left = w.account("checking", 0, who=owner)
    for account in (opened, closed, left):
        sw_share(w.db, account, w.me["id"], role, owner["id"])
    w.entry(opened, "credit", 100, "2026-01-10", who=owner)
    w.move(closed, opened, 300, "2026-06-01", who=owner)
    w.entry(opened, "debit", 50, "2026-07-01", who=owner)
    w.close(closed, who=owner)
    both = (figure(1_350.0, 1_400.0),) * 2
    assert w.rows() == w.rows(owner) == {"PHP": both}
    w.entry(left, "credit", 5, "2026-07-01", who=owner)
    w.close(left, who=owner)
    assert w.rows() == w.rows(owner) == {"PHP": (blocked(CLOSED), blocked(CLOSED))}


def test_tag_viewer_accounts_left_out_and_counted(w):
    owner = w.people("Ola", "Owner")
    tag = hh_household(w.db, owner)
    hh_tag_share(w.db, owner, w.me)
    tagged = {"who": owner, "tag_ids": [tag]}
    only_tag = w.account("checking", 1_000, **tagged)
    w.account("credit", -200, **tagged)
    both = w.account("savings", 400, **tagged)
    sw_share(w.db, both, w.me["id"], "viewer", owner["id"])
    closed_zero, closed_left = w.account("checking", 0, **tagged), w.account("cash", 60, **tagged)
    w.entry(closed_left, "debit", 10, "2026-06-01", who=owner)
    w.close(closed_zero, who=owner)
    w.close(closed_left, who=owner)
    w.entry(only_tag, "credit", 7, "2025-06-01", who=owner)   # not the first counted entry
    w.entry(both, "credit", 100, "2026-01-10", who=owner)
    w.move(only_tag, both, 25, "2026-06-01", who=owner)
    w.entry(w.account("checking", 10), "debit", 1, "2026-06-01")
    reply = w.reply()
    assert reply["compared_day"] == JAN_31
    # Mine 9 now, 10 then; the one held both ways 525 now, 500 then.
    assert reply["by_currency"] == [{"currency": "PHP", "liquidity": figure(534.0, 510.0),
                                     "net_worth": figure(534.0, 510.0)}]
    assert reply["left_out"] == 2  # the bank account and the card, not the closed ones
    # Today's headline has them: 534 + 982, and the card's 200 of debt.
    assert reply["headline"] == [{"currency": "PHP", "total": 1_316.0, "liquidity": 1_516.0}]


# --- AC10: hidden details ---------------------------------------------------------------------

def test_hidden_details_change_nothing(w):
    owner = w.people("Ola", "Owner")
    hidden, shared = w.account("checking", 5_000, who=owner), w.account("checking", 800, who=owner)
    dollars = w.account("checking", 100, "USD", who=owner)
    sw_share(w.db, shared, w.me["id"], "viewer", owner["id"])
    category = sw_post(w.client, owner, "/categories/", {"name": "Gifts", "kind": "expense"})["id"]
    second = sw_post(w.client, owner, "/categories/", {"name": "Trips", "kind": "expense"})["id"]
    w.entry(shared, "credit", 100, "2026-01-10", who=owner)
    rows = [w.move(hidden, shared, 200, "2026-06-01", who=owner),
            w.move(shared, hidden, 50, "2026-06-02", fee=5, who=owner),
            w.move(shared, dollars, 58, "2026-06-03", received_amount=1, who=owner),
            w.move(dollars, shared, 2, "2026-06-04", received_amount=110, who=owner),
            w.entry(shared, "debit", 30, "2026-06-05", who=owner, category_id=category)]
    before = w.reply()
    # 900 on 31 Jan; + 200 - 55 - 58 + 110 - 30.
    assert before["by_currency"][0]["liquidity"] == figure(1_067.0, 900.0)
    for change in (
            "UPDATE accounts SET name = 'Renamed' WHERE id IN (:h, :d)",
            "UPDATE accounts SET currency = 'EUR' WHERE id IN (:h, :d)",
            "UPDATE accounts SET account_type = 'credit', balance = 1 WHERE id IN (:h, :d)",
            "UPDATE accounts SET is_active = false WHERE id IN (:h, :d)",
            "UPDATE transactions SET category_id = :c, description = 'Other' WHERE id = ANY(:t)",
            "UPDATE categories SET name = 'Hidden' WHERE id = :c",
            "UPDATE transactions SET transfer_from_account_id = :d, account_id = :d "
            "WHERE transfer_from_account_id = :h",
            "UPDATE transactions SET transfer_to_account_id = :d WHERE transfer_to_account_id = :h"):
        done = w.db.execute(text(change), {k: v for k, v in {
            "h": hidden, "d": dollars, "c": second, "t": rows}.items() if f":{k}" in change})
        assert done.rowcount, change
        w.db.commit()
        assert w.reply() == before, change


# --- AC11: one moment, one set of accounts, the headline --------------------------------------

def test_write_between_reads(w):
    """A write committed after any of the request's reads changes nothing in its reply."""
    from app.core.database import engine

    bank = w.account("checking", 1_000)
    w.entry(bank, "credit", 100, "2026-01-10")
    w.entry(bank, "debit", 30, "2026-06-01")

    def write():
        """25 more spent in the window and 10 before it, a new account, a new default."""
        with engine.begin() as c:
            for amount, day in ((25, "2026-07-01"), (10, "2025-12-01")):
                c.execute(text(
                    "INSERT INTO transactions (user_id, account_id, amount, currency, "
                    "transaction_type, is_posted, transfer_fee, transaction_date) VALUES "
                    "(:u, :a, :m, 'PHP', 'debit', true, 0, :d)"),
                    {"u": w.me["id"], "a": bank, "m": amount, "d": day})
            c.execute(text("UPDATE accounts SET balance = balance - 35 WHERE id = :a"), {"a": bank})
            c.execute(text(
                "INSERT INTO accounts (user_id, name, account_type, balance, currency, is_active, "
                "created_at) VALUES (:u, 'New', 'cash', 5, 'PHP', true, now())"), {"u": w.me["id"]})

    def reply_with_write_after(n):
        """The reply with ``write`` run after the ``n``-th statement of the snapshot, and
        how many statements the snapshot had."""
        state = {"seen": None, "busy": False}

        def on_statement(conn, cursor, statement, parameters, context, executemany):
            if state["busy"]:
                return
            if "ISOLATION LEVEL REPEATABLE READ" in statement:
                state["seen"] = 0
            elif state["seen"] is not None:
                state["seen"] += 1
                if state["seen"] == n:
                    state["busy"] = True
                    write()
                    state["busy"] = False

        event.listen(engine, "after_cursor_execute", on_statement)
        try:
            return w.reply(), state["seen"]
        finally:
            event.remove(engine, "after_cursor_execute", on_statement)

    before, count = reply_with_write_after(None)
    assert before["by_currency"][0]["liquidity"] == figure(1_070.0, 1_100.0)
    assert count >= 3
    for n in range(1, count + 1):
        during, _ = reply_with_write_after(n)
        assert during == before, n
        after = w.reply()
        assert after != before, n
        before = after


def test_now_and_then_same_accounts(w):
    owner = w.people("Ola", "Owner")
    tag = hh_household(w.db, owner)
    hh_tag_share(w.db, owner, w.me)
    w.account("checking", 10_000, who=owner, tag_ids=[tag])
    bank, old = w.account("checking", 1_000), w.account("savings", 50)
    w.account("credit", -80)
    w.account("cash", 20, opened=NOW)
    w.entry(bank, "credit", 100, "2026-01-10")
    w.move(old, bank, 50, "2026-06-01")
    w.close(old)
    reply = w.reply()
    # No entry changed the group's worth, so any account on one date only would show.
    assert reply["by_currency"] == [{"currency": "PHP", "liquidity": figure(1_170.0, 1_170.0),
                                     "net_worth": figure(1_090.0, 1_090.0)}]
    assert reply["headline"] == [{"currency": "PHP", "total": 11_090.0, "liquidity": 11_170.0}]
    assert (reply["opened_later"], reply["left_out"]) == (1, 1)


def test_reply_carries_its_headline(w, sw_people):
    def check(who, currencies):
        rows = w.get("/dashboard/snapshot", who)["balances"]["by_currency"]
        assert [r["currency"] for r in rows] == currencies
        assert w.reply(who)["headline"] == [
            {k: r[k] for k in ("currency", "total", "liquidity")} for r in rows]

    check(w.me, ["PHP"])                 # no account: the default currency's zeros
    owner = sw_people("Ola", "Owner")
    tag = hh_household(w.db, owner)
    hh_tag_share(w.db, owner, w.me)
    w.account("checking", 1_000.1, who=owner, tag_ids=[tag], is_spending_wallet=True)
    w.account("credit", -99.99, "JPY", who=owner, tag_ids=[tag])
    w.account("checking", 0.2)
    w.account("e_wallet", 12.34, "USD", is_spending_wallet=True)
    w.close(w.account("checking", 500))
    check(w.me, ["PHP", "JPY", "USD"])   # and with no history
    w.entry(w.account("checking", 70, "USD"), "debit", 0.07, "2026-01-10")
    check(w.me, ["PHP", "JPY", "USD"])
    assert w.reply()["headline"] == [
        {"currency": "PHP", "total": 1_000.3, "liquidity": 1_000.3},
        {"currency": "JPY", "total": -99.99, "liquidity": 0.0},
        {"currency": "USD", "total": 82.27, "liquidity": 82.27}]


def test_comparison_response_is_described(w):
    from app.main import app

    spec = app.openapi()
    get = spec["paths"][f"{API}/dashboard/comparison"]["get"]
    assert get["description"]
    schemas = spec["components"]["schemas"]
    name = get["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].split("/")[-1]
    seen, todo = {}, [name]
    while todo:
        name = todo.pop()
        schema = seen[name] = schemas[name]
        assert schema["description"], name
        for field, prop in schema["properties"].items():
            assert prop.get("description"), (name, field)
            ref = prop.get("$ref") or prop.get("items", {}).get("$ref") or next(
                (p["$ref"] for p in prop.get("allOf", []) if "$ref" in p), None)
            if ref and ref.split("/")[-1] not in seen:
                todo.append(ref.split("/")[-1])
    assert len(seen) == 4
    # Every key of a real reply is a described one.
    w.entry(w.account("checking", 5), "credit", 1, "2026-01-10")
    reply = w.reply()
    assert set(reply) == set(seen[get["responses"]["200"]["content"]["application/json"][
        "schema"]["$ref"].split("/")[-1]]["properties"])


def test_comparison_requires_active_user(w):
    w.entry(w.account("checking", 1_234.56), "credit", 1, "2026-01-10")

    def both(headers):
        replies = [w.client.get(f"{API}/dashboard/{name}", headers=headers)
                   for name in ("snapshot", "comparison")]
        assert replies[0].status_code == replies[1].status_code
        assert replies[0].json() == replies[1].json()
        assert set(replies[1].json()) == {"detail"} and "1235.56" not in replies[1].text
        return replies[1].status_code

    assert both({}) in (401, 403)
    assert both({"Authorization": "Bearer not-a-token"}) == 401
    w.db.execute(text("UPDATE users SET is_active = false WHERE id = :i"), {"i": w.me["id"]})
    w.db.commit()
    assert both(w.me["headers"]) == 400


# --- AC12: nothing to compare -----------------------------------------------------------------

def test_no_history(w):
    empty = {"today": "2026-11-15", "compared_day": None, "status": "no_history",
             "by_currency": [], "opened_later": None, "left_out": 0}

    def zero(total):
        return [{"currency": "PHP", "total": total, "liquidity": total}]

    assert w.reply() == {**empty, "headline": zero(0.0)}                     # no account
    bank = w.account("checking", 1_000)
    assert w.reply() == {**empty, "headline": zero(1_000.0)}                 # no entry
    w.entry(bank, "debit", 10, "2026-01-10", posted=False)
    assert w.reply() == {**empty, "headline": zero(1_000.0)}                 # unposted
    w.entry(bank, "debit", 10, "2026-11-16")
    assert w.reply() == {**empty, "headline": zero(990.0)}                   # after today
    owner = w.people("Ola", "Owner")
    tag = hh_household(w.db, owner)
    hh_tag_share(w.db, owner, w.me)
    w.entry(w.account("checking", 100, who=owner, tag_ids=[tag]), "debit", 40, "2026-01-10",
            who=owner)
    assert w.reply() == {**empty, "left_out": 1, "headline": zero(1_050.0)}  # left-out account
    old = w.account("checking", 30)
    w.entry(old, "debit", 5, "2026-01-10")
    w.close(old)
    assert w.reply() == {**empty, "left_out": 1, "headline": zero(1_050.0)}  # closed, not counted
