"""Fixtures for the shared-account tests (STU-232), prefixed ``sw_`` so no
existing test module's own fixtures are shadowed.

``sw`` builds the household every shared-account test starts from, through the
HTTP layer: an owner (A) with a joint account shared with a partner (B,
editor), a viewer (V) and an admin (D), plus private accounts on both sides
and a stranger (S) with an account of their own. Every name the owner gives a
private record carries ``PRIVATE``; tests assert it never reaches anyone else.
"""
# The database guard runs before anything else: no import below may reach `app` or
# `sqlalchemy` until DATABASE_URL has been vetted as a local throwaway database.
import os

from app.tests import _db_guard

_db_guard.guard()

import secrets  # noqa: E402
from datetime import datetime, timedelta  # noqa: E402
from decimal import Decimal  # noqa: E402

import pytest  # noqa: E402
from sqlalchemy import create_engine, text  # noqa: E402

API = "/api/v1"
PASSWORD = "Password123!"
PRIVATE = "Zq9Priv"  # in every private name of the owner's; never in anyone else's view


# --- Exchange rates (STU-236, plan B8) -------------------------------------------------------
# Tests never touch the network or the wall clock. Every request's ``get_fx`` and every
# offline service call reads FX_STORE (58.00 PHP per USD, fetched an hour before FX_REF)
# through a clock frozen at FX_REF, so the rate never goes stale whatever the date.

FX_REF = datetime(2026, 11, 2, 0, 0)  # naive UTC


def fx_clock() -> datetime:
    return FX_REF


class FxNoNetwork:
    """A rate provider that fails any test reaching it."""

    def fetch(self):
        raise AssertionError("the exchange-rate provider was reached from a test")


def _fx_store():
    from app.services.fx import MemoryRateStore, StoredRate

    fetched = FX_REF - timedelta(hours=1)
    return MemoryRateStore([
        StoredRate("USD", Decimal("1"), fetched.date(), fetched, "test"),
        StoredRate("PHP", Decimal("58.00"), fetched.date(), fetched, "test"),
    ])


FX_STORE = _fx_store()

# `_fx_store` imported app.services.fx, so the application's engine now exists.
from app.core.database import engine as _app_engine  # noqa: E402

_reason = _db_guard.check_engine(_app_engine.url, os.environ["DATABASE_URL"])
if _reason:
    pytest.exit(f"refusing: {_reason}", returncode=2)
_db_guard.require_reachable(_app_engine)


def fx_rates():
    """A fresh ``FxRates`` over the fixture store: what ``get_fx`` returns in tests."""
    from app.services.fx import FxRates

    return FxRates(FX_STORE, provider=FxNoNetwork(), clock=fx_clock, on_stale=lambda: None)


@pytest.fixture(scope="session", autouse=True)
def fx_fixture_rates():
    from app.main import app
    from app.services import fx

    saved = (fx._offline_factory, fx._refresher.provider, fx._refresher.clock)
    app.dependency_overrides[fx.get_fx] = fx_rates
    fx._offline_factory = lambda db: fx_rates()
    fx._refresher.provider = FxNoNetwork()
    fx._refresher.clock = fx_clock
    try:
        yield
    finally:
        app.dependency_overrides.pop(fx.get_fx, None)
        fx._offline_factory, fx._refresher.provider, fx._refresher.clock = saved


# The realistic dataset (STU-596) as the module-scoped ``realistic`` fixture.
from app.tests.fixtures.realistic import realistic  # noqa: E402,F401


def sw_db_reachable() -> bool:
    url = os.getenv("DATABASE_URL", "")
    if not url:
        return False
    try:
        with create_engine(url).connect() as c:
            c.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


@pytest.fixture(scope="module")
def sw_client():
    from fastapi.testclient import TestClient
    from app.main import app

    with TestClient(app) as c:
        yield c


