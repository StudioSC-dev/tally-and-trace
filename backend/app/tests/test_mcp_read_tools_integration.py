"""The four other read tools at ``/mcp`` (STU-203, AC1 to AC8).

``get_summary``, ``upcoming_bills``, ``search_transactions`` and ``list_categories`` must
agree with the REST routes behind them for the same user, show nothing of another user's,
stay under 20,000 UTF-8 bytes as sent and say when they cut, and turn a route failure into a
tool error that hides the server's internals. Every token here is made up by the test.

The expected values are written in this file, independently of the tool code, from the
route's own answer for the same user. The clock is pinned to Friday 2026-11-20, 10:00 in
Manila.
"""
import copy
import json
from dataclasses import replace
from datetime import datetime, timedelta
from decimal import Decimal

import httpx
import pytest

from app.mcp_server import read_tools, signin
from app.tests import test_mcp_transport_integration as transport
from app.tests.conftest import API, PRIVATE, sw_db_reachable, sw_post, sw_share
from app.tests.fixtures.realistic import pin_clock
from app.tests.test_mcp_list_accounts_integration import LIMIT, _wire_result, amount, compact
from app.tests.test_mcp_transport_integration import bearer, call_tool, issue_token, rpc

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

mcp_client = transport.mcp_client
mcp_on = transport.mcp_on

NOW = datetime(2026, 11, 20, 2, 0)  # Manila 10:00, Friday 20 November 2026
FIVE = ["list_accounts", "get_summary", "upcoming_bills", "search_transactions", "list_categories"]
NEW_FOUR = FIVE[1:]
# The order upcoming_bills keeps rows in when the byte cap leaves some out (its description).
FILL_ORDER = ("missed", "card_statements_due", "payables", "upcoming_occurrences")
DESCRIPTION_SENTENCES = (
    "`payables` lists projected outflows. The `amount` is the projected cash outflow for full "
    "rows. For limited rows, it is the route's displayed face amount, which can differ from the "
    "cash outflow. `card_statements_due` shows recorded statement amounts. The four arrays "
    "overlap, so their figures cannot be added together.")
TX_BASE = {"id", "date", "description", "transaction_type", "amount", "currency", "is_posted"}
TX_KEYS = {"full": TX_BASE | {"account_id", "category_id"},
           "shared_full": TX_BASE | {"account_id", "category_name"},
           "limited": TX_BASE | {"category_name"}}


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    pin_clock(monkeypatch, NOW)


# ---- helpers ---------------------------------------------------------------------------------


def token_for(db, who, scopes="read"):
    return issue_token(db, who["id"], scopes)[0]


def call(client, token, name, arguments=None):
    """``(response, result)`` of one ``tools/call``."""
    r = call_tool(client, name=name, arguments=arguments or {}, headers=bearer(token))
    assert r.status_code == 200, r.text
    body = r.json()
    assert "error" not in body, body
    return r, body["result"]


def tool(client, token, name, arguments=None):
    """``(response, result, payload)`` of one successful call."""
    r, result = call(client, token, name, arguments)
    assert result.get("isError") is False, result
    (content,) = result["content"]
    assert content["type"] == "text"
    return r, result, json.loads(content["text"])


def failure(client, token, name, arguments=None):
    """``(response, text)`` of a call that must be a tool error."""
    r, result = call(client, token, name, arguments)
    assert result["isError"] is True, result
    (content,) = result["content"]
    assert content["type"] == "text"
    return r, content["text"]


def get(client, who, path, **params):
    r = client.get(f"{API}{path}", headers=who["headers"], params=params)
    assert r.status_code == 200, (path, r.status_code, r.text[:500])
    return r.json()


def put(client, who, path, body):
    r = client.put(f"{API}{path}", json=body, headers=who["headers"])
    assert r.status_code == 200, (path, r.status_code, r.text)
    return r.json()


def listed(client, who):
    """The tool names ``tools/list`` shows."""
    r = rpc(client, "tools/list", {}, headers=bearer(who))
    assert r.status_code == 200, r.text
    return r.json()["result"]["tools"]


def size(result) -> int:
    return len(compact(result).encode("utf-8"))


def set_default_currency(db, who, code):
    from app.models.user import CurrencyType, User

    db.query(User).filter(User.id == who["id"]).update({"default_currency": CurrencyType(code)})
    db.commit()


# The expected projections, from the route's own bodies.


def exp_summary(snapshot, default):
    balances, monthly = snapshot["balances"], snapshot["monthly_summary"]
    keys = ("monthly_income", "monthly_expenses", "moved_in", "moved_out", "monthly_disposable")
    return {
        "default_currency": default,
        "balances": {
            "total": amount(balances["total"], default),
            "by_currency": [{"currency": r["currency"], "total": amount(r["total"], r["currency"]),
                             "available_cash": amount(r["available_cash"], r["currency"])}
                            for r in balances["by_currency"]]},
        "available_cash": amount(snapshot["available_cash"], default),
        "monthly_summary": {
            "monthly_income": amount(monthly["monthly_income"], default),
            "monthly_expenses": amount(monthly["monthly_expenses"], default),
            "monthly_disposable": amount(monthly["monthly_disposable"], default),
            "by_currency": [{"currency": r["currency"], **{k: amount(r[k], r["currency"]) for k in keys}}
                            for r in monthly["by_currency"]]},
        "today": snapshot["today"],
        "currencies": snapshot["currencies"],
    }


def exp_bills(due):
    def row(name, value, currency, day, **ids):
        return {"name": name, "amount": amount(value, currency), "currency": currency,
                "due_date": day, **ids}

    payables = []
    for p in due["payables"]:
        if p.get("view") == "limited":
            payables.append(row(p["display_name"], p["face_amount"], p["currency"], p["date"]))
        elif p["source"] == "budget_entry":
            payables.append(row(p["name"], p["amount"], p["currency"], p["due_date"],
                                entry_id=p["source_id"], occurrence_date=p["occurrence_date"]))
        else:
            payables.append(row(p["name"], p["amount"], p["currency"], p["due_date"]))
    return {
        "payables": payables,
        "upcoming_occurrences": [
            row(o["name"], o["amount"], o["currency"], o["effective_date"],
                entry_id=o["entry_id"], occurrence_date=o["occurrence_date"])
            for o in due["upcoming_occurrences"]["items"]],
        "card_statements_due": [row(s["name"], s["clear_through"], s["currency"], s["due_date"])
                                for s in due["card_statements_due"]],
        "missed": [{"name": m["name"], "amount": None, "currency": None, "due_date": m["oldest_effective"],
                    "entry_id": m["entry_id"], "occurrence_date": m["oldest"]} for m in due["missed"]],
    }


def exp_tx(row):
    view = row["view"]
    limited = view == "limited"
    out = {"id": row["id"], "date": row["date"] if limited else row["transaction_date"],
           "description": row["display_description"] if limited else row["description"],
           "transaction_type": row["transaction_type"], "amount": amount(row["amount"], row["currency"]),
           "currency": row["currency"], "is_posted": row["is_posted"]}
    if view == "full":
        out.update(account_id=row["account_id"], category_id=row["category_id"])
    elif view == "shared_full":
        out.update(account_id=row["account_id"], category_name=row["category_name"])
    else:
        out.update(category_name=row["category_name"])
    return out


def exp_page(rest):
    return {"items": [exp_tx(r) for r in rest["items"]], "total": rest["total"],
            "has_more": rest["has_more"]}


def exp_categories(rows):
    return {"items": [{"id": c["id"], "name": c["name"], "kind": c["kind"], "is_expense": c["is_expense"]}
                      for c in rows]}


