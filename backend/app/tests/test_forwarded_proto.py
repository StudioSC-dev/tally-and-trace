"""STU-923: the request scheme from ``X-Forwarded-Proto`` (``app.core.forwarded_proto``).

Uvicorn runs with ``--no-proxy-headers`` when ``CLIENT_IP_XFF_HOPS`` is positive, so the
app sets the scheme itself, the way Uvicorn's ``ProxyHeadersMiddleware`` would. The unit
tests run raw ASGI scopes through both and compare; the app tests check the
trailing-slash redirect and that the middleware is the outermost one. Documentation
hosts and addresses only.
"""
import asyncio
import copy

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

PEER = "192.0.2.10"


@pytest.fixture
def hops(monkeypatch):
    from app.core.config import settings

    def set_hops(value):
        monkeypatch.setattr(settings, "CLIENT_IP_XFF_HOPS", value)

    return set_hops


def _scope(*protos, scope_type="http", xff=(), peer=PEER):
    headers = [(b"host", b"api.example.test")]
    headers += [(b"x-forwarded-proto", value.encode("latin-1")) for value in protos]
    headers += [(b"x-forwarded-for", value.encode("latin-1")) for value in xff]
    return {
        "type": scope_type,
        "scheme": "ws" if scope_type == "websocket" else "http",
        "method": "GET",
        "path": "/api/v1/auth/me/",
        "headers": headers,
        "client": (peer, 50000),
        "server": ("127.0.0.1", 8000),
    }


def _seen(middleware_cls, scope, **kwargs):
    """The scope the wrapped app receives, and whether it is the caller's own dict."""
    seen = {}

    async def inner(inner_scope, _receive, _send):
        seen["scope"] = inner_scope

    async def receive():
        return {"type": "http.request"}

    async def send(_message):
        return None

    asyncio.run(middleware_cls(inner, **kwargs)(scope, receive, send))
    return seen["scope"], seen["scope"] is scope


def _ours(scope):
    from app.core.forwarded_proto import ForwardedProtoMiddleware

    return _seen(ForwardedProtoMiddleware, scope)


def _uvicorns(scope):
    # Every peer trusted: the trust decision is ours (CLIENT_IP_XFF_HOPS), only the
    # scheme rule is compared.
    return _seen(ProxyHeadersMiddleware, scope, trusted_hosts="*")


CASES = [
    (("https",), "http"),
    (("http",), "http"),
    (("wss",), "http"),
    (("ws",), "http"),
    ((" https ",), "http"),
    (("https\t",), "http"),
    (("HTTPS",), "http"),
    (("Https",), "http"),
    (("https, http",), "http"),
    (("https,https",), "http"),
    (("",), "http"),
    (("ftp",), "http"),
    (("https", "http"), "http"),
    (("http", "https"), "http"),
    (("https", "bogus"), "http"),
    (("bogus", "https"), "http"),
    ((), "http"),
    (("https",), "websocket"),
    (("http",), "websocket"),
    (("wss",), "websocket"),
    (("ws",), "websocket"),
    ((" https ",), "websocket"),
    (("HTTPS",), "websocket"),
    (("ftp",), "websocket"),
    ((), "websocket"),
]


@pytest.mark.parametrize("protos,scope_type", CASES)
def test_scheme_matches_uvicorn(hops, protos, scope_type):
    hops(1)
    ours, _ = _ours(_scope(*protos, scope_type=scope_type))
    theirs, _ = _uvicorns(_scope(*protos, scope_type=scope_type))
    assert ours["scheme"] == theirs["scheme"]


def test_scheme_rule_examples(hops):
    hops(1)
    assert _ours(_scope("https"))[0]["scheme"] == "https"
    assert _ours(_scope(" https "))[0]["scheme"] == "https"
    assert _ours(_scope("wss"))[0]["scheme"] == "wss"
    # Exact lower-case values only, one value per field, the last field wins.
    assert _ours(_scope("HTTPS"))[0]["scheme"] == "http"
    assert _ours(_scope("https, http"))[0]["scheme"] == "http"
    assert _ours(_scope("ftp"))[0]["scheme"] == "http"
    assert _ours(_scope("http", "https"))[0]["scheme"] == "https"
    assert _ours(_scope("https", "bogus"))[0]["scheme"] == "http"
    # A WebSocket handshake gets the ws form.
    assert _ours(_scope("https", scope_type="websocket"))[0]["scheme"] == "wss"
    assert _ours(_scope("http", scope_type="websocket"))[0]["scheme"] == "ws"
    assert _ours(_scope("ws", scope_type="websocket"))[0]["scheme"] == "ws"


