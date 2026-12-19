"""The three write tools (STU-919): ``add_transaction``, ``pay_card`` and ``mark_bill_paid``.

A write tool never inserts or updates a business row itself. It calls the app's own route
in-process as the token's user, exactly as the read tools do (``tools.py``: ``httpx.ASGITransport``
with ``raise_app_exceptions=False`` and a 60-second JWT), so the routes' access rules, money
logic, row locks and idempotency decide every write. ``request_id`` is sent on as the route's
``Idempotency-Key``.

Each call, in this order:

1. The scope check: a token without ``write`` is refused before anything else runs.
2. The arguments are checked and the route body is built the same way every time: an omitted
   date is Manila's today (``manila_today``), so the same arguments give the same body.
3. ``add_transaction`` and ``pay_card`` only, for a ``request_id`` that is not a stored key:
   - the replay check: one read-only ``SELECT`` of ``idempotency_keys`` by its primary key, in
     a session of its own closed before any route call (``stored_key``). A stored key goes
     straight to the route, which decides the replay;
   - the access check, with the route's own helpers and messages (``require_account``;
     ``_check_payment`` in ``routers/cards.py``), read only, in a session of its own. For an
     ``add_transaction`` transfer, a card or loan destination is then refused;
   - ``add_transaction`` only, for every request id (a replay too: the value is worked out again
     from the account as it is now, and the route compares the resulting body with the stored
     request, so a changed effective value is refused as a different request): when ``posted`` is not given (or null) and the type is ``debit``, the account's type
     is read through the accounts route as the caller (``account_kind``). A debit on a
     ``credit`` account is then sent with ``is_posted`` false; a refused read is the route's
     message, an unusable answer or a failed read is ``ACCOUNT_UNREAD``, and nothing is sent;
   - unless ``allow_duplicate``, the duplicate check: the caller's rows through
     ``GET /transactions/`` for the Manila day, every page, ``full`` and ``shared_full`` rows
     only. A row on the same account with an equal amount (at its currency's precision), on the
     same Manila day and created in the last 10 minutes answers ``possible_duplicate`` and posts
     nothing, unless a second key check (the same read, in a new session, after the lookup)
     finds the key stored meanwhile: then the route replays the first answer. A failed lookup
     is a tool error, and nothing is posted.
4. The route call. A 2xx answer is the recorded row; anything else is a tool error with the
   route's message (``read_tools.route_error``), ``The server failed.`` for a 5xx.

Amounts come back as decimal strings in their currency's places (``tools.money``), and every
result stays under ``tools.RESULT_LIMIT`` UTF-8 bytes: a description too long for it is cut and
the answer carries ``truncated``. Nothing here logs, and no error text is built from the request.
"""
import contextlib
import math
import re
import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import Any, Callable, Optional

import anyio.to_thread
import httpx
from fastapi import HTTPException
from mcp.server.mcpserver import Context
from mcp_types import CallToolResult
from sqlalchemy import select

from app.core.config import settings
from app.core.database import SessionLocal
from app.core.time import manila_day, manila_today, utc_now
from app.mcp_server import read_tools, signin, tools
from app.models.account import Account, AccountType
from app.models.idempotency_key import IdempotencyKey
from app.models.transaction import TransactionType
from app.models.user import CurrencyType, User

TRANSACTIONS_PATH = f"{settings.API_V1_STR}/transactions/"
ACCOUNTS_PATH = f"{settings.API_V1_STR}/accounts/"
CARDS_PATH = f"{settings.API_V1_STR}/cards/"
ENTRIES_PATH = f"{settings.API_V1_STR}/budget-entries/"

# Rows asked for per page of the duplicate lookup (the route allows up to 1000).
LOOKUP_PAGE = 1000
DUPLICATE_WINDOW = timedelta(minutes=10)
FULL_VIEWS = ("full", "shared_full")
KNOWN_VIEWS = FULL_VIEWS + ("limited",)

