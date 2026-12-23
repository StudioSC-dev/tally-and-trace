"""What counts as everyday spending (STU-978): one person's past entries, sorted.

``everyday_spending`` reads the posted entries of whole past months and says, for
each, which rule took it out or what it adds, so spending that is already planned
is never counted again. Read-only. The forecast's estimate reads it
(services/spending_forecast.py), and has it sort the unposted entries of the forecast
too (``planned_before``), each as if it were posted on its own date.

**Only what the caller receives.** Transactions, recurring entries, accounts and
categories are read under today's access rules and turned into the API's own
response models first (``Redactor``, ``serialize_accounts``). Every rule below
reads those models (``_Row``, ``_Schedule``, the account dicts), never a stored
field, so two books that look the same to the caller give the same result. When
the evidence for a rule is hidden the rule is skipped, and what no other rule
takes out counts.

**The rules, in order; the first match decides**, except that a fee or top-up rule 1
or 5 counts is still taken out when rule 2, 3 or 6 applies to its entry.

1. ``NOT_SPENDING``: income, money arriving from an account the caller can't see,
   card payments (a fee they see still counts, unless a wallet paid) and loan
   payments. A credit is a refund, not income, when its category is visibly an
   expense one, or on a card unless its category is visibly another kind.
2. ``LINKED``: visibly linked to a recurring entry or loan, marked recurring (an
   editor sees the mark but not the link), or made on a loan.
3. ``SCHEDULED``: matches an occurrence of a recurring entry (``_match_schedules``).
4. ``REPEATED``: the same amount every month (``_monthly_repeats``). An entry kept
   by hand skips this rule alone. A card payment's fee never reaches it.
5. ``OWN_MOVE``: moves between own accounts, and what a wallet pays for. A top-up
   counts once, as "Money to wallets"; money back lowers it; other fees count as
   "Transfer fees".
6. ``LEFT_OUT``: left out by hand, as an entry or by its category. It takes the
   entry's whole effect: what counts, or what money back lowers.

The rest counts in its category. Refunds and money back then lower their own group
(``_net``). Currencies are never added together, and budgets are never read.
"""
from __future__ import annotations

import enum
from calendar import monthrange
from collections import defaultdict
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Dict, Iterable, List, NamedTuple, Optional, Set, Tuple

from pydantic import TypeAdapter
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from app.core.access import (
    VIEW_ROLES, household_grants, owned_criterion, readable_criterion, viewable_account_ids,
    viewable_accounts,
)
from app.core.redaction import (
    CARD_PAYMENT, FULL, LIMITED, LOAN_PAYMENT, Redactor, serialize_accounts,
)
from app.core.time import MANILA_OFFSET, manila_day, manila_today
from app.models.account import Account, AccountType
from app.models.budget_entry import BudgetEntry, BudgetEntryType
from app.models.category import Category, CategoryKind
from app.models.transaction import (
    RecurrenceFrequency, Transaction, TransactionType, pending_face,
)
from app.schemas.budget_entry import BudgetEntryOut
from app.schemas.transaction import TransactionOut
from app.services.forecast import (
    _code, _linked_rows, _money, _naive, final_occurrence_day, iter_occurrences,
    next_occurrence_amount, occurrence_amount,
)
from app.services.payment_dates import (
    OVERRIDE_REACH, effective, load_close_moves, load_entry_overrides,
)
from app.services.recurrence import MONTH_STEP, rule_date, shift_month

Month = Tuple[int, int]  # (year, month), on the Manila calendar

ZERO = Decimal("0.00")
MATCH_DAYS = 3  # how far an entry may be from an occurrence, or from a repeat's day
REPEAT_MONTHS = 3
# How far outside the months an occurrence, or a linked row that fills one, is read:
# a moved date reaches 31 days, and the match a few more.
REACH = OVERRIDE_REACH + timedelta(days=MATCH_DAYS)
YEAR = timedelta(days=366)  # the longest step between two occurrences

# What an account is to the caller. ``UNSEEN`` is one they get no type for.
CASH, WALLET, CARD, LOAN, UNSEEN = "cash", "wallet", "card", "loan", "unseen"