def test_only_scheme_changes(hops):
    hops(1)
    before = _scope("https", xff=("203.0.113.9, 198.51.100.7",))
    expected = copy.deepcopy(before)
    expected["scheme"] = "https"
    seen, same_dict = _ours(before)
    theirs, theirs_same_dict = _uvicorns(_scope("https"))
    # Set on the caller's scope in place, as Uvicorn does.
    assert same_dict is theirs_same_dict is True
    assert seen == expected


def test_lifespan_passes_through(hops):
    hops(1)
    scope = {"type": "lifespan", "asgi": {"version": "3.0"}}
    seen, same_dict = _ours(scope)
    assert same_dict
    assert seen == {"type": "lifespan", "asgi": {"version": "3.0"}}


@pytest.mark.parametrize("scope_type", ["http", "websocket"])
def test_hops_zero_untouched(hops, scope_type):
    hops(0)
    before = _scope("https", scope_type=scope_type, xff=("203.0.113.9",))
    expected = copy.deepcopy(before)
    seen, same_dict = _ours(before)
    assert same_dict
    assert seen == expected


def test_hops_read_per_request(hops):
    hops(0)
    assert _ours(_scope("https"))[0]["scheme"] == "http"
    hops(2)
    assert _ours(_scope("https"))[0]["scheme"] == "https"
    hops(0)
    assert _ours(_scope("https"))[0]["scheme"] == "http"


@pytest.mark.parametrize("xff,expected", [
    (("203.0.113.9, 198.51.100.7",), ("198.51.100.7", "xff")),
    (("203.0.113.9", "198.51.100.7"), ("198.51.100.7", "xff")),
    (("203.0.113.9, not-an-ip",), (PEER, "peer")),
    ((), (PEER, "peer")),
])
def test_client_and_client_ip_unchanged(hops, xff, expected):
    from app.core.client_ip import client_ip

    hops(1)
    without = _scope("https", xff=xff)
    seen, _ = _ours(_scope("https", xff=xff))
    assert seen["client"] == (PEER, 50000)
    assert client_ip(Request(seen)) == client_ip(Request(without)) == expected


# --- The built app ------------------------------------------------------------------------

REDIRECT_PATH = "/api/v1/auth/me/"


@pytest.fixture
def client():
    from app.main import app

    return TestClient(app)


def _redirect(client, **headers):
    response = client.get(
        REDIRECT_PATH,
        headers={"Host": "api.example.test", **headers},
        follow_redirects=False,
    )
    assert response.status_code == 307
    return response.headers["location"]


def test_redirect_keeps_https(client, hops):
    hops(1)
    assert _redirect(client, **{"X-Forwarded-Proto": "https"}) == (
        "https://api.example.test/api/v1/auth/me"
    )


def test_redirect_without_header_is_http(client, hops):
    hops(1)
    assert _redirect(client).startswith("http://")


def test_redirect_ignores_invalid_value(client, hops):
    hops(1)
    assert _redirect(client, **{"X-Forwarded-Proto": "HTTPS"}) == (
        "http://api.example.test/api/v1/auth/me"
    )


def test_redirect_hops_zero_ignores_header(client, hops):
    hops(0)
    with_header = _redirect(client, **{"X-Forwarded-Proto": "https"})
    without_header = _redirect(client)
    assert with_header == without_header == "http://api.example.test/api/v1/auth/me"


def test_outermost_middleware():
    from starlette.middleware.cors import CORSMiddleware

    from app.core.forwarded_proto import ForwardedProtoMiddleware
    from app.main import app

    # The app's middleware wraps in list order, so the first entry is the outermost.
    assert app.user_middleware[0].cls is ForwardedProtoMiddleware
    assert sum(m.cls is ForwardedProtoMiddleware for m in app.user_middleware) == 1
    # In the built stack, only the framework's own layers (error page, telemetry, body
    # limit) sit outside it; CORS and every other app middleware are inside.
    app_classes = {m.cls for m in app.user_middleware}
    layer = app.build_middleware_stack()
    outside = []
    while not isinstance(layer, ForwardedProtoMiddleware):
        assert type(layer) not in app_classes
        outside.append(type(layer).__name__)
        layer = layer.app
    assert "ServerErrorMiddleware" in outside
    assert isinstance(layer.app, CORSMiddleware)
