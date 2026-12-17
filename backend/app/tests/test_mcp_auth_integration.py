"""Signing in at ``/mcp`` with API tokens (STU-198, AC3, AC4, AC8, AC9, AC10 and AC12).

Every token and credential here is made up by the test. Sentry runs only in a child
process: its integration patches and scope state would otherwise outlive the test.
"""
import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.routing import APIRoute
from jose import jwt as jose_jwt
from sqlalchemy import event, text

from app.core import auth as auth_module
from app.core.config import Settings, settings
from app.core.time import utc_now
from app.main import app
from app.mcp_server import signin, tools
from app.tests import test_mcp_transport_integration as transport
from app.tests.conftest import API, sw_db_reachable, sw_post
from app.tests.test_api_tokens_command import issue as issue_with_command
from app.tests.test_mcp_transport_integration import (
    BASE,
    HOST,
    UNKNOWN,
    bearer,
    call_tool,
    initialize,
    issue_token,
    rpc,
)

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

# The transport file's fixtures, used here by name.
mcp_client = transport.mcp_client
mcp_on = transport.mcp_on

BACKEND_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT = BACKEND_DIR.parent
STUB_VALUE = "stu918-made-up-token-0123456789abcdef"  # the shape of PR 0's stub token
SYNTHETIC = "tt_" + "S" * 43                           # well formed, never issued


def shape(response):
    """A refusal as seen from outside: status, every header, body."""
    return response.status_code, dict(response.headers), response.content


def tools_list(client, **kw):
    return rpc(client, "tools/list", {}, **kw)


class Calls:
    def __init__(self):
        self.count = 0


@pytest.fixture
def tool_runs(monkeypatch):
    """Counts the runs of the list_accounts tool."""
    seen = Calls()
    original = tools.list_accounts

    async def counting(ctx, app_):
        seen.count += 1
        return await original(ctx, app_)

    monkeypatch.setattr(tools, "list_accounts", counting)
    return seen


