"""The ``list_accounts`` tool at ``/mcp`` (STU-198, AC5, AC6, AC7 and AC10).

The tool must return what ``GET /api/v1/accounts/`` returns for the token's user, in the
route's order, with amounts as decimal strings in their currency, and stay under 20,000
UTF-8 bytes as sent. Every token here is made up by the test.
"""
import copy
import json
from decimal import ROUND_HALF_UP, Decimal

import pytest

from app.mcp_server import tools
from app.tests import test_mcp_transport_integration as transport
from app.tests.conftest import API, PRIVATE, sw_db_reachable, sw_post
from app.tests.test_mcp_transport_integration import bearer, call_tool, issue_token, rpc

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

# The transport file's fixtures, used here by name.
mcp_client = transport.mcp_client
mcp_on = transport.mcp_on

LIMIT = 20_000
RESULT_PREFIX = b'{"jsonrpc":"2.0","id":1,"result":'
RULE = {"version": 1, "preset": "hsbc", "base_percent": "3", "base_excludes": [],
        "installment_percent": None, "floor": {"PHP": "850.5", "USD": "15", "JPY": "1000.5"},
        "floored_terms": ["annual_fee_twelfth"], "added_terms": [], "annual_fee": "4500.125",
        "rounding": "half_up"}


def compact(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def amount(value, currency):
    """The expected decimal string: the currency's places, rounded half up."""
    if value is None:
        return None
    quantum = Decimal("1") if currency == "JPY" else Decimal("0.01")
    q = Decimal(str(value)).quantize(quantum, rounding=ROUND_HALF_UP)
    return format(abs(q) if q == 0 else q, "f")


def expected(item):
    """A route record as the tool must return it (AC6), written independently of the tool."""
    out = copy.deepcopy(item)
    currency = item["currency"]
    for key in ("balance", "credit_limit", "loan_payment_amount"):
        if out.get(key) is not None:
            out[key] = amount(out[key], currency)
    rule = out.get("minimum_due_rule")
    if rule:
        if rule.get("annual_fee") is not None:
            rule["annual_fee"] = amount(rule["annual_fee"], currency)
        rule["floor"] = {code: amount(v, code) for code, v in rule["floor"].items()}
    return out


def route_items(client, who):
    """Every account the route returns for ``who``, in its order."""
    r = client.get(f"{API}/accounts/", params={"limit": 1000}, headers=who["headers"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["has_more"] is False
    return body["items"]


def tool(client, token):
    """``(response, result, payload)`` of one ``list_accounts`` call."""
    r = call_tool(client, headers=bearer(token))
    assert r.status_code == 200, r.text
    body = r.json()
    assert "error" not in body, body
    result = body["result"]
    assert result.get("isError") is False, result
    (content,) = result["content"]
    assert content["type"] == "text"
    return r, result, json.loads(content["text"])


def token_for(db, who, scopes="read"):
    return issue_token(db, who["id"], scopes)[0]


class Pages:
    """Records every inner request the tool makes to the accounts route."""

    def __init__(self):
        self.calls = []


@pytest.fixture
def pages(monkeypatch):
    seen = Pages()
    original = tools.fetch_page

    async def recording(client, jwt, offset, limit):
        response = await original(client, jwt, offset, limit)
        seen.calls.append({"offset": offset, "limit": limit, "status": response.status_code,
                           "body": response.json() if response.status_code == 200 else None})
        return response

    monkeypatch.setattr(tools, "fetch_page", recording)
    return seen


# AC5 -------------------------------------------------------------------------------------------


def test_list_accounts_matches_the_accounts_route(mcp_client, mcp_on, sw, hh, sw_client, sw_db,
                                                   sw_people, pages, monkeypatch):
    client = sw_client
    a, b, v = sw["a"], sw["b"], sw["v"]
    r = client.put(f"{API}/accounts/{sw['joint']}", json={"description": "Joint notes ✓"},
                   headers=a["headers"])
    assert r.status_code == 200, r.text
    # a card and a loan with every monetary field populated, some past the currency's places
    r = client.put(f"{API}/accounts/{sw['a_card']}", headers=a["headers"], json={
        "credit_limit": 77_777.5, "balance": -1_234.5, "minimum_due_rule": RULE})
    assert r.status_code == 200, r.text
    r = client.put(f"{API}/accounts/{sw['a_loan']}", headers=a["headers"],
                   json={"loan_payment_amount": 5_000.25, "balance": -100_000.1})
    assert r.status_code == 200, r.text

    for who in (a, b, v):
        route = route_items(client, who)
        _, _, payload = tool(mcp_client, token_for(sw_db, who))
        assert payload["accounts"] == [expected(i) for i in route]
        assert [x["id"] for x in payload["accounts"]] == [i["id"] for i in route]
        assert (payload["truncated"], payload["omitted_count"]) == (False, 0)
        joint = next(x for x in payload["accounts"] if x["id"] == sw["joint"])
        assert joint["description"] == ("Joint notes ✓" if who is a else None)
        assert joint["balance"] == "10000.00" and joint["currency"] == "PHP"

    # the owner's card and loan, field by field
    _, _, payload = tool(mcp_client, token_for(sw_db, a))
    by_id = {x["id"]: x for x in payload["accounts"]}
    card, loan = by_id[sw["a_card"]], by_id[sw["a_loan"]]
    assert (card["balance"], card["credit_limit"]) == ("-1234.50", "77777.50")
    rule = card["minimum_due_rule"]
    assert rule["annual_fee"] == "4500.13"
    assert rule["floor"] == {"PHP": "850.50", "USD": "15.00", "JPY": "1001"}
    assert (rule["base_percent"], rule["installment_percent"]) == ("3", None)  # percentages as returned
    assert (loan["balance"], loan["loan_payment_amount"]) == ("-100000.10", "5000.25")
    assert loan["loan_annual_rate"] == 12.0 and loan["credit_limit"] is None

    # 11 small accounts, the route asked 10 at a time: all 11, in the route's order
    eleven = sw_people("Eleven", "Accounts")
    for i in range(11):
        sw_post(client, eleven, "/accounts/", {"name": f"Small {i}", "account_type": "checking",
                                               "balance": i})
    monkeypatch.setattr(tools, "PAGE_SIZE", 10)
    pages.calls.clear()
    _, _, payload = tool(mcp_client, token_for(sw_db, eleven))
    route = route_items(client, eleven)
    assert len(route) == 11
    assert [(c["offset"], c["limit"], c["status"]) for c in pages.calls] == [(0, 10, 200), (10, 10, 200)]
    assert pages.calls[0]["body"]["has_more"] is True and len(pages.calls[0]["body"]["items"]) == 10
    assert pages.calls[1]["body"]["has_more"] is False and len(pages.calls[1]["body"]["items"]) == 1
    assert payload["accounts"] == [expected(i) for i in route]
    assert (payload["truncated"], payload["omitted_count"]) == (False, 0)

    # a user with no accounts
    nobody = sw_people("No", "Accounts")
    _, _, payload = tool(mcp_client, token_for(sw_db, nobody))
    assert payload["accounts"] == []
    assert (payload["truncated"], payload["omitted_count"]) == (False, 0)

    # the Household tag holder sees A's joint account as a tag viewer
    c = hh["c"]
    route = route_items(client, c)
    _, _, payload = tool(mcp_client, token_for(sw_db, c))
    assert payload["accounts"] == [expected(i) for i in route]
    viewer_rows = [x for x in payload["accounts"] if x["my_role"] == "tag_viewer"]
    assert [x["id"] for x in viewer_rows] == [hh["joint"]]
    (row,) = viewer_rows
    (rest,) = [i for i in route if i["id"] == hh["joint"]]
    assert row == expected(rest)
    assert row["balance"] == "10000.00"
    for hidden in ("description", "credit_limit", "loan_payment_amount", "minimum_due_rule"):
        assert hidden not in row, hidden


def test_list_accounts_shows_nothing_of_another_user(mcp_client, mcp_on, sw, sw_db):
    s = sw["s"]
    r, _, payload = tool(mcp_client, token_for(sw_db, s))
    assert [x["id"] for x in payload["accounts"]] == [sw["s_bank"]]
    assert payload["accounts"][0]["name"] == "Sam bank"
    others = {sw[k] for k in ("joint", "a_private", "a_card", "a_loan", "b_private")}
    assert not others & {x["id"] for x in payload["accounts"]}
    assert PRIVATE not in r.text and "Joint account" not in r.text and "Bea bank" not in r.text
    assert (payload["truncated"], payload["omitted_count"]) == (False, 0)


# AC6 -------------------------------------------------------------------------------------------


def test_list_accounts_formats_amounts_as_decimal_strings(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    who = sw_people("Money", "Format")
    made = {}
    for key, currency, balance in (("php", "PHP", 450.1), ("jpy", "JPY", 450), ("jpy_half", "JPY", 450.5),
                                   ("jpy_neg_half", "JPY", -450.5), ("usd", "USD", 0.1)):
        made[key] = sw_post(sw_client, who, "/accounts/", {
            "name": key, "account_type": "checking", "currency": currency, "balance": balance})["id"]
    route = {i["id"]: i for i in route_items(sw_client, who)}
    assert route[made["jpy_half"]]["balance"] == 450.5  # the route's own float
    _, _, payload = tool(mcp_client, token_for(sw_db, who))
    got = {x["id"]: (x["balance"], x["currency"]) for x in payload["accounts"]}
    assert got[made["php"]] == ("450.10", "PHP")
    assert got[made["jpy"]] == ("450", "JPY")
    assert got[made["jpy_half"]] == ("451", "JPY")
    assert got[made["jpy_neg_half"]] == ("-451", "JPY")
    assert got[made["usd"]] == ("0.10", "USD")
    assert all(isinstance(x["balance"], str) for x in payload["accounts"])


def _seed(db, user_id, accounts):
    """Accounts written directly (``(name, description)``), oldest first, one commit each so
    the route's newest-first order is the reverse of this list."""
    from app.models.account import Account, AccountType

    ids = []
    for name, description in accounts:
        row = Account(user_id=user_id, name=name, account_type=AccountType.CHECKING, balance=Decimal("1.5"),
                      description=description)
        db.add(row)
        db.commit()
        ids.append(row.id)
    return ids


def _wire_result(response) -> bytes:
    raw = response.content
    assert raw.startswith(RESULT_PREFIX) and raw.endswith(b"}")
    result_raw = raw[len(RESULT_PREFIX):-1]
    assert json.loads(result_raw) == response.json()["result"]
    return result_raw


def test_list_accounts_is_capped_at_20kb_and_says_when_cut(mcp_client, mcp_on, sw_client, sw_db, sw_people):
    many = sw_people("Many", "Accounts")
    _seed(sw_db, many["id"], [(f"Kōza 口座 №{i}", f"説明 ünïcödé — 第{i}口座の説明です。" * 3)
                              for i in range(400)])
    route = route_items(sw_client, many)
    assert len(route) == 400

    r, result, payload = tool(mcp_client, token_for(sw_db, many))
    result_raw = _wire_result(r)
    assert len(result_raw) < LIMIT
    # the size is measured as sent: the same serialization reproduces the wire bytes
    assert compact(result).encode("utf-8") == result_raw
    text_ = result["content"][0]["text"]
    assert compact(payload) == text_
    assert tools.result_bytes(tools.accounts_result(payload["accounts"], payload["total"])) == len(result_raw)

    kept = len(payload["accounts"])
    assert kept >= 1
    assert payload["accounts"] == [expected(i) for i in route[:kept]]
    assert payload["truncated"] is True
    assert payload["omitted_count"] == 400 - kept
    assert any(ord(ch) > 127 for ch in text_)

    # the next account, with omitted_count adjusted, would not have fit
    bigger = dict(payload, accounts=payload["accounts"] + [expected(route[kept])],
                  omitted_count=400 - kept - 1)
    next_result = copy.deepcopy(result)
    next_result["content"][0]["text"] = compact(bigger)
    assert len(compact(next_result).encode("utf-8")) >= LIMIT

    # the first account in route order alone is too big: nothing is returned, and it says so
    two = sw_people("Two", "Accounts")
    small, huge = _seed(sw_db, two["id"], [("Small one", "short"), ("Huge one", "語" * 7_000)])
    route = route_items(sw_client, two)
    assert [i["id"] for i in route] == [huge, small]
    assert len(route[0]["description"].encode("utf-8")) > LIMIT
    r, result, payload = tool(mcp_client, token_for(sw_db, two))
    assert payload["accounts"] == []
    assert (payload["truncated"], payload["omitted_count"]) == (True, 2)
    assert len(_wire_result(r)) < LIMIT


# AC7 -------------------------------------------------------------------------------------------


def test_tools_list_shows_only_list_accounts(mcp_client, mcp_on, sw_db, sw_people, sw_client):
    who = sw_people("Tools", "List")
    sw_post(sw_client, who, "/accounts/", {"name": "Mine", "account_type": "checking", "balance": 1})
    for scopes in ("read", "read,write"):
        token = token_for(sw_db, who, scopes)
        r = rpc(mcp_client, "tools/list", {}, headers=bearer(token))
        assert r.status_code == 200, r.text
        listed = r.json()["result"]["tools"]
        assert [t["name"] for t in listed] == ["list_accounts"], scopes
        assert listed[0]["annotations"]["readOnlyHint"] is True
        assert not listed[0]["inputSchema"].get("properties")
        assert call_tool(mcp_client, name="ping", headers=bearer(token)).json()["result"]["isError"] is True
        _, _, payload = tool(mcp_client, token)
        assert [x["name"] for x in payload["accounts"]] == ["Mine"]


# AC10 ------------------------------------------------------------------------------------------


def test_list_accounts_turns_an_unhandled_route_error_into_a_tool_error(mcp_client, mcp_on, sw_db, sw_people,
                                                                          sw_client, monkeypatch):
    from app.routers import accounts as accounts_router

    who = sw_people("Route", "Error")
    sw_post(sw_client, who, "/accounts/", {"name": "Mine", "account_type": "checking", "balance": 1})
    reached = []

    def broken(*args, **kwargs):
        reached.append(1)
        raise RuntimeError(f"{PRIVATE} internal detail /srv/secret/path")

    monkeypatch.setattr(accounts_router, "serialize_accounts", broken)
    r = call_tool(mcp_client, headers=bearer(token_for(sw_db, who)))
    assert reached == [1]
    assert r.status_code == 200, r.text
    body = r.json()
    assert "error" not in body
    result = body["result"]
    assert result["isError"] is True
    (content,) = result["content"]
    assert content["type"] == "text"
    assert content["text"] == ("Error executing tool list_accounts: "
                               "The accounts could not be read (HTTP 500). Try again later.")
    for leak in (PRIVATE, "internal detail", "RuntimeError", "Traceback", "File \"", "/srv/"):
        assert leak not in r.text, leak