NOT_ALLOWED = "This token cannot write."
CARD_REFUSED = "A transfer into a credit card can't be recorded here: use pay_card to pay a card."
LOAN_REFUSED = "Loan payments are not available from Claude."
# The route's answer to a stored key sent with another body (``core/idempotency.py``).
KEY_REUSED = "This Idempotency-Key was already used for a different request"
# Added after the route's message when the route refuses a stored key sent with another body.
RETRY_ADVICE = (
    "Nothing was recorded. If this retries an earlier call, send the same request_id with that "
    "call's arguments and give its date explicitly; do not switch to a new request_id for the "
    "same purchase.")
OTHER_INPUT = f"{KEY_REUSED}. {RETRY_ADVICE}"
LOOKUP_FAILED = ("The duplicate check could not read recent transactions, so nothing was "
                 "recorded. Try again.")
# The card default needed the account's type and could not read it (nothing was sent).
ACCOUNT_UNREAD = ("The account could not be read, so nothing was recorded. Try again, or say whether "
                  "the purchase has posted by giving posted true or false.")
UNREADABLE = ("The request was sent, but its answer could not be read. Call again with the "
              "same request_id and arguments to see what was recorded.")
DUPLICATE = (
    "A transaction on the same account with the same amount and Manila date was created in the "
    "last 10 minutes, so nothing was recorded. If this really is another one, ask the user, then "
    "call again with allow_duplicate true.")
CHARGE_NOTE = ("This bill is charged to a credit card, so a charge was recorded on the card. "
               "The card was not paid.")
UNCONFIRMED_NOTE = ("Could not confirm whether this bill is charged to a credit card. If it is, a "
                    "charge was recorded on the card and the card was not paid.")
RECEIVED_UNREAD = ("The currency of received_amount could not be read, so it is shown as the "
                   "server returned it.")
# The SDK refused the arguments (a wrong JSON type, an invalid choice, a missing or null
# required argument): the argument names only, never the values.
ARGS_INVALID = "These arguments are missing or not valid: {}."
ARGS_INVALID_ANY = "The arguments are missing or not valid."
WRITE_TOOLS = ("add_transaction", "pay_card", "mark_bill_paid")

FRESH_ID = "Use a fresh request_id (a new UUID) for each new purchase, payment or bill."
RETRY = "When you retry, send the same request_id with the same arguments and give the date explicitly."
RACE = "The duplicate check is a warning, not a lock: two simultaneous calls can both pass it."
CARD_BILL = "A bill charged to a credit card records a charge on that card; it does not pay the card."

ADD_TRANSACTION_DESCRIPTION = (
    "Record one transaction on one of the user's accounts: a debit (money out), a credit (money "
    "in) or a transfer to another of their accounts (transfer_to_account_id, transfers only). "
    "amount is a decimal string greater than 0, such as \"450.10\", in the account's currency. "
    "transaction_date (YYYY-MM-DD) defaults to today in Manila. A transfer into a credit card is "
    "refused (use pay_card), and loan payments are not available from Claude. "
    f"{FRESH_ID} {RETRY} The date here is transaction_date. "
    "Before recording under a new request_id, the tool looks for a transaction on the same "
    "account with the same amount and Manila date created in the last 10 minutes; if it finds "
    "one it records nothing and answers status possible_duplicate with that row. Ask the user, "
    f"then call again with allow_duplicate true to record it anyway. {RACE} "
    "posted (true or false, optional) says whether the transaction has posted: posted true "
    "records the transaction as posted, so it changes the account balance; posted false records "
    "it as not posted, so it leaves the account balance alone. Leave posted out (or null) and a "
    "debit on a credit card is recorded as not posted, because a card purchase often has not "
    "posted yet; everything else is recorded as posted. Give the same posted on a retry. "
    "The answer is the recorded row, its amounts decimal strings with their currency, and its "
    "is_posted says which was recorded."
)
PAY_CARD_DESCRIPTION = (
    "Pay a credit card (account_id) from one of the user's bank, cash or e-wallet accounts "
    "(from_account_id): one transfer into the card. amount is what leaves the paying account, a "
    "decimal string greater than 0 in its currency; received_amount is what the card receives in "
    "its own currency, needed only when the two currencies differ. payment_date (YYYY-MM-DD) "
    "defaults to today in Manila; a later date records a planned payment. "
    f"{FRESH_ID} {RETRY} The date here is payment_date. "
    "Before recording under a new request_id, the tool looks for a payment into the same card "
    "with the same amount and Manila date created in the last 10 minutes; if it finds one it "
    "records nothing and answers status possible_duplicate with that row. Ask the user, then "
    f"call again with allow_duplicate true to record it anyway. {RACE} "
    "The answer is the recorded row, its amounts decimal strings with their currency."
)
MARK_BILL_PAID_DESCRIPTION = (
    "Mark one occurrence of a recurring bill paid: entry_id and occurrence_date (YYYY-MM-DD) "
    "come from upcoming_bills. occurrence_date is required, so a retry can never pay the next "
    "occurrence, and one occurrence is recorded only once. amount (defaults to the bill's "
    "amount) and received_amount (for a transfer between currencies) are decimal strings; "
    f"transaction_date (YYYY-MM-DD) defaults to today in Manila. {CARD_BILL} There are no "
    f"pay-from, charged-only or no-advance options. {FRESH_ID} {RETRY} The date here is "
    "transaction_date. The answer is the recorded row with the occurrence recorded and its "
    "outcome."
)

_UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")
# At most 13 digits before the point and 2 after it: the routes' Numeric(15, 2), so every
# accepted value converts exactly.
_DECIMAL = re.compile(r"\d{1,13}(\.\d{1,2})?")
CENT = Decimal("0.01")


class Invalid(Exception):
    """An argument the tool refuses; ``message`` names the argument, never its value."""

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


# ---- arguments --------------------------------------------------------------------------------


def parse_request_id(value: Any) -> uuid.UUID:
    if not isinstance(value, str) or not _UUID.fullmatch(value):
        raise Invalid("request_id must be a UUID, such as 3f2b8c1e-5d4a-4c7b-9e21-0a6d5f3c8b47.")
    return uuid.UUID(value)


def parse_day(value: Any, field: str) -> Optional[date]:
    """A ``YYYY-MM-DD`` date, or None when omitted."""
    if value is None:
        return None
    try:
        if isinstance(value, str) and _DAY.fullmatch(value):
            return date.fromisoformat(value)
    except ValueError:
        pass
    raise Invalid(f"{field} must be a date written YYYY-MM-DD.")


def parse_amount(value: Any, field: str) -> Optional[Decimal]:
    """A decimal greater than 0 with at most 13 digits before the point and 2 after it, from a
    decimal string (never a JSON number), in cents (so "100", "100.0" and "100.00" are one value);
    None when omitted. Checked before any database read or route call."""
    if value is None:
        return None
    # A decimal string only: a JSON number has lost its digits by now.
    text = value.strip() if isinstance(value, str) else ""
    if not _DECIMAL.fullmatch(text) or Decimal(text) <= 0:
        raise Invalid(f"{field} must be a decimal number greater than 0 with at most 13 digits "
                      "before the point and 2 after it, such as \"450.10\".")
    return Decimal(text).quantize(CENT)


def wire_amount(value: Decimal) -> float:
    """An amount for a route body. A value of at most 15 significant digits round-trips through
    a float exactly, and equal values give equal JSON."""
    return float(value)


def midnight(day: date) -> str:
    """A day as the routes store it: midnight, naive."""
    return datetime.combine(day, time()).isoformat()


# ---- the read-only database lookups -----------------------------------------------------------


def stored_key(user_id: int, key: uuid.UUID) -> bool:
    """Whether ``key`` is a stored ``Idempotency-Key`` of the user: one ``SELECT`` by primary key,
    read only, in a session of its own that is closed before returning. Only a committed key is
    seen (the route stores it in the commit that records the write)."""
    db = SessionLocal()
    try:
        found = db.execute(select(IdempotencyKey.key).where(
            IdempotencyKey.user_id == user_id, IdempotencyKey.key == key)).first()
        db.rollback()
        return found is not None
    finally:
        db.close()


def add_access(user_id: int, account_id: int, transfer_to: Optional[int]) -> Optional[str]:
    """The transactions route's account checks, with its helper and messages (all 404s), then
    for a transfer the refusal of a card or loan destination. None when the call may go on."""
    from app.core.access import require_account

    db = SessionLocal()
    try:
        user = db.get(User, user_id)
        try:
            if transfer_to is None:
                require_account(db, user, account_id, "Account not found")
                return None
            require_account(db, user, account_id, "Source account not found")
            destination = require_account(db, user, transfer_to, "Destination account not found")
        except HTTPException as exc:
            return str(exc.detail)
        if destination.account_type == AccountType.CREDIT:
            return CARD_REFUSED
        if destination.account_type == AccountType.LOAN:
            return LOAN_REFUSED
        return None
    finally:
        db.rollback()
        db.close()