@pytest.fixture
def writes():
    """Every INSERT, UPDATE or DELETE the app's engine runs while the test does."""
    from app.core.database import engine

    seen = []

    def record(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().split(None, 1)[0].upper() in ("INSERT", "UPDATE", "DELETE"):
            seen.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", record)


def _token_rows(db, user_ids):
    db.rollback()
    return db.execute(text("SELECT * FROM api_tokens WHERE user_id = ANY(:u) ORDER BY id"),
                      {"u": list(user_ids)}).all()


# AC3 -------------------------------------------------------------------------------------------


def test_every_bad_token_gets_the_same_401(mcp_client, mcp_on, sw_people, sw_db, sw_client, tool_runs, writes):
    user = sw_people("Bad", "Tokens")
    gone = sw_people("Inactive", "User")
    sw_post(sw_client, user, "/accounts/", {"name": "Mine", "account_type": "checking", "balance": 1})
    valid, _ = issue_token(sw_db, user["id"])
    expired, _ = issue_token(sw_db, user["id"], expires_at=utc_now() - timedelta(seconds=1))
    revoked, _ = issue_token(sw_db, user["id"], revoked=True)
    inactive, _ = issue_token(sw_db, gone["id"])
    sw_db.execute(text("UPDATE users SET is_active = false WHERE id = :u"), {"u": gone["id"]})
    sw_db.commit()
    before = _token_rows(sw_db, (user["id"], gone["id"]))
    users_before = sw_db.execute(text("SELECT * FROM users WHERE id = ANY(:u) ORDER BY id"),
                                 {"u": [user["id"], gone["id"]]}).all()
    sw_db.rollback()

    cases = {
        "no header": {},
        "malformed: not a token": {"Authorization": "Bearer not-a-token"},
        "malformed: short tt_": {"Authorization": "Bearer tt_short"},
        "malformed: empty bearer": {"Authorization": "Bearer "},
        "malformed: basic scheme": {"Authorization": f"Basic {valid}"},
        "malformed: non-ascii": {"Authorization": b"Bearer tt_caf\xe9" + b"A" * 40},
        "malformed: two headers": [("Authorization", f"Bearer {valid}"), ("Authorization", f"Bearer {valid}")],
        "malformed: token with padding": {"Authorization": f"Bearer {valid}="},
        "unknown tt_ token": bearer(UNKNOWN),
        "expired": bearer(expired),
        "revoked": bearer(revoked),
        "inactive user": bearer(inactive),
    }
    writes.clear()
    reference = shape(initialize(mcp_client, headers={}))
    assert reference[0] == 401
    assert reference[1]["www-authenticate"] == "Bearer"
    for name, headers in cases.items():
        for send in (initialize, tools_list, call_tool):
            r = send(mcp_client, headers=headers)
            assert shape(r) == reference, (name, send.__name__, r.status_code)
    assert tool_runs.count == 0
    assert writes == []
    assert _token_rows(sw_db, (user["id"], gone["id"])) == before
    assert sw_db.execute(text("SELECT * FROM users WHERE id = ANY(:u) ORDER BY id"),
                         {"u": [user["id"], gone["id"]]}).all() == users_before
    sw_db.rollback()

    # the same requests with the valid token are signed in, and the tool runs
    r = call_tool(mcp_client, headers=bearer(valid))
    assert r.status_code == 200 and r.json()["result"]["isError"] is False, r.text
    assert tool_runs.count == 1


# AC4 -------------------------------------------------------------------------------------------


def _needs_signed_in_user(dependant) -> bool:
    for dep in dependant.dependencies:
        if dep.call is auth_module.get_current_user or _needs_signed_in_user(dep):
            return True
    return False


def _api_routes():
    """Every APIRoute of the app with its full path, through included routers (FastAPI
    resolves those lazily: ``iter_route_contexts``), or the flat list on older versions."""
    from fastapi import routing

    if hasattr(routing, "iter_route_contexts"):
        return [c for c in routing.iter_route_contexts(app.routes) if isinstance(c.original_route, APIRoute)]
    return [r for r in app.routes if isinstance(r, APIRoute)]


def _path_params(dependant) -> list:
    """The path parameters of a route and of every dependency under it."""
    found = list(dependant.path_params)
    for dep in dependant.dependencies:
        found += _path_params(dep)
    return found


def _path_value(field) -> str:
    import datetime as dt
    import enum
    import typing

    annotation = field.field_info.annotation
    args = [a for a in typing.get_args(annotation) if a is not type(None)]
    if args:
        annotation = args[0]
    if annotation is dt.datetime:
        return "2026-01-01T00:00:00"
    if annotation is dt.date:
        return "2026-01-01"
    if isinstance(annotation, type) and issubclass(annotation, enum.Enum):
        return str(list(annotation)[0].value)
    return "1"


def test_api_token_is_rejected_by_every_existing_route(mcp_client, mcp_on, sw_people, sw_db):
    user = sw_people("Route", "Walker")
    value, _ = issue_token(sw_db, user["id"], "read,write")
    assert initialize(mcp_client, headers=bearer(value)).status_code == 200  # the token is valid

    checked = set()
    failures = []
    for route in _api_routes():
        if not _needs_signed_in_user(route.dependant):
            continue
        params = {p.name: _path_value(p) for p in _path_params(route.dependant)}
        path = re.sub(r"\{(\w+)(?::\w+)?\}", lambda m: params.get(m.group(1), "1"), route.path)
        for method in sorted(route.methods):
            r = mcp_client.request(method, path, headers=bearer(value))
            if r.status_code != 401:
                failures.append((method, route.path, r.status_code))
            checked.add((method, route.path))
    assert failures == []
    # distinct routes: one per method and declared path
    assert len(checked) >= 100, len(checked)
    # public routes are left out by the walk itself
    paths = {path for _, path in checked}
    every_path = {route.path for route in _api_routes()}
    for public in (f"{API}/auth/login", f"{API}/auth/refresh", "/health"):
        assert public in every_path and public not in paths, public


# AC8 -------------------------------------------------------------------------------------------


def _record_text(records):
    parts = []
    for r in records:
        parts.append(r.getMessage())
        parts.append(str(r.__dict__.get("args", "")))
        if r.exc_info:
            parts.append(repr(r.exc_info[1]))
    return "\n".join(parts)


def _refusals(records):
    return [r for r in records if r.name.startswith("app.mcp_server") and "refused" in r.getMessage()]


def _line(status, reason, host=repr(HOST), origin="absent"):
    return f"mcp request refused: status={status} reason={reason} host={host} origin={origin}"


# The only things a refusal line may show for Host and Origin: an allowlisted value, or a label.
HOST_FIELDS = {"absent", "not_allowed"} | {repr(h) for h in settings.MCP_ALLOWED_HOSTS}
ORIGIN_FIELDS = {"absent", "malformed", "not_allowed"} | {repr(o) for o in settings.MCP_ALLOWED_ORIGINS}
REFUSAL = re.compile(r"mcp request refused: status=\d+ reason=\w+ host=(.*) origin=(.*)")
SYNTHETIC_JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c3ludGhldGljLXNpZ25hdHVyZQ"
SYNTHETIC_SECRET = "hunter2-correct-horse-battery"


SENTRY_CHILD = """
import copy, hashlib, json, logging, os, sys

import sentry_sdk
from fastapi.testclient import TestClient
from sentry_sdk.transport import Transport

from app.core import auth, observability
from app.core.config import settings
from app.main import app
from app.mcp_server import tools
from app.routers import accounts as accounts_router

base, token = sys.argv[1], os.environ["MCP_TEST_TOKEN"]
mode = os.environ.get("MCP_TEST_MODE", "route-fails")
token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
records = []


class Keep(logging.Handler):
    def emit(self, record):
        records.append(record.getMessage() + " " + repr(record.args)
                       + (repr(record.exc_info[1]) if record.exc_info else ""))


root = logging.getLogger()
root.addHandler(Keep(level=logging.DEBUG))
root.setLevel(logging.DEBUG)
sent, scrubbed, minted, received = [], [], [], []


class Capture(Transport):
    def capture_envelope(self, envelope):
        for item in envelope.items:
            sent.append(item.payload.json)


production_scrub = observability._scrub_event


def stubbed_before_send(event, hint):
    out = production_scrub(event, hint)
    scrubbed.append(copy.deepcopy(out))
    return out


observability._scrub_event = stubbed_before_send
real_init = sentry_sdk.init
sentry_sdk.init = lambda **options: real_init(transport=Capture(), **options)
settings.SENTRY_DSN = "https://public@o0.ingest.sentry.io/0"
settings.MCP_ENABLED = True

real_mint, real_verify = tools.mint_inner_jwt, auth.verify_token


def mint(principal):
    minted.append(real_mint(principal))
    return minted[-1]


def verify(token_, exc):
    received.append(token_)
    return real_verify(token_, exc)


def boom(*args, **kwargs):
    raise RuntimeError("accounts route failed after sign-in")


def failing_lookup_sessions(real_factory, bound):
    \"\"\"Sessions whose queries fail with the token's hash bound, as a driver error would.\"\"\"
    from sqlalchemy.exc import ProgrammingError

    def factory():
        session = real_factory()

        def execute(statement, *args, **kwargs):
            raise ProgrammingError(str(statement), {"token_hash_1": bound}, Exception("injected failure"))

        session.execute = execute
        return session

    return factory


tools.mint_inner_jwt = mint
auth.verify_token = verify
if mode == "lookup-fails":
    from app.mcp_server import signin

    signin.SessionLocal = failing_lookup_sessions(signin.SessionLocal, token_hash)
else:
    accounts_router.serialize_accounts = boom
assert observability.init_sentry() is True
with TestClient(app, base_url=base, raise_server_exceptions=False) as client:
    r = client.post("/mcp", content=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                                "params": {"name": "list_accounts", "arguments": {}}}),
                    headers={"Authorization": "Bearer " + token, "Content-Type": "application/json",
                             "Accept": "application/json, text/event-stream"})
sentry_sdk.flush()
blob = json.dumps([sent, scrubbed], default=str) + "\\n".join(records)
secrets_ = [token, token_hash] + minted
print(json.dumps({
    "status": r.status_code,
    "body": r.text if r.status_code != 200 else None,
    "is_error": r.json()["result"]["isError"] if r.status_code == 200 else None,
    "minted": len(minted),
    "route_received_the_jwt": received == minted and len(minted) == 1,
    "error_events_after_scrub": sum(1 for e in scrubbed if e and e.get("exception")),
    "sent": len(sent),
    "leaked": [i for i, s in enumerate(secrets_) if s in blob or s in r.text],
    "leaked_jwt_signature": any(m.rsplit(".", 1)[-1] in blob for m in minted),
    "authorization_filtered": any(
        (e.get("request") or {}).get("headers", {}).get("Authorization") == "[Filtered]"
        or (e.get("request") or {}).get("headers", {}).get("authorization") == "[Filtered]"
        for e in scrubbed if e),
}))
"""


def test_token_and_jwt_never_reach_logs_or_sentry(mcp_client, mcp_on, sw_people, sw_db, sw_client,
                                                   caplog, monkeypatch):
    import sentry_sdk

    caplog.set_level(logging.DEBUG)
    user = sw_people("Log", "Watcher")
    sw_post(sw_client, user, "/accounts/", {"name": "Mine", "account_type": "checking", "balance": 1})
    value, _ = issue_token(sw_db, user["id"])
    minted = []
    real_mint = tools.mint_inner_jwt

    def mint(principal):
        minted.append(real_mint(principal))
        return minted[-1]

    monkeypatch.setattr(tools, "mint_inner_jwt", mint)

    # a signed-in call: the token and the JWT appear in no record
    r = call_tool(mcp_client, headers=bearer(value))
    assert r.status_code == 200 and r.json()["result"]["isError"] is False, r.text
    assert len(minted) == 1
    digest = hashlib.sha256(value.encode("utf-8")).hexdigest()
    issued = [value, f"Bearer {value}", digest, minted[0], minted[0].rsplit(".", 1)[-1]]
    assert _refusals(caplog.records) == []
    assert not [s for s in issued if s in _record_text(caplog.records)]

    # every refusal path, with synthetic credentials and with the issued token
    na = "not_allowed"
    cases = {
        "missing": ({}, _line(401, "missing_credentials"), []),
        "unknown token": (bearer(SYNTHETIC), _line(401, "unknown_token"), [SYNTHETIC]),
        "malformed": ({"Authorization": "Bearer synthetic-cred-123"}, _line(401, "invalid_credentials"),
                      ["synthetic-cred-123"]),
        "basic scheme": ({"Authorization": f"Basic {SYNTHETIC}"}, _line(401, "invalid_credentials"),
                         [SYNTHETIC]),
        "non-ascii": ({"Authorization": b"Bearer caf\xe9-synthetic"}, _line(401, "invalid_credentials"),
                      ["caf", "synthetic"]),
        "allowlisted origin, unknown token": ({**bearer(SYNTHETIC), "Origin": "https://claude.ai"},
                                              _line(401, "unknown_token", origin="'https://claude.ai'"),
                                              [SYNTHETIC]),
        "unknown host, issued token": ({**bearer(value), "Host": "evil.example"},
                                       _line(421, "host_not_allowed", host=na), ["evil.example"]),
        "unknown origin, issued token": ({**bearer(value), "Origin": "https://evil.example"},
                                         _line(403, "origin_not_allowed", origin=na), ["evil.example"]),
        "empty origin, issued token": ({**bearer(value), "Origin": ""},
                                       _line(403, "origin_not_allowed", origin="malformed"), []),
        "host holds the issued token": ({**bearer(value), "Host": f"x-{value}-y.example"},
                                        _line(421, "host_not_allowed", host=na), []),
        "origin holds the issued token": ({**bearer(value), "Origin": f"https://x-{value}-y.example"},
                                          _line(403, "origin_not_allowed", origin=na), []),
        "host holds the synthetic authorization": (
            {"Authorization": f"Bearer {SYNTHETIC}", "Host": f"Bearer {SYNTHETIC}"},
            _line(401, "unknown_token", host=na), [SYNTHETIC]),
        "origin holds the synthetic credential": (
            {"Authorization": f"Bearer {SYNTHETIC}", "Origin": f"https://{SYNTHETIC}.example"},
            _line(401, "unknown_token", origin=na), [SYNTHETIC]),
        "host holds a malformed credential": (
            {"Authorization": "Bearer synthetic-cred-456", "Host": "synthetic-cred-456.example"},
            _line(401, "invalid_credentials", host=na), ["synthetic-cred-456"]),
        "tab after bearer, origin repeats the synthetic token": (
            {"Authorization": f"Bearer\t{SYNTHETIC}", "Origin": f"https://{SYNTHETIC}.example"},
            _line(401, "invalid_credentials", origin=na), [SYNTHETIC]),
        "tab after bearer, origin repeats a malformed credential": (
            {"Authorization": "Bearer\tsynthetic-cred-789", "Origin": "https://synthetic-cred-789.example"},
            _line(401, "invalid_credentials", origin=na), ["synthetic-cred-789"]),
        "tab then space, origin repeats the credential": (
            {"Authorization": "Bearer\tx synthetic-cred-321", "Origin": "https://synthetic-cred-321.example"},
            _line(401, "invalid_credentials", origin=na), ["synthetic-cred-321"]),
        "no authorization, origin holds the issued token": (
            {"Origin": f"https://{value}.example"}, _line(401, "missing_credentials", origin=na), []),
        "no authorization, host holds the issued token": (
            {"Host": f"{value}.example"}, _line(401, "missing_credentials", host=na), []),
        "no authorization, origin holds a JWT": (
            {"Origin": f"https://{SYNTHETIC_JWT}.example"}, _line(401, "missing_credentials", origin=na),
            [SYNTHETIC_JWT, SYNTHETIC_JWT.rsplit(".", 1)[-1]]),
        "no authorization, host holds a JWT": (
            {"Host": f"{SYNTHETIC_JWT}.example"}, _line(401, "missing_credentials", host=na),
            [SYNTHETIC_JWT, SYNTHETIC_JWT.rsplit(".", 1)[-1]]),
        "host holds a secret-looking string": (
            {**bearer(SYNTHETIC), "Host": f"{SYNTHETIC_SECRET}.example"},
            _line(401, "unknown_token", host=na), [SYNTHETIC, SYNTHETIC_SECRET]),
        "origin holds a secret-looking string": (
            {**bearer(SYNTHETIC), "Origin": f"https://{SYNTHETIC_SECRET}.example"},
            _line(401, "unknown_token", origin=na), [SYNTHETIC, SYNTHETIC_SECRET]),
    }
    for name, (headers, line, supplied) in cases.items():
        caplog.clear()
        r = initialize(mcp_client, headers=headers)
        assert r.status_code == int(line.split("status=")[1].split()[0]), (name, r.status_code)
        assert [x.getMessage() for x in _refusals(caplog.records)] == [line], name
        logged_host, logged_origin = REFUSAL.fullmatch(line).groups()
        assert logged_host in HOST_FIELDS and logged_origin in ORIGIN_FIELDS, name
        logged = _record_text(caplog.records)
        leaked = [s for s in issued + supplied if s in logged]
        assert not leaked, (name, leaked)

    # a failed sign-in query (the hash bound in the driver error): a generic 503, one fixed line
    with monkeypatch.context() as m:
        m.setattr(signin, "SessionLocal", _failing_lookup_sessions(signin.SessionLocal, digest))
        caplog.clear()
        r = initialize(mcp_client, headers=bearer(value))
    assert (r.status_code, r.json()) == (503, {"detail": "Service Unavailable"})
    assert [x.getMessage() for x in caplog.records if x.name.startswith("app.mcp_server")] == [
        "mcp sign-in unavailable: the token lookup failed"]
    assert all(not x.exc_info for x in caplog.records)
    assert not [s for s in issued if s in _record_text(caplog.records) or s in r.text]

    # Sentry: the inner route raises after receiving the JWT; the event is captured after scrubbing
    result = _sentry_child(value, "route-fails")
    assert result["status"] == 200
    assert result["is_error"] is True
    assert result["minted"] == 1 and result["route_received_the_jwt"] is True
    assert result["error_events_after_scrub"] >= 1, "the route error never reached before_send"
    assert result["sent"] >= 1
    assert result["authorization_filtered"] is True
    assert result["leaked"] == [] and result["leaked_jwt_signature"] is False

    # Sentry: the sign-in query fails with the hash bound; neither the token nor its hash leaves
    result = _sentry_child(value, "lookup-fails")
    assert (result["status"], result["body"]) == (503, '{"detail":"Service Unavailable"}')
    assert result["leaked"] == []
    assert not sentry_sdk.get_client().is_active(), "Sentry is active in the test process"


def _sentry_child(value, mode):
    done = subprocess.run(
        [sys.executable, "-c", SENTRY_CHILD, BASE],  # the token rides env: Sentry captures argv
        env={**os.environ, "MCP_TEST_TOKEN": value, "MCP_TEST_MODE": mode}, capture_output=True,
        text=True, timeout=180, cwd=BACKEND_DIR,
    )
    digest = hashlib.sha256(value.encode("utf-8")).hexdigest()
    assert done.returncode == 0, done.stderr[-3000:].replace(value, "[token]").replace(digest, "[hash]")
    for secret in (value, digest):
        assert secret not in done.stdout and secret not in done.stderr, mode
    return json.loads(done.stdout.strip().splitlines()[-1])


def _failing_lookup_sessions(real_factory, bound):
    """Sessions whose queries fail with the token's hash bound, as a driver error would."""
    from sqlalchemy.exc import ProgrammingError

    def factory():
        session = real_factory()

        def execute(statement, *args, **kwargs):
            raise ProgrammingError(str(statement), {"token_hash_1": bound}, Exception("injected failure"))

        session.execute = execute
        return session

    return factory


def _text_columns(db):
    return db.execute(text(
        "SELECT table_name, column_name FROM information_schema.columns "
        "WHERE table_schema = 'public' AND data_type IN "
        "('text', 'character varying', 'character', 'json', 'jsonb') ORDER BY 1, 2")).all()


def test_only_the_hash_is_stored(mcp_client, mcp_on, sw_people, sw_db, sw_client, tmp_path, monkeypatch):
    user = sw_people("Hash", "Only")
    sw_post(sw_client, user, "/accounts/", {"name": "Mine", "account_type": "checking", "balance": 1})
    out = tmp_path / "token.txt"
    done = issue_with_command(user["email"], out)
    assert done.returncode == 0, done.stderr
    value = out.read_text()
    minted = []
    real_mint = tools.mint_inner_jwt
    monkeypatch.setattr(tools, "mint_inner_jwt", lambda p: minted.append(real_mint(p)) or minted[-1])
    r = call_tool(mcp_client, headers=bearer(value))
    assert r.status_code == 200 and r.json()["result"]["isError"] is False, r.text
    assert len(minted) == 1

    sw_db.rollback()
    (row,) = sw_db.execute(text("SELECT * FROM api_tokens WHERE user_id = :u"), {"u": user["id"]}).all()
    assert row.token_hash == hashlib.sha256(value.encode("utf-8")).hexdigest()
    assert row.last_used_at is not None
    for column, stored in row._asdict().items():
        assert value not in str(stored) and value[3:] not in str(stored), column

    found = []
    for table, column in _text_columns(sw_db):
        for secret in (value, value[3:], minted[0], minted[0].rsplit(".", 1)[-1]):
            hit = sw_db.execute(text(f'SELECT count(*) FROM "{table}" WHERE "{column}"::text LIKE :p'),
                                {"p": f"%{secret}%"}).scalar()
            if hit:
                found.append((table, column))
    sw_db.rollback()
    assert found == []


# AC9 -------------------------------------------------------------------------------------------


def test_last_used_at_is_written_at_most_once_per_ten_minutes(mcp_client, mcp_on, sw_people, sw_db,
                                                              writes, monkeypatch):
    user = sw_people("Last", "Used")
    value, token_id = issue_token(sw_db, user["id"])

    def last_used():
        sw_db.rollback()
        return sw_db.execute(text("SELECT last_used_at FROM api_tokens WHERE id = :i"),
                             {"i": token_id}).scalar()

    def token_updates():
        return [s for s in writes if s.lstrip().upper().startswith("UPDATE API_TOKENS")]

    t0 = utc_now().replace(microsecond=0) + timedelta(hours=1)
    for at, expect, updates in ((t0, t0, 1),
                                (t0 + timedelta(minutes=5), t0, 1),
                                (t0 + timedelta(minutes=9, seconds=59), t0, 1),
                                (t0 + timedelta(minutes=10, seconds=1), t0 + timedelta(minutes=10, seconds=1), 2),
                                (t0 + timedelta(minutes=15), t0 + timedelta(minutes=10, seconds=1), 2)):
        monkeypatch.setattr(signin, "utc_now", lambda at=at: at)
        assert initialize(mcp_client, headers=bearer(value)).status_code == 200
        assert last_used() == expect, at
        assert len(token_updates()) == updates, at

    # two concurrent signed-in calls on a stale token: both find it stale, one update commits
    stale = t0 + timedelta(hours=2)
    monkeypatch.setattr(signin, "utc_now", lambda: stale)
    barrier = threading.Barrier(2, timeout=20)
    outcomes = []
    real_touch, real_record = signin.touch_last_used, signin.record_use

    def touch(db, token_id_, now):
        changed = real_touch(db, token_id_, now)
        outcomes.append(changed)
        return changed

    def record(token_id_, now=None):
        barrier.wait()  # both calls have signed in and found the token stale
        return real_record(token_id_, now)

    monkeypatch.setattr(signin, "touch_last_used", touch)
    monkeypatch.setattr(signin, "record_use", record)
    statuses = []

    def call():
        statuses.append(rpc(mcp_client, "tools/list", {}, headers=bearer(value)).status_code)

    threads = [threading.Thread(target=call) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    assert statuses == [200, 200]
    assert sorted(outcomes) == [False, True]
    assert last_used() == stale

    # the guard itself: a second writer waits on the first's row lock, then changes nothing
    from app.core.database import SessionLocal

    later = stale + timedelta(hours=1)
    first, second = SessionLocal(), SessionLocal()
    try:
        assert real_touch(first, token_id, later) is True
        result = []
        waiter = threading.Thread(target=lambda: result.append(real_touch(second, token_id, later)))
        waiter.start()
        time.sleep(0.5)
        assert waiter.is_alive(), "the second update did not wait for the first"
        first.commit()
        waiter.join(timeout=20)
        second.commit()
        assert result == [False]
    finally:
        first.close()
        second.close()
    assert last_used() == later


# AC10 ------------------------------------------------------------------------------------------


def test_inner_jwt_is_for_the_token_user_and_expires_in_60_seconds(mcp_client, mcp_on, sw_people, sw_db,
                                                                   sw_client, monkeypatch):
    user = sw_people("Inner", "Jwt")
    sw_post(sw_client, user, "/accounts/", {"name": "Mine", "account_type": "checking", "balance": 1})
    value, _ = issue_token(sw_db, user["id"])
    minted, received = [], []
    real_mint, real_verify = tools.mint_inner_jwt, auth_module.verify_token

    def mint(principal):
        minted.append(real_mint(principal))
        return minted[-1]

    def verify(token_, exc):
        received.append(token_)
        return real_verify(token_, exc)

    monkeypatch.setattr(tools, "mint_inner_jwt", mint)
    monkeypatch.setattr(auth_module, "verify_token", verify)
    before = time.time()
    r = call_tool(mcp_client, headers=bearer(value))
    after = time.time()
    assert r.status_code == 200 and r.json()["result"]["isError"] is False, r.text
    names = [a["name"] for a in json.loads(r.json()["result"]["content"][0]["text"])["accounts"]]
    assert names == ["Mine"]

    assert len(minted) == 1 and received == minted
    claims = jose_jwt.decode(minted[0], settings.SECRET_KEY, algorithms=["HS256"])
    assert set(claims) == {"sub", "exp"}
    assert claims["sub"] == user["email"]
    assert int(before) + 60 <= claims["exp"] <= after + 60


def test_sign_in_session_is_closed_before_the_route_runs(mcp_client, mcp_on, sw_people, sw_db,
                                                         sw_client, monkeypatch):
    user = sw_people("Closed", "Session")
    sw_post(sw_client, user, "/accounts/", {"name": "Mine", "account_type": "checking", "balance": 1})
    value, _ = issue_token(sw_db, user["id"])  # never used: sign-in also writes last_used_at
    opened = []
    real_factory = signin.SessionLocal

    def tracked_factory():
        session = real_factory()
        entry = {"closed": False}
        real_close = session.close

        def close():
            entry["closed"] = True
            real_close()

        session.close = close
        opened.append(entry)
        return session

    at_route = []
    real_verify = auth_module.verify_token

    def verify(token_, exc):
        at_route.append([e["closed"] for e in opened])
        return real_verify(token_, exc)

    monkeypatch.setattr(signin, "SessionLocal", tracked_factory)
    monkeypatch.setattr(auth_module, "verify_token", verify)
    r = call_tool(mcp_client, headers=bearer(value))
    assert r.status_code == 200 and r.json()["result"]["isError"] is False, r.text
    assert len(opened) == 2  # the lookup and the last_used_at write
    assert at_route == [[True, True]]


# AC12 ------------------------------------------------------------------------------------------


def test_stub_token_no_longer_signs_in(mcp_client, mcp_on, monkeypatch, tool_runs):
    monkeypatch.setenv("MCP_STUB_TOKEN", STUB_VALUE)
    assert not hasattr(Settings(_env_file=None), "MCP_STUB_TOKEN")
    reference = shape(initialize(mcp_client, headers={}))
    for send in (initialize, tools_list, call_tool):
        assert shape(send(mcp_client, headers=bearer(STUB_VALUE))) == reference, send.__name__
    assert tool_runs.count == 0


def test_stub_setting_is_removed():
    assert "MCP_STUB_TOKEN" not in Settings.model_fields
    assert not hasattr(settings, "MCP_STUB_TOKEN")
    for path in (BACKEND_DIR / "env.example", REPO_ROOT / "render.yaml"):
        assert "MCP_STUB_TOKEN" not in path.read_text(encoding="utf-8"), path
