"""The replies the main screens read are described in OpenAPI, and unchanged (STU-967).

The world is the golden one (``golden.golden_world``: the realistic dataset, clock
pinned to ``realistic.REF``) with rows added so every described branch has a real
reply: estimated and unconverted money, autopay cash entries and loans (a held
loan naming its payment, one with nothing to name), an installment posting on its
own, goals and a wishlist.

The saved replies in ``data/openapi_replies`` were captured from the code before
the replies were described, on the same world. ``REPLIES_UPDATE=1`` rewrites them
(only on purpose, at a reference commit).
"""
import difflib
import json
import os
import subprocess
import sys
from datetime import timedelta
from pathlib import Path

import pytest

from app.tests.conftest import sw_db_reachable
from app.tests.fixtures import golden
from app.tests.fixtures.realistic import API, REF, add_wishlist_and_goals

needs_db = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")
UPDATE = os.environ.get("REPLIES_UPDATE") == "1"
SAVED = Path(__file__).resolve().parent / "data" / "openapi_replies"
CALLERS = golden.GOLDEN_CALLERS
TODAY = REF.date()

# Bindings derived from a database-stamped ``updated_at``: they move between builds.
STAMPED = ("entry_version", "review_token")


def _day(offset: int) -> str:
    return f"{(TODAY + timedelta(days=offset)).isoformat()}T00:00:00"


def _extend(client, db, world) -> None:
    """Rows on top of the realistic dataset (see the module docstring)."""
    from app.core.tags import ensure_household_tag
    from app.models.account import Account
    from app.models.budget_entry import BudgetEntry
    from app.tests.conftest import sw_post

    owner = {"headers": world.callers["owner"].headers}
    acc = world.accounts

    def post(path, body):
        return sw_post(client, owner, path, body)["id"]

    def account(name, kind, balance, **extra):
        return post("/accounts/", {"name": name, "account_type": kind, "balance": balance,
                                   **extra})

    def entry(name, amount, when, on, **extra):
        extra.setdefault("entry_type", "expense")
        return post("/budget-entries/", {
            "name": name, "amount": amount, "cadence": "monthly",
            "next_occurrence": when, "account_id": on, **extra})

    def planned(source, destination, amount, when, description, **extra):
        post("/transactions/", {
            "account_id": source, "transfer_from_account_id": source,
            "transfer_to_account_id": destination, "amount": amount,
            "transaction_type": "transfer", "transaction_date": when,
            "description": description, "is_posted": False, **extra})

    # Money in other currencies: estimated at the stored rate, and with no rate.
    dollars = account("Dollar bank", "savings", 2_000, currency="USD")
    entry("Dollar subscription", 15, _day(4), acc["bank0"], currency="USD")
    entry("Euro subscription", 9, _day(5), acc["bank0"], currency="EUR")
    planned(acc["bank0"], dollars, 5_800, _day(7), "Buy dollars", received_amount=100)

    # Loans on autopay: one held by a planned payment, one for want of funds.
    def loan(name, paying):
        return account(name, "loan", -100_000, loan_kind="auto", loan_amortization="fixed",
                       loan_annual_rate=12, loan_term_months=12, loan_payment_amount=10_000,
                       loan_first_payment_date=(TODAY - timedelta(days=5)).isoformat(),
                       payment_account_id=paying)

    held = loan("Held loan", acc["bank0"])
    broke = loan("Short loan", account("Empty bank", "checking", 100))
    planned(acc["bank1"], held, 4_000, _day(5), "Planned loan payment")

    cash = entry("Autopay rent", 1_200, _day(-3), acc["bank2"])

    # A move from the overflow account, a card sharing Card A's limit, a planned card
    # payment, and missed occurrences (a card's and a bank's) with pending linked rows.
    thin = account("Thin bank", "checking", 500)
    entry("Overflowing bill", 2_000, _day(3), thin, overflow_account_id=acc["savings0"])
    account("Card E", "credit", 0, billing_cycle_start=12, days_until_due_date=21,
            shares_limit_with_account_id=acc["card_a"], payment_account_id=acc["bank0"])
    planned(acc["bank0"], acc["card_a"], 1_000, _day(6), "Planned card payment")
    streaming = entry("Streaming", 500, _day(-40), acc["card_a"], billing_kind="subscription")
    water = entry("Water", 700, _day(-40), acc["bank0"])
    for entry_id, on in ((streaming, acc["card_a"]), (water, acc["bank0"])):
        post("/transactions/", {
            "account_id": on, "amount": 500, "transaction_type": "debit",
            "transaction_date": _day(-9), "description": "Pending linked charge",
            "is_posted": False, "budget_entry_id": entry_id})
    planned(acc["bank0"], acc["card_a"], 250, _day(-2), "Overdue card payment")
    entry("Monthly saving", 1_000, _day(8), acc["bank0"],
          transfer_to_account_id=acc["savings1"])
    entry("Dollar installment", 20, _day(11), acc["card_b"], currency="USD",
          end_mode="after_occurrences", max_occurrences=6)
    # A debit on an account the household member cannot see, under the Household tag.
    household = ensure_household_tag(db, world.callers["owner"].id).id
    db.commit()
    post("/transactions/", {
        "account_id": acc["bank1"], "amount": 321, "transaction_type": "debit",
        "transaction_date": _day(-1), "description": "Household groceries",
        "tag_ids": [household]})
    # A pending debit with nothing written on it, on a bank and on a card the viewer
    # sees Limited: their rows name it null.
    for on in (acc["bank0"], acc["card_d"]):
        post("/transactions/", {
            "account_id": on, "amount": 75, "transaction_type": "debit",
            "transaction_date": _day(-4), "is_posted": False})
    unreviewed = entry("Unreviewed installment", 800, _day(-40), acc["card_b"],
                       end_mode="after_occurrences", max_occurrences=6)
    db.expire_all()
    for loan_id in (held, broke):
        db.get(Account, loan_id).auto_post_enabled = True
    db.get(BudgetEntry, cash).auto_post_enabled = True
    installment = db.query(BudgetEntry).filter(
        BudgetEntry.user_id == world.callers["owner"].id,
        BudgetEntry.name == "Installment 0").one()
    installment.installment_reviewed_at = REF
    installment.auto_post_enabled = True
    db.get(BudgetEntry, unreviewed).installment_reviewed_at = None
    db.commit()
    add_wishlist_and_goals(db, world)


