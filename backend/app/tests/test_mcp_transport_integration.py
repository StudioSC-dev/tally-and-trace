"""The transport at ``/mcp`` with real API tokens (STU-198, AC2 and AC13).

The STU-918 stub's transport scenarios, kept under their names, now signed in with a
token from the ``api_tokens`` table. Every token here is made up by the test.
The helpers below are shared with the other ``test_mcp_*`` and ``test_api_tokens_*`` files.
"""
import json
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, settings
from app.main import app, mcp_gateway
from app.mcp_server import signin
from app.tests.conftest import sw_db_reachable

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

HOST = "api.tallyandtrace.studiosc.dev"
BASE = f"http://{HOST}"
ACCEPT = "application/json, text/event-stream"
PATHS = ("/mcp", "/mcp/", "/mcp/probe")
# Well formed (tt_ and 43 base64url characters) but never issued.
UNKNOWN = "tt_" + "A" * 43

INITIALIZE = {
    "protocolVersion": "2025-03-26",
    "capabilities": {},
    "clientInfo": {"name": "stu-198-test", "version": "1.0"},
}


def issue_token(db, user_id, scopes="read", *, days=90, expires_at=None, revoked=False,
                last_used_at=None, name="test token"):
    """A token row for ``user_id``; returns ``(value, id)``. The value exists only here."""
    from app.core.time import utc_now
    from app.mcp_server import tokens
    from app.models.api_token import ApiToken

    value = tokens.new_token_value()
    row = ApiToken(user_id=user_id, name=name, token_hash=tokens.hash_token(value), scopes=scopes,
                   expires_at=expires_at or utc_now() + timedelta(days=days),
                   revoked_at=utc_now() if revoked else None, last_used_at=last_used_at)
    db.add(row)
    db.commit()
    return value, row.id


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def rpc(client, method, params=None, *, rid=1, headers, path="/mcp"):
    body = {"jsonrpc": "2.0", "id": rid, "method": method}
    if params is not None:
        body["params"] = params
    pairs = list(headers.items()) if isinstance(headers, dict) else list(headers)
    names = {k.lower() for k, _ in pairs}
    # A header given in `headers` replaces the default one (so Host can be overridden).
    sent = [(k, v) for k, v in (("Accept", ACCEPT), ("Content-Type", "application/json")) if k.lower() not in names]
    return client.post(path, content=json.dumps(body), headers=sent + pairs, follow_redirects=False)


def initialize(client, **kw):
    return rpc(client, "initialize", INITIALIZE, **kw)


def call_tool(client, name="list_accounts", arguments=None, **kw):
    return rpc(client, "tools/call", {"name": name, "arguments": arguments or {}}, **kw)


@pytest.fixture(scope="module")
def mcp_client():
    with TestClient(app, base_url=BASE) as c:
        yield c


@pytest.fixture
def mcp_on(monkeypatch):
    monkeypatch.setattr(settings, "MCP_ENABLED", True)


@pytest.fixture
def token(sw_people, sw_db):
    """A read token for a fresh user: ``{"value", "id", "user"}``."""
    user = sw_people("Tok", "Holder")
    value, token_id = issue_token(sw_db, user["id"])
    return {"value": value, "id": token_id, "user": user}


class Handed:
    """Counts the requests the gateway hands to the SDK."""

    def __init__(self):
        self.calls = 0


@pytest.fixture
def handed(monkeypatch, mcp_client):
    seen = Handed()
    manager = mcp_gateway.manager
    original = manager.handle_request

    async def counting(scope, receive, send):
        seen.calls += 1
        await original(scope, receive, send)

    monkeypatch.setattr(manager, "handle_request", counting)
    return seen


# AC2 -------------------------------------------------------------------------------------------


def _flag_from_environment(monkeypatch, explicit):
    """MCP_ENABLED as the app loads it: a fresh Settings, no .env, the variable absent or false."""
    if explicit:
        monkeypatch.setenv("MCP_ENABLED", "false")
    else:
        monkeypatch.delenv("MCP_ENABLED", raising=False)
    return Settings(_env_file=None).MCP_ENABLED


