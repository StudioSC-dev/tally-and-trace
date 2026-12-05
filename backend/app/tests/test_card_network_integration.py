"""STU-810: a credit card account stores its card network.

The create and update rules (AC1-AC5), what each role sees and may change
(AC6, AC7) and that a request without ``card_network`` behaves as before (AC10).
The migration is in ``test_card_network_migration_integration.py``.
"""
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.tests.conftest import API, hh_household, hh_tag_share, sw_post, sw_share

NETWORKS = ["visa", "mastercard", "amex", "jcb", "unionpay", "discover"]
CHECK = "ck_accounts_card_network"


def _body(account_type="credit", **extra):
    return {"name": "Card", "account_type": account_type, "balance": 0, **extra}


def _create(client, who, body, expect=200):
    r = client.post(f"{API}/accounts/", json=body, headers=who["headers"])
    assert r.status_code == expect, r.text
    return r.json()


def _put(client, who, account_id, body):
    return client.put(f"{API}/accounts/{account_id}", json=body, headers=who["headers"])


def _get(client, who, account_id):
    r = client.get(f"{API}/accounts/{account_id}", headers=who["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _stored(db, account_id):
    db.expire_all()
    return db.execute(text("SELECT account_type::text, card_network FROM accounts WHERE id = :i"),
                      {"i": account_id}).one()


def _count(db, owner_id):
    db.expire_all()
    return db.execute(text("SELECT count(*) FROM accounts WHERE user_id = :u"),
                      {"u": owner_id}).scalar()


@pytest.fixture
def owner(sw_people):
    return sw_people("Nora", "Network")


# --- AC1 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("network", NETWORKS)
def test_credit_account_stores_card_network(sw_client, sw_db, owner, network):
    created = _create(sw_client, owner, _body(card_network=network))
    assert created["card_network"] == network
    assert _stored(sw_db, created["id"]).card_network == network
    assert _get(sw_client, owner, created["id"])["card_network"] == network
    listed = sw_client.get(f"{API}/accounts/", headers=owner["headers"]).json()["items"]
    assert [a["card_network"] for a in listed if a["id"] == created["id"]] == [network]


@pytest.mark.parametrize("account_type", ["credit", "checking"])
@pytest.mark.parametrize("sent", ["omitted", "null"])
def test_account_creation_defaults_card_network_to_null(sw_client, sw_db, owner, account_type, sent):
    body = _body(account_type)
    if sent == "null":
        body["card_network"] = None
    created = _create(sw_client, owner, body)
    assert "card_network" in created and created["card_network"] is None
    assert _stored(sw_db, created["id"]).card_network is None
    assert _get(sw_client, owner, created["id"])["card_network"] is None


# --- AC2 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("path", ["stays_credit", "to_credit", "stays_non_credit"])
def test_card_network_update_semantics(sw_client, sw_db, owner, path):
    if path == "stays_credit":
        account = _create(sw_client, owner, _body(card_network="visa"))["id"]
        r = _put(sw_client, owner, account, {"name": "Renamed"})
        assert r.status_code == 200 and r.json()["card_network"] == "visa"
        r = _put(sw_client, owner, account, {"card_network": None})
        assert r.status_code == 200 and r.json()["card_network"] is None
        assert _stored(sw_db, account).card_network is None
        r = _put(sw_client, owner, account, {"card_network": "jcb"})
        assert r.status_code == 200 and r.json()["card_network"] == "jcb"
        assert _stored(sw_db, account).card_network == "jcb"
    elif path == "to_credit":
        for change in ({}, {"card_network": None}):
            account = _create(sw_client, owner, _body("checking"))["id"]
            r = _put(sw_client, owner, account, {"account_type": "credit", **change})
            assert r.status_code == 200 and r.json()["card_network"] is None
            assert _stored(sw_db, account) == ("credit", None)
        account = _create(sw_client, owner, _body("checking"))["id"]
        r = _put(sw_client, owner, account, {"account_type": "credit", "card_network": "amex"})
        assert r.status_code == 200 and r.json()["card_network"] == "amex"
        assert _stored(sw_db, account) == ("credit", "amex")
    else:
        for change in ({}, {"card_network": None}):
            account = _create(sw_client, owner, _body("savings"))["id"]
            r = _put(sw_client, owner, account, {"name": "Renamed", **change})
            assert r.status_code == 200 and r.json()["card_network"] is None
            assert _stored(sw_db, account) == ("savings", None)


def test_card_network_uses_locked_account_type(sw_client, sw_db, owner, monkeypatch):
    from app.core import locking
    from app.core.database import SessionLocal

    account = _create(sw_client, owner, _body(card_network="visa"))["id"]
    real = locking.lock_accounts

    def becomes_non_credit_first(db, ids):
        # Another request changes the type after this one read the account, before it locks.
        other = SessionLocal()
        try:
            other.execute(text("UPDATE accounts SET account_type = 'checking', "
                               "card_network = NULL WHERE id = :i"), {"i": account})
            other.commit()
        finally:
            other.close()
        return real(db, ids)

    monkeypatch.setattr(locking, "lock_accounts", becomes_non_credit_first)
    r = _put(sw_client, owner, account, {"card_network": "mastercard"})
    assert r.status_code == 422, r.text
    assert _stored(sw_db, account) == ("checking", None)


# --- AC3 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("sent", ["omitted", "null"])
def test_type_change_clears_card_network(sw_client, sw_db, owner, sent):
    account = _create(sw_client, owner, _body(card_network="discover"))["id"]
    body = {"account_type": "checking"}
    if sent == "null":
        body["card_network"] = None
    r = _put(sw_client, owner, account, body)
    assert r.status_code == 200, r.text
    assert r.json()["account_type"] == "checking" and r.json()["card_network"] is None
    assert _stored(sw_db, account) == ("checking", None)


# --- AC4 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize(
    "case", ["create", "update_non_credit", "credit_to_non_credit", "shared_limit_primary",
             "shared_limit_secondary"])
def test_card_network_rejected_on_non_credit(sw_client, sw_db, owner, case):
    if case == "create":
        before = _count(sw_db, owner["id"])
        r = sw_client.post(f"{API}/accounts/", json=_body("checking", card_network="visa"),
                           headers=owner["headers"])
        assert r.status_code == 422, r.text
        assert _count(sw_db, owner["id"]) == before
    elif case == "update_non_credit":
        account = _create(sw_client, owner, _body("savings"))["id"]
        r = _put(sw_client, owner, account, {"card_network": "visa"})
        assert r.status_code == 422, r.text
        assert _stored(sw_db, account) == ("savings", None)
    elif case == "credit_to_non_credit":
        account = _create(sw_client, owner, _body(card_network="amex"))["id"]
        r = _put(sw_client, owner, account,
                 {"account_type": "checking", "card_network": "visa"})
        assert r.status_code == 422, r.text
        assert _stored(sw_db, account) == ("credit", "amex")
    else:
        # A card holding a shared limit, or using one: the shared-limit guard would answer
        # 409 to this type change, but the network is refused first.
        primary = _create(sw_client, owner, _body(
            name="Primary", card_network="amex", credit_limit=10_000))["id"]
        secondary = _create(sw_client, owner, _body(
            name="Secondary", card_network="visa", shares_limit_with_account_id=primary))["id"]
        account = primary if case == "shared_limit_primary" else secondary
        stored = _stored(sw_db, account)
        r = _put(sw_client, owner, account,
                 {"account_type": "checking", "card_network": "jcb"})
        assert r.status_code == 422, r.text
        assert _stored(sw_db, account) == stored == ("credit", stored.card_network)
        assert stored.card_network is not None


# --- AC5 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("route", ["create", "update"])
def test_card_network_rejects_unknown_value(sw_client, sw_db, owner, route):
    if route == "create":
        before = _count(sw_db, owner["id"])
        r = sw_client.post(f"{API}/accounts/", json=_body(card_network="other"),
                           headers=owner["headers"])
        assert r.status_code == 422
        assert _count(sw_db, owner["id"]) == before
    else:
        account = _create(sw_client, owner, _body(card_network="visa"))["id"]
        r = _put(sw_client, owner, account, {"card_network": "other"})
        assert r.status_code == 422
        assert _stored(sw_db, account).card_network == "visa"


@pytest.mark.parametrize("statement", ["insert", "update"])
def test_card_network_check_constraint(sw_db, owner, sw_client, statement):
    if statement == "insert":
        sql = ("INSERT INTO accounts (user_id, name, account_type, balance, currency, card_network) "
               "VALUES (:u, 'Raw', 'credit', 0, 'PHP', 'other')")
        params = {"u": owner["id"]}
    else:
        account = _create(sw_client, owner, _body(card_network="visa"))["id"]
        sql = "UPDATE accounts SET card_network = 'other' WHERE id = :i"
        params = {"i": account}
    with pytest.raises(IntegrityError) as excinfo:
        sw_db.execute(text(sql), params)
        sw_db.flush()
    sw_db.rollback()
    assert CHECK in str(excinfo.value)


# --- AC6, AC7, AC10: a world of every role -----------------------------------------------------

ROLES = ["owner", "admin", "editor", "viewer", "tag_viewer"]


def build_world(sw_client, sw_db, sw_people, network=True):
    a = sw_people("Alice", "Owner")
    people = {"owner": a, "admin": sw_people("Dee", "Admin"), "editor": sw_people("Bea", "Editor"),
              "viewer": sw_people("Vic", "Viewer"), "tag_viewer": sw_people("Cal", "Tagged"),
              "none": sw_people("Sam", "Stranger")}
    household = hh_household(sw_db, a)
    visa = sw_post(sw_client, a, "/accounts/", _body(
        name="Visa card", **({"card_network": "visa"} if network else {}), credit_limit=50_000, description="note",
        tag_ids=[household]))["id"]
    plain_card = sw_post(sw_client, a, "/accounts/", _body(
        name="Plain card", tag_ids=[household]))["id"]
    bank = sw_post(sw_client, a, "/accounts/", _body(
        "checking", name="Bank", tag_ids=[household]))["id"]
    outside = sw_post(sw_client, a, "/accounts/", _body(
        name="Outside card", **({"card_network": "jcb"} if network else {})))["id"]
    for role in ("admin", "editor", "viewer"):
        for account in (visa, plain_card, bank):
            sw_share(sw_db, account, people[role]["id"], role, a["id"])
    hh_tag_share(sw_db, a, people["tag_viewer"])
    return {"people": people, "visa": visa, "plain_card": plain_card, "bank": bank,
            "outside": outside}


@pytest.fixture
def world(sw_client, sw_db, sw_people):
    return build_world(sw_client, sw_db, sw_people)


@pytest.fixture
def plain_world(sw_client, sw_db, sw_people):
    """The same world built without ever sending ``card_network``."""
    return build_world(sw_client, sw_db, sw_people, network=False)


@pytest.mark.parametrize("view", ["list", "detail"])
@pytest.mark.parametrize("role", ROLES)
def test_card_network_visible_to_every_role(sw_client, world, role, view):
    who = world["people"][role]
    expected = {world["visa"]: "visa", world["plain_card"]: None, world["bank"]: None}
    if view == "detail":
        rows = [_get(sw_client, who, account) for account in expected]
    else:
        r = sw_client.get(f"{API}/accounts/?limit=100", headers=who["headers"])
        assert r.status_code == 200, r.text
        rows = [row for row in r.json()["items"] if row["id"] in expected]
    assert len(rows) == 3
    for row in rows:
        assert row["my_role"] == role
        assert "card_network" in row
        assert row["card_network"] == expected[row["id"]]


def test_household_dashboard_returns_card_network_for_visible_account(sw_client, world):
    a = world["people"]["owner"]
    viewer = world["people"]["tag_viewer"]
    r = sw_client.get(f"{API}/household/{a['id']}/dashboard", headers=viewer["headers"])
    assert r.status_code == 200, r.text
    accounts = {row["id"]: row for row in r.json()["accounts"]}
    assert accounts[world["visa"]]["card_network"] == "visa"
    assert accounts[world["plain_card"]]["card_network"] is None
    assert world["outside"] not in accounts


def test_loan_auto_post_response_has_null_card_network(sw_client, sw):
    r = sw_client.post(f"{API}/accounts/{sw['a_loan']}/auto-post", json={"enabled": False},
                       headers=sw["a"]["headers"])
    assert r.status_code == 200, r.text
    assert "card_network" in r.json() and r.json()["card_network"] is None


@pytest.mark.parametrize("caller", ROLES + ["none"])
def test_card_network_change_needs_settings_permission(sw_client, sw_db, world, caller):
    who = world["people"][caller]
    r = _put(sw_client, who, world["visa"], {"card_network": "mastercard"})
    if caller in ("owner", "admin"):
        assert r.status_code == 200, r.text
        assert r.json()["card_network"] == "mastercard"
        assert _stored(sw_db, world["visa"]).card_network == "mastercard"
    else:
        assert r.status_code == 404
        assert r.json()["detail"] == "Account not found"
        assert _stored(sw_db, world["visa"]).card_network == "visa"


# What each role saw before this field: its keys, permission flags and redacted fields.
FULL_KEYS = {
    "id", "name", "account_type", "balance", "description", "currency", "credit_limit",
    "shares_limit_with_account_id", "due_date", "billing_cycle_start", "days_until_due_date",
    "minimum_due_rule", "payment_account_id", "payment_overflow_account_id",
    "is_spending_wallet", "loan_kind", "loan_annual_rate", "loan_term_months",
    "loan_payment_amount", "loan_first_payment_date", "loan_amortization",
    "loan_payments_made_offset", "is_active", "created_at", "updated_at", "auto_post_enabled",
    "tags", "my_role", "permissions", "owner_id", "owner_name", "is_shared", "statement_closes",
}
TAG_VIEWER_KEYS = {"id", "name", "account_type", "currency", "balance", "tags", "my_role",
                   "permissions", "owner_name"}
MANAGER_ONLY = ("description", "credit_limit", "shares_limit_with_account_id",
                "minimum_due_rule", "payment_account_id", "payment_overflow_account_id",
                "loan_annual_rate", "loan_term_months", "loan_payment_amount",
                "loan_first_payment_date", "loan_amortization", "loan_payments_made_offset",
                "auto_post_enabled")
PERMISSIONS = {
    "owner": dict(can_edit_settings=True, can_manage_shares=True, can_add_transactions=True,
                  can_delete=True, can_view_details=True),
    "admin": dict(can_edit_settings=True, can_manage_shares=True, can_add_transactions=True,
                  can_delete=False, can_view_details=True),
    "editor": dict(can_edit_settings=False, can_manage_shares=False, can_add_transactions=True,
                   can_delete=False, can_view_details=True),
    "viewer": dict(can_edit_settings=False, can_manage_shares=False, can_add_transactions=False,
                   can_delete=False, can_view_details=True),
    "tag_viewer": dict(can_edit_settings=False, can_manage_shares=False,
                       can_add_transactions=False, can_delete=False, can_view_details=False),
}


@pytest.mark.parametrize("role", ROLES)
def test_account_behavior_without_card_network_is_unchanged(sw_client, sw_db, plain_world, role):
    world = plain_world
    who = world["people"][role]
    accounts = (world["visa"], world["plain_card"], world["bank"])
    r = sw_client.get(f"{API}/accounts/?limit=100", headers=who["headers"])
    assert r.status_code == 200, r.text
    listed = {row["id"]: row for row in r.json()["items"]}
    for account in accounts:
        detail = _get(sw_client, who, account)
        row = listed[account]
        # The one new field is the only difference from what each role saw before.
        assert row.pop("card_network") is None and detail.pop("card_network") is None
        # ``bank`` (STU-814) is covered in ``test_bank_integration.py``.
        assert row.pop("bank") is None and detail.pop("bank") is None
        assert row == detail
        assert set(row) == (TAG_VIEWER_KEYS if role == "tag_viewer" else FULL_KEYS)
        assert row["permissions"] == PERMISSIONS[role]
        assert row["my_role"] == role
        if role in ("viewer", "editor"):
            assert all(row[field] is None for field in MANAGER_ONLY)
        if role in ("owner", "admin") and account == world["visa"]:
            assert row["credit_limit"] == 50_000 and row["description"] == "note"
        if role == "owner":
            assert row["is_shared"] is True
        elif role != "tag_viewer":
            assert row["is_shared"] is None
    assert world["outside"] not in listed or role == "owner"
    # Updates without the field keep their authorisation and outcome.
    r = _put(sw_client, who, world["plain_card"], {"name": f"Renamed by {role}"})
    sw_db.expire_all()
    name = sw_db.execute(text("SELECT name FROM accounts WHERE id = :i"),
                         {"i": world["plain_card"]}).scalar()
    if role in ("owner", "admin"):
        assert r.status_code == 200 and r.json()["name"] == f"Renamed by {role}"
        assert r.json()["card_network"] is None
        assert name == f"Renamed by {role}"
    else:
        assert r.status_code == 404 and r.json()["detail"] == "Account not found"
        assert name == "Plain card"
    assert _stored(sw_db, world["plain_card"]) == ("credit", None)
    # Creation without it is as before.
    created = _create(sw_client, who, _body("checking", name=f"New by {role}"))
    assert created["my_role"] == "owner" and created["card_network"] is None
    assert _stored(sw_db, created["id"]) == ("checking", None)
