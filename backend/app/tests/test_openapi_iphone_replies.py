"""The ten other replies the iPhone reads are described and unchanged, and every nullable
value in the OpenAPI file is written so that Apple's Swift generator reads it (STU-968).

The world is its own and small: one owner with a card of each kind, two loans, a few
allocations, a Household tag, and a caller for each role.

The saved replies in ``data/openapi_iphone`` were captured from the code before this change.
``REPLIES_UPDATE=1`` rewrites them, on purpose only. The OpenAPI file is compared with the
one FastAPI writes from the same code, before ``core/openapi_nulls.py`` rewrites it.
"""
import copy
import difflib
import json
import os
import re
import uuid
from datetime import datetime
from pathlib import Path

import pytest

from app.tests import test_openapi_replies as replies_spec
from app.tests.conftest import sw_db_reachable, sw_post
from app.tests.fixtures import golden
from app.tests.fixtures.realistic import API, PASSWORD, REF, Caller, Realistic, pin_clock

needs_db = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")
UPDATE = os.environ.get("REPLIES_UPDATE") == "1"
SAVED = Path(__file__).resolve().parent / "data" / "openapi_iphone"

CALLERS = ("owner", "admin", "editor", "viewer", "household", "stranger")
# For the Household replies alone: one holding direct shares and the owner's Household grant,
# and one whose own Household tag is on nothing.
HOUSEHOLD_CALLERS = ("both", "empty")
MISSING = 999_999_999

# The reply each case answers, as the OpenAPI file keys it.
ROUTES = {
    "cards-credit": ("get", f"{API}/cards/credit"),
    "card-credit": ("get", f"{API}/cards/{{account_id}}/credit"),
    "statements": ("get", f"{API}/accounts/{{account_id}}/statements"),
    "loan-schedule": ("get", f"{API}/accounts/{{account_id}}/loan-schedule"),
    "progress": ("get", f"{API}/allocations/{{allocation_id}}/progress"),
    "goals": ("get", f"{API}/allocations/summary/goals"),
    "household-dashboard": ("get", f"{API}/household/{{sharer_id}}/dashboard"),
    "household-upcoming": ("get", f"{API}/household/{{sharer_id}}/upcoming"),
    "delete": ("delete", f"{API}/transactions/{{transaction_id}}"),
    "logout": ("post", f"{API}/auth/logout"),
}


# --- the world -----------------------------------------------------------------------------------