def _requests(world, caller: str):
    """``[(name, method, path, body)]`` in the order made (the pins change between)."""
    acc = world.accounts
    pins = {
        "owner": ["loan", "bank0", "card_a", "card_b", "wallet", "savings0"],
        "editor": ["card_a", "bank0"],
        "viewer": ["bank0", "card_d"],
    }.get(caller, [])
    out = [
        ("quick-default", "GET", "/dashboard/quick-balances", None),
        ("quick-put", "PUT", "/dashboard/quick-balances",
         {"account_ids": [acc[k] for k in pins]}),
        ("quick-pinned", "GET", "/dashboard/quick-balances", None),
        ("timeline", "GET", "/forecast/timeline", None),
        ("summary", "GET", "/transactions/summary/period", None),
        ("summary-window", "GET", "/transactions/summary/period?start_date=2026-10-01T00:00:00"
                                  "&end_date=2026-11-30T23:59:59", None),
        ("summary-empty", "GET", "/transactions/summary/period?end_date=1999-01-01T00:00:00",
         None),
        ("snapshot", "GET", "/dashboard/snapshot", None),
        ("due", "GET", "/dashboard/due", None),
    ]
    if caller == "owner":
        out.insert(4, ("timeline-account", "GET",
                       f"/forecast/timeline?account_id={acc['bank0']}", None))
    return out


def _settle(node):
    """Blank the per-build bindings. Every list keeps the server's order."""
    if isinstance(node, dict):
        return {k: (golden.STAMPED if k in STAMPED and v is not None else _settle(v))
                for k, v in node.items()}
    if isinstance(node, list):
        return [_settle(v) for v in node]
    return node


HORIZONS = ("30d", "60d", "90d", "6m", "eoy")


def _horizon_requests(world, caller: str) -> list:
    """``[(name, query)]``: the timeline's named periods (STU-977), which have no saved
    reply, pooled and by account where the caller may, or by tag."""
    from app.core.tags import ensure_household_tag
    from app.core.database import SessionLocal

    out = [(h, f"horizon={h}") for h in HORIZONS]
    if caller in ("owner", "editor", "viewer"):
        out.append(("6m-account", f"horizon=6m&account_id={world.accounts['bank0']}"))
    if caller in ("owner", "household"):
        with SessionLocal() as db:
            tag = ensure_household_tag(db, world.callers["owner"].id).id
            db.commit()
        out.append(("eoy-tag", f"horizon=eoy&tag={tag}"))
    # With the spending estimate (STU-979) as well.
    return [*out, *((f"{name}-estimate", f"{query}&estimate=1") for name, query in out)]


@pytest.fixture(scope="module")
def replies(all_replies):
    """``{(caller, name): (status, raw JSON body, comparable text)}``, made once."""
    return all_replies[0]


@pytest.fixture(scope="module")
def horizon_replies(all_replies):
    """``{(caller, name): (status, raw JSON body)}`` of ``_horizon_requests``."""
    return all_replies[1]


