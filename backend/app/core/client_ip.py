"""The client IP the auth rate limits are keyed on (STU-923).

With ``CLIENT_IP_XFF_HOPS`` at 0 the socket peer is used and ``X-Forwarded-For`` is
ignored. With a positive count, every ``X-Forwarded-For`` field is joined in order,
split on commas, and the entry that many places from the right is used, provided it is
a bare IPv4 or IPv6 address. Anything else falls back to the socket peer. The entries
to the left of the chosen one are written by the client and never read.

A positive count is only safe when every path to the app passes through a proxy that
appends the entry being read, and Uvicorn runs with ``--no-proxy-headers`` so that
``request.client`` is the socket peer (render.yaml).
"""
import ipaddress
from typing import Tuple

from starlette.requests import Request

from app.core.config import settings


def client_ip(request: Request) -> Tuple[str, str]:
    """``(ip, ip_source)``, where ``ip_source`` is ``"xff"`` or ``"peer"``."""
    peer = request.client.host if request.client else "unknown"
    hops = settings.CLIENT_IP_XFF_HOPS
    if hops <= 0:
        return peer, "peer"
    fields = request.headers.getlist("x-forwarded-for")
    entries = [entry.strip() for entry in ",".join(fields).split(",")] if fields else []
    if len(entries) < hops:
        return peer, "peer"
    entry = entries[-hops]
    if "%" in entry:  # a zone id, which ipaddress would accept
        return peer, "peer"
    try:
        address = ipaddress.ip_address(entry)
    except ValueError:
        return peer, "peer"
    return str(address), "xff"
