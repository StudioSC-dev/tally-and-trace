"""The MCP stub at ``/mcp`` (STU-918, PR 0 of the Claude connector).

One harmless tool (``ping``), behind ``MCP_ENABLED`` (off by default) and a single
temporary bearer token (``MCP_STUB_TOKEN``). Every test token below is made up.
Nothing here reads the database except through the app's own startup.
"""
import json
import logging

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from app.core.config import Settings, settings
from app.main import app, mcp_gateway
from app.mcp_server import server as mcp_server_module

HOST = "api.tallyandtrace.studiosc.dev"
TOKEN = "stu918-made-up-token-0123456789abcdef"
WRONG = "stu918-some-other-token-fedcba9876543210"
BASE = f"http://{HOST}"
ACCEPT = "application/json, text/event-stream"
PATHS = ("/mcp", "/mcp/", "/mcp/probe")

INITIALIZE = {
    "protocolVersion": "2025-03-26",
    "capabilities": {},
    "clientInfo": {"name": "stu-918-test", "version": "1.0"},
}


def bearer(token=TOKEN):
    return {"Authorization": f"Bearer {token}"}


def rpc(client, method, params=None, *, rid=1, headers=None, path="/mcp"):
    body = {"jsonrpc": "2.0", "id": rid, "method": method}
    if params is not None:
        body["params"] = params
    extra = bearer() if headers is None else headers
    pairs = list(extra.items()) if isinstance(extra, dict) else list(extra)
    names = {k.lower() for k, _ in pairs}
    # A header given in `headers` replaces the default one (so Host can be overridden).
    sent = [(k, v) for k, v in (("Accept", ACCEPT), ("Content-Type", "application/json")) if k.lower() not in names]
    return client.post(path, content=json.dumps(body), headers=sent + pairs, follow_redirects=False)


def initialize(client, **kw):
    return rpc(client, "initialize", INITIALIZE, **kw)


def ping_call(client, **kw):
    return rpc(client, "tools/call", {"name": "ping", "arguments": {}}, **kw)


@pytest.fixture
def mcp_on(monkeypatch):
    monkeypatch.setattr(settings, "MCP_ENABLED", True)
    monkeypatch.setattr(settings, "MCP_STUB_TOKEN", TOKEN)


@pytest.fixture(scope="module")
def mcp_client():
    with TestClient(app, base_url=BASE) as c:
        yield c


class Pings:
    """Counts how often the ping handler runs."""

    def __init__(self):
        self.calls = 0


@pytest.fixture
def pings(monkeypatch):
    seen = Pings()
    original = mcp_server_module.ping_handler

    def counting():
        seen.calls += 1
        return original()

    monkeypatch.setattr(mcp_server_module, "ping_handler", counting)
    return seen


def shape(response):
    """What a refusal looks like from outside: status, challenge and body."""
    return (response.status_code, response.headers.get("www-authenticate"), response.content)


# AC1 -------------------------------------------------------------------------------------------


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
def test_mcp_returns_404_when_disabled(mcp_client, monkeypatch, explicit):
    loaded = _flag_from_environment(monkeypatch, explicit)
    assert loaded is False
    monkeypatch.setattr(settings, "MCP_ENABLED", loaded)
    monkeypatch.setattr(settings, "MCP_STUB_TOKEN", TOKEN)

    auth_variants = {"valid": bearer(), "wrong": bearer(WRONG), "none": {}}
    for path in PATHS:
        for name, auth in auth_variants.items():
            for method in ("GET", "POST"):
                r = mcp_client.request(method, path, headers=auth, follow_redirects=False)
                assert r.status_code == 404, (method, path, name, r.status_code)
            r = initialize(mcp_client, headers=auth, path=path)
            assert r.status_code == 404, (path, name)
        r = mcp_client.options(path, follow_redirects=False)
        assert r.status_code == 404, path

    preflight = {"Origin": "https://claude.ai", "Access-Control-Request-Method": "POST"}
    on_mcp = mcp_client.options("/mcp", headers=preflight, follow_redirects=False)
    elsewhere = mcp_client.options("/no-such-path", headers=preflight, follow_redirects=False)
    assert on_mcp.status_code == elsewhere.status_code
    assert dict(on_mcp.headers) == dict(elsewhere.headers)
    assert on_mcp.content == elsewhere.content


@pytest.mark.parametrize("flag", [False, True], ids=["off", "on"])
def test_mcp_websocket_handshake_is_refused_like_any_unmatched_path(mcp_client, monkeypatch, flag):
    monkeypatch.setattr(settings, "MCP_ENABLED", flag)
    monkeypatch.setattr(settings, "MCP_STUB_TOKEN", TOKEN)
    expected = _websocket_outcome(mcp_client, "/no-such-path")
    assert expected != "connected"
    for path in ("/mcp", "/mcp/probe"):
        assert _websocket_outcome(mcp_client, path) == expected, path