@pytest.fixture
def sw_db(sw_client):
    from app.core.database import SessionLocal

    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def sw_people(sw_client, sw_db):
    """Factory for throwaway logged-in users; everything they made is removed."""
    from app.core.auth import get_password_hash
    from app.models.account import Account
    from app.models.allocation import Allocation
    from app.models.budget_entry import BudgetEntry
    from app.models.category import Category
    from app.models.transaction import Transaction
    from app.models.user import User
    from app.models.wishlist_item import WishlistItem

    db, client = sw_db, sw_client
    users = []

    def make(first="Share", last="Probe"):
        email = f"share-{secrets.token_hex(6)}@example.com"
        u = User(email=email, password_hash=get_password_hash(PASSWORD),
                 first_name=first, last_name=last, is_verified=True)
        db.add(u)
        db.commit()
        db.refresh(u)
        users.append(u.id)
        r = client.post(f"{API}/auth/login", json={"email": email, "password": PASSWORD})
        assert r.status_code == 200, r.text
        return {"id": u.id, "email": email,
                "headers": {"Authorization": f"Bearer {r.json()['access_token']}"}}

    yield make

    db.rollback()
    if not users:
        return
    owned = [a for (a,) in db.query(Account.id).filter(Account.user_id.in_(users))]
    db.query(Transaction).filter(Transaction.user_id.in_(users)).delete(synchronize_session=False)
    if owned:
        from app.core.access import touches_accounts
        db.query(Transaction).filter(touches_accounts(Transaction, owned)).delete(
            synchronize_session=False)
    for model in (BudgetEntry, WishlistItem, Allocation, Category):
        db.query(model).filter(model.user_id.in_(users)).delete(synchronize_session=False)
    db.query(Account).filter(Account.user_id.in_(users)).update(
        {"payment_account_id": None, "payment_overflow_account_id": None},
        synchronize_session=False)
    db.commit()
    db.query(Account).filter(Account.user_id.in_(users)).delete(synchronize_session=False)
    db.query(User).filter(User.id.in_(users)).delete(synchronize_session=False)
    db.commit()


def pytest_configure(config):
    config.addinivalue_line(
        "markers",
        "schedule_date_guards: the schedule walk's guards on 1970, 1985 and 9999 schedules "
        "(STU-427 scenario schedule-date-guards; run with -m schedule_date_guards)")
    config.addinivalue_line(
        "markers",
        "real_rate_limits: the auth rate limits at their defaults on an empty "
        "auth_rate_events (STU-923); every other test runs with the limits raised")


# --- Auth rate limits (STU-923) --------------------------------------------------------------

def _rate_limit_names():
    from app.core.config import Settings

    return [name for name in Settings.model_fields if name.startswith("RATE_LIMIT_")]


def _rate_table_exists(connection) -> bool:
    return connection.execute(
        text("SELECT to_regclass('public.auth_rate_events')")).scalar() is not None


@pytest.fixture(scope="session", autouse=True)
def _auth_rate_limits_raised():
    """Every ``RATE_LIMIT_*_LIMIT`` at 1,000,000 for the whole session, so the suites that
    sign in many times from one test client never meet a limit. Session-scoped because
    module-scoped fixtures (``realistic``) sign in before any function fixture runs.

    With REQUIRE_DB=1 the test database must be migrated: the five auth routes judge
    against ``auth_rate_events`` and fail closed without it."""
    from app.core.config import settings

    if os.environ.get("REQUIRE_DB") == "1":
        with _app_engine.connect() as c:
            migrated = _rate_table_exists(c)
        if not migrated:
            pytest.exit("auth_rate_events is missing: run alembic upgrade head on the test database",
                        returncode=2)
    with pytest.MonkeyPatch.context() as mp:
        for name in _rate_limit_names():
            if name.endswith("_LIMIT"):
                mp.setattr(settings, name, 1_000_000)
        yield


@pytest.fixture(autouse=True)
def _auth_rate_limits_real(request):
    """For a test marked ``real_rate_limits``: every ``RATE_LIMIT_*`` back at its default,
    ``auth_rate_events`` emptied (through the guarded app engine) and the cleanup
    throttle reset, before and after. Unmarked tests are left alone."""
    if request.node.get_closest_marker("real_rate_limits") is None:
        yield
        return
    from app.core.config import Settings, settings
    from app.services import rate_limit

    with pytest.MonkeyPatch.context() as mp:
        for name in _rate_limit_names():
            mp.setattr(settings, name, Settings.model_fields[name].default)
        with _app_engine.begin() as c:
            if not _rate_table_exists(c):
                pytest.fail("auth_rate_events is missing: run alembic upgrade head on the test database")
            c.execute(text("DELETE FROM auth_rate_events"))
        rate_limit._last_cleanup = None
        try:
            yield
        finally:
            rate_limit._last_cleanup = None


