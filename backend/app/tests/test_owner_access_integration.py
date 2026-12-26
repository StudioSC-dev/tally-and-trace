"""A second user can't reach the owner's records through any router (STU-229).

Access is computed from accounts (``app/core/access.py``): a record is readable
and writable by its creator and by the owner of the accounts it touches, and
categories, allocations and wishlist items are their owner's alone. With no
shares, that is "your own records only", and a miss is 404, never 403.

The sweep covers every route with an id in its path (a guard test fails when a
new one is added without joining the sweep), the create routes that take an
account id, and every list and aggregate route. Everything goes through the
HTTP layer, on throwaway users. Skips without a database.
"""
import json
import os
import secrets

import pytest
from sqlalchemy import create_engine, text


def _db_reachable() -> bool:
    url = os.getenv("DATABASE_URL", "")
    if not url:
        return False
    try:
        with create_engine(url).connect() as c:
            c.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_reachable(), reason="no database available")

API = "/api/v1"
PASSWORD = "Password123!"
WHEN = "2026-10-05T00:00:00"
MARK = "Zq7Owner"  # in every name the owner creates; never in the stranger's responses
DAY = "2026-10-05"  # the entry's first occurrence, in a path; the guard test reads it as ``{day}``


@pytest.fixture(scope="module")
def client():
    from fastapi.testclient import TestClient
    from app.main import app

    with TestClient(app) as c:
        yield c


@pytest.fixture
def db():
    from app.core.database import SessionLocal

    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def people(client, db):
    """Factory for throwaway logged-in users; everything they made is removed."""
    from app.core.auth import get_password_hash
    from app.models.account import Account
    from app.models.allocation import Allocation
    from app.models.budget_entry import BudgetEntry
    from app.models.category import Category
    from app.models.transaction import Transaction
    from app.models.user import User
    from app.models.wishlist_item import WishlistItem

    users = []

    def make():
        email = f"access-{secrets.token_hex(6)}@example.com"
        u = User(email=email, password_hash=get_password_hash(PASSWORD),
                 first_name="Access", last_name="Probe", is_verified=True)
        db.add(u)
        db.commit()
        db.refresh(u)
        users.append(u.id)
        r = client.post(f"{API}/auth/login", json={"email": email, "password": PASSWORD})
        assert r.status_code == 200, r.text
        return {"id": u.id, "headers": {"Authorization": f"Bearer {r.json()['access_token']}"}}

    yield make

    db.rollback()
    for model in (Transaction, BudgetEntry, WishlistItem, Allocation):
        db.query(model).filter(model.user_id.in_(users)).delete(synchronize_session=False)
    db.query(Category).filter(Category.user_id.in_(users)).delete(synchronize_session=False)
    db.query(Account).filter(Account.user_id.in_(users)).update(
        {"payment_account_id": None, "payment_overflow_account_id": None},
        synchronize_session=False)
    db.commit()
    db.query(Account).filter(Account.user_id.in_(users)).delete(synchronize_session=False)
    db.query(User).filter(User.id.in_(users)).delete(synchronize_session=False)
    db.commit()


def _post(client, who, path, body):
    r = client.post(f"{API}{path}", json=body, headers=who["headers"])
    assert r.status_code in (200, 201), r.text
    return r.json()