# AC2 -------------------------------------------------------------------------------------------


def test_mcp_flag_is_checked_on_each_request(mcp_client, monkeypatch):
    monkeypatch.setattr(settings, "MCP_STUB_TOKEN", TOKEN)
    seen = []
    for flag in (False, True, False):
        monkeypatch.setattr(settings, "MCP_ENABLED", flag)
        seen.append(initialize(mcp_client).status_code)
    assert seen == [404, 200, 404]


# AC3 -------------------------------------------------------------------------------------------


def test_mcp_post_with_token_returns_200_without_redirect(mcp_client, mcp_on):
    r = initialize(mcp_client, rid="abc-1")
    assert r.status_code == 200, r.text
    assert r.status_code not in (307, 308)
    assert r.headers["content-type"].startswith("application/json")
    assert "mcp-session-id" not in r.headers
    body = r.json()
    assert body["id"] == "abc-1"
    assert "protocolVersion" in body["result"]
    assert "error" not in body


# AC4 -------------------------------------------------------------------------------------------

BAD_AUTH = {
    "no-header": {},
    "non-bearer-scheme": {"Authorization": f"Basic {TOKEN}"},
    "empty-bearer": {"Authorization": "Bearer "},
    "wrong-token": {"Authorization": f"Bearer {WRONG}"},
    "non-ascii-byte": {"Authorization": b"Bearer caf\xe9"},
}


def test_mcp_rejects_missing_or_wrong_token(mcp_client, mcp_on, pings, monkeypatch):
    reference = None
    for name, auth in BAD_AUTH.items():
        for send in (initialize, ping_call):
            r = send(mcp_client, headers=auth)
            assert r.status_code == 401, (name, send.__name__, r.status_code)
            assert r.headers.get("www-authenticate") == "Bearer", name
            assert r.status_code not in (307, 308)
            reference = reference or shape(r)
            assert shape(r) == reference, (name, send.__name__)
    assert pings.calls == 0
    # the same request with the right token does run the tool
    assert ping_call(mcp_client).status_code == 200
    assert pings.calls == 1

    # Starlette reads header bytes as Latin-1, so these bytes spell a non-ASCII configured token
    monkeypatch.setattr(settings, "MCP_STUB_TOKEN", "caf\u00e9-token")
    for send in (initialize, ping_call):
        r = send(mcp_client, headers={"Authorization": b"Bearer caf\xe9-token"})
        assert shape(r) == reference
    # a configured token that is not valid b64token can never authenticate
    monkeypatch.setattr(settings, "MCP_STUB_TOKEN", "has space")
    for send in (initialize, ping_call):
        assert shape(send(mcp_client, headers={"Authorization": "Bearer has space"})) == reference
    assert pings.calls == 1


# AC5 -------------------------------------------------------------------------------------------


@pytest.mark.parametrize("configured", [None, ""], ids=["unset", "empty"])
def test_mcp_fails_closed_when_stub_token_unset(mcp_client, monkeypatch, pings, configured):
    monkeypatch.setattr(settings, "MCP_ENABLED", True)
    monkeypatch.setattr(settings, "MCP_STUB_TOKEN", TOKEN)
    reference = shape(initialize(mcp_client, headers=bearer(WRONG)))
    assert reference[0] == 401

    monkeypatch.setattr(settings, "MCP_STUB_TOKEN", configured)
    for path in PATHS:
        for auth in ({}, {"Authorization": "Bearer "}, {"Authorization": "Bearer "},
                     bearer("any-well-formed-non-empty-value")):
            for method in ("GET", "POST"):
                r = mcp_client.request(method, path, headers=auth, follow_redirects=False)
                assert shape(r) == reference, (method, path, auth)
    for send in (initialize, ping_call):
        for auth in (bearer("any-well-formed-non-empty-value"), bearer(""), bearer(TOKEN)):
            assert shape(send(mcp_client, headers=auth)) == reference
    assert pings.calls == 0


# AC6 -------------------------------------------------------------------------------------------


def test_mcp_accepts_production_host_without_origin(mcp_client, mcp_on):
    r = initialize(mcp_client, headers={**bearer(), "Host": HOST})
    assert r.status_code == 200, r.text
    assert "origin" not in r.request.headers


@pytest.mark.parametrize("origin", ["https://claude.ai", "https://claude.com"])
def test_mcp_accepts_allowed_origin(mcp_client, mcp_on, origin):
    r = initialize(mcp_client, headers={**bearer(), "Origin": origin})
    assert r.status_code == 200, r.text