# ---- the shared household's data ---------------------------------------------------------------


def make_world(client, db, sw):
    """On the shared household: a USD joint account, a card with a closed statement and an
    unrecorded subscription charge in it, recurring bills (one moved to another day), a
    missed one (also moved), income, categories and transactions in all three views."""
    a, b, v = sw["a"], sw["b"], sw["v"]
    w = {"sw": sw}
    w["usd"] = sw_post(client, a, "/accounts/", {
        "name": "USD joint", "account_type": "checking", "currency": "USD", "balance": 450.1})["id"]
    sw_share(db, w["usd"], b["id"], "editor", a["id"])
    sw_share(db, w["usd"], v["id"], "viewer", a["id"])

    def entry(who, name, value, day, account, entry_type="expense", **extra):
        return sw_post(client, who, "/budget-entries/", {
            "name": name, "entry_type": entry_type, "amount": value, "cadence": "monthly",
            "next_occurrence": f"{day}T00:00:00", "account_id": account, **extra})["id"]

    w["rent"] = entry(a, "Rent", 450.1, "2026-11-27", sw["joint"])
    w["hosting"] = entry(a, "Hosting", 450, "2026-11-25", w["usd"])
    w["missed"] = entry(a, "Missed bill", 100, "2026-10-05", sw["joint"])
    w["salary"] = entry(a, "Salary", 20_000.5, "2026-12-01", sw["joint"], entry_type="income")
    w["streaming"] = entry(a, "Streaming", 500, "2026-11-01", sw["a_card"])
    put(client, a, f"/budget-entries/{w['rent']}/occurrences/2026-11-27/date", {"effective_date": "2026-11-29"})
    put(client, a, f"/budget-entries/{w['missed']}/occurrences/2026-10-05/date", {"effective_date": "2026-10-07"})

    cats = {}
    for key, who, name, kind in (("food", a, "Food", "expense"), ("pay", a, "Pay", "income"),
                                 ("bea", b, "Bea food", "expense"), ("vic", v, "Vic food", "expense")):
        cats[key] = sw_post(client, who, "/categories/", {"name": name, "kind": kind})
    cats["old"] = sw_post(client, a, "/categories/", {"name": "Old habit", "kind": "expense", "is_active": False})
    cats["bea_old"] = sw_post(client, b, "/categories/", {"name": "Bea old", "kind": "expense", "is_active": False})
    w["cats"] = cats

    def txn(who, account, day, description, value, posted=True, **extra):
        return sw_post(client, who, "/transactions/", {
            "account_id": account, "transaction_type": "debit", "amount": value,
            "description": description, "transaction_date": f"{day}T00:00:00",
            "is_posted": posted, **extra})["id"]

    joint = sw["joint"]
    w["tx"] = {
        "card": txn(a, sw["a_card"], "2026-10-20", f"{PRIVATE} card charge", 1234.5),
        "lunch": txn(a, joint, "2026-11-10", "Alice lunch", 450.1, category_id=cats["food"]["id"],
                     receipt_url="https://example.test/receipt-1.png"),
        "pending": txn(a, joint, "2026-11-12", "Alice pending taxi", 75, posted=False),
        "shoes": txn(a, sw["a_private"], "2026-11-03", f"{PRIVATE} shoes", 99, category_id=cats["food"]["id"]),
        "usd": txn(a, w["usd"], "2026-11-04", "Alice usd coffee", 12.25),
        "bea": txn(b, joint, "2026-11-11", None, 20),
        "bea_own": txn(b, sw["b_private"], "2026-11-05", "Bea own", 5.5, category_id=cats["bea"]["id"]),
        "bea_pending": txn(b, joint, "2026-11-12", "Bea pending", 8, posted=False),
    }
    return w


@pytest.fixture
def world(sw_client, sw_db, sw):
    return make_world(sw_client, sw_db, sw)


# ---- AC1 ---------------------------------------------------------------------------------------


def test_tools_list_shows_exactly_the_five_read_tools(mcp_client, mcp_on, sw_db, sw_people, sw_client,
                                                      monkeypatch):
    who = sw_people("Five", "Tools")
    sw_post(sw_client, who, "/accounts/", {"name": "Mine", "account_type": "checking", "balance": 1})
    token = token_for(sw_db, who, "read")
    tools_ = listed(mcp_client, token)
    assert sorted(t["name"] for t in tools_) == sorted(FIVE)
    assert len(tools_) == 5
    for t in tools_:
        assert t["annotations"]["readOnlyHint"] is True, t["name"]
    # a token with scope read only can call all five
    for name in FIVE:
        _, result = call(mcp_client, token, name)
        assert result["isError"] is False, (name, result)
    # list_accounts, as the single-tool check asserted it: no arguments, the same list for a
    # read,write token, an unknown tool is an error, and it answers with the user's accounts
    assert not next(t for t in tools_ if t["name"] == "list_accounts")["inputSchema"].get("properties")
    assert call_tool(mcp_client, name="ping", headers=bearer(token)).json()["result"]["isError"] is True
    _, _, accounts = tool(mcp_client, token, "list_accounts")
    assert [x["name"] for x in accounts["accounts"]] == ["Mine"]
    both = token_for(sw_db, who, "read,write")
    assert sorted(t["name"] for t in listed(mcp_client, both)) == sorted(FIVE)
    assert all(t["annotations"]["readOnlyHint"] is True for t in listed(mcp_client, both))
    assert call_tool(mcp_client, name="ping", headers=bearer(both)).json()["result"]["isError"] is True
    _, _, accounts = tool(mcp_client, both, "list_accounts")
    assert [x["name"] for x in accounts["accounts"]] == ["Mine"]
    upcoming = next(t for t in tools_ if t["name"] == "upcoming_bills")
    assert DESCRIPTION_SENTENCES in upcoming["description"]

    # a valid token whose scopes lack read: the five names are still listed, and each of the
    # four new calls is refused before any route is called
    real = signin.authenticate

    def without_read(value, now=None):
        principal, reason = real(value, now)
        return (replace(principal, scopes=("write",)) if principal is not None else None), reason

    monkeypatch.setattr(signin, "authenticate", without_read)
    reached = []
    original = read_tools.fetch

    async def counting(client, jwt, path, params):
        reached.append(path)
        return await original(client, jwt, path, params)

    monkeypatch.setattr(read_tools, "fetch", counting)
    assert sorted(t["name"] for t in listed(mcp_client, token)) == sorted(FIVE)
    for name in NEW_FOUR:
        _, text = failure(mcp_client, token, name, {"limit": 5} if name == "search_transactions" else None)
        assert text == "This token cannot read.", name
    assert reached == []


# ---- AC2 ---------------------------------------------------------------------------------------