class Rule(enum.IntEnum):
    """The rule that decided an entry, numbered as in the module docstring."""
    NOT_SPENDING = 1
    LINKED = 2
    SCHEDULED = 3
    REPEATED = 4
    OWN_MOVE = 5
    LEFT_OUT = 6


class Group(NamedTuple):
    """Where an amount counts. ``category_id`` only on the caller's own category."""
    kind: str  # "category", "no_category", "other_shared", "wallets" or "fees"
    name: str
    category_id: Optional[int] = None


NO_CATEGORY = Group("no_category", "No category")
OTHER_SHARED = Group("other_shared", "Other shared spending")
TO_WALLETS = Group("wallets", "Money to wallets")
TRANSFER_FEES = Group("fees", "Transfer fees")


@dataclass(frozen=True)
class SortedEntry:
    """One entry and what became of it.

    ``rule`` is None when the whole entry counts in ``group``. With a rule,
    ``counted`` is what that rule still counts (a fee, a top-up, or money back,
    negative), 0 with no ``group`` for most. ``counted`` is before refunds are
    netted. ``account_id`` is the account it counts on, None when unseen, and
    ``amount`` is in ``currency``: for money back that counts, what arrived.
    ``own_group`` is where the row would count whole, whatever the rule.
    """
    transaction_id: int
    day: date
    account_id: Optional[int]
    currency: str
    amount: Decimal
    rule: Optional[Rule]
    counted: Decimal = ZERO
    group: Optional[Group] = None
    own_group: Optional[Group] = field(default=None, repr=False)


@dataclass(frozen=True)
class EverydaySpending:
    """``totals`` is ``{currency: {group: {month: amount}}}`` after refunds, with no
    zero rows; ``months`` the full months read; ``entries`` every entry in them.
    ``planned`` are the unposted entries asked for with ``planned_before``, and
    ``accounts`` the accounts the caller sees, as GET /accounts gives them, by id."""
    months: Tuple[Month, ...]
    totals: Dict[str, Dict[Group, Dict[Month, Decimal]]] = field(default_factory=dict)
    entries: Tuple[SortedEntry, ...] = ()
    planned: Tuple[SortedEntry, ...] = ()
    accounts: Dict[int, dict] = field(default_factory=dict, compare=False, repr=False)


@dataclass(frozen=True)
class _Row:
    """A transaction as the caller receives it, one shape for its three views."""
    id: int
    day: date
    type: TransactionType
    amount: Decimal
    fee: Decimal  # 0 when none is shown
    received: Optional[Decimal]
    currency: str
    account: Optional[int]  # a transfer's source; None when unseen
    account_kind: str
    target: Optional[int]  # a transfer's destination
    target_kind: Optional[str]
    entry_id: Optional[int]
    recurring: bool  # linked, or marked so with the link hidden
    loan_payment: bool
    category_id: Optional[int]
    category_kind: Optional[CategoryKind]  # None when the caller can't see it
    group: Group

    @property
    def month(self) -> Month:
        return self.day.year, self.day.month

    @property
    def is_transfer(self) -> bool:
        return self.type == TransactionType.TRANSFER


class _Occurrence(NamedTuple):
    day: date  # where the caller sees it moved to, else ``nominal``
    entry_id: int
    nominal: date
    key: tuple  # what a row must share with it: account, destination, currency, amount


