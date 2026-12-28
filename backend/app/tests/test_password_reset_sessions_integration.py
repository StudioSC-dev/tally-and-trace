"""STU-1036: a password reset ends every sign-in of the person, through the HTTP layer.

A reset, a refresh and a sign-in take turns on the person's row in ``users``. The tests
that need two of them at once run each request in its own thread, on its own connection,
and hold one at a known point (``Gate``); that the other one waits is asked of Postgres
(``assert_waits_on``). Nothing sleeps, and every wait has a limit.
"""
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from app.tests import _auth_event_cases as cases
from app.tests import test_mcp_transport_integration as transport
from app.tests._auth_event_cases import IP, auth_events, quiet_client, send
from app.tests.conftest import sw_db_reachable
from app.tests.test_auth_rate_limits import (
    API,
    BAD_LOGIN,
    BAD_TOKEN,
    EXPIRED_TOKEN,
    NEW_PASSWORD,
    PASSWORD,
    TOO_MANY,
    WAIT,
    RecordingQueuePool,
    add_rows,
    ip_bucket,
    login_email_bucket,
    reset_token,
    rows,
    sql,
    tokens,
)

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

# Shared fixtures, used here by name.
users = cases.users
hops = cases.hops
captured = cases.captured
mcp_client = transport.mcp_client
mcp_on = transport.mcp_on

OTHER_PASSWORD = "AnotherPassword789!"
RESET_OK = {"message": "Password updated successfully."}
BAD_REFRESH = {"detail": "Invalid or expired refresh token"}


# --- requests ---------------------------------------------------------------------------------

@pytest.fixture
def client(sw_client, hops):
    return sw_client


def login(client, email, password=PASSWORD):
    return send(client, "login", {"email": email, "password": password})


def sign_in(client, email, password=PASSWORD) -> str:
    """Sign in and return the refresh token."""
    r = login(client, email, password)
    assert r.status_code == 200, r.text
    return r.json()["refresh_token"]


def refresh(client, token):
    return client.post(f"{API}/auth/refresh", json={"refresh_token": token})


def assert_signed_in(client, token) -> str:
    """The token still refreshes; returns the one that replaces it."""
    r = refresh(client, token)
    assert r.status_code == 200, r.text
    return r.json()["refresh_token"]


def assert_signed_out(client, *refresh_tokens) -> None:
    for token in refresh_tokens:
        r = refresh(client, token)
        assert (r.status_code, r.json()) == (401, BAD_REFRESH)


def reset(client, link, password=NEW_PASSWORD):
    return send(client, "reset-password", {"token": link, "new_password": password})


def assert_reset_ok(response) -> None:
    assert (response.status_code, response.json()) == (200, RESET_OK)
    assert "set-cookie" not in response.headers


def assert_wrong_password(response) -> None:
    assert (response.status_code, response.json()) == (401, BAD_LOGIN)
    assert response.headers["WWW-Authenticate"] == "Bearer"
    assert "set-cookie" not in response.headers


# --- taking turns -----------------------------------------------------------------------------

class Gate:
    """A point where a request is held: it says it got there, then waits to be let go."""

    def __init__(self):
        self.reached = threading.Event()
        self.opened = threading.Event()
        self.pid = None

    def hold(self, db=None):
        if db is not None:
            self.pid = db.execute(text("SELECT pg_backend_pid()")).scalar()
        self.reached.set()
        if not self.opened.wait(WAIT):
            raise AssertionError("the gate was never opened")

    def wait_reached(self):
        assert self.reached.wait(WAIT), "no request got to the gate"


@pytest.fixture
def gate():
    """``gate()`` makes one; every gate is opened at the end, so no thread is left held."""
    made = []

    def make():
        made.append(Gate())
        return made[-1]

    yield make
    for g in made:
        g.opened.set()


class InBackground:
    """One request in its own thread."""

    def __init__(self, call):
        self.response = self.error = None
        self.finished = threading.Event()

        def body():
            try:
                self.response = call()
            except BaseException as exc:  # raised again in ``result``
                self.error = exc
            finally:
                self.finished.set()

        threading.Thread(target=body, daemon=True).start()

    def result(self):
        assert self.finished.wait(WAIT), "the request is still running"
        if self.error is not None:
            raise self.error
        return self.response