def _build(client, db, tag: str):
    """``(callers, ids of the accounts, allocations and rows the cases name)``."""
    from app.core.auth import get_password_hash
    from app.core.tags import ensure_household_tag
    from app.models.account import Account
    from app.models.account_share import AccountShare
    from app.models.budget_entry import BudgetEntry
    from app.models.tag_share import TagShare
    from app.models.user import User

    password = get_password_hash(PASSWORD)
    callers = {}
    for key in (*CALLERS, *HOUSEHOLD_CALLERS):
        user = User(email=f"{tag}-{key}@example.com", password_hash=password,
                    first_name=key.capitalize(), last_name="Phone", is_verified=True)
        db.add(user)
        db.commit()
        db.refresh(user)
        callers[key] = Caller(key, user.id, user.email, client)
    owner = callers["owner"]
    household = ensure_household_tag(db, owner.id).id
    db.commit()

    def post(path, body, who=owner):
        return sw_post(client, {"headers": who.headers}, path, body)

    def account(name, kind, balance=0, **extra):
        return post("/accounts/", {"name": name, "account_type": kind, "balance": balance,
                                   **extra})["id"]

    ids = {}
    ids["bank"] = account("Joint bank", "checking", 100_000, tag_ids=[household])
    ids["private"] = account("Private bank", "checking", 50_000)
    ids["card"] = account(
        "Shared card", "credit", credit_limit=50_000, billing_cycle_start=12,
        days_until_due_date=21, payment_account_id=ids["bank"], tag_ids=[household],
        minimum_due_rule={"version": 1, "preset": "custom", "base_percent": "5",
                          "floor": {"PHP": "500"}, "rounding": "half_up"})
    ids["linked"] = account("Second card", "credit", billing_cycle_start=20,
                            shares_limit_with_account_id=ids["card"])
    ids["bare"] = account("Bare card", "credit", due_date=None, days_until_due_date=21)
    ids["moved"] = account("Moved card", "credit", billing_cycle_start=15, credit_limit=1_000)
    ids["loan"] = account(
        "Car loan", "loan", -100_000, loan_kind="auto", loan_amortization="fixed",
        loan_annual_rate=12, loan_term_months=12, loan_payment_amount=10_000,
        loan_first_payment_date="2026-10-20", payment_account_id=ids["bank"],
        tag_ids=[household])
    ids["open_loan"] = account("Family loan", "loan", -5_000, loan_kind="personal")
    # Due dates but no payment amount: rows that owe an unknown amount.
    ids["unsized_loan"] = account("Uncle loan", "loan", -3_000, loan_kind="personal",
                                  loan_term_months=2, loan_first_payment_date="2026-12-01",
                                  tag_ids=[household])

    for user, name, role in (
        ("admin", "card", "admin"), ("admin", "linked", "admin"), ("admin", "bank", "admin"),
        ("admin", "loan", "admin"),
        ("editor", "card", "editor"), ("editor", "bank", "editor"), ("editor", "loan", "editor"),
        ("viewer", "card", "viewer"), ("viewer", "bank", "viewer"), ("viewer", "loan", "viewer"),
    ):
        db.add(AccountShare(account_id=ids[name], user_id=callers[user].id, role=role,
                            created_by=owner.id))
    for name, role in (("card", "admin"), ("bank", "viewer")):
        db.add(AccountShare(account_id=ids[name], user_id=callers["both"].id, role=role,
                            created_by=owner.id))
    for user in ("household", "both"):
        db.add(TagShare(tag_id=household, user_id=callers[user].id))
    ensure_household_tag(db, callers["empty"].id)
    db.commit()

    def txn(on, amount, kind, when, description, who=owner, **extra):
        return post("/transactions/", {
            "account_id": ids[on], "amount": amount, "transaction_type": kind,
            "transaction_date": f"{when}T00:00:00", "description": description, **extra}, who)["id"]

    def move(source, destination, amount, when, description, **extra):
        return txn(source, amount, "transfer", when, description,
                   transfer_from_account_id=ids[source],
                   transfer_to_account_id=ids[destination], **extra)

    # The shared card: two closed statements, a late posting, a payment, a credit, a charge
    # with no description, an estimated and an unconvertible charge, and a planned payment.
    txn("card", 3_000, "debit", "2026-09-20", "Old charge")
    txn("card", 1_200, "debit", "2026-10-11", "Posted late", posting_date="2026-10-14T00:00:00")
    ids["charge"] = txn("card", 800, "debit", "2026-10-25", None)
    txn("card", 100, "credit", "2026-11-02", "Refund")
    txn("card", 20, "debit", "2026-11-05", "Dollar charge", currency="USD", is_posted=False)
    txn("card", 9, "debit", "2026-11-06", "Euro charge", currency="EUR", is_posted=False)
    move("bank", "card", 1_000, "2026-10-28", "Card payment")
    move("bank", "card", 500, "2026-11-20", "Planned card payment", is_posted=False)
    txn("linked", 400, "debit", "2026-11-01", "Second card charge")
    # Rows to delete: one the owner deletes, one the editor made and deletes.
    ids["mine"] = txn("private", 250, "debit", "2026-11-09", "Groceries")
    ids["editors"] = txn("bank", 75, "debit", "2026-11-10", "Editor snack",
                         who=callers["editor"])
    # Household rows outside its accounts, and one across the edge of them.
    move("private", "card", 300, "2026-11-25", "From a private bank", is_posted=False)

    def entry(name, amount, when, on, **extra):
        return post("/budget-entries/", {
            "name": name, "amount": amount, "cadence": "monthly", "entry_type": "expense",
            "next_occurrence": f"{when}T00:00:00", "account_id": ids[on], **extra})["id"]

    entry("Streaming", 500, "2026-10-03", "card", billing_kind="subscription")
    entry("Upcoming bill", 700, "2026-11-18", "card")
    entry("Phone plan", 900, "2026-10-05", "card", end_mode="after_occurrences",
          max_occurrences=6)
    entry("Power", 600, "2026-11-22", "bank")
    entry("Old rent", 1_500, "2026-11-01", "bank")
    entry("Dollar plan", 12, "2026-11-19", "bank", currency="USD")
    entry("Family dinner", 350, "2026-11-21", "private", tag_ids=[household])
    entry("Private to shared", 450, "2026-11-23", "private",
          transfer_to_account_id=ids["bank"])
    db.expire_all()
    db.query(BudgetEntry).filter(BudgetEntry.user_id == owner.id,
                                 BudgetEntry.name == "Phone plan").update(
        {"installment_reviewed_at": REF}, synchronize_session=False)
    db.commit()

    # A printed minimum on the older statement, and a moved close on a card with no rows.
    r = client.put(f"{API}/cards/{ids['card']}/statements/2026-10-12/minimum-due",
                   json={"amount": 750}, headers=owner.headers)
    assert r.status_code == 200, r.text
    r = client.post(f"{API}/cards/{ids['moved']}/statements/2026-10-15/dates",
                    json={"close": "2026-10-16", "dry_run": False}, headers=owner.headers)
    assert r.status_code == 200, r.text

    # A recorded loan payment.
    move("bank", "loan", 9_000, "2026-10-20", "Loan payment", transfer_fee=1_000)

    def allocation(name, kind, **extra):
        return post("/allocations/", {"name": name, "allocation_type": kind, **extra})["id"]

    ids["savings"] = allocation("Rainy day", "savings", account_id=ids["bank"],
                                target_amount=200_000, target_date="2027-06-01T00:00:00",
                                configuration={"goal_mode": "target_balance"})
    ids["budget"] = allocation("Food", "budget", account_id=ids["bank"], target_amount=5_000,
                               period_frequency="monthly", period_start="2026-11-01T00:00:00",
                               period_end="2026-11-30T23:59:59")
    ids["goal"] = allocation("Holiday", "goal", account_id=ids["bank"], target_amount=90_000,
                             current_amount=10_000, monthly_target=5_000,
                             target_date="2027-03-01T00:00:00")
    ids["open_goal"] = allocation("Someday", "goal", account_id=ids["bank"])
    db.expire_all()
    assert db.get(Account, ids["moved"]) is not None
    return callers, ids