def everyday_spending(
    db: Session, user, months: Iterable[Month], *, account_id: Optional[int] = None,
    keep: Iterable[int] = (), leave_out: Iterable[int] = (),
    leave_out_categories: Iterable[int] = (), today: Optional[date] = None,
    planned_before: Optional[datetime] = None,
) -> EverydaySpending:
    """``user``'s entries in ``months``, sorted (see the module docstring).

    ``months`` are ``(year, month)``; one that isn't full on ``today`` (Manila's
    today by default) is skipped. ``account_id`` narrows the result to that
    account, in its currency, and the cards the caller sees are paid from it; one
    they can't see gives what one that doesn't exist does. ``keep`` and
    ``leave_out`` are transaction ids, ``leave_out_categories`` the caller's own
    category ids; all three apply to the entries of ``months`` only, never to
    ``planned``. ``planned_before`` also sorts the unposted entries stored with a date
    before it, by the same rules, as if each were posted on its own date in the
    currency it is written in; those of ``account_id`` in any currency. It changes
    nothing else in the result.
    """
    today = today or manila_today()
    full = tuple(sorted({(y, m) for y, m in months if (y, m) < (today.year, today.month)}))
    if not full:
        return EverydaySpending(full)

    # The accounts GET /accounts lists: every direct role's, and active ones seen by tag.
    direct = viewable_account_ids(db, user)
    accounts = {a["id"]: a for a in serialize_accounts(db, user, [
        a for a in viewable_accounts(db, user, roles=VIEW_ROLES).order_by(Account.id)
        if a.is_active or a.id in direct])}
    if account_id is not None and account_id not in accounts:
        return EverydaySpending(full)
    kinds = {i: account_kind(a) for i, a in accounts.items()}
    wallet_paid = {i for i, a in accounts.items() if kinds[i] == CARD
                   and kinds.get(a.get("payment_account_id")) == WALLET}

    redactor = Redactor(db, user)
    categories = {c.id: c for c in db.query(Category.id, Category.name, Category.kind).filter(
        owned_criterion(Category, user))}
    rows, linked = _read_rows(db, user, redactor, full, kinds, categories)
    extra, planned_ids = ([], set()) if planned_before is None else _read_planned(
        db, user, redactor, (today.year, today.month), planned_before, kinds,
        categories)
    schedules = _read_schedules(
        db, user, redactor, tuple(sorted({*full, *(r.month for r in extra)})), accounts,
        posted_only=planned_before is None)

    def sort(rows: List[_Row], occurrences: List[_Occurrence], *, keep: Iterable[int] = (),
             leave_out: Iterable[int] = (),
             leave_out_categories: Iterable[int] = ()) -> List[SortedEntry]:
        return _sort(rows, occurrences, wallet_paid,
                     {i: _code(a["currency"]) for i, a in accounts.items()},
                     keep=set(keep), leave_out=set(leave_out),
                     leave_out_categories=set(leave_out_categories))

    entries = sort(rows, _occurrences(schedules, full, linked), keep=keep, leave_out=leave_out,
                   leave_out_categories=leave_out_categories)
    planned: List[SortedEntry] = []
    if planned_ids:
        every = {r.id: r for r in (*rows, *linked, *extra)}
        months_read = tuple(sorted({r.month for r in every.values()} | set(full)))
        planned = [e for e in sort(
            [every[i] for i in sorted(every)],
            _occurrences(schedules, months_read, [r for r in every.values() if r.recurring],
                         posted_only=False)) if e.transaction_id in planned_ids]
    if account_id is not None:
        scope = paid_from(account_id, accounts)
        currency = _code(accounts[account_id]["currency"])
        entries = [e for e in entries if e.account_id in scope and e.currency == currency]
        planned = [e for e in planned if e.account_id in scope]
    return EverydaySpending(full, _net(entries, full), tuple(entries), tuple(planned), accounts)


def paid_from(account_id: int, accounts: Dict[int, dict]) -> Set[int]:
    """The account and the cards the caller sees are paid from it."""
    return {account_id} | {i for i, a in accounts.items() if account_kind(a) == CARD
                           and a.get("payment_account_id") == account_id}


# --- What the caller receives ------------------------------------------------------------


def account_kind(account: dict) -> str:
    if account["account_type"] == AccountType.CREDIT:
        return CARD
    if account["account_type"] == AccountType.LOAN:
        return LOAN
    # Absent for a Household tag share: plain cash (``forecast.tag_viewer_ids``).
    return WALLET if account.get("is_spending_wallet") else CASH


def _read_rows(db: Session, user, redactor: Redactor, months: Tuple[Month, ...],
               kinds: Dict[int, str], categories: dict) -> Tuple[List[_Row], List[_Row]]:
    """The posted rows of ``months`` in id order, and those the caller sees are
    recurring, the ones within ``REACH`` of a month too (one just outside can fill an
    occurrence just inside)."""
    found = db.query(Transaction).filter(
        readable_criterion(Transaction, user, viewable_account_ids(db, user),
                           household_grants(db, user)),
        Transaction.is_posted.is_(True),
        or_(_within(Transaction.transaction_date, months, timedelta(0)),
            and_(_within(Transaction.transaction_date, months, REACH),
                 or_(Transaction.budget_entry_id.isnot(None), Transaction.is_recurring.is_(True)))),
    ).order_by(Transaction.id).all()
    rows = _as_received(redactor, found, kinds, categories)
    asked = set(months)
    return [r for r in rows if r.month in asked], [r for r in rows if r.recurring]


