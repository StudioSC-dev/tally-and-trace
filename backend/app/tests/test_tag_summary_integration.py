"""``GET /tags/{id}/summary`` (STU-904): totals, conversion, period, breakdowns,
the row set and visibility.

Everything goes through the HTTP layer on throwaway users (``sw_people``). Each
test that converts installs its own explicit rate store (``_rates``) and puts the
fixture store back in a ``finally``; none relies on the default ``FX_STORE``.
A rate is ``per_usd[quote] / per_usd[base]`` (``services/fx.py``).

Records are tagged before a tag gets past dates: a temporary tag whose end date
has passed is archived, and an archived tag can't be put on a record (STU-903).
"""
from contextlib import contextmanager
from datetime import timedelta
from decimal import Decimal

from app.tests.conftest import (
    API, FX_REF, PRIVATE, FxNoNetwork, fx_clock, fx_rates, hh_household, hh_tag_share,
    sw_leaks, sw_post, sw_share,
)

UNKNOWN_TAG = 2_000_000_000
NOT_FOUND = {"detail": "Tag not found"}


# --- helpers ----------------------------------------------------------------------------------

def _store(per_usd, stale=()):
    """A rate store: ``{CUR: per_usd}``, fetched an hour before FX_REF, or 25 hours
    before (stale) for the currencies in ``stale``."""
    from app.services.fx import MemoryRateStore, StoredRate

    rows = []
    for currency, value in per_usd.items():
        fetched = FX_REF - (timedelta(hours=25) if currency in stale else timedelta(hours=1))
        rows.append(StoredRate(currency, Decimal(value), fetched.date(), fetched, "test"))
    return MemoryRateStore(rows)


# USD 1, PHP 58, TWD 32: TWD -> PHP = 58 / 32 = 1.812500.
TOTALS = {"USD": "1", "PHP": "58", "TWD": "32"}


@contextmanager
def _rates(store):
    from app.main import app
    from app.services import fx

    app.dependency_overrides[fx.get_fx] = lambda: fx.FxRates(
        store, provider=FxNoNetwork(), clock=fx_clock, on_stale=lambda: None)
    try:
        yield
    finally:
        app.dependency_overrides[fx.get_fx] = fx_rates


def _default(db, who, currency):
    from app.models.user import CurrencyType, User

    db.get(User, who["id"]).default_currency = CurrencyType(currency)
    db.commit()


def _account(client, who, name, currency="PHP", account_type="checking", **extra):
    return sw_post(client, who, "/accounts/", {
        "name": name, "account_type": account_type, "currency": currency,
        "balance": 100_000 if account_type == "checking" else 0, **extra})["id"]


def _card(client, who, name, payer):
    return _account(client, who, name, account_type="credit", billing_cycle_start=15,
                    days_until_due_date=21, payment_account_id=payer, credit_limit=500_000)


def _tag(client, who, name, **extra):
    return sw_post(client, who, "/tags/", {"name": name, **extra})["id"]


def _date_tag(client, who, tag_id, starts_on=None, ends_on=None):
    r = client.put(f"{API}/tags/{tag_id}", headers=who["headers"], json={
        "kind": "temporary", "starts_on": starts_on, "ends_on": ends_on})
    assert r.status_code == 200, r.text
    return r.json()


def _txn(client, who, account, amount, when, tags=(), kind="debit", posted=True, **extra):
    return sw_post(client, who, "/transactions/", {
        "account_id": account, "amount": amount, "transaction_type": kind,
        "transaction_date": when, "is_posted": posted, "description": f"T{amount}",
        "tag_ids": list(tags), **extra})["id"]


def _summary(client, who, tag_id, expect=200):
    r = client.get(f"{API}/tags/{tag_id}/summary", headers=who["headers"])
    assert r.status_code == expect, r.text
    return r.json()


def _listed(client, who, tag_id):
    """Every row of ``GET /transactions?tag=``, paged 10 at a time, in order."""
    rows, offset = [], 0
    while True:
        r = client.get(f"{API}/transactions/", headers=who["headers"],
                       params={"tag": tag_id, "limit": 10, "offset": offset})
        assert r.status_code == 200, r.text
        page = r.json()
        rows += page["items"]
        offset += 10
        if not page["has_more"]:
            return rows


def _included(rows):
    return [r for r in rows if r["is_posted"] and r["transaction_type"] != "transfer"]


def D(value):
    return Decimal(value)


