"""What counts as everyday spending (STU-978, services/everyday_spending.py).

Rows are written straight to the database, so a test can hold any stored fact, one the
API would refuse to change included. Every figure is made up. The clock is pinned to
10 June 2027 (Manila), so January to May 2027 are full. Skips without a database.
"""
import re
from datetime import date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import event

from app.core.redaction import Redactor
from app.models.account import Account
from app.models.allocation import Allocation
from app.models.budget_entry import BudgetEntry
from app.models.card_statement_close_override import CardStatementCloseOverride
from app.models.category import Category
from app.models.payment_date_override import PaymentDateOverride
from app.models.tag import Tag, account_tags, transaction_tags
from app.models.transaction import Transaction
from app.models.user import User
from app.services.everyday_spending import Rule, everyday_spending
from app.services import forecast
from app.tests.conftest import (
    API, PRIVATE, hh_household, hh_tag_share, sw_db_reachable, sw_share,
)
from app.tests.fixtures.realistic import pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

NOW = datetime(2027, 6, 10, 2, 0)  # naive UTC, 10:00 in Manila
MONTHS = [(2027, m) for m in range(1, 6)]
MAY = [(2027, 5)]
WALLETS, FEES = "Money to wallets", "Transfer fees"
NONE, SHARED = "No category", "Other shared spending"


def _at(day):
    """A stored date: ``"05-03"`` is 3 May 2027 at noon in Manila."""
    return datetime.fromisoformat(f"2027-{day}T04:00:00") if isinstance(day, str) else day


class Book:
    """One person's records, and what the function says of them."""

    def __init__(self, db, who):
        self.db, self.who, self.id = db, who, who["id"]
        self.bank = self.account("Bank")
        self.food = self.category("Food")

    def add(self, model, **values):
        row = model(user_id=self.id, **values)
        self.db.add(row)
        self.db.commit()
        return row.id

    def account(self, name, kind="checking", currency="PHP", **extra):
        return self.add(Account, name=name, account_type=kind, currency=currency,
                        balance=0, **extra)

    def wallet(self, name="Wallet", currency="PHP"):
        return self.account(name, currency=currency, is_spending_wallet=True)

    def category(self, name, kind="expense"):
        return self.add(Category, name=name, kind=kind, is_expense=kind == "expense")

    def row(self, kind, amount, day, account=None, currency="PHP", **extra):
        return self.add(Transaction, **{
            "transaction_type": kind, "amount": Decimal(str(amount)),
            "transaction_date": _at(day), "account_id": account or self.bank,
            "currency": currency, "is_posted": True, "description": "Made up",
            # As the app keeps it on every row.
            "is_recurring": extra.get("budget_entry_id") is not None, **extra})

    def buy(self, amount, day, account=None, **extra):
        return self.row("debit", amount, day, account, **extra)

    def credit(self, amount, day, account=None, **extra):
        return self.row("credit", amount, day, account, **extra)

    def move(self, amount, day, target, source=None, fee=0, **extra):
        source = source or self.bank
        return self.row("transfer", amount, day, source, transfer_from_account_id=source,
                        transfer_to_account_id=target, transfer_fee=fee, **extra)

    def entry(self, amount, next_day, **extra):
        nominal = next_day if isinstance(next_day, str) and len(next_day) > 5 else f"2027-{next_day}"
        return self.add(BudgetEntry, **{
            "name": "Made up bill", "entry_type": "expense", "amount": amount,
            "currency": "PHP", "cadence": "monthly", "account_id": self.bank,
            "next_occurrence": datetime.fromisoformat(nominal), **extra})

    def forced(self, entry, nominal, effective):
        self.db.add(PaymentDateOverride(
            budget_entry_id=entry, occurrence_date=date.fromisoformat(f"2027-{nominal}"),
            effective_date=date.fromisoformat(f"2027-{effective}")))
        self.db.commit()

    def sorted(self, months=MONTHS, **kwargs):
        return _sorted(self.db, self.who, months, **kwargs)

    def rules(self, *ids, **kwargs):
        """The rule that took each of ``ids`` out, None for one that counts."""
        found = {e.transaction_id: e.rule for e in self.sorted(**kwargs).entries}
        return [found[i] for i in ids]


def _sorted(db, who, months=MONTHS, **kwargs):
    db.expire_all()
    return everyday_spending(db, db.get(User, who["id"]), months, **kwargs)


def _totals(result):
    """``{(currency, group name, month): amount}``."""
    return {(currency, group.name, month): amount
            for currency, groups in result.totals.items()
            for group, by_month in groups.items()
            for (_, month), amount in by_month.items()}


@pytest.fixture
def book(sw_client, sw_db, sw_people, monkeypatch):
    who = sw_people("Alice", "Owner")
    pin_clock(monkeypatch, NOW)
    return Book(sw_db, who)


@pytest.fixture
def viewer(book, sw_people):
    """A viewer of the book's bank account."""
    who = sw_people("Vic", "Viewer")
    sw_share(book.db, book.bank, who["id"], "viewer")
    return who


# --- AC1 -------------------------------------------------------------------------------------


def test_each_rule(book):
    card = book.account("Card", "credit")
    loan = book.account("Loan", "loan")
    savings = book.account("Savings")
    pay = book.category("Pay", "income")
    income = book.credit(9_000, "05-01", category_id=pay)
    card_payment = book.move(500, "05-02", card, fee=15)
    loan_payment = book.move(700, "05-03", loan, fee=70, loan_payment_kind="scheduled")
    misfiled = book.buy(11, "05-03", category_id=pay)
    linked = book.buy(61, "05-04", budget_entry_id=book.entry(60, "06-04"))
    book.entry(80, "06-06")
    scheduled = book.buy(80, "05-06")
    repeats = [book.buy(90, f"{m:02}-15") for m in (3, 4, 5)]
    own_move = book.move(400, "05-08", savings, fee=5)
    left_out = book.buy(33, "05-09")
    ordinary = book.buy(120, "05-10", category_id=book.food)
    result = book.sorted(leave_out=[left_out])
    assert {e.transaction_id: e.rule for e in result.entries} == {
        income: Rule.NOT_SPENDING, card_payment: Rule.NOT_SPENDING,
        loan_payment: Rule.NOT_SPENDING, misfiled: Rule.NOT_SPENDING, linked: Rule.LINKED,
        scheduled: Rule.SCHEDULED, **{r: Rule.REPEATED for r in repeats},
        own_move: Rule.OWN_MOVE, left_out: Rule.LEFT_OUT, ordinary: None}
    # The fees of the card payment and the move, and the one ordinary purchase.
    assert _totals(result) == {("PHP", FEES, 5): 20, ("PHP", "Food", 5): 120}
    assert [int(r) for r in Rule] == [1, 2, 3, 4, 5, 6]