# --- the requests --------------------------------------------------------------------------------

class _RefDay(datetime):
    """The allocation handler reads ``datetime.now()`` itself, which ``pin_clock`` does
    not reach; with this in its module, ``days_remaining`` counts from ``REF``."""

    @classmethod
    def now(cls, tz=None):
        return REF


def _reads(ids, callers):
    """``{(endpoint, case): (caller or None, path)}``."""
    owner = callers["owner"].id
    out = {}

    def add(endpoint, case, caller, path):
        out[(endpoint, f"{caller or 'anonymous'} {case}")] = (caller, path)

    for caller in (*CALLERS, None):
        add("cards-credit", "list", caller, "/cards/credit")
        add("card-credit", "card", caller, f"/cards/{ids['card']}/credit")
        add("statements", "card", caller, f"/accounts/{ids['card']}/statements")
        add("loan-schedule", "loan", caller, f"/accounts/{ids['loan']}/loan-schedule")
        add("progress", "goal", caller, f"/allocations/{ids['goal']}/progress")
        add("household-dashboard", "of owner", caller, f"/household/{owner}/dashboard")
        add("household-upcoming", "of owner", caller, f"/household/{owner}/upcoming")
    for caller in ("owner", "stranger", None):
        add("goals", "summary", caller, "/allocations/summary/goals")
    for card in ("linked", "bare", "moved"):
        add("card-credit", card, "owner", f"/cards/{ids[card]}/credit")
        add("statements", card, "owner", f"/accounts/{ids[card]}/statements")
    add("loan-schedule", "open-ended", "owner", f"/accounts/{ids['open_loan']}/loan-schedule")
    for caller in ("owner", "household"):
        add("loan-schedule", "no payment amount", caller,
            f"/accounts/{ids['unsized_loan']}/loan-schedule")
    for name in ("savings", "budget", "open_goal"):
        add("progress", name, "owner", f"/allocations/{ids[name]}/progress")
    for endpoint, view in (("household-dashboard", "dashboard"),
                           ("household-upcoming", "upcoming")):
        add(endpoint, "of owner", "both", f"/household/{owner}/{view}")
        add(endpoint, "of self", "empty", f"/household/{callers['empty'].id}/{view}")
    for caller in ("stranger", "editor"):
        add("household-dashboard", "of self", caller, f"/household/{callers[caller].id}/dashboard")
        add("household-upcoming", "of self", caller, f"/household/{callers[caller].id}/upcoming")
    for endpoint, path in (
        ("card-credit", "/cards/{}/credit"), ("statements", "/accounts/{}/statements"),
        ("loan-schedule", "/accounts/{}/loan-schedule"), ("progress", "/allocations/{}/progress"),
        ("household-dashboard", "/household/{}/dashboard"),
        ("household-upcoming", "/household/{}/upcoming"),
    ):
        add(endpoint, "missing", "owner", path.format(MISSING))
        add(endpoint, "invalid id", "owner", path.format("abc"))
    add("card-credit", "not a card", "owner", f"/cards/{ids['bank']}/credit")
    add("statements", "not a card", "owner", f"/accounts/{ids['bank']}/statements")
    add("loan-schedule", "not a loan", "owner", f"/accounts/{ids['bank']}/loan-schedule")
    add("household-upcoming", "invalid days", "owner", f"/household/{owner}/upcoming?days=0")
    return out


