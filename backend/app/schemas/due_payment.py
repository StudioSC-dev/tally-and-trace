"""The due marker on the due list's rows, and the reply that refuses a payment (STU-982).

services/due_marker.py says what the marker stands for."""
from datetime import date as Day
from typing import Any, Dict, List, Literal, Union

from pydantic import BaseModel, Field

from app.schemas.described import Nullable

ROW_MARKER_HELP = (
    "What the card or loan owed when this list was read, as a short code: the same on every "
    "row that pays that account. Send it back with the payment, which is refused with a 409 "
    "`due_changed` if anything it stands for has changed. Only on a row this person can pay "
    "a card or loan from.")
SENT_MARKER_HELP = (
    "The `due_marker` of the due list's row being paid. When sent, the payment is refused "
    "with a 409 `due_changed` if what the card or loan owes, or its payments, changed since. "
    "Left out or null, nothing is checked.")


def row_marker() -> Any:
    """``due_marker`` on a row some rows of which do not carry it (``described.absent``)."""
    return Field(None, description=ROW_MARKER_HELP,
                 json_schema_extra=lambda schema: schema.pop("default", None))


def sent_marker() -> Any:
    """``due_marker`` on a payment."""
    return Field(None, min_length=1, max_length=64, description=SENT_MARKER_HELP)


class DueItem(BaseModel):
    """One amount owed now."""
    due_date: Nullable[Day] = Field(description=(
        "The day it is due, moved dates included. Null for a loan with no payment schedule"))
    amount: float = Field(description="What it still owes, in `currency`")


class DueChanged(BaseModel):
    """Nothing was recorded: what is owed changed since it was confirmed."""
    code: Literal["due_changed"]
    message: str
    source: Literal["statement", "loan", "budget_entry"] = Field(description=(
        "What `items` belong to: a card's statements, a loan or a recurring entry"))
    source_id: int = Field(description="The card, the loan or the recurring entry")
    name: str
    currency: str
    items: List[DueItem] = Field(description=(
        "What is owed now, by due date, as far as this person may see it; empty when nothing "
        "is. A card's unpaid closed statements; a loan's or recurring entry's due dates from "
        "overdue through 30 days ahead, and the confirmed one if it is later. A loan with "
        "none of those shows its next one, so it is empty only when nothing is owed"))
    total: float = Field(description=(
        "What `items` come to. For a card, what clearing it takes, which a later "
        "statement's credit can make less"))


class StaleCopy(BaseModel):
    """Nothing was changed: the row was edited since ``expected_updated_at``."""
    code: Literal["stale_copy"]
    message: str


class Refusal(BaseModel):
    """A refusal in words."""
    detail: str


class PaymentConflict(BaseModel):
    """A 409. ``due_changed`` is an object with a ``code``; any other conflict a sentence."""
    detail: Union[DueChanged, str]


class EditConflict(BaseModel):
    """A 409. ``due_changed`` and ``stale_copy`` are objects with a ``code``; any other
    conflict a sentence."""
    detail: Union[DueChanged, StaleCopy, str]


class InvalidField(BaseModel):
    """One field a request got wrong."""
    loc: List[Union[str, int]]
    msg: str
    type: str


class InvalidRequest(BaseModel):
    """A 422: the fields that are wrong, or a sentence."""
    detail: Union[List[InvalidField], str]


def payment_responses(conflicts: str, *, conflict: Any = PaymentConflict, invalid: str = "",
                      refused: str = "") -> Dict[Union[int, str], Dict[str, Any]]:
    """The refusals of a request that takes ``due_marker``, for its API description."""
    return {
        400: {"model": Refusal, "description": "Today's rules refuse the payment" + refused},
        401: {"model": Refusal, "description": "Not signed in"},
        404: {"model": Refusal, "description": (
            "Not found, or this person may not pay it: nothing is said about what is owed")},
        409: {"model": conflict, "description": conflicts},
        422: {"model": InvalidRequest, "description": (
            "A field is missing or wrong, or the Idempotency-Key is not a UUID or was used "
            "for another request" + invalid)},
    }


DUE_CHANGED_HELP = (
    "`due_changed`: what is owed changed since `due_marker` was read. Nothing was recorded; "
    "the body says what is owed now")
OCCURRENCE_HEADERS = {
    "X-Occurrence-Outcome": {
        "description": "What Mark paid did: `created` a transaction, `posted_pending` the one "
                       "already planned, or found it `already_posted`",
        "schema": {"type": "string", "enum": ["created", "posted_pending", "already_posted"]}},
    "X-Occurrence-Recorded": {
        "description": "The scheduled day it was for",
        "schema": {"type": "string", "format": "date"}},
    "X-Occurrences-Skipped-Count": {
        "description": "How many earlier unrecorded days were left behind",
        "schema": {"type": "integer"}},
    "X-Occurrences-Skipped": {
        "description": "The oldest of those days, at most 60, separated by commas. Absent "
                       "when there are none",
        "schema": {"type": "string"}},
}
