"""STU-923: the rate-limit store (``app.services.rate_limit``). Exact admission under
concurrency, durability across processes, retention, failing closed, and the keys and
settings. Marked ``real_rate_limits`` (defaults, empty table, conftest.py). Documentation
addresses and ``example.com`` emails only.
"""
import hashlib
import hmac
import json
import logging
import os
import subprocess
import sys
import threading
import time
from datetime import timedelta
from pathlib import Path

import pytest
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from app.tests.conftest import sw_db_reachable
from app.tests import test_auth_rate_limits as shared
from app.tests.test_auth_rate_limits import (
    GENERIC_RESEND,
    GENERIC_RESET,
    IP1,
    IP2,
    NEW_PASSWORD,
    PASSWORD,
    T0,
    UNAVAILABLE,
    WAIT,
    _reply,
    add_rows,
    all_buckets,
    ip_bucket,
    login,
    login_email_bucket,
    mail_bucket,
    new_email,
    password_hash_of,
    post,
    reset_token,
    rows,
    run_threads,
    sql,
    user_ids_for,
)

# The shared fixtures, by name.
client = shared.client
hash_calls = shared.hash_calls
hops = shared.hops
mail = shared.mail
rl_clock = shared.rl_clock
token_calls = shared.token_calls
users = shared.users

pytestmark = [
    pytest.mark.real_rate_limits,
    pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
]

BACKEND_DIR = Path(__file__).resolve().parents[2]


@pytest.fixture
def rl():
    from app.services import rate_limit

    return rate_limit


@pytest.fixture
def no_cleanup(rl, rl_clock):
    """The cleanup throttle stamped now, so no judgement in the test opens a cleanup."""
    rl._last_cleanup = rl_clock()


# --- AC8 (service) ----------------------------------------------------------------------------