@pytest.fixture
def entry_date_bounds_lifted(monkeypatch):
    """Recurring-entry dates unbounded for one test (STU-427). A guard on a
    1970, 1985 or 9999 schedule, or on a legacy row before 2000, sets its entry
    up through the API as before; the bounds now refuse those dates, which
    only a row stored before them still holds."""
    from app.routers import budget_entries
    from app.schemas import budget_entry

    monkeypatch.setattr(budget_entry, "check_record_date", lambda value, years=None: value)
    monkeypatch.setattr(budget_entries, "BOUNDED_DATES", ())


def sw_post(client, who, path, body, expect=(200, 201)):
    r = client.post(f"{API}{path}", json=body, headers=who["headers"])
    assert r.status_code in expect, (path, r.status_code, r.text)
    return r.json()


def sw_share(db, account_id, user_id, role, created_by=None):
    """A share row, written directly (the share endpoints are tested on their own)."""
    from app.models.account_share import AccountShare

    share = AccountShare(account_id=account_id, user_id=user_id, role=role,
                         created_by=created_by)
    db.add(share)
    db.commit()
    return share.id


@pytest.fixture
def sw(sw_client, sw_db, sw_people):
    """The shared household (see the module docstring)."""
    client, db = sw_client, sw_db
    a = sw_people("Alice", "Owner")
    b = sw_people("Bea", "Partner")
    v = sw_people("Vic", "Viewer")
    d = sw_people("Dee", "Admin")
    s = sw_people("Sam", "Stranger")
    joint = sw_post(client, a, "/accounts/", {
        "name": "Joint account", "account_type": "checking", "balance": 10_000})["id"]
    a_private = sw_post(client, a, "/accounts/", {
        "name": f"{PRIVATE} bank", "account_type": "checking", "balance": 5_000,
        "description": f"{PRIVATE} description"})["id"]
    a_card = sw_post(client, a, "/accounts/", {
        "name": f"{PRIVATE} card", "account_type": "credit", "balance": 0,
        "billing_cycle_start": 15, "days_until_due_date": 21,
        "payment_account_id": a_private, "credit_limit": 77_777})["id"]
    a_loan = sw_post(client, a, "/accounts/", {
        "name": f"{PRIVATE} loan", "account_type": "loan", "loan_kind": "auto",
        "balance": -100_000, "loan_annual_rate": 12, "loan_term_months": 24,
        "loan_payment_amount": 5_000, "loan_first_payment_date": "2026-10-20",
        "payment_account_id": a_private})["id"]
    b_private = sw_post(client, b, "/accounts/", {
        "name": "Bea bank", "account_type": "checking", "balance": 3_000})["id"]
    s_bank = sw_post(client, s, "/accounts/", {
        "name": "Sam bank", "account_type": "checking", "balance": 1_000})["id"]
    shares = {
        "b": sw_share(db, joint, b["id"], "editor", a["id"]),
        "v": sw_share(db, joint, v["id"], "viewer", a["id"]),
        "d": sw_share(db, joint, d["id"], "admin", a["id"]),
    }
    return {
        "a": a, "b": b, "v": v, "d": d, "s": s, "joint": joint, "a_private": a_private,
        "a_card": a_card, "a_loan": a_loan, "b_private": b_private, "s_bank": s_bank,
        "shares": shares,
    }


def sw_money(value) -> Decimal:
    return Decimal(str(value)).quantize(Decimal("0.01"))


# Keys whose object, or list of objects, is a record of a kind: an account named as
# ``counterpart``, and the export's and the responses' lists under their plural.
SW_REFS = {
    "counterpart": "account", "accounts": "account", "shared_accounts": "account",
    "transactions": "transaction", "others_transactions": "transaction",
    "budget_entries": "entry", "others_budget_entries": "entry",
    "categories": "category", "allocations": "allocation", "tags": "tag",
}


def sw_idish(key) -> bool:
    return key is not None and (key == "id" or key.endswith("_id") or key.endswith("_ids"))


def sw_kind_matches(kind, key, own) -> bool:
    """Whether a number under ``key`` is an id of ``kind`` (typed private ids).

    ``kind`` ids appear under ``<kind>_id``, ``*_<kind>_id``, ``<kind>_ids`` and
    ``*_<kind>_ids``, and as ``id`` where ``own`` (the kinds the enclosing object
    or list row stands for) holds ``kind``. Any other ``id`` is some other table's.
    """
    if key == "id":
        return kind in own
    return (key in (f"{kind}_id", f"{kind}_ids")
            or key.endswith((f"_{kind}_id", f"_{kind}_ids")))