@pytest.fixture
def world(client, db, people, tmp_path, monkeypatch):
    """An owner with one of every kind of record, and a stranger with a bank of their own."""
    from app.core.config import settings
    from app.core.tags import ensure_household_tag
    from app.models.tag_share import TagShare

    monkeypatch.setattr(settings, "UPLOAD_DIR", str(tmp_path / "uploads"))
    owner, stranger = people(), people()
    bank = _post(client, owner, "/accounts/", {
        "name": f"{MARK} Bank", "account_type": "checking", "balance": 50_000})
    card = _post(client, owner, "/accounts/", {
        "name": f"{MARK} Card", "account_type": "credit", "balance": 0,
        "billing_cycle_start": 15, "days_until_due_date": 21, "payment_account_id": bank["id"]})
    loan = _post(client, owner, "/accounts/", {
        "name": f"{MARK} Loan", "account_type": "loan", "loan_kind": "auto",
        "balance": -100_000, "loan_annual_rate": 10, "loan_term_months": 24,
        "loan_payment_amount": 4_615, "loan_first_payment_date": "2026-10-04",
        "payment_account_id": bank["id"]})
    category = _post(client, owner, "/categories/", {"name": f"{MARK} Groceries"})
    allocation = _post(client, owner, "/allocations/", {
        "account_id": bank["id"], "name": f"{MARK} Fund", "allocation_type": "savings",
        "target_amount": 10_000})
    budget = _post(client, owner, "/allocations/", {
        "name": f"{MARK} Envelope", "allocation_type": "budget", "target_amount": 3_000,
        "configuration": {"category_ids": [category["id"]]}})
    txn = _post(client, owner, "/transactions/", {
        "account_id": bank["id"], "amount": 1_234, "transaction_type": "debit",
        "transaction_date": WHEN, "description": f"{MARK} groceries",
        "category_id": category["id"]})
    r = client.post(f"{API}/transactions/{txn['id']}/upload-receipt", headers=owner["headers"],
                    files={"file": ("r.png", f"{MARK} receipt".encode(), "image/png")})
    assert r.status_code == 200, r.text
    entry = _post(client, owner, "/budget-entries/", {
        "name": f"{MARK} Rent", "entry_type": "expense", "amount": 9_876,
        "next_occurrence": WHEN, "account_id": bank["id"], "category_id": category["id"]})
    accountless = _post(client, owner, "/budget-entries/", {
        "name": f"{MARK} Side gig", "entry_type": "income", "amount": 4_321,
        "next_occurrence": WHEN})
    wish = _post(client, owner, "/wishlist/", {"name": f"{MARK} Bike", "estimated_cost": 500})
    tag = _post(client, owner, "/tags/", {"name": f"{MARK} Tag"})
    stranger_bank = _post(client, stranger, "/accounts/", {
        "name": "Stranger bank", "account_type": "checking", "balance": 1_000})
    # The owner's Household tag, shared with a third user (not the stranger).
    tag_share = TagShare(tag_id=ensure_household_tag(db, owner["id"]).id, user_id=people()["id"])
    db.add(tag_share)
    db.commit()
    _post(client, owner, "/transactions/", {
        "account_id": card["id"], "amount": 555, "transaction_type": "debit",
        "transaction_date": WHEN, "description": f"{MARK} card charge"})
    statements = client.get(f"{API}/cards/{card['id']}/statements",
                            headers=owner["headers"]).json()["statements"]
    return {
        "close": statements[-1]["close_date"],
        "owner": owner, "stranger": stranger, "bank": bank["id"], "card": card["id"],
        "loan": loan["id"], "category": category["id"], "allocation": allocation["id"],
        "budget": budget["id"], "transaction": txn["id"], "entry": entry["id"], "accountless": accountless["id"],
        "wish": wish["id"], "tag": tag["id"], "stranger_bank": stranger_bank["id"],
        "tag_share": tag_share.id, "owner_id": owner["id"],
    }