def payment_access(user_id: int, card_id: int, payer_id: int) -> Optional[str]:
    """The card payments route's checks (``_check_payment``, before its locks), with its
    statuses and messages. None when the call may go on."""
    from app.routers.cards import _check_payment

    db = SessionLocal()
    try:
        user = db.get(User, user_id)
        card = db.query(Account).filter(Account.id == card_id).first()
        payer = db.query(Account).filter(Account.id == payer_id).first()
        try:
            _check_payment(user, card, payer)
        except HTTPException as exc:
            return str(exc.detail)
        return None
    finally:
        db.rollback()
        db.close()


# ---- the in-process calls ---------------------------------------------------------------------


async def post_route(client: httpx.AsyncClient, jwt: str, path: str, body: dict, key: str) -> httpx.Response:
    """The one write: the route request, keyed (a test stubs this boundary)."""
    return await client.post(path, json=body,
                             headers={"Authorization": f"Bearer {jwt}", "Idempotency-Key": key})


async def list_page(client: httpx.AsyncClient, jwt: str, params: list) -> httpx.Response:
    """One page of ``GET /transactions/`` for the duplicate lookup (a test stubs this boundary)."""
    return await client.get(TRANSACTIONS_PATH, params=params, headers={"Authorization": f"Bearer {jwt}"})


@dataclass
class Inner:
    client: httpx.AsyncClient
    jwt: str
    principal: signin.Principal


@contextlib.asynccontextmanager
async def inner_client(app, principal: signin.Principal):
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url=tools.INNER_BASE_URL) as client:
        yield Inner(client, tools.mint_inner_jwt(principal), principal)


async def key_is_stored(principal: signin.Principal, key: uuid.UUID) -> bool:
    return await anyio.to_thread.run_sync(stored_key, principal.user_id, key)


async def account_of(inner: Inner, account_id: Any) -> Optional[dict]:
    """The account as the accounts route shows it to the caller, or None."""
    if not isinstance(account_id, int):
        return None
    try:
        response = await read_tools.fetch(inner.client, inner.jwt, f"{ACCOUNTS_PATH}{account_id}", None)
        return response.json() if response.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        return None


async def account_kind(inner: Inner, account_id: int) -> tuple:
    """``(account_type, None)`` as the accounts route shows the account to the caller, or
    ``(None, tool error)``: the route's own refusal when it answers anything but 2xx, and the
    ``ACCOUNT_UNREAD`` error when the read fails or the answer has no usable type."""
    try:
        response = await read_tools.fetch(inner.client, inner.jwt, f"{ACCOUNTS_PATH}{account_id}", None)
    except Exception:  # nothing of the failure is shown
        return None, read_tools.error(ACCOUNT_UNREAD)
    if not 200 <= response.status_code < 300:
        return None, read_tools.route_error(response)
    try:
        kind = response.json().get("account_type")
    except (ValueError, AttributeError):
        kind = None
    if not isinstance(kind, str) or kind not in {known.value for known in AccountType}:
        return None, read_tools.error(ACCOUNT_UNREAD)
    return kind, None


# ---- answers ----------------------------------------------------------------------------------


