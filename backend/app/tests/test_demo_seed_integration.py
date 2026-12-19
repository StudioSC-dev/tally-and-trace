"""The demo seed is replaced by shape version, and only for the demo user (STU-229).

On startup ``seed_database`` compares the one-row ``demo_state`` table with
``DEMO_SHAPE_VERSION``: a missing row or another version replaces the demo
user's data; otherwise nothing changes and every id stays the same. Only the
user with the fixed demo email is touched, and a failure logs at error level
and leaves the database as it was. Shape 2 (STU-231) tags the demo: Household
and Business on the records the seed file names. Shape 3 (STU-232) adds the
Demo Partner, the owner's Joint Account shared with them as editor, household
bills on the joint account and the owner's card, and the partner's deposit.
Skips without a database.
"""
import hashlib
import json
import logging
import os
import secrets
from decimal import Decimal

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
REGISTERED = {"message": "Check your email to verify your account."}


@pytest.fixture(scope="module")
def client():
    from fastapi.testclient import TestClient
    from app.main import app

    with TestClient(app) as c:  # the lifespan runs the seed
        yield c


@pytest.fixture
def db(client):
    from app.core.database import SessionLocal

    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def seed(monkeypatch):
    """The seed module; any shape bump is undone and the demo restored afterwards."""
    from app.core import seed as module

    yield module
    monkeypatch.undo()
    module.seed_database()


def _snapshot(db):
    """The demo user's id, state row and the ids of everything it owns, tag links included."""
    from app.core.seed import DEMO_EMAIL
    from app.core.tags import LINKS
    from app.models import Account, Allocation, BudgetEntry, Category, Tag, Transaction, User
    from app.models.demo_state import DemoState

    db.expire_all()
    user = db.query(User).filter(User.email == DEMO_EMAIL).one()
    state = db.get(DemoState, 1)
    owned = {
        model.__tablename__: sorted(
            r.id for r in db.query(model).filter(model.user_id == user.id))
        for model in (Account, Category, Allocation, BudgetEntry, Transaction)
    }
    tags = {t.name: t.id for t in db.query(Tag).filter(Tag.user_id == user.id)}
    links = {
        table.name: sorted(tuple(row) for row in db.execute(
            table.select().where(table.c.tag_id.in_(list(tags.values())))))
        for table, _column in LINKS.values()
    }
    return {
        "user": user.id,
        "state": (state.shape_version, state.seeded_at) if state else None,
        "owned": owned,
        "tags": tags,
        "links": links,
    }


def _seed_counts():
    from app.core.seed import _SEED_FILE

    with open(_SEED_FILE) as f:
        data = json.load(f)
    return {
        "accounts": len(data["accounts"]), "categories": len(data["categories"]),
        "allocations": len(data["allocations"]),
        "budget_entries": len(data.get("budget_entries", [])),
        "transactions": len(data["transactions"]),
    }


def _seed_tag_names():
    """The demo user's tags after a reseed: the Household system tag and the seed's."""
    from app.core.seed import _SEED_FILE

    with open(_SEED_FILE) as f:
        data = json.load(f)
    return {"Household", *(t["name"] for t in data.get("tags", []))}


def _seed_link_counts():
    """How many records the seed file tags, per link table."""
    from app.core.seed import _SEED_FILE

    with open(_SEED_FILE) as f:
        data = json.load(f)
    return {
        link: sum(len(r.get("tags", [])) for r in data.get(key, []))
        for link, key in (("account_tags", "accounts"), ("budget_entry_tags", "budget_entries"),
                          ("transaction_tags", "transactions"))
    }


def _demo_account(db, user_id):
    from app.models import Account

    return db.query(Account).filter(Account.user_id == user_id).order_by(Account.id).first()


