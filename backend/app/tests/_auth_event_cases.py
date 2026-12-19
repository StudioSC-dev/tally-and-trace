"""Shared setup for the STU-924 auth event tests (not collected: leading underscore).

The event line, the mocked sender, log capture, and the case tables that both
``test_auth_event_log.py`` and ``test_auth_log_privacy.py`` run. Documentation addresses
and ``example.com`` emails only.
"""
import json
import logging
import re
import secrets
import threading
import traceback
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Callable, Optional

import pytest
from sqlalchemy import event
from sqlalchemy.exc import OperationalError

from app.tests import test_auth_rate_limits as shared
from app.tests import test_rate_limit_store as store
from app.tests.test_auth_rate_limits import (  # noqa: F401  (re-exported to the test modules)
    BAD_LOGIN,
    BAD_TOKEN,
    EXPIRED_TOKEN,
    GENERIC_RESEND,
    GENERIC_RESET,
    NEW_PASSWORD,
    PASSWORD,
    T0,
    TOO_MANY,
    UNAVAILABLE,
    WAIT,
    add_rows,
    ip_bucket,
    login_email_bucket,
    mail_bucket,
    new_email,
    password_hash_of,
    ref,
    register_body,
    reset_token,
    rows,
    sql,
    tokens,
    user_ids_for,
)
from app.tests.test_rate_limit_store import Boom, _faulty_session  # noqa: F401

# The shared fixtures, by name (test modules import the ones they use).
users = shared.users
token_calls = shared.token_calls
rl_clock = shared.rl_clock
rl = store.rl


@pytest.fixture
def no_cleanup(rl, rl_clock, monkeypatch):
    """The cleanup throttle stamped now, so no judgement in the test opens a cleanup;
    the stamp is put back afterwards."""
    monkeypatch.setattr(rl, "_last_cleanup", rl_clock())


@pytest.fixture
def limiter_rows_removed():
    """The limiter rows the test writes are deleted afterwards."""
    (last_id,) = sql("SELECT coalesce(max(id), 0) FROM auth_rate_events")[0]
    yield
    sql("DELETE FROM auth_rate_events WHERE id > :i", i=last_id)

API = "/api/v1"
REGISTERED = {"message": "Check your email to verify your account."}
XFF = {"X-Forwarded-For": "203.0.113.9, 198.51.100.7"}
IP = "198.51.100.7"
UA = "auth-event-test/1.0"
HEADERS = {**XFF, "User-Agent": UA}
WRONG_PASSWORD = "Wrong-pass1!"

ROUTE_EVENT = {
    "login": "login_fail",
    "register": "register",
    "resend-verification": "resend",
    "forgot-password": "forgot",
    "reset-password": "reset_fail",
}
GENERIC = {"resend-verification": GENERIC_RESEND, "forgot-password": GENERIC_RESET}


