"""The four other read tools (STU-203): ``get_summary``, ``upcoming_bills``,
``search_transactions`` and ``list_categories``.

Each tool calls its REST route in-process as the token's user, exactly as ``list_accounts``
does (``tools.py``: ``httpx.ASGITransport`` with ``raise_app_exceptions=False`` and a
60-second JWT), then trims the answer to the fields the contract names. The route's own
access rules decide what is returned; nothing here reads the database.

Amounts are decimal strings in their currency's own number of decimals (``tools.money``).
Every result, as sent, stays under ``tools.RESULT_LIMIT`` UTF-8 bytes. When the cap leaves
rows out, the result carries ``omitted``, the exact number left out, and the rows kept are
the longest prefix that fits (``upcoming_bills``: of the rows in ``BILLS_FILL_ORDER``).

A refusal or a route failure is a tool error whose text is exactly the message, with no
exception class, stack trace or path: the route's string ``detail``, or the ``msg`` of
each validation entry; ``SERVER_FAILED`` for an unhandled 500 or a transport failure.
Nothing here logs, and no error text is built from the request.
"""
from typing import Any, Callable, List, Optional

import httpx
from mcp.server.mcpserver import Context
from mcp_types import CallToolResult, TextContent

from app.core.config import settings
from app.mcp_server import tools

SNAPSHOT_PATH = f"{settings.API_V1_STR}/dashboard/snapshot"
DUE_PATH = f"{settings.API_V1_STR}/dashboard/due"
TRANSACTIONS_PATH = f"{settings.API_V1_STR}/transactions/"
CATEGORIES_PATH = f"{settings.API_V1_STR}/categories/"

SERVER_FAILED = "The server failed."
NOT_ALLOWED = "This token cannot read."
DEFAULT_LIMIT = 20
MAX_LIMIT = 50
DEFAULT_CURRENCY = "PHP"
ELLIPSIS = "…"
# The order ``upcoming_bills`` keeps rows in when the cap leaves some out: what is overdue
# and what a card owes first, then the next 30 days' payables, then the occurrences.
BILLS_FILL_ORDER = ("missed", "card_statements_due", "payables", "upcoming_occurrences")

GET_SUMMARY_DESCRIPTION = (
    "Totals of the signed-in user's money: balances (total and per currency), available "
    "cash, the monthly income, expenses and disposable income (total and per currency), "
    "today's date and the currencies in use. The top-level default_currency is the currency "
    "of the scalar totals (balances.total, available_cash, monthly_income, monthly_expenses "
    "and monthly_disposable); each by_currency row is in its own currency. Amounts are "
    "decimal strings. No account or bill rows: use list_accounts and upcoming_bills."
)
UPCOMING_BILLS_DESCRIPTION = (
    "What is due soon, from the Due card: four arrays, payables, upcoming_occurrences, "
    "card_statements_due and missed, each row with name, amount (a decimal string), "
    "currency and due_date, and entry_id and occurrence_date where the app gives them "
    "(the pair a recurring bill is marked paid with). `payables` lists projected outflows. "
    "The `amount` is the projected cash outflow for full rows. For limited rows, it is the "
    "route's displayed face amount, which can differ from the cash outflow. "
    "`card_statements_due` shows recorded statement amounts. The four arrays overlap, so "
    "their figures cannot be added together. A missed row has no amount or currency (null). "
    "The answer stays under 20 KB: when rows had to be left out, omitted says how many "
    "(missed rows are kept first, then card_statements_due, payables and "
    "upcoming_occurrences)."
)
SEARCH_TRANSACTIONS_DESCRIPTION = (
    "Search the signed-in user's transactions, newest first (date, then id), with the "
    "filters start_date, end_date, account_ids, category_ids, search (text in the "
    "description) and is_posted (false for pending ones). limit is 1 to 50 (default 20) and "
    "offset pages. Each item has id, date, description, transaction_type, amount (a decimal "
    "string), currency and is_posted, plus account_id, category_id and category_name where "
    "the user may see them. total counts every match; has_more is true while matches remain "
    "after the items returned. The answer stays under 20 KB: when rows had to be left out, "
    "omitted says how many, and the next page starts at offset plus the items returned."
)
LIST_CATEGORIES_DESCRIPTION = (
    "List the signed-in user's active categories, in the app's order: id, name, kind "
    "(income, expense or transfer) and is_expense. The answer stays under 20 KB: when "
    "categories had to be left out, omitted says how many."
)