def _money(body, *keys):
    return tuple(D(body[k]) for k in keys)


# --- AC1 --------------------------------------------------------------------------------------

def test_tag_summary_totals(sw_client, sw_db, sw_people):
    client = sw_client
    a = sw_people("Tia", "Totals")
    _default(sw_db, a, "PHP")
    bank = _account(client, a, "PHP bank")
    card = _card(client, a, "PHP card", bank)
    cash = _account(client, a, "TWD cash", "TWD")
    usd = _account(client, a, "USD bank", "USD")
    trip = _tag(client, a, "Taipei trip", kind="temporary")
    t = [trip]

    # PHP card charged for TWD purchases: TWD face, PHP as charged (different numbers).
    _txn(client, a, card, 1000, "2026-12-02T04:00:00", t, original_amount=540,
         original_currency="TWD")
    _txn(client, a, card, 250.50, "2026-12-03T04:00:00", t, original_amount=135,
         original_currency="TWD")
    # TWD cash: converted at the stored TWD -> PHP rate, 1.8125.
    _txn(client, a, cash, 320, "2026-12-04T04:00:00", t)   # 580.00
    _txn(client, a, cash, 33, "2026-12-05T04:00:00", t)    # 59.8125 -> 59.81
    # A PHP 100 debit with a PHP 5 fee and no original: 105 to both totals.
    fee_row = _txn(client, a, bank, 100, "2026-12-06T04:00:00", t, transfer_fee=5)
    # Credits: PHP 2,000, and USD 10 on a USD account (10 x 58 = 580.00).
    _txn(client, a, bank, 2000, "2026-12-07T04:00:00", t, kind="credit")
    _txn(client, a, usd, 10, "2026-12-07T05:00:00", t, kind="credit")
    # Left out: one transfer, one unposted debit.
    _txn(client, a, bank, 500, "2026-12-08T04:00:00", t, kind="transfer",
         transfer_from_account_id=bank, transfer_to_account_id=card)
    _txn(client, a, bank, 999, "2026-12-08T05:00:00", t, posted=False)
    tag_body = _date_tag(client, a, trip, "2026-12-01", "2026-12-10")

    with _rates(_store(TOTALS)):
        r = client.get(f"{API}/tags/{trip}/summary", headers=a["headers"])
    assert r.status_code == 200, r.text
    body = r.json()

    # Spent = 1,000 + 250.50 + 580.00 + 59.81 + 105 = 1,995.31.
    assert body["currency"] == "PHP"
    assert _money(body, "spent", "money_in") == (D("1995.31"), D("2580.00"))
    assert body["by_currency"] == [{"currency": "PHP", "spent": "105.00"},
                                   {"currency": "TWD", "spent": "1028.00"}]
    assert '"spent":"105.00"' in r.text  # a fixed-point JSON string, not a float
    assert (body["transaction_count"], body["transfer_count"], body["unposted_count"],
            body["unconverted_count"], body["rate_stale"]) == (7, 1, 1, 0, False)
    assert body["period"] == {"starts_on": "2026-12-01", "ends_on": "2026-12-10", "days": 10}
    assert D(body["per_day"]) == D("199.53")  # 1,995.31 / 10, half up
    # The tag block is the tag as GET /tags/{id} shows it.
    assert body["tag"] == tag_body == client.get(
        f"{API}/tags/{trip}", headers=a["headers"]).json()
    assert body["tag"]["kind"] == "temporary"
    # Rows: the included ones only, each with its label.
    assert len(body["items"]) == len(body["row_labels"]) == 7
    assert [lbl["id"] for lbl in body["row_labels"]] == [i["id"] for i in body["items"]]
    (fee_label,) = [lbl for lbl in body["row_labels"] if lbl["id"] == fee_row]
    assert fee_label == {"id": fee_row, "account": {"id": bank, "name": "PHP bank"},
                         "category_name": None}


# --- AC2 --------------------------------------------------------------------------------------