def _id_routes(w):
    """(method, path, kwargs) for every route with an id, on the owner's records."""
    sb = w["stranger_bank"]
    routes = [
        ("get", f"/accounts/{w['bank']}", {}),
        ("put", f"/accounts/{w['bank']}", {"json": {"name": "Taken"}}),
        ("delete", f"/accounts/{w['card']}", {}),
        ("get", f"/accounts/{w['bank']}/balance", {}),
        ("get", f"/accounts/{w['card']}/statements", {}),
        ("get", f"/cards/{w['card']}/credit", {}),
        ("get", f"/cards/{w['card']}/statements", {}),
        # The open cycle's close (the guard test reads the placeholder).
        ("get", f"/cards/{w['card']}/statements/{w.get('close', '{close_date}')}", {}),
        # close_date is read as text after the access check, so the literal
        # placeholder reaches the 404 like any date would.
        ("put", f"/cards/{w['card']}/statements/{{close_date}}/minimum-due",
         {"json": {"amount": 100}}),
        ("delete", f"/cards/{w['card']}/statements/{{close_date}}/minimum-due", {}),
        ("put", f"/cards/{w['card']}/statements/{{close_date}}/due-date",
         {"json": {"due_date": "2026-10-25"}}),
        ("delete", f"/cards/{w['card']}/statements/{{close_date}}/due-date", {}),
        ("post", f"/cards/{w['card']}/statements/reconcile",
         {"json": {"dry_run": True, "statement": {
             "header": {"close_date": "2026-09-24", "total_due": "0.00"}, "lines": []}}}),
        ("post", f"/cards/{w['card']}/payments",
         {"json": {"amount": 100, "from_account_id": sb, "payment_date": "2026-10-05"}}),
        ("post", f"/cards/{w['card']}/closing-day",
         {"json": {"close_day": 15, "dry_run": False}}),
        ("post", f"/cards/{w['card']}/statements/{{close_date}}/dates",
         {"json": {"close": "2026-10-20", "dry_run": False}}),
        ("post", f"/accounts/{w['bank']}/statements/reconcile",
         {"json": {"dry_run": True, "statement": {
             "header": {"period_start": "2026-09-01", "period_end": "2026-09-30",
                        "closing_balance": "0.00"}, "lines": []}}}),
        ("get", f"/accounts/{w['loan']}/loan-schedule", {}),
        ("get", f"/accounts/{w['loan']}/auto-post-preview", {}),
        ("post", f"/accounts/{w['loan']}/auto-post", {"json": {"enabled": False}}),
        ("post", f"/accounts/{w['loan']}/loan-payment",
         {"json": {"from_account_id": sb, "principal": 100, "interest": 0}}),
        ("post", f"/accounts/{w['loan']}/loan-prepayment",
         {"json": {"from_account_id": sb, "amount": 100}}),
        ("put", f"/accounts/{w['loan']}/loan-due-dates/{DAY}/date",
         {"json": {"effective_date": "2026-10-20"}}),
        ("delete", f"/accounts/{w['loan']}/loan-due-dates/{DAY}/date", {}),
        ("put", f"/forecast/estimate-settings/categories/{w['category']}", {}),
        ("delete", f"/forecast/estimate-settings/categories/{w['category']}", {}),
        ("put", f"/forecast/estimate-settings/entries/{w['transaction']}",
         {"json": {"choice": "keep"}}),
        ("delete", f"/forecast/estimate-settings/entries/{w['transaction']}", {}),
        ("get", f"/transactions/{w['transaction']}", {}),
        ("put", f"/transactions/{w['transaction']}", {"json": {"amount": 1}}),
        ("delete", f"/transactions/{w['transaction']}", {}),
        ("post", f"/transactions/{w['transaction']}/repeat",
         {"json": {"repeat": {"cadence": "monthly", "end_mode": "indefinite"}}}),
        ("post", f"/transactions/{w['transaction']}/upload-receipt",
         {"files": {"file": ("r.png", b"x", "image/png")}}),
        ("get", f"/transactions/{w['transaction']}/receipt", {}),
        ("get", f"/categories/{w['category']}", {}),
        ("put", f"/categories/{w['category']}", {"json": {"name": "Taken"}}),
        ("delete", f"/categories/{w['category']}", {}),
        ("get", f"/allocations/{w['allocation']}", {}),
        ("put", f"/allocations/{w['allocation']}", {"json": {"name": "Taken"}}),
        ("delete", f"/allocations/{w['allocation']}", {}),
        ("get", f"/allocations/{w['allocation']}/progress", {}),
        ("get", f"/allocations/{w['budget']}/periods", {}),
        ("get", f"/allocations/{w['budget']}/transactions", {}),
        ("get", f"/budget-entries/{w['entry']}", {}),
        ("put", f"/budget-entries/{w['entry']}", {"json": {"amount": 1}}),
        ("delete", f"/budget-entries/{w['entry']}", {}),
        ("post", f"/budget-entries/{w['entry']}/materialize", {}),
        ("get", f"/budget-entries/{w['entry']}/occurrences", {}),
        ("put", f"/budget-entries/{w['entry']}/occurrences/{DAY}/date",
         {"json": {"effective_date": "2026-10-20"}}),
        ("put", f"/budget-entries/{w['entry']}/occurrences/{DAY}/date",
         {"json": {"effective_date": "2026-10-20", "mode": "cascade"}}),
        ("get", f"/budget-entries/{w['entry']}/occurrences/{DAY}/date-options"
                "?effective_date=2026-10-20", {}),
        ("delete", f"/budget-entries/{w['entry']}/occurrences/{DAY}/date", {}),
        ("post", f"/budget-entries/{w['entry']}/cascade-undo",
         {"json": {"undo_token": "e30." + "0" * 64}}),
        ("post", f"/budget-entries/{w['entry']}/materialize-due", {}),
        ("post", f"/budget-entries/{w['entry']}/materialize/undo", {"json": {
            "payment_key": "00000000-0000-4000-8000-000000000000"}}),
        ("get", f"/budget-entries/{w['entry']}/auto-post-review", {}),
        ("post", f"/budget-entries/{w['entry']}/auto-post-review",
         {"json": {"entry_version": None, "review_token": "0" * 64, "links": []}}),
        ("post", f"/budget-entries/{w['entry']}/auto-post", {"json": {"enabled": False}}),
        ("get", f"/budget-entries/{w['entry']}/auto-post-preview", {}),
        ("post", f"/budget-entries/{w['entry']}/archive", {}),
        ("post", f"/budget-entries/{w['entry']}/unarchive", {}),
        ("get", f"/budget-entries/{w['accountless']}", {}),
        ("put", f"/budget-entries/{w['accountless']}", {"json": {"amount": 1}}),
        ("delete", f"/budget-entries/{w['accountless']}", {}),
        ("post", f"/budget-entries/{w['accountless']}/materialize", {}),
        ("post", f"/budget-entries/{w['accountless']}/materialize-due", {}),
        ("get", f"/wishlist/{w['wish']}", {}),
        ("put", f"/wishlist/{w['wish']}", {"json": {"name": "Taken"}}),
        ("delete", f"/wishlist/{w['wish']}", {}),
        ("get", f"/wishlist/{w['wish']}/readiness", {}),
        ("get", f"/wishlist/{w['wish']}/outlook", {}),
        ("get", f"/tags/{w['tag']}", {}),
        ("get", f"/tags/{w['tag']}/summary", {}),
        ("put", f"/tags/{w['tag']}", {"json": {"name": "Taken"}}),
        ("delete", f"/tags/{w['tag']}", {}),
        ("post", f"/tags/{w['tag']}/archive", {}),
        ("post", f"/tags/{w['tag']}/unarchive", {}),
        ("get", f"/accounts/{w['bank']}/shares", {}),
        ("post", f"/accounts/{w['bank']}/shares",
         {"json": {"email": "nobody@example.com", "role": "viewer"}}),
        ("patch", f"/accounts/{w['bank']}/shares/{w['bank']}", {"json": {"role": "viewer"}}),
        ("delete", f"/accounts/{w['bank']}/shares/{w['bank']}", {}),
        ("delete", f"/shares/received/{w['bank']}", {}),
        ("delete", f"/tags/household/shares/{w['tag_share']}", {}),
        ("delete", f"/shares/received/household/{w['tag_share']}", {}),
        ("get", f"/household/{w['owner_id']}/transactions", {}),
        ("get", f"/household/{w['owner_id']}/upcoming", {}),
        ("get", f"/household/{w['owner_id']}/monthly", {}),
        ("get", f"/household/{w['owner_id']}/dashboard", {}),
    ]
    return routes


