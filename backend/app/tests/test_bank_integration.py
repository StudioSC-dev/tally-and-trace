"""STU-814: an account (any type but cash) stores its bank.

The create and update rules (AC1-AC5), what each role sees and may change
(AC6, AC7) and that a request without ``bank`` behaves as before (AC10).
The migration is in ``test_bank_migration_integration.py``.
"""
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.tests.conftest import API, hh_household, hh_tag_share, sw_post, sw_share

BANKS = ["bdo", "bpi", "metrobank", "unionbank", "security_bank", "rcbc", "landbank", "pnb",
         "chinabank", "eastwest", "aub", "gotyme", "gcash", "maya", "hsbc", "cimb", "tonik",
         "maribank"]
NON_CASH = ["e_wallet", "savings", "checking", "credit", "loan"]
CHECK = "ck_accounts_bank"
LOAN_TERMS = {"loan_kind": "personal", "loan_annual_rate": 10, "loan_term_months": 12,
              "loan_payment_amount": 1000, "loan_first_payment_date": "2027-01-15"}


def _body(account_type="checking", **extra):
    return {"name": "Account", "account_type": account_type, "balance": 0, **extra}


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
    return db.execute(
        text("SELECT account_type::text, bank, card_network FROM accounts WHERE id = :i"),
        {"i": account_id}).one()


def _count(db, owner_id):
    db.expire_all()
    return db.execute(text("SELECT count(*) FROM accounts WHERE user_id = :u"),
                      {"u": owner_id}).scalar()


@pytest.fixture
def owner(sw_people):
    return sw_people("Bianca", "Banker")


# --- AC1 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("bank", BANKS)
def test_account_stores_bank(sw_client, sw_db, owner, bank):
    for account_type in NON_CASH if bank == BANKS[0] else ["checking"]:
        extra = LOAN_TERMS if account_type == "loan" else {}
        created = _create(sw_client, owner, _body(account_type, bank=bank, **extra))
        assert created["bank"] == bank
        assert _stored(sw_db, created["id"]).bank == bank
        assert _get(sw_client, owner, created["id"])["bank"] == bank
        listed = sw_client.get(f"{API}/accounts/?limit=100", headers=owner["headers"]).json()["items"]
        assert [a["bank"] for a in listed if a["id"] == created["id"]] == [bank]


@pytest.mark.parametrize("account_type", ["checking", "credit", "cash"])
@pytest.mark.parametrize("sent", ["omitted", "null"])
def test_account_creation_defaults_bank_to_null(sw_client, sw_db, owner, account_type, sent):
    body = _body(account_type)
    if sent == "null":
        body["bank"] = None
    created = _create(sw_client, owner, body)
    assert "bank" in created and created["bank"] is None
    assert _stored(sw_db, created["id"]).bank is None
    assert _get(sw_client, owner, created["id"])["bank"] is None


# --- AC2 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("path", ["stays_non_cash", "from_cash"])
def test_bank_update_semantics(sw_client, sw_db, owner, path):
    if path == "stays_non_cash":
        account = _create(sw_client, owner, _body(bank="bdo"))["id"]
        r = _put(sw_client, owner, account, {"name": "Renamed"})
        assert r.status_code == 200 and r.json()["bank"] == "bdo"
        assert _stored(sw_db, account).bank == "bdo"
        r = _put(sw_client, owner, account, {"account_type": "savings"})
        assert r.status_code == 200 and r.json()["bank"] == "bdo"
        r = _put(sw_client, owner, account, {"bank": None})
        assert r.status_code == 200 and r.json()["bank"] is None
        assert _stored(sw_db, account).bank is None
        r = _put(sw_client, owner, account, {"bank": "gcash"})
        assert r.status_code == 200 and r.json()["bank"] == "gcash"
        assert _stored(sw_db, account).bank == "gcash"
    else:
        for change in ({}, {"bank": None}):
            account = _create(sw_client, owner, _body("cash"))["id"]
            r = _put(sw_client, owner, account, {"account_type": "checking", **change})
            assert r.status_code == 200 and r.json()["bank"] is None
            assert _stored(sw_db, account) == ("checking", None, None)
        account = _create(sw_client, owner, _body("cash"))["id"]
        r = _put(sw_client, owner, account, {"account_type": "checking", "bank": "bpi"})
        assert r.status_code == 200 and r.json()["bank"] == "bpi"
        assert _stored(sw_db, account).bank == "bpi"


