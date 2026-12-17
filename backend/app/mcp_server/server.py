"""The MCP server behind ``/mcp`` (STU-918, STU-198): one tool, ``list_accounts``.

``build_mcp_server`` makes a fresh server on every call. The SDK's session manager
can be run only once per instance, and the app's lifespan runs once per process
start (many times in a test process), so each run builds its own. ``get_app``
returns the FastAPI app the tools call in-process.
"""
from typing import Callable

from mcp.server.mcpserver import Context, MCPServer
from mcp_types import CallToolResult, ToolAnnotations

from app.mcp_server import tools


def build_mcp_server(get_app: Callable) -> MCPServer:
    server = MCPServer("tally-and-trace")

    async def list_accounts(ctx: Context) -> CallToolResult:
        # Looked up on every call so a test can wrap the tool.
        return await tools.list_accounts(ctx, get_app())

    server.add_tool(
        list_accounts,
        name="list_accounts",
        description=tools.LIST_ACCOUNTS_DESCRIPTION,
        annotations=ToolAnnotations(readOnlyHint=True),
        structured_output=False,
    )
    return server