def test_get_summary_matches_the_snapshot_totals(mcp_client, mcp_on, sw_client, sw_db, sw_people, world):
    sw = world["sw"]
    for who in (sw["a"], sw["b"], sw["v"]):
        snapshot = get(sw_client, who, "/dashboard/snapshot")
        _, _, payload = tool(mcp_client, token_for(sw_db, who), "get_summary")
        assert payload == exp_summary(snapshot, "PHP")
        assert set(payload) == {"default_currency", "balances", "available_cash", "monthly_summary",
                                "today", "currencies"}
        assert set(payload["balances"]) == {"total", "by_currency"}
        assert set(payload["monthly_summary"]) == {"monthly_income", "monthly_expenses",
                                                   "monthly_disposable", "by_currency"}
        assert [r["currency"] for r in payload["balances"]["by_currency"]] == ["PHP", "USD"]
        assert all(set(r) == {"currency", "total", "available_cash"} for r in payload["balances"]["by_currency"])
        assert all(set(r) == {"currency", "monthly_income", "monthly_expenses", "moved_in", "moved_out",
                              "monthly_disposable"} for r in payload["monthly_summary"]["by_currency"])
    # the owner's figures, field by field (not zero, so the comparison above compares something)
    snapshot = get(sw_client, sw["a"], "/dashboard/snapshot")
    _, _, payload = tool(mcp_client, token_for(sw_db, sw["a"]), "get_summary")
    assert snapshot["monthly_summary"]["monthly_income"] > 0 and snapshot["monthly_summary"]["by_currency"][1]["monthly_expenses"] > 0
    assert payload["balances"]["total"] == amount(snapshot["balances"]["total"], "PHP")
    assert payload["monthly_summary"]["monthly_income"] == "20000.50"
    assert payload["balances"]["by_currency"][1]["total"] == "437.85"  # 450.10 less a 12.25 coffee

    # default_currency: an explicit USD default, then an unset one (the snapshot's own PHP)
    a = sw["a"]
    set_default_currency(sw_db, a, "USD")
    snapshot = get(sw_client, a, "/dashboard/snapshot")
    _, _, payload = tool(mcp_client, token_for(sw_db, a), "get_summary")
    assert payload["default_currency"] == "USD"
    assert payload == exp_summary(snapshot, "USD")
    assert [r["currency"] for r in payload["balances"]["by_currency"]] == ["USD", "PHP"]
    assert payload["balances"]["total"] == amount(snapshot["balances"]["total"], "USD") == "437.85"
    # a JPY default: the five scalar totals take JPY's zero decimals, and a recurring
    # PHP-to-JPY transfer makes moved_in and moved_out nonzero in the breakdown
    jp = sw_people("Yen", "Holder")
    php_acc = sw_post(sw_client, jp, "/accounts/", {"name": "Yen PHP", "account_type": "checking",
                                                    "currency": "PHP", "balance": 10_000.55})["id"]
    jpy_acc = sw_post(sw_client, jp, "/accounts/", {"name": "Yen JPY", "account_type": "checking",
                                                    "currency": "JPY", "balance": 5_000.5})["id"]
    usd_acc = sw_post(sw_client, jp, "/accounts/", {"name": "Yen USD", "account_type": "checking",
                                                    "currency": "USD", "balance": 20.5})["id"]
    sw_post(sw_client, jp, "/budget-entries/", {
        "name": "Yen pay", "entry_type": "income", "amount": 1_200.4, "currency": "JPY", "cadence": "monthly",
        "next_occurrence": "2026-12-01T00:00:00", "account_id": jpy_acc})
    sw_post(sw_client, jp, "/budget-entries/", {
        "name": "Yen rent", "entry_type": "expense", "amount": 300.6, "currency": "JPY", "cadence": "monthly",
        "next_occurrence": "2026-11-27T00:00:00", "account_id": jpy_acc})
    sw_post(sw_client, jp, "/budget-entries/", {
        "name": "To yen", "entry_type": "expense", "amount": 1_000.55, "currency": "PHP", "cadence": "monthly",
        "next_occurrence": "2026-11-25T00:00:00", "account_id": php_acc, "transfer_to_account_id": usd_acc,
        "received_amount": 17.25})
    set_default_currency(sw_db, jp, "JPY")
    snapshot = get(sw_client, jp, "/dashboard/snapshot")
    _, _, payload = tool(mcp_client, token_for(sw_db, jp), "get_summary")
    assert payload == exp_summary(snapshot, "JPY")
    assert payload["default_currency"] == "JPY"
    moved = {r["currency"]: r for r in snapshot["monthly_summary"]["by_currency"]}
    assert moved["PHP"]["moved_out"] > 0 and moved["USD"]["moved_in"] > 0
    rows = {r["currency"]: r for r in payload["monthly_summary"]["by_currency"]}
    assert rows["PHP"]["moved_out"] == amount(moved["PHP"]["moved_out"], "PHP")
    assert rows["USD"]["moved_in"] == amount(moved["USD"]["moved_in"], "USD") != "0.00"
    assert "." in rows["PHP"]["moved_out"] and "." not in rows["JPY"]["monthly_income"]
    assert payload["balances"]["total"] == "5001"  # JPY 5000.5, no decimals
    assert payload["monthly_summary"]["monthly_income"] == "1200"
    assert [r["currency"] for r in payload["balances"]["by_currency"]] == ["JPY", "PHP", "USD"]
    for key in ("monthly_expenses", "monthly_disposable"):
        assert "." not in payload["monthly_summary"][key], key
    assert "." not in payload["available_cash"]

    # an unset default: the column is NOT NULL and a new user starts on PHP, which is what the
    # snapshot reports for them; the summary's default_currency says PHP
    fresh = sw["s"]
    snapshot = get(sw_client, fresh, "/dashboard/snapshot")
    _, _, payload = tool(mcp_client, token_for(sw_db, fresh), "get_summary")
    assert payload["default_currency"] == "PHP"
    assert payload == exp_summary(snapshot, "PHP")
    set_default_currency(sw_db, a, "PHP")
    _, _, payload = tool(mcp_client, token_for(sw_db, a), "get_summary")
    assert payload["default_currency"] == "PHP" and payload["balances"]["by_currency"][0]["currency"] == "PHP"


def test_upcoming_bills_matches_the_due_route(mcp_client, mcp_on, sw_client, sw_db, world):
    sw = world["sw"]
    for who in (sw["a"], sw["b"], sw["v"]):
        due = get(sw_client, who, "/dashboard/due")
        _, _, payload = tool(mcp_client, token_for(sw_db, who), "upcoming_bills")
        assert payload == exp_bills(due)
        assert set(payload) == {"payables", "upcoming_occurrences", "card_statements_due", "missed"}
    # the owner has rows in all four lists, from every kind of source
    due = get(sw_client, sw["a"], "/dashboard/due")
    _, _, owner = tool(mcp_client, token_for(sw_db, sw["a"]), "upcoming_bills")
    for name in owner:
        assert owner[name], name
    assert {p["source"] for p in due["payables"]} >= {"budget_entry", "statement", "loan"}

    # a card statement in payables and in card_statements_due with different amounts
    (statement,) = [p for p in due["payables"] if p["source"] == "statement"
                    and p["source_id"] == sw["a_card"] and p["statement_close"] == "2026-11-15"]
    (recorded,) = [s for s in due["card_statements_due"] if s["account_id"] == sw["a_card"]]
    assert (statement["amount"], recorded["clear_through"]) == (1734.5, 1234.5)
    assert [p["amount"] for p in owner["payables"] if p["name"] == statement["name"]] == ["1734.50"]
    assert [s["amount"] for s in owner["card_statements_due"]] == ["1234.50"]

    # the viewer sees limited payables; a face amount that differs from the cash outflow is the face
    due = get(sw_client, sw["v"], "/dashboard/due")
    _, _, viewer = tool(mcp_client, token_for(sw_db, sw["v"]), "upcoming_bills")
    (hosting,) = [p for p in due["payables"] if p["display_name"] == "Hosting"]
    assert (hosting["view"], hosting["face_amount"], hosting["cash_delta"]) == ("limited", 450.0, -7.76)
    assert [p for p in viewer["payables"] if p["name"] == "Hosting"] == [
        {"name": "Hosting", "amount": "450.00", "currency": "PHP", "due_date": "2026-11-25"}]
    assert all(p["view"] == "limited" for p in due["payables"])

    # the tool says what each array is
    listing = {t["name"]: t for t in listed(mcp_client, token_for(sw_db, sw["a"]))}
    assert DESCRIPTION_SENTENCES in listing["upcoming_bills"]["description"]


