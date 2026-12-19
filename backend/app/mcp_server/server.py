"""The MCP server behind ``/mcp`` (STU-918, STU-198, STU-203, STU-919): the five read tools
and the three write tools. Every valid token sees all eight; a write tool refuses a token
without the ``write`` scope itself, before any route is called.

``build_mcp_server`` makes a fresh server on every call. The SDK's session manager
can be run only once per instance, and the app's lifespan runs once per process
start (many times in a test process), so each run builds its own. ``get_app``
returns the FastAPI app the tools call in-process.
"""
from typing import Annotated, Any, Callable, List, Literal, Optional

from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import CallToolResult, ToolAnnotations
from pydantic import Field, StrictBool, StrictStr, ValidationError

from app.mcp_server import read_tools, tools, write_tools

# A decimal string such as "450.10", and only a string: a JSON number is decoded to a float
# before the tool could check its digits, so it is refused. The tool checks the value.
Amount = StrictStr
RequestId = Annotated[str, Field(description="A UUID: a fresh one per new purchase, payment or bill, "
                                             "the same one on every retry of it.")]
Day = Annotated[Optional[str], Field(description="A date, YYYY-MM-DD. Defaults to today in Manila.")]


class Server(MCPServer):
    """The SDK's server, except that a write tool's arguments the SDK's validation refuses
    become a bounded tool error with a fixed message (``write_tools.invalid_arguments``). The
    SDK's own text quotes the refused values; the advertised input schemas are unchanged."""

    async def call_tool(self, name: str, arguments: dict[str, Any], context: Optional[Context] = None):
        try:
            return await super().call_tool(name, arguments, context)
        except ToolError as exc:
            if name not in write_tools.WRITE_TOOLS or not isinstance(exc.__cause__, ValidationError):
                raise
            tool = self._tool_manager.get_tool(name)
            declared = tool.parameters.get("properties", {}) if tool is not None else {}
            try:
                principal = tools.principal_of(context) if context is not None else None
            except ToolError:
                principal = None
            return write_tools.invalid_arguments(principal, exc.__cause__.errors(), declared)


def build_mcp_server(get_app: Callable) -> MCPServer:
    server = Server("tally-and-trace")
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

    writes = ToolAnnotations(readOnlyHint=False)

    async def add_transaction(
        ctx: Context,
        request_id: RequestId,
        account_id: int,
        transaction_type: Literal["debit", "credit", "transfer"],
        amount: Annotated[Amount, Field(description="A decimal string greater than 0, in the account's currency.")],
        currency: Optional[str] = None,
        description: Optional[str] = None,
        category_id: Optional[int] = None,
        transaction_date: Day = None,
        transfer_to_account_id: Annotated[Optional[int], Field(description="Transfers only.")] = None,
        allow_duplicate: bool = False,
        posted: Annotated[Optional[StrictBool], Field(
            description="true or false, never text or a number. Leave it out or null for the default.")] = None,
    ) -> CallToolResult:
        return await write_tools.add_transaction(
            ctx, get_app(), request_id, account_id, transaction_type, amount, currency, description,
            category_id, transaction_date, transfer_to_account_id, allow_duplicate, posted)

    async def pay_card(
        ctx: Context,
        request_id: RequestId,
        account_id: Annotated[int, Field(description="The credit card.")],
        from_account_id: Annotated[int, Field(description="The bank, cash or e-wallet account paying.")],
        amount: Annotated[Amount, Field(description="A decimal string greater than 0, in the paying account's currency.")],
        payment_date: Day = None,
        description: Optional[str] = None,
        received_amount: Annotated[Amount, Field(
            description="What the card receives, in its currency, when the currencies differ.")] = None,
        allow_duplicate: bool = False,
    ) -> CallToolResult:
        return await write_tools.pay_card(
            ctx, get_app(), request_id, account_id, from_account_id, amount, payment_date, description,
            received_amount, allow_duplicate)

    async def mark_bill_paid(
        ctx: Context,
        request_id: RequestId,
        entry_id: int,
        occurrence_date: Annotated[str, Field(description="The occurrence's date, YYYY-MM-DD, from upcoming_bills.")],
        amount: Annotated[Amount, Field(description="A decimal string; defaults to the bill's amount.")] = None,
        received_amount: Annotated[Amount, Field(
            description="What the destination receives, in its currency, for a transfer between currencies.")] = None,
        transaction_date: Day = None,
    ) -> CallToolResult:
        return await write_tools.mark_bill_paid(
            ctx, get_app(), request_id, entry_id, occurrence_date, amount, received_amount, transaction_date)

    for function, description in (
        (add_transaction, write_tools.ADD_TRANSACTION_DESCRIPTION),
        (pay_card, write_tools.PAY_CARD_DESCRIPTION),
        (mark_bill_paid, write_tools.MARK_BILL_PAID_DESCRIPTION),
    ):
        server.add_tool(function, name=function.__name__, description=description,
                        annotations=writes, structured_output=False)
    return server