def project(row: dict, received_currency: Optional[str]) -> dict:
    """One route row as the write tools show it, its amounts decimal strings in their currency
    (``received_amount`` in the destination's, ``received_currency``). The row carries its own
    currency; when the destination's could not be read (``received_currency`` None),
    ``received_amount`` is the route's figure unchanged, as a string."""
    currency = row["currency"]
    if row.get("view") == "limited":
        return {"id": row["id"], "view": "limited", "date": row["date"],
                "description": row.get("display_description"),
                "transaction_type": row["transaction_type"],
                "amount": tools.money(row["amount"], currency), "currency": currency,
                "is_posted": row["is_posted"]}
    received = row.get("received_amount")
    out = {
        "id": row["id"], "view": row["view"], "transaction_date": row["transaction_date"],
        "description": row.get("description"), "transaction_type": row["transaction_type"],
        "amount": tools.money(row["amount"], currency), "currency": currency,
        "is_posted": row["is_posted"], "account_id": row.get("account_id"),
        "transfer_from_account_id": row.get("transfer_from_account_id"),
        "transfer_to_account_id": row.get("transfer_to_account_id"),
        "transfer_fee": tools.money(row.get("transfer_fee"), currency),
        "received_amount": (None if received is None else str(received) if received_currency is None
                            else tools.money(received, received_currency)),
        "received_currency": received_currency if received is not None else None,
        "loan_payment_kind": row.get("loan_payment_kind"), "created_at": row.get("created_at"),
    }
    if row["view"] == "full":
        out["category_id"] = row.get("category_id")
    else:
        out["category_name"] = row.get("category_name")
    return out


async def projected(inner: Inner, row: dict) -> tuple:
    """``(project(row), notes)``. The row does not carry the destination's currency, so it is
    read for a transfer's ``received_amount``; when that read fails, the figure is shown as the
    route returned it, its currency null, and a note says so."""
    received_currency, notes = None, []
    if row.get("view") != "limited" and row.get("received_amount") is not None:
        destination = await account_of(inner, row.get("transfer_to_account_id"))
        received_currency = destination.get("currency") if destination else None
        if not isinstance(received_currency, str):
            received_currency = None
            notes.append(RECEIVED_UNREAD)
    return project(row, received_currency), notes


def bounded(payload: dict) -> CallToolResult:
    """``payload`` as a result under the byte budget: when it does not fit, the transaction's
    description is cut, at a character boundary, to the longest prefix (and ``…``) that fits,
    and ``truncated`` is true."""
    if read_tools.fits(payload):
        return read_tools.ok(payload)
    txn = payload["transaction"]
    description = txn.get("description") or ""

    def build(length: Optional[int]) -> dict:
        cut = None if length is None else description[:length] + read_tools.ELLIPSIS
        return {**payload, "transaction": {**txn, "description": cut}, "truncated": True}

    best = read_tools.longest_prefix_length(len(description), build)
    return read_tools.ok(build(best if best >= 1 else None))


def route_failed(response: httpx.Response) -> CallToolResult:
    """The tool error for a route answer that is not 2xx: the route's message, with the retry
    advice when the route refused a stored key sent with another body."""
    try:
        detail = response.json().get("detail")
    except (ValueError, AttributeError):
        detail = None
    if response.status_code == 422 and detail == KEY_REUSED:
        return read_tools.error(f"{detail}. {RETRY_ADVICE}")
    return read_tools.route_error(response)


async def write(inner: Inner, path: str, body: dict, key: uuid.UUID, *, bill: bool = False) -> CallToolResult:
    """The route call, and its answer as the tool's."""
    try:
        response = await post_route(inner.client, inner.jwt, path, body, str(key))
    except httpx.HTTPError:
        return read_tools.error(read_tools.SERVER_FAILED)
    if not 200 <= response.status_code < 300:
        return route_failed(response)
    try:
        row = response.json()
        shown, notes = await projected(inner, row)
        payload: dict = {"status": "recorded", "transaction": shown}
        if bill:
            payload["outcome"] = response.headers.get("X-Occurrence-Outcome")
            payload["occurrence_date"] = response.headers.get("X-Occurrence-Recorded")
            # The row does not say whether its account is a card: read it. A debit on a card
            # is a charge; when the read fails, the answer says the kind is unconfirmed.
            if row.get("view") != "limited" and row.get("transaction_type") == "debit":
                account = await account_of(inner, row.get("account_id"))
                kind = account.get("account_type") if account is not None else None
                if not isinstance(kind, str):
                    payload["recorded_as"] = "unconfirmed"
                    notes.append(UNCONFIRMED_NOTE)
                elif kind == AccountType.CREDIT.value:
                    payload["recorded_as"] = "card_charge"
                    notes.append(CHARGE_NOTE)
        if notes:
            payload["notes"] = notes
    except (ValueError, KeyError, TypeError, ArithmeticError, AttributeError):
        return read_tools.error(UNREADABLE)
    return bounded(payload)