def _read_planned(db: Session, user, redactor: Redactor, this_month: Month, before: datetime,
                  kinds: Dict[int, str], categories: dict) -> Tuple[List[_Row], Set[int]]:
    """The unposted rows stored before ``before`` and this month's posted ones (which can
    fill an occurrence or continue a monthly repeat), and the ids of the unposted."""
    found = db.query(Transaction).filter(
        readable_criterion(Transaction, user, viewable_account_ids(db, user),
                           household_grants(db, user)),
        or_(and_(Transaction.is_posted.is_(False), Transaction.transaction_date < before),
            and_(Transaction.is_posted.is_(True),
                 _within(Transaction.transaction_date, (this_month,), timedelta(0)))),
    ).order_by(Transaction.id).all()
    return (_as_received(redactor, found, kinds, categories),
            {t.id for t in found if not t.is_posted})


def _as_received(redactor: Redactor, found: List[Transaction], kinds: Dict[int, str],
                 categories: dict) -> List[_Row]:
    views = TypeAdapter(List[TransactionOut]).validate_python(redactor.transactions(found))
    return [_row(view, kinds, categories) for view in views]


def _within(when, months: Tuple[Month, ...], margin: timedelta):
    """Criterion: ``when`` is in one of ``months``, or up to ``margin`` outside it."""
    return or_(*(and_(when >= datetime(y, m, 1) - MANILA_OFFSET - margin,
                      when < datetime(*shift_month(y, m, 1), 1) - MANILA_OFFSET + margin)
                 for y, m in months))


def _row(view, kinds: Dict[int, str], categories: dict) -> _Row:
    transfer = view.transaction_type == TransactionType.TRANSFER
    if view.view == LIMITED:
        when = view.date
        (account, account_kind), (target, target_kind) = (
            _ref(view.account, kinds), _ref(view.counterpart, kinds))
    else:
        when = view.transaction_date
        account = (view.transfer_from_account_id if transfer else None) or view.account_id
        target = view.transfer_to_account_id if transfer else None
        account_kind, target_kind = kinds.get(account, UNSEEN), kinds.get(target, UNSEEN)
    category_id = view.category_id if view.view == FULL else None
    category = categories.get(category_id)
    if category is not None:
        group = Group("category", category.name, category.id)
    elif view.view == FULL:
        group = NO_CATEGORY if category_id is None else OTHER_SHARED
    else:
        group = Group("category", view.category_name) if view.category_name else OTHER_SHARED
    received = getattr(view, "received_amount", None)
    entry_id = getattr(view, "budget_entry_id", None)
    amount, currency = view.amount, view.currency
    if view.view != LIMITED and not transfer and not view.is_posted:
        amount, currency = pending_face(view)
    return _Row(
        id=view.id, day=manila_day(when), type=view.transaction_type, amount=_money(amount),
        fee=_money(view.transfer_fee or 0) if transfer else ZERO,
        received=None if received is None else _money(received),
        currency=_code(currency), account=account, account_kind=account_kind,
        target=target, target_kind=target_kind if transfer else None,
        entry_id=entry_id, recurring=entry_id is not None or getattr(view, "is_recurring", False),
        loan_payment=getattr(view, "loan_payment_kind", None) is not None,
        category_id=category_id, category_kind=category.kind if category is not None else None,
        group=group)


def _ref(ref, kinds: Dict[int, str]) -> Tuple[Optional[int], str]:
    """A limited view's account reference: its id and kind, from its neutral label
    when the caller can't see it."""
    if ref is None:
        return None, UNSEEN
    if ref.id is not None:
        return ref.id, kinds.get(ref.id, UNSEEN)
    return None, {CARD_PAYMENT: CARD, LOAN_PAYMENT: LOAN}.get(ref.name, UNSEEN)


# --- The rules ---------------------------------------------------------------------------