def _websocket_outcome(client, path):
    from starlette.websockets import WebSocketDisconnect

    try:
        with client.websocket_connect(path):
            return "connected"
    except WebSocketDisconnect as e:
        return ("disconnect", e.code)
    except Exception as e:  # noqa: BLE001 - the exact exception type is the outcome compared
        return (type(e).__name__, str(e))


@pytest.mark.parametrize("explicit", [False, True], ids=["unset", "explicit-false"])
def test_mcp_returns_404_when_disabled(mcp_client, monkeypatch, token, handed, explicit):
    loaded = _flag_from_environment(monkeypatch, explicit)
    assert loaded is False
    monkeypatch.setattr(settings, "MCP_ENABLED", loaded)
    signin_calls = []
    for name in ("authenticate", "record_use"):
        real = getattr(signin, name)
        monkeypatch.setattr(signin, name,
                            lambda *a, _name=name, _real=real, **k: signin_calls.append(_name) or _real(*a, **k))

    auth_variants = {"valid": bearer(token["value"]), "unknown": bearer(UNKNOWN), "none": {}}
    for path in PATHS:
        for name, auth in auth_variants.items():
            for method in ("GET", "POST"):
                r = mcp_client.request(method, path, headers=auth, follow_redirects=False)
                assert r.status_code == 404, (method, path, name, r.status_code)
            r = initialize(mcp_client, headers=auth, path=path)
            assert r.status_code == 404, (path, name)
            r = call_tool(mcp_client, headers=auth, path=path)
            assert r.status_code == 404, (path, name)
        r = mcp_client.options(path, follow_redirects=False)
        assert r.status_code == 404, path
    assert handed.calls == 0
    assert signin_calls == [], "the token was looked up while the flag was off"

    preflight = {"Origin": "https://claude.ai", "Access-Control-Request-Method": "POST"}
    on_mcp = mcp_client.options("/mcp", headers=preflight, follow_redirects=False)
    elsewhere = mcp_client.options("/no-such-path", headers=preflight, follow_redirects=False)
    assert on_mcp.status_code == elsewhere.status_code
    assert dict(on_mcp.headers) == dict(elsewhere.headers)
    assert on_mcp.content == elsewhere.content

    # the app's other routes behave as before: the login JWT still signs in, the token does not
    assert mcp_client.get("/api/v1/accounts/", headers=token["user"]["headers"]).status_code == 200
    assert mcp_client.get("/api/v1/accounts/", headers=bearer(token["value"])).status_code == 401


@pytest.mark.parametrize("flag", [False, True], ids=["off", "on"])
def test_mcp_websocket_handshake_is_refused_like_any_unmatched_path(mcp_client, monkeypatch, flag):
    monkeypatch.setattr(settings, "MCP_ENABLED", flag)
    expected = _websocket_outcome(mcp_client, "/no-such-path")
    assert expected != "connected"
    for path in ("/mcp", "/mcp/probe"):
        assert _websocket_outcome(mcp_client, path) == expected, path


def test_mcp_flag_is_checked_on_each_request(mcp_client, monkeypatch, token):
    seen = []
    for flag in (False, True, False):
        monkeypatch.setattr(settings, "MCP_ENABLED", flag)
        seen.append(initialize(mcp_client, headers=bearer(token["value"])).status_code)
    assert seen == [404, 200, 404]


def test_mcp_post_with_token_returns_200_without_redirect(mcp_client, mcp_on, token):
    r = initialize(mcp_client, rid="abc-1", headers=bearer(token["value"]))
    assert r.status_code == 200, r.text
    assert r.status_code not in (307, 308)
    assert r.headers["content-type"].startswith("application/json")
    assert "mcp-session-id" not in r.headers
    body = r.json()
    assert body["id"] == "abc-1"
    assert "protocolVersion" in body["result"]
    assert "error" not in body


def test_mcp_accepts_production_host_without_origin(mcp_client, mcp_on, token):
    r = initialize(mcp_client, headers={**bearer(token["value"]), "Host": HOST})
    assert r.status_code == 200, r.text
    assert "origin" not in r.request.headers