def _search_cases(world):
    sw, cats = world["sw"], world["cats"]
    return [
        {},
        {"limit": 2},
        {"limit": 2, "offset": 1},
        {"start_date": "2026-11-05T00:00:00"},
        {"end_date": "2026-11-10T23:59:59"},
        {"start_date": "2026-11-04T00:00:00", "end_date": "2026-11-11T23:59:59"},
        {"account_ids": [sw["joint"]]},
        {"account_ids": [sw["joint"], sw["a_private"], sw["b_private"], world["usd"]]},
        {"category_ids": [cats["food"]["id"]]},
        {"category_ids": [cats["food"]["id"], cats["bea"]["id"], cats["vic"]["id"]]},
        {"search": "lunch"},
        {"search": "pending"},
        {"is_posted": False},
        {"is_posted": True},
        {"is_posted": False, "account_ids": [sw["joint"]], "start_date": "2026-11-12T00:00:00"},
    ]


def test_search_transactions_matches_the_transactions_route(mcp_client, mcp_on, sw_client, sw_db, world):
    sw, cats = world["sw"], world["cats"]
    a, b, v = sw["a"], sw["b"], sw["v"]
    seen_views = set()
    for who in (a, b, v):
        token = token_for(sw_db, who)
        everything = get(sw_client, who, "/transactions/", limit=50)
        for case in _search_cases(world):
            params = dict(case)
            rest_params = {k: ("false" if val is False else "true" if val is True else val)
                           for k, val in params.items()}
            rest = get(sw_client, who, "/transactions/", **rest_params)
            _, _, payload = tool(mcp_client, token, "search_transactions", params)
            assert payload == exp_page(rest), (who["email"][:9], case)
            for item, row in zip(payload["items"], rest["items"]):
                assert set(item) == TX_KEYS[row["view"]], (case, row["view"])
                seen_views.add(row["view"])
            # each filter changes which rows match (a paging-only case need not)
            if set(case) - {"limit", "offset"} and who is a:
                assert [i["id"] for i in payload["items"]] != [i["id"] for i in everything["items"]], case
    assert seen_views == {"full", "shared_full", "limited"}

    # two categories of the same caller in one request: both match, a third row does not
    fun = sw_post(sw_client, a, "/categories/", {"name": "Fun", "kind": "expense"})
    fun_tx = sw_post(sw_client, a, "/transactions/", {
        "account_id": sw["joint"], "transaction_type": "debit", "amount": 15, "description": "Alice fun",
        "transaction_date": "2026-11-06T00:00:00", "category_id": fun["id"]})["id"]
    both = {"category_ids": [cats["food"]["id"], fun["id"]]}
    rest = get(sw_client, a, "/transactions/", **both)
    _, _, payload = tool(mcp_client, token_for(sw_db, a), "search_transactions", both)
    assert payload == exp_page(rest)
    expected_ids = {world["tx"]["lunch"], world["tx"]["shoes"], fun_tx}
    assert {i["id"] for i in payload["items"]} == expected_ids and payload["total"] == 3
    assert world["tx"]["usd"] not in {i["id"] for i in payload["items"]}  # a row outside the filter
    for single, wanted in (({"category_ids": [fun["id"]]}, {fun_tx}),
                           ({"category_ids": [cats["food"]["id"]]}, expected_ids - {fun_tx})):
        _, _, one = tool(mcp_client, token_for(sw_db, a), "search_transactions", single)
        assert {i["id"] for i in one["items"]} == wanted

    # a null description stays null in every view; Bea's row is full for her, shared_full for
    # the owner, limited for the viewer
    for who, view in ((b, "full"), (a, "shared_full"), (v, "limited")):
        _, _, payload = tool(mcp_client, token_for(sw_db, who), "search_transactions",
                             {"limit": 50})
        (row,) = [i for i in payload["items"] if i["id"] == world["tx"]["bea"]]
        assert row["description"] is None
        assert set(row) == TX_KEYS[view]

    # the owner's row with a receipt: the route has it, the tool does not
    rest = get(sw_client, a, "/transactions/", search="lunch")
    (lunch_rest,) = rest["items"]
    assert lunch_rest["receipt_url"] == "https://example.test/receipt-1.png"
    r, _, payload = tool(mcp_client, token_for(sw_db, a), "search_transactions", {"search": "lunch"})
    (lunch,) = payload["items"]
    assert lunch == {"id": world["tx"]["lunch"], "date": "2026-11-10T00:00:00Z", "description": "Alice lunch",
                     "transaction_type": "debit", "amount": "450.10", "currency": "PHP", "is_posted": True,
                     "account_id": sw["joint"], "category_id": cats["food"]["id"]}
    for leak in ("receipt", "example.test", "invoice", "permissions", "tags"):
        assert leak not in r.text, leak


def test_list_categories_matches_the_categories_route(mcp_client, mcp_on, sw_client, sw_db, world):
    sw, cats = world["sw"], world["cats"]
    for who in (sw["a"], sw["b"], sw["v"]):
        rest = get(sw_client, who, "/categories/", is_active="true")
        _, _, payload = tool(mcp_client, token_for(sw_db, who), "list_categories")
        assert payload == exp_categories(rest)
        assert [c["id"] for c in payload["items"]] == [c["id"] for c in rest]
        assert all(set(c) == {"id", "name", "kind", "is_expense"} for c in payload["items"])
        assert "omitted" not in payload
    # inactive ones are seeded and left out: all of the route's rows, active and inactive, differ
    everyone = get(sw_client, sw["a"], "/categories/")
    _, _, payload = tool(mcp_client, token_for(sw_db, sw["a"]), "list_categories")
    assert {c["name"] for c in everyone} - {c["name"] for c in payload["items"]} == {"Old habit"}
    assert {c["name"] for c in payload["items"]} == {"Food", "Pay"}
    assert [c["is_expense"] for c in payload["items"] if c["name"] == "Pay"] == [False]
    assert [c["kind"] for c in payload["items"] if c["name"] == "Pay"] == ["income"]
    _, _, bea = tool(mcp_client, token_for(sw_db, sw["b"]), "list_categories")
    assert [c["name"] for c in bea["items"]] == ["Bea food"]
    assert cats["bea_old"]["id"] not in [c["id"] for c in bea["items"]]


# ---- AC3 ---------------------------------------------------------------------------------------


