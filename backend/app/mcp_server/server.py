"""The MCP server behind ``/mcp`` (STU-918, STU-198, STU-203): the five read tools.

``build_mcp_server`` makes a fresh server on every call. The SDK's session manager
can be run only once per instance, and the app's lifespan runs once per process
start (many times in a test process), so each run builds its own. ``get_app``
returns the FastAPI app the tools call in-process.
"""
from typing import Callable, List, Optional

from mcp.server.mcpserver import Context, MCPServer
from mcp_types import CallToolResult, ToolAnnotations

from app.mcp_server import read_tools, tools


def build_mcp_server(get_app: Callable) -> MCPServer:
    server = MCPServer("tally-and-trace")
    read_only = ToolAnnotations(readOnlyHint=True)

    # Each tool looks the app and its implementation up on every call, so a test can wrap it.
    async def list_accounts(ctx: Context) -> CallToolResult:
        return await tools.list_accounts(ctx, get_app())

    async def get_summary(ctx: Context) -> CallToolResult:
        return await read_tools.get_summary(ctx, get_app())

    async def upcoming_bills(ctx: Context) -> CallToolResult:
        return await read_tools.upcoming_bills(ctx, get_app())

    async def search_transactions(
        ctx: Context,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        account_ids: Optional[List[int]] = None,
        category_ids: Optional[List[int]] = None,
        search: Optional[str] = None,
        is_posted: Optional[bool] = None,
        limit: int = read_tools.DEFAULT_LIMIT,
        offset: int = 0,
    ) -> CallToolResult:
        return await read_tools.search_transactions(
            ctx, get_app(), start_date, end_date, account_ids, category_ids, search, is_posted,
            limit, offset)

    async def list_categories(ctx: Context) -> CallToolResult:
        return await read_tools.list_categories(ctx, get_app())

    for function, description in (
        (list_accounts, tools.LIST_ACCOUNTS_DESCRIPTION),
        (get_summary, read_tools.GET_SUMMARY_DESCRIPTION),
        (upcoming_bills, read_tools.UPCOMING_BILLS_DESCRIPTION),
        (search_transactions, read_tools.SEARCH_TRANSACTIONS_DESCRIPTION),
        (list_categories, read_tools.LIST_CATEGORIES_DESCRIPTION),
    ):
        server.add_tool(function, name=function.__name__, description=description,
                        annotations=read_only, structured_output=False)
    return server
