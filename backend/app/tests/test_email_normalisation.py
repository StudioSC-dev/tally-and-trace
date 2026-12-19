"""STU-920: email lookups ignore letter case and surrounding whitespace.

``register`` stores the normalised email, and ``login``, ``resend-verification``,
``forgot-password``, the current-user check and the share picker find a user by it.
Two or more matches resolve to no one. Postgres computes the normalised form, so
these tests assert the behaviour through the routes, with the mailer mocked.

The AC5 fixture drops ``uq_users_lower_email`` for the test (the index would refuse
the second row once STU-922 tightens it) and puts it back from its saved definition.
"""
import secrets
import unicodedata
from functools import lru_cache
from unittest.mock import MagicMock

import pytest
from sqlalchemy import text

API = "/api/v1"
PASSWORD = "Password123!"
TRIM = " \t\n\x0b\f\r"
NBSP = "\u00a0"
GENERIC_RESET = {"message": "If that account exists, a reset link has been sent."}
GENERIC_RESEND = {"message": "If that account exists, a verification email has been sent."}
REGISTERED = {"message": "Check your email to verify your account."}
BAD_LOGIN = {"detail": "Incorrect email or password"}
NORMALISED = "lower(btrim(email, E' \\t\\n\\x0b\\f\\r'))"
INDEX = "uq_users_lower_email"


@lru_cache(maxsize=1)
def _hash() -> str:
    from app.core.auth import get_password_hash

    return get_password_hash(PASSWORD)


def _tag() -> str:
    return secrets.token_hex(5)


def _scalar(db, sql, **params):
    """One value, read in a transaction that is ended again so no lock lingers."""
    try:
        return db.execute(text(sql), params).scalar()
    finally:
        db.rollback()


def _ids_clause(ids):
    return ",".join(str(int(i)) for i in ids) or "NULL"


def _tokens(db, ids, token_type=None):
    sql = f"SELECT count(*) FROM email_tokens WHERE user_id IN ({_ids_clause(ids)})"
    if token_type:
        sql += f" AND token_type = '{token_type}'"
    return _scalar(db, sql)


def _refresh_tokens(db, ids):
    return _scalar(db, f"SELECT count(*) FROM refresh_tokens WHERE user_id IN ({_ids_clause(ids)})")


def _matching_rows(db, normalised):
    return _scalar(db, f"SELECT count(*) FROM users WHERE {NORMALISED} = :e", e=normalised)


def _purge(db, ids, *, commit=True):
    """Delete the users and their categories; the caller commits when ``commit`` is False."""
    from app.models.category import Category
    from app.models.user import User

    db.rollback()
    if not ids:
        return
    db.query(Category).filter(Category.user_id.in_(ids)).delete(synchronize_session=False)
    db.query(User).filter(User.id.in_(ids)).delete(synchronize_session=False)
    if commit:
        db.commit()


def _ids_for_address(db, address):
    """Ids of users whose stored email matches ``address`` the way the app matches it."""
    try:
        return [i for (i,) in db.execute(text(
            f"SELECT id FROM users WHERE normalize({NORMALISED}) = "
            "normalize(lower(btrim(:e, E' \\t\\n\\x0b\\f\\r')))"), {"e": address})]
    finally:
        db.rollback()


def _insert_user(db, email, *, verified=True, active=True):
    from app.models.user import User

    user = User(email=email, password_hash=_hash(), first_name="Nrm", last_name="Probe",
                is_verified=verified, is_active=active)
    db.add(user)
    db.flush()
    return user.id


def _login(client, email, password=PASSWORD):
    return client.post(f"{API}/auth/login", json={"email": email, "password": password})


def _me(client, token):
    return client.get(f"{API}/auth/me", headers={"Authorization": f"Bearer {token}"})


def _token_for(sub):
    from app.core.auth import create_access_token

    return create_access_token({"sub": sub})


@pytest.fixture
def mailer(monkeypatch):
    sender = MagicMock(return_value=True)
    monkeypatch.setattr("app.routers.auth.send_email", sender)
    return sender