def _sort(rows: List[_Row], occurrences: List[_Occurrence], wallet_paid: Set[int],
          currencies: Dict[int, str], *, keep: Set[int], leave_out: Set[int],
          leave_out_categories: Set[int]) -> List[SortedEntry]:
    """Each row's outcome, in ``rows``' order."""
    done: Dict[int, SortedEntry] = {}

    def out(row: _Row, rule: Rule, **counted) -> None:
        done[row.id] = replace(_whole(row), rule=rule, **{"counted": ZERO, "group": None, **counted})

    def counts(row: _Row) -> bool:
        """Whether no rule has decided the row, or one did and still counts part of it."""
        return row.id not in done or done[row.id].counted > 0

    def on_wallet(row: _Row) -> bool:
        return row.account_kind == WALLET or row.account in wallet_paid

    for row in rows:
        if _not_spending(row):
            fee = row.fee if row.target_kind == CARD and row.account_kind != WALLET else ZERO
            out(row, Rule.NOT_SPENDING, **_fee(fee))
        if counts(row) and (row.recurring or row.loan_payment or row.account_kind == LOAN):
            out(row, Rule.LINKED)

    matched = _match_schedules([r for r in rows if counts(r)], occurrences)
    for row in rows:
        if row.id in matched:
            out(row, Rule.SCHEDULED)

    repeated = _monthly_repeats([r for r in rows if r.id not in done])
    for row in rows:
        if row.id in repeated and row.id not in keep:
            out(row, Rule.REPEATED)

    for row in rows:
        if row.id in done:
            pass
        elif on_wallet(row):
            out(row, Rule.OWN_MOVE, **_money_back(row, currencies))
        elif row.is_transfer and row.target_kind == WALLET and row.account_kind == CASH:
            out(row, Rule.OWN_MOVE, counted=row.amount + row.fee, group=TO_WALLETS)
        elif row.is_transfer and row.target_kind != UNSEEN:
            out(row, Rule.OWN_MOVE, **_fee(row.fee))
        else:
            done[row.id] = _whole(row)
        # Whatever still counts, money back's negative amount included. It keeps the
        # account and currency it counted on.
        if ((done[row.id].rule is None or done[row.id].counted)
                and (row.id in leave_out or row.category_id in leave_out_categories)):
            done[row.id] = replace(done[row.id], rule=Rule.LEFT_OUT, counted=ZERO, group=None)
    return [done[row.id] for row in rows]


def _whole(row: _Row) -> SortedEntry:
    """The row counted whole in its own group, a refund as a negative."""
    counted = -row.amount if row.type == TransactionType.CREDIT else row.amount + row.fee
    return SortedEntry(transaction_id=row.id, day=row.day, account_id=row.account,
                       currency=row.currency, amount=row.amount, rule=None, counted=counted,
                       group=row.group, own_group=row.group)


def _fee(fee: Decimal) -> dict:
    return {"counted": fee, "group": TRANSFER_FEES} if fee else {}


def _not_spending(row: _Row) -> bool:
    """Rule 1."""
    if row.is_transfer:
        return (row.target_kind in (CARD, LOAN)
                or (row.account_kind == UNSEEN and row.target_kind != UNSEEN))
    if row.type == TransactionType.DEBIT:
        return row.category_kind in (CategoryKind.INCOME, CategoryKind.TRANSFER)
    if row.category_kind is None:
        return row.account_kind != CARD
    return row.category_kind != CategoryKind.EXPENSE


def _money_back(row: _Row, currencies: Dict[int, str]) -> dict:
    """What a row on a wallet (or a card one pays) still counts: money moved back to
    plain cash takes away what arrived, on the account and in the currency it
    arrived in. Nothing when the currencies differ and what arrived isn't shown."""
    if not (row.account_kind == WALLET and row.target_kind == CASH):
        return {}
    currency = currencies[row.target]
    back = row.received
    if back is None and currency == row.currency:
        back = row.amount
    if not back:
        return {}
    return {"counted": -back, "group": TO_WALLETS, "account_id": row.target,
            "amount": back, "currency": currency}


