"""STU-924: one structured ``auth_event`` line per handled request on the five auth routes.

Client IPs come from ``X-Forwarded-For`` with ``CLIENT_IP_XFF_HOPS = 1``; documentation
addresses and ``example.com`` emails only. Mail is mocked (``sender``), and every record
from the root logger is captured at DEBUG (``captured``).
"""
import re

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.tests import _auth_event_cases as cases
from app.tests._auth_event_cases import (
    BAD_LOGIN,
    EVENT_CASES,
    FAILURE_CASES,
    GENERIC,
    GENERIC_RESET,
    IP,
    NEW_PASSWORD,
    PASSWORD,
    REGISTERED,
    T0,
    TOO_MANY,
    UA,
    UNAVAILABLE,
    XFF,
    add_rows,
    auth_events,
    count_statements,
    expected_body,
    faulty_db,
    ip_bucket,
    login_email_bucket,
    mail_bucket,
    new_email,
    password_hash_of,
    quiet_client,
    record_text,
    ref,
    register_body,
    reset_token,
    rows,
    run_event_case,
    run_failure_case,
    send,
    sql,
    tokens,
    user_ids_for,
)
from app.tests.conftest import sw_db_reachable

# The shared fixtures, by name.
captured = cases.captured
hops = cases.hops
no_cleanup = cases.no_cleanup
rl = cases.rl
rl_clock = cases.rl_clock
sender = cases.sender
token_calls = cases.token_calls
users = cases.users
limiter_rows_removed = cases.limiter_rows_removed

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("limiter_rows_removed")]


def _one_event(caplog):
    events = auth_events(caplog.records)
    assert len(events) == 1, events
    return events[0]


# --- AC1 --------------------------------------------------------------------------------------

@pytest.mark.parametrize("case", EVENT_CASES)
def test_each_event_fields(sw_client, hops, sender, captured, users, monkeypatch, case):
    c = run_event_case(case, sw_client, users, sender, monkeypatch)
    assert c.response.status_code == c.status, c.response.text
    body = expected_body(c)
    if body is not None:
        assert c.response.json() == body
    line = _one_event(captured)
    assert line["event"] == c.event
    assert line["route"] == c.route
    assert line["outcome"] == c.outcome
    assert line["status"] == c.response.status_code
    assert line["ip"] == IP
    assert line["ip_source"] == "xff"
    assert line["ua"] == UA
    assert line["subject"] == c.subject()


# Statement counts per branch at the base commit (bfb6dcd5, origin/main with STU-923),
# measured with this test's counting code: every statement the app engine sends during the
# request, the limiter's own sessions included. register-new loses one statement: the
# ``db.refresh(db_token)`` removed from ``_create_email_token``.
BASE_STATEMENTS = {
    "register-demo": 8,
    "register-duplicate": 8,
    "register-new": 20,
    "resend-not_found": 7,
    "forgot-not_found": 7,
}
EXPECTED_STATEMENTS = {case: (n - 1 if case == "register-new" else n)
                       for case, n in BASE_STATEMENTS.items()}


@pytest.mark.parametrize("case", sorted(BASE_STATEMENTS))
def test_subject_adds_no_statements(sw_client, hops, sender, users, no_cleanup, case):
    from app.core.seed import DEMO_EMAIL

    if case == "register-demo":
        route, body = "register", register_body(DEMO_EMAIL)
    elif case == "register-duplicate":
        _, existing = users()
        route, body = "register", register_body(existing.upper())
    elif case == "register-new":
        email = new_email("cnt")
        users.adopt(email)
        route, body = "register", register_body(email)
    else:
        route = "resend-verification" if case.startswith("resend") else "forgot-password"
        body = {"email": new_email("cnt")}
    with count_statements() as seen:
        r = send(sw_client, route, body)
    if route == "register":
        assert (r.status_code, r.json()) == (200, REGISTERED)
    else:
        assert (r.status_code, r.json()) == (200, GENERIC[route])
    assert len(seen) == EXPECTED_STATEMENTS[case], seen