@pytest.fixture(scope="module")
def all_replies(sw_client):
    from app.core.config import settings
    from app.core.database import SessionLocal
    from app.services import wishlist_projection

    patch = pytest.MonkeyPatch()
    patch.setattr(settings, "JOB_TOKEN", None)
    patch.setattr(wishlist_projection, "utc_now", lambda: REF)
    out, horizons = {}, {}
    try:
        with golden.golden_world(sw_client) as (world, callers, ids):
            db = SessionLocal()
            try:
                _extend(sw_client, db, world)
            finally:
                db.close()
            for key in CALLERS:
                for name, method, path, body in _requests(world, key):
                    r = sw_client.request(method, f"{API}{path}", json=body,
                                          headers=callers[key].headers)
                    text = golden.canonical(r.status_code, r.content, ids, as_sent=True)
                    text = json.dumps(_settle(json.loads(text)), indent=1, sort_keys=True,
                                      ensure_ascii=False) + "\n"
                    out[(key, name)] = (r.status_code, r.json(), text)
            for key in CALLERS:
                for name, query in _horizon_requests(world, key):
                    r = sw_client.get(f"{API}/forecast/timeline?{query}",
                                      headers=callers[key].headers)
                    horizons[(key, name)] = (r.status_code, r.json())
    finally:
        patch.undo()
    return out, horizons


# --- AC6: nothing else changed -------------------------------------------------------------------

@needs_db
def test_main_replies_unchanged(replies):
    if UPDATE:
        SAVED.mkdir(parents=True, exist_ok=True)
        for old in SAVED.glob("*.json"):
            old.unlink()
        for (caller, name), (_, _, text) in replies.items():
            (SAVED / f"{caller}--{name}.json").write_text(text, encoding="utf-8")
    assert sorted(f"{c}--{n}" for c, n in replies) == sorted(p.stem for p in SAVED.glob("*.json"))
    for (caller, name), (status, _, got) in replies.items():
        assert status == 200, (caller, name, status, got)
        want = (SAVED / f"{caller}--{name}.json").read_text(encoding="utf-8")
        if got != want:
            diff = "".join(list(difflib.unified_diff(
                want.splitlines(True), got.splitlines(True), "saved", "now", n=4))[:80])
            pytest.fail(f"{caller} {name}: the reply differs from its saved file\n{diff}")
    # The saved replies really do tell the three states of ``blocking_payment`` apart,
    # in both lists compared with both autopay lists filled.
    for name in ("snapshot", "due"):
        body = replies[("owner", name)][1]
        assert body["installment_auto_post"]
        rows = {row["name"]: row for row in body["autopay_due"]}
        assert "blocking_payment" not in rows["Autopay rent"]
        assert rows["Short loan"]["blocking_payment"] is None
        assert rows["Held loan"]["blocking_payment"]["description"] == "Planned loan payment"


@needs_db
def test_a_swapped_pair_of_same_day_events_is_a_change(replies):
    status, body, _ = replies[("owner", "timeline")]
    ids = golden.IdBands([], {})  # the replies' ids are below every band: kept as sent
    for events in (body["events"], body["by_currency"][0]["events"]):
        first = next(i for i in range(len(events) - 1)
                     if events[i]["date"] == events[i + 1]["date"])
        swapped = list(events)
        swapped[first:first + 2] = [events[first + 1], events[first]]

        def text(rows):
            return golden.canonical(status, json.dumps(rows).encode(), ids, as_sent=True)

        assert text(events) != text(swapped)


# --- the OpenAPI file ----------------------------------------------------------------------------

V1 = "/api/v1"
MAIN_REPLIES = {
    ("get", f"{V1}/dashboard/snapshot"): "DashboardSnapshot",
    ("get", f"{V1}/dashboard/due"): "DashboardDue",
    ("get", f"{V1}/dashboard/quick-balances"): "QuickBalances",
    ("put", f"{V1}/dashboard/quick-balances"): "QuickBalances",
    ("get", f"{V1}/forecast/timeline"): "ForecastTimeline",
    ("get", f"{V1}/transactions/summary/period"): "PeriodSummary",
}
# The request each saved reply answers, as the OpenAPI file keys it.
REPLY_ROUTES = {
    "snapshot": ("get", f"{V1}/dashboard/snapshot"),
    "due": ("get", f"{V1}/dashboard/due"),
    "quick-default": ("get", f"{V1}/dashboard/quick-balances"),
    "quick-pinned": ("get", f"{V1}/dashboard/quick-balances"),
    "quick-put": ("put", f"{V1}/dashboard/quick-balances"),
    "timeline": ("get", f"{V1}/forecast/timeline"),
    "timeline-account": ("get", f"{V1}/forecast/timeline"),
    "summary": ("get", f"{V1}/transactions/summary/period"),
    "summary-window": ("get", f"{V1}/transactions/summary/period"),
    "summary-empty": ("get", f"{V1}/transactions/summary/period"),
}