def _match_schedules(rows: List[_Row],
                     occurrences: List[_Occurrence]) -> Dict[int, _Occurrence]:
    """Rule 3: the rows that stand for an occurrence, each for one at most, taken by
    smallest gap, then lowest row id, earliest occurrence and lowest entry id."""
    by_key: Dict[tuple, List[_Occurrence]] = defaultdict(list)
    for occurrence in occurrences:
        by_key[occurrence.key].append(occurrence)
    pairs = []
    for row in rows:
        if (row.type == TransactionType.CREDIT or row.account is None
                or (row.is_transfer and row.target is None)):
            continue
        for occurrence in by_key.get((row.account, row.target, row.currency, row.amount), ()):
            gap = abs((row.day - occurrence.day).days)
            if gap <= MATCH_DAYS:
                pairs.append((gap, row.id, occurrence))
    matched: Dict[int, _Occurrence] = {}
    used = set()
    for _, row_id, occurrence in sorted(pairs):
        if row_id not in matched and occurrence not in used:
            matched[row_id] = occurrence
            used.add(occurrence)
    return matched


def _monthly_repeats(rows: List[_Row]) -> Set[int]:
    """Rule 4: the rows of every run of ``REPEAT_MONTHS`` or more months in a row with
    exactly one row each of the same account, type, currency, amount and (a transfer's,
    when seen) destination, all near one day of the month. A longer run is made of
    overlapping shortest ones."""
    series: Dict[tuple, Dict[int, List[_Row]]] = defaultdict(lambda: defaultdict(list))
    for row in rows:
        if row.account is not None:
            series[(row.account, row.target, row.type, row.currency, row.amount)][
                row.day.year * 12 + row.day.month].append(row)
    found: Set[int] = set()
    for by_month in series.values():
        for month in by_month:
            run = [by_month.get(month + i, ()) for i in range(REPEAT_MONTHS)]
            if (all(len(found_in) == 1 for found_in in run)
                    and _same_day_of_month([found_in[0].day for found_in in run])):
                found.update(found_in[0].id for found_in in run)
    return found


def _same_day_of_month(days: List[date]) -> bool:
    """Whether every day is within ``MATCH_DAYS`` of one day of the month, taken in its
    own month (the last day in shorter ones)."""
    return any(all(abs((day - _clamped(day.year, day.month, of_month)).days) <= MATCH_DAYS
                   for day in days) for of_month in range(1, 32))


def _clamped(year: int, month: int, day: int) -> date:
    return date(year, month, min(day, monthrange(year, month)[1]))


