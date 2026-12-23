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
NEW = {"ends_today"}
NEW_PER_CURRENCY = set()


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