# Every operation whose success reply has no described body (STU-968 "Undescribed
# replies", less those described since). It only shrinks: a new endpoint describes
# its reply, and one that gets described leaves this list.
UNDESCRIBED = {
    ("DELETE", f"{V1}/accounts/{{account_id}}"),
    ("GET", f"{V1}/accounts/{{account_id}}/balance"),
    ("PUT", f"{V1}/accounts/{{account_id}}/loan-due-dates/{{day}}/date"),
    ("DELETE", f"{V1}/allocations/{{allocation_id}}"),
    ("GET", f"{V1}/auth/email-config"),
    ("POST", f"{V1}/auth/forgot-password"),
    ("DELETE", f"{V1}/auth/me"),
    ("POST", f"{V1}/auth/resend-verification"),
    ("POST", f"{V1}/auth/reset-password"),
    ("POST", f"{V1}/auth/verify-email"),
    ("PUT", f"{V1}/budget-entries/{{entry_id}}/occurrences/{{day}}/date"),
    ("PUT", f"{V1}/cards/{{account_id}}/statements/{{close_date}}/due-date"),
    ("PUT", f"{V1}/cards/{{account_id}}/statements/{{close_date}}/minimum-due"),
    ("DELETE", f"{V1}/categories/{{category_id}}"),
    ("GET", f"{V1}/data/export.csv"),
    ("GET", f"{V1}/data/export.json"),
    ("GET", f"{V1}/forecast/cashflow"),
    ("GET", f"{V1}/forecast/disposable"),
    ("GET", f"{V1}/forecast/upcoming"),
    ("GET", f"{V1}/transactions/{{transaction_id}}/receipt"),
    ("POST", f"{V1}/transactions/{{transaction_id}}/upload-receipt"),
    ("GET", "/"),
    ("GET", "/health"),
    ("HEAD", "/health"),
}


def _openapi() -> dict:
    from app.main import app

    return app.openapi()


def _operations(spec: dict):
    methods = ("get", "put", "post", "delete", "options", "head", "patch", "trace")
    for path, item in spec["paths"].items():
        for method in methods:
            if method in item:
                yield method, path, item[method]


def _free_form(schema: dict) -> bool:
    """Says nothing about its value: no type at all, an object with neither named
    fields nor a typed map, or an array of anything."""
    if any(key in schema for key in ("$ref", "anyOf", "oneOf", "allOf", "enum", "const")):
        return False
    kind = schema.get("type")
    if isinstance(kind, list):  # ["string", "null"]
        kind = next(k for k in kind if k != "null")
    if kind is None:
        return True
    if kind == "object":
        return not (schema.get("properties") or isinstance(schema.get("additionalProperties"), dict))
    if kind == "array":
        return not schema.get("items")
    return False


def _loose_parts(spec: dict, schema: dict, at: str, seen: set) -> list:
    """Where under ``schema`` a free-form value is left."""
    if "$ref" in schema:
        name = schema["$ref"].rsplit("/", 1)[1]
        if name in seen:
            return []
        seen.add(name)
        return _loose_parts(spec, spec["components"]["schemas"][name], name, seen)
    if _free_form(schema):
        return [at]
    out = []
    for name, child in schema.get("properties", {}).items():
        out += _loose_parts(spec, child, f"{at}.{name}", seen)
    for key in ("items", "additionalProperties"):
        if isinstance(schema.get(key), dict):
            out += _loose_parts(spec, schema[key], f"{at}[{key}]", seen)
    for key in ("anyOf", "oneOf", "allOf"):
        for child in schema.get(key, []):
            if child.get("type") != "null":
                out += _loose_parts(spec, child, at, seen)
    return out


def _success_schema(spec: dict, method: str, path: str) -> dict:
    return spec["paths"][path][method]["responses"]["200"]["content"]["application/json"]["schema"]