def _engine():
    from app.core.database import engine

    return engine


def assert_waits_on(pid, request, waiter=None) -> None:
    """Returns once Postgres says a backend (``waiter``, when given) waits for ``pid``.
    Fails when ``request`` finishes without waiting, or at the limit."""
    deadline = time.monotonic() + WAIT
    while time.monotonic() < deadline:
        waiting = sql("SELECT count(*) FROM pg_stat_activity "
                      "WHERE pg_blocking_pids(pid) @> ARRAY[CAST(:p AS integer)] "
                      "AND pid = coalesce(CAST(:w AS integer), pid)", p=pid, w=waiter)[0][0]
        if waiting:
            return
        assert not request.finished.wait(0.02), (
            "the request did not wait for the person's row", request.response, request.error)
    raise AssertionError("no backend waits for the person's row")


@contextmanager
def held_before(monkeypatch, target, gate, *, check=lambda *args: None):
    """The function ``target(db, user)`` holds its first call at ``gate``, then runs."""
    module, name = target
    real = getattr(module, name)

    def held(db, user):
        if not gate.reached.is_set():
            check(db, user)
            gate.hold(db)
        return real(db, user)

    with monkeypatch.context() as m:
        m.setattr(module, name, held)
        yield


# --- AC1 to AC4 -------------------------------------------------------------------------------

def test_reset_ends_every_sign_in(client, users):
    user_id, email = users()
    phone, laptop = sign_in(client, email), sign_in(client, email)

    assert_reset_ok(reset(client, reset_token(user_id)))

    assert_signed_out(client, phone, laptop)
    assert_wrong_password(login(client, email))
    assert_signed_in(client, sign_in(client, email, NEW_PASSWORD))


def test_reset_leaves_others_and_connector_keys(client, users, mcp_client, mcp_on, sw_db):
    user_id, email = users()
    _, other_email = users()
    mine, theirs = sign_in(client, email), sign_in(client, other_email)
    key, _ = transport.issue_token(sw_db, user_id)

    assert_reset_ok(reset(client, reset_token(user_id)))

    assert_signed_out(client, mine)
    assert_signed_in(client, theirs)
    r = transport.rpc(mcp_client, "tools/list", {}, headers=transport.bearer(key))
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("failure", [
    "unknown", "used", "expired", "weak",
    pytest.param("one-too-many", marks=pytest.mark.real_rate_limits),
])
def test_failed_reset_ends_nothing(client, users, failure):
    user_id, email = users()
    password, new_password = PASSWORD, OTHER_PASSWORD
    if failure == "unknown":
        link, expected = "x" * 20, (400, BAD_TOKEN)
    elif failure == "used":
        link, expected = reset_token(user_id), (400, BAD_TOKEN)
        assert_reset_ok(reset(client, link))
        password = NEW_PASSWORD
    elif failure == "expired":
        link, expected = reset_token(user_id, expired=True), (400, EXPIRED_TOKEN)
    elif failure == "weak":
        link, expected, new_password = reset_token(user_id), (422, None), "password"
    else:
        link, expected = reset_token(user_id), (429, TOO_MANY)
        add_rows(ip_bucket("reset-password", IP), 10, datetime.now(timezone.utc))
    signed_in = sign_in(client, email, password)

    r = reset(client, link, new_password)

    assert r.status_code == expected[0], r.text
    assert expected[1] is None or r.json() == expected[1]
    assert_signed_in(client, signed_in)
    sign_in(client, email, password)


def test_reset_is_all_or_nothing(client, users, monkeypatch):
    from app.routers import auth as auth_router

    user_id, email = users()
    phone, laptop = sign_in(client, email), sign_in(client, email)
    link = reset_token(user_id)
    real = auth_router.revoke_all_refresh_tokens
    ended = []

    def fails_at_the_end(db, user):
        ended.append(real(db, user))
        raise RuntimeError("injected")

    with monkeypatch.context() as m:
        m.setattr(auth_router, "revoke_all_refresh_tokens", fails_at_the_end)
        assert reset(quiet_client(), link).status_code == 500
    assert ended == [2]  # the last step had run

    sign_in(client, email)
    assert login(client, email, NEW_PASSWORD).status_code == 401
    assert_signed_in(client, phone)
    assert_signed_in(client, laptop)
    assert_reset_ok(reset(client, link))