def test_tag_summary_conversion_edges(sw_client, sw_db, sw_people):
    client = sw_client
    a = sw_people("Cora", "Convert")
    _default(sw_db, a, "PHP")
    cash = _account(client, a, "TWD cash", "TWD")
    euro = _account(client, a, "Euro cash", "EUR")
    yen = _account(client, a, "Yen cash", "JPY")

    # A historical debit converts at the latest (only) stored pair rate: 32 x 1.8125.
    old = _tag(client, a, "Old trip")
    _txn(client, a, cash, 32, "2025-01-15T04:00:00", [old])
    with _rates(_store(TOTALS)):
        body = _summary(client, a, old)
    assert (D(body["spent"]), body["rate_stale"]) == (D("58.00"), False)
    # The same rate a day and an hour old: stale.
    with _rates(_store(TOTALS, stale={"TWD"})):
        body = _summary(client, a, old)
    assert (D(body["spent"]), body["rate_stale"], body["unconverted_count"]) == (
        D("58.00"), True, 0)

    # One missing-rate (EUR) debit: unconverted, still in face Spent.
    missing = _tag(client, a, "Euro debit")
    _txn(client, a, euro, 40, "2026-12-02T04:00:00", [missing])
    with _rates(_store(TOTALS)):
        body = _summary(client, a, missing)
    assert body["unconverted_count"] == 1
    assert body["transaction_count"] == 1
    assert D(body["spent"]) == D("0.00")
    assert body["by_currency"] == [{"currency": "EUR", "spent": "40.00"}]
    assert body["by_category"] == [] and body["by_account"] == []

    # A missing-rate debit and credit: 2 unconverted, out of both totals; only the
    # debit is in face Spent.
    both = _tag(client, a, "Euro both")
    _txn(client, a, euro, 40, "2026-12-02T04:00:00", [both])
    _txn(client, a, euro, 15, "2026-12-03T04:00:00", [both], kind="credit")
    with _rates(_store(TOTALS)):
        body = _summary(client, a, both)
    assert body["unconverted_count"] == 2
    assert _money(body, "spent", "money_in") == (D("0.00"), D("0.00"))
    assert body["by_currency"] == [{"currency": "EUR", "spent": "40.00"}]

    # Two JPY 0.01 debits at JPY -> PHP 0.50: 0.005 each, rounded per transaction.
    cents = _tag(client, a, "Yen cents")
    _txn(client, a, yen, 0.01, "2026-12-02T04:00:00", [cents])
    _txn(client, a, yen, 0.01, "2026-12-03T04:00:00", [cents])
    with _rates(_store({"USD": "1", "PHP": "58", "JPY": "116"})):
        body = _summary(client, a, cents)
    assert D(body["spent"]) == D("0.02")
    assert body["by_currency"] == [{"currency": "JPY", "spent": "0.02"}]

    # USD default: a PHP 100 debit, then its account changes to USD. The row stays
    # PHP (face PHP 100) and converts at PHP -> USD 50 -> 1 = 0.02: USD 2.00.
    from app.models.transaction import Transaction
    from app.models.user import CurrencyType

    u = sw_people("Usha", "Dollar")
    _default(sw_db, u, "USD")
    acct = _account(client, u, "Peso then dollar", "PHP")
    moved = _tag(client, u, "Moved")
    row = _txn(client, u, acct, 100, "2026-12-02T04:00:00", [moved])
    r = client.put(f"{API}/accounts/{acct}", headers=u["headers"], json={"currency": "USD"})
    assert r.status_code == 200, r.text
    assert r.json()["currency"] == "USD"
    sw_db.expire_all()
    assert sw_db.get(Transaction, row).currency == CurrencyType.PHP
    with _rates(_store({"USD": "1", "PHP": "50"})):
        body = _summary(client, u, moved)
    assert body["currency"] == "USD"
    assert body["by_currency"] == [{"currency": "PHP", "spent": "100.00"}]
    assert D(body["spent"]) == D("2.00")
    assert body["unconverted_count"] == 0


# --- AC3 --------------------------------------------------------------------------------------