# ---- the duplicate check ----------------------------------------------------------------------


class Unreadable(Exception):
    """A lookup row the matcher cannot judge: the whole lookup fails."""


def _integer(value: Any) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise Unreadable()
    return value


def _text(value: Any) -> str:
    if not isinstance(value, str):
        raise Unreadable()
    return value


def _stamp(value: Any) -> datetime:
    """A route timestamp as an aware UTC instant (a naive one is UTC, as stored)."""
    stamp = datetime.fromisoformat(_text(value))
    return stamp if stamp.tzinfo is not None else stamp.replace(tzinfo=timezone.utc)


@dataclass(frozen=True)
class Candidate:
    """A ``full`` or ``shared_full`` lookup row, parsed: exactly the values the matcher uses,
    and the route row itself for the answer."""
    row: dict
    account_id: int
    transaction_type: TransactionType
    transfer_to_account_id: Optional[int]
    amount: str  # at the row currency's precision (``tools.money``)
    currency: str
    day: date  # the Manila day of ``transaction_date``
    created_at: datetime  # aware UTC


TRANSACTION_TYPES = {kind.value: kind for kind in TransactionType}
CURRENCIES = frozenset(currency.value for currency in CurrencyType)


def parse_row(row: Any) -> Optional[Candidate]:
    """A lookup row as a ``Candidate``; None for a ``limited`` row, which carries none of the
    values the matcher uses and is skipped. Anything else that is not a fully readable row of
    the route raises ``Unreadable``."""
    if not isinstance(row, dict) or row.get("view") not in KNOWN_VIEWS:
        raise Unreadable()
    if row["view"] == "limited":
        return None
    try:
        kind = TRANSACTION_TYPES.get(_text(row.get("transaction_type")))
        currency = _text(row.get("currency"))
        raw = row.get("amount")
        if kind is None or currency not in CURRENCIES or "transfer_to_account_id" not in row:
            raise Unreadable()
        if not isinstance(raw, (int, float)) or isinstance(raw, bool) or not math.isfinite(raw):
            raise Unreadable()
        destination = row["transfer_to_account_id"]
        return Candidate(
            row=row, account_id=_integer(row.get("account_id")), transaction_type=kind,
            transfer_to_account_id=None if destination is None else _integer(destination),
            amount=tools.money(raw, currency), currency=currency,
            day=manila_day(_stamp(row.get("transaction_date"))), created_at=_stamp(row.get("created_at")))
    except (ValueError, TypeError, ArithmeticError) as exc:
        raise Unreadable() from exc


async def find_duplicate(inner: Inner, account_id: int, day: date, value: Decimal,
                         matches: Callable[[Candidate], bool]):
    """``(row, failed)``. Every page of the window is read and every row parsed (``parse_row``)
    before any match is returned: one unreadable row anywhere fails the whole lookup. Then the
    first ``full`` or ``shared_full`` row that ``matches``, with an equal amount at its
    currency's precision, on Manila day ``day``, created in the last 10 minutes."""
    # A Manila day as stored (naive UTC): 16:00 the day before to 15:59:59.999999 that day.
    start = datetime.combine(day - timedelta(days=1), time(16))
    end = datetime.combine(day, time(15, 59, 59, 999999))
    cutoff = utc_now() - DUPLICATE_WINDOW
    candidates: list = []
    offset = 0
    while True:
        params = [("account_ids", account_id), ("start_date", start.isoformat()),
                  ("end_date", end.isoformat()), ("limit", LOOKUP_PAGE), ("offset", offset)]
        try:
            response = await list_page(inner.client, inner.jwt, params)
        except httpx.HTTPError:
            return None, True
        if response.status_code != 200:
            return None, True
        try:
            body = response.json()
            if not isinstance(body, dict):
                return None, True
            items, more = body.get("items"), body.get("has_more")
            # Anything but a page of rows is a failed lookup: it fails closed.
            if not isinstance(items, list) or not isinstance(more, bool) or (more and not items):
                return None, True
            for row in items:
                candidate = parse_row(row)
                if candidate is not None:
                    candidates.append(candidate)
        except (Unreadable, ValueError):
            return None, True
        if not more:
            break
        offset += len(items)
    for candidate in candidates:
        if (matches(candidate) and candidate.amount == tools.money(value, candidate.currency)
                and candidate.day == day and candidate.created_at >= cutoff):
            return candidate.row, False
    return None, False