def test_main_screen_replies_are_described():
    spec = _openapi()
    for (method, path), name in MAIN_REPLIES.items():
        schema = _success_schema(spec, method, path)
        assert schema == {"$ref": f"#/components/schemas/{name}"}, (method, path, schema)
        assert _loose_parts(spec, schema, name, set()) == [], (method, path)
    models = spec["components"]["schemas"]
    for model in ("PeriodSummary", "PeriodCurrency"):
        maps = models[model]["properties"]["category_breakdown"]
        assert maps["additionalProperties"] == {"$ref": "#/components/schemas/CategoryFigures"}
    private = models["HouseholdPrivateSpend"]["properties"]["category_breakdown"]
    assert private["additionalProperties"] == {"type": "number"}
    # Apple's Swift generator drops a property written ``anyOf: [X, null]``, so
    # these replies' own models write ``type: [X, "null"]`` (schemas/described.py).
    # The older schemas they reuse are not this ticket's to rewrite.
    reused = {"AccountRef", "UpcomingOccurrence", "UpcomingOccurrences", "TransactionResponse",
              "SharedFullTransaction", "LimitedTransaction", "UnpostedPage", "TagSummary"}
    reached: set = set()
    for (method, path) in MAIN_REPLIES:
        _loose_parts(spec, _success_schema(spec, method, path), "", reached)
    dropped = sorted(
        f"{name}.{field}" for name in reached - reused
        for field, prop in models[name].get("properties", {}).items()
        if {"type": "null"} in prop.get("anyOf", []))
    assert dropped == []
    # The walk does find what it is looking for.
    loose = {"type": "object", "properties": {
        "rows": {"type": "array", "items": {"type": "object", "additionalProperties": True}},
        "any": {}}}
    assert _loose_parts(spec, loose, "x", set()) == ["x.rows[items]", "x.any"]


def test_due_payment_outcomes_are_described():
    """Every way a payment from the due list can end (STU-982)."""
    spec = _openapi()
    models = spec["components"]["schemas"]
    routes = {
        ("post", f"{V1}/cards/{{account_id}}/payments"): ("201", "PaymentConflict"),
        ("post", f"{V1}/accounts/{{account_id}}/loan-payment"): ("200", "PaymentConflict"),
        ("post", f"{V1}/accounts/{{account_id}}/loan-prepayment"): ("200", "PaymentConflict"),
        ("put", f"{V1}/transactions/{{transaction_id}}"): ("200", "EditConflict"),
        ("post", f"{V1}/budget-entries/{{entry_id}}/materialize"): ("201", "PaymentConflict"),
    }

    def body(reply):
        return reply["content"]["application/json"]["schema"]

    for (method, path), (success, conflict) in routes.items():
        operation = spec["paths"][path][method]
        replies = operation["responses"]
        expected = {success, "400", "401", "404", "409", "422"}
        if path.endswith("/materialize"):
            expected.add("200")
        assert set(replies) == expected, path
        assert body(replies["409"]) == {"$ref": f"#/components/schemas/{conflict}"}, path
        assert "due_changed" in replies["409"]["description"], path
        for status in ("400", "401", "404"):
            assert body(replies[status]) == {"$ref": "#/components/schemas/Refusal"}, path
        assert body(replies["422"]) == {"$ref": "#/components/schemas/InvalidRequest"}, path
        for status, reply in replies.items():
            assert reply["description"], (path, status)
            assert _loose_parts(spec, body(reply), "", set()) == [], (path, status)
        sent = operation["requestBody"]["content"]["application/json"]["schema"]
        sent = models[sent["$ref"].rsplit("/", 1)[1]]
        assert "due_changed" in sent["properties"]["due_marker"]["description"], path
        assert any(p["name"] == "Idempotency-Key" for p in operation["parameters"]), path

    def codes(name):
        parts = models[name]["properties"]["detail"]["anyOf"]
        named = [models[p["$ref"].rsplit("/", 1)[1]] for p in parts if "$ref" in p]
        assert {"type": "string"} in parts  # any other conflict is a sentence
        return {m["properties"]["code"]["const"] for m in named}

    assert codes("PaymentConflict") == {"due_changed"}
    assert codes("EditConflict") == {"due_changed", "stale_copy"}
    changed = models["DueChanged"]
    assert set(changed["required"]) == set(changed["properties"]) == {
        "code", "message", "source", "source_id", "name", "currency", "items", "total"}
    assert changed["properties"]["items"]["items"] == {"$ref": "#/components/schemas/DueItem"}
    assert set(models["DueItem"]["required"]) == {"due_date", "amount"}

    paid = spec["paths"][f"{V1}/budget-entries/{{entry_id}}/materialize"]["post"]["responses"]
    for status in ("200", "201"):
        headers = paid[status]["headers"]
        assert headers["X-Occurrence-Outcome"]["schema"]["enum"] == [
            "created", "posted_pending", "already_posted"]
        assert set(headers) == {"X-Occurrence-Outcome", "X-Occurrence-Recorded",
                                "X-Occurrences-Skipped-Count", "X-Occurrences-Skipped"}
    assert "already_posted" in paid["200"]["description"]


# The description of the same server without one route, printed as the last line.
_WITHOUT_UNDO = """
import json
from fastapi import APIRouter
add = APIRouter.post
APIRouter.post = lambda self, path, **options: (
    (lambda handler: handler) if path.endswith("/materialize/undo") else add(self, path, **options))
from app.main import app
print()
print(json.dumps(app.openapi()))
"""


