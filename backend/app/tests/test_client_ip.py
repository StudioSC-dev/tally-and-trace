"""STU-923 AC13: the client-IP rule (``app.core.client_ip.client_ip``).

No database. Requests are built from raw ASGI scopes, so the socket peer and every
``X-Forwarded-For`` field are exactly what the test says. Documentation addresses only.
"""
import pytest
from starlette.requests import Request

PEER = "192.0.2.10"


def _request(*xff, peer=PEER):
    headers = [(b"x-forwarded-for", value.encode("latin-1")) for value in xff]
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/auth/login",
        "headers": headers,
        "client": (peer, 50000) if peer is not None else None,
    }
    return Request(scope)


@pytest.fixture
def hops(monkeypatch):
    from app.core.config import settings

    def set_hops(value):
        monkeypatch.setattr(settings, "CLIENT_IP_XFF_HOPS", value)

    return set_hops


def _ip(*xff, peer=PEER):
    from app.core.client_ip import client_ip

    return client_ip(_request(*xff, peer=peer))


def test_hops_zero_ignores_header(hops):
    hops(0)
    assert _ip() == (PEER, "peer")
    assert _ip("203.0.113.9") == (PEER, "peer")
    assert _ip("203.0.113.9, 198.51.100.7") == (PEER, "peer")
    # A peer that isn't an IP (Starlette's test client) is used as is; no client at all
    # gives "unknown".
    assert _ip("203.0.113.9", peer="testclient") == ("testclient", "peer")
    assert _ip(peer=None) == ("unknown", "peer")


def test_forged_prefix_ignored(hops):
    hops(1)
    assert _ip("203.0.113.9, 198.51.100.7") == ("198.51.100.7", "xff")
    assert _ip("203.0.113.9,198.51.100.7") == ("198.51.100.7", "xff")
    assert _ip(" 198.51.100.7 ") == ("198.51.100.7", "xff")


def test_repeated_header_fields(hops):
    hops(1)
    # Two fields are read in order, as if joined with a comma.
    assert _ip("203.0.113.9", "198.51.100.7") == ("198.51.100.7", "xff")
    assert _ip("203.0.113.9, 192.0.2.4", "198.51.100.23") == ("198.51.100.23", "xff")
    hops(2)
    assert _ip("203.0.113.9", "198.51.100.7") == ("203.0.113.9", "xff")


@pytest.mark.parametrize("xff", [
    (),
    ("",),
    ("not-an-ip",),
    ("198.51.100.7:443",),
    ("[2001:db8::1]",),
    ("[2001:db8::1]:443",),
    ("fe80::1%eth0",),
    ("203.0.113.9, ",),
    ("203.0.113.9,",),
    ("198.51.100.7/32",),
])
def test_missing_or_malformed_header(hops, xff):
    hops(1)
    assert _ip(*xff) == (PEER, "peer")


def test_ipv6_normalised(hops):
    hops(1)
    assert _ip("2001:0db8::0001") == ("2001:db8::1", "xff")
    assert _ip("203.0.113.9, 2001:DB8:0:0:0:0:0:1") == ("2001:db8::1", "xff")


def test_too_few_entries(hops):
    hops(2)
    assert _ip("198.51.100.7") == (PEER, "peer")
    assert _ip() == (PEER, "peer")
    hops(3)
    assert _ip("203.0.113.9", "198.51.100.7") == (PEER, "peer")
