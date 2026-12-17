"""The ASGI gate in front of the SDK's Streamable HTTP app (STU-918, STU-198).

Every request under ``/mcp`` passes these checks, in order, before the SDK sees it:

1. ``MCP_ENABLED`` (read on every request): false is a 404, whatever the headers.
2. The bearer token. One ``Authorization: Bearer <value>`` header whose value is ASCII
   ``b64token`` (RFC 6750) and has the API token's shape is looked up by its SHA-256
   hash (``signin.authenticate``, in a worker thread, with a session it closes before
   returning). No header, a malformed value, an unknown, expired or revoked token, or
   a token whose user is inactive: a 401 with ``WWW-Authenticate: Bearer`` and the same
   body every time. A failed lookup is a 503 with a fixed body and one fixed log line.
3. Host and Origin against the allowlists (DNS-rebinding protection). A request with
   no Origin header is accepted; an empty or repeated one is not. The SDK repeats these
   checks; this copy exists so that a refused Host or Origin is logged here, redacted,
   and never by the SDK.
4. The path must be exactly ``/mcp`` (no redirect to ``/mcp/``); anything below it is a 404.

Only then is ``last_used_at`` written (at most once every 10 minutes per token, in a
session of its own, closed before the SDK runs), and the request handed to the SDK with
the signed-in ``Principal`` in its scope (``signin.PRINCIPAL_KEY``), where a tool finds it.

Each refusal in 2 and 3 writes one log line with the status, reason, Host and Origin.
A Host or Origin that contains the Authorization value, the presented credential, or
anything shaped like an API token is logged as ``[redacted]``. Nothing here logs the Authorization header, a token or a hash.
"""
import contextlib
import logging
import re
from typing import Optional

import anyio.to_thread
from mcp.server.transport_security import TransportSecuritySettings
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send

from app.core.config import settings
from app.mcp_server import signin, tokens
from app.mcp_server.server import build_mcp_server

logger = logging.getLogger(__name__)

MCP_PATH = "/mcp"
# RFC 6750 section 2.1: b64token. ASCII only, so a Latin-1 decoded byte never matches.
_B64TOKEN = re.compile(r"[A-Za-z0-9\-._~+/]+=*")
REDACTED = "[redacted]"


def _not_found() -> JSONResponse:
    return JSONResponse({"detail": "Not Found"}, status_code=404)


def _unauthorized() -> JSONResponse:
    return JSONResponse(
        {"detail": "Unauthorized"}, status_code=401, headers={"WWW-Authenticate": "Bearer"}
    )


def _listed(value: Optional[str], allowed: list) -> bool:
    """Exact match, or a ``host:*`` pattern (any port), as the SDK reads its lists."""
    if not value:
        return False
    if value in allowed:
        return True
    return any(a.endswith(":*") and value.startswith(a[:-2] + ":") for a in allowed)


class McpGateway:
    def __init__(self) -> None:
        self.manager = None
        # The FastAPI app the tools call in-process; set by ``install``.
        self.app = None
        self._hosts: list = []
        self._origins: list = []

    @contextlib.asynccontextmanager
    async def run(self):
        """Start the SDK's session manager for one run of the app's lifespan."""
        hosts = settings.MCP_ALLOWED_HOSTS
        origins = settings.MCP_ALLOWED_ORIGINS
        server = build_mcp_server(lambda: self.app)
        server.streamable_http_app(
            streamable_http_path=MCP_PATH,
            json_response=True,
            stateless_http=True,
            transport_security=TransportSecuritySettings(
                enable_dns_rebinding_protection=True,
                allowed_hosts=hosts,
                allowed_origins=origins,
            ),
        )
        manager = server.session_manager
        # A run puts back what it found, so two runs of the lifespan that overlap
        # (a test holds one client open and starts another) each leave the other's
        # manager and allowlists in place when they end.
        before = (self.manager, self._hosts, self._origins)
        async with manager.run():
            self.manager, self._hosts, self._origins = manager, hosts, origins
            try:
                yield
            finally:
                self.manager, self._hosts, self._origins = before

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return
        if not settings.MCP_ENABLED:
            await _not_found()(scope, receive, send)
            return

        headers = Headers(scope=scope)
        authorization = headers.getlist("authorization")
        host = headers.get("host")
        origins = headers.getlist("origin")
        origin = ", ".join(origins) if origins else None

        try:
            principal, refusal = await self._check_token(authorization)
        except Exception:  # a driver error can carry the bound hash: log nothing of it
            logger.warning("mcp sign-in unavailable: the token lookup failed")
            await JSONResponse({"detail": "Service Unavailable"}, status_code=503)(scope, receive, send)
            return
        if refusal is None:
            refusal = self._check_host_and_origin(host, origins)
        if refusal is not None:
            status, reason, response = refusal
            self._log_refusal(status, reason, host, origin, authorization)
            await response(scope, receive, send)
            return

        if scope["path"] != MCP_PATH:
            await _not_found()(scope, receive, send)
            return
        if self.manager is None:
            await JSONResponse({"detail": "Service Unavailable"}, status_code=503)(scope, receive, send)
            return
        if principal.touch_due:
            try:
                await anyio.to_thread.run_sync(signin.record_use, principal.token_id)
            except Exception:  # the call goes on; a driver error can carry the DSN or bound values
                logger.warning("mcp last_used_at not written")
        scope[signin.PRINCIPAL_KEY] = principal
        await self.manager.handle_request(scope, receive, send)

    @staticmethod
    async def _check_token(authorization: list):
        """``(principal, None)`` when signed in, else ``(None, (status, reason, response))``."""
        if len(authorization) != 1:
            reason = "missing_credentials" if not authorization else "invalid_credentials"
            return None, (401, reason, _unauthorized())
        scheme, _, value = authorization[0].partition(" ")
        if scheme.lower() != "bearer" or not _B64TOKEN.fullmatch(value) or not tokens.well_formed(value):
            return None, (401, "invalid_credentials", _unauthorized())
        principal, reason = await anyio.to_thread.run_sync(signin.authenticate, value)
        if principal is None:
            return None, (401, reason, _unauthorized())
        return principal, None

    def _check_host_and_origin(self, host: Optional[str], origins: list):
        if not _listed(host, self._hosts):
            return 421, "host_not_allowed", JSONResponse({"detail": "Invalid Host header"}, status_code=421)
        # No Origin header at all is fine (server-to-server clients send none). A
        # header that is present must be one allowlisted value: empty or repeated is refused.
        if origins and (len(origins) != 1 or not _listed(origins[0], self._origins)):
            return 403, "origin_not_allowed", JSONResponse({"detail": "Invalid Origin header"}, status_code=403)
        return None

    @staticmethod
    def _log_refusal(status: int, reason: str, host: Optional[str], origin: Optional[str], authorization: list) -> None:
        secrets_ = [s for s in authorization if s]
        for header in authorization:
            # the remainder after the scheme, however it was separated (a space, a tab)
            parts = header.strip().split(None, 1)
            if len(parts) == 2:
                secrets_.append(parts[1].strip())

        def shown(value: Optional[str]) -> str:
            if value is None:
                return "-"
            # anything shaped like an API token, whatever the Authorization header holds
            if any(s in value for s in secrets_) or tokens.VALUE_PATTERN.search(value):
                return REDACTED
            return repr(value)

        logger.warning(
            "mcp request refused: status=%s reason=%s host=%s origin=%s",
            status, reason, shown(host), shown(origin),
        )