def _recipients(sender):
    return [call.kwargs["to"] for call in sender.call_args_list]


class _Users:
    """Users inserted directly, with the exact stored email; removed afterwards."""

    def __init__(self, db):
        self.db = db
        self.ids = []
        self.addresses = []

    def make(self, email, *, verified=True, active=True):
        uid = _insert_user(self.db, email, verified=verified, active=active)
        self.db.commit()
        self.ids.append(uid)
        return uid

    def expect_registration(self, address):
        """Remove whatever user ``address`` ends up as, even if the register reply fails."""
        self.addresses.append(address)


@pytest.fixture
def users(sw_db):
    registry = _Users(sw_db)
    yield registry
    found = [i for address in registry.addresses for i in _ids_for_address(sw_db, address)]
    _purge(sw_db, registry.ids + found)


@pytest.fixture
def ambiguous(request, sw_db):
    """A factory: rows that a unique index on the normalised email would refuse.

    Saves the definition of ``uq_users_lower_email`` and drops it, inserts the rows,
    and commits before returning (requests use their own sessions). The finaliser
    always rolls back what is pending. Only if setup committed does it delete the
    rows and replay the saved definition, in one fresh transaction.
    """
    from app.core.database import SessionLocal

    sw_db.rollback()
    session = SessionLocal()
    state = {"definition": None, "committed": False, "ids": []}

    def finalise():
        try:
            session.rollback()
            if state["committed"]:
                # One transaction: the row deletions and the index replay commit together.
                _purge(session, state["ids"], commit=False)
                session.execute(text(state["definition"]))
                session.commit()
        finally:
            session.close()

    request.addfinalizer(finalise)

    def make(rows):
        assert state["definition"] is None, "one call per test"
        session.execute(text("SET LOCAL lock_timeout = '10s'"))
        state["definition"] = session.execute(text(
            "SELECT indexdef FROM pg_indexes "
            "WHERE schemaname = 'public' AND tablename = 'users' AND indexname = :n"),
            {"n": INDEX}).scalar_one()
        session.execute(text(f"DROP INDEX {INDEX}"))
        ids = [_insert_user(session, email) for email in rows]
        session.commit()
        state["committed"] = True
        state["ids"] = ids
        return ids

    return make


# --- AC1 ---------------------------------------------------------------------------------

def test_normalise_email_definition(sw_db):
    from app.core.emails import normalise_email

    def norm(value):
        return normalise_email(sw_db, value)

    try:
        for char in TRIM:
            assert norm(f"{char}Ab@X.com{char}") == "ab@x.com", repr(char)
        assert norm(f"{TRIM}Ab@X.com{TRIM[::-1]}") == "ab@x.com"
        assert norm(f"{NBSP}Ab@X.com{NBSP}") == f"{NBSP}ab@x.com{NBSP}"
        assert norm("A b@X.com") == "a b@x.com"
        assert norm("\u00dcNAL@\u00c9X.com") == "\u00fcnal@\u00e9x.com"
        for value in (" Ab@X.com ", f"{NBSP}\u00dcb@X.com", "A b@X.com", "\tPlain@x.com\n"):
            assert norm(norm(value)) == norm(value), repr(value)
    finally:
        sw_db.rollback()


# --- AC2 ---------------------------------------------------------------------------------

def test_register_stores_normalised(sw_client, sw_db, users, mailer):
    tag = _tag()
    body = {"email": f"Nrm-{tag}@X.com", "password": PASSWORD,
            "first_name": "Reg", "last_name": "Probe"}
    users.expect_registration(body["email"])
    r = sw_client.post(f"{API}/auth/register", json=body)
    assert (r.status_code, r.json()) == (200, REGISTERED)
    stored = f"nrm-{tag}@x.com"
    (uid,) = _ids_for_address(sw_db, body["email"])
    assert _scalar(sw_db, "SELECT email FROM users WHERE id = :i", i=uid) == stored
    assert _recipients(mailer) == [[stored]]

    for again in (f"nrm-{tag}@x.com", f"NRM-{tag}@x.com"):
        r = sw_client.post(f"{API}/auth/register", json={**body, "email": again})
        assert (r.status_code, r.json()) == (200, REGISTERED), again
    assert _matching_rows(sw_db, stored) == 1
    assert mailer.call_count == 1