@pytest.mark.parametrize("origin", ["https://claude.ai", "https://claude.com"])
def test_mcp_accepts_allowed_origin(mcp_client, mcp_on, token, origin):
    r = initialize(mcp_client, headers={**bearer(token["value"]), "Origin": origin})
    assert r.status_code == 200, r.text


def test_mcp_refuses_unknown_host(mcp_client, mcp_on, token, handed):
    r = call_tool(mcp_client, headers={**bearer(token["value"]), "Host": "evil.example"})
    assert 400 <= r.status_code < 500
    assert handed.calls == 0


def test_mcp_refuses_unknown_origin(mcp_client, mcp_on, token, handed):
    auth = bearer(token["value"])
    r = call_tool(mcp_client, headers={**auth, "Origin": "https://evil.example"})
    assert 400 <= r.status_code < 500
    unknown = r.status_code
    # an Origin that is present but empty, or repeated, is not "no Origin"
    for origins in ([""], ["https://claude.ai", "https://evil.example"],
                    ["https://evil.example", "https://claude.ai"],
                    ["https://claude.ai", "https://claude.ai"]):
        pairs = list(auth.items()) + [("Origin", o) for o in origins]
        r = call_tool(mcp_client, headers=pairs)
        assert r.status_code == unknown, origins
    assert handed.calls == 0


def test_mcp_uses_configured_host_and_origin_allowlists(mcp_on, token, monkeypatch):
    monkeypatch.setattr(settings, "MCP_ALLOWED_HOSTS_STR", "mcp.custom.test")
    monkeypatch.setattr(settings, "MCP_ALLOWED_ORIGINS_STR", "https://app.custom.test")
    auth = bearer(token["value"])
    with TestClient(app, base_url="http://mcp.custom.test") as client:
        ok = initialize(client, headers={**auth, "Host": "mcp.custom.test", "Origin": "https://app.custom.test"})
        assert ok.status_code == 200, ok.text
        no_origin = initialize(client, headers={**auth, "Host": "mcp.custom.test"})
        assert no_origin.status_code == 200
        # each default left out is refused while the other header is allowed
        default_host = initialize(client, headers={**auth, "Host": HOST, "Origin": "https://app.custom.test"})
        assert 400 <= default_host.status_code < 500
        default_host_alone = initialize(client, headers={**auth, "Host": HOST})
        assert 400 <= default_host_alone.status_code < 500
        for origin in ("https://claude.ai", "https://claude.com"):
            r = initialize(client, headers={**auth, "Host": "mcp.custom.test", "Origin": origin})
            assert 400 <= r.status_code < 500, origin


def test_mcp_session_manager_restarts_with_each_lifespan(mcp_on, token):
    managers = []
    for _ in range(2):
        with TestClient(app, base_url=BASE) as client:
            managers.append(mcp_gateway.manager)
            assert managers[-1] is not None
            r = initialize(client, headers=bearer(token["value"]))
            assert r.status_code == 200, r.text
            assert "protocolVersion" in r.json()["result"]
        assert mcp_gateway.manager is not managers[-1]
    assert managers[0] is not managers[1]
    for manager in managers:
        assert manager._task_group is None


# AC13 ------------------------------------------------------------------------------------------


def _openapi(client, monkeypatch, flag):
    monkeypatch.setattr(settings, "MCP_ENABLED", flag)
    monkeypatch.setattr(app, "openapi_schema", None)  # generated afresh, not the cached copy
    r = client.get("/api/v1/openapi.json")
    assert r.status_code == 200
    return r.json()


def test_mcp_disabled_leaves_openapi_unchanged(mcp_client, monkeypatch):
    off = _openapi(mcp_client, monkeypatch, False)
    on = _openapi(mcp_client, monkeypatch, True)
    assert off == on
    for doc in (off, on):
        assert [p for p in doc["paths"] if p.startswith("/mcp")] == []
        text = json.dumps(doc).lower()
        for needle in ("api_token", "apitoken", "api-token"):
            assert needle not in text, needle