def _deletes(client, ids, callers, record):
    """Refusals first, then the two allowed deletes, each with its side effects."""
    owner = callers["owner"]

    def state():
        return {
            **{name: client.get(f"{API}/accounts/{ids[name]}", headers=owner.headers)
               .json()["balance"] for name in ("bank", "private")},
            **{name: client.get(f"{API}/transactions/{ids[name]}", headers=owner.headers)
               .status_code for name in ("mine", "editors")},
        }

    def delete(case, caller, target):
        client.cookies.clear()
        r = client.delete(f"{API}/transactions/{target}",
                          headers=callers[caller].headers if caller else {})
        record("delete", f"{caller or 'anonymous'} {case}", r, after=state())

    for caller in ("viewer", "household", "stranger", None):
        delete("refused", caller, ids["mine"])
    delete("editor on the owner's row", "editor", ids["mine"])
    delete("missing", "owner", MISSING)
    delete("invalid id", "owner", "abc")
    delete("own row", "owner", ids["mine"])
    delete("own row", "editor", ids["editors"])
    delete("already gone", "owner", ids["mine"])


def _logouts(client, callers, record):
    """Without a token, with one in the body or the cookie, and with a body that is no body."""
    from app.core.config import settings

    cookie = settings.REFRESH_COOKIE_NAME

    def login():
        client.cookies.clear()
        r = client.post(f"{API}/auth/login",
                        json={"email": callers["owner"].email, "password": PASSWORD})
        assert r.status_code == 200, r.text
        token = r.json().get("refresh_token") or r.cookies.get(cookie)
        assert token
        client.cookies.clear()
        return token

    def refresh(token):
        client.cookies.clear()
        return client.post(f"{API}/auth/refresh", json={"refresh_token": token}).status_code

    def logout(case, token=None, **kwargs):
        client.cookies.clear()
        if kwargs.pop("as_cookie", False):
            kwargs["headers"] = {"Cookie": f"{cookie}={token}"}
        r = client.post(f"{API}/auth/logout", **kwargs)
        cleared = re.sub(r"expires=[^;]+", "expires=<now>", r.headers.get("set-cookie", ""))
        client.cookies.clear()
        after = {"set-cookie": cleared}
        if token:
            after["refresh afterwards"] = refresh(token)
        record("logout", case, r, after=after)

    logout("no token")
    token = login()
    logout("token in the body", token, json={"refresh_token": token})
    token = login()
    logout("token in the cookie", token, as_cookie=True)
    logout("unknown token", json={"refresh_token": "no-such-token"})
    logout("invalid body", json={"refresh_token": 5})


