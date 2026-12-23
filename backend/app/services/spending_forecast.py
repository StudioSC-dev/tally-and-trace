"""``GET /forecast/timeline?estimate=1`` (STU-979): the everyday spending nobody has
planned yet, dated and taken off the planned balances, with a likely range.

Three parts, each kept to itself:

- **What was spent**: services/everyday_spending.py sorts the caller's past entries, and
  the unposted ones of the forecast by the same rules.
- **What a month will be**: services/spending_estimate.py, arithmetic only, one currency
  at a time (the currency the spending was in, called its *source* below).
- **When it reaches cash**: here. A month is cut to its days in the window, less what is
  already planned of the same category, and spread evenly over them. Spending on a cash
  account leaves on the day. Spending on a card joins its statements, and only the
  statement settlement (``statements.statement_settler``) says what of it is paid and
  when: the estimate adds the difference between settling them with it and without it.

**What the caller saved** (STU-980, services/estimate_settings.py): the adjustment used
when none is sent, the categories and entries chosen for the past months, and the mode,
which only says whether a currency counts by default.

**Only what the caller sees.** Accounts are read as GET /accounts sends them. A card whose
payer they aren't shown, or that has none, is paid from no account: cash still leaves on
the due date, in the card's currency. One whose cycle they aren't shown, or that has
none, counts on the purchase day, with a note.

The planned figures are STU-977's and are never changed. An estimated statement lowers its
payer as a planned one does; what an overflow account would cover of it isn't shown.
Figures are exact until they are shown: a month's estimate is split into whole cents once,
then the parts of a reply are rounded so that they add up.
"""
from calendar import monthrange
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from itertools import accumulate
from types import SimpleNamespace
from typing import Dict, Iterable, List, NamedTuple, Optional, Tuple

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.access import (
    VIEW_ROLES, household_grants, readable_criterion, touches_accounts, viewable_account_ids,
)
from app.core.context import RequestContext
from app.core.redaction import LIMITED
from app.core.time import manila_day
from app.models.account import Account
from app.models.budget_entry import BudgetEntry
from app.models.transaction import Transaction, TransactionType
from app.services.estimate_settings import SavedChoices, saved_choices
from app.services.everyday_spending import (
    CARD, CASH, TRANSFER_FEES, EverydaySpending, Month, Rule, SortedEntry, account_kind,
    everyday_spending, paid_from,
)
from app.services.forecast import (
    FxCollector, Horizon, Projection, _card_entry_charges, _card_recurring_payments, _code,
    ordered_currencies, shared_events, timeline_by_currency,
)
from app.services.fx import FxRates, Rate
from app.services.recurrence import shift_month
from app.services.spending_estimate import (
    MAX_MONTHS, ZERO, Estimate, Purchase, cents, estimate, split_cents, surviving,
)
from app.services.statements import (
    load_close_overrides, load_due_overrides, resolve_cycle_fields, statement_close,
    statement_due_date, statement_settler,
)

DAY = timedelta(days=1)
ROUGH_MONTHS = 2  # up to here the figures are a rough guess


def timeline_with_estimate(db: Session, user, *, horizon: Horizon, adjust: Optional[int] = None,
                           tag_id: Optional[int] = None, fx: Optional[FxRates] = None,
                           account_id: Optional[int] = None) -> dict:
    """``timeline_by_currency`` for ``horizon``, unchanged, plus ``estimate``. A sent
    ``adjust``, 0 included, is used instead of the saved one and isn't saved."""
    saved = saved_choices(db, user)
    if adjust is None:
        adjust = saved.adjust
    ctx = RequestContext(db, user, fx=fx).bind()  # both halves read much the same
    try:
        def estimated(projection: Projection, rows: List[dict], start: datetime,
                      end: datetime) -> dict:
            if tag_id is not None:
                return _reply(adjust, [{
                    "currency": row["currency"], "status": "not_available", "reason": "tag",
                    "counts_by_default": False} for row in rows])
            return _Forecast(ctx, projection, rows, start, end, account_id, adjust, saved).reply()

        return timeline_by_currency(db, user.id, horizon=horizon, tag_id=tag_id, fx=fx,
                                    account_id=account_id, ctx=ctx, estimated=estimated)
    finally:
        ctx.unbind()