@pytest.fixture
def hops(monkeypatch):
    """``CLIENT_IP_XFF_HOPS = 1``: the client IP is the right-most ``X-Forwarded-For`` entry."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "CLIENT_IP_XFF_HOPS", 1)


class Sender:
    """The mocked ``send_email``: every attempt is recorded before any failure."""

    def __init__(self):
        self.mode = "ok"  # "ok" returns True, "false" returns False, "raise" raises
        self.calls = []
        self.raised = 0
        self._lock = threading.Lock()

    def __call__(self, *, to, subject, html_body):
        with self._lock:
            self.calls.append({"to": list(to), "html_body": html_body})
        if self.mode == "raise":
            with self._lock:
                self.raised += 1
            raise RuntimeError(f"provider refused {to} {html_body}")
        return self.mode == "ok"


@pytest.fixture
def sender(monkeypatch):
    s = Sender()
    monkeypatch.setattr("app.routers.auth.send_email", s)
    return s


CAPTURED_LOGGERS = (None, "app", "app.routers", "app.routers.auth", "app.services.email")


@pytest.fixture
def captured(caplog):
    """Every record at DEBUG and up. ``main.py`` sets four ``app`` loggers to INFO, so they
    are lowered too."""
    for name in CAPTURED_LOGGERS:
        caplog.set_level(logging.DEBUG, logger=name)
    return caplog


def auth_events(records) -> list:
    """The parsed ``auth_event`` records, each checked for its shape."""
    found = []
    for r in records:
        msg = r.getMessage()
        if "auth_event" not in msg:
            continue
        assert r.name == "app.auth_events", r.name
        assert r.levelno == logging.INFO
        assert msg.startswith("auth_event ")
        assert "\n" not in msg and "\r" not in msg
        pairs = json.loads(msg[len("auth_event "):], object_pairs_hook=list)
        assert tuple(k for k, _ in pairs) == (
            "event", "route", "outcome", "status", "ip", "ip_source", "ua", "subject")
        assert msg == "auth_event " + json.dumps(dict(pairs), separators=(",", ":"))
        obj = dict(pairs)
        assert type(obj["status"]) is int
        assert all(type(v) is str for k, v in obj.items() if k != "status")
        found.append(obj)
    return found


def record_text(record) -> str:
    """Everything a record can render: message, arguments, exception and stack text."""
    parts = [record.getMessage(), str(record.args)]
    if record.exc_info:
        parts.append("".join(traceback.format_exception(*record.exc_info)))
    parts.append(str(record.exc_text or ""))
    parts.append(str(record.stack_info or ""))
    return "\n".join(parts).lower()


def same_headers(responses) -> None:
    lists = [[(k.lower(), v) for k, v in r.headers.items() if k.lower() != "date"]
             for r in responses]
    assert all(lst == lists[0] for lst in lists), lists
    for lst in lists:
        names = {k for k, _ in lst}
        assert "set-cookie" not in names and "retry-after" not in names, lst


@contextmanager
def count_statements():
    """Every statement the app engine sends, as a list of SQL strings."""
    from app.core.database import engine

    seen = []

    def on_execute(conn, cursor, statement, parameters, context, executemany):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", on_execute)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", on_execute)


def quiet_client():
    """A client that answers 500 instead of raising, with no startup run."""
    from fastapi.testclient import TestClient

    from app.main import app

    return TestClient(app, raise_server_exceptions=False)


@contextmanager
def failing_commit(mode):
    """The token helper's commit fails: ``"before"`` raises without committing (a confirmed
    rollback), ``"after"`` commits and then raises (an unknown outcome)."""
    from app.routers import auth as auth_router

    real = auth_router._create_email_token

    def wrapped(db, **kwargs):
        real_commit = db.commit

        def commit():
            if mode == "after":
                real_commit()
            raise OperationalError("COMMIT", {}, Exception("injected"))

        db.commit = commit
        try:
            return real(db, **kwargs)
        finally:
            del db.commit

    auth_router._create_email_token = wrapped
    try:
        yield
    finally:
        auth_router._create_email_token = real


class FaultyDb:
    """Counts for a ``faulty_db`` run: rollbacks seen and ``FROM users`` statements after."""

    def __init__(self):
        self.rollbacks = 0
        self.reloads = 0


@contextmanager
def faulty_db(failure, user_id):
    """``get_db`` replaced by a session built on STU-923's ``_faulty_session``.

    ``"handoff"``: the request session's rollback raises before running the real one.
    ``"reload_error"``: the rollback runs; the first statement reading ``FROM users`` after it
    raises (as ``test_reload_failure_fails_closed``). ``"user_deleted"``: after the real
    rollback, another connection deletes the user. ``"deactivated"`` / ``"verified"``: after
    the real rollback, another connection marks the user inactive or verified."""
    from app.core.database import SessionLocal, get_db
    from app.main import app

    counts = FaultyDb()

    def rollback(real):
        counts.rollbacks += 1
        if failure == "handoff":
            raise OperationalError("ROLLBACK", {}, Boom())
        real()
        if counts.rollbacks != 1:
            return
        if failure == "user_deleted":
            sql("DELETE FROM users WHERE id = :u", u=user_id)
        elif failure == "deactivated":
            sql("UPDATE users SET is_active = false WHERE id = :u", u=user_id)
        elif failure == "verified":
            sql("UPDATE users SET is_verified = true WHERE id = :u", u=user_id)

    def execute(real, statement, *args, **kwargs):
        result = real(statement, *args, **kwargs)
        if counts.rollbacks and "FROM users" in str(statement):
            counts.reloads += 1
            if failure == "reload_error":
                raise OperationalError(str(statement), {}, Boom())
        return result

    def override():
        db = _faulty_session(SessionLocal, rollback=rollback, execute=execute)
        try:
            yield db
        finally:
            db.close()

    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = override
    try:
        yield counts
    finally:
        if previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous


def send(client, route, body, headers=None):
    return client.post(f"{API}/auth/{route}", json=body,
                       headers=HEADERS if headers is None else headers)


def verify_token(user_id) -> str:
    """A verification token row written directly; returns its value."""
    value = secrets.token_urlsafe(24)
    expires = datetime.now(timezone.utc) + timedelta(hours=1)
    sql("INSERT INTO email_tokens (user_id, token, token_type, expires_at) "
        "VALUES (:u, :v, 'verify_email', :e)", u=user_id, v=value, e=expires)
    return value


def token_rows(user_id, token_type):
    return [tuple(r) for r in sql(
        "SELECT id, token FROM email_tokens WHERE user_id = :u AND token_type = :t ORDER BY id",
        u=user_id, t=token_type)]


def _id_subject(user_id):
    def subject():
        return str(user_id)
    return subject


def _ref_subject(email):
    def subject():
        return ref(email)[:12]
    return subject


def _new_user_subject(email):
    def subject():
        (user_id,) = user_ids_for(email)
        return str(user_id)
    return subject


def _no_subject():
    return "-"


def _raiser(exc):
    def raising(*_args, **_kwargs):
        raise exc
    return raising


@dataclass
class Case:
    """One request run by a case table: its reply and what its event line must say."""

    response: object
    route: str
    status: int
    event: str
    outcome: str
    subject: Optional[Callable[[], str]] = None
    emails: list = field(default_factory=list)
    check: Callable[[], None] = lambda: None


# --- AC1: the events table --------------------------------------------------------------------

EVENT_CASES = [
    "login-ok", "login-unknown", "login-wrong-password", "login-inactive", "login-unverified",
    "register-created", "register-exists", "register-error",
    "resend-sent", "resend-error", "resend-not_found", "resend-inactive", "resend-verified",
    "forgot-sent", "forgot-error", "forgot-not_found", "forgot-inactive",
    "reset-ok", "reset-invalid", "reset-expired",
    "error-login", "error-register", "error-resend", "error-forgot", "error-reset",
]
# The cases that need the sender to succeed; every other case runs with a raising sender
# in the privacy test.
SUCCESS_CASES = {"register-created", "resend-sent", "forgot-sent"}


def _sender_mode(sender, case, mode, privacy):
    sender.mode = "raise" if privacy and case not in SUCCESS_CASES else mode


def run_event_case(case, client, users, sender, mp, privacy=False) -> Case:
    """Set up and send one AC1 case. ``mp`` is a MonkeyPatch scoped to the case."""
    _sender_mode(sender, case, "ok", privacy)
    if case.startswith("login-"):
        kind = case[len("login-"):]
        if kind == "unknown":
            email = new_email("evt")
            subject = _ref_subject(email)
        else:
            flags = {"inactive": dict(active=False), "unverified": dict(verified=False)}
            uid, email = users(**flags.get(kind, {}))
            subject = _id_subject(uid)
        password = WRONG_PASSWORD if kind in ("unknown", "wrong-password") else PASSWORD
        r = send(client, "login", {"email": email, "password": password})
        status, ev, outcome = {
            "ok": (200, "login_ok", "ok"),
            "unknown": (401, "login_fail", "bad_credentials"),
            "wrong-password": (401, "login_fail", "bad_credentials"),
            "inactive": (400, "login_fail", "inactive"),
            "unverified": (400, "login_fail", "unverified"),
        }[kind]
        return Case(r, "login", status, ev, outcome, subject, [email])

    if case.startswith("register-"):
        kind = case[len("register-"):]
        if kind == "exists":
            uid, existing = users()
            email = existing.upper()
            subject = _id_subject(uid)
        else:
            email = new_email("evt-reg")
            users.adopt(email)
            subject = _new_user_subject(email)
            if kind == "error":
                _sender_mode(sender, case, "false", privacy)
        r = send(client, "register", register_body(email))
        return Case(r, "register", 200, "register", kind, subject, [email])

    if case.startswith("resend-") or case.startswith("forgot-"):
        route = "resend-verification" if case.startswith("resend-") else "forgot-password"
        event_name = "resend" if route == "resend-verification" else "forgot"
        kind = case.split("-", 1)[1]
        eligible = dict(verified=False) if route == "resend-verification" else {}
        flags = {
            "sent": eligible, "error": eligible,
            "inactive": dict(active=False, verified=False) if event_name == "resend"
            else dict(active=False),
            "verified": dict(verified=True),
        }
        if kind == "not_found":
            email = new_email("evt")
            subject = _ref_subject(email)
        else:
            uid, email = users(**flags[kind])
            subject = _id_subject(uid)
        if kind == "error":
            _sender_mode(sender, case, "false", privacy)
        r = send(client, route, {"email": email})
        return Case(r, route, 200, event_name, kind, subject, [email])

    if case.startswith("reset-"):
        kind = case[len("reset-"):]
        uid, email = users()
        if kind == "ok":
            token, status, ev, outcome = reset_token(uid), 200, "reset_ok", "ok"
            subject = _id_subject(uid)
        elif kind == "invalid":
            token, status, ev, outcome = "x" * 20, 400, "reset_fail", "invalid_token"
            subject = _no_subject
        else:
            token, status, ev, outcome = (reset_token(uid, expired=True), 400, "reset_fail",
                                          "expired_token")
            subject = _no_subject
        r = send(client, "reset-password", {"token": token, "new_password": NEW_PASSWORD})
        return Case(r, "reset-password", status, ev, outcome, subject, [email])

    # The 500 cases: an unhandled exception inside the handler.
    kind = case[len("error-"):]
    quiet = quiet_client()
    if kind == "login":
        uid, email = users()
        mp.setattr("app.routers.auth.create_refresh_token", _raiser(RuntimeError("injected")))
        r = send(quiet, "login", {"email": email, "password": PASSWORD})
        return Case(r, "login", 500, "login_fail", "error", _id_subject(uid), [email])
    if kind == "register":
        email = new_email("evt-reg")
        users.adopt(email)
        mp.setattr("app.routers.auth.ensure_default_categories",
                   _raiser(RuntimeError("injected")))
        r = send(quiet, "register", register_body(email))
        return Case(r, "register", 500, "register", "error", _ref_subject(email),
                    [email])
    if kind == "resend":
        uid, email = users(verified=False)
        mp.setattr("app.routers.auth.lookup_email", _raiser(RuntimeError("injected")))
        r = send(quiet, "resend-verification", {"email": email})
        return Case(r, "resend-verification", 500, "resend", "error", _no_subject, [email])
    if kind == "forgot":
        uid, email = users()
        with failing_commit("before"):
            r = send(quiet, "forgot-password", {"email": email})
        return Case(r, "forgot-password", 500, "forgot", "error", _id_subject(uid), [email])
    assert kind == "reset", case
    uid, email = users()
    token = reset_token(uid)
    mp.setattr("app.routers.auth.get_password_hash", _raiser(RuntimeError("injected")))
    r = send(quiet, "reset-password", {"token": token, "new_password": NEW_PASSWORD})
    return Case(r, "reset-password", 500, "reset_fail", "error", _id_subject(uid), [email])


# --- AC5: the failures table ------------------------------------------------------------------

FAILURE_CASES = [
    "register-setup", "register-token-before", "register-token-after",
    "register-mail-false", "register-mail-raise",
    "resend-token-before", "resend-token-after", "resend-mail-false", "resend-mail-raise",
    "forgot-token-before", "forgot-token-after", "forgot-mail-false", "forgot-mail-raise",
]


def run_failure_case(case, client, users, sender, mp, privacy=False) -> Case:
    """Set up and send one AC5 row; ``Case.check`` asserts the rows it leaves."""
    route_key, failure = case.split("-", 1)
    attempts_before = len(sender.calls)
    mode = {"mail-false": "false", "mail-raise": "raise"}.get(failure, "ok")
    _sender_mode(sender, case, mode, privacy)

    def attempts():
        return len(sender.calls) - attempts_before

    def request(c, route, body):
        if failure.startswith("token-"):
            with failing_commit(failure[len("token-"):]):
                return send(c, route, body)
        return send(c, route, body)

    if route_key == "register":
        email = new_email("fail-reg")
        users.adopt(email)
        if failure == "setup":
            mp.setattr("app.routers.auth.ensure_default_categories",
                       _raiser(RuntimeError("injected")))
            r = send(quiet_client(), "register", register_body(email))

            def check():
                assert user_ids_for(email) == []
                assert attempts() == 0
            return Case(r, "register", 500, "register", "error", emails=[email], check=check)

        r = request(client, "register", register_body(email))

        def check():
            (uid,) = user_ids_for(email)
            expected_tokens = 0 if failure == "token-before" else 1
            assert tokens(uid) == expected_tokens
            assert tokens(uid, "verify_email") == expected_tokens
            assert attempts() == (1 if failure.startswith("mail-") else 0)
        return Case(r, "register", 200, "register", "error", emails=[email], check=check)

    if route_key == "resend":
        uid, email = users(verified=False)
        before = None
        if failure.startswith("token-"):
            verify_token(uid)
            before = token_rows(uid, "verify_email")
            assert len(before) == 1
        r = request(client, "resend-verification", {"email": email})

        def check():
            after = token_rows(uid, "verify_email")
            assert len(after) == 1
            if failure == "token-before":
                assert after == before
            elif failure == "token-after":
                assert after[0][1] != before[0][1]
            assert attempts() == (1 if failure.startswith("mail-") else 0)
        return Case(r, "resend-verification", 200, "resend", "error", emails=[email],
                    check=check)

    assert route_key == "forgot", case
    uid, email = users()
    before = None
    if failure.startswith("token-"):
        reset_token(uid)
        before = token_rows(uid, "reset_password")
        r = request(quiet_client(), "forgot-password", {"email": email})
        status = 500
    else:
        r = request(client, "forgot-password", {"email": email})
        status = 200

    def check():
        after = token_rows(uid, "reset_password")
        assert len(after) == 1
        if failure == "token-before":
            assert after == before
        elif failure == "token-after":
            assert after[0][1] != before[0][1]
        assert attempts() == (1 if failure.startswith("mail-") else 0)
    return Case(r, "forgot-password", status, "forgot", "error", emails=[email], check=check)


def expected_body(case: Case):
    """The exact reply body a case expects, where the case table fixes one."""
    if case.status == 500:
        return None
    if case.route == "register":
        return REGISTERED
    if case.route in GENERIC:
        return GENERIC[case.route]
    return None


SELECTS_USERS = re.compile(r"\busers\b")