@pytest.fixture(scope="module")
def replies(sw_client):
    """``{(endpoint, case): (status, raw JSON body, comparable record)}``, made once."""
    from app.core.database import SessionLocal
    from app.routers import allocations

    out = {}
    db = SessionLocal()
    patch = pytest.MonkeyPatch()
    callers = {}
    try:
        with golden.bands(db) as bands:
            pin_clock(patch, REF)
            patch.setattr(allocations, "datetime", _RefDay)
            tag = f"phone-{os.getpid()}-{datetime.now().timestamp():.0f}"
            try:
                callers, ids = _build(sw_client, db, tag)

                def record(endpoint, case, r, after=None):
                    content = r.content
                    if endpoint == "household-dashboard" and r.status_code == 200:
                        # Its accounts come from a query without an order.
                        body = r.json()
                        body["accounts"].sort(key=lambda a: a["name"])
                        content = json.dumps(body).encode()
                    text = golden.canonical(r.status_code, content, bands)
                    saved = json.loads(text)
                    if after is not None:
                        saved["after"] = after
                    assert (endpoint, case) not in out
                    out[(endpoint, case)] = (r.status_code, r.json(), saved)

                for (endpoint, case), (caller, path) in _reads(ids, callers).items():
                    sw_client.cookies.clear()
                    record(endpoint, case, sw_client.get(
                        f"{API}{path}", headers=callers[caller].headers if caller else {}))
                _deletes(sw_client, ids, callers, record)
                _logouts(sw_client, callers, record)
            finally:
                patch.undo()
                sw_client.cookies.clear()
                if callers:
                    Realistic(REF.date(), callers, {}, {}, [], 0, 0.0).remove(db)
    finally:
        db.close()
    return out


def _dump(value) -> str:
    return json.dumps(value, indent=1, sort_keys=True, ensure_ascii=False) + "\n"


# --- AC3: nothing else changed -------------------------------------------------------------------

@needs_db
def test_iphone_replies_unchanged(replies):
    files = {endpoint: {case: saved for (e, case), (_, _, saved) in replies.items()
                        if e == endpoint} for endpoint in ROUTES}
    if UPDATE:
        SAVED.mkdir(parents=True, exist_ok=True)
        for endpoint, cases in files.items():
            (SAVED / f"{endpoint}.json").write_text(_dump(cases), encoding="utf-8")
    for endpoint, cases in files.items():
        got, want = _dump(cases), (SAVED / f"{endpoint}.json").read_text(encoding="utf-8")
        if got != want:
            diff = "".join(list(difflib.unified_diff(
                want.splitlines(True), got.splitlines(True), "saved", "now", n=4))[:80])
            pytest.fail(f"{endpoint}: the replies differ from the saved file\n{diff}")


# --- AC1: the ten are described ------------------------------------------------------------------

DESCRIBED = {
    "cards-credit": "CardCreditList", "card-credit": "CardCreditDetail",
    "statements": "AccountStatements", "loan-schedule": "LoanSchedule",
    "progress": "AllocationProgress", "goals": "GoalsSummary",
    "household-dashboard": "HouseholdDashboard", "household-upcoming": "HouseholdUpcoming",
    # The delete's is STU-965's: its own reply, or a repeat's short answer.
    "delete": "TransactionDeleted|ChangeOutcome", "logout": "MessageReply",
}


def test_iphone_replies_are_described():
    spec = replies_spec._openapi()
    assert DESCRIBED.keys() == ROUTES.keys()
    for endpoint, name in DESCRIBED.items():
        method, path = ROUTES[endpoint]
        schema = dict(replies_spec._success_schema(spec, method, path))
        schema.pop("title", None)
        refs = [{"$ref": f"#/components/schemas/{n}"} for n in name.split("|")]
        expected = refs[0] if len(refs) == 1 else {"oneOf": refs}
        assert schema == expected, (method, path, schema)
        assert replies_spec._loose_parts(spec, schema, name, set()) == [], (method, path)
        assert (method.upper(), path) not in replies_spec.UNDESCRIBED


def test_no_reply_is_closed():
    """An app built from the file must still read a reply that later gains a field, so no
    success reply forbids one. A request keeps its refusal of unknown fields."""
    spec = replies_spec._openapi()
    schemas = spec["components"]["schemas"]
    closed: set = set()

    def walk(node, at, seen):
        if isinstance(node, list):
            for value in node:
                walk(value, at, seen)
        if not isinstance(node, dict):
            return
        if node.get("additionalProperties") is False:
            closed.add(at)
        if "$ref" in node:
            name = node["$ref"].rsplit("/", 1)[1]
            if name not in seen:
                seen.add(name)
                walk(schemas[name], f"{at} {name}", seen)
        for value in node.values():
            walk(value, at, seen)

    for method, path, operation in replies_spec._operations(spec):
        for code, response in operation["responses"].items():
            if code.startswith("2"):
                walk(response.get("content", {}), f"{method.upper()} {path}", set())
    assert sorted(closed) == []
    assert schemas["MinimumDueRule-Input"]["additionalProperties"] is False