def test_first_rule_decides(book):
    card = book.account("Card", "credit")
    savings, wallet = book.account("Savings"), book.wallet()
    pay = book.category("Pay", "income")
    entry = book.entry(60, "06-04")
    book.entry(70, "06-08", transfer_to_account_id=savings)
    book.entry(90, "06-15")
    book.entry(45, "06-20", account_id=wallet)
    one_two = book.buy(60, "05-04", category_id=pay, budget_entry_id=entry)
    book.entry(310, "06-22", transfer_to_account_id=card)
    card_linked = book.move(300, "05-02", card, fee=9, budget_entry_id=entry)
    card_scheduled = book.move(310, "05-22", card, fee=8)
    card_repeats = [book.move(320, f"{m:02}-27", card, fee=2) for m in (3, 4, 5)]
    two_three = book.buy(60, "05-05", budget_entry_id=entry)
    three_four = [book.buy(90, f"{m:02}-15") for m in (3, 4, 5)]
    three_five = book.move(70, "05-08", savings, fee=3)
    three_wallet = book.buy(45, "05-20", wallet)
    four_five = [book.buy(20, f"{m:02}-25", wallet) for m in (3, 4, 5)]
    five_six = book.move(1_000, "05-12", wallet, fee=10)
    choices = dict(leave_out=[one_two, card_linked, card_scheduled, two_three, *three_four, three_five,
                              *four_five, five_six])
    assert book.rules(one_two, card_linked, two_three, **choices) == [
        Rule.NOT_SPENDING, Rule.LINKED, Rule.LINKED]
    assert book.rules(*three_four, three_five, three_wallet, **choices) == [Rule.SCHEDULED] * 5
    assert book.rules(*four_five, five_six, **choices) == [Rule.REPEATED] * 3 + [Rule.LEFT_OUT]
    # The fee rule 1 counts and the top-up rule 5 counts are still taken out by rules 2,
    # 3 and 6. Rule 4 never reaches a card payment's fee.
    assert book.rules(card_scheduled, *card_repeats, **choices) == [
        Rule.SCHEDULED, *[Rule.NOT_SPENDING] * 3]
    assert _totals(book.sorted(**choices)) == {("PHP", FEES, m): 2 for m in (3, 4, 5)}
    assert _totals(book.sorted())[("PHP", WALLETS, 5)] == 1_010


def test_unposted_entries_sorted_by_the_same_rules(book):
    """``planned_before`` (STU-979): what the forecast still has to come, sorted too."""
    card = book.account("Card", "credit")
    posted = book.buy(120, "05-10", category_id=book.food)
    repeats = [book.buy(90, f"{m:02}-15") for m in (4, 5)]
    book.entry(80, "06-20")
    before = book.sorted()
    unposted = dict(is_posted=False)
    plain = book.buy(50, "06-12", category_id=book.food, **unposted)
    overdue = book.buy(7, "05-20", **unposted)
    scheduled = book.buy(80, "06-20", **unposted)
    third = book.buy(90, "06-15", **unposted)
    payment = book.move(300, "06-25", card, fee=5, **unposted)
    book.buy(60, "07-01", **unposted)  # stored on the first day not asked for

    # Unasked for, or as a part of the months' own result, they are not there.
    assert book.sorted() == before and before.planned == ()
    found = book.sorted(planned_before=datetime(2027, 7, 1))
    assert (found.months, found.totals, found.entries) == (
        before.months, before.totals, before.entries)
    assert [e.transaction_id for e in found.entries] == [posted, *repeats]
    assert [(e.transaction_id, e.rule, e.counted) for e in found.planned] == [
        (plain, None, 50), (overdue, None, 7), (scheduled, Rule.SCHEDULED, 0),
        (third, Rule.REPEATED, 0), (payment, Rule.NOT_SPENDING, 5)]


# --- AC2 -------------------------------------------------------------------------------------


def test_linked_unlinked_and_deleted_schedules(book, viewer, sw_people):
    entry = book.entry(60, "06-04")
    linked = book.buy(60, "05-04", budget_entry_id=entry)
    unlinked = book.buy(60, "04-05")
    gone = [book.buy(75, day) for day in ("03-09", "04-10", "05-10")]
    loan = book.account("Loan", "loan")
    on_loan = book.buy(12, "05-11", loan)
    result = book.sorted()
    assert [(e.transaction_id, e.rule) for e in result.entries] == [
        (linked, Rule.LINKED), (unlinked, Rule.SCHEDULED), *((g, Rule.REPEATED) for g in gone),
        (on_loan, Rule.LINKED)]
    assert result.totals == {}

    # An editor sees the recurring mark but not the link: enough, whatever the amount.
    # A viewer gets neither, so only the amount and date can tell.
    editor = sw_people("Bea", "Partner")
    sw_share(book.db, book.bank, editor["id"], "editor")
    varied = book.buy(66, "03-20", budget_entry_id=entry)
    # The marked one of 4 May fills its occurrence, so another 60 beside it counts.
    beside = book.buy(60, "05-05")
    # One just before the months fills its occurrence too.
    book.buy(45, "04-30", budget_entry_id=book.entry(45, "2027-06-30"))
    after = book.buy(45, "05-01")

    def seen(who, months=MONTHS):
        return {e.transaction_id: e.rule for e in _sorted(book.db, who, months).entries}

    rules = seen(editor)
    assert [rules[i] for i in (linked, varied, beside)] == [Rule.LINKED, Rule.LINKED, None]
    assert seen(editor, MAY)[after] is None
    rules = seen(viewer)
    assert [rules[i] for i in (linked, varied, beside)] == [Rule.SCHEDULED, None, None]