def test_register_refuses_legacy_padded_row(sw_client, sw_db, users, mailer):
    tag = _tag()
    users.make(f"legacy-{tag}@x.com ")
    body = {"email": f"Legacy-{tag}@x.com", "password": PASSWORD,
            "first_name": "Reg", "last_name": "Probe"}
    r = sw_client.post(f"{API}/auth/register", json=body)
    assert (r.status_code, r.json()) == (200, REGISTERED)
    assert _matching_rows(sw_db, f"legacy-{tag}@x.com") == 1
    assert mailer.call_count == 0

    before = _scalar(sw_db, "SELECT count(*) FROM users")
    r = sw_client.post(f"{API}/auth/register", json={**body, "email": "Demo@Example.com"})
    assert (r.status_code, r.json()) == (200, REGISTERED)
    assert _scalar(sw_db, "SELECT count(*) FROM users") == before
    assert mailer.call_count == 0


@pytest.mark.parametrize("local", ["\u00dcnal-{tag}", "J\u030c{tag}"], ids=["capital-u-umlaut", "j-combining-caron"])
def test_register_then_login_non_ascii(sw_client, sw_db, users, mailer, local):
    """The NFC spelling, which ``EmailStr`` gives a client, must work too.

    ``J`` + U+030C lowercases to ``j`` + U+030C, but the response's ``EmailStr`` turns
    that into the one character U+01F0 (NFC). Lookups compare the NFC form on both sides.
    """
    tag = _tag()
    given = f"{local.format(tag=tag)}@example.com"
    users.expect_registration(given)
    r = sw_client.post(f"{API}/auth/register", json={
        "email": given, "password": PASSWORD, "first_name": "Reg", "last_name": "Probe"})
    assert (r.status_code, r.json()) == (200, REGISTERED)
    (uid,) = _ids_for_address(sw_db, given)
    stored = _scalar(sw_db, "SELECT email FROM users WHERE id = :i", i=uid)
    returned = unicodedata.normalize("NFC", stored)
    sw_db.execute(text("UPDATE users SET is_verified = true WHERE id = :i"), {"i": uid})
    sw_db.commit()

    for label, email in (("original", given), ("returned", returned)):
        login = _login(sw_client, email)
        assert login.status_code == 200, (label, login.text)
        me = _me(sw_client, login.json()["access_token"])
        assert (me.status_code, me.json()["id"]) == (200, uid), label

    r = sw_client.post(f"{API}/auth/forgot-password", json={"email": returned})
    assert (r.status_code, r.json()) == (200, GENERIC_RESET)
    assert _tokens(sw_db, [uid], "reset_password") == 1


# --- AC3 ---------------------------------------------------------------------------------

LOOKUP_CASES = [
    (caller, kind)
    for caller in ("login", "forgot-password", "resend-verification", "lookup")
    for kind in ("lower", "upper", "padded")
] + [("lookup", "nbsp-padded")]


