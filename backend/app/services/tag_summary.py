"""A tag's summary (STU-904): ``GET /tags/{id}/summary``.

The rows are exactly ``GET /transactions?tag=<id>`` with no other filter, every
page, in the list's default order (date, then id, newest first). Of those:

- every transfer is counted in ``transfer_count`` and every unposted row in
  ``unposted_count`` (an unposted transfer in both); neither is included;
- each included row (a posted debit or credit) counts once.

Figures are read from the stored ``Numeric`` values, as the caller's view shows
them: a debit is ``amount + transfer_fee``, a credit ``amount`` (for a debit or
credit no view rewrites either). ``original_*`` count only in the ``full`` and
``shared_full`` views.

- **Face currency** (debits only): the original amount in its currency when the
  view shows both, else the figure in the posted currency.
- **Default currency**: the figure as it is when the posted currency is the
  caller's default, else converted at the latest stored pair rate
  (``FxRates.rate``), rounded per transaction (``fx.convert``). A row with no
  rate is counted in ``unconverted_count`` and left out of ``spent``,
  ``money_in`` and the breakdowns; a stale rate sets ``rate_stale``.
- **Breakdowns**: converted debits by visible category ("Uncategorized" when
  none) and by account (a hidden one under its neutral label), largest first.
- **Period**: the tag's dates when it has both; else the first included row's
  Manila day to ``ends_on`` (none when that day is later), or to the last
  included row's day when the tag has no dates. No included rows, no period.
  ``per_day`` is ``spent`` over the period's days, both ends included.

Every money value is a ``Decimal`` quantized to 0.01, half up.
"""
from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from app.core.redaction import FULL, SHARED_FULL, Redactor, serialize_transactions
from app.core.time import manila_day
from app.models.tag import Tag
from app.models.transaction import Transaction, TransactionType
from app.schemas.tag import TagResponse
from app.services.forecast import default_currency, ordered_currencies
from app.services.fx import FxRates, convert
from app.services.tag_archive import annotate_tags

CENTS = Decimal("0.01")
UNCATEGORIZED = "Uncategorized"
ZERO = Decimal("0")


def _money(value: Decimal) -> Decimal:
    return value.quantize(CENTS, rounding=ROUND_HALF_UP)


def _D(value) -> Decimal:
    """A stored ``Numeric`` (or None) as an exact Decimal."""
    return Decimal(str(value)) if value is not None else ZERO


def _code(currency) -> Optional[str]:
    if currency is None:
        return None
    return getattr(currency, "value", currency)


def _period(tag: Tag, days: List) -> Optional[Tuple]:
    """``(start, end)`` of the reporting period, or None (see the module docstring)."""
    if not days:
        return None
    if tag.starts_on is not None and tag.ends_on is not None:
        return tag.starts_on, tag.ends_on
    first = min(days)
    if tag.ends_on is not None:
        return None if first > tag.ends_on else (first, tag.ends_on)
    return first, max(days)


def summarize_tag(db: Session, user, tag: Tag, fx: FxRates) -> dict:
    """The ``TagSummaryReport`` body for ``user``'s own ``tag``."""
    from app.routers.transactions import transaction_list_query

    rows: List[Transaction] = (
        transaction_list_query(db, user, tag=tag.id)
        .order_by(Transaction.transaction_date.desc(), Transaction.id.desc())
        .all())
    transfer_count = sum(1 for t in rows if t.transaction_type == TransactionType.TRANSFER)
    unposted_count = sum(1 for t in rows if not t.is_posted)
    included = [t for t in rows
                if t.is_posted and t.transaction_type != TransactionType.TRANSFER]

    items = serialize_transactions(db, user, included)
    redactor = Redactor(db, user)
    redactor.prepare(included)
    default = default_currency(db, user.id)

    spent = money_in = ZERO
    unconverted = 0
    stale = False
    by_currency: Dict[str, Decimal] = {}
    by_category: Dict[tuple, Decimal] = {}
    by_account: Dict[object, dict] = {}
    row_labels = []

    for txn, item in zip(included, items):
        view = item["view"]
        account = redactor.account_ref(txn.account_id)
        category = (redactor.category_name(txn) if view == FULL
                    else item.get("category_name"))
        row_labels.append({"id": txn.id, "account": account, "category_name": category})

        debit = txn.transaction_type == TransactionType.DEBIT
        figure = _D(txn.amount) + (_D(txn.transfer_fee) if debit else ZERO)
        cur = _code(txn.currency)

        if debit:
            shows_original = view in (FULL, SHARED_FULL)
            if (shows_original and txn.original_amount is not None
                    and txn.original_currency is not None):
                face_currency, face_amount = _code(txn.original_currency), _D(txn.original_amount)
            else:
                face_currency, face_amount = cur, figure
            by_currency[face_currency] = by_currency.get(face_currency, ZERO) + face_amount

        if cur == default:
            converted = figure
        else:
            rate = fx.rate(cur, default)
            if rate is None:
                unconverted += 1
                continue
            converted = convert(figure, rate.rate)
            stale = stale or rate.stale

        if not debit:
            money_in += converted
            continue
        spent += converted
        category_key = ((category, False) if category is not None else (UNCATEGORIZED, True))
        by_category[category_key] = by_category.get(category_key, ZERO) + converted
        account_key = account["id"] if account["id"] is not None else ("hidden", account["name"])
        row = by_account.setdefault(account_key, {
            "account_id": account["id"], "name": account["name"], "spent": ZERO})
        row["spent"] += converted

    period = _period(tag, [manila_day(t.transaction_date) for t in included])
    spent = _money(spent)
    days = (period[1] - period[0]).days + 1 if period is not None else None

    annotate_tags(db, [tag])
    return {
        "tag": TagResponse.model_validate(tag),
        "currency": default,
        "transaction_count": len(included),
        "spent": spent,
        "money_in": _money(money_in),
        "per_day": _money(spent / days) if days else None,
        "period": ({"starts_on": period[0], "ends_on": period[1], "days": days}
                   if period is not None else None),
        "by_currency": [{"currency": c, "spent": _money(by_currency[c])}
                        for c in ordered_currencies(by_currency, default, keep_default=False)],
        "by_category": [
            {"name": name, "uncategorized": flag, "spent": _money(value)}
            for (name, flag), value in sorted(
                by_category.items(), key=lambda kv: (-kv[1], kv[0][0], kv[0][1]))],
        "by_account": [
            {**row, "spent": _money(row["spent"])}
            for row in sorted(by_account.values(),
                              key=lambda r: (-r["spent"], r["name"], r["account_id"] or 0))],
        "transfer_count": transfer_count,
        "unposted_count": unposted_count,
        "unconverted_count": unconverted,
        "rate_stale": stale,
        "items": items,
        "row_labels": row_labels,
    }