def sw_leaks(body, private_ids=(), numbers=(), path="$", rows=None, refs=None):
    """Every leak in a JSON tree, envelopes included.

    A leak is a string containing ``PRIVATE``, a private id, or one of
    ``numbers`` anywhere (a sentinel amount such as a hidden loan's interest).

    ``private_ids`` is either a plain collection, matched under any id key
    (``id``, ``*_id``, ``*_ids``) whatever table it came from, or a dict of kind
    to ids (``{"account": [...], "transaction": [...]}``), matched only where
    that kind appears (``sw_kind_matches``): an id of a different table that
    happens to be equal is not a leak. For a typed call:

    - an object under a ``<kind>`` or ``*_<kind>`` key has its own ``id`` of that kind;
    - ``rows`` names the kind of the rows when ``body`` is a list of rows or an
      ``{"items": [...]}`` envelope: their own ``id`` only, not nested objects;
    - ``refs`` maps further keys to a kind (``SW_REFS``): an object, or each
      object of a list, under it has its own ``id`` of that kind (kinds the call
      holds no ids of are skipped);
    - any other ``id`` is ignored.
    """
    typed = isinstance(private_ids, dict)
    if typed:
        by_kind = {kind: set(ids) for kind, ids in private_ids.items()}
    else:
        private_ids = set(private_ids)
        by_kind = {}
    if (rows is not None or refs) and not typed:
        raise ValueError("rows and refs need typed private_ids")
    # A shared refs map (``SW_REFS``) may name kinds this call holds no ids of.
    refs = {k: kind for k, kind in (refs or {}).items() if kind in by_kind}
    numbers = {round(float(n), 2) for n in numbers}
    found = []

    def context(key, value, at_root):
        kinds = set()
        if isinstance(value, dict):
            kinds |= {k for k in by_kind if key == k or key.endswith(f"_{k}")}
        if key in refs:
            kinds.add(refs[key])
        if at_root and rows is not None and key == "items" and isinstance(value, list):
            kinds.add(rows)
        return kinds

    def walk(node, where, key=None, own=frozenset(), at_root=False):
        if isinstance(node, dict):
            for k, v in node.items():
                if PRIVATE in str(k):
                    found.append((where, k))
                name = str(k)  # a dict keyed by id has int keys
                if isinstance(v, (dict, list)):
                    child = context(name, v, at_root)
                else:
                    child = own
                walk(v, f"{where}.{k}", name, child)
        elif isinstance(node, list):
            for i, v in enumerate(node):
                walk(v, f"{where}[{i}]", key, own)
        elif isinstance(node, str):
            if PRIVATE in node:
                found.append((where, node))
        elif isinstance(node, (int, float)) and not isinstance(node, bool):
            if typed:
                hit = any(node in ids and sw_kind_matches(kind, key, own)
                          for kind, ids in by_kind.items())
            else:
                hit = sw_idish(key) and node in private_ids
            if hit:
                found.append((where, node))
            if round(float(node), 2) in numbers:
                found.append((where, node))

    own_root = frozenset({rows}) if rows is not None and isinstance(body, list) else frozenset()
    walk(body, path, own=own_root, at_root=True)
    return found


# --- Card installments stored before PR3 -----------------------------------------------------

@pytest.fixture
def legacy_card_installments(monkeypatch):
    """Card installments created through the API are stored as they were before
    new ones were charged on the statement close: on the submitted day, with the
    request's own day fields (``budget_entries._installment_on_close`` bypassed).

    For test modules written against that schedule (posting, review, auto-post,
    the forecast, card credit). Such a row is a legacy row: it behaves exactly as
    it did before, which is what these modules pin. The create path's own rules
    are tested in ``test_installment_close_integration.py``.
    """
    from app.routers import budget_entries

    monkeypatch.setattr(budget_entries, "_installment_on_close",
                        lambda db, entry_in, sent: (entry_in.next_occurrence, sent))


# --- Household tag shares (STU-233) ---------------------------------------------------------

def hh_household(db, who) -> int:
    """``who``'s Household system tag id (made when missing: ``sw_people`` users
    are created outside registration)."""
    from app.core.tags import ensure_household_tag

    tag = ensure_household_tag(db, who["id"])
    db.commit()
    return tag.id


def hh_tag_share(db, sharer, holder) -> int:
    """``sharer`` shares their Household tag with ``holder`` (a row, written directly;
    the endpoints are tested in ``test_household_shares_integration.py``)."""
    from app.models.tag_share import TagShare

    share = TagShare(tag_id=hh_household(db, sharer), user_id=holder["id"])
    db.add(share)
    db.commit()
    return share.id


