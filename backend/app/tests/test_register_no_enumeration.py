"""STU-924: ``register`` answers every admitted request with the same reply, so it no
longer reveals whether an email has an account. ``example.com`` emails only."""
import threading
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError

from app.tests import _auth_event_cases as cases
from app.tests._auth_event_cases import (
    HEADERS,
    REGISTERED,
    auth_events,
    new_email,
    quiet_client,
    ref,
    register_body,
    same_headers,
    send,
    sql,
    tokens,
    user_ids_for,
    verify_token,
)
from app.tests.conftest import sw_db_reachable

# The shared fixtures, by name.
captured = cases.captured
hops = cases.hops
sender = cases.sender
users = cases.users
limiter_rows_removed = cases.limiter_rows_removed

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("limiter_rows_removed")]


def test_same_response(sw_client, hops, sender, captured, users):
    from app.core.seed import DEMO_EMAIL

    new = new_email("reg-same")
    users.adopt(new)
    existing_id, existing = users()
    demo_rows = len(user_ids_for(DEMO_EMAIL))

    replies = []
    for email in (new, existing.upper(), DEMO_EMAIL):
        r = send(sw_client, "register", register_body(email))
        assert (r.status_code, r.json()) == (200, REGISTERED)
        replies.append(r)
    assert replies[0].content == replies[1].content == replies[2].content
    same_headers(replies)
    assert len(sender.calls) == 1  # the new email only
    assert len(user_ids_for(DEMO_EMAIL)) == demo_rows

    (new_id,) = user_ids_for(new)
    events = auth_events(captured.records)
    assert [(e["event"], e["outcome"], e["subject"]) for e in events] == [
        ("register", "created", str(new_id)),
        ("register", "exists", str(existing_id)),
        ("register", "exists", ref(DEMO_EMAIL)[:12]),
    ]


def test_existing_changes_nothing(sw_client, hops, sender, captured, users):
    user_id, email = users(verified=False)
    verify_token(user_id)

    def snapshot():
        return ([tuple(r) for r in sql("SELECT * FROM users WHERE id = :u", u=user_id)],
                [tuple(r) for r in sql(
                    "SELECT * FROM email_tokens WHERE user_id = :u ORDER BY id", u=user_id)])

    before = snapshot()
    r = send(sw_client, "register", register_body(email.upper()))
    assert (r.status_code, r.json()) == (200, REGISTERED)
    assert snapshot() == before
    assert sender.calls == []
    events = auth_events(captured.records)
    assert [(e["outcome"], e["subject"]) for e in events] == [("exists", str(user_id))]


def test_new_sends_once(sw_client, hops, sender, captured, users):
    email = new_email("reg-new")
    users.adopt(email)
    r = send(sw_client, "register", register_body(email))
    assert (r.status_code, r.json()) == (200, REGISTERED)
    (user_id,) = user_ids_for(email)
    assert len(sender.calls) == 1 and sender.calls[0]["to"] == [email]
    assert tokens(user_id) == 1 and tokens(user_id, "verify_email") == 1
    events = auth_events(captured.records)
    assert [(e["outcome"], e["subject"]) for e in events] == [("created", str(user_id))]