def test_scheduled_match_boundaries(book, viewer, sw_client, sw_people):
    db = book.db
    savings = book.account("Savings")
    book.entry(100, "06-10")
    at_three, at_four = book.buy(100, "05-13"), book.buy(100, "04-14")
    before_three, before_four = book.buy(100, "03-07"), book.buy(100, "02-06")
    foreign, other_amount = book.buy(100, "01-10", currency="USD"), book.buy("100.01", "01-10")
    elsewhere = book.buy(100, "01-10", savings)
    refund = book.credit(100, "01-10", category_id=book.food)
    assert book.rules(at_three, before_three) == [Rule.SCHEDULED] * 2
    assert book.rules(at_four, before_four, foreign, other_amount, elsewhere, refund) == [None] * 6

    # A transfer needs a transfer schedule with both its accounts, both seen.
    book.entry(200, "06-20", transfer_to_account_id=savings)
    moved = book.move(200, "05-20", savings, fee=4)
    purchase = book.buy(200, "05-20")
    other_way = book.move(200, "04-20", book.bank, source=savings)
    assert book.rules(moved, purchase, other_way) == [Rule.SCHEDULED, None, Rule.OWN_MOVE]
    seen = {e.transaction_id: e for e in _sorted(db, viewer).entries}
    assert (seen[moved].rule, seen[moved].counted) == (None, 204)

    # A moved date, and a last payment of another amount.
    late = book.entry(300, "04-10")
    book.forced(late, "04-10", "04-20")
    on_moved, on_nominal = book.buy(300, "04-22"), book.buy(300, "04-09")
    assert book.rules(on_moved, on_nominal) == [Rule.SCHEDULED, None]
    book.entry(400, "04-12", final_amount=401, end_mode="after_occurrences", max_occurrences=2)
    first, last = book.buy(400, "04-12"), book.buy(401, "05-12")
    usual_on_last, last_on_first = book.buy(400, "05-12"), book.buy(401, "04-12")
    assert book.rules(first, last, usual_on_last, last_on_first) == [
        Rule.SCHEDULED, Rule.SCHEDULED, None, None]
    # A viewer isn't told how many are left, but a next amount of its own is the last one.
    book.entry(410, "04-12", final_amount=411, end_mode="after_occurrences", max_occurrences=1)
    final, past_it = book.buy(411, "04-12"), book.buy(410, "05-12")
    assert book.rules(final, past_it) == [Rule.SCHEDULED, None]
    seen = {e.transaction_id: e.rule for e in _sorted(db, viewer).entries}
    assert [seen[i] for i in (final, past_it)] == [Rule.SCHEDULED, None]
    # A finished one keeps its last occurrence as its next.
    book.entry(500, "05-14", final_amount=501, end_mode="after_occurrences", max_occurrences=0,
               is_active=False)
    ended = [book.buy(501, "05-14"), book.buy(500, "04-14"), book.buy(500, "05-15")]
    assert book.rules(*ended) == [Rule.SCHEDULED, Rule.SCHEDULED, None]

    # An occurrence just outside the months.
    book.entry(600, "2027-06-30")
    first_of_may = book.buy(600, "05-01")
    assert book.rules(first_of_may, months=MAY) == [Rule.SCHEDULED]

    # 26 February is the last weekday; 28 February is the month's last day.
    book.entry(700, "05-31", day_rule="last_weekday")
    by_rule = book.buy(700, "02-23")
    assert book.rules(by_rule) == [Rule.SCHEDULED]
    # Semi-monthly on the 8th and 24th.
    book.entry(800, "06-08", cadence="semi_monthly", semi_monthly_day_1=8, semi_monthly_day_2=24)
    twice = [book.buy(800, "05-08"), book.buy(800, "04-24"), book.buy(800, "04-16")]
    assert book.rules(*twice) == [Rule.SCHEDULED, Rule.SCHEDULED, None]
    # A viewer gets neither rule, so the dates only those give match nothing.
    seen = {e.transaction_id: e.rule for e in _sorted(db, viewer).entries}
    assert [seen[i] for i in (by_rule, *twice)] == [None] * 4
    assert seen[at_three] == Rule.SCHEDULED

    # Weekly and two-weekly ones step back by days, quarterly by three months.
    book.entry(900, "06-14", cadence="weekly")
    book.entry(910, "06-14", cadence="biweekly")
    book.entry(920, "06-14", cadence="quarterly")
    weekly = [book.buy(900, "05-10"), book.buy(910, "05-17"), book.buy(910, "05-10"),
              book.buy(920, "03-14"), book.buy(920, "04-14")]
    assert book.rules(*weekly) == [Rule.SCHEDULED, Rule.SCHEDULED, None, Rule.SCHEDULED, None]
    # Nothing is due after the end date.
    book.entry(930, "04-14", end_mode="on_date", end_date=datetime(2027, 4, 30))
    ends = [book.buy(930, "04-14"), book.buy(930, "05-14")]
    assert book.rules(*ends) == [Rule.SCHEDULED, None]

    # With no day rule the next occurrence's day dates the ones before it.
    book.entry(940, "05-31")
    assert book.rules(book.buy(940, "04-03")) == [Rule.SCHEDULED]
    # From it on the dates are those the API gives, which stay on the 28th after February.
    old = book.entry(950, "01-31")
    listed = sw_client.get(f"{API}/budget-entries/{old}/occurrences", headers=book.who["headers"])
    days = [date.fromisoformat(o["effective_date"]) for o in listed.json()["occurrences"]]
    days = [d for d in days if d < date(2027, 6, 1)]
    assert [(d.month, d.day) for d in days] == [(1, 31), (2, 28), (3, 28), (4, 28), (5, 28)]

    def beside(days_off):
        return [book.buy(950, f"{d + timedelta(days=days_off):%m-%d}") for d in days[:4]]

    three_before, four_after = beside(-3), beside(4)
    assert book.rules(*three_before) == [Rule.SCHEDULED] * 4
    assert Rule.SCHEDULED not in book.rules(*four_after)
    book.entry(960, "01-31", final_amount=961, end_mode="after_occurrences", max_occurrences=3)
    assert book.rules(book.buy(961, "03-25")) == [Rule.SCHEDULED]

    # A card's moved statement close dates its installments, past ones too, for those who
    # see both the move and that the schedule follows the close.
    card = book.account("Card", "credit", billing_cycle_start=20)
    db.add(CardStatementCloseOverride(account_id=card, cycle_month=date(2027, 5, 1),
                                      close_date=date(2027, 5, 27)))
    db.commit()
    plan = dict(account_id=card, anchor_day=20, end_mode="after_occurrences", max_occurrences=3)
    book.entry(970, "06-20", **plan)
    book.entry(980, "06-20", account_id=card, anchor_day=20)
    on_close, on_usual = book.buy(970, "05-29", card), book.buy(970, "05-18", card)
    untied = book.buy(980, "05-18", card)
    editor, tagged = sw_people("Bea", "Partner"), sw_people("Tam", "Tagged")
    sw_share(db, card, viewer["id"], "viewer")
    sw_share(db, card, editor["id"], "editor")
    # Tam made one on the card, and sees the card by tag alone now: no closes.
    household = hh_household(db, book.who)
    db.execute(account_tags.insert().values(account_id=card, tag_id=household))
    hh_tag_share(db, book.who, tagged)
    made = Book(db, tagged)
    made.entry(990, "06-20", **plan)
    by_tag = [made.buy(990, "05-29", card), made.buy(990, "05-18", card)]

    def seen_by(who, *ids):
        found = {e.transaction_id: e.rule for e in _sorted(db, who).entries}
        return [found[i] for i in ids]

    for who in (book.who, editor):
        assert seen_by(who, on_close, on_usual, untied) == [Rule.SCHEDULED, None, Rule.SCHEDULED]
    assert seen_by(viewer, on_close, on_usual, untied) == [None, Rule.SCHEDULED, Rule.SCHEDULED]
    assert seen_by(tagged, *by_tag) == [None, Rule.SCHEDULED]