def test_mcp_refuses_unknown_host(mcp_client, mcp_on, pings):
    r = ping_call(mcp_client, headers={**bearer(), "Host": "evil.example"})
    assert 400 <= r.status_code < 500
    assert pings.calls == 0


def test_mcp_refuses_unknown_origin(mcp_client, mcp_on, pings):
    r = ping_call(mcp_client, headers={**bearer(), "Origin": "https://evil.example"})
    assert 400 <= r.status_code < 500
    unknown = r.status_code
    # an Origin that is present but empty, or repeated, is not "no Origin"
    for origins in ([""], ["https://claude.ai", "https://evil.example"],
                    ["https://evil.example", "https://claude.ai"],
                    ["https://claude.ai", "https://claude.ai"]):
        pairs = list(bearer().items()) + [("Origin", o) for o in origins]
        r = ping_call(mcp_client, headers=pairs)
        assert r.status_code == unknown, origins
    assert pings.calls == 0


def test_mcp_uses_configured_host_and_origin_allowlists(mcp_on, monkeypatch):
    monkeypatch.setattr(settings, "MCP_ALLOWED_HOSTS_STR", "mcp.custom.test")
    monkeypatch.setattr(settings, "MCP_ALLOWED_ORIGINS_STR", "https://app.custom.test")
    with TestClient(app, base_url="http://mcp.custom.test") as client:
        ok = initialize(client, headers={**bearer(), "Host": "mcp.custom.test", "Origin": "https://app.custom.test"})
        assert ok.status_code == 200, ok.text
        no_origin = initialize(client, headers={**bearer(), "Host": "mcp.custom.test"})
        assert no_origin.status_code == 200
        # each default left out is refused while the other header is allowed
        default_host = initialize(client, headers={**bearer(), "Host": HOST, "Origin": "https://app.custom.test"})
        assert 400 <= default_host.status_code < 500
        for origin in ("https://claude.ai", "https://claude.com"):
            r = initialize(client, headers={**bearer(), "Host": "mcp.custom.test", "Origin": origin})
            assert 400 <= r.status_code < 500, origin


# AC7 -------------------------------------------------------------------------------------------


def test_mcp_lists_exactly_the_ping_tool(mcp_client, mcp_on):
    r = rpc(mcp_client, "tools/list", {})
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/json")
    assert "mcp-session-id" not in r.headers
    tools = r.json()["result"]["tools"]
    assert [t["name"] for t in tools] == ["ping"]
    assert tools[0]["annotations"]["readOnlyHint"] is True
    assert not tools[0]["inputSchema"].get("properties")


def test_mcp_ping_returns_connected(mcp_client, mcp_on):
    r = ping_call(mcp_client)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/json")
    assert "mcp-session-id" not in r.headers
    body = r.json()
    assert "error" not in body
    result = body["result"]
    assert not result.get("isError")
    assert [(c["type"], c["text"]) for c in result["content"]] == [("text", "connected")]


# AC8 -------------------------------------------------------------------------------------------


def test_mcp_session_manager_restarts_with_each_lifespan(mcp_on):
    managers = []
    for _ in range(2):
        with TestClient(app, base_url=BASE) as client:
            managers.append(mcp_gateway.manager)
            assert managers[-1] is not None
            r = ping_call(client)
            assert r.status_code == 200, r.text
            assert r.json()["result"]["content"][0]["text"] == "connected"
        assert mcp_gateway.manager is not managers[-1]
    assert managers[0] is not managers[1]
    for manager in managers:
        assert manager._task_group is None


# AC9 -------------------------------------------------------------------------------------------


def test_mcp_stub_runs_no_sql(mcp_on, monkeypatch):
    from sqlalchemy.orm import Session

    from app.core.database import engine

    with TestClient(app, base_url=BASE) as client:
        opened = []
        statements = []
        original_init = Session.__init__

        def counting_init(self, *args, **kwargs):
            opened.append(1)
            original_init(self, *args, **kwargs)

        def count_statement(*_args, **_kwargs):
            statements.append(1)

        monkeypatch.setattr(Session, "__init__", counting_init)
        event.listen(engine, "before_cursor_execute", count_statement)
        try:
            results = [
                initialize(client),
                rpc(client, "tools/list", {}),
                ping_call(client),
            ]
        finally:
            event.remove(engine, "before_cursor_execute", count_statement)
        for r in results:
            assert r.status_code == 200, r.text
            assert "result" in r.json() and "error" not in r.json()
        assert results[2].json()["result"]["content"][0]["text"] == "connected"
        assert not results[2].json()["result"].get("isError")
        assert (len(opened), len(statements)) == (0, 0)


# AC10 ------------------------------------------------------------------------------------------


def refusal_records(caplog):
    return [r for r in caplog.records if r.name.startswith("app.mcp_server") and "refused" in r.getMessage()]