def test_bank_uses_locked_account_type(sw_client, sw_db, owner, monkeypatch):
    from app.core import locking
    from app.core.database import SessionLocal

    account = _create(sw_client, owner, _body(bank="bdo"))["id"]
    real = locking.lock_accounts

    def becomes_cash_first(db, ids):
        # Another request changes the type after this one read the account, before it locks.
        other = SessionLocal()
        try:
            other.execute(text("UPDATE accounts SET account_type = 'cash', bank = NULL "
                               "WHERE id = :i"), {"i": account})
            other.commit()
        finally:
            other.close()
        return real(db, ids)

    monkeypatch.setattr(locking, "lock_accounts", becomes_cash_first)
    r = _put(sw_client, owner, account, {"bank": "bpi"})
    assert r.status_code == 422, r.text
    assert _stored(sw_db, account) == ("cash", None, None)


# --- AC3 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("sent", ["omitted", "null"])
def test_type_change_to_cash_clears_bank(sw_client, sw_db, owner, sent):
    account = _create(sw_client, owner, _body(bank="metrobank"))["id"]
    body = {"account_type": "cash"}
    if sent == "null":
        body["bank"] = None
    r = _put(sw_client, owner, account, body)
    assert r.status_code == 200, r.text
    assert r.json()["account_type"] == "cash" and r.json()["bank"] is None
    assert _stored(sw_db, account) == ("cash", None, None)


@pytest.mark.parametrize("sent", ["omitted", "null"])
@pytest.mark.parametrize("route", ["create", "update"])
def test_cash_account_accepts_omitted_or_null_bank(sw_client, sw_db, owner, route, sent):
    extra = {"bank": None} if sent == "null" else {}
    if route == "create":
        created = _create(sw_client, owner, _body("cash", **extra))
        assert created["bank"] is None
        assert _stored(sw_db, created["id"]).bank is None
    else:
        account = _create(sw_client, owner, _body("cash"))["id"]
        r = _put(sw_client, owner, account, {"name": "Wallet", **extra})
        assert r.status_code == 200, r.text
        assert "bank" in r.json() and r.json()["bank"] is None
        assert _stored(sw_db, account) == ("cash", None, None)
        r = _put(sw_client, owner, account, {"account_type": "cash", **extra})
        assert r.status_code == 200 and r.json()["bank"] is None
        assert _stored(sw_db, account).bank is None


# --- AC4 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("case", ["create", "update_cash", "update_cash_with_type",
                                  "non_cash_to_cash"])
def test_bank_rejected_on_cash(sw_client, sw_db, owner, case):
    if case == "create":
        before = _count(sw_db, owner["id"])
        r = sw_client.post(f"{API}/accounts/", json=_body("cash", bank="bdo"),
                           headers=owner["headers"])
        assert r.status_code == 422, r.text
        assert _count(sw_db, owner["id"]) == before
    elif case.startswith("update_cash"):
        account = _create(sw_client, owner, _body("cash"))["id"]
        body = {"bank": "bdo"}
        if case == "update_cash_with_type":
            body["account_type"] = "cash"
        r = _put(sw_client, owner, account, body)
        assert r.status_code == 422, r.text
        assert _stored(sw_db, account) == ("cash", None, None)
    else:
        account = _create(sw_client, owner, _body(bank="bpi"))["id"]
        r = _put(sw_client, owner, account, {"account_type": "cash", "bank": "bdo"})
        assert r.status_code == 422, r.text
        assert _stored(sw_db, account) == ("checking", "bpi", None)


# --- AC5 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("route", ["create", "update"])
def test_bank_rejects_unknown_value(sw_client, sw_db, owner, route):
    if route == "create":
        before = _count(sw_db, owner["id"])
        r = sw_client.post(f"{API}/accounts/", json=_body(bank="other"), headers=owner["headers"])
        assert r.status_code == 422
        assert _count(sw_db, owner["id"]) == before
    else:
        account = _create(sw_client, owner, _body(bank="bdo"))["id"]
        r = _put(sw_client, owner, account, {"bank": "other"})
        assert r.status_code == 422
        assert _stored(sw_db, account).bank == "bdo"


@pytest.mark.parametrize("statement", ["insert", "update"])
def test_bank_check_constraint(sw_db, owner, sw_client, statement):
    if statement == "insert":
        sql = ("INSERT INTO accounts (user_id, name, account_type, balance, currency, bank) "
               "VALUES (:u, 'Raw', 'checking', 0, 'PHP', 'other')")
        params = {"u": owner["id"]}
    else:
        account = _create(sw_client, owner, _body(bank="bdo"))["id"]
        sql = "UPDATE accounts SET bank = 'other' WHERE id = :i"
        params = {"i": account}
    with pytest.raises(IntegrityError) as excinfo:
        sw_db.execute(text(sql), params)
        sw_db.flush()
    sw_db.rollback()
    assert CHECK in str(excinfo.value)


# --- AC6, AC7, AC10: a world of every role -----------------------------------------------------

ROLES = ["owner", "admin", "editor", "viewer", "tag_viewer"]