def test_lookup_email_agrees(sw_client, users):
    from sqlalchemy import text

    from app.core.database import SessionLocal
    from app.core.emails import _matches, email_ref, find_user_by_email, lookup_email

    tag = new_email("agree").split("@")[0]
    _, single = users(email=f"{tag}-one@example.com")
    users(email=f"{tag}-\u01f0@example.com")
    users(email=f"{tag}-j\u030c@example.com")
    cases = [new_email("agree-unknown"), single.upper(), f"{tag}-\u01f0@example.com"]
    db = SessionLocal()
    try:
        for value in cases:
            db.execute(text("SELECT 1"))  # the transaction is open before counting
            with count_statements() as seen:
                found = lookup_email(db, value)
            assert len(seen) == 1, seen
            assert [u.id for u in found.users] == [u.id for u in _matches(db, value)]
            expected_user = find_user_by_email(db, value)
            assert (found.user.id if found.user else None) == (
                expected_user.id if expected_user else None)
            assert found.ref == email_ref(db, value)
            db.rollback()
        assert [len(lookup_email(db, v).users) for v in cases] == [0, 1, 2]
    finally:
        db.close()


# --- AC2 --------------------------------------------------------------------------------------

LIMIT_ROUTES = ["login", "register", "reset-password"]
MAIL_ROUTES = ["resend-verification", "forgot-password"]
IP_LIMITS = {"login": 10, "register": 5, "reset-password": 10, "resend-verification": 5,
             "forgot-password": 5}
LIMITER_CASES = (
    [f"ip-full-{r}" for r in LIMIT_ROUTES + MAIL_ROUTES]
    + ["email-full-login"] + [f"email-full-{r}" for r in MAIL_ROUTES]
    + ["both-full-login"]
    + [f"ip-failed-{r}" for r in LIMIT_ROUTES + MAIL_ROUTES]
    + ["ref-failed-login"] + [f"ref-failed-{r}" for r in MAIL_ROUTES]
    + [f"{kind}-{r}" for kind in ("handoff-failed", "reload-error", "reload-deleted")
       for r in ["login"] + MAIL_ROUTES]
)
FAULT = {"handoff-failed": "handoff", "reload-error": "reload_error",
         "reload-deleted": "user_deleted"}


def _route_of(case):
    for r in LIMIT_ROUTES + MAIL_ROUTES:
        if case.endswith("-" + r):
            return r
    raise AssertionError(case)