def _create_routes(w):
    """Creates by the stranger that point at the owner's accounts or records."""
    sb, bank = w["stranger_bank"], w["bank"]
    return [
        ("/transactions/", {"account_id": bank, "amount": 1, "transaction_type": "debit",
                            "transaction_date": WHEN}),
        ("/transactions/", {"account_id": sb, "amount": 1, "transaction_type": "transfer",
                            "transaction_date": WHEN, "transfer_from_account_id": sb,
                            "transfer_to_account_id": bank}),
        ("/transactions/", {"account_id": sb, "amount": 1, "transaction_type": "transfer",
                            "transaction_date": WHEN, "transfer_from_account_id": sb,
                            "transfer_to_account_id": w["loan"]}),
        ("/budget-entries/", {"name": "x", "entry_type": "expense", "amount": 1,
                              "next_occurrence": WHEN, "account_id": bank}),
        ("/budget-entries/", {"name": "x", "entry_type": "expense", "amount": 1,
                              "next_occurrence": WHEN, "account_id": sb,
                              "transfer_to_account_id": bank}),
        ("/budget-entries/", {"name": "x", "entry_type": "expense", "amount": 1,
                              "next_occurrence": WHEN, "account_id": sb,
                              "overflow_account_id": bank}),
        ("/allocations/", {"account_id": bank, "name": "x", "allocation_type": "savings"}),
        ("/accounts/", {"name": "x", "account_type": "credit", "balance": 0,
                        "payment_account_id": bank}),
        ("/accounts/", {"name": "x", "account_type": "loan", "loan_kind": "auto",
                        "balance": -1, "payment_account_id": bank}),
    ]