def build_world(sw_client, sw_db, sw_people, bank=True):
    a = sw_people("Alice", "Owner")
    people = {"owner": a, "admin": sw_people("Dee", "Admin"), "editor": sw_people("Bea", "Editor"),
              "viewer": sw_people("Vic", "Viewer"), "tag_viewer": sw_people("Cal", "Tagged"),
              "none": sw_people("Sam", "Stranger"),
              "dual": sw_people("Dan", "Dual")}
    household = hh_household(sw_db, a)
    card = sw_post(sw_client, a, "/accounts/", _body(
        "credit", name="Visa card", **({"bank": "bdo"} if bank else {}),
        card_network="visa", credit_limit=50_000, description="note",
        tag_ids=[household]))["id"]
    plain = sw_post(sw_client, a, "/accounts/", _body(
        "credit", name="Plain card", tag_ids=[household]))["id"]
    wallet = sw_post(sw_client, a, "/accounts/", _body(
        "cash", name="Wallet", tag_ids=[household]))["id"]
    outside = sw_post(sw_client, a, "/accounts/", _body(
        name="Outside", **({"bank": "gcash"} if bank else {})))["id"]
    for role in ("admin", "editor", "viewer"):
        for account in (card, plain, wallet):
            sw_share(sw_db, account, people[role]["id"], role, a["id"])
    for account in (card, plain, wallet):
        sw_share(sw_db, account, people["dual"]["id"], "viewer", a["id"])
    hh_tag_share(sw_db, a, people["tag_viewer"])
    hh_tag_share(sw_db, a, people["dual"])
    return {"people": people, "card": card, "plain": plain, "wallet": wallet,
            "outside": outside}


@pytest.fixture
def world(sw_client, sw_db, sw_people):
    return build_world(sw_client, sw_db, sw_people)


@pytest.fixture
def plain_world(sw_client, sw_db, sw_people):
    """The same world built without ever sending ``bank``."""
    return build_world(sw_client, sw_db, sw_people, bank=False)


@pytest.mark.parametrize("view", ["list", "detail"])
@pytest.mark.parametrize("role", ROLES)
def test_bank_visible_to_every_role(sw_client, world, role, view):
    who = world["people"][role]
    expected = {world["card"]: "bdo", world["plain"]: None, world["wallet"]: None}
    if view == "detail":
        rows = [_get(sw_client, who, account) for account in expected]
    else:
        r = sw_client.get(f"{API}/accounts/?limit=100", headers=who["headers"])
        assert r.status_code == 200, r.text
        rows = [row for row in r.json()["items"] if row["id"] in expected]
    assert len(rows) == 3
    for row in rows:
        assert row["my_role"] == role
        assert "bank" in row
        assert row["bank"] == expected[row["id"]]


@pytest.mark.parametrize("caller", ["owner", "dual", "tag_viewer"])
def test_household_dashboard_returns_bank_for_visible_account(sw_client, world, caller):
    a = world["people"]["owner"]
    who = world["people"][caller]
    r = sw_client.get(f"{API}/household/{a['id']}/dashboard", headers=who["headers"])
    assert r.status_code == 200, r.text
    accounts = {row["id"]: row for row in r.json()["accounts"]}
    assert {world["card"], world["plain"], world["wallet"]} <= set(accounts)
    assert accounts[world["card"]]["bank"] == "bdo"
    assert accounts[world["plain"]]["bank"] is None
    assert accounts[world["wallet"]]["bank"] is None
    for row in accounts.values():
        assert "bank" in row
    assert world["outside"] not in accounts


def test_household_dashboard_still_needs_the_tag_grant(sw_client, world):
    a = world["people"]["owner"]
    r = sw_client.get(f"{API}/household/{a['id']}/dashboard",
                      headers=world["people"]["viewer"]["headers"])
    assert r.status_code == 404, r.text


@pytest.mark.parametrize("bank", ["bdo", None])
def test_loan_auto_post_response_returns_bank(sw_client, sw_db, sw, bank):
    if bank is not None:
        sw_db.execute(text("UPDATE accounts SET bank = :b WHERE id = :i"),
                      {"b": bank, "i": sw["a_loan"]})
        sw_db.commit()
    r = sw_client.post(f"{API}/accounts/{sw['a_loan']}/auto-post", json={"enabled": False},
                       headers=sw["a"]["headers"])
    assert r.status_code == 200, r.text
    assert "bank" in r.json() and r.json()["bank"] == bank