# --- AC2: real replies fit -----------------------------------------------------------------------

def _checker(spec, endpoint):
    """``replies_spec``'s strict validator, which also wants an offset on a ``date-time``
    (Apple's decoder does; jsonschema alone checks it only with another package)."""
    from jsonschema import FormatChecker

    formats = FormatChecker()

    @formats.checks("date-time", raises=ValueError)
    def _with_offset(value):
        return not isinstance(value, str) or datetime.fromisoformat(value).tzinfo is not None

    return replies_spec._validator(spec, *ROUTES[endpoint]).evolve(format_checker=formats)


@needs_db
def test_iphone_replies_fit_for_every_role(replies):
    spec = replies_spec._openapi()
    checkers = {endpoint: _checker(spec, endpoint) for endpoint in ROUTES}
    fitted: dict = {}
    for (endpoint, case), (status, body, _) in replies.items():
        if status != 200:
            continue
        errors = [f"{list(e.absolute_path)}: {e.message[:300]}"
                  for e in checkers[endpoint].iter_errors(body)]
        assert errors == [], (endpoint, case, errors[:5])
        fitted.setdefault(endpoint, {})[case] = body
    assert fitted.keys() == ROUTES.keys()

    # The cases the description has to hold were really among them.
    detail = fitted["card-credit"]
    assert detail["owner card"]["credit"] and detail["admin card"]["credit"]
    assert detail["owner bare"]["credit"] is None and detail["owner bare"]["open_cycle"] is None
    assert detail["owner bare"]["statements"] == [] and detail["owner linked"]["rule"] is None
    assert detail["owner moved"]["statements"][0]["dates_only"] is True
    assert "dates_only" not in detail["owner card"]["statements"][0]
    assert fitted["cards-credit"]["stranger list"] == {"items": []}
    statements = fitted["statements"]
    assert {statements[f"{c} card"]["view"] for c in ("owner", "admin", "editor")} == {"full"}
    assert {statements[f"{c} card"]["view"] for c in ("viewer", "household")} == {"limited"}
    loans = fitted["loan-schedule"]
    assert loans["editor loan"]["annual_rate"] is None and loans["owner loan"]["annual_rate"]
    assert {loans[f"{c} loan"]["view"] for c in ("viewer", "household")} == {"limited"}
    assert loans["owner open-ended"]["payments_left"] is None
    assert loans["owner no payment amount"]["upcoming"][0]["payment"] is None
    assert loans["household no payment amount"]["rows"][0]["amount"] is None
    assert fitted["goals"]["stranger summary"]["goals"] == []
    assert "current_amount_source" in fitted["progress"]["owner savings"]
    assert "current_amount_source" not in fitted["progress"]["owner goal"]
    assert fitted["progress"]["owner goal"]["days_remaining"] > 0
    shared = fitted["household-dashboard"]["household of owner"]
    assert {a["my_role"] for a in shared["accounts"]} == {"tag_viewer"} and shared["upcoming"]
    assert fitted["household-upcoming"]["household of owner"]["items"]
    # Direct shares and the Household grant at once: both account shapes in one list.
    combined = fitted["household-dashboard"]["both of owner"]
    assert {a["my_role"] for a in combined["accounts"]} == {"admin", "viewer", "tag_viewer"}
    assert any(a.get("minimum_due_rule") for a in combined["accounts"])
    assert fitted["household-upcoming"]["both of owner"]["items"]
    empty = fitted["household-dashboard"]["empty of self"]
    assert empty["accounts"] == [] and empty["upcoming"] == []
    assert fitted["household-upcoming"]["empty of self"]["items"] == []

    # A Limited statement or schedule does not pass with a full one's fields added.
    for endpoint, case, extra in (("statements", "viewer card", {"account_id": 1}),
                                  ("loan-schedule", "viewer loan", {"annual_rate": 1.0})):
        assert not checkers[endpoint].is_valid({**fitted[endpoint][case], **extra})
    # ... and the ``date-time`` check bites.
    row = copy.deepcopy(statements["viewer card"])
    row["statements"][0]["lines"][0]["date"] = "2026-09-20T00:00:00"
    assert not checkers["statements"].is_valid(row)