# ---- errors -----------------------------------------------------------------------------------


def error(message: str) -> CallToolResult:
    """A tool error whose text is exactly ``message``. Only when the whole result would not fit
    the byte budget is the message shortened, at a character boundary, and ended with ``…``."""

    def result(text: str) -> CallToolResult:
        return CallToolResult(content=[TextContent(type="text", text=text)], is_error=True)

    if tools.result_bytes(result(message)) < tools.RESULT_LIMIT:
        return result(message)
    low, high, best = 0, len(message), 0
    while low <= high:
        mid = (low + high) // 2
        if tools.result_bytes(result(message[:mid] + ELLIPSIS)) < tools.RESULT_LIMIT:
            best, low = mid, mid + 1
        else:
            high = mid - 1
    return result(message[:best] + ELLIPSIS)


def route_error(response: httpx.Response) -> CallToolResult:
    """The tool error for a route answer that is not 200."""
    status = response.status_code
    if status >= 500:
        return error(SERVER_FAILED)
    try:
        detail = response.json().get("detail")
    except (ValueError, AttributeError):
        detail = None
    if isinstance(detail, str) and detail:
        return error(detail)
    if isinstance(detail, list):
        messages = [d["msg"] for d in detail
                    if isinstance(d, dict) and isinstance(d.get("msg"), str) and d["msg"]]
        if messages:
            return error("; ".join(messages))
    return error(f"The request failed (HTTP {status}).")


# ---- the in-process call ----------------------------------------------------------------------


async def fetch(client: httpx.AsyncClient, jwt: str, path: str, params: Any) -> httpx.Response:
    """The one in-process HTTP call to a route (a test stubs this boundary)."""
    return await client.get(path, params=params, headers={"Authorization": f"Bearer {jwt}"})


async def read_route(ctx: Context, app, path: str, params: Any = None):
    """``(body, None)`` for a 200 answer, else ``(None, tool error)``."""
    principal = tools.principal_of(ctx)
    jwt = tools.mint_inner_jwt(principal)
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    try:
        async with httpx.AsyncClient(transport=transport, base_url=tools.INNER_BASE_URL) as client:
            response = await fetch(client, jwt, path, params)
    except httpx.HTTPError:
        return None, error(SERVER_FAILED)
    if response.status_code != 200:
        return None, route_error(response)
    try:
        return response.json(), None
    except ValueError:
        return None, error(SERVER_FAILED)


def refused(ctx: Context) -> Optional[CallToolResult]:
    """The tool error for a token without the ``read`` scope; checked before any route call."""
    if "read" not in tools.principal_of(ctx).scopes:
        return error(NOT_ALLOWED)
    return None


def ok(payload: dict) -> CallToolResult:
    return CallToolResult(content=[TextContent(type="text", text=tools.dump(payload))], is_error=False)


# ---- the byte cap -----------------------------------------------------------------------------


def with_omitted(payload: dict, omitted: int) -> dict:
    return {**payload, "omitted": omitted} if omitted > 0 else payload


def fits(payload: dict) -> bool:
    return tools.result_bytes(ok(payload)) < tools.RESULT_LIMIT


def longest_prefix(count: int, build: Callable[[int], dict]) -> int:
    """The most rows (``0`` to ``count``) whose ``build(kept)`` payload fits, or ``-1``
    when not even none does. Size grows with every row kept, so this is a binary search."""
    if fits(build(count)):
        return count
    low, high, best = 0, count - 1, -1
    while low <= high:
        mid = (low + high) // 2
        if fits(build(mid)):
            best, low = mid, mid + 1
        else:
            high = mid - 1
    return best


def capped_list(rows: list, build: Callable[[list, int], dict]) -> dict:
    """``build(kept rows, omitted)`` for the longest prefix of ``rows`` that fits."""
    kept = max(longest_prefix(len(rows), lambda k: build(rows[:k], len(rows) - k)), 0)
    return build(rows[:kept], len(rows) - kept)


# ---- get_summary ------------------------------------------------------------------------------


