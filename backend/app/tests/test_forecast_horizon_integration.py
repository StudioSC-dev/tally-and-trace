"""Named forecast periods on ``GET /forecast/timeline`` (STU-977).

``horizon`` (30d, 60d, 90d, 6m, eoy) names the window. 30d, 60d and 90d are the matching
``days`` window; 6m and eoy name their own last day, which counts. Every clock here is
fixed. Skips without a database.
"""
from calendar import monthrange
from datetime import date, datetime, timedelta

import pytest

from app.tests.conftest import API, sw_db_reachable, sw_post
from app.tests.fixtures.realistic import pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

HORIZONS = ("30d", "60d", "90d", "6m", "eoy")
# What a reply to ``horizon`` has that one to ``days`` does not.
NEW = {"ends_today", "grouping"}
NEW_PER_CURRENCY = {"groups", "daily_balances"}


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

@pytest.mark.parametrize("asked,horizon,grouping,bounds", [
    ("2026-12-22", "30d", "day", None),
    ("2026-12-02", "eoy", "day", None),  # 30 days
    ("2026-12-01", "eoy", "week", ("2026-12-06", "2026-12-28")),  # 31
    ("2026-12-22", "60d", "week", ("2026-12-27", "2027-02-15")),
    ("2026-12-22", "6m", "week", ("2026-12-27", "2027-06-21")),
    # Six months from 1 July is 1 January; from 30 June it is 30 December.
    ("2026-07-01", "eoy", "week", ("2026-07-05", "2026-12-28")),
    ("2026-06-30", "eoy", "month", ("2026-06-30", "2026-12-01")),
    ("2027-01-15", "eoy", "month", ("2027-01-31", "2027-12-01")),
])
def test_groups_add_up(sw_client, sw_people, monkeypatch, asked, horizon, grouping, bounds):
    first = _today(monkeypatch, asked)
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
        groups, days = row["groups"], [d["date"] for d in row["daily_balances"]]
        # Every day is in one group, in order: the first and last are cut to the window.
        inside = [(date.fromisoformat(g["start"]) + timedelta(days=n)).isoformat()
                  for g in groups
                  for n in range((date.fromisoformat(g["end"])
                                  - date.fromisoformat(g["start"])).days + 1)]
        assert inside == days
        starts = [date.fromisoformat(g["start"]) for g in groups[1:]]
        if grouping == "day":
            assert all(g["start"] == g["end"] for g in groups)
        else:
            assert (groups[0]["end"], groups[-1]["start"]) == bounds
            assert all(d.weekday() == 0 if grouping == "week" else d.day == 1 for d in starts)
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
    # A currency with nothing planned still has every day.
    alone = _get(sw_client, me, horizon="60d", account_id=dollars)["by_currency"]
    assert [r["currency"] for r in alone] == ["USD"] and len(alone[0]["daily_balances"]) == 60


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
