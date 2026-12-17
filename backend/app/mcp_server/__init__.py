"""MCP connector for Claude (STU-918). See ``gateway.py`` for the request checks."""
from fastapi import FastAPI
from starlette.routing import Mount, Route

from app.mcp_server.gateway import MCP_PATH, McpGateway

__all__ = ["McpGateway", "install"]


def install(app: FastAPI, gateway: McpGateway) -> None:
    """Route ``/mcp`` and everything under it to the gateway.

    A Mount alone redirects ``/mcp`` to ``/mcp/``; the exact route answers it first.
    Both go to the gateway, which answers 404 while ``MCP_ENABLED`` is false.
    """
    app.router.routes.append(Route(MCP_PATH, gateway))
    app.router.routes.append(Mount(MCP_PATH, gateway))
