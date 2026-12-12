"""``POST /cards/{account_id}/statements/{close_date}/dates`` (STU-827): the request and the report.

A statement's dates as the bank printed them (docs/statement-dates.md). The
report carries amounts and descriptions: the route is the card's owner's or
admin's only, as the card's credit detail.
"""
from datetime import date
from typing import List, Optional

from pydantic import BaseModel, ConfigDict


class StatementDatesChange(BaseModel):
    """The statement's new boundaries. ``start`` is its first day (it moves the
    previous statement's close to the day before); ``close`` is its last day. A
    field left out keeps that boundary; an explicit null puts it back on its
    usual date. ``dry_run`` (the default) makes and checks the whole edit, then
    writes nothing; ``accept_history_shift`` lets it go ahead when a reconciled
    or paid statement would hold other rows or another total."""
    model_config = ConfigDict(extra="forbid")

    start: Optional[date] = None
    close: Optional[date] = None
    dry_run: bool = True
    accept_history_shift: bool = False


class StatementDatesStatement(BaseModel):
    """One statement whose period changes, before and after. ``total`` is its
    line-item balance (charges less credits) and ``line_count`` its line items.
    ``reconciled`` and ``paid`` are its state now (a closed statement only;
    ``paid``: it holds rows and nothing is owed on it);
    ``needs_acknowledgement`` when it is either and its rows or total change."""
    close_before: date
    close_after: date
    period_start_before: date
    period_start_after: date
    total_before: float
    total_after: float
    line_count_before: int
    line_count_after: int
    reconciled: bool
    paid: bool
    needs_acknowledgement: bool


class StatementDatesMovedRow(BaseModel):
    """A line item that changes statement. ``day`` is the day that places it
    (its own day, or the later posting day); ``amount`` is signed as on the
    statement (a credit is negative). A foreign-currency row with no stored
    rate (the statement detail's ``unconverted_lines``) has no ``amount``: its
    ``original_amount`` (signed the same way) and ``original_currency`` instead."""
    transaction_id: int
    day: date
    description: str
    amount: Optional[float]
    original_amount: Optional[float] = None
    original_currency: Optional[str] = None
    from_close: date
    to_close: date


class StatementDatesRedatedRow(BaseModel):
    """A card installment row charged on a moved close, re-dated onto the new
    close. Its occurrence date is unchanged."""
    transaction_id: int
    old_date: date
    new_date: date


class StatementDatesRekeyed(BaseModel):
    """How many printed dues, minimum dues and reconciliations move with their statement."""
    due: int = 0
    minimum: int = 0
    reconciliation: int = 0


class StatementDatesReport(BaseModel):
    """What the edit does, or why it is refused.

    ``changed`` is true when the edit moves at least one close (on a dry run, that
    it would; on a save, that it did); ``refused`` when nothing can be written
    (every reason listed). ``close_date_before`` is the statement's close now
    (the path's), ``close_date_after`` its close after the edit, ``period_start``
    its first day after the edit, and ``usual_start`` / ``usual_close`` its
    boundaries with no moved close. ``statements`` lists every statement whose
    period changes, oldest first. ``needs_acknowledgement`` is true when any of
    them needs it, and ``history_shift_accepted`` echoes the request.
    """
    card_id: int
    dry_run: bool
    changed: bool
    refused: bool
    reasons: List[str]
    close_date_before: date
    close_date_after: date
    period_start: date
    usual_start: date
    usual_close: date
    statements: List[StatementDatesStatement]
    moved_rows: List[StatementDatesMovedRow]
    redated_installment_rows: List[StatementDatesRedatedRow]
    rekeyed: StatementDatesRekeyed
    needs_acknowledgement: bool
    history_shift_accepted: bool