def all_text(caplog):
    parts = []
    for r in caplog.records:
        parts.append(r.getMessage())
        parts.append(str(r.__dict__.get("args", "")))
        if r.exc_info:
            parts.append(repr(r.exc_info[1]))
    return "\n".join(parts)


HOST_SHOWN = repr(HOST)
MARK = "[redacted]"
AUTH_WRONG = f"Bearer {WRONG}"


def diagnostic(status, reason, host=HOST_SHOWN, origin="-"):
    return f"mcp request refused: status={status} reason={reason} host={host} origin={origin}"


def test_mcp_logs_refusals_without_the_token(mcp_client, mcp_on, caplog, monkeypatch):
    caplog.set_level(logging.DEBUG)
    sensitive = [TOKEN, WRONG, AUTH_WRONG, f"Bearer {TOKEN}"]

    # an accepted request: no refusal record, and no secret in any record, checked before any clear
    assert initialize(mcp_client).status_code == 200
    assert refusal_records(caplog) == []
    assert not [v for v in sensitive if v in all_text(caplog)]

    # (headers, expected diagnostic line, extra values that must stay out of every record)
    cases = {
        "missing": ({}, diagnostic(401, "missing_credentials"), []),
        "wrong token": (bearer(WRONG), diagnostic(401, "invalid_token"), []),
        "non-bearer scheme": ({"Authorization": f"Basic {WRONG}"}, diagnostic(401, "invalid_credentials"),
                              [f"Basic {WRONG}"]),
        "empty bearer": ({"Authorization": "Bearer "}, diagnostic(401, "invalid_credentials"), []),
        "non-ascii bearer": ({"Authorization": b"Bearer caf\xe9"}, diagnostic(401, "invalid_credentials"),
                             ["Bearer caf"]),
        "unknown host": ({**bearer(), "Host": "evil.example"},
                         diagnostic(421, "host_not_allowed", host="'evil.example'"), []),
        "unknown origin": ({**bearer(), "Origin": "https://evil.example"},
                           diagnostic(403, "origin_not_allowed", origin="'https://evil.example'"), []),
        "host holds the token": ({**bearer(), "Host": f"x-{TOKEN}-y.example"},
                                 diagnostic(421, "host_not_allowed", host=MARK), []),
        "origin holds the token": ({**bearer(), "Origin": f"https://x-{TOKEN}-y.example"},
                                   diagnostic(403, "origin_not_allowed", origin=MARK), []),
        "host holds the wrong authorization": ({"Authorization": AUTH_WRONG, "Host": AUTH_WRONG},
                                               diagnostic(401, "invalid_token", host=MARK), []),
        "origin holds the wrong authorization": ({"Authorization": AUTH_WRONG, "Origin": AUTH_WRONG},
                                                 diagnostic(401, "invalid_token", origin=MARK), []),
        "host holds the wrong credential": ({"Authorization": AUTH_WRONG, "Host": f"{WRONG}.example"},
                                            diagnostic(401, "invalid_token", host=MARK), []),
    }
    for name, (headers, line, extra) in cases.items():
        caplog.clear()
        r = initialize(mcp_client, headers=headers)
        assert r.status_code == int(line.split("status=")[1].split()[0]), (name, r.status_code)
        records = refusal_records(caplog)
        assert [x.getMessage() for x in records] == [line], name
        leaked = [v for v in sensitive + extra if v in all_text(caplog)]
        assert not leaked, (name, leaked)

    # a refusal because no token is configured
    monkeypatch.setattr(settings, "MCP_STUB_TOKEN", None)
    caplog.clear()
    r = initialize(mcp_client, headers=bearer(WRONG))
    assert r.status_code == 401
    assert [x.getMessage() for x in refusal_records(caplog)] == [diagnostic(401, "token_not_configured")]
    assert not [v for v in sensitive if v in all_text(caplog)]


# AC11 ------------------------------------------------------------------------------------------


def test_stub_token_is_rejected_by_existing_routes(mcp_client, mcp_on):
    header = bearer()
    signed_in = initialize(mcp_client, headers=header)
    assert signed_in.status_code == 200, signed_in.text
    body = signed_in.json()
    assert "result" in body and "error" not in body
    r = mcp_client.get("/api/v1/accounts/", headers=header)
    assert r.status_code == 401


# AC12 ------------------------------------------------------------------------------------------


def test_mcp_disabled_leaves_openapi_unchanged(mcp_client, monkeypatch):
    monkeypatch.setattr(settings, "MCP_ENABLED", False)
    r = mcp_client.get("/api/v1/openapi.json")
    assert r.status_code == 200
    assert [p for p in r.json()["paths"] if p.startswith("/mcp")] == []