@needs_db
def test_a_repeated_delete_fits_too(sw, sw_client):
    """The short answer a repeated delete gets (STU-965), closed like the other replies."""
    who = sw["a"]
    account = sw_post(sw_client, who, "/accounts/",
                      {"name": "Repeat bank", "account_type": "checking", "balance": 500})
    row = sw_post(sw_client, who, "/transactions/", {
        "account_id": account["id"], "amount": 25, "transaction_type": "debit",
        "transaction_date": "2026-11-02T00:00:00", "description": "Sent twice"})
    url = f"{API}/transactions/{row['id']}?expected_updated_at=null"
    headers = {**who["headers"], "Idempotency-Key": str(uuid.uuid4())}
    first, again = [sw_client.delete(url, headers=headers) for _ in range(2)]
    assert (first.status_code, again.status_code) == (200, 200), (first.text, again.text)
    assert again.json() == {"outcome": "deleted", "id": row["id"], "updated_at": None}

    checker = _checker(replies_spec._openapi(), "delete")
    for body in (first.json(), again.json()):
        assert list(checker.iter_errors(body)) == []
        assert not checker.is_valid({**body, "extra": 1})


# --- AC4: "may be null", in a form the generator reads -------------------------------------------

_NULL_ONLY = ({"type": "null"}, {"type": ["null"]}, {"const": None}, {"enum": [None]})


def _unreadable(node, at="", out=None) -> list:
    """Where ``node`` says "may be null" with a shape that is only null."""
    out = [] if out is None else out
    if isinstance(node, dict):
        if node.get("type") in ("null", ["null"]) or any(
                option in _NULL_ONLY for key in ("anyOf", "oneOf")
                for option in (node.get(key) if isinstance(node.get(key), list) else [])):
            out.append(at)
        for key, value in node.items():
            _unreadable(value, f"{at}/{key}", out)
    elif isinstance(node, list):
        for i, value in enumerate(node):
            _unreadable(value, f"{at}/{i}", out)
    return out


def _before_the_rewrite() -> dict:
    """The app's OpenAPI document as FastAPI writes it, without ``readable_nulls``."""
    from fastapi import FastAPI

    from app.main import app

    published, app.openapi_schema = app.openapi_schema, None
    try:
        return FastAPI.openapi(app)
    finally:
        app.openapi_schema = published


def test_nullable_values_use_the_readable_form(sw_client):
    from app.main import app

    spec = app.openapi()
    assert _unreadable(spec) == []
    # It does find them: before the rewrite there are hundreds.
    assert len(_unreadable(_before_the_rewrite())) > 500
    # What is served, and /docs, use the same document.
    assert sw_client.get(f"{API}/openapi.json").json() == spec
    assert sw_client.get("/docs").status_code == 200


_ANNOTATIONS = {"title", "description", "examples", "default"}


def _alternatives(doc, schema, seen) -> list:
    """``[(type, keywords, children)]``: what ``schema`` accepts, ``$ref``s followed and
    "may be null" one alternative of type "null", however it was written."""
    rest = {k: v for k, v in schema.items() if k not in _ANNOTATIONS}
    if "$ref" in rest:
        name = rest.pop("$ref").rsplit("/", 1)[1]
        assert not rest, (name, rest)
        if name in seen:
            return [("recursive", {"name": name.removesuffix("OrNull")}, {})]
        return _alternatives(doc, doc["components"]["schemas"][name], seen | {name})
    for key in ("anyOf", "oneOf"):
        if key in rest:
            options = rest.pop(key)
            mapping = rest.pop("discriminator", None)
            assert not rest, (key, rest)
            out = [a for option in options for a in _alternatives(doc, option, seen)]
            if len([a for a in out if a[0] != "null"]) > 1:
                extra = {"union": key, "by": mapping and mapping["propertyName"]}
                out = [(t, k if t == "null" else {**k, **extra}, c) for t, k, c in out]
            return out
    types = rest.pop("type", None)
    if types is None:
        return [("any", rest, {})]
    children = {}
    if "properties" in rest:
        children.update({f".{n}": (s, seen) for n, s in rest.pop("properties").items()})
    for key in ("items", "additionalProperties"):
        if isinstance(rest.get(key), dict):
            children[f"[{key}]"] = (rest.pop(key), seen)
    if "required" in rest:
        rest["required"] = sorted(rest["required"])
    allowed = None
    if "const" in rest:
        allowed = [rest.pop("const")]
    if "enum" in rest:
        allowed = rest.pop("enum")
    out = []
    for kind in types if isinstance(types, list) else [types]:
        if kind == "null":
            if allowed is None or None in allowed:
                out.append(("null", {}, {}))
        else:
            values = {} if allowed is None else {"enum": [v for v in allowed if v is not None]}
            out.append((kind, {**rest, **values}, children))
    return out