def _reply(adjust: int, by_currency: List[dict], balances: Iterable[dict] = (),
           fx: Optional[FxCollector] = None) -> dict:
    return {"adjust": adjust, "by_currency": by_currency, "balances": list(balances),
            "fx": (fx or FxCollector()).as_dict()}


class _Piece(NamedTuple):
    """Estimated spending on one account in one month: ``amount``, evenly over ``days``."""
    days: range  # counted from today, 0
    amount: Decimal


class _Source:
    """One currency's spending: its estimate, and where the estimated purchases go.
    Amounts are in that currency, before any conversion."""

    def __init__(self, currency: str, months: List[Month]):
        self.currency = currency
        self.months = months
        self.estimate: Optional[Estimate] = None
        self.pieces: Dict[Optional[int], List[_Piece]] = defaultdict(list)  # by account
        self.by_month: List[dict] = []
        self.cash = self.cards = self.later = self.on_cards = self.unconverted = ZERO
        self.notes: List[dict] = []


class _Forecast:
    """One request's estimate, over ``rows``, the planned ``by_currency`` rows."""

    def __init__(self, ctx: RequestContext, projection: Projection, rows: List[dict],
                 start: datetime, end: datetime, account_id: Optional[int], adjust: int,
                 saved: SavedChoices):
        self.ctx, self.db, self.money = ctx, ctx.db, projection.money
        self.projection, self.rows = projection, rows
        self.start, self.end = start, end
        self.first, self.last = start.date(), (end - DAY).date()
        self.days = [self.first + DAY * i for i in range((self.last - self.first).days + 1)]
        self.account_id, self.adjust, self.mode = account_id, adjust, saved.mode
        self.left_out_categories = saved.leave_out_categories
        self.fx = FxCollector()
        # What leaves each balance: {its currency: {source currency: [by day]}}.
        self.leaves: Dict[str, Dict[str, List[Decimal]]] = defaultdict(
            lambda: defaultdict(lambda: [ZERO] * len(self.days)))

        months = [shift_month(self.first.year, self.first.month, -i)
                  for i in range(MAX_MONTHS, 0, -1)]
        self.history = everyday_spending(self.db, ctx.user, months, account_id=account_id,
                                         today=self.first, planned_before=end, keep=saved.keep,
                                         leave_out=saved.leave_out,
                                         leave_out_categories=saved.leave_out_categories)
        self.accounts = self.history.accounts
        self.starts = self._first_months()
        if account_id is None:
            found = {*self.starts, *(row["currency"] for row in rows)}
        else:
            found = {row["currency"] for row in rows}
        self.sources = [
            _Source(c, [m for m in months if c in self.starts and m >= self.starts[c]])
            for c in ordered_currencies(found, projection.default, keep_default=False)]

    def reply(self) -> dict:
        planned = self._planned()
        for source in self.sources:
            if source.months:
                source.estimate = _estimate(self.history, source)
                self._spread(source, planned[source.currency])
        on_statements: Dict[int, Dict[str, List[_Piece]]] = defaultdict(dict)
        for source in self.sources:
            for account_id, pieces in source.pieces.items():
                self._place(source, account_id, pieces, on_statements)
        if on_statements:
            self._settle(on_statements)
        balances = [self._balance(row) for row in self.rows
                    if row["currency"] in self.leaves or any(
                        s.estimate and s.currency == row["currency"] for s in self.sources)]
        shown = {row["currency"] for row in self.rows}
        for currency, by_source in self.leaves.items():
            for source in self.sources:
                if currency not in shown and source.currency in by_source:
                    source.notes.append({"kind": "no_planned_balance", "currency": currency})
        return _reply(self.adjust, [self._explain(s) for s in self.sources], balances, self.fx)

    # --- History ----------------------------------------------------------------------------

    def _first_months(self) -> Dict[str, Month]:
        """Each currency's first full month: the one after its earliest posted entry the
        caller sees in the scope."""
        query = self.db.query(Transaction.currency, func.min(Transaction.transaction_date)).filter(
            readable_criterion(Transaction, self.ctx.user,
                               viewable_account_ids(self.db, self.ctx.user),
                               household_grants(self.db, self.ctx.user)),
            Transaction.is_posted.is_(True))
        if self.account_id is not None:
            query = query.filter(touches_accounts(
                Transaction, paid_from(self.account_id, self.accounts)))
        return {_code(currency): shift_month(day.year, day.month, 1)
                for currency, when in query.group_by(Transaction.currency)
                for day in (manila_day(when),)}

    # --- What a month still brings ----------------------------------------------------------

    def _planned(self) -> Dict[str, Dict[tuple, Decimal]]:
        """``{currency: {(category, month): amount}}`` of the unposted outflows that are
        in the planned forecast and would count as everyday spending (on a card, see
        ``_counts_as_planned``). One before today counts as today, as it does there; one
        stored on the last day may be the next day's in Manila, and isn't in a month here.
        One in a left-out category isn't listed, whatever group it counts in."""
        moves_cash = {e["origin"][1]: e for e in shared_events(
            self.ctx, self.start, self.end, keep_origin=True, detail=True)
            if e["origin"][0] is Transaction and e["legs"] and e["counts_as_cash"]}
        out: Dict[str, Dict[tuple, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
        for entry in self.history.planned:
            if entry.counted <= 0 or entry.account_id is None or entry.day > self.last:
                continue
            # A top-up or fee counts outside its own category, so go by the entry's.
            if entry.own_group.category_id in self.left_out_categories:
                continue
            if account_kind(self.accounts[entry.account_id]) == CARD:
                planned = self._counts_as_planned(entry.account_id)
            else:
                planned = entry.transaction_id in moves_cash
            currency = _code(self.accounts[entry.account_id]["currency"])
            event = moves_cash.get(entry.transaction_id)
            if event is not None and event["type"] == TransactionType.DEBIT.value:
                # What the planned balance loses: a limited row's own amount may be another.
                amount = -event["amount"]
            else:
                amount = self.money.to(entry.counted, entry.currency, currency)[0]
            if planned and amount is not None:
                day = max(entry.day, self.first)
                out[currency][(entry.group, (day.year, day.month))] += amount
        return out

    def _counts_as_planned(self, card_id: int) -> bool:
        """Whether a planned purchase on the card is taken off the estimate: it lowers a
        planned balance, now or on a statement due after the window (STU-977 bills the
        card and the caller sees who pays it). With a payer they aren't shown it always
        is, whatever that account is, so the estimate tells nothing of it."""
        card = self.accounts[card_id]
        if self._hides_payer(card):
            return True
        payer = self._payer(card)
        return (card_id in self.projection.names and self._cycle(card) is not None
                and payer is not None
                and self.money.fx.rate(card["currency"], payer["currency"]) is not None)

    def _hides_payer(self, card: dict) -> bool:
        """Whether who pays the card is kept from the caller: only its owner and admins
        are told, and an admin may be told the id of an account they don't see."""
        payer_id = card.get("payment_account_id")
        return (not card["permissions"]["can_edit_settings"]
                or (payer_id is not None and payer_id not in self.accounts))

    def _spread(self, source: _Source, planned: Dict[tuple, Decimal]) -> None:
        """Cut each month to its days in the window, take off what is planned, and split
        what is left, in whole cents, over the accounts."""
        change = 1 + Decimal(self.adjust) / 100
        for (year, month), days in _months_of(self.days):
            whole = source.estimate.month(month) * change
            part = change * len(days) / monthrange(year, month)[1]
            by_category: Dict[tuple, Dict[Optional[int], Decimal]] = defaultdict(dict)
            for (account_id, category), amount in source.estimate.by_pair(month).items():
                by_category[category][account_id] = amount * part
            left: Dict[Optional[int], Decimal] = defaultdict(Decimal)
            taken = ZERO
            for category, by_account in by_category.items():
                total = sum(by_account.values(), ZERO)
                off = min(total, planned.get((category, (year, month)), ZERO))
                taken += off
                for account_id, amount in by_account.items():
                    left[account_id] += amount * (total - off) / total
            purchases = cents(sum(left.values(), ZERO))
            for account_id, amount in zip(left, split_cents(purchases, list(left.values()))):
                if amount:
                    source.pieces[account_id].append(_Piece(days, amount))
            source.by_month.append({
                "month": f"{year:04d}-{month:02d}", "estimate": _shown(whole),
                "planned": _shown(taken), "purchases": _shown(purchases)})

    # --- When it reaches cash ---------------------------------------------------------------

    def _payer(self, card: dict) -> Optional[dict]:
        """The cash account that pays the card, when the caller sees it."""
        payer = self.accounts.get(card.get("payment_account_id"))
        return payer if payer is not None and account_kind(payer) == CASH else None

    @staticmethod
    def _cycle(card: dict) -> Optional[tuple]:
        return resolve_cycle_fields(SimpleNamespace(**{k: card.get(k) for k in (
            "billing_cycle_start", "due_date", "days_until_due_date")}))

    def _place(self, source: _Source, account_id: Optional[int], pieces: List[_Piece],
               on_statements: Dict[int, Dict[str, List[_Piece]]]) -> None:
        """Take one account's purchases off cash on the day, or leave them for its
        statements."""
        account = self.accounts.get(account_id)
        currency = source.currency if account is None else _code(account["currency"])
        if account is not None and account_kind(account) == CARD:
            if self._cycle(account) and self._rate(source.currency, currency) is not None:
                on_statements[account_id][source.currency] = pieces
                return
            source.notes.append({"kind": "card_on_purchase_day", "account_id": account_id,
                                 "account_name": account["name"]})
            currency = source.currency
        moved = [(day, piece.amount / len(piece.days)) for piece in pieces for day in piece.days]
        source.cash += sum((piece.amount for piece in pieces), ZERO)
        self._leave(source, currency, moved)

    def _rate(self, base, quote) -> Optional[Decimal]:
        """The stored rate, noted as used; None without one."""
        rate: Optional[Rate] = self.money.fx.rate(base, quote)
        self.fx.meta.add(rate)
        return None if rate is None else rate.rate

    def _leave(self, source: _Source, currency: str, moved: List[Tuple[int, Decimal]]) -> None:
        """Take ``moved``, by day in the source's currency, off ``currency``'s balance;
        with no rate stored it is only counted, as unconverted."""
        rate = self._rate(source.currency, currency)
        if rate is None:
            source.unconverted += sum((amount for _, amount in moved), ZERO)
            self.fx.meta.add_unconverted()
            return
        by_day = self.leaves[currency][source.currency]
        for day, amount in moved:
            by_day[day] += amount * rate

    def _settle(self, on_statements: Dict[int, Dict[str, List[_Piece]]]) -> None:
        """Settle the cards' statements without the estimated purchases, then with each
        source's added in turn. What each adds to a statement is cash on its due date,
        through the last statement that holds an estimated purchase; what it doesn't
        add, a planned payment or a credit absorbs."""
        db, start = self.db, self.start
        cards = {a.id: a for a in self.ctx.accounts if a.id in on_statements}
        missing = set(on_statements) - set(cards)  # deactivated ones
        if missing:
            cards.update((a.id, a) for a in db.query(Account).filter(Account.id.in_(missing)))
        dues, closes = load_due_overrides(db, list(cards)), load_close_overrides(db, list(cards))
        last_close: Dict[int, date] = {}
        end = start
        for card_id, card in cards.items():
            day = self.days[max(p.days[-1] for ps in on_statements[card_id].values() for p in ps)]
            last_close[card_id] = statement_close(card, day, closes=closes[card_id])
            end = max(end, DAY + statement_due_date(
                card, day, due_overrides=dues[card_id], closes=closes[card_id]))

        entries = db.query(BudgetEntry).filter(
            readable_criterion(BudgetEntry, self.ctx.user, viewable_account_ids(db, self.ctx.user),
                               household_grants(db, self.ctx.user)),
            BudgetEntry.account_id.in_(list(cards)), BudgetEntry.is_active.is_(True),
            BudgetEntry.transfer_to_account_id.is_(None)).order_by(BudgetEntry.id).all()
        charges = _card_entry_charges(db, entries, cards, start, end, None, money=self.money)
        settle = statement_settler(
            db, list(cards.values()), start, end, fx=self.money.fx,
            viewable_ids=viewable_account_ids(db, self.ctx.user, roles=VIEW_ROLES),
            recurring_payments=_card_recurring_payments(db, cards, start, end, self.money),
            hides_received=lambda row: self.ctx.redactor.view(row) == LIMITED,
            # The timeline has stored what its own cards closed. The others are only read.
            catch_up=False)

        before = _owed(settle(charges))
        for source in self.sources:
            mine = {i: by_source[source.currency] for i, by_source in on_statements.items()
                    if source.currency in by_source}
            if not mine:
                continue
            rates = {}
            for card_id, pieces in mine.items():
                rates[card_id] = self._rate(source.currency, cards[card_id].currency)
                source.on_cards += sum((piece.amount for piece in pieces), ZERO)
                charges[card_id] = [*charges.get(card_id, ()), *(SimpleNamespace(
                    transaction_date=datetime.combine(self.days[day], time()),
                    amount=piece.amount / len(piece.days) * rates[card_id],
                    transaction_type=TransactionType.DEBIT)
                    for piece in pieces for day in piece.days)]
            after = _owed(settle(charges))
            paid: Dict[int, List[Tuple[int, Decimal]]] = defaultdict(list)
            for (card_id, close, due), amount in after.items():
                added = amount - before.get((card_id, close, due), ZERO)
                if card_id not in mine or close > last_close[card_id] or not added:
                    continue
                added /= rates[card_id]
                if due > self.last:
                    source.later += added
                else:
                    source.cards += added
                    paid[card_id].append((max((due - self.first).days, 0), added))
            for card_id, moved in paid.items():
                payer = self._payer(self.accounts[card_id]) or self.accounts[card_id]
                self._leave(source, _code(payer["currency"]), moved)
            before = after

    # --- The reply --------------------------------------------------------------------------

    def _spent_by_day(self, source: _Source) -> List[Decimal]:
        by_day = [ZERO] * len(self.days)
        for pieces in source.pieces.values():
            for piece in pieces:
                for day in piece.days:
                    by_day[day] += piece.amount / len(piece.days)
        return list(accumulate(by_day))

    def _widths(self, source: _Source) -> List[Decimal]:
        """How far off the source's spending from today through each day may be, whatever
        ``adjust`` and the planned entries take off it."""
        share = [Decimal(1) / monthrange(d.year, d.month)[1] for d in self.days]
        unchanged = accumulate(source.estimate.month(d.month) * part
                               for d, part in zip(self.days, share))
        return [source.estimate.width(h, so_far) for h, so_far in zip(accumulate(share), unchanged)]

    def _balance(self, row: dict) -> dict:
        planned = [Decimal(str(day["balance"])) for day in row["daily_balances"]]
        gone = [ZERO] * len(planned)
        width = [ZERO] * len(planned)
        for source in self.sources:
            by_day = self.leaves.get(row["currency"], {}).get(source.currency)
            if by_day is None:
                continue
            for i, (cash, spent, off) in enumerate(zip(
                    accumulate(by_day), self._spent_by_day(source), self._widths(source))):
                gone[i] += cash
                if spent:
                    width[i] += off * cash / spent
        days = []
        for day, balance, cash, off in zip(self.days, planned, gone, width):
            middle = balance - cash
            days.append({"date": day.isoformat(), "estimated": _shown(middle),
                         "low": _shown(middle - off),
                         "high": min(_shown(middle + off), float(balance))})

        def below(key: str) -> Optional[str]:
            return next((day["date"] for day in days if day[key] < 0), None)

        planned_short = row["shortfall"] or any(balance < 0 for balance in planned)
        return {"currency": row["currency"], "days": days,
                "estimated_below_zero_on": below("estimated"), "low_below_zero_on": below("low"),
                "estimate_only_shortfall": below("estimated") is not None and not planned_short}

    def _explain(self, source: _Source) -> dict:
        out = {"currency": source.currency}
        if source.estimate is None:
            start = self.starts.get(source.currency)
            return {**out, "status": "not_enough_history", "starts_on": (
                None if start is None else date(*shift_month(*start, 1), 1).isoformat()),
                "counts_by_default": False}
        found = source.estimate
        used = [e for e in self.history.entries
                if e.currency == source.currency and _month(e.day) in source.months]
        by_id = {e.transaction_id: e for e in used}
        # Two rounded first, together what the balance is lowered by; the rest is shared
        # between the other two, so the parts add up to the purchases.
        total = sum((p.amount for pieces in source.pieces.values() for p in pieces), ZERO)
        lowers = cents(source.cash + source.cards)
        later, absorbed = split_cents(total - lowers, [
            source.later, source.on_cards - source.cards - source.later])
        status = "rough_guess" if found.months <= ROUGH_MONTHS else "ok"
        return {
            **out,
            "status": status,
            "counts_by_default": self.mode == "on" or (self.mode == "default" and status == "ok"),
            "months_used": found.months,
            "everyday_level": _shown(found.level),
            "one_off_share": _shown(found.share),
            "one_offs": [{
                "transaction_id": p.id, "date": by_id[p.id].day.isoformat(),
                "amount": _shown(p.amount), "account_id": p.account,
                "category_id": p.category.category_id, "category": p.category.name,
            } for p in found.one_offs],
            "categories": _categories(found),
            "left_out": _left_out(used),
            "monthly_repeats": _monthly_repeats(used),
            "months": source.by_month,
            "purchases": {
                "total": _shown(total),
                "cash": _shown(source.cash),
                "cards_in_period": _shown(lowers - cents(source.cash)),
                "still_owed_on_cards": _shown(later),
                "absorbed": _shown(absorbed),
                "unconverted": _shown(source.unconverted),
            },
            "notes": source.notes,
        }


def _shown(amount: Decimal) -> float:
    return float(cents(amount))


def _month(day: date) -> Month:
    return day.year, day.month


def _months_of(days: List[date]) -> Iterable[Tuple[Month, range]]:
    """The months ``days`` are in, each with the positions of its days."""
    start = 0
    for i, day in enumerate(days):
        if i + 1 == len(days) or _month(days[i + 1]) != _month(day):
            yield _month(day), range(start, i + 1)
            start = i + 1


def _owed(events: List[dict]) -> Dict[tuple, Decimal]:
    """``{(card id, close, due): owed}`` of statement payables."""
    return {(e["source_id"], e["statement_close"].date(),
             e.get("original_date", e["date"]).date()): -e["amount"] for e in events}


def _estimate(history: EverydaySpending, source: _Source) -> Estimate:
    at = {month: i for i, month in enumerate(source.months)}
    purchases = [Purchase(e.transaction_id, at[_month(e.day)], e.group, e.account_id, e.counted)
                 for e in history.entries
                 if e.currency == source.currency and e.counted > 0 and _month(e.day) in at]
    net = {(group, at[month]): amount
           for group, by_month in history.totals.get(source.currency, {}).items()
           for month, amount in by_month.items() if month in at}
    return estimate(surviving(purchases, net), [month for _, month in source.months])


def _categories(found: Estimate) -> List[dict]:
    """What each category adds to a usual month: its part of the everyday level, and of
    the one-off share. The largest first."""
    parts: Dict[tuple, List[Decimal]] = defaultdict(lambda: [ZERO, ZERO])
    for column, amount, by_pair in ((0, found.level, found.everyday_by_pair),
                                    (1, found.share, found.one_offs_by_pair)):
        for (_, category), share in zip(by_pair, split_cents(cents(amount), list(by_pair.values()))):
            parts[category][column] += share
    return [{"kind": category.kind, "category_id": category.category_id, "name": category.name,
             "everyday": _shown(everyday), "one_offs": _shown(one_offs)}
            for category, (everyday, one_offs) in sorted(
                parts.items(), key=lambda kv: (-sum(kv[1]), kv[0].kind, kv[0].name,
                                               kv[0].category_id or 0))
            if everyday or one_offs]


def _monthly_repeats(entries: List[SortedEntry]) -> List[dict]:
    """The entries taken out as monthly repeats, oldest first: those a "keep" brings back."""
    found = [e for e in entries if e.rule == Rule.REPEATED]
    return [{
        "transaction_id": e.transaction_id, "date": e.day.isoformat(),
        "amount": _shown(e.amount), "account_id": e.account_id,
        "category_id": e.own_group.category_id, "category": e.own_group.name,
    } for e in sorted(found, key=lambda e: (e.day, e.transaction_id))]


def _left_out(entries: List[SortedEntry]) -> List[dict]:
    """The entries the rules took out, by rule. One whose fee alone counts is left out
    without it; a top-up, or money back, counts and isn't."""
    found: Dict[Rule, List[Decimal]] = defaultdict(list)
    for entry in entries:
        if entry.rule is not None and (not entry.counted or entry.group == TRANSFER_FEES):
            found[entry.rule].append(entry.amount)
    return [{"reason": rule.name.lower(), "entries": len(found[rule]),
             "amount": _shown(sum(found[rule], ZERO))} for rule in sorted(found)]