def test_tag_summary_period(sw_client, sw_db, sw_people):
    client = sw_client
    a = sw_people("Pia", "Period")
    _default(sw_db, a, "PHP")
    bank = _account(client, a, "PHP bank")

    def tagged(name, *rows):
        tag_id = _tag(client, a, name, kind="temporary")
        for amount, when in rows:
            _txn(client, a, bank, amount, when, [tag_id])
        return tag_id

    def check(tag_id, period, per_day, spent):
        body = _summary(client, a, tag_id)
        assert body["period"] == period, body["period"]
        assert body["per_day"] == per_day
        assert D(body["spent"]) == D(spent)
        return body

    # Both dates: the tag's period; a row before it still counts.
    both = tagged("Both", (100, "2026-11-25T04:00:00"), (200, "2026-12-05T04:00:00"))
    _date_tag(client, a, both, "2026-12-01", "2026-12-10")
    body = check(both, {"starts_on": "2026-12-01", "ends_on": "2026-12-10", "days": 10},
                 "30.00", "300.00")
    assert body["transaction_count"] == 2

    # A one-day period.
    one = tagged("One day", (100, "2026-12-05T04:00:00"))
    _date_tag(client, a, one, "2026-12-05", "2026-12-05")
    check(one, {"starts_on": "2026-12-05", "ends_on": "2026-12-05", "days": 1},
          "100.00", "100.00")

    # End only: first included day to ends_on (8 days; 150 / 8 = 18.75).
    end = tagged("End only", (50, "2026-12-06T04:00:00"), (100, "2026-12-03T04:00:00"))
    _date_tag(client, a, end, None, "2026-12-10")
    check(end, {"starts_on": "2026-12-03", "ends_on": "2026-12-10", "days": 8},
          "18.75", "150.00")

    # End only, every row after ends_on: no period, no per day; the rows still count.
    late = tagged("Late", (100, "2026-12-05T04:00:00"))
    _date_tag(client, a, late, None, "2026-12-01")
    body = check(late, None, None, "100.00")
    assert body["transaction_count"] == 1

    # No dates: first to last Manila day. 15:59Z is 23:59 on 13 Dec in Manila,
    # 16:00Z is 00:00 on 14 Dec: two days, 100 per day.
    plain = _tag(client, a, "No dates")
    _txn(client, a, bank, 100, "2026-12-13T15:59:00Z", [plain])
    _txn(client, a, bank, 100, "2026-12-13T16:00:00Z", [plain])
    check(plain, {"starts_on": "2026-12-13", "ends_on": "2026-12-14", "days": 2},
          "100.00", "200.00")

    # No rows: no period and no per day, with or without dates.
    empty = _tag(client, a, "Empty")
    body = check(empty, None, None, "0.00")
    assert (body["transaction_count"], body["items"], body["row_labels"]) == (0, [], [])
    assert body["by_currency"] == body["by_category"] == body["by_account"] == []
    empty_dated = tagged("Empty dated")
    _date_tag(client, a, empty_dated, "2026-12-01", "2026-12-10")
    check(empty_dated, None, None, "0.00")


# --- AC4 --------------------------------------------------------------------------------------

def test_tag_summary_breakdowns(sw_client, sw_db, sw_people):
    client = sw_client
    a = sw_people("Bree", "Breakdown")
    _default(sw_db, a, "PHP")
    acct_a = _account(client, a, "Account A")
    acct_b = _account(client, a, "Account B")
    euro = _account(client, a, "Euro cash", "EUR")
    food = sw_post(client, a, "/categories/", {"name": "Food"})["id"]
    transport = sw_post(client, a, "/categories/", {"name": "Transport"})["id"]
    tag_id = _tag(client, a, "Breakdown")
    t = [tag_id]

    _txn(client, a, acct_a, 40, "2026-12-02T04:00:00", t, category_id=food)
    _txn(client, a, acct_a, 15, "2026-12-03T04:00:00", t)
    _txn(client, a, acct_b, 25, "2026-12-04T04:00:00", t, category_id=transport)

    expected_categories = [
        {"name": "Food", "uncategorized": False, "spent": "40.00"},
        {"name": "Transport", "uncategorized": False, "spent": "25.00"},
        {"name": "Uncategorized", "uncategorized": True, "spent": "15.00"},
    ]
    expected_accounts = [
        {"account_id": acct_a, "name": "Account A", "spent": "55.00"},
        {"account_id": acct_b, "name": "Account B", "spent": "25.00"},
    ]
    with _rates(_store(TOTALS)):
        body = _summary(client, a, tag_id)
    assert body["by_category"] == expected_categories
    assert body["by_account"] == expected_accounts
    spent = D(body["spent"])
    assert spent == D("80.00")
    assert sum(D(c["spent"]) for c in body["by_category"]) == spent
    assert sum(D(c["spent"]) for c in body["by_account"]) == spent

    # A posted credit and a missing-rate debit leave both breakdowns unchanged.
    _txn(client, a, acct_a, 500, "2026-12-05T04:00:00", t, kind="credit", category_id=food)
    _txn(client, a, euro, 9, "2026-12-06T04:00:00", t, category_id=food)
    with _rates(_store(TOTALS)):
        body = _summary(client, a, tag_id)
    assert body["by_category"] == expected_categories
    assert body["by_account"] == expected_accounts
    assert (D(body["spent"]), D(body["money_in"]), body["unconverted_count"]) == (
        D("80.00"), D("500.00"), 1)