LIST_ROUTES = [
    ("/accounts/", {}),
    ("/transactions/", {}),
    # STU-626: the Add form's suggestions, asked with the start of the owner's description.
    ("/transactions/description-suggestions", {"q": MARK[:3]}),
    ("/transactions/summary/period",
     {"start_date": "2026-10-01T00:00:00", "end_date": "2026-10-31T23:59:59"}),
    ("/categories/", {}),
    ("/allocations/", {}),
    ("/allocations/summary/goals", {}),
    ("/budget-entries/", {}),
    ("/wishlist/", {}),
    ("/wishlist/plan", {}),
    ("/dashboard/snapshot", {}),
    ("/dashboard/due", {}),
    ("/forecast/cashflow", {}),
    ("/forecast/upcoming", {"days": 60}),
    ("/forecast/timeline", {"days": 60}),
    ("/forecast/disposable", {}),
    ("/tags/", {}),
]


def _snapshot(client, w):
    """The owner's view of their own records, to prove the sweep changed nothing."""
    owner = w["owner"]
    paths = [p for m, p, _ in _id_routes(w) if m == "get"]
    out = {}
    for p in paths:
        r = client.get(f"{API}{p}", headers=owner["headers"])
        assert r.status_code == 200, (p, r.text)
        out[p] = r.content if p.endswith("/receipt") else r.json()
    return out


def test_every_route_with_an_id_is_in_the_sweep(client, people):
    """A new route with an id must join the sweep (and be checked) before it can pass."""
    from app.main import app

    w = {k: 0 for k in ("bank", "card", "loan", "transaction", "category", "allocation",
                        "budget", "entry", "accountless", "wish", "tag", "stranger_bank", "tag_share",
                        "owner_id")}
    swept = {(m.upper(), p.split("?")[0].replace("/0", "/{id}").replace(DAY, "{day}"))
             for m, p, _ in _id_routes(w)}
    for path, ops in app.openapi()["paths"].items():
        if "{" not in path or not path.startswith(API) or "/entities/" in path:
            continue
        generic = path[len(API):]
        for name in ("account_id", "transaction_id", "category_id", "allocation_id",
                     "entry_id", "item_id", "tag_id", "share_id", "sharer_id"):
            generic = generic.replace("{" + name + "}", "{id}")
        for method in ops:
            assert (method.upper(), generic) in swept, (method, path)


def test_a_stranger_gets_404_on_every_route_with_an_owners_id(client, world):
    before = _snapshot(client, world)
    stranger = world["stranger"]
    for method, path, kw in _id_routes(world):
        r = getattr(client, method)(f"{API}{path}", headers=stranger["headers"], **kw)
        assert r.status_code == 404, (method, path, r.status_code, r.text)
        assert MARK not in r.text, (method, path)
    assert _snapshot(client, world) == before


def test_a_stranger_cannot_create_records_on_the_owners_accounts(client, world):
    stranger, owner = world["stranger"], world["owner"]
    before = _snapshot(client, world)
    for path, body in _create_routes(world):
        r = client.post(f"{API}{path}", json=body, headers=stranger["headers"])
        assert r.status_code == 404, (path, body, r.status_code, r.text)
        assert MARK not in r.text, (path, body)
    assert _snapshot(client, world) == before
    r = client.get(f"{API}/transactions/", headers=stranger["headers"])
    assert r.status_code == 200 and MARK not in r.text
    assert client.get(f"{API}/accounts/{world['stranger_bank']}",
                      headers=stranger["headers"]).json()["balance"] == 1_000.0
    assert len(client.get(f"{API}/accounts/", headers=owner["headers"]).json()) == 3