# --- AC5 to AC7: taking turns -----------------------------------------------------------------

def test_refresh_and_reset_take_turns(client, users, gate, monkeypatch):
    from app.core import auth as auth_core
    from app.routers import auth as auth_router

    # The reset first: the refresh has read its valid token, and waits for the row.
    user_id, email = users()
    refreshed, idle = sign_in(client, email), sign_in(client, email)
    link = reset_token(user_id)
    has_read, reset_holds = gate(), gate()
    real_read = auth_core._get_valid_refresh

    def read_then_hold(db, token):
        record = real_read(db, token)
        if not has_read.reached.is_set():
            assert record is not None
            has_read.hold()
        return record

    with monkeypatch.context() as m, held_before(
            monkeypatch, (auth_router, "revoke_all_refresh_tokens"), reset_holds):
        m.setattr(auth_core, "_get_valid_refresh", read_then_hold)
        refreshing = InBackground(lambda: refresh(client, refreshed))
        has_read.wait_reached()
        resetting = InBackground(lambda: reset(client, link))
        reset_holds.wait_reached()
        has_read.opened.set()
        assert_waits_on(reset_holds.pid, refreshing)
        reset_holds.opened.set()
        assert_reset_ok(resetting.result())
        late = refreshing.result()
    assert (late.status_code, late.json()) == (401, BAD_REFRESH)
    assert_signed_out(client, refreshed, idle)

    # The refresh first: the reset waits for the row, then ends the new token too.
    user_id, email = users()
    refreshed, idle = sign_in(client, email), sign_in(client, email)
    link = reset_token(user_id)
    refresh_holds = gate()
    with held_before(monkeypatch, (auth_core, "create_refresh_token"), refresh_holds):
        refreshing = InBackground(lambda: refresh(client, refreshed))
        refresh_holds.wait_reached()
        resetting = InBackground(lambda: reset(client, link))
        assert_waits_on(refresh_holds.pid, resetting)
        refresh_holds.opened.set()
        early = refreshing.result()
        assert_reset_ok(resetting.result())
    assert early.status_code == 200, early.text
    assert_signed_out(client, refreshed, idle, early.json()["refresh_token"])


@contextmanager
def one_connection(monkeypatch):
    """The request's sessions and the limiter's on one pool of a single connection."""
    from app.core.database import get_db, pin_utc
    from app.main import app
    from app.services import rate_limit

    monkeypatch.setattr(RecordingQueuePool, "failures", [])
    small = create_engine(_engine().url, poolclass=RecordingQueuePool, pool_size=1,
                          max_overflow=0, pool_timeout=3)
    event.listen(small, "begin", pin_utc)
    Small = sessionmaker(autocommit=False, autoflush=False, bind=small)

    def small_db():
        db = Small()
        try:
            yield db
        finally:
            db.close()

    try:
        with monkeypatch.context() as m:
            m.setattr(rate_limit, "session_factory", Small)
            m.setitem(app.dependency_overrides, get_db, small_db)
            yield small
    finally:
        small.dispose()