@pytest.mark.real_rate_limits
@pytest.mark.parametrize("case", LIMITER_CASES)
def test_limiter_rows(sw_client, hops, sender, captured, users, token_calls, rl_clock, rl,
                      monkeypatch, case):
    from app.core.database import engine

    route = _route_of(case)
    kind = case[:-len(route) - 1]
    eligible = {"resend-verification": dict(verified=False)}.get(route, {})
    user_id, email = users(**eligible)
    register_email = new_email("lim-reg")
    users.adopt(register_email)
    reset_value = reset_token(user_id) if route == "reset-password" else None
    hash_before = password_hash_of(user_id)
    # Computed before any patch of ``email_ref`` below.
    email_ref12 = ref(email)[:12]
    login_bucket = login_email_bucket(email, IP)
    route_mail_bucket = mail_bucket(route, email) if route in MAIL_ROUTES else None
    bodies = {
        "login": {"email": email, "password": PASSWORD},
        "register": register_body(register_email),
        "resend-verification": {"email": email},
        "forgot-password": {"email": email},
        "reset-password": {"token": reset_value, "new_password": NEW_PASSWORD},
    }

    if kind == "ip-full" or kind == "both-full":
        add_rows(ip_bucket(route, IP), IP_LIMITS[route], T0)
    if kind == "email-full" or kind == "both-full":
        if route == "login":
            add_rows(login_bucket, 5, T0)
        else:
            add_rows(route_mail_bucket, 3, T0)
    if kind == "ip-failed":
        calls = []

        def factory():
            calls.append(1)
            if len(calls) == 1:
                raise OperationalError("connect", {}, Exception("injected"))
            from app.core.database import SessionLocal

            return SessionLocal()
        monkeypatch.setattr(rl, "session_factory", factory)
    if kind == "ref-failed":
        def failing_ref(*_args, **_kwargs):
            raise RuntimeError("injected")
        monkeypatch.setattr("app.core.emails.email_ref", failing_ref)

    login_rows_before = rows(login_bucket) if route == "login" else None
    counts = None
    if kind in FAULT:
        with faulty_db(FAULT[kind], user_id) as counts:
            r = send(sw_client, route, bodies[route])
    else:
        r = send(sw_client, route, bodies[route])

    # The reply.
    if route in MAIL_ROUTES:
        assert (r.status_code, r.json()) == (200, GENERIC[route])
        assert "retry-after" not in r.headers
    elif kind in ("ip-full", "email-full", "both-full"):
        assert (r.status_code, r.json()) == (429, TOO_MANY)
        assert r.headers["Retry-After"]
    elif kind == "reload-deleted":
        assert (r.status_code, r.json()) == (401, BAD_LOGIN)
        assert r.headers["WWW-Authenticate"] == "Bearer"
    else:
        assert (r.status_code, r.json()) == (503, UNAVAILABLE)
    if route == "login":
        assert "tt_refresh" not in r.cookies

    # The line.
    line = _one_event(captured)
    assert line["route"] == route and line["status"] == r.status_code
    if kind in ("ip-full", "both-full"):
        expected = ("rate_limited", "ip", "-")
    elif kind == "email-full":
        expected = ("rate_limited", "email",
                    email_ref12 if route == "login" else str(user_id))
    elif kind == "ip-failed" or (kind == "ref-failed" and route == "login"):
        expected = ({"login": "login_fail", "register": "register",
                     "reset-password": "reset_fail", "resend-verification": "resend",
                     "forgot-password": "forgot"}[route], "error", "-")
    elif kind == "reload-deleted":
        expected = ("login_fail", "bad_credentials", str(user_id)) if route == "login" else (
            "resend" if route == "resend-verification" else "forgot", "not_found", str(user_id))
    else:  # ref-failed on a mail route, handoff-failed, reload-error
        expected = ({"login": "login_fail", "resend-verification": "resend",
                     "forgot-password": "forgot"}[route], "error", str(user_id))
    assert (line["event"], line["outcome"], line["subject"]) == expected

    # No work done.
    assert token_calls == [] and sender.calls == []
    assert user_ids_for(register_email) == []
    if route == "reset-password":
        assert password_hash_of(user_id) == hash_before

    if kind == "handoff-failed":
        assert counts.rollbacks == 1
        assert sql("SELECT count(*) FROM refresh_tokens WHERE user_id = :u",
                   u=user_id)[0][0] == 0
        if route == "login":
            assert rows(login_bucket) == 1  # reserved, never released
        else:
            assert rows(route_mail_bucket) == 0
    if kind in ("reload-error", "reload-deleted"):
        assert counts.rollbacks == 1
        assert counts.reloads == 1  # the reload only: no ref is computed after it
        assert sql("SELECT count(*) FROM refresh_tokens WHERE user_id = :u",
                   u=user_id)[0][0] == 0
        assert tokens(user_id) == 0
        if route == "login":
            assert login_rows_before == 0
            assert rows(login_bucket) == 0  # released before the reload
        else:
            assert rows(route_mail_bucket) == 1  # the judgement admitted it
        if kind == "reload-deleted":
            assert user_ids_for(email) == []
        assert engine.pool.checkedout() == 0

    if kind in FAULT:
        # The next request, on a fresh session, gets the normal reply.
        _, next_email = users(**eligible)
        follow = {"login": {"email": next_email, "password": PASSWORD}}.get(
            route, {"email": next_email})
        r = send(sw_client, route, follow)
        if route == "login":
            assert r.status_code == 200, r.text
            assert "tt_refresh" in r.cookies
        else:
            assert (r.status_code, r.json()) == (200, GENERIC[route])
            assert len(sender.calls) == 1


# --- AC3 --------------------------------------------------------------------------------------

def test_user_agent_field(sw_client, hops, sender, captured, users):
    from app.main import app

    local = TestClient(app)
    del local.headers["user-agent"]
    body = {"email": new_email("ua")}

    def ua_of(headers):
        captured.clear()
        r = local.post("/api/v1/auth/forgot-password", json=body, headers=headers)
        assert (r.status_code, r.json()) == (200, GENERIC_RESET)
        return _one_event(captured)["ua"]

    assert ua_of(dict(XFF)) == "-"
    assert ua_of({**XFF, "User-Agent": ""}) == "-"
    long_ua = "".join(chr(65 + i % 26) for i in range(500))
    assert ua_of({**XFF, "User-Agent": long_ua}) == long_ua[:200]

    captured.clear()
    local.post("/api/v1/auth/forgot-password", json=body,
               headers={**XFF, "User-Agent": "probe\nline"})
    records = [r for r in captured.records if "auth_event" in r.getMessage()]
    assert len(records) == 1
    assert "\n" not in records[0].getMessage()
    assert _one_event(captured)["ua"] == "probe\nline"

    _, email = users()
    sender.mode = "ok"
    captured.clear()
    r = local.post("/api/v1/auth/forgot-password", json={"email": email},
                   headers={**XFF, "User-Agent": f"probe {email}"})
    assert (r.status_code, r.json()) == (200, GENERIC_RESET)
    assert len(sender.calls) == 1
    holding = [rec for rec in captured.records if email.lower() in record_text(rec)]
    assert len(holding) == 1, [rec.getMessage() for rec in holding]
    assert holding[0].name == "app.auth_events"
    assert _one_event(captured)["ua"] == f"probe {email}"