def test_list_and_aggregate_routes_show_a_stranger_nothing_of_the_owners(client, world):
    stranger, owner = world["stranger"], world["owner"]
    for path, params in LIST_ROUTES:
        r = client.get(f"{API}{path}", headers=stranger["headers"], params=params)
        assert r.status_code == 200, (path, r.text)
        assert MARK not in r.text, path
        for amount in ("1234", "9876", "4321"):
            assert amount not in json.dumps(r.json()).replace(".0", ""), (path, amount)
        # The owner sees their own records on the same routes.
        r = client.get(f"{API}{path}", headers=owner["headers"], params=params)
        assert r.status_code == 200, (path, r.text)


def test_the_owner_still_reaches_every_record_after_the_sweep(client, world):
    owner = world["owner"]
    for method, path, kw in _id_routes(world):
        if method == "get":
            r = client.get(f"{API}{path}", headers=owner["headers"])
            assert r.status_code == 200, (path, r.text)
    listed = client.get(f"{API}/budget-entries/", headers=owner["headers"]).json()
    ids = {e["id"] for e in (listed["items"] if isinstance(listed, dict) else listed)}
    assert {world["entry"], world["accountless"]} <= ids


def test_entity_headers_and_params_are_ignored(client, world):
    """The X-Entity-Id header and entity_id parameter no longer exist: they widen nothing."""
    stranger = world["stranger"]
    headers = {**stranger["headers"], "X-Entity-Id": "1"}
    for path, params in LIST_ROUTES:
        r = client.get(f"{API}{path}", headers=headers, params={**params, "entity_id": 1})
        assert r.status_code == 200, (path, r.text)
        assert MARK not in r.text, path
    r = client.get(f"{API}/transactions/{world['transaction']}", headers=headers)
    assert r.status_code == 404


# --- Legacy cross-owner rows ---------------------------------------------------
#
# Before STU-229 a user could record a row on another user's account (through a
# shared entity). Such a row, created by B on A's account, stays reachable by
# both: B created it, A owns every account it touches. Neither may edit it
# through PUT (B can't change A's account; A's edit would leave the row on an
# account its creator can't change), both may delete it while it is unposted
# (STU-232: a creator may always delete their own unposted record, and so may
# an owner of an account it touches), a receipt is the
# creator's own field and needs the write rule too (so neither may set it), and
# A can't materialise B's recurring entry (it is not A's to post from).
#
# Every account an edit leaves the row touching is checked, whether the edit
# changes it or not: A can't clear the account (that would make it B's
# accountless row, moving B's unassigned cash), and an entry whose only account
# is an overflow account on A's bank stays as frozen as one paid from it.

LEGACY_MATRIX = [
    ("transaction", "get", "a", 200), ("transaction", "get", "b", 200),
    ("transaction", "list", "a", 200), ("transaction", "list", "b", 200),
    ("transaction", "put", "a", 404), ("transaction", "put", "b", 404),
    ("transaction", "delete", "a", 200), ("transaction", "delete", "b", 200),
    ("transaction", "upload-receipt", "a", 404), ("transaction", "upload-receipt", "b", 404),
    ("entry", "get", "a", 200), ("entry", "get", "b", 200),
    ("entry", "list", "a", 200), ("entry", "list", "b", 200),
    ("entry", "put", "a", 404), ("entry", "put", "b", 404),
    ("entry", "delete", "a", 204), ("entry", "delete", "b", 204),
    ("entry", "materialize", "a", 404), ("entry", "materialize", "b", 404),
    ("transaction", "clear-account", "a", 404), ("transaction", "clear-account", "b", 404),
    ("entry", "clear-account", "a", 404), ("entry", "clear-account", "b", 404),
    ("overflow_entry", "get", "a", 200), ("overflow_entry", "get", "b", 200),
    ("overflow_entry", "put", "a", 404), ("overflow_entry", "put", "b", 404),
    ("overflow_entry", "delete", "a", 204), ("overflow_entry", "delete", "b", 204),
]