@pytest.mark.parametrize("caller,kind", LOOKUP_CASES)
def test_lookup_any_case(sw_client, sw_db, sw_people, users, mailer, caller, kind):
    tag = _tag()
    stored = f"MiXed.{tag}@Example.com "
    plain = stored.strip().lower()
    typed = {"lower": plain, "upper": plain.upper(), "padded": f"  {plain}  ",
             "nbsp-padded": f"{NBSP}{plain}{NBSP}"}[kind]
    uid = users.make(stored, verified=caller != "resend-verification")

    if caller == "login":
        r = _login(sw_client, typed)
        assert r.status_code == 200, r.text
        me = _me(sw_client, r.json()["access_token"])
        assert (me.status_code, me.json()["id"]) == (200, uid)
    elif caller == "forgot-password":
        r = sw_client.post(f"{API}/auth/forgot-password", json={"email": typed})
        assert (r.status_code, r.json()) == (200, GENERIC_RESET)
        assert _tokens(sw_db, [uid]) == 1
        assert _tokens(sw_db, [uid], "reset_password") == 1
        assert _recipients(mailer) == [[stored]]
    elif caller == "resend-verification":
        r = sw_client.post(f"{API}/auth/resend-verification", json={"email": typed})
        assert (r.status_code, r.json()) == (200, GENERIC_RESEND)
        assert _tokens(sw_db, [uid]) == 1
        assert _tokens(sw_db, [uid], "verify_email") == 1
        assert _recipients(mailer) == [[stored]]
    else:
        who = sw_people("Look", "Up")
        r = sw_client.get(f"{API}/users/lookup", params={"email": typed}, headers=who["headers"])
        if kind == "nbsp-padded":
            # The picker used Python's strip(), which removed U+00A0. Postgres keeps it.
            assert r.status_code == 404, r.text
        else:
            assert r.status_code == 200, r.text
            assert r.json()["id"] == uid


# --- AC4 ---------------------------------------------------------------------------------

def test_lookup_negative_cases(sw_client, sw_db, users, mailer):
    tag = _tag()
    verified = users.make(f"neg-ok-{tag}@example.com")
    inactive = users.make(f"neg-off-{tag}@example.com", active=False)
    unknown = f"neg-none-{tag}@example.com"
    all_tokens = "SELECT count(*) FROM email_tokens"
    tokens_before = _scalar(sw_db, all_tokens)

    r = _login(sw_client, unknown)
    assert (r.status_code, r.json()) == (401, BAD_LOGIN)
    r = sw_client.post(f"{API}/auth/forgot-password", json={"email": unknown})
    assert (r.status_code, r.json()) == (200, GENERIC_RESET)
    r = sw_client.post(f"{API}/auth/resend-verification", json={"email": unknown})
    assert (r.status_code, r.json()) == (200, GENERIC_RESEND)

    r = _login(sw_client, f"neg-ok-{tag}@example.com", "Wrong-Password1!")
    assert (r.status_code, r.json()) == (401, BAD_LOGIN)

    r = sw_client.post(f"{API}/auth/resend-verification", json={"email": f"NEG-OK-{tag}@example.com"})
    assert (r.status_code, r.json()) == (200, GENERIC_RESEND)

    r = sw_client.post(f"{API}/auth/forgot-password", json={"email": f"neg-off-{tag}@example.com"})
    assert (r.status_code, r.json()) == (200, GENERIC_RESET)

    assert _tokens(sw_db, [verified, inactive]) == 0
    assert _scalar(sw_db, all_tokens) == tokens_before
    assert mailer.call_count == 0


# --- AC5 ---------------------------------------------------------------------------------