def _places(doc, schema, at, out, seen=frozenset()) -> None:
    """``out[place]``: the default there and what it accepts, and so on inwards."""
    found = _alternatives(doc, schema, seen)
    kinds = [kind for kind, _, _ in found]
    accepts = {}
    for i, (kind, keywords, children) in enumerate(found):
        # A second of a kind is numbered among its own kind, so where null sits does not matter.
        label = kind if kinds.count(kind) == 1 or kind == "null" else f"{kind}#{kinds[:i].count(kind)}"
        accepts[label] = keywords
        for step, (child, child_seen) in children.items():
            _places(doc, child, f"{at}<{label}>{step}", out, child_seen)
    out[at] = {"accepts": accepts,
               **({"default": schema["default"]} if "default" in schema else {})}


def _every_place(doc: dict) -> dict:
    """Every parameter, request body, reply and header of ``doc``, inwards."""
    out: dict = {}
    for method, path, operation in replies_spec._operations(doc):
        here = f"{method.upper()} {path}"
        for parameter in operation.get("parameters", []):
            at = f"{here} {parameter['in']} {parameter['name']}"
            out[f"{at} required"] = parameter.get("required", False)
            _places(doc, parameter["schema"], at, out)
        body = operation.get("requestBody")
        if body:
            out[f"{here} body required"] = body.get("required", False)
            for media, content in body["content"].items():
                _places(doc, content["schema"], f"{here} body {media}", out)
        for code, response in operation["responses"].items():
            out[f"{here} {code}"] = sorted(response.get("content", {}))
            for media, content in response.get("content", {}).items():
                _places(doc, content.get("schema", {}), f"{here} {code} {media}", out)
            for name, header in response.get("headers", {}).items():
                _places(doc, header.get("schema", {}), f"{here} {code} header {name}", out)
    return out


def _changed(before: dict, after: dict) -> list:
    """The places that are gone, new, or say something else in ``after``."""
    return [f"{at}: {before.get(at, 'not there')} -> {after.get(at, 'gone')}"
            for at in sorted(before.keys() | after.keys())
            if at not in before or at not in after or before[at] != after[at]]


def test_nullable_and_required_are_kept():
    before = _every_place(_before_the_rewrite())
    spec = replies_spec._openapi()
    after = _every_place(spec)
    assert len(before) > 3000
    assert _changed(before, after)[:10] == []

    # It does notice a lost null, limit, default, format, choice or requirement, and a
    # property that is gone or new.
    def broken(change) -> list:
        document = copy.deepcopy(spec)
        change(document["components"]["schemas"])
        return _changed(before, _every_place(document))

    def create(schemas):
        return schemas["AccountCreate"]["properties"]

    for change in (
        lambda s: create(s)["credit_limit"].update(type="number"),  # null
        lambda s: create(s)["credit_limit"].pop("minimum"),  # limit
        lambda s: create(s)["days_until_due_date"].pop("default"),  # default
        lambda s: create(s)["loan_first_payment_date"].pop("format"),  # format
        lambda s: create(s)["bank"]["enum"].remove("bdo"),  # choice
        lambda s: create(s)["bank"]["enum"].remove(None),  # null of a choice
        lambda s: s["AccountCreate"]["required"].remove("name"),  # requirement
        lambda s: create(s).pop("description"),  # a property gone
        lambda s: create(s).update(extra={"type": "string"}),  # a property added
        lambda s: s["CurrencyTypeOrNull"].update(type="string"),  # null of a shared shape
    ):
        assert broken(change) != []