def test_read_tools_show_nothing_of_another_user(mcp_client, mcp_on, sw_client, sw_db, world):
    sw = world["sw"]
    s = sw["s"]
    usd = sw_post(sw_client, s, "/accounts/", {"name": "Sam usd", "account_type": "checking",
                                               "currency": "USD", "balance": 33.3})["id"]
    sw_post(sw_client, s, "/budget-entries/", {
        "name": "Sam bill", "entry_type": "expense", "amount": 321.5, "cadence": "monthly",
        "next_occurrence": "2026-11-28T00:00:00", "account_id": sw["s_bank"]})
    sw_post(sw_client, s, "/budget-entries/", {
        "name": "Sam pay", "entry_type": "income", "amount": 9_000.25, "cadence": "monthly",
        "next_occurrence": "2026-12-02T00:00:00", "account_id": sw["s_bank"]})
    sw_post(sw_client, s, "/budget-entries/", {
        "name": "Sam usd bill", "entry_type": "expense", "amount": 12.5, "currency": "USD",
        "cadence": "monthly", "next_occurrence": "2026-11-26T00:00:00", "account_id": usd})
    sw_post(sw_client, s, "/budget-entries/", {
        "name": "Sam missed", "entry_type": "expense", "amount": 40, "cadence": "monthly",
        "next_occurrence": "2026-10-10T00:00:00", "account_id": sw["s_bank"]})
    sam_cat = sw_post(sw_client, s, "/categories/", {"name": "Sam things", "kind": "expense"})
    sam_tx = sw_post(sw_client, s, "/transactions/", {
        "account_id": sw["s_bank"], "transaction_type": "debit", "amount": 17.75, "description": "Sam coffee",
        "transaction_date": "2026-11-09T00:00:00", "category_id": sam_cat["id"]})["id"]
    token = token_for(sw_db, s)

    # get_summary: the stranger's whole result is the projection of the stranger's own snapshot
    snapshot = get(sw_client, s, "/dashboard/snapshot")
    assert snapshot["balances"]["total"] == 982.25 and snapshot["monthly_summary"]["monthly_income"] == 9000.25
    assert snapshot["monthly_summary"]["monthly_expenses"] > 0
    r, _, payload = tool(mcp_client, token, "get_summary")
    assert payload == exp_summary(snapshot, "PHP")
    assert payload["balances"]["total"] == "982.25" and payload["monthly_summary"]["monthly_income"] == "9000.25"
    assert [x["currency"] for x in payload["balances"]["by_currency"]] == ["PHP", "USD"]
    assert payload["balances"]["by_currency"][1]["total"] == "33.30"
    household_text = ("Joint account", "Bea bank", "Rent", "Hosting", "Missed bill", "Streaming", "Salary",
                      "Alice", "Bea ", PRIVATE, "Food", "Old habit", "USD joint")
    texts = [r.text]

    r, _, bills = tool(mcp_client, token, "upcoming_bills")
    texts.append(r.text)
    assert bills == exp_bills(get(sw_client, s, "/dashboard/due"))
    names = {row["name"] for rows in bills.values() for row in rows}
    assert names == {"Sam bill", "Sam pay", "Sam usd bill", "Sam missed"}
    assert bills["card_statements_due"] == []

    r, _, found = tool(mcp_client, token, "search_transactions", {"limit": 50})
    texts.append(r.text)
    assert [i["id"] for i in found["items"]] == [sam_tx] and found["total"] == 1
    assert found["items"][0]["description"] == "Sam coffee"
    household_ids = set(world["tx"].values())
    assert not household_ids & {i["id"] for i in found["items"]}
    # even a search naming the household's rows finds nothing of theirs
    r, _, none = tool(mcp_client, token, "search_transactions", {"search": "lunch"})
    texts.append(r.text)
    assert (none["items"], none["total"], none["has_more"]) == ([], 0, False)
    r, _, none = tool(mcp_client, token, "search_transactions", {"account_ids": [sw["joint"], world["usd"]]})
    texts.append(r.text)
    assert (none["items"], none["total"]) == ([], 0)

    r, _, categories = tool(mcp_client, token, "list_categories")
    texts.append(r.text)
    assert categories == {"items": [{"id": sam_cat["id"], "name": "Sam things", "kind": "expense",
                                     "is_expense": True}]}
    household_cats = {c["id"] for c in world["cats"].values()}
    assert not household_cats & {c["id"] for c in categories["items"]}

    joined = "\n".join(texts)
    for leak in household_text:
        assert leak not in joined, leak


# ---- AC4 ---------------------------------------------------------------------------------------


def _bulk_user(db, who, *, accounts=60, entries=150, transactions=700, categories=0, cadence="weekly"):
    """A user as large as the owner's, written directly (one commit per table)."""
    from app.models.account import Account, AccountType
    from app.models.budget_entry import BudgetEntry, BudgetEntryType
    from app.models.category import Category, CategoryKind
    from app.models.transaction import RecurrenceFrequency, Transaction, TransactionType

    uid = who["id"]
    rows = [Account(user_id=uid, name=f"Bulk account number {i:02d} ünï", account_type=AccountType.CHECKING,
                    balance=Decimal("1000.5")) for i in range(accounts)]
    db.add_all(rows)
    db.commit()
    ids = [r.id for r in rows]
    db.add_all([BudgetEntry(
        user_id=uid, entry_type=BudgetEntryType.EXPENSE, name=f"Bulk recurring bill number {i:03d} — 請求書",
        amount=Decimal("123.45") + i, currency="PHP", cadence=RecurrenceFrequency(cadence),
        next_occurrence=datetime(2026, 11, 21) + timedelta(days=i % 7) if i % 5 else
        datetime(2026, 10, 1) + timedelta(days=i % 7),
        account_id=ids[i % accounts], is_active=True) for i in range(entries)])
    db.add_all([Transaction(
        user_id=uid, account_id=ids[i % accounts], amount=Decimal("10.25") + i, currency="PHP",
        description=f"Bulk transaction {i:03d} " + "long description text " * 20,
        transaction_type=TransactionType.DEBIT, is_posted=True,
        transaction_date=datetime(2026, 11, 1) + timedelta(hours=i)) for i in range(transactions)])
    db.add_all([Category(user_id=uid, name=f"Bulk category number {i:04d} ünïcödé", is_expense=True,
                         kind=CategoryKind.EXPENSE, is_active=True) for i in range(categories)])
    db.commit()
    return ids