def test_startup_seeds_the_current_shape_and_the_demo_can_log_in(client, db, seed):
    from app.core.seed import DEMO_EMAIL, DEMO_PASSWORD, DEMO_SHAPE_VERSION

    snap = _snapshot(db)
    assert snap["state"][0] == DEMO_SHAPE_VERSION
    assert snap["owned"]["accounts"]  # other tests may add to the demo, so no exact counts
    r = client.post(f"{API}/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    assert r.status_code == 200, r.text


def test_a_repeated_startup_changes_nothing(db, seed):
    before = _snapshot(db)
    seed.seed_database()
    seed.seed_database()
    assert _snapshot(db) == before


def test_visitor_edits_survive_a_startup_with_the_same_shape(db, seed):
    account = _demo_account(db, _snapshot(db)["user"])
    account.name = "Edited by a visitor"
    db.commit()
    seed.seed_database()
    db.expire_all()
    assert _demo_account(db, account.user_id).name == "Edited by a visitor"


def test_a_shape_bump_replaces_the_demo_data(db, seed, monkeypatch):
    before = _snapshot(db)
    account = _demo_account(db, before["user"])
    account.name = "Edited by a visitor"
    db.commit()

    monkeypatch.setattr(seed, "DEMO_SHAPE_VERSION", seed.DEMO_SHAPE_VERSION + 1)
    seed.seed_database()

    after = _snapshot(db)
    assert after["user"] == before["user"]  # the user row is kept
    assert after["state"][0] == before["state"][0] + 1
    assert {table: len(ids) for table, ids in after["owned"].items()} == _seed_counts()
    for table, ids in before["owned"].items():
        assert not set(ids) & set(after["owned"][table]), table
    assert set(after["tags"]) == _seed_tag_names()
    assert {link: len(rows) for link, rows in after["links"].items()} == _seed_link_counts()
    assert after["tags"]["Household"] == before["tags"]["Household"]  # kept, like the user
    for name in set(before["tags"]) - {"Household"}:
        assert before["tags"][name] not in after["tags"].values(), name
    assert "Edited by a visitor" not in [
        a.name for a in db.query(type(account)).filter(type(account).user_id == after["user"])]


def test_a_missing_state_row_replaces_the_demo_data(db, seed):
    from app.models.demo_state import DemoState

    before = _snapshot(db)
    db.query(DemoState).delete()
    db.commit()

    seed.seed_database()

    after = _snapshot(db)
    assert after["state"][0] == seed.DEMO_SHAPE_VERSION
    assert after["user"] == before["user"]
    assert not set(before["owned"]["accounts"]) & set(after["owned"]["accounts"])
    assert {table: len(ids) for table, ids in after["owned"].items()} == _seed_counts()
    assert set(after["tags"]) == _seed_tag_names()
    assert {link: len(rows) for link, rows in after["links"].items()} == _seed_link_counts()


def test_shape_2_tags_the_demo_records_the_seed_names(client, db, seed):
    from app.core.seed import DEMO_EMAIL, DEMO_PASSWORD, DEMO_SHAPE_VERSION

    assert DEMO_SHAPE_VERSION == 8  # shapes 3–8 (STU-232, 233, 236, 217, 308) keep shape 2's tags
    seed.seed_database()
    r = client.post(f"{API}/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    headers = {"Authorization": f"Bearer {r.json()['access_token']}"}
    tags = {t["name"]: t for t in client.get(f"{API}/tags/", headers=headers).json()}
    assert (tags["Household"]["is_system"], tags["Business"]["is_system"]) == (True, False)

    def tagged(path, field, name):
        rows = client.get(f"{API}{path}", headers=headers, params={"limit": 100}).json()["items"]
        return sorted(r[field] for r in rows if name in [t["name"] for t in r["tags"]])

    assert tagged("/transactions/", "description", "Business") == [
        "Gas station fill-up", "Online purchase - Amazon"]
    assert tagged("/transactions/", "description", "Household") == [
        "Grocery shopping at Whole Foods", "Household groceries",
        "Projected September electric bill", "Water bill"]
    assert tagged("/budget-entries/", "name", "Household") == [
        "Electric Bill", "Internet", "Rent"]
    assert tagged("/accounts/", "name", "Household") == ["Cash Wallet", "Joint Account"]
    # The Cash Wallet's Household tag reaches the cash it receives.
    household = client.get(f"{API}/transactions/", headers=headers,
                           params={"tag": tags["Household"]["id"], "limit": 100}).json()
    assert "ATM withdrawal for weekend cash" in [t["description"] for t in household["items"]]


def test_the_demo_user_has_its_household_tag_and_a_reseed_drops_visitor_tags(
        client, db, seed, monkeypatch):
    from app.core.seed import DEMO_EMAIL, DEMO_PASSWORD

    r = client.post(f"{API}/auth/login", json={"email": DEMO_EMAIL, "password": DEMO_PASSWORD})
    headers = {"Authorization": f"Bearer {r.json()['access_token']}"}
    tags = client.get(f"{API}/tags/", headers=headers).json()
    assert [t["name"] for t in tags if t["is_system"]] == ["Household"]
    r = client.post(f"{API}/tags/", headers=headers, json={"name": "Added by a visitor"})
    assert r.status_code == 201, r.text
    before = _snapshot(db)

    monkeypatch.setattr(seed, "DEMO_SHAPE_VERSION", seed.DEMO_SHAPE_VERSION + 1)
    seed.seed_database()

    after = _snapshot(db)
    assert "Added by a visitor" not in after["tags"]
    assert after["tags"]["Household"] == before["tags"]["Household"]
    assert set(after["tags"]) == _seed_tag_names()


def test_a_reseed_never_touches_another_user(db, seed, monkeypatch):
    from app.core.auth import get_password_hash
    from app.models import Account, User
    from app.models.account import AccountType

    other = User(email=f"not-demo-{secrets.token_hex(6)}@example.com",
                 password_hash=get_password_hash("Password123!"),
                 first_name="Not", last_name="Demo", is_verified=True)
    db.add(other)
    db.commit()
    bank = Account(user_id=other.id, name="Mine", account_type=AccountType.CHECKING,
                   balance=Decimal("10.00"))
    db.add(bank)
    db.commit()
    try:
        monkeypatch.setattr(seed, "DEMO_SHAPE_VERSION", seed.DEMO_SHAPE_VERSION + 1)
        seed.seed_database()
        db.expire_all()
        assert [(a.id, a.name) for a in db.query(Account).filter(Account.user_id == other.id)] == [
            (bank.id, "Mine")]
        assert db.get(User, other.id).email == other.email
    finally:
        db.rollback()
        db.query(Account).filter(Account.user_id == other.id).delete()
        db.query(User).filter(User.id == other.id).delete()
        db.commit()


def test_a_failed_reseed_logs_an_error_and_changes_nothing(db, seed, monkeypatch, caplog):
    before = _snapshot(db)

    def boom(*_args):
        raise RuntimeError("seed data is broken")

    monkeypatch.setattr(seed, "DEMO_SHAPE_VERSION", seed.DEMO_SHAPE_VERSION + 1)
    monkeypatch.setattr(seed, "_load_seed_data", boom)
    with caplog.at_level(logging.ERROR, logger="app.core.seed"):
        seed.seed_database()  # never raises: startup must go on

    errors = [r for r in caplog.records if r.name == "app.core.seed" and r.levelno == logging.ERROR]
    assert errors and "seed data is broken" in (errors[0].exc_text or str(errors[0].exc_info))
    assert _snapshot(db) == before


def test_concurrent_startups_seed_once(db, seed, monkeypatch, caplog):
    """Two workers starting together after a shape bump: one reseeds, the other waits
    on the advisory lock and then finds the demo current."""
    import threading
    import time

    from app.core.database import engine

    monkeypatch.setattr(seed, "DEMO_SHAPE_VERSION", seed.DEMO_SHAPE_VERSION + 1)
    caplog.set_level(logging.INFO, logger=seed.logger.name)
    workers = [threading.Thread(target=seed.seed_database) for _ in range(2)]
    with engine.connect() as holder:
        # Hold the seed lock so both workers are queued on it before either runs.
        holder.execute(text("SELECT pg_advisory_lock(:k)"), {"k": seed._LOCK_KEY})
        for w in workers:
            w.start()
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            waiting = holder.execute(text(
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"
                " AND objid = :k AND database = (SELECT oid FROM pg_database"
                " WHERE datname = current_database())"), {"k": seed._LOCK_KEY}).scalar()
            if waiting >= 2:
                break
            time.sleep(0.05)
        assert waiting >= 2, "both workers should be waiting on the seed lock"
        holder.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": seed._LOCK_KEY})
        holder.commit()
    for w in workers:
        w.join(timeout=60)
        assert not w.is_alive()

    messages = [r.getMessage() for r in caplog.records]
    assert sum("replaced the demo user's data" in m for m in messages) == 1, messages
    assert sum("nothing to do" in m for m in messages) == 1, messages
    after = _snapshot(db)
    assert after["state"][0] == seed.DEMO_SHAPE_VERSION
    assert {table: len(ids) for table, ids in after["owned"].items()} == _seed_counts()


# --- Shape 3: the Demo Partner (STU-232) -----------------------------------------------

def _login(client, email):
    from app.core.seed import DEMO_PASSWORD

    r = client.post(f"{API}/auth/login", json={"email": email, "password": DEMO_PASSWORD})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _partner_snapshot(db):
    """The Demo Partner's id, accounts, transactions and the shares they hold."""
    from app.core.seed import DEMO_PARTNER_EMAIL
    from app.models import Account, Tag, Transaction, User
    from app.models.account_share import AccountShare
    from app.models.tag_share import TagShare

    db.expire_all()
    partner = db.query(User).filter(User.email == DEMO_PARTNER_EMAIL).one()
    return {
        "user": partner.id,
        "accounts": sorted(a.id for a in db.query(Account).filter(Account.user_id == partner.id)),
        "transactions": sorted(
            t.id for t in db.query(Transaction).filter(Transaction.user_id == partner.id)),
        "shares": sorted((s.id, s.account_id, s.role) for s in db.query(AccountShare).filter(
            AccountShare.user_id == partner.id)),
        "tag_shares": sorted((s.id, s.tag_id, tag.user_id, tag.is_system) for s, tag in db.query(
            TagShare, Tag).join(Tag, Tag.id == TagShare.tag_id).filter(
            TagShare.user_id == partner.id)),
    }


def test_shape_3_shares_the_joint_account_with_the_demo_partner(client, db, seed):
    from app.core.seed import DEMO_EMAIL, DEMO_PARTNER_EMAIL

    seed.seed_database()
    owner, partner = _login(client, DEMO_EMAIL), _login(client, DEMO_PARTNER_EMAIL)
    accounts = {a["name"]: a for a in client.get(
        f"{API}/accounts/", headers=partner, params={"limit": 100}).json()["items"]}
    # Shape 4: the owner's Household-tagged Cash Wallet, through the tag share.
    assert set(accounts) == {"Partner Checking", "Joint Account", "Cash Wallet"}
    assert accounts["Cash Wallet"]["my_role"] == "tag_viewer"
    joint = accounts["Joint Account"]
    assert (joint["my_role"], joint["owner_name"]) == ("editor", "Demo U.")
    assert joint["permissions"] == {"can_edit_settings": False, "can_manage_shares": False,
                                    "can_add_transactions": True, "can_delete": False,
                                    "can_view_details": True}
    assert accounts["Partner Checking"]["my_role"] == "owner"

    def rows(headers, path):
        return client.get(f"{API}{path}", headers=headers, params={"limit": 100}).json()["items"]

    mine = {t.get("description") or t.get("display_description"): t
            for t in rows(partner, "/transactions/")}
    deposit = mine["Deposit to the joint account"]
    assert (deposit["view"], deposit["amount"]) == ("full", 1500.0)
    assert deposit["transfer_to_account_id"] == joint["id"]
    assert mine["Water bill"]["view"] == "shared_full"
    # Shape 4: the owner's Household records on the private card, Limited (rule (c)).
    assert mine["Household groceries"]["view"] == "limited"
    assert "Rent" in [e.get("name") for e in rows(partner, "/budget-entries/")]
    entries = {e.get("name") or e.get("display_name"): e
               for e in rows(partner, "/budget-entries/")}
    assert entries["Internet"]["view"] == "limited"
    assert "Streaming Subscription" not in entries
    # The owner sees the deposit limited: the partner's account is not shared with them.
    theirs = {t["id"]: t for t in rows(owner, "/transactions/")}
    seen = theirs[deposit["id"]]
    assert (seen["view"], seen["display_description"], seen["created_by"]) == (
        "limited", "Transfer", "Demo P.")
    assert seen["account"] == {"id": None, "name": "Other account"}
    assert seen["counterpart"] == {"id": joint["id"], "name": "Joint Account"}
    # Every seeded row records its creator (null only on rows from before STU-232).
    from app.models.transaction import Transaction
    from app.models.user import User

    db.expire_all()
    ids = [u.id for u in db.query(User).filter(User.email.in_([DEMO_EMAIL, DEMO_PARTNER_EMAIL]))]
    seeded = db.query(Transaction).filter(Transaction.user_id.in_(ids)).all()
    assert len({t.user_id for t in seeded}) == 2
    assert all(t.created_by_actor == t.user_id for t in seeded)


def test_the_demo_partner_logs_in_and_cannot_share(client, db, seed):
    from app.core.seed import DEMO_PARTNER_EMAIL

    partner = _login(client, DEMO_PARTNER_EMAIL)
    me = client.get(f"{API}/auth/me", headers=partner).json()
    assert (me["first_name"], me["last_name"]) == ("Demo", "Partner")
    for path in ("/users/lookup?email=demo@example.com", "/shares/received"):
        assert client.get(f"{API}{path}", headers=partner).status_code == 403, path


def test_a_repeated_startup_keeps_the_demo_partner_as_it_is(db, seed):
    before = (_snapshot(db), _partner_snapshot(db))
    seed.seed_database()
    seed.seed_database()
    assert (_snapshot(db), _partner_snapshot(db)) == before
    assert before[1]["accounts"] and before[1]["transactions"] and before[1]["shares"]


def test_a_shape_bump_replaces_the_demo_partners_data(db, seed, monkeypatch):
    before, owner_before = _partner_snapshot(db), _snapshot(db)
    monkeypatch.setattr(seed, "DEMO_SHAPE_VERSION", seed.DEMO_SHAPE_VERSION + 1)
    seed.seed_database()
    after, owner_after = _partner_snapshot(db), _snapshot(db)
    assert after["user"] == before["user"]
    assert len(after["accounts"]) == len(before["accounts"]) == 1
    assert not set(after["accounts"]) & set(before["accounts"])
    assert not set(after["transactions"]) & set(before["transactions"])
    assert len(after["transactions"]) == 1
    [(_, account_id, role)] = after["shares"]
    assert role == "editor" and account_id in owner_after["owned"]["accounts"]
    assert account_id not in owner_before["owned"]["accounts"]
    # The owner's Household tag share (shape 4), on the kept Household tag.
    [(share_id, tag_id, sharer, system)] = after["tag_shares"]
    assert (tag_id, sharer, system) == (owner_after["tags"]["Household"], owner_after["user"], True)
    assert share_id not in [s[0] for s in before["tag_shares"]]


def test_a_missing_state_row_replaces_the_demo_partners_data(db, seed):
    from app.models.demo_state import DemoState

    before = _partner_snapshot(db)
    db.query(DemoState).delete()
    db.commit()
    seed.seed_database()
    after = _partner_snapshot(db)
    assert after["user"] == before["user"]
    assert not set(after["accounts"]) & set(before["accounts"])
    assert len(after["shares"]) == 1 and len(after["tag_shares"]) == 1


def test_a_missing_demo_partner_is_recreated(client, db, seed):
    from app.core.seed import DEMO_PARTNER_EMAIL
    from app.models import User
    from app.models.account_share import AccountShare

    partner = _partner_snapshot(db)
    seed._delete_demo_data(db, [db.get(User, partner["user"])])
    db.query(AccountShare).filter(AccountShare.user_id == partner["user"]).delete()
    db.query(User).filter(User.id == partner["user"]).delete()
    db.commit()
    seed.seed_database()
    after = _partner_snapshot(db)
    assert after["user"] != partner["user"] and len(after["shares"]) == 1
    _login(client, DEMO_PARTNER_EMAIL)


# --- Audit round 1, M ---------------------------------------------------------------------

def test_a_current_startup_restores_a_missing_demo_share_without_reseeding(db, seed):
    from app.models.account_share import AccountShare

    owner_before, partner_before = _snapshot(db), _partner_snapshot(db)
    [(share_id, joint, role)] = partner_before["shares"]
    db.query(AccountShare).filter(AccountShare.id == share_id).delete()
    db.commit()
    seed.seed_database()
    owner_after, partner_after = _snapshot(db), _partner_snapshot(db)
    # Nothing was reseeded: every id and the state row are as they were.
    assert owner_after == owner_before
    assert {k: v for k, v in partner_after.items() if k != "shares"} == \
        {k: v for k, v in partner_before.items() if k != "shares"}
    [(new_id, account_id, new_role)] = partner_after["shares"]
    assert (account_id, new_role) == (joint, role) and new_id != share_id
    # And a further startup changes nothing.
    seed.seed_database()
    assert (_snapshot(db), _partner_snapshot(db)) == (owner_after, partner_after)


@pytest.mark.parametrize("email", ["demo@example.com", "DEMO@example.com",
                                   "demo.partner@example.com", "Demo.Partner@Example.com"])
def test_registration_refuses_the_demo_emails_as_taken(client, db, email):
    from app.models import Category, User

    taken_email = f"share-{secrets.token_hex(6)}@example.com"
    taken = client.post(f"{API}/auth/register", json={
        "email": taken_email, "password": "Password123!",
        "first_name": "Taken", "last_name": "Probe"})
    assert (taken.status_code, taken.json()) == (200, REGISTERED)
    duplicate = client.post(f"{API}/auth/register", json={
        "email": taken_email, "password": "Password123!",
        "first_name": "Again", "last_name": "Probe"})
    r = client.post(f"{API}/auth/register", json={
        "email": email, "password": "Password123!", "first_name": "Not", "last_name": "Demo"})
    assert (r.status_code, r.json()) == (duplicate.status_code, duplicate.json()) == (
        200, REGISTERED)
    db.expire_all()
    assert db.query(User).filter(User.email == email, User.first_name == "Not").count() == 0
    taken_id = db.query(User.id).filter(User.email == taken_email).scalar()
    db.query(Category).filter(Category.user_id == taken_id).delete()
    db.query(User).filter(User.id == taken_id).delete()
    db.commit()


# --- Shape 4: the Household tag share (STU-233) -------------------------------------------

def test_shape_4_gives_the_partner_the_owners_household_view(client, db, seed):
    from app.core.seed import DEMO_EMAIL, DEMO_PARTNER_EMAIL

    seed.seed_database()
    owner, partner = _login(client, DEMO_EMAIL), _login(client, DEMO_PARTNER_EMAIL)
    me = client.get(f"{API}/auth/me", headers=owner).json()
    views = client.get(f"{API}/household/", headers=partner).json()
    assert [(v["sharer_id"], v["sharer_name"]) for v in views if not v["is_self"]] == [
        (me["id"], "Demo U.")]
    accounts = {a["name"]: a for a in client.get(
        f"{API}/accounts/", headers=owner, params={"limit": 100}).json()["items"]}
    assert accounts["Credit Card"]["payment_account_id"] == accounts["Joint Account"]["id"]
    # The Household bill on the owner's card is paid from the joint account and
    # counts once: as that card payment, never as "Paid from other accounts".
    body = client.get(f"{API}/household/{me['id']}/monthly", headers=partner,
                      params={"from": "2025-08", "to": "2025-09"}).json()
    zero = dict.fromkeys(("income", "expense", "fees", "moved_in", "moved_out",
                          "paid_from_other_accounts"), 0.0)
    assert [m["currencies"] for m in body["months"]] == [
        # Water bill 40; the partner's deposit 1500 and the ATM cash 500 into the
        # Household Cash Wallet; Whole Foods 45.5 on Main Checking. The 85 groceries
        # on the card are covered by the September card payment from the joint account.
        [{**zero, "currency": "PHP", "expense": 40.0, "moved_in": 2000.0,
          "paid_from_other_accounts": 45.5}],
        [{**zero, "currency": "PHP", "expense": 235.0}],
    ]
    upcoming = client.get(f"{API}/household/{me['id']}/transactions", headers=partner,
                          params={"limit": 100}).json()["items"]
    groceries = [t for t in upcoming if t.get("display_description") == "Household groceries"]
    assert [t["view"] for t in groceries] == ["limited"]
    assert groceries[0]["permissions"]["can_delete"] is False


def test_a_current_startup_restores_a_missing_tag_share_without_reseeding(db, seed):
    from app.models.tag_share import TagShare

    owner_before, partner_before = _snapshot(db), _partner_snapshot(db)
    [(share_id, tag_id, _, _)] = partner_before["tag_shares"]
    db.query(TagShare).filter(TagShare.id == share_id).delete()
    db.commit()
    seed.seed_database()
    owner_after, partner_after = _snapshot(db), _partner_snapshot(db)
    assert owner_after == owner_before
    [(new_id, new_tag, _, _)] = partner_after["tag_shares"]
    assert new_tag == tag_id and new_id != share_id
    assert partner_after["shares"] == partner_before["shares"]
    seed.seed_database()
    assert (_snapshot(db), _partner_snapshot(db)) == (owner_after, partner_after)


# --- Shape 8 (STU-308): the electric bill, the salary and the rebalanced budget ------------

# The figures proposed in the PR; the owner approves them there.
SALARY_USD = Decimal("1500.00")
ELECTRIC_PHP = Decimal("4800.00")
REBALANCE_PHP = {"Gym Membership": Decimal("2800.00"), "Brokerage Auto-Deposit": Decimal("30000.00"),
                 "Rent": Decimal("48000.00"), "Internet": Decimal("2500.00")}
# The amounts those rows held in shape 7, and a hash of the whole seed file as it was
# then (canonical JSON), so any other change to the seed shows up.
SHAPE_7_AMOUNTS = {"Monthly Salary": 55.0, "Electric Bill": 1200.0, "Gym Membership": 45.0,
                   "Brokerage Auto-Deposit": 500.0, "Rent": 2500.0, "Internet": 60.0}
# The two seeded transactions linked to the salary entry carried USD 55 in shape 7 (the
# posted one as 2,942.50 PHP at 53.50); shape 8 follows the salary at USD 1,500.00.
SHAPE_7_SALARY_TRANSACTIONS = {
    "Monthly salary deposit (converted from USD)": {
        "amount": 2942.50, "original_amount": 55.0, "projected_amount": 55.0},
    "Projected salary deposit (awaiting conversion)": {"amount": 55.0, "projected_amount": 55.0}}
SHAPE_7_SEED_SHA256 = "3f187b1b8c9d937285f4c1dd1e9cbefccd3e78407dbfdc62bc96cb85b30d1abf"


def _seed_entry(name):
    from app.core.seed import _SEED_FILE

    with open(_SEED_FILE) as f:
        data = json.load(f)
    (entry,) = [e for e in data["budget_entries"] if e["name"] == name]
    return entry


def _demo_entry(db, name):
    from app.core.seed import DEMO_EMAIL
    from app.models import BudgetEntry, User

    db.expire_all()
    uid = db.query(User.id).filter(User.email == DEMO_EMAIL).scalar()
    return db.query(BudgetEntry).filter(BudgetEntry.user_id == uid, BudgetEntry.name == name).one()


def _entry_tags(db, row):
    from app.core.tags import LINKS
    from app.models import BudgetEntry, Tag

    link, column = LINKS[BudgetEntry]
    return sorted(name for (name,) in db.query(Tag.name).join(link, link.c.tag_id == Tag.id)
                  .filter(link.c[column] == row.id))


def test_demo_electric_bill_row(db, seed):
    """AC1: a monthly household electric bill in PHP, on the 20th of the month."""
    entry = _seed_entry("Electric Bill")
    assert (entry["entry_type"], entry["currency"], entry["cadence"], entry["account_id"],
            entry["end_mode"], entry["tags"], entry["lead_time_days"]) == (
        "EXPENSE", "PHP", "MONTHLY", 1, "indefinite", ["Household"], 5)
    assert entry["next_occurrence"].endswith("-20T07:00:00")
    assert Decimal("800.00") <= Decimal(str(entry["amount"])) <= Decimal("6000.00")
    assert Decimal(str(entry["amount"])) == ELECTRIC_PHP

    seed.seed_database()
    row = _demo_entry(db, "Electric Bill")
    assert (row.entry_type.value.upper(), row.currency.value, row.cadence.value.upper(), row.end_mode,
            row.lead_time_days, row.next_occurrence.day, _entry_tags(db, row)) == (
        "EXPENSE", "PHP", "MONTHLY", "indefinite", 5, 20, ["Household"])
    assert row.account.name == "Main Checking Account" and row.amount == ELECTRIC_PHP


def test_demo_salary_row(db, seed):
    """AC2: a monthly salary in USD on the Main Checking Account, on the 11th."""
    entry = _seed_entry("Monthly Salary")
    assert (entry["entry_type"], entry["currency"], entry["cadence"], entry["account_id"],
            entry["end_mode"], entry["lead_time_days"]) == (
        "INCOME", "USD", "MONTHLY", 1, "indefinite", 3)
    assert entry["next_occurrence"].endswith("-11T09:00:00")
    assert Decimal("1500.00") <= Decimal(str(entry["amount"])) <= Decimal("6000.00")
    assert Decimal(str(entry["amount"])) == SALARY_USD

    seed.seed_database()
    row = _demo_entry(db, "Monthly Salary")
    assert (row.entry_type.value.upper(), row.currency.value, row.cadence.value.upper(), row.end_mode,
            row.next_occurrence.day) == ("INCOME", "USD", "MONTHLY", "indefinite", 11)
    assert row.account.name == "Main Checking Account" and row.amount == SALARY_USD


def test_demo_rebalance_changes_only_listed_rows():
    """AC5: against the shape 7 seed, only the salary and electric amounts and the four
    rebalance rows' amounts differ; every other row and field is as it was."""
    from app.core.seed import _SEED_FILE

    with open(_SEED_FILE) as f:
        data = json.load(f)
    amounts = {e["name"]: e["amount"] for e in data["budget_entries"]}
    assert {n: Decimal(str(amounts[n])) for n in REBALANCE_PHP} == REBALANCE_PHP
    changed = {n for n, old in SHAPE_7_AMOUNTS.items() if amounts[n] != old}
    assert changed == set(SHAPE_7_AMOUNTS)  # each of the six moved, no more
    for name in REBALANCE_PHP:
        assert _seed_entry(name)["currency"] == "PHP" and _seed_entry(name)["entry_type"] == "EXPENSE"
    for entry in data["budget_entries"]:
        if entry["name"] in SHAPE_7_AMOUNTS:
            entry["amount"] = SHAPE_7_AMOUNTS[entry["name"]]
    reverted = 0
    for tx in data["transactions"]:
        if tx.get("budget_entry_id") == 1:
            tx.update(SHAPE_7_SALARY_TRANSACTIONS[tx["description"]])
            reverted += 1
    assert reverted == len(SHAPE_7_SALARY_TRANSACTIONS)
    canonical = json.dumps(data, sort_keys=True, separators=(",", ":")).encode()
    assert hashlib.sha256(canonical).hexdigest() == SHAPE_7_SEED_SHA256


def test_shape_version_bumped(db, seed):
    """AC3: the shape is 8, and a demo seeded at shape 7 is reseeded with the new figures."""
    from app.models.demo_state import DemoState

    assert seed.DEMO_SHAPE_VERSION == 8
    before = _snapshot(db)
    state = db.get(DemoState, 1)
    state.shape_version = 7
    db.commit()
    db.query(type(_demo_entry(db, "Electric Bill"))).filter_by(name="Electric Bill").update(
        {"amount": Decimal("1200.00")})
    db.commit()
    assert _demo_entry(db, "Electric Bill").amount == Decimal("1200.00")

    seed.seed_database()

    after = _snapshot(db)
    assert after["state"][0] == 8
    assert not set(before["owned"]["budget_entries"]) & set(after["owned"]["budget_entries"])
    assert _demo_entry(db, "Electric Bill").amount == ELECTRIC_PHP
    assert _demo_entry(db, "Monthly Salary").amount == SALARY_USD
