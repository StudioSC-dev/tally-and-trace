"""The request scheme from ``X-Forwarded-Proto`` when Uvicorn ignores proxy headers (STU-923).

With ``CLIENT_IP_XFF_HOPS`` positive, Uvicorn runs with ``--no-proxy-headers`` so that
``request.client`` stays the socket peer (render.yaml, app/core/client_ip.py). That flag
also stops Uvicorn reading ``X-Forwarded-Proto``, which leaves the scheme ``http`` behind
the TLS-terminating proxy and turns redirects such as the trailing-slash one into
``http://`` URLs. This middleware sets the scheme back exactly as Uvicorn's own
``ProxyHeadersMiddleware`` (uvicorn 0.58.0) does: every scope but ``lifespan``, the last
``X-Forwarded-Proto`` field, decoded as Latin-1 and stripped, used only if it is exactly
``http``, ``https``, ``ws`` or ``wss``, with ``http`` turned into ``ws`` for a WebSocket
handshake. It never touches ``client`` or ``X-Forwarded-For``.

With ``CLIENT_IP_XFF_HOPS`` at 0 the scope passes through untouched.
"""
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.config import settings

_SCHEMES = {"http", "https", "ws", "wss"}


class ForwardedProtoMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan" or settings.CLIENT_IP_XFF_HOPS <= 0:
            return await self.app(scope, receive, send)

        value = None
        for name, header in scope["headers"]:
            if name == b"x-forwarded-proto":
                value = header

        if value is not None:
            proto = value.decode("latin1").strip()
            if proto in _SCHEMES:
                if scope["type"] == "websocket":
                    scope["scheme"] = proto.replace("http", "ws")
                else:
                    scope["scheme"] = proto

        return await self.app(scope, receive, send)