def test_one_entry_per_occurrence(book, sw_client, sw_people):
    book.entry(100, "06-10")
    near, far = book.buy(100, "05-11"), book.buy(100, "05-08")
    assert book.rules(near, far) == [Rule.SCHEDULED, None]

    # Equal gaps: the lowest transaction id.
    book.entry(200, "06-10")
    first, second = book.buy(200, "05-12"), book.buy(200, "05-08")
    assert book.rules(first, second) == [Rule.SCHEDULED, None]
    # Then the earliest occurrence, which leaves the later one for the other row.
    book.entry(300, "06-12")
    book.entry(300, "06-08")
    between, after = book.buy(300, "05-10"), book.buy(300, "05-14")
    assert book.rules(between, after) == [Rule.SCHEDULED, Rule.SCHEDULED]

    # Overlapping windows: 12 May takes the occurrence of 12 May, and 14 May has none left.
    book.entry(400, "06-10")
    book.entry(400, "06-12")
    twelfth, fourteenth = book.buy(400, "05-12"), book.buy(400, "05-14")
    assert book.rules(twelfth, fourteenth) == [Rule.SCHEDULED, None]

    # One a linked entry fills takes out nothing else, in the months or just outside.
    filled = book.entry(500, "06-10")
    book.buy(480, "05-09", budget_entry_id=filled)
    again = book.buy(500, "05-10")
    early = book.entry(600, "2027-06-30")
    book.buy(590, "04-29", budget_entry_id=early)
    in_may = book.buy(600, "05-01")
    assert book.rules(again, in_may, months=MAY) == [None, None]
    # So does a row recorded for an occurrence still ahead of the schedule.
    ahead = book.entry(700, "05-10")
    book.buy(700, "04-26", budget_entry_id=ahead, occurrence_date=datetime(2027, 5, 10))
    by_hand = book.buy(700, "05-10")
    assert book.rules(by_hand) == [None]

    # A linked entry fills only the occurrence before or after its own date.
    twice = book.entry(800, "06-10")
    for day in ("05-10", "05-11"):
        book.buy(790, day, budget_entry_id=twice)
    april = book.buy(800, "04-10")
    assert book.rules(april) == [Rule.SCHEDULED]
    # The nearer one is taken, so the earlier of the two is.
    book.buy(790, "05-06", budget_entry_id=twice)
    march = book.buy(800, "03-10")
    assert book.rules(april, march) == [None, Rule.SCHEDULED]

    # An editor sees the first bill's occurrence is posted, and an entry marked recurring
    # that matches it. That is one entry, so the second bill's is still open.
    first_bill = book.entry(900, "05-10")
    book.entry(900, "06-10")
    book.buy(900, "05-10", budget_entry_id=first_bill, occurrence_date=datetime(2027, 5, 10))
    ordinary = book.buy(900, "05-11")
    # One posted at another amount is shown as posted too, so nothing else fills it.
    third_bill = book.entry(910, "05-10")
    book.buy(905, "05-10", budget_entry_id=third_bill, occurrence_date=datetime(2027, 5, 10))
    extra = book.buy(910, "05-11")
    editor = sw_people("Bea", "Partner")
    sw_share(book.db, book.bank, editor["id"], "editor")
    shown = sw_client.get(f"{API}/budget-entries/{first_bill}/occurrences",
                          headers=editor["headers"]).json()["occurrences"][0]
    assert (shown["occurrence_date"], shown["linked"]) == ("2027-05-10", "posted")
    for who in (book.who, editor):
        found = {e.transaction_id: e.rule for e in _sorted(book.db, who).entries}
        assert (found[ordinary], found[extra]) == (Rule.SCHEDULED, None)


def test_monthly_repeat_boundaries(book, viewer):
    def rules(amount, *days, **extra):
        return book.rules(*(book.buy(amount, day, **extra) for day in days))

    out = Rule.REPEATED
    assert rules(10, "02-10", "03-10") == [None] * 2
    assert rules(11, "02-10", "03-10", "04-10") == [out] * 3
    assert rules(12, "01-10", "02-10", "04-10", "05-10") == [None] * 4
    assert rules(13, "02-10", "03-10", "03-11", "04-10") == [None] * 4
    assert rules(14, "01-31", "02-28", "03-31", "04-30") == [out] * 4
    assert rules(15, "01-04", "02-07", "03-10", "04-13") == [out] * 4
    # Three days either side of one day, and one more.
    assert rules(16, "02-10", "03-16", "04-13") == [out] * 3
    assert rules(17, "02-10", "03-17", "04-13") == [None] * 3
    # Each is compared with that day in its own month, never across a month's end.
    assert rules(18, "02-02", "03-31", "04-30") == [None] * 3
    assert rules(19, "01-31", "02-01", "03-02") == [None] * 3
    # Another account, currency or type is another run.
    savings = book.account("Savings")
    mixed = [book.buy(20, "02-10"), book.buy(20, "03-10", savings), book.buy(20, "04-10"),
             book.buy(20, "03-10", currency="USD"), book.credit(20, "03-10", category_id=book.food)]
    assert book.rules(*mixed) == [None] * 5
    # Transfers to two accounts are two runs. A viewer who sees neither account can't tell
    # them apart, so there are two a month, which is no run.
    second = book.account("Second")
    pairs = [book.move(21, f"{m:02}-10", to, fee=1) for m in (2, 3, 4) for to in (savings, second)]
    single = [book.move(22, f"{m:02}-10", savings, fee=1) for m in (2, 3, 4)]
    changing = [book.move(23, day, to, fee=1) for day, to in (
        ("02-10", savings), ("03-10", second), ("04-10", savings))]
    assert book.rules(*pairs, *single) == [out] * 9
    assert book.rules(*changing) == [Rule.OWN_MOVE] * 3
    seen = {e.transaction_id: e.rule for e in _sorted(book.db, viewer).entries}
    assert [seen[i] for i in (*pairs, *single, *changing)] == [None] * 6 + [out] * 6


# --- AC3 -------------------------------------------------------------------------------------


def test_wallet_counts_once(book, viewer):
    db = book.db
    wallet, second, savings = book.wallet(), book.wallet("Second"), book.account("Savings")
    card = book.account("Card", "credit")
    top_up = book.move(1_000, "02-03", wallet, fee=10, category_id=book.food)
    spent = book.buy(300, "02-04", wallet, category_id=book.food)
    refunded = book.credit(25, "02-05", wallet, category_id=book.food)
    between = book.move(100, "02-06", second, source=wallet, fee=3)
    card_payment = book.move(50, "02-07", card, source=wallet, fee=2)
    result = book.sorted()
    assert _totals(result) == {("PHP", WALLETS, 2): 1_010}
    by_id = {e.transaction_id: e for e in result.entries}
    assert by_id[top_up].account_id == book.bank
    assert [by_id[i].counted for i in (spent, refunded, between, card_payment)] == [0] * 4

    # Money back lowers earlier top-ups, on the account it reaches. Its fee adds nothing.
    back = book.move(200, "03-03", savings, source=wallet, fee=5)
    book.move(60, "03-04", savings, fee=7)
    result = book.sorted()
    assert _totals(result) == {("PHP", WALLETS, 2): 810, ("PHP", FEES, 3): 7}
    entry = next(e for e in result.entries if e.transaction_id == back)
    assert (entry.account_id, entry.counted, entry.rule) == (savings, -200, Rule.OWN_MOVE)

    # Two currencies: what left the bank, less what came back to it, both in pesos.
    dollars = book.wallet("Dollars", "USD")
    book.move(5_800, "04-03", dollars, received_amount=100)
    returned = book.move(20, "04-04", book.bank, source=dollars, currency="USD",
                         received_amount=1_160)
    result = book.sorted(months=[(2027, 4)])
    assert _totals(result) == {("PHP", WALLETS, 4): 4_640}
    entry = next(e for e in result.entries if e.transaction_id == returned)
    assert (entry.currency, entry.amount, entry.counted) == ("PHP", 1_160, -1_160)
    # A viewer of both sees the move but not what arrived: nothing is taken away.
    sw_share(db, dollars, viewer["id"], "viewer")
    seen = _sorted(db, viewer, [(2027, 4)])
    assert _totals(seen) == {("PHP", WALLETS, 4): 5_800}
    entry = next(e for e in seen.entries if e.transaction_id == returned)
    assert (entry.currency, entry.amount, entry.counted) == ("USD", 20, 0)


