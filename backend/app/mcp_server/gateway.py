"""The ASGI gate in front of the SDK's Streamable HTTP app (STU-918).

Every request under ``/mcp`` passes these checks, in order, before the SDK sees it:

1. ``MCP_ENABLED`` (read on every request): false is a 404, whatever the headers.
2. The bearer token against ``MCP_STUB_TOKEN`` in constant time. No match, no
   header, or an unset or empty setting: a 401 with ``WWW-Authenticate: Bearer`` and
   the same body every time.
3. Host and Origin against the allowlists (DNS-rebinding protection). A request
   with no Origin is accepted. The SDK repeats these checks; this copy exists so
   that a refused Host or Origin is logged here, redacted, and never by the SDK.
4. The path must be exactly ``/mcp`` (no redirect to ``/mcp/``); anything below it is a 404.

Each refusal in 2 and 3 writes one log line with the status, reason, Host and
Origin. A Host or Origin that contains the token or the Authorization value is
logged as ``[redacted]``. Nothing here logs the Authorization header.
"""
import contextlib
import hmac
import logging
import re
from typing import Optional

from mcp.server.transport_security import TransportSecuritySettings
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send

from app.core.config import settings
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
        self._hosts: list = []
        self._origins: list = []

    @contextlib.asynccontextmanager
    async def run(self):
        """Start the SDK's session manager for one run of the app's lifespan."""
        hosts = settings.MCP_ALLOWED_HOSTS
        origins = settings.MCP_ALLOWED_ORIGINS
        server = build_mcp_server()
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

        refusal = self._check_token(authorization)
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
        await self.manager.handle_request(scope, receive, send)

    @staticmethod
    def _check_token(authorization: list):
        configured = settings.MCP_STUB_TOKEN
        # An unset, empty or malformed token can never authenticate (fail closed).
        if not configured or not _B64TOKEN.fullmatch(configured):
            return 401, "token_not_configured", _unauthorized()
        if len(authorization) != 1:
            return 401, "missing_credentials" if not authorization else "invalid_credentials", _unauthorized()
        scheme, _, value = authorization[0].partition(" ")
        if scheme.lower() != "bearer" or not _B64TOKEN.fullmatch(value):
            return 401, "invalid_credentials", _unauthorized()
        if not hmac.compare_digest(value.encode("utf-8"), configured.encode("utf-8")):
            return 401, "invalid_token", _unauthorized()
        return None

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
        secrets_ = [s for s in (settings.MCP_STUB_TOKEN, *authorization) if s]
        for header in authorization:
            _, _, credential = header.partition(" ")
            if credential:
                secrets_.append(credential)

        def shown(value: Optional[str]) -> str:
            if value is None:
                return "-"
            if any(s in value for s in secrets_):
                return REDACTED
            return repr(value)

        logger.warning(
            "mcp request refused: status=%s reason=%s host=%s origin=%s",
            status, reason, shown(host), shown(origin),
        )