def test_concurrent_judgements_exact(rl, rl_clock, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_IP_LIMIT", 7)
    decisions = []

    def judge(i):
        decisions.append(rl.judge_ip("login", IP1))

    assert run_threads(judge, 50) == []
    assert len(decisions) == 50
    assert sum(d.admitted for d in decisions) == 7
    assert rows(ip_bucket("login", IP1)) == 7


def test_concurrent_judgements_with_cleanup(rl, rl_clock, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_IP_LIMIT", 7)
    judged = [f"192.0.2.{i}" for i in range(1, 6)]
    others = [f"198.51.100.{i}" for i in range(1, 16)]
    expired_at = T0 - timedelta(hours=2)
    buckets = [ip_bucket("login", ip) for ip in judged + others]
    sql("INSERT INTO auth_rate_events (bucket, created_at) "
        "SELECT (:buckets)[1 + (g % 20)], :t FROM generate_series(0, 2499) g",
        buckets=buckets, t=expired_at)
    assert rows("login:ip:%") == 2500
    rl._last_cleanup = rl_clock()  # only the test's own cleanup thread cleans up

    cleanup_in_batch, half_judged = threading.Event(), threading.Event()
    real_delete = rl._delete_batch
    batches = []

    def delete_batch(s, cutoff):
        deleted = real_delete(s, cutoff)
        batches.append(deleted)
        if len(batches) == 1:
            cleanup_in_batch.set()
            assert half_judged.wait(WAIT), "the judgements never reached half way"
        return deleted

    monkeypatch.setattr(rl, "_delete_batch", delete_batch)
    times = {}
    cleanup_errors = []

    def cleanup():
        times["start"] = time.monotonic()
        try:
            rl._run_cleanup()
        except Exception as exc:
            cleanup_errors.append(exc)
        times["end"] = time.monotonic()

    cleaner = threading.Thread(target=cleanup)
    cleaner.start()
    assert cleanup_in_batch.wait(WAIT)

    lock = threading.Lock()
    finished = []
    decisions = []

    def judge(i):
        decision = rl.judge_ip("login", judged[i % 5])
        with lock:
            decisions.append(decision)
            finished.append(time.monotonic())
            if len(finished) == 25:
                half_judged.set()

    errors = run_threads(judge, 50)
    cleaner.join(timeout=WAIT)
    assert not cleaner.is_alive()
    assert errors == [] and cleanup_errors == []
    for ip in judged:
        bucket = ip_bucket("login", ip)
        assert sum(d.admitted for d in decisions if d.bucket == bucket) == 7
        assert rows(bucket) == 7
    assert sql("SELECT count(*) FROM auth_rate_events WHERE created_at < :c",
               c=T0 - timedelta(hours=1))[0][0] == 0
    assert len(batches) >= 3
    assert any(times["start"] <= at <= times["end"] for at in finished)


# --- AC9 --------------------------------------------------------------------------------------

CHILD = """
import json, sys
from datetime import datetime
from app.services import rate_limit
at = datetime.fromisoformat(sys.argv[1])
rate_limit.clock = lambda: at
from fastapi.testclient import TestClient
from app.main import app
r = TestClient(app).post("/api/v1/auth/reset-password",
                         json={"token": "x" * 20, "new_password": sys.argv[3]},
                         headers={"X-Forwarded-For": sys.argv[2]})
print(json.dumps({"status": r.status_code, "retry_after": r.headers.get("retry-after")}))
"""


def test_limits_survive_new_process(client, rl_clock):
    body = {"token": "x" * 20, "new_password": NEW_PASSWORD}
    rl_clock.set(T0)
    for _ in range(10):
        assert post(client, "reset-password", body, IP1).status_code == 400
    r = post(client, "reset-password", body, IP1)
    assert r.status_code == 429
    parent_retry = int(r.headers["Retry-After"])

    env = {
        "PATH": os.environ.get("PATH", ""),
        "DATABASE_URL": os.environ["DATABASE_URL"],
        "SECRET_KEY": os.environ.get("SECRET_KEY", "ci-test-secret-key"),
        "ENVIRONMENT": "test",
        "TT_DISABLE_DOTENV": "1",
        "CLIENT_IP_XFF_HOPS": "1",
    }
    later = (T0 + timedelta(seconds=10)).isoformat()
    result = subprocess.run([sys.executable, "-c", CHILD, later, IP1, NEW_PASSWORD],
                            cwd=BACKEND_DIR, env=env, capture_output=True, text=True,
                            timeout=120)
    assert result.returncode == 0, result.stderr
    out = json.loads(result.stdout.strip().splitlines()[-1])
    assert out == {"status": 429, "retry_after": str(parent_retry - 10)}


# --- AC10 -------------------------------------------------------------------------------------

def test_cleanup_boundary(rl, rl_clock, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "RATE_LIMIT_RESET_PASSWORD_IP_WINDOW_SECONDS", 7200)
    longest = timedelta(hours=2)
    add_rows("forgot-password:ip:192.0.2.1", 1, T0 - longest)  # exactly at the cutoff
    add_rows("login:ip:192.0.2.2", 1, T0 - longest - timedelta(milliseconds=1))
    add_rows("register:ip:192.0.2.3", 1, T0 - longest - timedelta(milliseconds=1))
    add_rows("reset-password:ip:192.0.2.4", 3, T0 - timedelta(minutes=90))
    add_rows("login:ip:192.0.2.5", 2, T0 - timedelta(seconds=30))

    real_delete = rl._delete_batch
    spy = []

    def delete_batch(s, cutoff):
        spy.append(cutoff)
        return real_delete(s, cutoff)

    monkeypatch.setattr(rl, "_delete_batch", delete_batch)
    assert rl.judge_ip("login", IP1).admitted  # triggers the cleanup
    assert spy == [T0 - longest]
    assert rows("forgot-password:ip:192.0.2.1") == 1
    assert rows("login:ip:192.0.2.2") == 0
    assert rows("register:ip:192.0.2.3") == 0
    assert rows("reset-password:ip:192.0.2.4") == 3
    assert rows("login:ip:192.0.2.5") == 2

    # A second cleanup within 5 minutes doesn't run.
    rl_clock.advance(299)
    assert rl.judge_ip("login", IP1).admitted
    assert len(spy) == 1
    rl_clock.advance(1)
    assert rl.judge_ip("login", IP2).admitted
    assert len(spy) == 2


class Boom(Exception):
    pass


def _faulty_session(real_factory, *, execute=None, rollback=None, close=None, commit=None):
    """A real session with chosen methods wrapped."""
    s = real_factory()
    real_execute, real_rollback, real_close, real_commit = s.execute, s.rollback, s.close, s.commit
    if execute:
        s.execute = lambda statement, *a, **k: execute(real_execute, statement, *a, **k)
    if rollback:
        s.rollback = lambda: rollback(real_rollback)
    if close:
        s.close = lambda: close(real_close)
    if commit:
        s.commit = lambda: commit(real_commit)
    return s


def _raise(*_args, **_kwargs):
    raise Boom()


def _assert_one_warning(caplog, name):
    records = [r for r in caplog.records if r.name == "app.services.rate_limit"]
    assert len(records) == 1, records
    record = records[0]
    assert record.levelno == logging.WARNING
    assert record.msg == "auth rate cleanup failed: %s"
    assert record.args == (name,)
    assert record.getMessage() == "auth rate cleanup failed: " + name
    assert record.exc_info is None


@pytest.mark.parametrize("failure", ["delete", "open", "rollback"])
def test_cleanup_failure_does_not_block(rl, rl_clock, monkeypatch, caplog, failure):
    from app.core.database import SessionLocal

    caplog.set_level(logging.WARNING, logger="app.services.rate_limit")
    add_rows("login:ip:192.0.2.9", 2, T0 - timedelta(hours=3))
    real_delete = rl._delete_batch
    opened = []

    def factory():
        opened.append(1)
        if len(opened) != 2:  # not the first judgement's cleanup session
            return SessionLocal()
        if failure == "open":
            raise Boom()
        if failure == "rollback":
            return _faulty_session(SessionLocal, rollback=_raise)
        return SessionLocal()

    monkeypatch.setattr(rl, "session_factory", factory)
    if failure in ("delete", "rollback"):
        monkeypatch.setattr(rl, "_delete_batch", _raise)

    decision = rl.judge_ip("login", IP1)
    assert decision.admitted and decision.row_id is not None
    _assert_one_warning(caplog, "Boom")
    assert rows(ip_bucket("login", IP1)) == 1
    assert rows("login:ip:192.0.2.9") == 2  # nothing was deleted

    caplog.clear()
    assert rl.judge_ip("login", IP1).admitted  # the next judgement admits
    assert [r for r in caplog.records if r.name == "app.services.rate_limit"] == []

    # A close that raises after a successful cleanup logs nothing and changes nothing.
    monkeypatch.setattr(rl, "_delete_batch", real_delete)
    rl._last_cleanup = None
    closes = []

    def close_raises(real_close):
        real_close()
        closes.append(1)
        raise Boom()

    def factory_close():
        return _faulty_session(SessionLocal, close=close_raises)

    monkeypatch.setattr(rl, "session_factory", factory_close)
    caplog.clear()
    assert rl.judge_ip("login", IP2).admitted
    assert [r for r in caplog.records if r.name == "app.services.rate_limit"] == []
    assert len(closes) == 2  # the judgement's and the cleanup's
    assert rows("login:ip:192.0.2.9") == 0
    assert rows(ip_bucket("login", IP2)) == 1


def test_longer_window_after_cleanup(rl, rl_clock, monkeypatch):
    from app.core.config import settings

    bucket = ip_bucket("login", IP1)
    add_rows(bucket, 2, T0 - timedelta(minutes=90))  # older than the longest window (1 h)
    add_rows(bucket, 3, T0 - timedelta(minutes=30))
    assert rl.judge_ip("login", IP2).admitted  # runs the cleanup
    assert rows(bucket) == 3

    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_IP_WINDOW_SECONDS", 7200)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_IP_LIMIT", 4)
    assert rl.judge_ip("login", IP1).admitted  # 3 surviving rows counted, not 5
    assert not rl.judge_ip("login", IP1).admitted


# --- AC11 -------------------------------------------------------------------------------------

ROUTES = ["login", "register", "resend-verification", "forgot-password", "reset-password"]
EMAIL_ROUTES = ["login", "resend-verification", "forgot-password"]
FAILURES = ["open", "db_error", "lock_timeout", "commit_before", "commit_after"]
FAIL_CASES = (
    [(route, "ip", f) for route in ROUTES for f in FAILURES]
    + [(route, "email", f) for route in EMAIL_ROUTES for f in FAILURES + ["ref_error"]]
    + [(route, "ip", "rollback_raises") for route in ROUTES]
    + [(route, "all", "close_raises") for route in ROUTES]
)
INSERT = "INSERT INTO auth_rate_events"


def _is_kind(bucket, kind):
    return kind == "all" or (":ip:" in bucket if kind == "ip" else ":email" in bucket)


def _hold_lock(bucket, held, release):
    from app.core.database import engine

    with engine.connect() as c:
        with c.begin():
            c.execute(text("SELECT pg_advisory_xact_lock(930, hashtext(:b))"), {"b": bucket})
            held.set()
            release.wait(WAIT)


@pytest.mark.parametrize("route,kind,failure", FAIL_CASES,
                         ids=[f"{r}-{k}-{f}" for r, k, f in FAIL_CASES])
def test_limiter_failure_fails_closed(rl, client, users, mail, token_calls, hash_calls,
                                     no_cleanup, monkeypatch, route, kind, failure):
    from app.core.database import SessionLocal

    ip = "203.0.113.20"
    eligible = {"resend-verification": dict(verified=False)}.get(route, {})
    user_id, email = users(**eligible)
    register_email = new_email("reg")
    users.adopt(register_email)
    reset_value = reset_token(user_id)
    hash_before = password_hash_of(user_id)
    bodies = {
        "login": {"email": email, "password": "Wrong-pass1!" if failure == "close_raises"
                  else PASSWORD},
        "register": {"email": register_email, "password": NEW_PASSWORD, "first_name": "R",
                     "last_name": "P"},
        "resend-verification": {"email": email},
        "forgot-password": {"email": email},
        "reset-password": {"token": "x" * 20 if failure == "close_raises" else reset_value,
                           "new_password": NEW_PASSWORD},
    }
    target = {
        "ip": ip_bucket(route, ip),
        "email": (login_email_bucket(email, ip) if route == "login"
                  else mail_bucket(route, email)) if kind == "email" else None,
    }.get(kind)

    generic = {"forgot-password": GENERIC_RESET, "resend-verification": GENERIC_RESEND}
    baseline = None
    if route in generic:  # the generic reply for an unknown email, before any fault
        baseline = post(client, route, {"email": new_email("unknown")}, "203.0.113.21")
        assert baseline.status_code == 200 and baseline.json() == generic[route]

    seen = {}  # session id -> bucket locked in it
    db_errors = []  # every error the database raised to the limiter

    def execute(real, statement, *args, **kwargs):
        sql_text = str(statement)
        params = args[0] if args else kwargs.get("params") or {}
        if "pg_advisory_xact_lock" in sql_text:
            seen[id_of[0]] = params.get("b", "")
        bucket = seen.get(id_of[0], "")
        try:
            result = real(statement, *args, **kwargs)
        except Exception as exc:
            db_errors.append(exc)
            raise
        if failure in ("db_error", "rollback_raises") and sql_text.startswith(INSERT) \
                and _is_kind(bucket, kind):
            raise OperationalError(sql_text, {}, Boom())
        return result

    def commit(real):
        bucket = seen.get(id_of[0], "")
        if failure == "commit_before" and _is_kind(bucket, kind):
            raise OperationalError("COMMIT", {}, Boom())
        real()
        if failure == "commit_after" and _is_kind(bucket, kind):
            raise OperationalError("COMMIT", {}, Boom())

    def rollback(real):
        if failure == "rollback_raises":
            raise Boom()
        real()

    def close(real):
        real()
        if failure == "close_raises":
            raise Boom()

    calls = []
    id_of = [None]

    def factory():
        calls.append(1)
        index = len(calls)
        if failure == "open" and index == (1 if kind == "ip" else 2):
            raise OperationalError("connect", {}, Boom())
        s = _faulty_session(SessionLocal, execute=execute, commit=commit, rollback=rollback,
                            close=close)
        id_of[0] = index
        return s

    monkeypatch.setattr(rl, "session_factory", factory)
    if failure == "ref_error":
        monkeypatch.setattr("app.core.emails.email_ref", _raise)

    holder = None
    if failure == "lock_timeout":
        held, release = threading.Event(), threading.Event()
        holder = threading.Thread(target=_hold_lock, args=(target, held, release))
        holder.start()
    try:
        if holder is not None:  # inside the teardown scope, so a failed startup still releases
            assert held.wait(WAIT)
        r = post(client, route, bodies[route], ip)
    finally:
        if holder is not None:  # the lock is held until the request has finished
            release.set()
            holder.join(timeout=WAIT)
            assert not holder.is_alive()

    if failure == "lock_timeout":  # Postgres itself timed out on the contested lock
        assert [getattr(e.orig, "pgcode", None) for e in db_errors] == ["55P03"], db_errors

    if failure == "close_raises":
        # The decision stands and the route replies normally; the rows are there.
        expected = {
            "login": (401, {"detail": "Incorrect email or password"}),
            "register": (200, None),
            "reset-password": (400, {"detail": "Invalid or expired token"}),
        }
        if route in generic:
            assert (r.status_code, r.json()) == (200, generic[route])
            assert len(mail) == 1 and len(token_calls) == 1
            assert rows(mail_bucket(route, email)) == 1
        else:
            status, body = expected[route]
            assert r.status_code == status, r.text
            if body is not None:
                assert r.json() == body
        assert rows(ip_bucket(route, ip)) == 1
        if route == "login":
            assert rows(login_email_bucket(email, ip)) == 1
        return

    if route in generic:
        assert _reply(r) == _reply(baseline)
    else:
        assert (r.status_code, r.json()) == (503, UNAVAILABLE)
    assert hash_calls == {"hash": 0, "verify": 0}
    assert user_ids_for(register_email) == []
    assert password_hash_of(user_id) == hash_before
    assert token_calls == [] and mail == []
    assert sql("SELECT count(*) FROM email_tokens WHERE token = :t", t=reset_value)[0][0] == 1

    if failure == "commit_after":
        assert rows(target) in (0, 1)
    elif target is not None:
        assert rows(target) == 0
    if kind == "email":
        assert rows(ip_bucket(route, ip)) == 1  # the IP row committed before it stays
    if failure == "rollback_raises":
        assert rows(ip_bucket(route, ip)) == 0


@pytest.mark.parametrize("failure", ["open", "delete", "commit_before", "commit_after", "close"])
def test_release_failure_keeps_login(rl, client, users, no_cleanup, monkeypatch, failure):
    from app.core.database import SessionLocal

    _, email = users()
    calls = []

    def execute(real, statement, *args, **kwargs):
        if failure == "delete" and str(statement).startswith("DELETE"):
            raise OperationalError(str(statement), {}, Boom())
        return real(statement, *args, **kwargs)

    def commit(real):
        if failure == "commit_before":
            raise OperationalError("COMMIT", {}, Boom())
        real()
        if failure == "commit_after":
            raise OperationalError("COMMIT", {}, Boom())

    def close(real):
        real()
        if failure == "close":
            raise Boom()

    def factory():
        calls.append(1)
        if len(calls) < 3:  # the IP and email judgements
            return SessionLocal()
        if failure == "open":
            raise OperationalError("connect", {}, Boom())
        return _faulty_session(SessionLocal, execute=execute, commit=commit, close=close)

    monkeypatch.setattr(rl, "session_factory", factory)
    r = login(client, email, IP1)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["token_type"] == "bearer" and body["access_token"] and body["refresh_token"]
    assert "tt_refresh" in r.cookies
    assert len(calls) == 3
    remaining = rows(login_email_bucket(email, IP1))
    if failure in ("open", "delete", "commit_before"):
        assert remaining == 1
    elif failure == "commit_after":
        assert remaining in (0, 1)
    else:
        assert remaining == 0


HANDOFF_ROUTES = ["login", "resend-verification", "forgot-password"]


@pytest.mark.parametrize("failure", ["rollback_before", "rollback_after"])
@pytest.mark.parametrize("route", HANDOFF_ROUTES)
def test_handoff_failure_fails_closed(rl, client, users, mail, token_calls, hash_calls,
                                      no_cleanup, route, failure):
    """A database error while the request session ends its transaction before a judgement
    or release is a failed judgement on that route. ``rollback_before`` raises before the
    rollback runs (the connection is still held); ``rollback_after`` raises after it."""
    from sqlalchemy import event

    from app.core.database import SessionLocal, engine, get_db
    from app.main import app

    ip = "203.0.113.40"
    eligible = {"resend-verification": dict(verified=False)}.get(route, {})
    user_id, email = users(**eligible)
    generic = {"forgot-password": GENERIC_RESET, "resend-verification": GENERIC_RESEND}
    baseline = None
    if route in generic:
        baseline = post(client, route, {"email": new_email("unknown")}, "203.0.113.41")
        assert baseline.status_code == 200 and baseline.json() == generic[route]
    body = ({"email": email, "password": PASSWORD} if route == "login" else {"email": email})

    handoffs = []

    def rollback(real):
        handoffs.append(1)
        if failure == "rollback_after":
            real()
        raise OperationalError("ROLLBACK", {}, Boom())

    def faulty_db():
        db = _faulty_session(SessionLocal, rollback=rollback)
        try:
            yield db
        finally:
            db.close()

    invalidated = []

    def on_invalidate(*_args):
        invalidated.append(1)

    previous = app.dependency_overrides.get(get_db)
    event.listen(engine, "invalidate", on_invalidate)
    app.dependency_overrides[get_db] = faulty_db
    try:
        r = post(client, route, body, ip)
    finally:
        if previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous
        event.remove(engine, "invalidate", on_invalidate)

    assert handoffs == [1]
    # A connection still held when the rollback failed is not handed back to the pool.
    assert len(invalidated) == (1 if failure == "rollback_before" else 0)
    assert hash_calls["hash"] == 0
    assert rows(ip_bucket(route, ip)) == 1
    if route == "login":
        assert (r.status_code, r.json()) == (503, UNAVAILABLE)
        assert "tt_refresh" not in r.cookies
        assert hash_calls["verify"] == 1  # the check before the handoff, none after
        assert sql("SELECT count(*) FROM refresh_tokens WHERE user_id = :u", u=user_id)[0][0] == 0
        assert rows(login_email_bucket(email, ip)) == 1  # the reservation was never released
    else:
        assert _reply(r) == _reply(baseline)
        assert token_calls == [] and mail == []
        assert rows(mail_bucket(route, email)) == 0

    # The next request, on a fresh session, works.
    r = post(client, route, body, ip)
    if route == "login":
        assert r.status_code == 200, r.text
        assert r.json()["refresh_token"] and "tt_refresh" in r.cookies
    else:
        assert _reply(r) == _reply(baseline)
        assert len(token_calls) == 1 and len(mail) == 1
        assert rows(mail_bucket(route, email)) == 1


@pytest.mark.parametrize("failure", ["reload_error", "user_deleted"])
@pytest.mark.parametrize("route", HANDOFF_ROUTES)
def test_reload_failure_fails_closed(rl, client, users, mail, token_calls, hash_calls,
                                     no_cleanup, route, failure):
    """The handoff expires the loaded user, so the route reloads it once the limiter work is
    done. ``reload_error``: the database fails on that reload, which is then a failed
    judgement on that route. ``user_deleted``: another connection deletes the row at the
    handoff, so the reload finds none; the route answers as for an unknown email."""
    from sqlalchemy import event

    from app.core.database import SessionLocal, engine, get_db
    from app.main import app

    ip = "203.0.113.42"
    eligible = {"resend-verification": dict(verified=False)}.get(route, {})
    user_id, email = users(**eligible)
    _, next_email = users(**eligible)
    generic = {"forgot-password": GENERIC_RESET, "resend-verification": GENERIC_RESEND}
    baseline = unknown = None
    if route in generic:
        baseline = post(client, route, {"email": new_email("unknown")}, "203.0.113.43")
        assert baseline.status_code == 200 and baseline.json() == generic[route]
    else:
        unknown = login(client, new_email("unknown"), "203.0.113.43")
        assert (unknown.status_code, unknown.json()) == (401, shared.BAD_LOGIN)

    def body_for(address):
        return ({"email": address, "password": PASSWORD} if route == "login"
                else {"email": address})

    handoffs, reloads = [], []

    def rollback(real):
        real()
        handoffs.append(1)
        if failure == "user_deleted":  # committed by another connection
            sql("DELETE FROM users WHERE id = :u", u=user_id)

    def execute(real, statement, *args, **kwargs):
        result = real(statement, *args, **kwargs)
        if handoffs and "FROM users" in str(statement):
            reloads.append(1)
            if failure == "reload_error":
                raise OperationalError(str(statement), {}, Boom())
        return result

    def faulty_db():
        db = _faulty_session(SessionLocal, rollback=rollback, execute=execute)
        try:
            yield db
        finally:
            db.close()

    invalidated = []

    def on_invalidate(*_args):
        invalidated.append(1)

    previous = app.dependency_overrides.get(get_db)
    event.listen(engine, "invalidate", on_invalidate)
    app.dependency_overrides[get_db] = faulty_db
    try:
        r = post(client, route, body_for(email), ip)
    finally:
        if previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous
        event.remove(engine, "invalidate", on_invalidate)

    assert handoffs == [1]
    assert reloads == [1]  # one reload, and nothing read from users after it
    # A connection that failed on the reload is not handed back to the pool.
    assert len(invalidated) == (1 if failure == "reload_error" else 0)
    assert engine.pool.checkedout() == 0
    assert hash_calls["hash"] == 0
    assert rows(ip_bucket(route, ip)) == 1
    assert sql("SELECT count(*) FROM refresh_tokens WHERE user_id = :u", u=user_id)[0][0] == 0
    assert shared.tokens(user_id) == 0
    if failure == "reload_error":
        assert sql("SELECT last_login FROM users WHERE id = :u", u=user_id)[0][0] is None
    else:
        assert user_ids_for(email) == []
    if route == "login":
        if failure == "reload_error":
            assert (r.status_code, r.json()) == (503, UNAVAILABLE)
        else:  # exactly the reply for an unknown email
            assert _reply(r) == _reply(unknown)
        assert "tt_refresh" not in r.cookies
        assert hash_calls["verify"] == 1  # an unknown email skips the check
        # The password was correct, so the reservation was released before the reload.
        assert rows(login_email_bucket(email, ip)) == 0
    else:
        assert _reply(r) == _reply(baseline)
        assert token_calls == [] and mail == []
        assert rows(mail_bucket(route, email)) == 1  # the judgement admitted it

    # The next request, on a fresh session, works.
    r = post(client, route, body_for(next_email), ip)
    if route == "login":
        assert r.status_code == 200, r.text
        assert r.json()["refresh_token"] and "tt_refresh" in r.cookies
    else:
        assert _reply(r) == _reply(baseline)
        assert len(token_calls) == 1 and len(mail) == 1
        assert rows(mail_bucket(route, next_email)) == 1
    assert engine.pool.checkedout() == 0


# --- AC12-------------------------------------------------------------------------------------

def test_email_ref_and_bucket_names(rl, client, users, mail, monkeypatch):
    from app.core.config import settings
    from app.core.database import SessionLocal
    from app.core.emails import email_ref

    monkeypatch.setattr(settings, "SECRET_KEY", "fixed-test-key")
    expected = hmac.new(b"fixed-test-key", b"owner@example.com", hashlib.sha256).hexdigest()
    db = SessionLocal()
    try:
        assert email_ref(db, "Owner@Example.com") == expected
        assert email_ref(db, " owner@example.com") == expected
        composed = email_ref(db, "jos\u00e9@example.com")
        assert composed == email_ref(db, "jose\u0301@example.com")
        assert composed == hmac.new(b"fixed-test-key", "jos\u00e9@example.com".encode(),
                                    hashlib.sha256).hexdigest()
    finally:
        db.close()
    assert (rl.judge_email("forgot-password", "Owner@Example.com").bucket
            == rl.judge_email("forgot-password", " owner@example.com").bucket
            == f"forgot-password:email:{expected}")

    # A run of every route; no bucket holds the raw email in any case.
    _, email = users()
    _, unverified = users(verified=False)
    register_email = new_email("reg")
    users.adopt(register_email)
    ip = "203.0.113.30"
    assert login(client, email.upper(), ip, "Wrong-pass1!").status_code == 401
    assert login(client, email, ip).status_code == 200
    assert post(client, "register", {"email": register_email, "password": NEW_PASSWORD,
                                     "first_name": "R", "last_name": "P"}, ip).status_code == 200
    assert post(client, "resend-verification", {"email": unverified}, ip).status_code == 200
    assert post(client, "forgot-password", {"email": email}, ip).status_code == 200
    assert post(client, "reset-password", {"token": "x" * 20, "new_password": NEW_PASSWORD},
                ip).status_code == 400
    buckets = all_buckets()
    for address in (email, unverified, register_email, "owner@example.com"):
        local = address.split("@")[0].lower()
        assert not [b for b in buckets if local in b.lower() or address.lower() in b.lower()]
    with_ip = {b for b in buckets if b.endswith(ip)}
    assert {f"{route}:ip:{ip}" for route in ROUTES} <= with_ip
    assert f"login:email-ip:{rl_ref(email)}:{ip}" in buckets
    assert f"resend-verification:email:{rl_ref(unverified)}" in buckets
    assert f"forgot-password:email:{rl_ref(email)}" in buckets


def rl_ref(email):
    from app.core.database import SessionLocal
    from app.core.emails import email_ref

    db = SessionLocal()
    try:
        return email_ref(db, email)
    finally:
        db.close()


LIMIT_NAMES = [
    f"RATE_LIMIT_{key}_{part}"
    for key in ["LOGIN_IP", "LOGIN_EMAIL", "REGISTER_IP", "RESEND_VERIFICATION_IP",
                "RESEND_VERIFICATION_EMAIL", "FORGOT_PASSWORD_IP", "FORGOT_PASSWORD_EMAIL",
                "RESET_PASSWORD_IP"]
    for part in ["LIMIT", "WINDOW_SECONDS"]
]


def test_settings_overrides_and_validation(client, monkeypatch):
    from app.core.config import Settings, settings

    monkeypatch.setenv("RATE_LIMIT_LOGIN_IP_LIMIT", "3")
    built = Settings()
    assert built.RATE_LIMIT_LOGIN_IP_LIMIT == 3
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_IP_LIMIT", built.RATE_LIMIT_LOGIN_IP_LIMIT)
    for _ in range(3):
        assert login(client, new_email("unknown"), IP1).status_code == 401
    assert login(client, new_email("unknown"), IP1).status_code == 429
    monkeypatch.delenv("RATE_LIMIT_LOGIN_IP_LIMIT")

    assert set(LIMIT_NAMES) == {n for n in Settings.model_fields if n.startswith("RATE_LIMIT_")}
    for name in LIMIT_NAMES:
        for bad in ("0", "-1", "1.5", "abc"):
            monkeypatch.setenv(name, bad)
            with pytest.raises(ValidationError):
                Settings()
        monkeypatch.delenv(name)
    for bad in ("-1", "6", "1.5", "abc"):
        monkeypatch.setenv("CLIENT_IP_XFF_HOPS", bad)
        with pytest.raises(ValidationError):
            Settings()
    for good in ("0", "5"):
        monkeypatch.setenv("CLIENT_IP_XFF_HOPS", good)
        assert Settings().CLIENT_IP_XFF_HOPS == int(good)


@pytest.mark.parametrize("window", [10**12, 10**15])  # past datetime's range; past timedelta's
def test_huge_window_settings(rl, client, rl_clock, monkeypatch, caplog, window):
    """Any positive integer window validates and never produces a 500: a window reaching
    back before the earliest representable time counts every row in the bucket, and the
    cleanup then finds nothing old enough to delete."""
    from app.core.config import Settings, settings

    name = "RATE_LIMIT_RESET_PASSWORD_IP_WINDOW_SECONDS"
    monkeypatch.setenv(name, str(window))
    assert getattr(Settings(), name) == window
    monkeypatch.setattr(settings, name, window)
    monkeypatch.setattr(settings, "RATE_LIMIT_RESET_PASSWORD_IP_LIMIT", 2)
    caplog.set_level(logging.WARNING, logger="app.services.rate_limit")

    old = T0 - timedelta(days=3650)
    add_rows(ip_bucket("reset-password", IP1), 1, old)
    add_rows("login:ip:192.0.2.60", 1, old)
    rl._last_cleanup = None  # the next judgement runs a cleanup
    body = {"token": "x" * 20, "new_password": NEW_PASSWORD}

    r = post(client, "reset-password", body, IP1)  # under the limit: admitted
    assert r.status_code == 400 and r.json() == {"detail": "Invalid or expired token"}
    r = post(client, "reset-password", body, IP1)  # over it
    assert r.status_code == 429 and r.json() == {"detail": "Too many requests. Try again later."}
    assert r.headers["Retry-After"] == str(window - 3650 * 86400)

    rl._run_cleanup()  # does not raise
    assert [rec for rec in caplog.records if rec.name == "app.services.rate_limit"] == []
    assert rows("login:ip:192.0.2.60") == 1
    assert rows(ip_bucket("reset-password", IP1)) == 2
