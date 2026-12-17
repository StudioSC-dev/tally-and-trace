"""The MCP tools (STU-198): ``list_accounts``.

A tool never reads account data itself. It calls the app's own REST route in-process
(``httpx.ASGITransport`` with ``raise_app_exceptions=False``) carrying a JWT minted for
the signed-in user that expires after ``INNER_JWT_SECONDS``, so the route's own access
rules decide what comes back. A route that answers anything but 200, an unhandled error
in it included, becomes a tool error that names only the status: no stack trace and no
exception detail reach the caller.

Amounts are decimal strings in their currency's own number of decimals (PHP 450.1 is
``"450.10"``, JPY 450.5 is ``"451"``), rounded half up as the app's currency formatter
does (``packages/shared/src/utils/currency.ts``). The whole ``tools/call`` result, its MCP
content fields and the truncation fields included, stays under ``RESULT_LIMIT`` UTF-8
bytes: accounts are kept in the route's order until the next one would not fit, and
``truncated`` and ``omitted_count`` say what was left out.
"""
import json
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Optional

import httpx
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import CallToolResult, TextContent

from app.core.auth import create_access_token
from app.core.config import settings
from app.mcp_server import signin

RESULT_LIMIT = 20_000
# Accounts asked for per request to the accounts route (it allows up to 1000).
PAGE_SIZE = 100
INNER_JWT_SECONDS = 60
INNER_BASE_URL = "http://tally-and-trace.internal"
ACCOUNTS_PATH = f"{settings.API_V1_STR}/accounts/"
# Decimal places per currency, as CURRENCY_CONFIGS in the shared currency utils.
_PLACES = {"JPY": 0}
_DEFAULT_PLACES = 2

LIST_ACCOUNTS_DESCRIPTION = (
    "List the signed-in user's accounts as the Accounts page shows them, accounts shared "
    "with them included, newest first. Amounts are decimal strings in the account's "
    "currency (balance, credit_limit, loan_payment_amount and the minimum due rule's "
    "amounts). The answer stays under 20 KB: when accounts had to be left out, "
    "truncated is true and omitted_count says how many."
)


def places(currency: Optional[str]) -> int:
    return _PLACES.get(currency or "", _DEFAULT_PLACES)


def money(value: Any, currency: Optional[str]) -> Optional[str]:
    """A route amount (a float, or a decimal string) as a decimal string in ``currency``."""
    if value is None:
        return None
    amount = Decimal(str(value))
    quantum = Decimal(1).scaleb(-places(currency))
    rounded = amount.quantize(quantum, rounding=ROUND_HALF_UP)
    if rounded == 0:
        rounded = abs(rounded)  # never "-0.00"
    return format(rounded, "f")


def format_account(item: dict) -> dict:
    """One account record of the route, its amounts as decimal strings. Every other
    field, a null or an absent field included, is kept as the route returned it."""
    out = dict(item)
    currency = item.get("currency")
    for key in ("balance", "credit_limit", "loan_payment_amount"):
        if out.get(key) is not None:
            out[key] = money(out[key], currency)
    rule = out.get("minimum_due_rule")
    if isinstance(rule, dict):
        rule = dict(rule)
        if rule.get("annual_fee") is not None:
            rule["annual_fee"] = money(rule["annual_fee"], currency)
        if isinstance(rule.get("floor"), dict):
            rule["floor"] = {code: money(amount, code) for code, amount in rule["floor"].items()}
        out["minimum_due_rule"] = rule
    return out


def dump(payload: dict) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def accounts_result(accounts: list, total: int) -> CallToolResult:
    omitted = max(total - len(accounts), 0)
    payload = {"accounts": accounts, "total": total, "truncated": omitted > 0, "omitted_count": omitted}
    return CallToolResult(content=[TextContent(type="text", text=dump(payload))], is_error=False)


def result_bytes(result: CallToolResult) -> int:
    """The UTF-8 size of ``result`` as the JSON-RPC ``result`` of a ``tools/call`` response."""
    wire = result.model_dump(mode="json", by_alias=True, exclude_unset=True)
    return len(json.dumps(wire, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def mint_inner_jwt(principal: signin.Principal) -> str:
    """A login JWT for the token's user, good for ``INNER_JWT_SECONDS``. Never logged."""
    return create_access_token({"sub": principal.email}, timedelta(seconds=INNER_JWT_SECONDS))


async def fetch_page(client: httpx.AsyncClient, jwt: str, offset: int, limit: int) -> httpx.Response:
    return await client.get(ACCOUNTS_PATH, params={"limit": limit, "offset": offset},
                            headers={"Authorization": f"Bearer {jwt}"})


def principal_of(ctx: Context) -> signin.Principal:
    request = ctx.request_context.request
    principal = getattr(request, "scope", {}).get(signin.PRINCIPAL_KEY) if request is not None else None
    if not isinstance(principal, signin.Principal):
        raise ToolError("Not signed in.")
    return principal


def _route_failed(status: Optional[int]) -> ToolError:
    shown = f" (HTTP {status})" if status is not None else ""
    return ToolError(f"The accounts could not be read{shown}. Try again later.")


async def list_accounts(ctx: Context, app) -> CallToolResult:
    principal = principal_of(ctx)
    if "read" not in principal.scopes:
        raise ToolError("This token cannot read.")
    jwt = mint_inner_jwt(principal)
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    accounts: list = []
    total = 0
    offset = 0
    async with httpx.AsyncClient(transport=transport, base_url=INNER_BASE_URL) as client:
        while True:
            try:
                response = await fetch_page(client, jwt, offset, PAGE_SIZE)
            except httpx.HTTPError:
                raise _route_failed(None) from None
            if response.status_code != 200:
                raise _route_failed(response.status_code)
            try:
                body = response.json()
                items, total, more = list(body["items"]), int(body["total"]), bool(body["has_more"])
            except (ValueError, KeyError, TypeError):
                raise _route_failed(response.status_code) from None
            for item in items:
                candidate = accounts + [format_account(item)]
                if result_bytes(accounts_result(candidate, total)) >= RESULT_LIMIT:
                    return accounts_result(accounts, total)
                accounts = candidate
            if not more or not items:
                return accounts_result(accounts, total)
            offset += len(items)