def test_wallet_paid_card_counts_once(book, sw_people):
    db = book.db
    wallet = book.wallet()
    card = book.account("Card", "credit", payment_account_id=wallet)
    other = book.account("Other card", "credit", payment_account_id=book.bank,
                         payment_overflow_account_id=wallet)
    book.move(1_000, "05-02", wallet)
    book.buy(400, "05-03", card, category_id=book.food)
    book.credit(40, "05-04", card, category_id=book.food)
    book.move(400, "05-20", card, source=wallet, fee=5)
    book.buy(70, "05-05", other, category_id=book.food)
    assert _totals(book.sorted()) == {("PHP", WALLETS, 5): 1_000, ("PHP", "Food", 5): 70}
    # That card isn't the wallet: the fee on its own payment to another card counts.
    book.move(60, "05-21", other, source=card, fee=6)
    assert _totals(book.sorted()) == {
        ("PHP", WALLETS, 5): 1_000, ("PHP", "Food", 5): 70, ("PHP", FEES, 5): 6}
    # An editor of the card doesn't see who pays it, nor that the payment came from a
    # wallet, so its purchases and that payment's fee count.
    editor = sw_people("Bea", "Partner")
    sw_share(db, card, editor["id"], "editor")
    assert _totals(_sorted(db, editor)) == {("PHP", "Food", 5): 360, ("PHP", FEES, 5): 5}


# --- AC4 -------------------------------------------------------------------------------------


def test_refunds(book, viewer):
    db = book.db
    card = book.account("Card", "credit")
    clothes, pay = book.category("Clothes"), book.category("Pay", "income")
    moved = book.category("Moved", "transfer")
    for month, amount in (("02", 50), ("03", 100), ("04", 80), ("05", 60)):
        book.buy(amount, f"{month}-03", category_id=book.food)
    book.buy(500, "03-04", category_id=clothes)
    book.buy(9, "03-04", currency="USD", category_id=book.food)
    before = _totals(book.sorted())
    assert before == {
        ("PHP", "Food", 2): 50, ("PHP", "Food", 3): 100, ("PHP", "Food", 4): 80,
        ("PHP", "Food", 5): 60, ("PHP", "Clothes", 3): 500, ("USD", "Food", 3): 9}

    # None of these is a refund.
    income = [book.credit(30, "04-05", category_id=pay), book.credit(31, "04-05"),
              book.credit(32, "04-05", card, category_id=pay),
              book.credit(33, "04-05", card, category_id=moved)]
    assert book.rules(*income) == [Rule.NOT_SPENDING] * 4
    assert _totals(book.sorted()) == before

    # 130 in April: all of April's 80, then 50 of March's 100. May stays.
    refund = book.credit(130, "04-20", category_id=book.food)
    after = {**before, ("PHP", "Food", 3): 50}
    del after[("PHP", "Food", 4)]
    assert _totals(book.sorted()) == after
    # The viewer sees "Food" but not that it is an expense category.
    seen = _sorted(db, viewer)
    assert {e.transaction_id: e.rule for e in seen.entries}[refund] == Rule.NOT_SPENDING
    assert _totals(seen)[("PHP", "Food", 4)] == 80
    # Larger than all the months up to its own: they stop at zero, the rest is dropped.
    book.credit(1_000, "04-21", category_id=book.food)
    del after[("PHP", "Food", 2)], after[("PHP", "Food", 3)]
    assert _totals(book.sorted()) == after

    # On a card one with no category is a refund.
    book.buy(90, "05-06", card)
    book.credit(20, "05-07", card)
    assert _totals(book.sorted()) == {**after, ("PHP", NONE, 5): 70}


# --- AC5 -------------------------------------------------------------------------------------


def _statements(run):
    from app.core.database import engine

    seen = []

    def record(conn, cursor, statement, parameters, context, executemany):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        run()
    finally:
        event.remove(engine, "before_cursor_execute", record)
    return seen


def test_trips_in_budgets_out(book):
    db = book.db
    trip = book.add(Tag, name="Made up trip", kind="temporary", starts_on=date(2027, 5, 1),
                    ends_on=date(2027, 5, 9))
    budget = book.add(Allocation, name="Food budget", allocation_type="budget",
                      account_id=book.bank, monthly_target=100, current_amount=0)
    on_trip = book.buy(150, "05-03", category_id=book.food, allocation_id=budget)
    db.execute(transaction_tags.insert().values(transaction_id=on_trip, tag_id=trip))
    db.commit()
    before = book.sorted()
    assert _totals(before) == {("PHP", "Food", 5): 150}
    db.query(Allocation).filter(Allocation.id == budget).update(
        {"monthly_target": 1, "current_amount": 99, "is_active": False})
    db.commit()
    assert book.sorted() == before
    seen = _statements(book.sorted)
    assert seen and not [s for s in seen if re.search(r"(FROM|JOIN)\s+(allocation|budget_period)", s)]


def test_query_count_does_not_grow_with_the_entries(book, sw_people):
    other = sw_people("Bea", "Partner")
    sw_share(book.db, book.bank, other["id"], "editor")
    savings = book.account("Savings")

    def fill(count):
        for n in range(count):
            entry = book.entry(100 + n, "06-10")
            book.buy(100 + n, "05-10", category_id=book.category(f"Kind {n} of {count}"))
            book.buy(5, "05-11", budget_entry_id=entry)
            book.move(7, "05-12", savings)

    fill(1)
    few = [len(_statements(lambda: _sorted(book.db, who))) for who in (book.who, other)]
    fill(12)
    assert [len(_statements(lambda: _sorted(book.db, who))) for who in (book.who, other)] == few


# --- AC6 -------------------------------------------------------------------------------------