@pytest.fixture
def legacy(client, db, people):
    """B's transaction and recurring entries on A's account, as the entity era left them."""
    from datetime import datetime

    from app.models.budget_entry import BudgetEntry, BudgetEntryType
    from app.models.transaction import Transaction, TransactionType

    a, b = people(), people()
    bank = _post(client, a, "/accounts/", {
        "name": "A bank", "account_type": "checking", "balance": 1_000})["id"]
    _post(client, b, "/accounts/", {"name": "B bank", "account_type": "checking", "balance": 0})
    txn = Transaction(
        user_id=b["id"], account_id=bank, amount=55, currency="PHP",
        transaction_type=TransactionType.DEBIT, transaction_date=datetime.fromisoformat(WHEN),
        description="Legacy row", is_posted=False, transfer_fee=0)
    entry = BudgetEntry(
        user_id=b["id"], account_id=bank, name="Legacy bill", amount=66, currency="PHP",
        entry_type=BudgetEntryType.EXPENSE, next_occurrence=datetime.fromisoformat(WHEN))
    overflow_entry = BudgetEntry(
        user_id=b["id"], account_id=None, overflow_account_id=bank, name="Legacy overflow",
        amount=77, currency="PHP", entry_type=BudgetEntryType.EXPENSE,
        next_occurrence=datetime.fromisoformat(WHEN))
    db.add_all([txn, entry, overflow_entry])
    db.commit()
    return {"a": a, "b": b, "transaction": txn.id, "entry": entry.id,
            "overflow_entry": overflow_entry.id}


@pytest.mark.parametrize("kind,action,actor,expected", LEGACY_MATRIX)
def test_a_legacy_cross_owner_row(client, db, legacy, kind, action, actor, expected):
    from app.models.budget_entry import BudgetEntry
    from app.models.transaction import Transaction

    who = legacy[actor]
    rid = legacy[kind]
    base = "/transactions/" if kind == "transaction" else "/budget-entries/"
    model = Transaction if kind == "transaction" else BudgetEntry

    def stored():
        db.expire_all()
        row = db.query(model).filter(model.id == rid).first()
        return None if row is None else (
            row.amount, row.account_id, getattr(row, "overflow_account_id", None),
            getattr(row, "receipt_url", None))

    before = stored()
    if action == "list":
        r = client.get(f"{API}{base}", headers=who["headers"], params={"limit": 200})
        assert r.status_code == expected, r.text
        assert rid in {row["id"] for row in r.json()["items"]}
        return
    if action == "get":
        r = client.get(f"{API}{base}{rid}", headers=who["headers"])
    elif action == "put":
        r = client.put(f"{API}{base}{rid}", headers=who["headers"], json={"amount": 1})
    elif action == "clear-account":
        r = client.put(f"{API}{base}{rid}", headers=who["headers"],
                       json={"account_id": None, "amount": 1})
    elif action == "delete":
        r = client.delete(f"{API}{base}{rid}", headers=who["headers"])
    elif action == "upload-receipt":
        r = client.post(f"{API}{base}{rid}/upload-receipt", headers=who["headers"],
                        files={"file": ("r.png", b"x", "image/png")})
    else:
        r = client.post(f"{API}{base}{rid}/materialize", headers=who["headers"])
    assert r.status_code == expected, (r.status_code, r.text)
    if action == "delete" and expected < 300:
        assert stored() is None
    else:
        assert stored() == before


def test_the_creator_may_still_clear_or_keep_an_overflow_on_their_own_entry(client, people):
    """The full-set check leaves a user's own entries editable as before."""
    owner = people()
    bank = _post(client, owner, "/accounts/", {
        "name": "Own bank", "account_type": "checking", "balance": 1_000})["id"]
    paid = _post(client, owner, "/budget-entries/", {
        "name": "Own bill", "entry_type": "expense", "amount": 10,
        "next_occurrence": WHEN, "account_id": bank})
    r = client.put(f"{API}/budget-entries/{paid['id']}", headers=owner["headers"],
                   json={"account_id": None, "amount": 11})
    assert r.status_code == 200, r.text
    assert r.json()["account_id"] is None
    routed = _post(client, owner, "/budget-entries/", {
        "name": "Own routed bill", "entry_type": "expense", "amount": 10,
        "next_occurrence": WHEN, "overflow_account_id": bank})
    r = client.put(f"{API}/budget-entries/{routed['id']}", headers=owner["headers"],
                   json={"amount": 12})
    assert r.status_code == 200, r.text
    assert r.json()["overflow_account_id"] == bank