async def held_back(inner: Inner, key: uuid.UUID, account_id: int, day: date, value: Decimal,
                    matches: Callable[[Candidate], bool]) -> Optional[CallToolResult]:
    """``possible_duplicate``, or a lookup failure, as the answer; None to go on to the route."""
    row, failed = await find_duplicate(inner, account_id, day, value, matches)
    if failed:
        return read_tools.error(LOOKUP_FAILED)
    if row is None:
        return None
    # The whole answer is built first (the destination's currency read included), so nothing
    # is awaited between the second key check and the return.
    try:
        shown, notes = await projected(inner, row)
        payload: Optional[dict] = {"status": "possible_duplicate", "message": DUPLICATE, "transaction": shown}
        if notes:
            payload["notes"] = notes
    except (KeyError, TypeError, ValueError, ArithmeticError, AttributeError):
        payload = None
    # The second key check: a key stored while the lookup ran is a retry of a call that has
    # committed by now; the route replays its answer.
    if await key_is_stored(inner.principal, key):
        return None
    return read_tools.error(LOOKUP_FAILED) if payload is None else bounded(payload)


# ---- arguments the SDK refuses -----------------------------------------------------------------


def invalid_arguments(principal: Optional[signin.Principal], errors: list, declared) -> CallToolResult:
    """The tool error for arguments the SDK's validation refused: the scope check still answers
    first, then a fixed message naming the arguments (only names the tool declares), never a
    value."""
    if principal is not None and (denied := refused(principal)) is not None:
        return denied
    names = sorted({str(err["loc"][0]) for err in errors
                    if err.get("loc") and str(err["loc"][0]) in declared})
    return read_tools.error(ARGS_INVALID.format(", ".join(names)) if names else ARGS_INVALID_ANY)


# ---- the tools --------------------------------------------------------------------------------


def refused(principal: signin.Principal) -> Optional[CallToolResult]:
    """The tool error for a token without the ``write`` scope; checked before anything else."""
    return read_tools.error(NOT_ALLOWED) if "write" not in principal.scopes else None


async def add_transaction(ctx: Context, app, request_id: str, account_id: int, transaction_type: str,
                          amount: Any, currency: Optional[str] = None, description: Optional[str] = None,
                          category_id: Optional[int] = None, transaction_date: Optional[str] = None,
                          transfer_to_account_id: Optional[int] = None,
                          allow_duplicate: bool = False, posted: Optional[bool] = None) -> CallToolResult:
    principal = tools.principal_of(ctx)
    if (denied := refused(principal)) is not None:
        return denied
    try:
        key = parse_request_id(request_id)
        value = parse_amount(amount, "amount")
        day = parse_day(transaction_date, "transaction_date") or manila_today()
        if posted is not None and not isinstance(posted, bool):
            raise Invalid("posted must be true or false.")
        if value is None:
            raise Invalid("amount is required.")
        transfer = transaction_type == "transfer"
        if transaction_type not in ("debit", "credit", "transfer"):
            raise Invalid("transaction_type must be debit, credit or transfer.")
        if transfer and transfer_to_account_id is None:
            raise Invalid("A transfer needs transfer_to_account_id.")
        if not transfer and transfer_to_account_id is not None:
            raise Invalid("transfer_to_account_id is only for a transfer.")
    except Invalid as exc:
        return read_tools.error(exc.message)

    body: dict = {"account_id": account_id, "transaction_type": transaction_type,
                  "amount": wire_amount(value), "transaction_date": midnight(day)}
    if currency is not None:
        body["currency"] = currency
    if description is not None:
        body["description"] = description
    if category_id is not None:
        body["category_id"] = category_id
    if transfer:
        # The route requires the source leg to be the account.
        body["transfer_from_account_id"] = account_id
        body["transfer_to_account_id"] = transfer_to_account_id

    async with inner_client(app, principal) as inner:
        try:
            fresh = not await key_is_stored(principal, key)
            if fresh:
                denied_access = await anyio.to_thread.run_sync(
                    add_access, principal.user_id, account_id, transfer_to_account_id)
                if denied_access is not None:
                    return read_tools.error(denied_access)
        except Exception:  # a database error can carry bound values: show none of it
            return read_tools.error(read_tools.SERVER_FAILED)
        # Not given means the default: not posted for a debit on a credit card, posted otherwise.
        # A retry works the value out again from the account as it is now, and the route compares
        # the resulting body with the stored request (so a changed effective value is refused as
        # a different request).
        # The account's type is read (as the caller) only when it decides.
        posted_value = posted
        if posted_value is None:
            posted_value = True
            if transaction_type == "debit":
                kind, unread = await account_kind(inner, account_id)
                if unread is not None:
                    return unread
                posted_value = kind != AccountType.CREDIT.value
        if not posted_value:
            body["is_posted"] = False
        try:
            if fresh and not allow_duplicate:
                hit = await held_back(inner, key, account_id, day, value,
                                      lambda row: row.account_id == account_id)
                if hit is not None:
                    return hit
        except Exception:  # a database error can carry bound values: show none of it
            return read_tools.error(read_tools.SERVER_FAILED)
        return await write(inner, TRANSACTIONS_PATH, body, key)