@pytest.fixture
def paired(sw_client, sw_db, sw_people, monkeypatch):
    """Alice's joint account and card, shared with an admin, an editor (Bea) and a
    viewer, and seen by Tam through Alice's Household tag alone. Alice and Bea each
    keep a private bank, loan and card. Bea lets Alice and the admin view one card."""
    db = sw_db
    people = {"owner": sw_people("Alice", "Owner"), "admin": sw_people("Dee", "Admin"),
              "editor": sw_people("Bea", "Partner"), "viewer": sw_people("Vic", "Viewer"),
              "tag": sw_people("Tam", "Tagged"), "none": sw_people("Sam", "Stranger")}
    pin_clock(monkeypatch, NOW)
    a, b = Book(db, people["owner"]), Book(db, people["editor"])
    joint = a.bank
    shared_card = a.account("Joint card", "credit", payment_account_id=joint)
    b_card = b.account("Bea card", "credit", payment_account_id=b.bank)
    for role in ("admin", "editor", "viewer"):
        sw_share(db, joint, people[role]["id"], role)
        sw_share(db, shared_card, people[role]["id"], role)
    for who in ("owner", "admin"):
        sw_share(db, b_card, people[who]["id"], "viewer")
    household = hh_household(db, people["owner"])
    for account in (joint, shared_card):
        db.execute(account_tags.insert().values(account_id=account, tag_id=household))
    hh_tag_share(db, people["owner"], people["tag"])

    def private(book):
        return {"bank": book.account(f"{PRIVATE} bank"), "other": book.account(f"{PRIVATE} other"),
                "loan": book.account(f"{PRIVATE} loan", "loan"),
                "card": book.account(f"{PRIVATE} card", "credit"),
                "category": book.category(f"{PRIVATE} category")}

    pa, pb = private(a), private(b)
    water, snacks = a.category("Water"), b.category("Snacks")
    a_entry, b_entry = a.entry(75, "07-09"), b.entry(28, "07-11", account_id=joint)
    # Finished: its occurrences are no longer listed for anyone.
    finished = a.entry(100, "05-20", end_mode="after_occurrences", max_occurrences=0,
                       is_active=False)
    rows = {
        "food": a.buy(100, "05-03", category_id=a.food),
        "none": a.buy(40, "05-04"),
        "a_move": a.move(500, "05-05", pa["bank"], fee=5, category_id=pa["category"]),
        "a_loan": a.move(1_000, "05-06", pa["loan"], fee=200, loan_payment_kind="scheduled"),
        "a_card": a.move(300, "05-07", pa["card"], fee=10),
        "credit": a.credit(30, "05-08", category_id=a.food),
        "a_linked": a.buy(70, "05-09", category_id=water, budget_entry_id=a_entry),
        "on_card": a.buy(60, "05-10", shared_card, category_id=a.food),
        "b_buy": b.buy(25, "05-11", joint, category_id=snacks),
        "b_linked": b.buy(26, "05-12", joint, category_id=snacks, budget_entry_id=b_entry),
        "b_move": b.move(80, "05-13", pb["bank"], source=joint, fee=1, category_id=pb["category"]),
        "b_loan": b.move(400, "05-14", pb["loan"], source=joint, fee=50,
                         loan_payment_kind="scheduled"),
        "b_card": b.move(90, "05-15", pb["card"], source=joint, fee=2),
        "b_on_card": b.buy(33, "05-16", b_card),
    }
    return {"client": sw_client, "db": db, "people": people, "a": a, "b": b, "pa": pa, "pb": pb,
            "joint": joint, "shared_card": shared_card, "b_card": b_card, "rows": rows,
            "snacks": snacks, "a_entry": a_entry, "b_entry": b_entry, "finished": finished}


def _replies(world, who):
    """Everything the API tells ``who`` that the function may read."""
    def get(path, **params):
        r = world["client"].get(f"{API}{path}", headers=who["headers"], params=params)
        return r.status_code, r.json()

    out = {path: get(path, limit=limit) for path, limit in (
        ("/accounts/", 1000), ("/transactions/", 500), ("/budget-entries/", 200),
        ("/categories/", 100))}
    out["/categories/"][1].sort(key=lambda c: c["id"])  # listed in no set order
    for entry in ("a_entry", "b_entry", "finished"):
        path = f"/budget-entries/{world[entry]}/occurrences"
        out[path] = get(path)
    return out


def _change(db, model, row_id, **values):
    """Set stored fields without the edit showing in ``updated_at``; the old values."""
    query = db.query(model).filter(model.id == row_id)
    old = dict(query.with_entities(*(getattr(model, c) for c in values)).one()._mapping)
    query.update({**values, "updated_at": model.updated_at}, synchronize_session=False)
    db.commit()
    return old


def _changes(db, model, row_id, **values):
    """A change of stored fields that returns its undo."""
    def change():
        old = _change(db, model, row_id, **values)
        return lambda: _change(db, model, row_id, **old)
    return change


def _hidden_facts(paired):
    """``(fact, change, roles it is hidden from)``: what one of the books keeps to itself.
    ``change`` alters it and returns the undo."""
    db, rows = paired["db"], paired["rows"]
    pa, pb, joint = paired["pa"], paired["pb"], paired["joint"]

    def changes(model, row_id, **values):
        return _changes(db, model, row_id, **values)

    def new_card(book, bank):
        def change():
            card = book.account(f"{PRIVATE} new card", "credit", payment_account_id=bank)
            made = [book.buy(55, "05-17", card), book.move(55, "05-18", card, source=bank, fee=4)]

            def undo():
                db.query(Transaction).filter(Transaction.id.in_(made)).delete()
                db.query(Account).filter(Account.id == card).delete()
                db.commit()
            return undo
        return change

    def moved_date():
        paired["a"].forced(paired["finished"], "05-20", "05-04")

        def undo():
            db.query(PaymentDateOverride).delete()
            db.commit()
        return undo

    not_alice, not_bea = ("admin", "editor", "viewer", "tag"), ("owner", "admin", "viewer", "tag")
    return [
        ("Alice's category kind", changes(Category, paired["a"].food, kind="income"), not_alice),
        ("Bea's category kind", changes(Category, paired["snacks"], kind="income"), not_bea),
        ("Alice's hidden category", changes(Transaction, rows["a_move"], category_id=None),
         not_alice),
        ("Bea's hidden category", changes(Transaction, rows["b_move"], category_id=None), not_bea),
        ("Alice's other account",
         changes(Transaction, rows["a_move"], transfer_to_account_id=pa["other"]), not_alice),
        ("Bea's other account",
         changes(Transaction, rows["b_move"], transfer_to_account_id=pb["other"]), not_bea),
        ("Alice's payment split",
         changes(Transaction, rows["a_loan"], amount=1_100, transfer_fee=100), not_alice),
        ("Bea's payment split",
         changes(Transaction, rows["b_loan"], amount=350, transfer_fee=100), not_bea),
        ("Alice's card fee",
         changes(Transaction, rows["a_card"], amount=310, transfer_fee=0), not_alice),
        ("Alice's recurring link",
         changes(Transaction, rows["a_linked"], budget_entry_id=None, is_recurring=False),
         ("viewer", "tag")),
        ("Bea's recurring link",
         changes(Transaction, rows["b_linked"], budget_entry_id=None, is_recurring=False),
         ("viewer", "tag")),
        ("Alice's wallet", changes(Account, pa["bank"], is_spending_wallet=True), not_alice),
        ("Bea's wallet", changes(Account, pb["bank"], is_spending_wallet=True), not_bea),
        ("the joint account a wallet", changes(Account, joint, is_spending_wallet=True), ("tag",)),
        ("the joint card's payer",
         changes(Account, paired["shared_card"], payment_account_id=pa["bank"]),
         ("editor", "viewer", "tag")),
        ("the joint card's overflow",
         changes(Account, paired["shared_card"], payment_overflow_account_id=pa["bank"]),
         ("editor", "viewer", "tag")),
        ("Bea's card's payer", changes(Account, paired["b_card"], payment_account_id=joint),
         ("owner", "admin")),
        ("a finished bill's moved date", moved_date, ("owner", *not_alice)),
        ("Alice's new card", new_card(paired["a"], pa["bank"]), not_alice),
        ("Bea's new card", new_card(paired["b"], pb["bank"]), not_bea),
    ]