def test_every_read_tool_stays_under_20kb_and_marks_a_cut(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    big = sw_people("Big", "Owner")
    _bulk_user(sw_db, big, categories=450)
    token = token_for(sw_db, big)

    # get_summary: small, never cut
    snapshot = get(sw_client, big, "/dashboard/snapshot")
    r, result, summary = tool(mcp_client, token, "get_summary")
    assert len(_wire_result(r)) < LIMIT and "omitted" not in summary
    assert summary == exp_summary(snapshot, "PHP")

    # upcoming_bills: the route body is large, the projection is over the cap, the tool is not
    raw = sw_client.get(f"{API}/dashboard/due", headers=big["headers"])
    assert raw.status_code == 200 and len(raw.content) > 150_000, len(raw.content)
    uncapped = exp_bills(raw.json())
    assert size({"content": [{"type": "text", "text": compact(uncapped)}], "isError": False}) > LIMIT
    total_rows = sum(len(rows) for rows in uncapped.values())
    r, result, bills = tool(mcp_client, token, "upcoming_bills")
    wire = _wire_result(r)
    assert len(wire) < LIMIT
    assert compact(result).encode("utf-8") == wire
    returned = sum(len(rows) for name, rows in bills.items() if name != "omitted")
    assert 0 < returned < total_rows
    assert bills["omitted"] == total_rows - returned
    # the rows kept are the longest prefix of the rows taken in the documented order
    order = [(name, row) for name in FILL_ORDER for row in uncapped[name]]
    kept = {name: [] for name in uncapped}
    for name, row in order[:returned]:
        kept[name].append(row)
    assert {name: bills[name] for name in uncapped} == kept
    one_more = {name: list(rows) for name, rows in kept.items()}
    name, row = order[returned]
    one_more[name].append(row)
    longer = copy.deepcopy(result)
    longer["content"][0]["text"] = compact({**one_more, "omitted": total_rows - returned - 1})
    assert size(longer) >= LIMIT

    # search_transactions: 50 long rows are over the cap, a prefix of the route's page is returned
    rest = get(sw_client, big, "/transactions/", limit=50)
    page = exp_page(rest)
    assert size({"content": [{"type": "text", "text": compact(page)}], "isError": False}) > LIMIT
    r, result, found = tool(mcp_client, token, "search_transactions", {"limit": 50})
    assert len(_wire_result(r)) < LIMIT
    k = len(found["items"])
    assert 0 < k < 50
    assert found["items"] == page["items"][:k]
    assert found["omitted"] == 50 - k
    assert (found["total"], found["has_more"]) == (700, True)
    longer = copy.deepcopy(result)
    longer["content"][0]["text"] = compact({**found, "items": page["items"][:k + 1], "omitted": 50 - k - 1})
    assert size(longer) >= LIMIT

    # list_categories: 450 active categories are over the cap
    rest = get(sw_client, big, "/categories/", is_active="true")
    assert len(rest) == 450
    full = exp_categories(rest)
    assert size({"content": [{"type": "text", "text": compact(full)}], "isError": False}) > LIMIT
    r, result, categories = tool(mcp_client, token, "list_categories")
    assert len(_wire_result(r)) < LIMIT
    k = len(categories["items"])
    assert 0 < k < 450
    assert categories["items"] == full["items"][:k]
    assert categories["omitted"] == 450 - k
    assert set(categories) == {"items", "omitted"}
    longer = copy.deepcopy(result)
    longer["content"][0]["text"] = compact({"items": full["items"][:k + 1], "omitted": 450 - k - 1})
    assert size(longer) >= LIMIT


# ---- AC5 ---------------------------------------------------------------------------------------


def _rows(db, who, account_id, count, *, description, day=datetime(2026, 11, 10), same_day=True, posted=True):
    from app.models.transaction import Transaction, TransactionType

    rows = [Transaction(
        user_id=who["id"], account_id=account_id, amount=Decimal("10.5"), currency="PHP",
        description=description(i), transaction_type=TransactionType.DEBIT, is_posted=posted,
        transaction_date=day if same_day else day + timedelta(days=i)) for i in range(count)]
    db.add_all(rows)
    db.commit()
    return [r.id for r in rows]


def test_search_transactions_returns_at_most_50_and_pages(mcp_client, mcp_on, sw_client, sw_db, sw_people,
                                                          monkeypatch):
    who = sw_people("Pager", "User")
    account = sw_post(sw_client, who, "/accounts/", {"name": "Pager bank", "account_type": "checking",
                                                     "balance": 1})["id"]
    ids = _rows(sw_db, who, account, 60, description=lambda i: f"early {i}", day=datetime(2026, 11, 1))
    ids += _rows(sw_db, who, account, 60, description=lambda i: f"late {i}", day=datetime(2026, 11, 8),
                 same_day=False)
    token = token_for(sw_db, who)
    route = get(sw_client, who, "/transactions/", limit=200)
    assert route["total"] == 120 and len(route["items"]) == 120
    everything = [exp_tx(r) for r in route["items"]]
    keys = [(i["date"], i["id"]) for i in everything]
    assert keys == sorted(keys, reverse=True)  # newest first, descending id on equal dates
    assert len({i["date"] for i in everything[60:]}) == 1  # the early rows share one day

    reached = []
    original = read_tools.fetch

    async def counting(client, jwt, path, params):
        reached.append(params)
        return await original(client, jwt, path, params)

    monkeypatch.setattr(read_tools, "fetch", counting)

    # the default page is 20; 50 is the most; more is refused before the route is called
    _, _, page = tool(mcp_client, token, "search_transactions")
    assert page["items"] == everything[:20] and (page["total"], page["has_more"]) == (120, True)
    _, _, page = tool(mcp_client, token, "search_transactions", {"limit": 50})
    assert page["items"] == everything[:50] and len(page["items"]) == 50
    assert (page["total"], page["has_more"]) == (120, True)
    reached.clear()
    for bad in ({"limit": 51}, {"limit": 100}, {"limit": 0}, {"limit": -1}, {"offset": -1}, {"limit": 51, "offset": 0}):
        _, text = failure(mcp_client, token, "search_transactions", bad)
        assert text in ("limit must be from 1 to 50.", "offset must be 0 or more."), (bad, text)
    assert reached == []
    # the last pages
    _, _, page = tool(mcp_client, token, "search_transactions", {"offset": 100})
    assert page["items"] == everything[100:] and len(page["items"]) == 20
    assert (page["total"], page["has_more"]) == (120, False)
    _, _, page = tool(mcp_client, token, "search_transactions", {"offset": 100, "limit": 50})
    assert page["items"] == everything[100:] and page["has_more"] is False
    _, _, page = tool(mcp_client, token, "search_transactions", {"offset": 70, "limit": 50})
    assert page["items"] == everything[70:120] and page["has_more"] is False
    _, _, page = tool(mcp_client, token, "search_transactions", {"offset": 69, "limit": 50})
    assert page["items"] == everything[69:119] and page["has_more"] is True
    _, _, page = tool(mcp_client, token, "search_transactions", {"offset": 120})
    assert (page["items"], page["total"], page["has_more"]) == ([], 120, False)
    assert "omitted" not in page

    # the first match alone is over the whole byte budget: only its description is cut
    huge = "語" * 7_000
    other = sw_people("Huge", "First")
    account = sw_post(sw_client, other, "/accounts/", {"name": "Huge bank", "account_type": "checking",
                                                       "balance": 1})["id"]
    first = _rows(sw_db, other, account, 1, description=lambda i: huge, day=datetime(2026, 11, 15))
    rest_ids = _rows(sw_db, other, account, 3, description=lambda i: f"after {i}", day=datetime(2026, 11, 1),
                     same_day=False)
    token = token_for(sw_db, other)
    route = get(sw_client, other, "/transactions/", limit=50)
    assert route["items"][0]["id"] == first[0] and len(route["items"][0]["description"].encode("utf-8")) > LIMIT
    source = [exp_tx(r) for r in route["items"]]
    r, result, page = tool(mcp_client, token, "search_transactions")
    assert len(_wire_result(r)) < LIMIT
    (row, *others) = page["items"]
    assert others == []
    assert row["id"] == first[0]
    text = row["description"]
    assert text.endswith("…") and len(text) > 1
    assert source[0]["description"].startswith(text[:-1])
    assert {k: v for k, v in row.items() if k != "description"} == {
        k: v for k, v in source[0].items() if k != "description"}
    assert (page["total"], page["has_more"]) == (4, True)
    assert page["omitted"] == len(source) - 1 == 3
    longer = copy.deepcopy(result)  # one more character would not fit
    row_longer = {**row, "description": source[0]["description"][:len(text)] + "…"}
    longer["content"][0]["text"] = compact({**page, "items": [row_longer]})
    assert size(longer) >= LIMIT
    # advancing the offset by the rows returned reaches the next match, then the rest
    _, _, nxt = tool(mcp_client, token, "search_transactions", {"offset": len(page["items"])})
    assert [i["id"] for i in nxt["items"]] == [r_["id"] for r_ in source[1:]]
    assert (nxt["total"], nxt["has_more"]) == (4, False) and "omitted" not in nxt
    assert set(rest_ids) == {i["id"] for i in nxt["items"]}
    # a first match that fits, with a description cut by nothing, is returned whole
    # (every other page here stays untouched)

    # a page cut by the byte cap: the route's total is kept, has_more stays true while matches
    # remain, and paging from offset plus the rows returned reaches the next match without a gap
    third = sw_people("Cut", "Page")
    account = sw_post(sw_client, third, "/accounts/", {"name": "Cut bank", "account_type": "checking",
                                                       "balance": 1})["id"]
    _rows(sw_db, third, account, 30, description=lambda i: f"row {i:02d} " + "x" * 2_500,
          day=datetime(2026, 11, 1), same_day=False)
    token = token_for(sw_db, third)
    source = [exp_tx(r) for r in get(sw_client, third, "/transactions/", limit=50)["items"]]
    assert len(source) == 30
    offset, seen, later_cuts = 0, [], 0
    while True:
        # the same page as REST gives it, byte cut or not
        rest = exp_page(get(sw_client, third, "/transactions/", limit=30, offset=offset))
        r, result, page = tool(mcp_client, token, "search_transactions", {"offset": offset, "limit": 30})
        assert len(_wire_result(r)) < LIMIT
        returned = len(page["items"])
        assert returned >= 1
        assert page["items"] == rest["items"][:returned]  # the prefix of the route's page
        assert page["total"] == rest["total"] == 30
        assert page.get("omitted", 0) == len(rest["items"]) - returned
        assert page["has_more"] is (offset + returned < 30)
        later_cuts += bool(offset and page.get("omitted"))
        seen += [i["id"] for i in page["items"]]
        if not page["has_more"]:
            break
        assert page["omitted"] > 0
        offset += returned
    assert seen == [i["id"] for i in source]  # no gap, no repeat
    assert later_cuts >= 2  # pages after the first were cut too

    # an oversized description that becomes the first row at a nonzero offset
    fourth = sw_people("Late", "Huge")
    account = sw_post(sw_client, fourth, "/accounts/", {"name": "Late bank", "account_type": "checking",
                                                        "balance": 1})["id"]
    rows = [_rows(sw_db, fourth, account, 1, description=lambda i, d=d, t=t: t, day=datetime(2026, 11, d))[0]
            for d, t in ((20, "new a"), (19, "new b"), (18, huge), (17, "old c"), (16, "old d"))]
    token = token_for(sw_db, fourth)
    rest = exp_page(get(sw_client, fourth, "/transactions/", limit=20, offset=2))
    assert [i["id"] for i in rest["items"]] == rows[2:]
    r, result, page = tool(mcp_client, token, "search_transactions", {"offset": 2})
    assert len(_wire_result(r)) < LIMIT
    (row,) = page["items"]
    assert row["id"] == rows[2] and row["description"].endswith("…") and len(row["description"]) > 1000
    assert huge.startswith(row["description"][:-1])
    assert {k: v for k, v in row.items() if k != "description"} == {
        k: v for k, v in rest["items"][0].items() if k != "description"}
    assert (page["total"], page["has_more"], page["omitted"]) == (5, True, len(rest["items"]) - 1)
    _, _, nxt = tool(mcp_client, token, "search_transactions", {"offset": 2 + len(page["items"])})
    assert [i["id"] for i in nxt["items"]] == rows[3:] and nxt["has_more"] is False and "omitted" not in nxt


# ---- AC6 ---------------------------------------------------------------------------------------


def test_upcoming_bills_carries_entry_id_and_occurrence_date(mcp_client, mcp_on, sw_client, sw_db, world):
    sw = world["sw"]
    owner = sw["a"]
    due = get(sw_client, owner, "/dashboard/due")
    _, _, bills = tool(mcp_client, token_for(sw_db, owner), "upcoming_bills")

    # an upcoming occurrence moved from the 27th to the 29th
    (route_occ,) = [o for o in due["upcoming_occurrences"]["items"] if o["entry_id"] == world["rent"]]
    assert (route_occ["occurrence_date"], route_occ["effective_date"]) == ("2026-11-27", "2026-11-29")
    (occ,) = [o for o in bills["upcoming_occurrences"] if o["name"] == "Rent"]
    assert (occ["entry_id"], occ["occurrence_date"], occ["due_date"]) == (world["rent"], "2026-11-27", "2026-11-29")

    # a full recurring payable (source budget_entry): the same day moved
    (route_pay,) = [p for p in due["payables"] if p["source"] == "budget_entry" and p["source_id"] == world["rent"]]
    assert (route_pay["occurrence_date"], route_pay["due_date"]) == ("2026-11-27", "2026-11-29")
    (pay,) = [p for p in bills["payables"] if p["name"] == "Rent"]
    assert (pay["entry_id"], pay["occurrence_date"], pay["due_date"]) == (world["rent"], "2026-11-27", "2026-11-29")
    assert (pay["amount"], pay["currency"]) == ("450.10", "PHP")

    # a missed entry: the route's oldest is the nominal day, oldest_effective the day shown
    (route_missed,) = due["missed"]
    assert (route_missed["oldest"], route_missed["oldest_effective"]) == ("2026-10-05", "2026-10-07")
    assert bills["missed"] == [{"name": "Missed bill", "amount": None, "currency": None,
                                "due_date": "2026-10-07", "entry_id": world["missed"],
                                "occurrence_date": "2026-10-05"}]

    # payables from a statement or a loan carry neither
    others = [p for p in bills["payables"] if p["name"] not in ("Rent", "Hosting", "Missed bill")]
    assert len(others) >= 3
    for p in others:
        assert set(p) == {"name", "amount", "currency", "due_date"}, p

    # a limited payable carries neither: the viewer sees every payable limited
    _, _, viewer = tool(mcp_client, token_for(sw_db, sw["v"]), "upcoming_bills")
    assert {"Rent", "Hosting", "Missed bill"} <= {p["name"] for p in viewer["payables"]}
    for p in viewer["payables"]:
        assert set(p) == {"name", "amount", "currency", "due_date"}, p
    assert viewer["upcoming_occurrences"] == [] and viewer["missed"] == []
    # the partner (editor) sees the recurring rows in full, with both
    _, _, partner = tool(mcp_client, token_for(sw_db, sw["b"]), "upcoming_bills")
    (shared,) = [o for o in partner["upcoming_occurrences"] if o["name"] == "Rent"]
    assert (shared["entry_id"], shared["occurrence_date"], shared["due_date"]) == (
        world["rent"], "2026-11-27", "2026-11-29")


# ---- AC7 ---------------------------------------------------------------------------------------


def _stub(monkeypatch, response):
    reached = []

    async def stubbed(client, jwt, path, params):
        reached.append(path)
        return response

    monkeypatch.setattr(read_tools, "fetch", stubbed)
    return reached


@pytest.fixture
def reader_user(mcp_client, mcp_on, sw_people, sw_client):
    who = sw_people("Err", "Reader")
    sw_post(sw_client, who, "/accounts/", {"name": "Mine", "account_type": "checking", "balance": 1})
    return who


@pytest.fixture
def reader(reader_user, sw_db):
    return token_for(sw_db, reader_user)


def test_route_422_becomes_a_tool_error_with_its_message(mcp_client, sw_client, reader, reader_user,
                                                        monkeypatch):
    one = httpx.Response(422, json={"detail": [{"loc": ["query", "limit"], "msg": "known message",
                                                "type": "value_error"}]})
    two = httpx.Response(422, json={"detail": [
        {"loc": ["query", "limit"], "msg": "first known message", "type": "value_error"},
        {"loc": ["query", "offset"], "msg": "second known message", "type": "value_error"}]})
    long_two = httpx.Response(422, json={"detail": [
        {"loc": ["query", "limit"], "msg": "a" * 500, "type": "value_error"},
        {"loc": ["query", "offset"], "msg": "second known message", "type": "value_error"}]})
    real_fetch = read_tools.fetch
    for name in NEW_FOUR:
        _stub(monkeypatch, long_two)
        _, text = failure(mcp_client, reader, name)
        assert text == "a" * 500 + "; second known message", name  # nothing is cut off
        reached = _stub(monkeypatch, one)
        r, text = failure(mcp_client, reader, name)
        assert reached, name  # the stubbed call was the one made
        assert text == "known message", name
        _stub(monkeypatch, two)
        r, text = failure(mcp_client, reader, name)
        assert "first known message" in text and "second known message" in text, name
        for leak in ("value_error", "loc", "Traceback"):
            assert leak not in text, (name, leak)
    # at the real boundary: a reversed date range is accepted and gives no rows, while a
    # malformed date reaches the route's own validation and gets its message
    monkeypatch.setattr(read_tools, "fetch", real_fetch)
    rest = sw_client.get(f"{API}/transactions/", params={"start_date": "not-a-date"},
                         headers=reader_user["headers"])
    assert rest.status_code == 422
    route_messages = "; ".join(d["msg"] for d in rest.json()["detail"])
    assert route_messages
    r, text = failure(mcp_client, reader, "search_transactions", {"start_date": "not-a-date"})
    assert text == route_messages
    for leak in ("Traceback", "File \"", "/srv/", "RuntimeError", "value_error", "loc"):
        assert leak not in r.text, leak
    _, _, page = tool(mcp_client, reader, "search_transactions",
                      {"start_date": "2026-12-01T00:00:00", "end_date": "2026-01-01T00:00:00"})
    assert (page["items"], page["total"], page["has_more"]) == ([], 0, False)


def test_route_string_detail_becomes_a_tool_error_with_its_message(mcp_client, reader, monkeypatch):
    whole = "b" * 550
    for name in NEW_FOUR:
        _stub(monkeypatch, httpx.Response(404, json={"detail": whole}))
        _, text = failure(mcp_client, reader, name)
        assert text == whole, name  # a long message arrives whole
    # a message that cannot fit the 20,000-byte result budget is cut at a character boundary
    huge = "語" * 10_000
    _stub(monkeypatch, httpx.Response(404, json={"detail": huge}))
    r, text = failure(mcp_client, reader, "list_categories")
    assert len(_wire_result(r)) < LIMIT
    assert text.endswith("…") and huge.startswith(text[:-1]) and len(text) > 1000
    longer = {"content": [{"type": "text", "text": huge[:len(text)] + "…"}], "isError": True}
    assert size(longer) >= LIMIT  # one more character would not fit
    for status in (404, 400, 403):
        _stub(monkeypatch, httpx.Response(status, json={"detail": "known route message"}))
        for name in NEW_FOUR:
            r, text = failure(mcp_client, reader, name)
            assert text == "known route message", (status, name)
            assert text in r.text


def test_route_500_becomes_a_tool_error_without_a_trace(mcp_client, reader, sw_db, monkeypatch):
    from app.routers import categories, dashboard, transactions

    leak_text = f"{PRIVATE} internal detail /srv/secret/path"

    def broken(*args, **kwargs):
        raise RuntimeError(leak_text)

    targets = {"get_summary": (dashboard, "filter_tag_id"),
               "upcoming_bills": (dashboard, "_due_lists"),
               "search_transactions": (transactions, "serialize_transactions"),
               "list_categories": (categories, "owned_criterion")}
    for name, (module, attribute) in targets.items():
        with monkeypatch.context() as m:
            m.setattr(module, attribute, broken)
            r, text = failure(mcp_client, reader, name)
        assert text == "The server failed.", (name, text)
        for leak in (PRIVATE, "internal detail", "RuntimeError", "Traceback", "File \"", "/srv/", ".py"):
            assert leak not in r.text, (name, leak)
        # a following call with the same client and token succeeds (the transport is stateless)
        _, _, payload = tool(mcp_client, reader, name)
        assert payload
    _, _, accounts = tool(mcp_client, reader, "list_accounts")
    assert [x["name"] for x in accounts["accounts"]] == ["Mine"]


# ---- AC8 ---------------------------------------------------------------------------------------


def test_read_tools_format_amounts_as_decimal_strings(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    who = sw_people("Money", "Format")
    php = sw_post(sw_client, who, "/accounts/", {"name": "PHP bank", "account_type": "checking",
                                                 "currency": "PHP", "balance": 900.2})["id"]
    jpy = sw_post(sw_client, who, "/accounts/", {"name": "JPY bank", "account_type": "checking",
                                                 "currency": "JPY", "balance": 900})["id"]
    for name, value, currency, account in (("PHP bill", 450.1, "PHP", php), ("JPY bill", 450, "JPY", jpy)):
        sw_post(sw_client, who, "/budget-entries/", {
            "name": name, "entry_type": "expense", "amount": value, "currency": currency, "cadence": "monthly",
            "next_occurrence": "2026-11-25T00:00:00", "account_id": account})
    sw_post(sw_client, who, "/budget-entries/", {
        "name": "PHP missed", "entry_type": "expense", "amount": 450.1, "cadence": "monthly",
        "next_occurrence": "2026-10-25T00:00:00", "account_id": php})
    for name, value, currency, account in (("PHP spend", 450.1, "PHP", php), ("JPY spend", 450, "JPY", jpy)):
        sw_post(sw_client, who, "/transactions/", {
            "account_id": account, "transaction_type": "debit", "amount": value, "currency": currency,
            "description": name, "transaction_date": "2026-11-10T00:00:00"})
    token = token_for(sw_db, who)

    _, _, summary = tool(mcp_client, token, "get_summary")
    by_currency = {r["currency"]: r for r in summary["balances"]["by_currency"]}
    assert (by_currency["PHP"]["total"], by_currency["JPY"]["total"]) == ("450.10", "450")
    assert (by_currency["PHP"]["available_cash"], by_currency["JPY"]["available_cash"]) == ("450.10", "450")
    monthly = {r["currency"]: r for r in summary["monthly_summary"]["by_currency"]}
    assert monthly["PHP"]["monthly_expenses"] == "900.20" and monthly["JPY"]["monthly_expenses"] == "450"
    assert monthly["JPY"]["moved_in"] == "0" and monthly["PHP"]["moved_in"] == "0.00"
    assert summary["default_currency"] == "PHP"
    assert summary["balances"]["total"] == "450.10" and summary["available_cash"] == "450.10"

    _, _, bills = tool(mcp_client, token, "upcoming_bills")
    got = {p["name"]: (p["amount"], p["currency"]) for p in bills["payables"]}
    assert got["PHP bill"] == ("450.10", "PHP") and got["JPY bill"] == ("450", "JPY")
    got = {p["name"]: (p["amount"], p["currency"]) for p in bills["upcoming_occurrences"]}
    assert got["PHP bill"] == ("450.10", "PHP") and got["JPY bill"] == ("450", "JPY")
    assert [p["amount"] for p in bills["payables"] + bills["upcoming_occurrences"]] and all(
        isinstance(p["amount"], str) for p in bills["payables"] + bills["upcoming_occurrences"])
    (missed,) = bills["missed"]
    assert (missed["amount"], missed["currency"]) == (None, None)

    _, _, found = tool(mcp_client, token, "search_transactions")
    got = {i["description"]: (i["amount"], i["currency"]) for i in found["items"]}
    assert got == {"PHP spend": ("450.10", "PHP"), "JPY spend": ("450", "JPY")}
    assert all(isinstance(i["amount"], str) for i in found["items"])