def project_summary(body: dict) -> dict:
    balances = body["balances"]
    summary = body["monthly_summary"]
    rows = balances["by_currency"]
    # The snapshot lists the user's default currency first, always (``ordered_currencies``
    # keeps the default), so the first row names it; PHP is the snapshot's own fallback.
    default = rows[0]["currency"] if rows and rows[0].get("currency") else DEFAULT_CURRENCY
    return {
        "default_currency": default,
        "balances": {
            "total": tools.money(balances["total"], default),
            "by_currency": [
                {"currency": r["currency"], "total": tools.money(r["total"], r["currency"]),
                 "available_cash": tools.money(r["available_cash"], r["currency"])}
                for r in rows
            ],
        },
        "available_cash": tools.money(body["available_cash"], default),
        "monthly_summary": {
            "monthly_income": tools.money(summary["monthly_income"], default),
            "monthly_expenses": tools.money(summary["monthly_expenses"], default),
            "monthly_disposable": tools.money(summary["monthly_disposable"], default),
            "by_currency": [
                {"currency": r["currency"],
                 **{key: tools.money(r[key], r["currency"])
                    for key in ("monthly_income", "monthly_expenses", "moved_in", "moved_out",
                                "monthly_disposable")}}
                for r in summary["by_currency"]
            ],
        },
        "today": body["today"],
        "currencies": list(body["currencies"]),
    }


async def get_summary(ctx: Context, app) -> CallToolResult:
    if (denied := refused(ctx)) is not None:
        return denied
    body, failed = await read_route(ctx, app, SNAPSHOT_PATH)
    if failed is not None:
        return failed
    try:
        return ok(project_summary(body))
    except (KeyError, TypeError, ValueError, ArithmeticError, AttributeError, IndexError):
        return error(SERVER_FAILED)


# ---- upcoming_bills ---------------------------------------------------------------------------


def _bill(name, amount, currency, due_date, entry_id=None, occurrence_date=None, *, ids=False) -> dict:
    row = {"name": name, "amount": tools.money(amount, currency), "currency": currency,
           "due_date": due_date}
    if ids:
        row["entry_id"] = entry_id
        row["occurrence_date"] = occurrence_date
    return row


def project_occurrence(row: dict) -> dict:
    return _bill(row["name"], row["amount"], row["currency"], row["effective_date"],
                 row["entry_id"], row["occurrence_date"], ids=True)


def project_payable(row: dict) -> dict:
    if row.get("view") == "limited":
        # The route withholds a limited row's recurring identifiers; so do we.
        return _bill(row["display_name"], row["face_amount"], row["currency"], row["date"])
    if row.get("source") == "budget_entry":
        return _bill(row["name"], row["amount"], row["currency"], row["due_date"],
                     row["source_id"], row["occurrence_date"], ids=True)
    return _bill(row["name"], row["amount"], row["currency"], row["due_date"])


def project_statement(row: dict) -> dict:
    return _bill(row["name"], row["clear_through"], row["currency"], row["due_date"])


def project_missed(row: dict) -> dict:
    return {"name": row["name"], "amount": None, "currency": None, "due_date": row["oldest_effective"],
            "entry_id": row["entry_id"], "occurrence_date": row["oldest"]}


def project_bills(body: dict) -> dict:
    return {
        "payables": [project_payable(r) for r in body["payables"]],
        "upcoming_occurrences": [project_occurrence(r) for r in body["upcoming_occurrences"]["items"]],
        "card_statements_due": [project_statement(r) for r in body["card_statements_due"]],
        "missed": [project_missed(r) for r in body["missed"]],
    }


def cap_bills(projected: dict) -> dict:
    """``projected`` cut to the longest prefix of its rows, taken in ``BILLS_FILL_ORDER``,
    that fits; ``omitted`` counts the rest."""
    order = [(name, i) for name in BILLS_FILL_ORDER for i in range(len(projected[name]))]

    def build(kept: int, omitted: int) -> dict:
        arrays = {name: [] for name in projected}
        for name, i in order[:kept]:
            arrays[name].append(projected[name][i])
        return with_omitted({name: arrays[name] for name in projected}, omitted)

    kept = max(longest_prefix(len(order), lambda k: build(k, len(order) - k)), 0)
    return build(kept, len(order) - kept)


async def upcoming_bills(ctx: Context, app) -> CallToolResult:
    if (denied := refused(ctx)) is not None:
        return denied
    body, failed = await read_route(ctx, app, DUE_PATH)
    if failed is not None:
        return failed
    try:
        projected = project_bills(body)
    except (KeyError, TypeError, ValueError, ArithmeticError, AttributeError):
        return error(SERVER_FAILED)
    return ok(cap_bills(projected))


# ---- search_transactions ----------------------------------------------------------------------