def _figures(food, shared, water=0, snacks=0, none=0, fees=0):
    named = {"Food": food, SHARED: shared, "Water": water, "Snacks": snacks, NONE: none, FEES: fees}
    return {("PHP", name, 5): amount for name, amount in named.items() if amount}


def test_paired_books_per_role(paired):
    db, people, rows = paired["db"], paired["people"], paired["rows"]
    pa, pb, joint = paired["pa"], paired["pb"], paired["joint"]
    unseen = {role: pb["bank"] if role == "owner" else pa["bank"] for role in people}

    def results(role):
        who = people[role]
        return [_sorted(db, who, MAY, account_id=account) for account in (
            None, joint, paired["shared_card"], unseen[role])]

    # What each sees: all accounts, then the joint account alone (the card it pays
    # joins it only where the payer is shown).
    expected = {
        "owner": (_figures(130, 114, snacks=25, none=40, fees=15),
                  _figures(130, 81, snacks=25, none=40, fees=15)),
        "admin": (_figures(160, 659, snacks=25), _figures(160, 626, snacks=25)),
        "editor": (_figures(160, 545, snacks=25, none=33, fees=3),
                   _figures(100, 545, snacks=25, fees=3)),
        "viewer": (_figures(160, 626, water=70, snacks=51), _figures(100, 626, water=70, snacks=51)),
        "tag": (_figures(160, 545, water=70), _figures(100, 545, water=70)),
        "none": ({}, {}),
    }
    base = {role: (_replies(paired, people[role]), results(role)) for role in people}
    for role, (_, found) in base.items():
        assert tuple(_totals(r) for r in found[:2]) == expected[role], role
        nowhere = _sorted(db, people[role], MAY, account_id=2_000_000_000)
        assert found[3] == nowhere and nowhere.totals == {} and nowhere.entries == ()
        if role not in ("owner", "none"):
            assert PRIVATE not in repr(found), role
    assert PRIVATE not in repr(base["owner"][1][0].totals)
    assert _totals(base["viewer"][1][2]) == {("PHP", "Food", 5): 60}

    for fact, change, hidden_from in _hidden_facts(paired):
        undo = change()
        for role in (*hidden_from, "none"):
            assert _replies(paired, people[role]) == base[role][0], (fact, role)
            assert results(role) == base[role][1], (fact, role)
        undo()
    # The recurring mark an admin or editor receives is no hidden fact: without it the
    # entry counts for them.
    undo = _changes(db, Transaction, rows["a_linked"], budget_entry_id=None, is_recurring=False)()
    for role in ("admin", "editor"):
        assert _replies(paired, people[role]) != base[role][0]
        assert _totals(results(role)[0]) == {**expected[role][0], ("PHP", "Water", 5): 70}
    undo()
    assert {role: results(role) for role in people} == {r: found for r, (_, found) in base.items()}


# --- AC7 -------------------------------------------------------------------------------------


def test_one_account_selected(book, viewer):
    db = book.db
    savings, wallet = book.account("Savings"), book.wallet()
    paid = book.account("Card", "credit", payment_account_id=book.bank)
    overflow = book.account("Overflow card", "credit", payment_account_id=savings,
                            payment_overflow_account_id=book.bank)
    book.buy(100, "05-03", category_id=book.food)
    book.credit(30, "05-04", savings, category_id=book.food)
    assert _totals(book.sorted()) == {("PHP", "Food", 5): 70}
    assert _totals(book.sorted(account_id=book.bank)) == {("PHP", "Food", 5): 100}

    clothes = book.category("Clothes")
    book.buy(50, "05-05", paid, category_id=clothes)
    book.buy(60, "05-05", overflow, category_id=clothes)
    book.buy(8, "05-06", paid, currency="USD", category_id=clothes)
    assert _totals(book.sorted(account_id=book.bank)) == {
        ("PHP", "Food", 5): 100, ("PHP", "Clothes", 5): 50}
    assert _totals(book.sorted(account_id=savings)) == {("PHP", "Clothes", 5): 60}
    assert _totals(book.sorted(account_id=paid)) == {("PHP", "Clothes", 5): 50}
    # Money back reaches savings, so it doesn't lower the bank's top-up.
    book.move(500, "05-07", wallet)
    book.move(200, "05-08", savings, source=wallet)
    assert _totals(book.sorted())[("PHP", WALLETS, 5)] == 300
    assert _totals(book.sorted(account_id=book.bank))[("PHP", WALLETS, 5)] == 500
    assert _totals(book.sorted(account_id=wallet)) == {}

    # A viewer of the bank and the card isn't told who pays the card, so it joins only
    # with all accounts. The bank's own spending stays.
    sw_share(db, paid, viewer["id"], "viewer")
    assert _totals(_sorted(db, viewer))[("PHP", "Clothes", 5)] == 50
    assert _totals(_sorted(db, viewer, account_id=book.bank)) == {
        ("PHP", "Food", 5): 100, ("PHP", SHARED, 5): 500}


def test_each_currency_alone(book):
    dollars = book.account("Dollars", currency="USD")
    book.buy(100, "05-03", category_id=book.food)
    book.buy(7, "05-03", dollars, currency="USD", category_id=book.food)
    book.credit(50, "05-04", dollars, currency="USD", category_id=book.food)
    book.buy(3, "05-05", dollars, currency="USD")
    assert _totals(book.sorted()) == {("PHP", "Food", 5): 100, ("USD", NONE, 5): 3}
    assert _totals(book.sorted(account_id=dollars)) == {("USD", NONE, 5): 3}
    assert _totals(book.sorted(account_id=book.bank)) == {("PHP", "Food", 5): 100}


# --- AC8 -------------------------------------------------------------------------------------