def _net(entries: List[SortedEntry], months: Tuple[Month, ...]
         ) -> Dict[str, Dict[Group, Dict[Month, Decimal]]]:
    """Totals by currency, group and month. A refund lowers its own month, then the
    earlier months, newest first, never below zero; the rest of it is dropped."""
    spent: Dict[tuple, Dict[Month, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
    refunded: Dict[tuple, Dict[Month, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
    for entry in entries:
        if entry.group is not None:
            side = spent if entry.counted > 0 else refunded
            side[(entry.currency, entry.group)][(entry.day.year, entry.day.month)] += (
                abs(entry.counted))
    totals: Dict[str, Dict[Group, Dict[Month, Decimal]]] = {}
    for key in sorted(spent, key=lambda k: (k[0], k[1].kind, k[1].name, k[1].category_id or 0)):
        by_month = spent[key]
        for refund_month, left in sorted(refunded[key].items()):
            for month in reversed([m for m in months if m <= refund_month]):
                used = min(left, by_month.get(month, ZERO))
                if used:
                    by_month[month] -= used
                    left -= used
        kept = {m: by_month[m] for m in months if by_month.get(m)}
        if kept:
            totals.setdefault(key[0], {})[key[1]] = kept
    return totals


# --- Occurrences -------------------------------------------------------------------------


class _Schedules(NamedTuple):
    """The recurring entries the caller receives, and what says where each occurrence
    falls and whether it is filled."""
    schedules: List[SimpleNamespace]
    moved: Dict[int, dict]
    closes: Dict[int, dict]
    recorded: List[tuple]  # (entry id, occurrence day, row id, posted) of the linked rows


def _read_schedules(db: Session, user, redactor: Redactor, months: Tuple[Month, ...],
                    accounts: Dict[int, dict], *, posted_only: bool) -> _Schedules:
    """What ``_occurrences`` decides on, read once for every month it is asked about."""
    found = db.query(BudgetEntry).filter(readable_criterion(
        BudgetEntry, user, viewable_account_ids(db, user), household_grants(db, user),
    )).order_by(BudgetEntry.id).all()
    for entry in found:
        entry.next_occurrence_amount = next_occurrence_amount(entry)
    views = TypeAdapter(List[BudgetEntryOut]).validate_python(redactor.entries(found))
    schedules = [s for s in map(_schedule, views) if s is not None]

    followed = [s.id for s in schedules if s.shows_occurrences]
    moved = load_entry_overrides(db, followed)
    # Whether a schedule is tied to its card's close isn't in the limited view.
    closes = load_close_moves(db, [s.id for s in schedules if not s.limited
                                   and accounts.get(s.account, {}).get("statement_closes")])
    # By either date, so a payment read for its own date keeps the occurrence it names.
    near = or_(_within(Transaction.occurrence_date, months, REACH),
               _within(Transaction.transaction_date, months, REACH))
    recorded = [(entry_id, _naive(when).date(), row_id, posted) for entry_id, when, row_id, posted
                in _linked_rows(db, followed, occurrence_match=True, only=(
                    and_(Transaction.is_posted.is_(True), near) if posted_only else near))]
    return _Schedules(schedules, moved, closes, recorded)


def _occurrences(read: _Schedules, months: Tuple[Month, ...], recurring: List[_Row], *,
                 posted_only: bool = True) -> List[_Occurrence]:
    """The occurrences an unlinked row can stand for, near ``months``: those of every
    recurring expense and transfer the caller sees the accounts of, less the ones
    they can see a posted row already fills (an unposted one too, without
    ``posted_only``).

    From ``next_occurrence`` on, a caller who can post sees each occurrence's moved
    date and whether a posted row is linked to it (``GET /budget-entries/{id}/
    occurrences``), so both are read. Before it the dates are the schedule's own, moved
    only by a statement close the caller sees moved, and each ``recurring`` row linked
    to the entry fills the nearer one left of the two either side of its own date. One
    marked recurring with its link hidden stands for the occurrence it matches as an
    unlinked row would: one shown as posted, else an open one.
    """
    first = date(*months[0], 1) - REACH
    last = date(*shift_month(*months[-1], 1), 1) + REACH
    schedules, moved, closes = read.schedules, read.moved, read.closes
    posted: Dict[int, Dict[int, date]] = defaultdict(dict)
    for entry_id, day, row_id, is_posted in read.recorded:
        if is_posted or not posted_only:
            posted[entry_id][row_id] = day
    linked: Dict[int, Dict[int, date]] = defaultdict(dict)
    for row in recurring:
        if row.entry_id is not None:
            linked[row.entry_id][row.id] = row.day

    still_open: List[_Occurrence] = []
    posted_unseen: List[_Occurrence] = []  # by a row whose link the caller can't see
    for s in schedules:
        # A year more, so a linked row at the edge has its occurrences either side.
        nominals = _schedule_days(s, first - YEAR, last + YEAR)
        upcoming = _walk(s, first - YEAR, last + YEAR) if s.shows_occurrences else set()
        days = {d: effective((moved if d in upcoming else closes).get(s.id), d) for d in nominals}
        recorded = {row_id: d for row_id, d in posted[s.id].items() if d in upcoming}
        filled = set(recorded.values())
        pairs = sorted((abs((day - days[nominal]).days), row_id, nominal)
                       for row_id, day in linked[s.id].items() if row_id not in recorded
                       for nominal in _either_side(days, day) if nominal not in upcoming)
        used: Set[int] = set()
        for _, row_id, nominal in pairs:
            if row_id not in used and nominal not in filled:
                used.add(row_id)
                filled.add(nominal)
        unseen = {d for row_id, d in recorded.items() if row_id not in linked[s.id]}
        for nominal, day in days.items():
            if nominal in unseen or nominal not in filled:
                (posted_unseen if nominal in unseen else still_open).append(_Occurrence(
                    day, s.id, nominal, (s.account, s.target, s.currency, _amount_on(s, nominal))))
    marked = [r for r in recurring if r.entry_id is None]
    settled = _match_schedules(marked, posted_unseen)
    taken = set(_match_schedules([r for r in marked if r.id not in settled], still_open).values())
    return [occurrence for occurrence in still_open if occurrence not in taken]


def _either_side(days: Dict[date, date], day: date) -> List[date]:
    """The occurrence on or before ``day`` and the one after it. ``days`` is each
    one's date by its nominal day, in order."""
    return ([n for n, on in days.items() if on <= day][-1:]
            + [n for n, on in days.items() if on > day][:1])


def _schedule(view) -> Optional[SimpleNamespace]:
    """A recurring entry as the caller receives it, in the shape the occurrence helpers
    read, or None when it can match nothing: income, no account, an account the
    caller can't see, or a semi-monthly one whose days they don't get."""
    limited = view.view == LIMITED
    if limited:
        account = view.account.id if view.account is not None else None
        target = view.counterpart.id if view.counterpart is not None else None
        transfer = view.counterpart is not None
    else:
        account, target = view.account_id, view.transfer_to_account_id
        transfer = target is not None
    if (account is None or (transfer and target is None)
            or (not transfer and view.entry_type != BudgetEntryType.EXPENSE)
            or (limited and view.cadence == RecurrenceFrequency.SEMI_MONTHLY)):
        return None
    next_day = _naive(view.next_occurrence).date()
    s = SimpleNamespace(
        id=view.id, limited=limited, account=account, target=target, currency=_code(view.currency),
        amount=view.amount, cadence=view.cadence, next_occurrence=_naive(view.next_occurrence),
        next_day=next_day, end_date=view.end_date,
        end_mode=getattr(view, "end_mode", None),
        max_occurrences=getattr(view, "max_occurrences", None),
        semi_monthly_day_1=getattr(view, "semi_monthly_day_1", None),
        semi_monthly_day_2=getattr(view, "semi_monthly_day_2", None),
        anchor_day=getattr(view, "anchor_day", None), day_rule=getattr(view, "day_rule", None),
        final_amount=getattr(view, "final_amount", None),
        next_amount=view.next_occurrence_amount if limited else None,
        shows_occurrences=not limited and view.permissions.can_post,
        # Whether any follow its next one, which a finished one keeps as its last. A limited
        # view shows the last one only by an amount of its own, or none.
        runs_on=(view.next_occurrence_amount == view.amount if limited else bool(view.is_active)))
    s.final_day = final_occurrence_day(s)
    if s.final_day is None and s.end_mode == "after_occurrences" and s.max_occurrences == 0:
        s.final_day = next_day
    return s


def _amount_on(s: SimpleNamespace, nominal: date) -> Decimal:
    if s.next_amount is not None and nominal == s.next_day:
        return _money(s.next_amount)
    if s.final_amount is None:
        return _money(s.amount)
    return _money(occurrence_amount(s, nominal, s.final_day))


def _schedule_days(s: SimpleNamespace, first: date, last: date) -> List[date]:
    """The schedule's own days in ``[first, last]``, in order: back from its next
    occurrence by its cadence, and on from it while it runs (``_walk``)."""
    days = {d for d in _days_back(s, first) if d <= last}
    if s.runs_on:
        days.update(_walk(s, first, last))
    if s.end_date is not None:
        end = _naive(s.end_date).date()
        days = {d for d in days if d <= end}
    return sorted(days)


def _walk(s: SimpleNamespace, first: date, last: date) -> Set[date]:
    """The days in ``[first, last]`` its occurrences API gives: from its next one on,
    none when it has finished."""
    return {occ.date() for occ in iter_occurrences(
        s, datetime.combine(first, time()), datetime.combine(last + timedelta(days=1), time()))}


def _days_back(s: SimpleNamespace, first: date) -> Iterable[date]:
    """The next occurrence and the ones before it, newest first, from ``first`` on. A
    month-family entry with no day rule shown falls on its next occurrence's day."""
    year, month = s.next_day.year, s.next_day.month
    if s.cadence == RecurrenceFrequency.SEMI_MONTHLY:
        while (year, month) >= (first.year, first.month):
            for of_month in (s.semi_monthly_day_1, s.semi_monthly_day_2):
                day = _clamped(year, month, of_month)
                if first <= day <= s.next_day:
                    yield day
            year, month = shift_month(year, month, -1)
        return
    step = MONTH_STEP.get(s.cadence)
    day = s.next_day
    while day >= first:
        yield day
        if step:
            year, month = shift_month(year, month, -step)
            day = rule_date(s, year, month) or _clamped(year, month, s.next_day.day)
        else:
            day -= timedelta(days=7 if s.cadence == RecurrenceFrequency.WEEKLY else 14)