def test_concurrent_duplicates(sw_client, hops, sender, captured, users, monkeypatch):
    """Five requests for one new email pass the existence check together; one inserts,
    four lose on the unique index and answer as for an existing email."""
    from app.core.database import SessionLocal, get_db
    from app.main import app
    from app.routers import auth as auth_router

    email = new_email("reg-race")
    users.adopt(email)
    barrier = threading.Barrier(5, timeout=5)
    real_lookup = auth_router.lookup_email

    def lookup_then_wait(db, value):
        found = real_lookup(db, value)
        barrier.wait()
        return found

    def bounded_db():
        """The request session with every transaction's waits bounded, so a worker that
        blocks on another's insert fails within seconds instead of hanging."""
        db = SessionLocal()

        @event.listens_for(db, "after_begin")
        def bound(session, transaction, connection):
            connection.exec_driver_sql("SET LOCAL lock_timeout = '5s'")
            connection.exec_driver_sql("SET LOCAL statement_timeout = '10s'")

        try:
            yield db
        finally:
            db.close()

    monkeypatch.setattr(auth_router, "lookup_email", lookup_then_wait)
    monkeypatch.setitem(app.dependency_overrides, get_db, bounded_db)
    replies, errors = [None] * 5, []

    def worker(i):
        try:
            replies[i] = send(TestClient(app), "register", register_body(email))
        except Exception as exc:  # recorded, asserted empty below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,), daemon=True) for i in range(5)]
    try:
        for t in threads:
            t.start()
    finally:
        # Joined here, inside the test, so no worker outlives the patches above.
        deadline = time.monotonic() + 60
        for t in threads:
            t.join(timeout=max(0.0, deadline - time.monotonic()))
    alive = [t.name for t in threads if t.is_alive()]
    assert not alive, f"worker threads still running after 60s: {alive}"
    assert errors == []

    assert [(r.status_code, r.json()) for r in replies] == [(200, REGISTERED)] * 5
    assert len({r.content for r in replies}) == 1
    same_headers(replies)
    (user_id,) = user_ids_for(email)
    assert tokens(user_id, "verify_email") == 1
    assert len(sender.calls) == 1
    events = auth_events(captured.records)
    assert sorted(e["outcome"] for e in events) == ["created"] + ["exists"] * 4
    assert {e["subject"] for e in events} == {str(user_id)}


NUL_PASSWORD = "Nul-pass1!\x00tail"

# Values the request schema let through before, which the password hasher or PostgreSQL
# text storage cannot take. Each must be refused before any account lookup.
UNSTORABLE = {
    "first_name-nul": {"first_name": "Ra\x00te"},
    "last_name-nul": {"last_name": "Pro\x00be"},
    "password-nul": {"password": NUL_PASSWORD},
}


@pytest.mark.parametrize("field", sorted(UNSTORABLE))
def test_unstorable_values_rejected_alike(sw_client, hops, sender, captured, users, field):
    existing_id, existing = users(verified=False)
    fresh = new_email("reg-unstorable")
    users.adopt(fresh)

    replies = []
    for email in (existing, fresh):
        body = {**register_body(email), **UNSTORABLE[field]}
        replies.append(send(sw_client, "register", body))
    assert [r.status_code for r in replies] == [422, 422], [r.text for r in replies]
    assert replies[0].content == replies[1].content
    same_headers(replies)
    detail = replies[0].json()["detail"]
    assert [e["loc"] for e in detail] == [["body", field.split("-")[0]]]

    assert user_ids_for(fresh) == []
    assert tokens(existing_id) == 0
    assert sender.calls == []
    assert auth_events(captured.records) == []


class _Orig(Exception):
    pass


def _orig(diag):
    orig = _Orig("violation")
    if diag is not None:
        orig.diag = diag
    return orig


@pytest.mark.parametrize("variant", ["other-constraint", "no-diag"])
def test_unrelated_integrity_error_is_500(sw_client, hops, sender, captured, users,
                                          monkeypatch, variant):
    email = new_email("reg-integrity")
    users.adopt(email)
    diag = SimpleNamespace(constraint_name="tags_user_id_name_key") \
        if variant == "other-constraint" else None
    exc = IntegrityError("INSERT", {}, _orig(diag))

    def failing(*_args, **_kwargs):
        raise exc

    monkeypatch.setattr("app.routers.auth.ensure_household_tag", failing)
    r = quiet_client().post("/api/v1/auth/register", json=register_body(email), headers=HEADERS)
    assert r.status_code == 500
    assert user_ids_for(email) == []
    assert sender.calls == []
    events = auth_events(captured.records)
    assert [(e["event"], e["outcome"], e["status"]) for e in events] == [
        ("register", "error", 500)]