# --- AC4 --------------------------------------------------------------------------------------

REGISTERED_EMAIL = "registered@example.com"  # replaced by an existing account

INVALID = {
    "register": ("register", {"email": "a@example.com", "first_name": "A", "last_name": "B"}),
    "register-first_name-nul": ("register", {**register_body(REGISTERED_EMAIL), "first_name": "A\x00"}),
    "register-last_name-nul": ("register", {**register_body(REGISTERED_EMAIL), "last_name": "B\x00"}),
    "register-password-nul": ("register", {**register_body(REGISTERED_EMAIL),
                                           "password": "Nul-pass1!\x00"}),
    "login": ("login", {"password": PASSWORD}),
    "resend-verification": ("resend-verification", {"email": "not-an-email"}),
    "forgot-password": ("forgot-password", {}),
    "reset-password": ("reset-password", {"token": "x" * 20, "new_password": "abc"}),
}


@pytest.mark.parametrize("case", sorted(INVALID))
def test_invalid_body_not_logged(sw_client, hops, captured, users, case):
    route, body = INVALID[case]
    if body.get("email") == REGISTERED_EMAIL:
        _, email = users()  # an existing account: still refused before any lookup
        body = {**body, "email": email}
    r = send(sw_client, route, body)
    assert r.status_code == 422
    assert auth_events(captured.records) == []


# --- AC5 --------------------------------------------------------------------------------------

@pytest.mark.parametrize("case", FAILURE_CASES)
def test_failure_table(sw_client, hops, sender, captured, users, monkeypatch, case):
    c = run_failure_case(case, sw_client, users, sender, monkeypatch)
    assert c.response.status_code == c.status, c.response.text
    body = expected_body(c)
    if body is not None:
        assert c.response.json() == body
    line = _one_event(captured)
    assert (line["event"], line["outcome"], line["status"]) == (c.event, c.outcome, c.status)
    c.check()


@pytest.mark.parametrize("route", ["login", "resend-verification"])
def test_database_error_logged(sw_client, hops, sender, captured, users, route):
    from app.core.database import SessionLocal, get_db
    from app.main import app

    injected = OperationalError("SELECT", {}, Exception("injected"))
    eligible = {"resend-verification": dict(verified=False)}.get(route, {})
    _, email = users(**eligible)
    body = {"email": email, "password": PASSWORD} if route == "login" else {"email": email}

    def override():
        db = SessionLocal()
        real_execute = db.execute

        def execute(statement, *args, **kwargs):
            if re.search(r"\busers\b", str(statement)):
                raise injected
            return real_execute(statement, *args, **kwargs)

        db.execute = execute
        try:
            yield db
        finally:
            db.close()

    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = override
    try:
        raising = TestClient(app)
        with pytest.raises(OperationalError) as ei:
            send(raising, route, body)
        assert ei.value is injected
        first = auth_events(captured.records)
        captured.clear()
        r = send(quiet_client(), route, body)
        assert r.status_code == 500
        second = auth_events(captured.records)
    finally:
        if previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous

    subject = ref(email)[:12] if route == "login" else "-"
    event_name = "login_fail" if route == "login" else "resend"
    for events in (first, second):
        assert len(events) == 1, events
        line = events[0]
        assert (line["event"], line["outcome"], line["status"], line["subject"]) == (
            event_name, "error", 500, subject)
    assert sender.calls == []


# --- AC11 -------------------------------------------------------------------------------------

@pytest.mark.parametrize("state", ["unknown", "inactive", "active", "deactivated-at-handoff"])
def test_forgot_password_unchanged(sw_client, hops, sender, captured, users, token_calls,
                                   state):
    if state == "unknown":
        email, user_id = new_email("forgot"), None
    else:
        user_id, email = users(active=(state != "inactive"))
    if state == "deactivated-at-handoff":
        with faulty_db("deactivated", user_id):
            r = send(sw_client, "forgot-password", {"email": email})
    else:
        r = send(sw_client, "forgot-password", {"email": email})
    assert (r.status_code, r.json()) == (200, GENERIC_RESET)
    sent = 1 if state == "active" else 0
    assert len(token_calls) == sent and len(sender.calls) == sent
    if user_id is not None:
        assert tokens(user_id, "reset_password") == sent
    expected = {"unknown": "not_found", "inactive": "inactive", "active": "sent",
                "deactivated-at-handoff": "inactive"}[state]
    line = _one_event(captured)
    assert (line["event"], line["outcome"]) == ("forgot", expected)
