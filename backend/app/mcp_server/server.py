"""The MCP server behind ``/mcp`` (STU-918, STU-198).

``build_mcp_server`` makes a fresh server on every call. The SDK's session manager
can be run only once per instance, and the app's lifespan runs once per process
start (many times in a test process), so each run builds its own. ``get_app``
returns the FastAPI app the tools call in-process.
"""
from typing import Callable

from mcp.server.mcpserver import MCPServer


def build_mcp_server(get_app: Callable) -> MCPServer:
    return MCPServer("tally-and-trace")