@pytest.mark.parametrize("target", ["card", "wallet"])
@pytest.mark.parametrize("caller", ROLES + ["none"])
def test_bank_change_needs_settings_permission(sw_client, sw_db, world, caller, target):
    who = world["people"][caller]
    account = world[target]
    before = _stored(sw_db, account)
    r = _put(sw_client, who, account, {"bank": "bpi"})
    if caller in ("owner", "admin") and target == "card":
        assert r.status_code == 200, r.text
        assert r.json()["bank"] == "bpi"
        assert _stored(sw_db, account).bank == "bpi"
    elif caller in ("owner", "admin"):
        # An authorised caller sending a bank for cash gets the cash rule.
        assert r.status_code == 422, r.text
        assert _stored(sw_db, account) == before
    else:
        assert r.status_code == 404, r.text
        assert r.json()["detail"] == "Account not found"
        assert _stored(sw_db, account) == before


# What each role saw before this field: its keys, permission flags and redacted fields.
FULL_KEYS = {
    "id", "name", "account_type", "balance", "description", "currency", "credit_limit",
    "shares_limit_with_account_id", "due_date", "billing_cycle_start", "days_until_due_date",
    "minimum_due_rule", "card_network", "payment_account_id", "payment_overflow_account_id",
    "is_spending_wallet", "loan_kind", "loan_annual_rate", "loan_term_months",
    "loan_payment_amount", "loan_first_payment_date", "loan_amortization",
    "loan_payments_made_offset", "is_active", "created_at", "updated_at", "auto_post_enabled",
    "tags", "my_role", "permissions", "owner_id", "owner_name", "is_shared",
}
TAG_VIEWER_KEYS = {"id", "name", "account_type", "card_network", "currency", "balance", "tags",
                   "my_role", "permissions", "owner_name"}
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
def test_account_behavior_without_bank_is_unchanged(sw_client, sw_db, plain_world, role):
    world = plain_world
    who = world["people"][role]
    accounts = (world["card"], world["plain"], world["wallet"])
    r = sw_client.get(f"{API}/accounts/?limit=100", headers=who["headers"])
    assert r.status_code == 200, r.text
    listed = {row["id"]: row for row in r.json()["items"]}
    for account in accounts:
        detail = _get(sw_client, who, account)
        row = listed[account]
        # The one new field is the only difference from what each role saw before.
        assert row.pop("bank") is None and detail.pop("bank") is None
        assert row == detail
        assert set(row) == (TAG_VIEWER_KEYS if role == "tag_viewer" else FULL_KEYS)
        assert row["permissions"] == PERMISSIONS[role]
        assert row["my_role"] == role
        if role in ("viewer", "editor"):
            assert all(row[field] is None for field in MANAGER_ONLY)
        if role in ("owner", "admin") and account == world["card"]:
            assert row["credit_limit"] == 50_000 and row["description"] == "note"
        if role == "owner":
            assert row["is_shared"] is True
        elif role != "tag_viewer":
            assert row["is_shared"] is None
    assert world["outside"] not in listed or role == "owner"
    # Updates without the field keep their authorisation and outcome.
    r = _put(sw_client, who, world["plain"], {"name": f"Renamed by {role}"})
    sw_db.expire_all()
    name = sw_db.execute(text("SELECT name FROM accounts WHERE id = :i"),
                         {"i": world["plain"]}).scalar()
    if role in ("owner", "admin"):
        assert r.status_code == 200 and r.json()["name"] == f"Renamed by {role}"
        assert r.json()["bank"] is None
        assert name == f"Renamed by {role}"
    else:
        assert r.status_code == 404 and r.json()["detail"] == "Account not found"
        assert name == "Plain card"
    assert _stored(sw_db, world["plain"]) == ("credit", None, None)
    # Creation without it is as before.
    created = _create(sw_client, who, _body("checking", name=f"New by {role}"))
    assert created["my_role"] == "owner" and created["bank"] is None
    assert _stored(sw_db, created["id"]) == ("checking", None, None)


def test_bank_and_card_network_are_independent(sw_client, sw_db, owner):
    created = _create(sw_client, owner, _body("credit", bank="bdo", card_network="visa"))
    account = created["id"]
    assert (created["bank"], created["card_network"]) == ("bdo", "visa")
    assert _stored(sw_db, account) == ("credit", "bdo", "visa")
    r = _put(sw_client, owner, account, {"bank": "bpi"})
    assert r.status_code == 200
    assert (r.json()["bank"], r.json()["card_network"]) == ("bpi", "visa")
    assert _stored(sw_db, account) == ("credit", "bpi", "visa")
    r = _put(sw_client, owner, account, {"bank": None})
    assert r.status_code == 200
    assert (r.json()["bank"], r.json()["card_network"]) == (None, "visa")
    assert _stored(sw_db, account) == ("credit", None, "visa")
    r = _put(sw_client, owner, account, {"card_network": "jcb"})
    assert r.status_code == 200
    assert (r.json()["bank"], r.json()["card_network"]) == (None, "jcb")
    assert _stored(sw_db, account) == ("credit", None, "jcb")