@pytest.fixture
def hh(sw_client, sw_db, sw_people):
    """The Household-share world: owner A, partner B (editor on A's joint
    account), and a third user C holding both A's and B's Household tag shares.

    A's joint account carries A's Household tag. A also has a private bank,
    card (paid from the private bank), loan and spending wallet, every name
    carrying ``PRIVATE``. B and C each have a private bank. No records yet.
    """
    client, db = sw_client, sw_db
    a = sw_people("Alice", "Owner")
    b = sw_people("Bea", "Partner")
    c = sw_people("Cal", "Third")
    hh_a, hh_b, hh_c = (hh_household(db, w) for w in (a, b, c))
    joint = sw_post(client, a, "/accounts/", {
        "name": "Joint account", "account_type": "checking", "balance": 10_000,
        "tag_ids": [hh_a]})["id"]
    a_private = sw_post(client, a, "/accounts/", {
        "name": f"{PRIVATE} bank", "account_type": "checking", "balance": 5_000,
        "description": f"{PRIVATE} description"})["id"]
    a_card = sw_post(client, a, "/accounts/", {
        "name": f"{PRIVATE} card", "account_type": "credit", "balance": 0,
        "billing_cycle_start": 15, "days_until_due_date": 21,
        "payment_account_id": a_private, "credit_limit": 77_777})["id"]
    a_loan = sw_post(client, a, "/accounts/", {
        "name": f"{PRIVATE} loan", "account_type": "loan", "loan_kind": "auto",
        "balance": -100_000, "loan_annual_rate": 12, "loan_term_months": 24,
        "loan_payment_amount": 5_000, "loan_first_payment_date": "2026-10-20",
        "payment_account_id": a_private})["id"]
    a_wallet = sw_post(client, a, "/accounts/", {
        "name": f"{PRIVATE} wallet", "account_type": "checking", "balance": 800,
        "is_spending_wallet": True})["id"]
    b_private = sw_post(client, b, "/accounts/", {
        "name": "Bea bank", "account_type": "checking", "balance": 3_000})["id"]
    c_private = sw_post(client, c, "/accounts/", {
        "name": "Cal bank", "account_type": "checking", "balance": 2_000})["id"]
    b_share = sw_share(db, joint, b["id"], "editor", a["id"])
    return {
        "a": a, "b": b, "c": c, "hh_a": hh_a, "hh_b": hh_b, "hh_c": hh_c,
        "joint": joint, "a_private": a_private, "a_card": a_card, "a_loan": a_loan,
        "a_wallet": a_wallet, "b_private": b_private, "c_private": c_private,
        "b_share": b_share,
        "a_to_c": hh_tag_share(db, a, c), "b_to_c": hh_tag_share(db, b, c),
    }


# --- Cross-currency card payments (STU-303, STU-654) ---------------------------------------

@pytest.fixture
def frozen_fx_ref(monkeypatch):
    """Every clock a projection or statement route reads, frozen at FX_REF."""
    from app.core import time as time_module
    from app.routers import accounts as accounts_router
    from app.services import forecast as forecast_module

    for module in (time_module, accounts_router, forecast_module):
        monkeypatch.setattr(module, "naive_utc_now", lambda: FX_REF)
    return FX_REF


@pytest.fixture
def cc(sw_client, sw_people):
    """Owner A: PHP Checking 50,000, USD Savings 1,000, EUR Cash 1,000 (no EUR
    rate is stored) and a USD card paid from PHP Checking, with a posted USD
    300 charge on 25 Oct (statement closing 19 Nov, due 1 Dec)."""
    client = sw_client
    a = sw_people("Cass", "Card")

    def make(name, currency, balance, account_type="checking", **extra):
        return sw_post(client, a, "/accounts/", {
            "name": name, "account_type": account_type, "currency": currency,
            "balance": balance, **extra})["id"]

    php = make("PHP Checking", "PHP", 50_000)
    usd = make("USD Savings", "USD", 1_000)
    eur = make("EUR Cash", "EUR", 1_000)
    card = make("USD Card", "USD", 0, "credit", billing_cycle_start=20,
                days_until_due_date=10, payment_account_id=php)
    sw_post(client, a, "/transactions/", {
        "account_id": card, "transaction_type": "debit", "amount": 300, "currency": "USD",
        "transaction_date": "2026-10-25T00:00:00", "is_posted": True,
        "description": "Diner"})
    return {"a": a, "php": php, "usd": usd, "eur": eur, "card": card}