def test_ambiguous_match(sw_client, sw_db, sw_people, users, ambiguous, mailer):
    from app.core.database import SessionLocal

    tag = _tag()
    first, second = f"amb-{tag}@example.com", f"Amb-{tag}@example.com "
    composed, decomposed = f"cmp-{tag}-\u01f0@example.com", f"cmp-{tag}-j\u030c@example.com"
    id1, id2, id3, id4 = ambiguous([first, second, composed, decomposed])
    pair = [id1, id2]
    who = sw_people("Amb", "Caller")
    users_before = _scalar(sw_db, "SELECT count(*) FROM users")
    tokens_before = _scalar(sw_db, "SELECT count(*) FROM email_tokens")

    for email in (first, second.strip()):
        r = _login(sw_client, email)
        assert (r.status_code, r.json()) == (401, BAD_LOGIN), email
    assert _refresh_tokens(sw_db, pair) == 0

    r = sw_client.post(f"{API}/auth/register", json={
        "email": f"AMB-{tag}@example.com", "password": PASSWORD,
        "first_name": "Reg", "last_name": "Probe"})
    assert (r.status_code, r.json()) == (200, REGISTERED)
    assert _scalar(sw_db, "SELECT count(*) FROM users") == users_before
    assert _scalar(sw_db, "SELECT count(*) FROM email_tokens") == tokens_before

    r = sw_client.post(f"{API}/auth/forgot-password", json={"email": first})
    assert (r.status_code, r.json()) == (200, GENERIC_RESET)
    assert _tokens(sw_db, pair) == 0
    assert mailer.call_count == 0

    r = sw_client.get(f"{API}/users/lookup", params={"email": first}, headers=who["headers"])
    assert r.status_code == 404, r.text

    for sub, expected in ((first, id1), (second, id2)):
        me = _me(sw_client, _token_for(sub))
        assert (me.status_code, me.json()["id"]) == (200, expected), repr(sub)
    assert _me(sw_client, _token_for(f"AMB-{tag}@example.com")).status_code == 401

    # Resend last, with both rows unverified, so a wrong pick would create a token and a send
    # instead of stopping at the "already verified" guard. (The picker and login checks above
    # needed them verified, so this is the only step that changes them.)
    sw_db.execute(text(f"UPDATE users SET is_verified = false WHERE id IN ({_ids_clause(pair)})"))
    sw_db.commit()
    for email in (first, second.strip()):
        r = sw_client.post(f"{API}/auth/resend-verification", json={"email": email})
        assert (r.status_code, r.json()) == (200, GENERIC_RESEND), email
    assert _tokens(sw_db, pair) == 0
    assert mailer.call_count == 0

    # Two rows that differ only by Unicode composition are ambiguous too, for either spelling.
    for email in (composed, decomposed):
        r = _login(sw_client, email)
        assert (r.status_code, r.json()) == (401, BAD_LOGIN), repr(email)
    assert _refresh_tokens(sw_db, [id3, id4]) == 0

    # The fixture's rows are committed, so the index really was dropped for them.
    session = SessionLocal()
    try:
        assert session.execute(text(
            "SELECT count(*) FROM pg_indexes WHERE indexname = :n"), {"n": INDEX}).scalar() == 0
    finally:
        session.close()


# --- AC6 ---------------------------------------------------------------------------------

def test_old_mixed_case_token(sw_client, sw_db, users):
    tag = _tag()
    uid = users.make(f"Old.User-{tag}@example.com ")
    token = _token_for(f"Old.User-{tag}@example.com ")
    me = _me(sw_client, token)
    assert (me.status_code, me.json()["id"]) == (200, uid)

    sw_db.execute(text(f"UPDATE users SET email = {NORMALISED} WHERE id = :i"), {"i": uid})
    sw_db.commit()
    assert _scalar(sw_db, "SELECT email FROM users WHERE id = :i", i=uid) == f"old.user-{tag}@example.com"
    me = _me(sw_client, token)
    assert (me.status_code, me.json()["id"]) == (200, uid)

    assert _me(sw_client, _token_for(f"nobody-{tag}@example.com")).status_code == 401


# --- AC7 ---------------------------------------------------------------------------------

def test_share_creation_finds_legacy_user(sw_client, sw_people, users):
    tag = _tag()
    uid = users.make(f"Share.Legacy-{tag}@Example.com ")
    typed = f"Share.Legacy-{tag}@Example.com".upper()
    owner = sw_people("Own", "Er")
    headers = owner["headers"]

    r = sw_client.post(f"{API}/accounts/", json={
        "name": "Nrm account", "account_type": "checking", "balance": 0}, headers=headers)
    assert r.status_code in (200, 201), r.text
    account_id = r.json()["id"]

    r = sw_client.post(f"{API}/accounts/{account_id}/shares",
                       json={"email": typed, "role": "viewer"}, headers=headers)
    assert r.status_code in (200, 201), r.text
    assert r.json()["user_id"] == uid

    r = sw_client.post(f"{API}/tags/household/shares", json={"email": typed}, headers=headers)
    assert r.status_code in (200, 201), r.text
    assert r.json()["user_id"] == uid

    r = sw_client.get(f"{API}/users/lookup", params={"email": typed}, headers=headers)
    assert r.status_code == 200, r.text
    assert r.json()["id"] == uid