def test_sign_in_and_reset_take_turns(client, users, gate, captured, monkeypatch):
    from app.routers import auth as auth_router
    from app.services import rate_limit

    # The reset first: the old password was right when it was checked, and no longer is.
    user_id, email = users()
    idle, link = sign_in(client, email), reset_token(user_id)
    checked, reset_holds = gate(), gate()
    real_release = rate_limit.release

    def release_then_hold(row_id):
        real_release(row_id)
        if not checked.reached.is_set():
            checked.hold()

    with monkeypatch.context() as m, held_before(
            monkeypatch, (auth_router, "revoke_all_refresh_tokens"), reset_holds):
        m.setattr(rate_limit, "release", release_then_hold)
        signing_in = InBackground(lambda: login(client, email))
        checked.wait_reached()
        resetting = InBackground(lambda: reset(client, link))
        reset_holds.wait_reached()
        captured.clear()
        checked.opened.set()
        assert_waits_on(reset_holds.pid, signing_in)
        reset_holds.opened.set()
        assert_reset_ok(resetting.result())
        assert_wrong_password(signing_in.result())
    (line,) = [e for e in auth_events(captured.records) if e["route"] == "login"]
    assert (line["event"], line["outcome"], line["status"], line["subject"]) == (
        "login_fail", "bad_credentials", 401, str(user_id))
    assert_signed_out(client, idle)

    # The sign-in first: held with ``last_login`` written and its token not yet made.
    user_id, email = users()
    idle, link = sign_in(client, email), reset_token(user_id)
    before = sql("SELECT last_login FROM users WHERE id = :u", u=user_id)[0][0]
    sign_in_holds = gate()

    def last_login_is_written(_db, user):
        assert user.last_login > before

    with held_before(monkeypatch, (auth_router, "create_refresh_token"), sign_in_holds,
                     check=last_login_is_written):
        signing_in = InBackground(lambda: login(client, email))
        sign_in_holds.wait_reached()
        resetting = InBackground(lambda: reset(client, link))
        assert_waits_on(sign_in_holds.pid, resetting)
        sign_in_holds.opened.set()
        signed_in = signing_in.result()
        assert_reset_ok(resetting.result())
    assert signed_in.status_code == 200, signed_in.text
    assert sql("SELECT last_login FROM users WHERE id = :u", u=user_id)[0][0] > before
    assert_signed_out(client, idle, signed_in.json()["refresh_token"])

    # The place in the rate limit is given back with one connection in the whole pool.
    _, email = users()
    with one_connection(monkeypatch) as small:
        token = sign_in(client, email)
        assert RecordingQueuePool.failures == []
        assert small.pool.checkedout() == 0
    assert rows(login_email_bucket(email, IP)) == 0
    assert_signed_in(client, token)


def test_one_refresh_wins(client, users, gate, monkeypatch):
    from app.core import auth as auth_core

    _, email = users()
    token = sign_in(client, email)
    first_holds, second_read = gate(), gate()
    second_read.opened.set()  # noted, never held
    real_read = auth_core._get_valid_refresh
    first_reads = []

    def hold_with_the_row(_conn, cursor, statement, *_args):
        """Holds the first refresh as soon as its read of the person's row is done."""
        if "FROM users" in statement and not first_holds.reached.is_set():
            first_holds.pid = cursor.connection.info.backend_pid
            first_holds.hold()

    def note_the_second(db, value):
        record = real_read(db, value)
        if first_holds.reached.is_set() and not second_read.reached.is_set():
            first_reads.append(record is not None)
            second_read.hold(db)
        return record

    event.listen(_engine(), "after_cursor_execute", hold_with_the_row)
    try:
        with monkeypatch.context() as m:
            m.setattr(auth_core, "_get_valid_refresh", note_the_second)
            first = InBackground(lambda: refresh(client, token))
            first_holds.wait_reached()
            second = InBackground(lambda: refresh(client, token))
            second_read.wait_reached()
            assert first_reads == [True]
            assert_waits_on(first_holds.pid, second, waiter=second_read.pid)
            first_holds.opened.set()
            won, lost = first.result(), second.result()
    finally:
        event.remove(_engine(), "after_cursor_execute", hold_with_the_row)
    assert (won.status_code, lost.status_code) == (200, 401)
    assert lost.json() == BAD_REFRESH
    assert_signed_in(client, won.json()["refresh_token"])


# --- AC8: no lock during slow work ------------------------------------------------------------

@pytest.fixture
def row_probe(monkeypatch):
    """``probe(user_id, module, *names)`` wraps functions so that, before and after each
    call, another connection takes the person's row at once. Returns the list of
    ``(name, taken)``."""
    def probe(user_id, module, *names):
        seen = []

        def take(name):
            try:
                sql("SELECT id FROM users WHERE id = :u FOR UPDATE NOWAIT", u=user_id)
                seen.append((name, True))
            except OperationalError:
                seen.append((name, False))

        def wrap(name):
            real = getattr(module, name)

            def wrapped(*args, **kwargs):
                take(name)
                try:
                    return real(*args, **kwargs)
                finally:
                    take(name)

            monkeypatch.setattr(module, name, wrapped)

        for name in names:
            wrap(name)
        return seen

    return probe