# --- AC5 --------------------------------------------------------------------------------------

def test_tag_summary_matches_filter(sw_client, sw_db, sw_people):
    from app.models.account_share import AccountShare

    client = sw_client
    c = sw_people("Cleo", "Caller")
    o = sw_people("Otto", "Owner")
    _default(sw_db, c, "PHP")
    tag_id = _tag(client, c, "Filter set")
    t = [tag_id]
    bank = _account(client, c, "Caller bank")
    home = _account(client, c, "Caller home", tag_ids=t)   # tagged through the account
    o_bank = _account(client, o, "Owner bank")
    share = sw_share(sw_db, o_bank, c["id"], "editor", o["id"])

    # More than a page of explicit matches, two of them at the same instant.
    for day in range(1, 13):
        _txn(client, c, bank, 10 * day, f"2026-11-{day:02d}T04:00:00", t)
    tie_first = _txn(client, c, bank, 7, "2026-11-20T04:00:00", t)
    tie_second = _txn(client, c, bank, 8, "2026-11-20T04:00:00", t)
    # Through the account only, and both ways (counted once).
    _txn(client, c, home, 30, "2026-11-21T04:00:00")
    both_ways = _txn(client, c, home, 40, "2026-11-22T04:00:00", t)
    _txn(client, c, bank, 300, "2026-11-23T04:00:00", t, kind="credit")
    # Left out: a posted transfer into the tagged account, an unposted transfer,
    # an unposted debit.
    _txn(client, c, bank, 50, "2026-11-24T04:00:00", kind="transfer",
         transfer_from_account_id=bank, transfer_to_account_id=home)
    _txn(client, c, bank, 60, "2026-11-25T04:00:00", t, kind="transfer", posted=False,
         transfer_from_account_id=bank, transfer_to_account_id=home)
    _txn(client, c, bank, 70, "2026-11-26T04:00:00", t, posted=False)
    # Another owner's debit the caller tags as an editor on that account.
    foreign = _txn(client, o, o_bank, 90, "2026-11-27T04:00:00")
    r = client.put(f"{API}/transactions/{foreign}", headers=c["headers"], json={"tag_ids": t})
    assert r.status_code == 200, r.text

    listed = _listed(client, c, tag_id)
    body = _summary(client, c, tag_id)
    ids = [i["id"] for i in body["items"]]
    assert len(listed) > 10
    assert body["items"] == _included(listed)  # the list's rows, in its order
    assert foreign in ids                      # positive control: readable while shared
    assert ids.count(both_ways) == 1
    assert ids.index(tie_second) == ids.index(tie_first) - 1  # same date: id descending
    assert body["transaction_count"] == len(set(ids)) == len(ids) == 18
    assert (body["transfer_count"], body["unposted_count"]) == (2, 2)
    # 10 + 20 + ... + 120 = 780, + 7 + 8 + 30 + 40 + 90 = 955.
    assert _money(body, "spent", "money_in") == (D("955.00"), D("300.00"))

    # One more matching unposted transfer: both counts up by one, nothing else changes.
    _txn(client, c, home, 80, "2026-11-28T04:00:00", kind="transfer", posted=False,
         transfer_from_account_id=home, transfer_to_account_id=bank)
    after = _summary(client, c, tag_id)
    assert (after["transfer_count"], after["unposted_count"]) == (3, 3)
    for key in ("transaction_count", "spent", "money_in", "by_currency", "by_category",
                "by_account", "items", "row_labels"):
        assert after[key] == body[key], key

    # The share goes: the foreign row is unreadable, so out of the rows and counts.
    sw_db.query(AccountShare).filter(AccountShare.id == share).delete()
    sw_db.commit()
    gone = _summary(client, c, tag_id)
    gone_ids = [i["id"] for i in gone["items"]]
    assert foreign not in gone_ids
    assert foreign not in [lbl["id"] for lbl in gone["row_labels"]]
    assert gone["items"] == _included(_listed(client, c, tag_id))
    assert gone["transaction_count"] == 17
    assert D(gone["spent"]) == D("865.00")
    assert all(row["account_id"] != o_bank for row in gone["by_account"])


# --- AC6 --------------------------------------------------------------------------------------