def test_posted_full_months_only(book, monkeypatch):
    card = book.account("Card", "credit")
    # Midnight in Manila on 1 April, and a minute before it.
    first = book.buy(10, datetime(2027, 3, 31, 16, 0))
    before = book.buy(20, datetime(2027, 3, 31, 15, 59))
    purchased = book.buy(30, "04-30", card, posting_date=_at("05-03"))
    last = book.buy(40, datetime(2027, 5, 31, 15, 59))
    this_month = book.buy(50, datetime(2027, 5, 31, 16, 0))
    unposted = book.buy(60, "04-15", is_posted=False)
    result = book.sorted(months=[(2027, 5), (2027, 4), (2027, 6)])
    assert result.months == ((2027, 4), (2027, 5))
    assert [e.transaction_id for e in result.entries] == [first, purchased, last]
    assert not {before, this_month, unposted} & {e.transaction_id for e in result.entries}
    assert _totals(result) == {("PHP", NONE, 4): 40, ("PHP", NONE, 5): 40}
    # A month between two asked for isn't read.
    assert _totals(book.sorted(months=[(2027, 3), (2027, 5)])) == {
        ("PHP", NONE, 3): 20, ("PHP", NONE, 5): 40}
    # At a past date only the months full by then are.
    assert book.sorted(today=date(2027, 5, 31)).months == tuple(MONTHS[:4])
    assert book.sorted(today=date(2027, 6, 1)).months == tuple(MONTHS)

    # Of the months between, only a recurring entry near one asked for is even read.
    read = []
    redact = Redactor.transactions
    monkeypatch.setattr(Redactor, "transactions", lambda self, found: (
        read.extend(t.id for t in found), redact(self, found))[1])
    links = []
    query = forecast._linked_query
    monkeypatch.setattr(forecast, "_linked_query", lambda *args: (
        rows := query(*args), links.extend(row[10] for row in rows))[0])
    january, may = book.buy(1, "01-10"), book.buy(2, "05-10")
    entry = book.entry(3, "06-28")
    near = book.buy(3, "04-28", budget_entry_id=entry)
    book.buy(3, "03-15", budget_entry_id=entry)
    book.buy(3, "05-28", budget_entry_id=entry, is_posted=False)
    book.buy(4, "02-10")
    result = book.sorted(months=[(2027, 1), (2027, 5)])
    assert read == [last, january, may, near]
    assert links == [near]  # and of the rows that say which occurrences are posted
    assert [e.transaction_id for e in result.entries] == [last, january, may]

    # One paid in May for 6 July still fills July, not May. One paid in March for 20 May
    # fills May. Both are read, each by the date that is near.
    ahead, behind = book.entry(5, "06-06"), book.entry(6, "05-20")
    early = book.buy(5, "05-31", budget_entry_id=ahead, occurrence_date=datetime(2027, 7, 6))
    long_ago = book.buy(6, "03-10", budget_entry_id=behind, occurrence_date=datetime(2027, 5, 20))
    unpaid, paid = book.buy(5, "05-06"), book.buy(6, "05-20")
    links.clear()
    assert book.rules(unpaid, paid, months=MAY) == [Rule.SCHEDULED, None]
    assert links == [near, early, long_ago]


def test_empty_history(book):
    result = book.sorted()
    assert (result.months, result.totals, result.entries) == (tuple(MONTHS), {}, ())
    assert book.sorted(months=[]).months == ()
    assert book.sorted(account_id=book.bank).totals == {}


# --- AC9 -------------------------------------------------------------------------------------


def test_manual_choices(book):
    wallet = book.wallet()
    run = [book.buy(90, f"{m:02}-15", category_id=book.food) for m in (3, 4, 5)]
    out = Rule.REPEATED
    assert book.rules(*run) == [out] * 3
    assert book.rules(*run, keep=[run[1]]) == [out, None, out]
    from_wallet = [book.buy(80, f"{m:02}-15", wallet) for m in (3, 4, 5)]
    assert book.rules(*from_wallet, keep=[from_wallet[1]]) == [out, Rule.OWN_MOVE, out]
    # Keeping one doesn't undo rules 1 to 3.
    pay = book.category("Pay", "income")
    entry = book.entry(60, "06-20")
    kept = [book.credit(500, "05-01", category_id=pay), book.buy(61, "05-02", budget_entry_id=entry),
            book.buy(60, "05-20")]
    assert book.rules(*kept, keep=kept) == [Rule.NOT_SPENDING, Rule.LINKED, Rule.SCHEDULED]
    # Kept and left out: rule 6 still decides.
    assert book.rules(run[1], keep=[run[1]], leave_out=[run[1]]) == [Rule.LEFT_OUT]

    clothes = book.category("Clothes")
    shirt, shoes = (book.buy(n, "05-06", category_id=clothes) for n in (20, 30))
    back = book.credit(5, "05-07", category_id=clothes)
    lunch = book.buy(12, "05-06", category_id=book.food)
    assert book.rules(shirt, shoes, back, lunch, leave_out=[shirt]) == [
        Rule.LEFT_OUT, None, None, None]
    assert _totals(book.sorted(leave_out=[shirt])) == {
        ("PHP", "Clothes", 5): 25, ("PHP", "Food", 5): 12}
    assert _totals(book.sorted(leave_out_categories=[clothes])) == {("PHP", "Food", 5): 12}
    assert book.rules(shirt, shoes, back, lunch, leave_out_categories=[clothes]) == [
        Rule.LEFT_OUT, Rule.LEFT_OUT, Rule.LEFT_OUT, None]

    # A top-up and a counted fee can be left out too, by entry or by category.
    february, travel = [(2027, 2)], book.category("Travel")
    card, savings = book.account("Card", "credit"), book.account("Savings")
    moves = [book.move(700, "02-03", wallet, fee=7, category_id=travel),
             book.move(300, "02-04", card, fee=4, category_id=travel),
             book.move(200, "02-05", savings, fee=2, category_id=travel)]
    assert _totals(book.sorted(february)) == {("PHP", WALLETS, 2): 707, ("PHP", FEES, 2): 6}
    for choice in (dict(leave_out=moves), dict(leave_out_categories=[travel])):
        assert book.rules(*moves, **choice) == [Rule.LEFT_OUT] * 3
        assert book.sorted(february, **choice).totals == {}


def test_money_back_can_be_left_out(book):
    """It counts as a negative, and leaving it out stops it lowering what it lowered
    (STU-980), by entry or by category."""
    wallet, travel = book.wallet(), book.category("Travel")
    top_up = book.move(1_000, "05-03", wallet)
    back = book.move(300, "05-10", book.bank, source=wallet, category_id=travel)
    assert _totals(book.sorted(MAY)) == {("PHP", WALLETS, 5): 700}
    for choice in (dict(leave_out=[back]), dict(leave_out_categories=[travel])):
        assert book.rules(top_up, back, months=MAY, **choice) == [Rule.OWN_MOVE, Rule.LEFT_OUT]
        assert _totals(book.sorted(MAY, **choice)) == {("PHP", WALLETS, 5): 1_000}