def project_transaction(row: dict) -> dict:
    """One route row (``full``, ``shared_full`` or ``limited``) as the tool shows it. A field
    the view lacks is left out."""
    limited = row.get("view") == "limited"
    currency = row["currency"]
    out = {
        "id": row["id"],
        "date": row["date"] if limited else row["transaction_date"],
        "description": row["display_description"] if limited else row["description"],
        "transaction_type": row["transaction_type"],
        "amount": tools.money(row["amount"], currency),
        "currency": currency,
        "is_posted": row["is_posted"],
    }
    for key in ("account_id", "category_id", "category_name"):
        if key in row:
            out[key] = row[key]
    return out


def transactions_payload(items: list, total: int, offset: int, omitted: int) -> dict:
    return with_omitted({"items": items, "total": total, "has_more": offset + len(items) < total}, omitted)


def shortened_first(items: list, total: int, offset: int) -> Optional[dict]:
    """The payload when the first row cannot fit by itself: only its description is cut, at a
    character boundary, to the longest prefix (and ``…``) that fits. ``None`` when no cut fits."""
    first = items[0]
    description = first["description"]
    if not description:
        return None

    def build(length: int) -> dict:
        row = {**first, "description": description[:length] + ELLIPSIS}
        return transactions_payload([row], total, offset, len(items) - 1)

    best = longest_prefix_length(len(description), build)
    return build(best) if best >= 1 else None


def longest_prefix_length(count: int, build: Callable[[int], dict]) -> int:
    low, high, best = 1, count, 0
    while low <= high:
        mid = (low + high) // 2
        if fits(build(mid)):
            best, low = mid, mid + 1
        else:
            high = mid - 1
    return best


def cap_transactions(items: list, total: int, offset: int) -> dict:
    kept = longest_prefix(len(items), lambda k: transactions_payload(items[:k], total, offset, len(items) - k))
    if kept == 0 and items:
        cut = shortened_first(items, total, offset)
        if cut is not None:
            return cut
    kept = max(kept, 0)
    return transactions_payload(items[:kept], total, offset, len(items) - kept)


def search_params(start_date, end_date, account_ids, category_ids, search, is_posted, limit, offset) -> list:
    params: List[tuple] = [("limit", limit), ("offset", offset)]
    if start_date is not None:
        params.append(("start_date", start_date))
    if end_date is not None:
        params.append(("end_date", end_date))
    params += [("account_ids", i) for i in account_ids or []]
    params += [("category_ids", i) for i in category_ids or []]
    if search is not None:
        params.append(("search", search))
    if is_posted is not None:
        params.append(("is_posted", "true" if is_posted else "false"))
    return params


async def search_transactions(ctx: Context, app, start_date: Optional[str] = None,
                              end_date: Optional[str] = None, account_ids: Optional[List[int]] = None,
                              category_ids: Optional[List[int]] = None, search: Optional[str] = None,
                              is_posted: Optional[bool] = None, limit: int = DEFAULT_LIMIT,
                              offset: int = 0) -> CallToolResult:
    if (denied := refused(ctx)) is not None:
        return denied
    if not MAX_LIMIT >= limit >= 1:
        return error(f"limit must be from 1 to {MAX_LIMIT}.")
    if offset < 0:
        return error("offset must be 0 or more.")
    params = search_params(start_date, end_date, account_ids, category_ids, search, is_posted, limit, offset)
    body, failed = await read_route(ctx, app, TRANSACTIONS_PATH, params)
    if failed is not None:
        return failed
    try:
        items = [project_transaction(r) for r in body["items"]]
        total = int(body["total"])
    except (KeyError, TypeError, ValueError, ArithmeticError, AttributeError):
        return error(SERVER_FAILED)
    return ok(cap_transactions(items, total, offset))


# ---- list_categories --------------------------------------------------------------------------


def project_category(row: dict) -> dict:
    return {"id": row["id"], "name": row["name"], "kind": row["kind"], "is_expense": row["is_expense"]}


async def list_categories(ctx: Context, app) -> CallToolResult:
    if (denied := refused(ctx)) is not None:
        return denied
    body, failed = await read_route(ctx, app, CATEGORIES_PATH, [("is_active", "true")])
    if failed is not None:
        return failed
    try:
        rows = [project_category(r) for r in body]
    except (KeyError, TypeError, ValueError, AttributeError):
        return error(SERVER_FAILED)
    return ok(capped_list(rows, lambda kept, omitted: with_omitted({"items": kept}, omitted)))