def test_tag_summary_permissions(sw_client, sw_db, sw_people):
    client = sw_client
    a = sw_people("Ava", "Asker")
    s = sw_people("Stan", "Stranger")
    holder = sw_people("Hal", "Holder")
    _default(sw_db, a, "PHP")

    # Unknown, and another user's tag: the tag endpoint's own 404.
    assert _summary(client, a, UNKNOWN_TAG, expect=404) == NOT_FOUND
    theirs = _tag(client, s, "Theirs")
    assert _summary(client, a, theirs, expect=404) == NOT_FOUND
    assert client.get(f"{API}/tags/{theirs}", headers=a["headers"]).json() == NOT_FOUND

    # A Household tag shared with the caller (the sharer's tag id, not the share's).
    hh_tag_share(sw_db, a, holder)
    sharer_tag = hh_household(sw_db, a)
    a_bank = _account(client, a, "Ava bank")
    shared_row = _txn(client, a, a_bank, 120, "2026-12-02T04:00:00", [sharer_tag])
    r = client.get(f"{API}/transactions/", headers=holder["headers"],
                   params={"tag": sharer_tag})
    assert r.status_code == 200, r.text
    assert [i["id"] for i in r.json()["items"]] == [shared_row]  # positive control
    assert _summary(client, holder, sharer_tag, expect=404) == NOT_FOUND
    assert _summary(client, a, sharer_tag)["transaction_count"] == 1  # its owner: 200

    # An archived own tag has its summary like an active one.
    trip = _tag(client, a, "Archived trip", kind="temporary")
    _txn(client, a, a_bank, 45, "2026-12-03T04:00:00", [trip])
    r = client.post(f"{API}/tags/{trip}/archive", headers=a["headers"])
    assert r.status_code == 200, r.text
    body = _summary(client, a, trip)
    assert body["tag"]["archived"] is True
    assert body["tag"] == client.get(f"{API}/tags/{trip}", headers=a["headers"]).json()
    assert (body["transaction_count"], D(body["spent"])) == (1, D("45.00"))


def test_tag_summary_respects_transaction_redaction(sw_client, sw_db, sw_people):
    from app.models.account_share import AccountShare

    client = sw_client
    owner = sw_people("Ona", "Owner")
    b = sw_people("Ben", "Editor")
    _default(sw_db, b, "PHP")
    joint = _account(client, owner, "Joint account")
    share = sw_share(sw_db, joint, b["id"], "editor", owner["id"])
    snacks = sw_post(client, b, "/categories/", {"name": f"{PRIVATE} snacks"})["id"]
    tag_id = _tag(client, b, "Lost access")
    row = _txn(client, b, joint, 100, "2026-12-02T04:00:00", [tag_id], category_id=snacks,
               original_amount=31.37, original_currency="TWD")

    # Positive control: while shared, the full row's original, category and account count.
    body = _summary(client, b, tag_id)
    assert body["items"][0]["view"] == "full"
    assert body["by_currency"] == [{"currency": "TWD", "spent": "31.37"}]
    assert body["by_category"] == [
        {"name": f"{PRIVATE} snacks", "uncategorized": False, "spent": "100.00"}]
    assert body["by_account"] == [{"account_id": joint, "name": "Joint account",
                                   "spent": "100.00"}]

    sw_db.query(AccountShare).filter(AccountShare.id == share).delete()
    sw_db.commit()

    listed = _listed(client, b, tag_id)
    r = client.get(f"{API}/tags/{tag_id}/summary", headers=b["headers"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert listed[0]["view"] == "limited"
    assert body["items"] == listed                       # the limited Transactions row
    assert body["transaction_count"] == 1
    assert D(body["spent"]) == D("100.00")
    assert body["by_currency"] == [{"currency": "PHP", "spent": "100.00"}]
    assert body["by_category"] == [
        {"name": "Uncategorized", "uncategorized": True, "spent": "100.00"}]
    assert body["by_account"] == [{"account_id": None, "name": "Other account",
                                   "spent": "100.00"}]
    assert body["row_labels"] == [{"id": row, "account": {"id": None, "name": "Other account"},
                                   "category_name": None}]
    # Nothing hidden reaches the response: original amount and currency, the
    # category name, the account's id and name.
    assert sw_leaks(body, {"account": [joint]}) == []
    for hidden in ("TWD", "31.37", "Joint account", PRIVATE):
        assert hidden not in r.text, hidden