def test_materialize_undo_is_described():
    """Undo of a Mark paid (STU-1020), and that it changed no other route's description."""
    spec = _openapi()
    path = f"{V1}/budget-entries/{{entry_id}}/materialize/undo"
    assert set(spec["paths"][path]) == {"post"}
    operation, schemas = spec["paths"][path]["post"], spec["components"]["schemas"]

    def shape(content):
        name = content["application/json"]["schema"]["$ref"].rsplit("/", 1)[1]
        return name, schemas[name]

    assert operation["requestBody"]["required"] is True
    _, sent = shape(operation["requestBody"]["content"])
    assert sent["required"] == list(sent["properties"]) == ["payment_key"]
    key = sent["properties"]["payment_key"]
    assert (key["type"], key["format"]) == ("string", "uuid")

    replies = operation["responses"]
    assert set(replies) == {"200", "401", "404", "409", "422"}
    _, undone = shape(replies["200"]["content"])
    assert undone["required"] == list(undone["properties"]) == ["entry_id", "transaction_id"]
    assert [p["type"] for p in undone["properties"].values()] == ["integer", "integer"]
    assert {code: shape(replies[code]["content"])[0] for code in ("401", "404", "409", "422")} == {
        "401": "Refusal", "404": "Refusal", "409": "Refusal", "422": "InvalidRequest"}
    assert "There is nothing to undo" in replies["404"]["description"]
    for reply in replies.values():
        assert reply["description"]
        assert _loose_parts(spec, reply["content"]["application/json"]["schema"], "", set()) == []

    # No null form in what is sent or answered, and its own key is any other route's.
    assert "null" not in json.dumps([sent, undone, schemas["Refusal"], schemas["InvalidRequest"]])
    materialize = spec["paths"][path.removesuffix("/undo")]["post"]
    assert operation["parameters"] == materialize["parameters"]
    assert [(p["in"], p["name"]) for p in operation["parameters"]] == [
        ("path", "entry_id"), ("header", "Idempotency-Key")]

    run = subprocess.run([sys.executable, "-c", _WITHOUT_UNDO], cwd=Path(__file__).parents[2],
                         capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr[-2000:]
    without = json.loads(run.stdout.splitlines()[-1])
    served = json.loads(json.dumps(spec))
    assert served["paths"].pop(path) and path not in without["paths"]
    for name in ("MaterializeUndo", "MaterializeUndone"):
        assert served["components"]["schemas"].pop(name)
    assert served == without


def test_the_held_payment_fields_are_described():
    """What Mark paid and the dates it offers say of a held payment (STU-1023), beside the
    fields they had."""
    spec = _openapi()
    models = spec["components"]["schemas"]
    sent, date = models["BudgetEntryMaterialize"], models["EntryOccurrence"]
    assert set(sent["properties"]) == {
        "occurrence_date", "transaction_date", "amount", "amount_currency", "advance",
        "is_posted", "transfer_fee", "received_amount", "account_id", "make_entry_account",
        "confirmed_due_date", "confirmed_amount", "due_marker", "second_payment"}
    assert "required" not in sent
    assert set(date["properties"]) == {
        "occurrence_date", "effective_date", "due", "linked", "held_currency", "held_elsewhere",
        "skipped_before", "omitted_before"}
    assert set(date["required"]) == set(date["properties"]) - {"linked"}
    for field in (sent["properties"]["amount_currency"], date["properties"]["held_currency"]):
        assert field["$ref"] == "#/components/schemas/CurrencyTypeOrNull"
        assert field["description"]

    paid = spec["paths"][f"{V1}/budget-entries/{{entry_id}}/materialize"]["post"]["responses"]
    assert "another currency" in paid["400"]["description"]
    for field in (sent["properties"]["second_payment"], date["properties"]["held_elsewhere"]):
        assert field["type"] == "boolean" and field["description"]
    assert sent["properties"]["second_payment"]["default"] is False
    assert "`second_payment`" in paid["409"]["description"]
    due = spec["paths"][f"{V1}/budget-entries/{{entry_id}}/materialize-due"]["post"]["responses"]
    assert set(due) == {"200", "409", "422"}
    assert due["409"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/Refusal"}


def test_to_pay_count_is_a_required_integer():
    """The dates of a missed row left to pay (STU-1018): a plain integer, never null."""
    models = _openapi()["components"]["schemas"]
    for name in ("MissedEntry", "SharedFullMissedEntry"):
        assert models[name]["properties"]["to_pay_count"]["type"] == "integer", name
        assert "to_pay_count" in models[name]["required"], name


def test_the_missed_amount_is_described():
    """A missed row's amount and currency (STU-1024): always there, both may be null."""
    models = _openapi()["components"]["schemas"]
    for name in ("MissedEntry", "SharedFullMissedEntry"):
        properties, required = models[name]["properties"], models[name]["required"]
        assert properties["amount"]["type"] == ["number", "null"], name
        assert properties["currency"]["type"] == ["string", "null"], name
        assert {"amount", "currency"} <= set(required), name


def test_a_bills_blocking_payment_is_described():
    """The held payment a bill on autopay waits for (STU-1025): only on a row that has one,
    and never null. A loan's row always has the field, null for any other reason."""
    models = _openapi()["components"]["schemas"]
    held, planned = models["BillBlockingPayment"], models["BlockingPayment"]
    assert held["properties"] == planned["properties"]
    assert set(held["properties"]) == set(held["required"]) == {
        "id", "description", "amount", "currency", "date", "source_account_name", "others"}
    assert (held["type"], planned["type"]) == ("object", ["object", "null"])
    bill, loan = models["AutopayDueEntry"], models["AutopayDueLoan"]
    assert bill["properties"]["blocking_payment"] == {
        "$ref": "#/components/schemas/BillBlockingPayment"}
    assert loan["properties"]["blocking_payment"] == {
        "$ref": "#/components/schemas/BlockingPayment"}
    assert "blocking_payment" in loan["required"]
    assert "blocking_payment" not in bill["required"]


# --- AC2: real replies fit, a shape per view -----------------------------------------------------

def _closed(node):
    """``additionalProperties: false`` on every object with named fields."""
    if isinstance(node, dict):
        out = {k: _closed(v) for k, v in node.items()}
        if out.get("type") in ("object", ["object", "null"]) and "properties" in out:
            out.setdefault("additionalProperties", False)
        return out
    if isinstance(node, list):
        return [_closed(v) for v in node]
    return node


def _validator(spec: dict, method: str, path: str):
    from jsonschema import Draft202012Validator, FormatChecker, validators

    # A float is not an integer here, though JSON Schema would take 1.0.
    strict = validators.extend(
        Draft202012Validator, type_checker=Draft202012Validator.TYPE_CHECKER.redefine(
            "integer", lambda _, v: isinstance(v, int) and not isinstance(v, bool)))
    schema = {**_success_schema(spec, method, path), "components": spec["components"]}
    return strict(_closed(schema), format_checker=FormatChecker())


def _views(node, out: set) -> set:
    if isinstance(node, dict):
        if "view" in node:
            out.add(node["view"])
        for value in node.values():
            _views(value, out)
    elif isinstance(node, list):
        for value in node:
            _views(value, out)
    return out


def test_each_view_has_its_own_shape():
    models = _openapi()["components"]["schemas"]
    charges = {"full": "CardCharge", "shared_full": "SharedFullCardCharge",
               "limited": "LimitedCharge"}
    missed = {"full": "MissedEntry", "shared_full": "SharedFullMissedEntry"}
    for model, field, shapes in (("CardCharges", "charges", charges),
                                 ("DashboardSnapshot", "missed", missed),
                                 ("DashboardDue", "missed", missed)):
        items = models[model]["properties"][field]["items"]
        refs = {view: f"#/components/schemas/{name}" for view, name in shapes.items()}
        assert items["discriminator"] == {"propertyName": "view", "mapping": refs}, model
        assert sorted(o["$ref"] for o in items["oneOf"]) == sorted(refs.values()), model
        for view, name in shapes.items():
            accepts = models[name]["properties"]["view"]
            assert accepts.get("const") == view and accepts.get("enum", [view]) == [view], name


@needs_db
def test_real_replies_fit_for_every_role(replies, horizon_replies):
    spec = _openapi()
    checkers = {name: _validator(spec, *route) for name, route in REPLY_ROUTES.items()}
    for (caller, name), (status, body, _) in replies.items():
        assert status == 200, (caller, name)
        errors = [f"{list(e.absolute_path)}: {e.message[:300]}"
                  for e in checkers[name].iter_errors(body)]
        assert errors == [], (caller, name, errors[:5])

    # The timeline's named periods too, for every role.
    assert {caller for caller, _ in horizon_replies} == set(CALLERS)
    for (caller, name), (status, body) in horizon_replies.items():
        assert status == 200, (caller, name, body)
        errors = [f"{list(e.absolute_path)}: {e.message[:300]}"
                  for e in checkers["timeline"].iter_errors(body)]
        assert errors == [], (caller, name, errors[:5])

    # Each kind of row really was among the replies checked.
    seen = {caller: set() for caller in CALLERS}
    for (caller, _), (_, body, _) in replies.items():
        _views(body, seen[caller])
    assert "full" in seen["owner"]
    assert "shared_full" in seen["editor"]
    assert "limited" in seen["viewer"] and "limited" in seen["household"]

    # A row nothing was written on: the Limited shapes carry the key, with null.
    viewer = replies[("viewer", "snapshot")][1]
    charges = [row for card in viewer["card_charges"] for row in card["charges"]]
    for rows in (viewer["upcoming_this_month"], viewer["payables"], charges,
                 replies[("viewer", "timeline")][1]["events"]):
        undescribed = [row for row in rows
                       if row.get("view") == "limited" and row.get("display_name", "-") is None]
        assert undescribed, rows
    for name in ("LimitedEvent", "LimitedTimelineEvent", "LimitedCharge"):
        assert "display_name" in spec["components"]["schemas"][name]["required"]

    # A Limited shape names exactly what a Limited view shows; a new field there
    # would be new disclosure.
    models = spec["components"]["schemas"]
    event = {"view", "public_id", "date", "original_date", "overdue", "display_name",
             "face_amount", "cash_delta", "currency", "account", "kind"}
    assert set(models["LimitedEvent"]["properties"]) == event
    assert set(models["LimitedTimelineEvent"]["properties"]) == event | {"running_balance"}
    assert set(models["LimitedCharge"]["properties"]) == {
        "view", "public_id", "date", "original_date", "overdue", "display_name"}
    # ... and a full row does not pass as one, nor a Limited row with one field more.
    rows = replies[("viewer", "snapshot")][1]["upcoming_this_month"]
    limited = next(row for row in rows if row.get("view") == "limited")
    body = {**replies[("viewer", "snapshot")][1],
            "upcoming_this_month": [{**limited, "source_id": 1}]}
    assert not checkers["snapshot"].is_valid(body)


# --- AC3 and AC4 ---------------------------------------------------------------------------------

def _says_nothing(spec: dict, schema: dict, seen: tuple = ()) -> bool:
    """``_free_form``, looking through local references and composed schemas."""
    if "$ref" in schema:
        name = schema["$ref"].rsplit("/", 1)[1]
        return name not in seen and _says_nothing(
            spec, spec["components"]["schemas"][name], seen + (name,))
    for key, any_of_them in (("anyOf", any), ("oneOf", any), ("allOf", all)):
        if key in schema:  # one empty alternative takes anything; allOf narrows
            return any_of_them(_says_nothing(spec, child, seen)
                               for child in schema[key] if child.get("type") != "null")
    if _free_form(schema):
        return True
    # An array says what its items say; a map what its values say.
    inner = schema.get("items")
    if inner is None and not schema.get("properties"):
        inner = schema.get("additionalProperties")
    return isinstance(inner, dict) and _says_nothing(spec, inner, seen)


def _undescribed(spec: dict) -> set:
    """``{(METHOD, path)}`` whose success reply has no described body. A 204 (or 205)
    is described by having none; the generated 422 is not a success reply."""
    out = set()
    for method, path, operation in _operations(spec):
        success = {code: r for code, r in operation["responses"].items() if code.startswith("2")}
        described = bool(success)
        for code, response in success.items():
            if code in ("204", "205"):
                continue
            content = response.get("content")
            described = described and bool(content) and not any(
                _says_nothing(spec, media.get("schema", {})) for media in content.values())
        if not described:
            out.add((method.upper(), path))
    return out


def test_no_new_undescribed_reply():
    spec = _openapi()
    found = _undescribed(spec)
    assert sorted(found - UNDESCRIBED) == [], "describe these replies (response_model or responses=)"
    assert sorted(UNDESCRIBED - found) == [], "now described or gone: take them off UNDESCRIBED"

    # A new method on a path that is already there does not slip through.
    path = f"{V1}/dashboard/snapshot"
    invalid = {"content": {"application/json": {"schema": {"$ref": "#/x"}}}}

    schemas = {**spec["components"]["schemas"], "Empty": {}}

    def with_post(responses):
        item = {**spec["paths"][path], "post": {"responses": responses}}
        return _undescribed({**spec, "components": {**spec["components"], "schemas": schemas},
                             "paths": {**spec["paths"], path: item}}) - found

    for schema in ({}, {"type": "object", "additionalProperties": True, "title": "Response"},
                   {"$ref": "#/components/schemas/Empty"}, {"anyOf": [{}]},
                   {"type": "array", "items": {"type": "object", "additionalProperties": True}},
                   {"type": "object", "additionalProperties": {}}):
        assert with_post({"200": {"content": {"application/json": {"schema": schema}}},
                          "422": invalid}) == {("POST", path)}
    assert with_post({"422": invalid}) == {("POST", path)}
    assert with_post({"204": {"description": "Successful Response"}, "422": invalid}) == set()


def test_operation_ids_are_unique():
    ids = [operation["operationId"] for _, _, operation in _operations(_openapi())]
    assert sorted({i for i in ids if ids.count(i) > 1}) == []
    paths = _openapi()["paths"]
    assert paths["/health"]["get"]["operationId"] != paths["/health"]["head"]["operationId"]
