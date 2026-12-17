"""MCP connector for Claude (STU-918, STU-198). See ``gateway.py`` for the request checks."""
from fastapi import FastAPI
from starlette.routing import Route

from app.mcp_server.gateway import MCP_PATH, McpGateway

__all__ = ["McpGateway", "install"]


def install(app: FastAPI, gateway: McpGateway) -> None:
    """Route ``/mcp`` and everything under it to the gateway.

    HTTP routes, not a Mount: a Mount redirects ``/mcp`` to ``/mcp/`` and also
    matches WebSocket handshakes, which the app answers as for any unmatched path.
    The gateway answers 404 while ``MCP_ENABLED`` is false. Its tools call ``app``'s
    own routes in-process.
    """
    gateway.app = app
    app.router.routes.append(Route(MCP_PATH, gateway))
    app.router.routes.append(Route(MCP_PATH + "/{path:path}", gateway))