def test_no_lock_while_hashing(client, users, row_probe):
    from app.routers import auth as auth_router

    user_id, email = users()
    link = reset_token(user_id)
    seen = row_probe(user_id, auth_router, "verify_password", "get_password_hash")
    token = sign_in(client, email)
    assert_signed_in(client, token)
    assert_reset_ok(reset(client, link))
    assert seen == [("verify_password", True)] * 2 + [("get_password_hash", True)] * 2


def test_no_user_lock_during_rate_limits(client, users, row_probe):
    from app.services import rate_limit

    user_id, email = users()
    link = reset_token(user_id)
    seen = row_probe(user_id, rate_limit, "judge_ip", "judge_email", "release")
    sign_in(client, email)
    assert_reset_ok(reset(client, link))
    assert seen == [(name, True) for name in (
        "judge_ip", "judge_ip", "judge_email", "judge_email", "release", "release",  # sign-in
        "judge_ip", "judge_ip")]  # reset


# --- AC9 --------------------------------------------------------------------------------------

def test_account_closure_still_revokes_all(client, users):
    user_id, email = users()
    first, second = login(client, email), login(client, email)
    assert (first.status_code, second.status_code) == (200, 200)

    r = client.delete(f"{API}/auth/me",
                      headers={"Authorization": f"Bearer {first.json()['access_token']}"})

    assert (r.status_code, r.json()) == (200, {"message": "Account deactivated"})
    assert sql("SELECT is_active FROM users WHERE id = :u", u=user_id) == [(False,)]
    assert sql("SELECT count(*), count(revoked_at) FROM refresh_tokens WHERE user_id = :u",
               u=user_id) == [(2, 2)]
    assert_signed_out(client, first.json()["refresh_token"], second.json()["refresh_token"])


# --- AC10 -------------------------------------------------------------------------------------

def test_only_one_reset_consumes_link(client, users, gate, captured, monkeypatch):
    from app.routers import auth as auth_router

    # Both have read the link; the second waits for the row and finds the link gone.
    user_id, email = users()
    link = reset_token(user_id)
    reset_token(user_id)  # an older link of the same person
    first_holds = gate()
    with held_before(monkeypatch, (auth_router, "revoke_all_refresh_tokens"), first_holds):
        first = InBackground(lambda: reset(client, link, NEW_PASSWORD))
        first_holds.wait_reached()
        second = InBackground(lambda: reset(client, link, OTHER_PASSWORD))
        assert_waits_on(first_holds.pid, second)
        captured.clear()
        first_holds.opened.set()
        assert_reset_ok(first.result())
        late = second.result()
    assert (late.status_code, late.json()) == (400, BAD_TOKEN)
    lines = {(e["event"], e["outcome"], e["subject"]) for e in auth_events(captured.records)}
    assert lines == {("reset_ok", "ok", str(user_id)), ("reset_fail", "invalid_token", "-")}
    sign_in(client, email, NEW_PASSWORD)
    assert_wrong_password(login(client, email, OTHER_PASSWORD))
    assert tokens(user_id, "reset_password") == 0

    # The link's time runs out while the reset waits for the row.
    user_id, email = users()
    signed_in, link = sign_in(client, email), reset_token(user_id)
    moved = [timedelta(0)]
    real_now = auth_router.utc_now
    holder = _engine().connect()
    try:
        pid = holder.execute(text("SELECT pg_backend_pid()")).scalar()
        holder.execute(text("SELECT id FROM users WHERE id = :u FOR UPDATE"), {"u": user_id})
        with monkeypatch.context() as m:
            m.setattr(auth_router, "utc_now", lambda: real_now() + moved[0])
            waiting = InBackground(lambda: reset(client, link))
            assert_waits_on(pid, waiting)
            captured.clear()
            moved[0] = timedelta(hours=2)
            holder.commit()
            late = waiting.result()
    finally:
        holder.close()
    assert (late.status_code, late.json()) == (400, EXPIRED_TOKEN)
    (line,) = auth_events(captured.records)
    assert (line["event"], line["outcome"], line["status"], line["subject"]) == (
        "reset_fail", "expired_token", 400, "-")
    assert_signed_in(client, signed_in)
    sign_in(client, email)