async def pay_card(ctx: Context, app, request_id: str, account_id: int, from_account_id: int,
                   amount: Any, payment_date: Optional[str] = None, description: Optional[str] = None,
                   received_amount: Any = None, allow_duplicate: bool = False) -> CallToolResult:
    principal = tools.principal_of(ctx)
    if (denied := refused(principal)) is not None:
        return denied
    try:
        key = parse_request_id(request_id)
        value = parse_amount(amount, "amount")
        received = parse_amount(received_amount, "received_amount")
        day = parse_day(payment_date, "payment_date") or manila_today()
        if value is None:
            raise Invalid("amount is required.")
    except Invalid as exc:
        return read_tools.error(exc.message)

    body: dict = {"amount": wire_amount(value), "from_account_id": from_account_id,
                  "payment_date": day.isoformat()}
    if description is not None:
        body["description"] = description
    if received is not None:
        body["received_amount"] = wire_amount(received)

    async with inner_client(app, principal) as inner:
        try:
            if not await key_is_stored(principal, key):
                denied_access = await anyio.to_thread.run_sync(
                    payment_access, principal.user_id, account_id, from_account_id)
                if denied_access is not None:
                    return read_tools.error(denied_access)
                if not allow_duplicate:
                    # A card payment row is a transfer into the card; its amount is the paying side.
                    hit = await held_back(
                        inner, key, account_id, day, value,
                        lambda row: (row.transaction_type is TransactionType.TRANSFER
                                     and row.transfer_to_account_id == account_id))
                    if hit is not None:
                        return hit
        except Exception:  # a database error can carry bound values: show none of it
            return read_tools.error(read_tools.SERVER_FAILED)
        return await write(inner, f"{CARDS_PATH}{account_id}/payments", body, key)


async def mark_bill_paid(ctx: Context, app, request_id: str, entry_id: int, occurrence_date: str,
                         amount: Any = None, received_amount: Any = None,
                         transaction_date: Optional[str] = None) -> CallToolResult:
    principal = tools.principal_of(ctx)
    if (denied := refused(principal)) is not None:
        return denied
    try:
        key = parse_request_id(request_id)
        occurrence = parse_day(occurrence_date, "occurrence_date")
        if occurrence is None:
            raise Invalid("occurrence_date is required.")
        value = parse_amount(amount, "amount")
        received = parse_amount(received_amount, "received_amount")
        day = parse_day(transaction_date, "transaction_date") or manila_today()
    except Invalid as exc:
        return read_tools.error(exc.message)

    # Only the contract's arguments reach the route: its pay-from, charged-only, no-advance and
    # fee options keep their defaults.
    body: dict = {"occurrence_date": midnight(occurrence), "transaction_date": midnight(day)}
    if value is not None:
        body["amount"] = wire_amount(value)
    if received is not None:
        body["received_amount"] = wire_amount(received)

    async with inner_client(app, principal) as inner:
        return await write(inner, f"{ENTRIES_PATH}{entry_id}/materialize", body, key, bill=True)
