"""A due payment can't be made twice (STU-982).

A row of the due list carries ``due_marker``, a code for what its card or loan owes and has
been paid. Sent back with a payment, it is refused with a 409 ``due_changed`` when any of
that changed. Mark paid also takes the due date and amount shown at confirmation.

The races hold the paid account's row until both requests wait in Postgres, then let them
go. Every figure is made up. Skips without a database.
"""
import os
import time
import uuid
from datetime import date, datetime

import pytest
from sqlalchemy import create_engine, text

from app.tests.conftest import API, sw_db_reachable, sw_post, sw_share
from app.tests.test_balance_locking_integration import Worker, _race
from app.tests.test_card_charges_integration import pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

REF = datetime(2026, 11, 4, 2, 0)  # 10:00 in Manila
TODAY = "2026-11-04"
WAIT = 20
KINDS = ("card", "loan")
WAYS = ("direct", "planned", "recurring")
STATE = {
    "transactions": "SELECT * FROM transactions WHERE user_id = ANY(:u) ORDER BY id",
    "accounts": "SELECT * FROM accounts WHERE user_id = ANY(:u) ORDER BY id",
    "entries": "SELECT * FROM budget_entries WHERE user_id = ANY(:u) ORDER BY id",
    "keys": "SELECT * FROM idempotency_keys WHERE user_id = ANY(:u) ORDER BY user_id, key",
}


# --- helpers ----------------------------------------------------------------------------------

@pytest.fixture
def engine():
    e = create_engine(os.environ["DATABASE_URL"])
    yield e
    e.dispose()


@pytest.fixture
def holder(sw_client):
    from app.core.database import SessionLocal

    session = SessionLocal()
    try:
        yield session
    finally:
        session.rollback()
        session.close()


class Book:
    """Ana's bank, card and loan. Ben is an editor of the bank and the loan and an admin of
    the card. He can't see Ana's private bank.

    On 4 November the card owes 1,000 due 15 October and 2,000 due 16 November. The loan owes
    12,000, in payments of 1,000 from 20 October."""

    def __init__(self, client, db, people):
        self.client, self.db = client, db
        self.a, self.b, self.v = people("Ana"), people("Ben"), people("Vic")
        self.bank = self.account("Bank", "checking", 90_000)
        self.private = self.account("Private bank", "checking", 90_000)
        self.savings = self.account("Savings", "savings", 0)
        self.card = self.account("Card", "credit", 0, billing_cycle_start=24,
                                 days_until_due_date=21, payment_account_id=self.bank)
        self.loan = self.new_loan()
        self.buy("2026-09-10", 1_000)
        self.buy("2026-10-10", 2_000)
        for account_id, role in ((self.bank, "editor"), (self.card, "admin"),
                                 (self.loan, "editor")):
            sw_share(db, account_id, self.b["id"], role, self.a["id"])
        sw_share(db, self.savings, self.b["id"], "editor", self.a["id"])

    # Making things.
    def account(self, name, kind, balance, **extra):
        return sw_post(self.client, self.a, "/accounts/", {
            "name": name, "account_type": kind, "balance": balance, **extra})["id"]

    def new_loan(self, balance=-12_000, name="Loan", **extra):
        return self.account(name, "loan", balance, **{
            "loan_kind": "auto", "loan_amortization": "reduce_term", "loan_annual_rate": 0,
            "loan_payment_amount": 1_000, "loan_first_payment_date": "2026-10-20",
            "payment_account_id": self.bank, **extra})

    def buy(self, day, amount, posted=True, **extra):
        return sw_post(self.client, self.a, "/transactions/", {
            "account_id": self.card, "transaction_type": "debit", "amount": amount,
            "description": "Shop", "transaction_date": f"{day}T00:00:00", "is_posted": posted,
            **extra})["id"]

    def transfer(self, into, amount, day, posted=False, source=None, who=None):
        source = source or self.bank
        return sw_post(self.client, who or self.a, "/transactions/", {
            "account_id": source, "transfer_from_account_id": source,
            "transfer_to_account_id": into, "transaction_type": "transfer", "amount": amount,
            "description": "Planned payment", "transaction_date": f"{day}T00:00:00",
            "is_posted": posted})["id"]

    def entry(self, amount=300, day="2026-11-10", into=None, account=None, **extra):
        """A recurring entry. The API makes no recurring transfer into a card, so one is
        pointed at the card once it exists."""
        first = self.savings if into == self.card else into
        entry = sw_post(self.client, self.a, "/budget-entries/", {
            "name": "Recurring", "entry_type": "expense", "amount": amount,
            "cadence": "monthly", "next_occurrence": f"{day}T00:00:00",
            "account_id": account or self.bank, "transfer_to_account_id": first, **extra})["id"]
        if first != into:
            self.sql("UPDATE budget_entries SET transfer_to_account_id = :a WHERE id = :i",
                     a=into, i=entry)
        return entry

    def edit_entry(self, entry, **changes):
        """Save changes to an entry. The API edits none that pays a card, so that one points
        at the savings account meanwhile."""
        into = self.scalar("SELECT transfer_to_account_id FROM budget_entries WHERE id = :i",
                           i=entry)
        point = "UPDATE budget_entries SET transfer_to_account_id = :a WHERE id = :i"
        if into == self.card:
            self.sql(point, a=self.savings, i=entry)
        _ok(self.send("PUT", f"/budget-entries/{entry}", changes))
        if into == self.card:
            self.sql(point, a=into, i=entry)

    def into(self, kind):
        return getattr(self, kind)

    # Reading.
    def get(self, path, who=None):
        r = self.client.get(f"{API}{path}", headers=(who or self.a)["headers"])
        assert r.status_code == 200, r.text
        return r.json()

    def marker(self, account_id, who=None):
        """The account's one marker, whichever row of either reply it is read from."""
        found = {}
        for path in ("due", "snapshot"):
            for row, target in _rows(self, self.get(f"/dashboard/{path}", who)):
                found.setdefault(target, set()).add(row["due_marker"])
        assert len(found[account_id]) == 1, found
        return found[account_id].pop()

    def state(self):
        self.db.rollback()
        ids = [self.a["id"], self.b["id"], self.v["id"]]
        out = {name: [tuple(r) for r in self.db.execute(text(sql), {"u": ids})]
               for name, sql in STATE.items()}
        self.db.rollback()
        return out

    def sql(self, statement, **params):
        self.db.rollback()
        self.db.execute(text(statement), params)
        self.db.commit()

    def scalar(self, statement, **params):
        self.db.rollback()
        return self.db.execute(text(statement), params).scalar()

    def payments(self, account_id, posted=True):
        return self.scalar("SELECT count(*) FROM transactions WHERE transfer_to_account_id = :a"
                           " AND is_posted = :p", a=account_id, p=posted)

    # Paying.
    def send(self, method, path, body, who=None, key=None):
        headers = dict((who or self.a)["headers"])
        if key is not None:
            headers["Idempotency-Key"] = key
        return self.client.request(method, f"{API}{path}", json=body, headers=headers)

    def pay(self, kind, amount=500, marker=None, who=None, key=None, account=None, **extra):
        body = {"amount": amount, "from_account_id": self.bank, **extra}
        if marker is not None:
            body["due_marker"] = marker
        if kind == "card":
            body.setdefault("payment_date", TODAY)
            return self.send("POST", f"/cards/{account or self.card}/payments", body, who, key)
        body.setdefault("transaction_date", f"{TODAY}T00:00:00")
        return self.send("POST", f"/accounts/{account or self.loan}/loan-payment", body, who, key)

    def post_planned(self, txn, marker=None, who=None, **extra):
        body = {"is_posted": True, **extra}
        if marker is not None:
            body["due_marker"] = marker
        return self.send("PUT", f"/transactions/{txn}", body, who)

    def mark_paid(self, entry, day="2026-11-10", due=None, amount=300, marker=None, who=None,
                  key=None, **extra):
        body = {"occurrence_date": f"{day}T00:00:00", "confirmed_due_date": due or day,
                "confirmed_amount": amount, **extra}
        if marker is not None:
            body["due_marker"] = marker
        return self.send("POST", f"/budget-entries/{entry}/materialize", body, who, key)

    def role(self, account_id, who, role):
        self.sql("DELETE FROM account_shares WHERE account_id = :a AND user_id = :u",
                 a=account_id, u=who["id"])
        if role is not None:
            sw_share(self.db, account_id, who["id"], role, self.a["id"])


def _rows(book, reply):
    """``[(row, the account it pays)]`` of every row carrying a marker."""
    out = []

    def target(row):
        if "account_id" in row and "overdue_count" in row or "statements" in row:
            return row["account_id"]
        source, record = row.get("source"), row.get("source_id")
        if source in ("statement", "loan"):
            return record
        if "entry_id" in row:
            source, record = "budget_entry", row["entry_id"]
        if source == "budget_entry":
            return book.scalar("SELECT transfer_to_account_id FROM budget_entries WHERE id = :i",
                               i=record)
        if source is None and "transfer_to_account_id" in row:
            return row["transfer_to_account_id"]
        if source == "transaction":
            return book.scalar("SELECT transfer_to_account_id FROM transactions WHERE id = :i",
                               i=record)
        return row["account_id"]

    def walk(node):
        if isinstance(node, dict):
            if "due_marker" in node:
                assert node.get("view") != "limited", node
                out.append((node, target(node)))
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    walk(reply)
    return out


@pytest.fixture
def book(sw_client, sw_db, sw_people, monkeypatch):
    pin_clock(monkeypatch, REF)
    return Book(sw_client, sw_db, sw_people)


def _ok(r):
    assert r.status_code in (200, 201), r.text
    return r.json()


def _changed(r):
    assert r.status_code == 409, r.text
    detail = r.json()["detail"]
    assert detail["code"] == "due_changed", detail
    assert detail["message"]
    return detail


def _items(detail):
    return [(i["due_date"], i["amount"]) for i in detail["items"]]


class Paying:
    """One way of paying an account from the due list, prepared before its marker is read."""

    def __init__(self, book, kind, way, prepayment=False):
        self.book, self.way, self.kind, self.record = book, way, kind, None
        into = book.into(kind)
        if way == "planned":
            self.record = (_ok(book.send("POST", f"/accounts/{into}/loan-prepayment", {
                "amount": 200, "from_account_id": book.bank, "is_posted": False,
                "transaction_date": "2026-11-08T00:00:00"}))["id"] if prepayment
                else book.transfer(into, 200, "2026-11-08"))
        elif way == "recurring":
            self.record = book.entry(into=into)

    def __call__(self, marker, who=None):
        if self.way == "direct":
            return self.book.pay(self.kind, marker=marker, who=who)
        if self.way == "prepayment":
            return self.book.send("POST", f"/accounts/{self.book.loan}/loan-prepayment", {
                "amount": 700, "from_account_id": self.book.bank, "due_marker": marker,
                "transaction_date": f"{TODAY}T00:00:00"}, who)
        if self.way == "planned":
            return self.book.post_planned(self.record, marker, who)
        return self.book.mark_paid(self.record, marker=marker, who=who)


# --- AC1: an unchanged marker pays ------------------------------------------------------------

@pytest.mark.parametrize("way", WAYS)
@pytest.mark.parametrize("kind", KINDS)
def test_unchanged_marker_pays(book, kind, way):
    paying = Paying(book, kind, way)
    into = book.into(kind)
    before = book.payments(into)
    marker = book.marker(into, book.b)
    _ok(paying(marker, book.b))
    assert book.payments(into) == before + 1
    assert book.payments(into, posted=False) == 0
    if way == "recurring":
        assert book.scalar("SELECT next_occurrence::date FROM budget_entries WHERE id = :i",
                           i=paying.record) == date(2026, 12, 10)
    assert book.marker(into, book.b) != marker


@pytest.mark.parametrize("kind", KINDS)
def test_part_payment_is_allowed(book, kind):
    into = book.into(kind)
    txn = _ok(book.pay(kind, 250, book.marker(into)))
    assert txn["amount"] == 250
    # What is left of the same item is payable with the marker read afterwards.
    _ok(book.pay(kind, 250, book.marker(into)))


def test_paying_more_keeps_todays_rules(book):
    _ok(book.pay("card", 9_000, book.marker(book.card)))  # past the 3,000 owed
    # The total passes the 1,000 owed because of interest; the principal may not.
    loan = book.new_loan(-1_000, "Nearly paid", loan_annual_rate=12)
    marker = book.marker(loan)
    before = book.state()
    over = book.pay("loan", 1_100, marker, account=loan, principal=1_050, interest=50)
    assert over.status_code == 400 and "due_changed" not in over.text
    assert book.state() == before
    txn = _ok(book.pay("loan", 1_100, marker, account=loan, principal=1_000, interest=100))
    assert (txn["amount"], txn["transfer_fee"]) == (1_000, 100)


# --- AC2: two payments, one recorded ----------------------------------------------------------

def _wait_all_blocked(engine, count, workers):
    deadline = time.monotonic() + WAIT
    with engine.connect() as probe:
        while time.monotonic() < deadline:
            waiting = probe.execute(text(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                "AND cardinality(pg_blocking_pids(pid)) > 0")).scalar()
            probe.rollback()
            if waiting >= count:
                return
            assert all(w.thread.is_alive() for w in workers), [w.result for w in workers]
            time.sleep(0.05)
    pytest.fail("the requests did not wait on the account")


def _together(engine, holder, account_id, *requests, in_order=False):
    """The replies of requests that all wait on the account's row before any may go on.
    ``in_order`` starts each once the ones before it wait, so the first gets the lock first."""
    holder.execute(text("SELECT id FROM accounts WHERE id = :a FOR UPDATE"), {"a": account_id})
    workers = [Worker(fn) for fn in requests]
    try:
        for number, worker in enumerate(workers, 1):
            worker.thread.start()
            if in_order:
                _wait_all_blocked(engine, number, workers[:number])
        _wait_all_blocked(engine, len(workers), workers)
    finally:
        holder.rollback()
        for worker in workers:
            worker.thread.join(WAIT)
    for worker in workers:
        assert not worker.thread.is_alive(), "a request did not finish"
        if worker.error is not None:
            raise worker.error
    return [worker.result for worker in workers]


@pytest.mark.parametrize("people", ["one person", "two people"])
@pytest.mark.parametrize("when", ["together", "in turn"])
@pytest.mark.parametrize("kind", KINDS)
def test_two_people_one_payment(book, engine, holder, kind, when, people):
    into = book.into(kind)
    first, second = book.a, book.b if people == "two people" else book.a
    markers = book.marker(into, first), book.marker(into, second)
    requests = [lambda who=who, marker=marker: book.pay(
        kind, 1_000, marker, who, key=str(uuid.uuid4()))
        for who, marker in zip((first, second), markers)]
    before = book.payments(into)
    replies = (_together(engine, holder, into, *requests) if when == "together"
               else [request() for request in requests])
    assert sorted(r.status_code for r in replies)[1] == 409, [r.text for r in replies]
    winner = min(replies, key=lambda r: r.status_code)
    _ok(winner)
    detail = _changed(max(replies, key=lambda r: r.status_code))
    assert book.payments(into) == before + 1
    if when == "in turn":
        assert winner is replies[0]
    # The oldest item is settled, so the refusal starts at the next one.
    assert _items(detail)[0] == (("2026-11-16", 2_000) if kind == "card"
                                 else ("2026-11-20", 1_000))


def _ledger(book, into):
    """The posted payments into the account as ``[(amount, creator)]``, and the balances of
    the account and of the bank that pays it."""
    book.db.rollback()
    rows = [(float(r.amount), r.user_id) for r in book.db.execute(text(
        "SELECT amount, user_id FROM transactions WHERE transfer_to_account_id = :a"
        " AND is_posted ORDER BY id"), {"a": into})]
    return rows, *(float(book.scalar("SELECT balance FROM accounts WHERE id = :a", a=i))
                   for i in (into, book.bank))


@pytest.mark.parametrize("kind, ways", [
    *((kind, ways) for kind in KINDS for ways in (
        ("planned", "direct"), ("recurring", "direct"), ("planned", "recurring"))),
    *(("loan", ("prepayment", way)) for way in ("direct", "planned", "recurring", "prepayment"))])
def test_two_ways_at_once_record_one(book, engine, holder, kind, ways):
    into = book.into(kind)
    paying = [Paying(book, kind, way) for way in ways]
    markers = book.marker(into, book.a), book.marker(into, book.b)
    rows, owed, bank = _ledger(book, into)
    assert rows == []
    replies = _together(engine, holder, into,
                        lambda: paying[0](markers[0], book.a),
                        lambda: paying[1](markers[1], book.b))
    assert sorted(r.status_code for r in replies)[1] == 409, [r.text for r in replies]
    _changed(max(replies, key=lambda r: r.status_code))
    won = min((0, 1), key=lambda i: replies[i].status_code)
    amount = {"direct": 500, "planned": 200, "recurring": 300, "prepayment": 700}[ways[won]]
    after, owed_after, bank_after = _ledger(book, into)
    assert [paid for paid, _ in after] == [amount]
    assert (owed_after, bank_after) == (owed + amount, bank - amount)


@pytest.mark.parametrize("payer", ["owner", "editor"])
@pytest.mark.parametrize("first", ["autopay", "payment"])
@pytest.mark.parametrize("kind", KINDS)
def test_autopay_and_a_payment_at_once(book, engine, holder, kind, first, payer):
    """Autopay posts the card's 400 installment, or what the loan still owes for October."""
    into, who = book.into(kind), book.a if payer == "owner" else book.b
    _switch_autopay_on(book, kind)
    marker = book.marker(into, who)
    _, owed, bank = _ledger(book, into)
    runs = {"autopay": lambda: _autopay_apart(book, kind),
            "payment": lambda: book.pay(kind, 500, marker, who)}
    order = [first, *(name for name in runs if name != first)]
    done = dict(zip(order, _together(engine, holder, into, *(runs[name] for name in order),
                                     in_order=True)))
    assert done["autopay"] == 1
    paid, owed_after, bank_after = _ledger(book, into)
    charged = book.scalar("SELECT coalesce(sum(amount), 0) FROM transactions WHERE is_posted"
                          " AND account_id = :a AND budget_entry_id IS NOT NULL", a=into)
    if first == "payment":
        _ok(done["payment"])
        by_autopay = [] if kind == "card" else [(500, book.a["id"])]
        assert paid == [(500, who["id"]), *by_autopay]
    else:
        detail = _changed(done["payment"])
        assert _items(detail)[:2] == ([("2026-10-15", 1_000), ("2026-11-16", 2_400)]
                                      if kind == "card" else [("2026-11-20", 1_000)])
        assert paid == ([] if kind == "card" else [(1_000, book.a["id"])])
    assert charged == (400 if kind == "card" else 0)
    total = sum(amount for amount, _ in paid)
    assert (owed_after, bank_after) == (owed + total - float(charged), bank - total)


@pytest.mark.parametrize("kind", KINDS)
def test_two_open_items(book, kind):
    into = book.into(kind)
    rows = [row for row, target in _rows(book, book.get("/dashboard/due", book.b))
            if target == into and row.get("source") in ("statement", "loan")]
    assert len(rows) >= 2 and len({row["due_date"] for row in rows}) >= 2, rows
    later = max(rows, key=lambda row: row["due_date"])
    _, owed, bank = _ledger(book, into)
    _ok(book.pay(kind, 1_000, later["due_marker"], book.b))
    paid = _ledger(book, into)
    assert paid == ([(1_000, book.b["id"])], owed + 1_000, bank - 1_000)
    detail = _changed(book.pay(kind, 1_000, later["due_marker"], book.b))
    assert _ledger(book, into) == paid
    # The later one was tapped; the oldest is what was settled.
    assert _items(detail)[0] == (("2026-11-16", 2_000) if kind == "card"
                                 else ("2026-11-20", 1_000))
    assert "2026-10" not in str(detail["items"])


def _payable(book, who, reply):
    """``{list: [(row, the card or loan it pays)]}``, by position in the reply, of the rows
    ``who`` can pay one from. Found from the rows' ids and the stored roles, never from the
    marker."""
    roles = {i: "owner" for i in book.db.execute(text(
        "SELECT id FROM accounts WHERE user_id = :u"), {"u": who["id"]}).scalars()}
    roles.update((r.account_id, r.role) for r in book.db.execute(text(
        "SELECT account_id, role FROM account_shares WHERE user_id = :u"), {"u": who["id"]}))
    kinds = dict(tuple(r) for r in book.db.execute(text(
        "SELECT id, account_type FROM accounts")))
    legs = {source: {r[0]: r[1:] for r in book.db.execute(text(sql))} for source, sql in (
        ("budget_entry", "SELECT id, account_id, transfer_to_account_id FROM budget_entries"),
        ("transaction", "SELECT id, transfer_from_account_id, transfer_to_account_id"
                        " FROM transactions WHERE NOT is_posted"))}
    book.db.rollback()
    sources = {
        "upcoming_this_month": None, "payables": None, "autopay_due": None,
        "card_statements_due": "statement", "missed": "budget_entry",
        "installment_review": "budget_entry", "installment_auto_post": "budget_entry",
        "card_missed": "budget_entry",
        "linked_pending": "transaction", "upcoming_occurrences": "budget_entry",
        "subscription_occurrences": "budget_entry", "unposted": "transaction"}
    lists = {name: reply[name] for name in sources if name in reply}
    lists = {name: rows["items"] if isinstance(rows, dict) else rows
             for name, rows in lists.items()}
    lists["card_charges"] = [c for card in reply["card_charges"] for c in card["charges"]]
    lists["card_missed"] = [m for card in reply["card_charges"] for m in card["missed"]]
    out = {}
    for name, rows in lists.items():
        for row in rows:
            if row.get("view") == "limited":
                continue
            source = sources.get(name) or row["source"]
            record = next((row[k] for k in ("source_id", "entry_id", "id") if k in row),
                          row.get("account_id"))
            assert record is not None, (name, row)
            if source in ("statement", "loan"):
                into = record
                allowed = roles.get(into) in (("owner", "admin") if source == "statement"
                                              else ("owner", "admin", "editor"))
            else:
                paid_from, into = legs[source].get(record, (None, None))
                allowed = all(roles.get(i) in ("owner", "admin", "editor")
                              for i in (paid_from, into))
            if allowed and str(kinds.get(into)).lower() in ("credit", "loan"):
                out.setdefault(name, []).append((row, into))
    return out


def _marked(node):
    """The ids of every dict in the reply that carries a marker."""
    if isinstance(node, dict):
        return ({id(node)} if "due_marker" in node else set()).union(
            *map(_marked, node.values()))
    return set().union(*map(_marked, node)) if isinstance(node, list) else set()


def test_dashboard_rows_share_the_account_marker(book):
    for kind in KINDS:
        into = book.into(kind)
        book.transfer(into, 100, "2026-11-08")
        book.transfer(into, 100, "2026-11-02")
        book.entry(into=into)
        missed = book.entry(into=into, day="2026-11-01")
        linked = book.transfer(into, 300, "2026-11-01")
        book.sql("UPDATE transactions SET budget_entry_id = :e, occurrence_date = transaction_date"
                 " WHERE id = :t", e=missed, t=linked)
    # On autopay, and overdue.
    auto = book.new_loan(name="Autopaid")
    book.sql("UPDATE accounts SET auto_post_enabled = TRUE WHERE id = :a", a=auto)
    sw_share(book.db, auto, book.b["id"], "admin", book.a["id"])
    # Paid from the card, so it is one of the card's charges too.
    book.transfer(book.loan, 50, "2026-11-08", source=book.card)
    # No card or loan is paid by these.
    book.transfer(book.savings, 100, "2026-11-08")
    book.entry(day="2026-11-09")
    # Paid in full by a transfer still planned: that is the one row left to pay it from. Ben
    # can't see this loan.
    covered = book.new_loan(-1_000, "Covered")
    last = book.transfer(covered, 1_000, "2026-11-07")

    both = {book.card, book.loan}
    expected = {"upcoming_this_month": both, "payables": both, "missed": both,
                "card_statements_due": {book.card}, "autopay_due": {auto},
                "card_charges": {book.loan}}
    only_due = {"upcoming_occurrences": both, "unposted": both,
                # Shown to the entry's creator only.
                "linked_pending": both}
    for who in (book.a, book.b):
        codes = {}
        if who is book.b:
            only_due.pop("linked_pending")
        for path, lists in (("due", {**expected, **only_due}), ("snapshot", expected)):
            reply = book.get(f"/dashboard/{path}", who)
            found = _payable(book, who, reply)
            assert set(found) == set(lists), path
            for name, accounts in lists.items():
                assert accounts <= {into for _, into in found[name]}, (path, name)
                for row, into in found[name]:
                    assert row.get("due_marker"), (path, name, row)
                    codes.setdefault(into, set()).add(row["due_marker"])
            # And no other row has one.
            assert _marked(reply) == {id(row) for rows in found.values() for row, _ in rows}
            if who is book.a:
                assert {(row["source"], row["source_id"]) for name in ("payables",
                        "upcoming_this_month") for row, into in found[name]
                        if into == covered} == {("transaction", last)}
        assert set(codes) == {book.card, book.loan, auto} | ({covered} if who is book.a else set())
        assert all(len(of) == 1 for of in codes.values()), codes
        assert len(set.union(*codes.values())) == len(codes)
    assert book.marker(book.card, book.a) != book.marker(book.card, book.b)

    # A viewer can pay nothing, so no row of theirs has a marker, limited ones included.
    for account_id in (book.bank, book.card, book.loan):
        sw_share(book.db, account_id, book.v["id"], "viewer", book.a["id"])
    for path in ("due", "snapshot"):
        reply = book.get(f"/dashboard/{path}", book.v)
        assert "limited" in str(reply) and _marked(reply) == set()
        assert _payable(book, book.v, reply) == {}


# --- AC3: what changes the marker -------------------------------------------------------------

def _part_payment(book, kind):
    _ok(book.pay(kind, 10, who=book.b))


def _switch_autopay_on(book, kind):
    """The loan's own, or that of a card installment of 400 due 20 October."""
    if kind == "loan":
        book.sql("UPDATE accounts SET auto_post_enabled = TRUE WHERE id = :a", a=book.loan)
        return
    month = book.entry(400, "2026-10-20", account=book.card, end_mode="after_occurrences",
                       max_occurrences=5)
    book.sql("UPDATE budget_entries SET auto_post_enabled = TRUE,"
             " installment_reviewed_at = now() WHERE id = :i", i=month)


def _autopay_apart(book, kind):
    """How many payments a run posts for Ana, in a session of its own."""
    from app.core.database import SessionLocal
    from app.models.user import User
    from app.services import posting

    run = posting.post_due_installments if kind == "card" else posting.post_due_loans
    with SessionLocal() as db:
        return run(db, through=date(2026, 11, 4), actor_scope=db.get(User, book.a["id"])).posted


def _autopay(book, kind):
    book.db.rollback()
    assert _autopay_apart(book, kind) == 1


def _new_planned(book, kind):
    book.transfer(book.into(kind), 10, "2026-11-25", who=book.b)


def _planned_posted(book, kind):
    _ok(book.post_planned(book.other_planned))


def _recurring_paid(book, kind):
    _ok(book.send("POST", f"/budget-entries/{book.other_entry}/materialize", {}))


def _moved_due(book, kind):
    if kind == "card":
        closes = [s["close_date"] for s in book.get(f"/cards/{book.card}/statements")["statements"]
                  if s["due_date"] == "2026-11-16"]
        r = book.send("PUT", f"/cards/{book.card}/statements/{closes[0]}/due-date",
                      {"due_date": "2026-11-18"})
    else:
        r = book.send("PUT", f"/accounts/{book.loan}/loan-due-dates/2026-11-20/date",
                      {"effective_date": "2026-11-21"})
    assert r.status_code == 200, r.text


CHANGES = {"part payment": _part_payment, "autopay": _autopay, "new planned": _new_planned,
           "planned posted": _planned_posted, "recurring paid": _recurring_paid,
           "moved due date": _moved_due}


@pytest.mark.parametrize("kind, change, way", [
    (kind, change, way) for kind in KINDS for change in CHANGES for way in WAYS
    # A loan paid by a recurring transfer can't be on autopay.
    if (kind, change, way) != ("loan", "autopay", "recurring")])
def test_each_change_is_noticed(book, kind, change, way):
    into = book.into(kind)
    # A planned payment of a due date would hold the loan's autopay, so that one is extra.
    paying = Paying(book, kind, way, prepayment=(kind, change) == ("loan", "autopay"))
    if change == "planned posted":
        book.other_planned = book.transfer(into, 20, "2026-11-12")
    elif change == "recurring paid":
        book.other_entry = book.entry(20, "2026-11-12", into)
    elif change == "autopay":
        _switch_autopay_on(book, kind)
    marker = book.marker(into, book.b)

    CHANGES[change](book, kind)
    before = book.state()
    _changed(paying(marker, book.b))
    assert book.state() == before
    _ok(paying(book.marker(into, book.b), book.b))


@pytest.mark.parametrize("kind", KINDS)
def test_change_outside_the_window_is_noticed(book, kind):
    into = book.into(kind)
    if kind == "loan":
        marker = book.marker(into, book.b)
        r = book.send("PUT", f"/accounts/{book.loan}/loan-due-dates/2027-03-20/date",
                      {"effective_date": "2027-03-22"})
        assert r.status_code == 200, r.text
    else:
        # A due date printed for the newest statement, past the 30 days the list looks ahead.
        close = max(s["close_date"] for s in book.get(f"/cards/{book.card}/statements")["statements"]
                    if s["is_closed"])
        path = f"/cards/{book.card}/statements/{close}/due-date"
        assert book.send("PUT", path, {"due_date": "2026-12-08"}).status_code == 200
        marker = book.marker(into, book.b)
        assert book.send("PUT", path, {"due_date": "2026-12-09"}).status_code == 200
    _changed(book.pay(kind, marker=marker, who=book.b))


def test_planned_payment_moved_to_another_bank_is_noticed(book):
    """A planned card payment: the API moves no loan payment to another account."""
    into = book.card

    def move(txn, account):
        _ok(book.send("PUT", f"/transactions/{txn}", {
            "account_id": account, "transfer_from_account_id": account}))

    planned = book.transfer(into, 200, "2026-11-20")
    marker = book.marker(into, book.b)
    move(planned, book.savings)
    before = book.state()
    _changed(book.pay("card", marker=marker, who=book.b))
    assert book.state() == before

    # Between two banks Ben can't see, only Ana's marker changes.
    other = book.account("Other private bank", "checking", 90_000)
    hidden = book.transfer(into, 50, "2026-11-20", source=book.private)
    seen = {who["id"]: book.marker(into, who) for who in (book.a, book.b)}
    move(hidden, other)
    assert book.marker(into, book.a) != seen[book.a["id"]]
    assert book.marker(into, book.b) == seen[book.b["id"]]
    _ok(book.pay("card", marker=seen[book.b["id"]], who=book.b))


def test_unrelated_purchase_keeps_the_marker(book):
    marker = book.marker(book.card, book.b)
    book.buy("2026-11-03", 700)  # on the statement still open
    book.buy("2026-11-05", 90, posted=False)
    assert book.marker(book.card, book.b) == marker
    _ok(book.pay("card", marker=marker, who=book.b))


@pytest.mark.parametrize("way", WAYS)
def test_bulk_post_that_changes_a_statement_is_noticed(book, way):
    paying = Paying(book, "card", way)
    late = book.entry(150, "2026-10-15", account=book.card, billing_kind="subscription")
    marker = book.marker(book.card, book.b)
    result = _ok(book.send("POST", f"/budget-entries/{late}/materialize-due", {}))
    assert len(result["results"]) == 1
    before = book.state()
    detail = _changed(paying(marker, book.b))
    assert ("2026-11-16", 2_150) in _items(detail)
    assert book.state() == before
    # One that lands on the open statement changes nothing that is due.
    new = book.entry(150, "2026-11-01", account=book.card, billing_kind="subscription")
    marker = book.marker(book.card, book.b)
    _ok(book.send("POST", f"/budget-entries/{new}/materialize-due", {}))
    _ok(paying(marker, book.b))
    # It still refuses transfers.
    transfer = book.entry(into=book.card, day="2026-11-01")
    refused = book.send("POST", f"/budget-entries/{transfer}/materialize-due", {})
    assert refused.status_code == 400


@pytest.mark.parametrize("kind", KINDS)
def test_planned_post_keeps_stale_copy_and_who_may_post(book, kind):
    into = book.into(kind)
    txn = book.transfer(into, 200, "2026-11-08", who=book.b)
    marker = book.marker(into)
    _ok(book.send("PUT", f"/transactions/{txn}", {"description": "Edited"}))
    version = book.get(f"/transactions/{txn}")["updated_at"]
    _part_payment(book, kind)

    # Both stale: the copy is named first. Then the marker alone.
    before = book.state()
    r = book.post_planned(txn, marker, expected_updated_at=None)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "stale_copy")
    _changed(book.post_planned(txn, marker, expected_updated_at=version))
    assert book.state() == before

    # Who may not post it today still may not, whatever they send.
    r = book.post_planned(txn, marker, book.v)
    assert (r.status_code, r.json()) == (404, {"detail": "Transaction not found"})
    # Its creator left: the owner of both accounts may still post it, marker and all.
    for account_id in (into, book.bank):
        book.role(account_id, book.b, None)
    current = book.marker(into)
    _changed(book.post_planned(txn, marker))
    assert _ok(book.post_planned(txn, current, expected_updated_at=version))["is_posted"] is True

    # A marker confirms a payment, and only one of a card or loan.
    other = book.transfer(into, 5, "2026-11-08")
    r = book.send("PUT", f"/transactions/{other}", {"amount": 6, "due_marker": marker})
    assert r.status_code == 422, r.text
    plain = book.transfer(book.private, 5, "2026-11-08")
    before = book.state()
    assert book.post_planned(plain, marker).status_code == 422
    assert book.state() == before


# --- AC4: repeated loan keys ------------------------------------------------------------------

LOAN_ROUTES = ("loan-payment", "loan-prepayment")


@pytest.mark.parametrize("route", LOAN_ROUTES)
def test_loan_replay(book, route):
    key, path = str(uuid.uuid4()), f"/accounts/{book.loan}/{route}"
    body = {"amount": 500, "due_marker": book.marker(book.loan, book.b)}
    first = book.send("POST", path, body, book.b, key)
    _ok(first)
    before = book.state()
    again = book.send("POST", path, body, book.b, key)
    assert (again.status_code, again.content) == (first.status_code, first.content)
    assert book.state() == before
    # Another key is another payment, and the marker is old by now.
    _changed(book.send("POST", path, body, book.b, str(uuid.uuid4())))


@pytest.mark.parametrize("source", ["named", "default"])
@pytest.mark.parametrize("route", LOAN_ROUTES)
def test_replay_after_role_change(book, route, source):
    key, path = str(uuid.uuid4()), f"/accounts/{book.loan}/{route}"
    body = {"amount": 500, **({"from_account_id": book.bank} if source == "named" else {})}
    first = book.send("POST", path, body, book.b, key)
    assert _ok(first)["transfer_from_account_id"] == book.bank
    for account_id, detail in ((book.bank, "from_account_id account not found"),
                               (book.loan, "Account not found")):
        for role in ("viewer", None):
            book.role(account_id, book.b, role)
            r = book.send("POST", path, body, book.b, key)
            assert (r.status_code, r.json()) == (404, {"detail": detail})
        book.role(account_id, book.b, "editor")
        assert book.send("POST", path, body, book.b, key).content == first.content
    # The default changing since changes nothing about the account that paid.
    book.sql("UPDATE accounts SET payment_account_id = :p WHERE id = :l", p=book.private,
             l=book.loan)
    assert book.send("POST", path, body, book.b, key).content == first.content


@pytest.mark.parametrize("route", LOAN_ROUTES)
def test_loan_key_rules(book, engine, holder, route):
    key, path = str(uuid.uuid4()), f"/accounts/{book.loan}/{route}"
    body = {"amount": 500}
    assert book.send("POST", path, body, key="not-a-uuid").status_code == 422
    # A refused request keeps no key.
    refused = {"amount": 50_000, **({"principal": 50_000, "interest": 0}
                                    if route == "loan-payment" else {})}
    assert book.send("POST", path, refused, key=key).status_code == 400
    replies = _together(engine, holder, book.loan,
                        *[lambda: book.send("POST", path, body, key=key)] * 2)
    assert replies[0].content == replies[1].content and _ok(replies[0])
    assert book.payments(book.loan) == 1
    assert book.send("POST", path, {"amount": 501}, key=key).status_code == 422
    other = next(r for r in LOAN_ROUTES if r != route)
    assert book.send("POST", f"/accounts/{book.loan}/{other}", body, key=key).status_code == 422
    # Keys are per person, and no key at all works as before.
    _ok(book.send("POST", path, body, book.b, key))
    _ok(book.send("POST", path, body))
    assert book.payments(book.loan) == 3


# --- AC5: already paid ------------------------------------------------------------------------

ENTRY_KINDS = ("bill", *KINDS)


def _recurring(book, kind, **extra):
    return book.entry(into=None if kind == "bill" else book.into(kind), **extra)


def _entry_marker(book, kind, who):
    return None if kind == "bill" else book.marker(book.into(kind), who)


def _already(r, txn):
    assert r.status_code == 200, r.text
    assert r.headers["X-Occurrence-Outcome"] == "already_posted"
    assert r.headers["X-Occurrence-Recorded"] == "2026-11-10"
    assert r.headers["X-Occurrences-Skipped-Count"] == "0"
    assert r.json()["id"] == txn


@pytest.mark.parametrize("kind", ENTRY_KINDS)
def test_already_paid_after_schedule_moved(book, kind):
    entry = _recurring(book, kind)
    markers = [_entry_marker(book, kind, who) for who in (book.a, book.b)]
    first = book.mark_paid(entry, marker=markers[0])
    assert first.status_code == 201 and first.headers["X-Occurrence-Outcome"] == "created"
    before = book.state()
    second = book.mark_paid(entry, marker=markers[1], who=book.b)
    _already(second, first.json()["id"])
    # The entry already there, as this person may see it.
    assert (first.json()["view"], second.json()["view"]) == ("full", "shared_full")
    assert book.state() == before


@pytest.mark.parametrize("ends", [{"end_mode": "on_date", "end_date": "2026-11-30T00:00:00"},
                                  {"end_mode": "after_occurrences", "max_occurrences": 1}])
@pytest.mark.parametrize("kind", ENTRY_KINDS)
def test_already_paid_after_last_one(book, kind, ends):
    entry = _recurring(book, kind, **ends)
    marker = _entry_marker(book, kind, book.b)
    txn = _ok(book.mark_paid(entry, marker=_entry_marker(book, kind, book.a)))["id"]
    assert book.scalar("SELECT is_active FROM budget_entries WHERE id = :i", i=entry) is False
    before = book.state()
    _already(book.mark_paid(entry, marker=marker, who=book.b), txn)
    assert book.state() == before


@pytest.mark.parametrize("kind", ENTRY_KINDS)
def test_already_paid_comes_first(book, kind):
    entry = _recurring(book, kind)
    marker = _entry_marker(book, kind, book.b)
    txn = _ok(book.mark_paid(entry, marker=_entry_marker(book, kind, book.a)))["id"]
    # The amount, the schedule and what is owed all change; then the entry is paused.
    book.edit_entry(entry, amount=999, next_occurrence="2026-12-22T00:00:00")
    if kind != "bill":
        _part_payment(book, kind)
    before = book.state()
    _already(book.mark_paid(entry, marker=marker, who=book.b), txn)
    _already(book.mark_paid(entry, amount=1, due="2026-11-11", marker=marker, who=book.b), txn)
    assert book.state() == before
    book.sql("UPDATE budget_entries SET is_active = FALSE WHERE id = :i", i=entry)
    _already(book.mark_paid(entry, marker=marker, who=book.b), txn)
    # The access check still comes before it.
    r = book.mark_paid(entry, marker=marker, who=book.v)
    assert (r.status_code, r.json()) == (404, {"detail": "Budget entry not found"})


def test_already_paid_from_another_account(book):
    entry = book.entry()
    txn = _ok(book.mark_paid(entry, account_id=book.private))["id"]
    before = book.state()
    _already(book.mark_paid(entry), txn)
    # Ben can't see the account it was paid from: refused, and told nothing about that.
    detail = _changed(book.mark_paid(entry, who=book.b))
    assert _items(detail) == [] and str(txn) not in str(detail)
    assert book.state() == before


def _linked(book, entry, account, kind="debit", amount=300, **extra):
    """A posted row of Ana's, tied to the entry's 10 November by hand: the schedule stays."""
    return _ok(book.send("POST", "/transactions/", {
        "account_id": account, "transaction_type": kind, "amount": amount,
        "description": "Tied by hand", "transaction_date": "2026-11-10T00:00:00",
        "is_posted": True, "budget_entry_id": entry, **extra}))["id"]


def test_bill_paid_from_an_account_this_person_cannot_see(book):
    """Ana paid it from her private bank and its schedule still holds the day. Ben's
    confirmation is refused, and says nothing about a payment."""
    entry = book.entry()
    txn = _linked(book, entry, book.private)
    assert "2026-11-10" in str(book.scalar(
        "SELECT next_occurrence FROM budget_entries WHERE id = :i", i=entry))
    before = book.state()
    r = book.mark_paid(entry, who=book.b)
    detail = _changed(r)
    # The day is not owed any more, so it is left out.
    assert (_items(detail), detail["total"]) == ([], 0)
    assert (detail["source"], detail["source_id"]) == ("budget_entry", entry)
    assert "Private" not in r.text and str(txn) not in r.text and "paid" not in r.text
    assert not {h for h in r.headers if h.lower().startswith("x-occurrence")}
    # The same when the amount is wrong too, and for the days after it.
    assert _changed(book.mark_paid(entry, amount=1, who=book.b)) == detail
    assert _items(_changed(book.mark_paid(
        entry, day="2026-12-10", amount=1, who=book.b))) == [("2026-12-10", 300)]
    assert book.state() == before
    # Ana sees her payment.
    r = book.mark_paid(entry)
    _already(r, txn)
    assert book.state() == before


@pytest.mark.parametrize("kind", KINDS)
def test_paid_transfer_whose_schedule_still_holds_the_day(book, kind):
    into = book.into(kind)
    entry = book.entry(into=into)
    txn = _linked(book, entry, book.bank, "transfer", transfer_from_account_id=book.bank,
                  transfer_to_account_id=into)
    marker = book.marker(into, book.b)
    before = book.state()
    _already(book.mark_paid(entry, marker=marker, who=book.b), txn)
    assert book.state() == before


@pytest.mark.parametrize("posted", [True, False])
@pytest.mark.parametrize("shared", [True, False])
def test_debit_tied_to_a_recurring_transfer_does_not_pay_it(book, shared, posted):
    if not shared:
        for account_id in (book.bank, book.loan):
            book.role(account_id, book.b, None)
    who = book.b if shared else book.a
    entry = book.entry(into=book.loan)
    debit = _linked(book, entry, book.bank, amount=450, is_posted=posted)
    paid = book.payments(book.loan)
    r = book.mark_paid(entry, marker=book.marker(book.loan), who=book.a)
    assert r.status_code == 201, r.text
    assert r.headers["X-Occurrence-Outcome"] == "created"
    assert r.json()["transfer_to_account_id"] == book.loan and r.json()["id"] != debit
    assert r.json()["amount"] == 300
    assert book.get(f"/transactions/{debit}")["is_posted"] is posted
    assert book.payments(book.loan) == paid + 1
    _already(book.mark_paid(entry, marker="0" * 16, who=who), r.json()["id"])


@pytest.mark.parametrize("account", ["bank", "savings", "private"])
def test_transfer_tied_to_a_bill_pays_it(book, account):
    """On the bill's own account or another. Ben can't read the one between Ana's own two."""
    entry, source = book.entry(), getattr(book, account)
    into = book.account("Landlord", "checking", 0)
    txn = _linked(book, entry, source, "transfer", transfer_from_account_id=source,
                  transfer_to_account_id=into)
    before = book.state()
    _already(book.mark_paid(entry), txn)
    r = book.mark_paid(entry, who=book.b)
    if account == "private":
        assert _items(_changed(r)) == [] and str(txn) not in r.text
    else:
        _already(r, txn)
    # The ledger, the balances and the schedule are as they were.
    assert book.state() == before


def test_planned_transfer_tied_to_a_bill_is_the_row_posted(book):
    entry = book.entry(account=book.private)
    txn = _linked(book, entry, book.private, "transfer", is_posted=False,
                  transfer_from_account_id=book.private, transfer_to_account_id=book.savings)
    r = book.mark_paid(entry)
    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (200, "posted_pending"), r.text
    assert (r.json()["id"], r.json()["is_posted"]) == (txn, True)
    assert book.payments(book.savings) == 1


@pytest.mark.parametrize("posted", [True, False])
@pytest.mark.parametrize("account", ["bank", "savings"])
def test_money_received_does_not_pay_a_bill(book, account, posted):
    entry = book.entry()
    credit = _linked(book, entry, getattr(book, account), "credit", 450, is_posted=posted)
    r = book.mark_paid(entry)
    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (201, "created"), r.text
    assert r.json()["id"] != credit
    assert (r.json()["transaction_type"], r.json()["amount"]) == ("debit", 300)
    assert book.get(f"/transactions/{credit}")["is_posted"] is posted


@pytest.mark.parametrize("kind", ENTRY_KINDS)
def test_mark_paid_repeat_returns_the_first_answer(book, kind):
    entry, key = _recurring(book, kind), str(uuid.uuid4())
    marker = _entry_marker(book, kind, book.b)
    first = book.mark_paid(entry, marker=marker, who=book.b, key=key)
    assert first.status_code == 201, first.text
    before = book.state()
    again = book.mark_paid(entry, marker=marker, who=book.b, key=key)
    assert (again.status_code, again.content) == (201, first.content)
    assert again.headers["X-Occurrence-Outcome"] == "created"
    assert book.state() == before
    # An "already paid" answer repeats too.
    other = str(uuid.uuid4())
    paid = book.mark_paid(entry, marker=marker, who=book.a, key=other)
    _already(paid, first.json()["id"])
    assert book.mark_paid(entry, marker=marker, who=book.a, key=other).content == paid.content


# --- AC6: an unpaid occurrence that changed ---------------------------------------------------

@pytest.mark.parametrize("kind", ENTRY_KINDS)
def test_moved_unpaid_bill(book, kind):
    entry = _recurring(book, kind)
    marker = _entry_marker(book, kind, book.b)
    r = book.send("PUT", f"/budget-entries/{entry}/occurrences/2026-11-10/date",
                  {"effective_date": "2026-11-12"})
    assert r.status_code == 200, r.text
    before = book.state()
    detail = _changed(book.mark_paid(entry, marker=marker, who=book.b))
    assert (detail["source"], detail["source_id"], detail["name"], detail["currency"]) == (
        "budget_entry", entry, "Recurring", "PHP")
    assert _items(detail) == [("2026-11-12", 300)] and detail["total"] == 300
    assert book.state() == before
    _ok(book.mark_paid(entry, due="2026-11-12", marker=marker, who=book.b))


@pytest.mark.parametrize("kind", ENTRY_KINDS)
def test_unpaid_bill_amount_changed(book, kind):
    entry = _recurring(book, kind)
    marker = _entry_marker(book, kind, book.b)
    book.edit_entry(entry, amount=350)
    before = book.state()
    assert _items(_changed(book.mark_paid(entry, marker=marker, who=book.b))) == [
        ("2026-11-10", 350)]
    assert book.state() == before
    _ok(book.mark_paid(entry, amount=350, marker=marker, who=book.b))


def test_pending_bill_is_confirmed_at_its_own_amount(book):
    entry = book.entry()
    _ok(book.send("POST", "/transactions/", {
        "account_id": book.bank, "transaction_type": "debit", "amount": 320,
        "transaction_date": "2026-11-10T00:00:00", "is_posted": False,
        "budget_entry_id": entry}))
    assert _items(_changed(book.mark_paid(entry))) == [("2026-11-10", 320)]
    r = book.mark_paid(entry, amount=320)
    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (200, "posted_pending"), r.text
    assert r.json()["amount"] == 320


@pytest.mark.parametrize("kind", ENTRY_KINDS)
@pytest.mark.parametrize("change", ["another day", "ended", "paused"])
def test_occurrence_removed_by_a_schedule_change(book, kind, change):
    entry = _recurring(book, kind)
    marker = _entry_marker(book, kind, book.b)
    if change == "another day":
        book.edit_entry(entry, next_occurrence="2026-11-13T00:00:00")
    elif change == "ended":
        book.edit_entry(entry, end_mode="on_date", end_date="2026-11-09T00:00:00",
                        next_occurrence="2026-11-09T00:00:00")
    else:
        book.sql("UPDATE budget_entries SET is_active = FALSE WHERE id = :i", i=entry)
    before = book.state()
    detail = _changed(book.mark_paid(entry, marker=marker, who=book.b))
    assert _items(detail) == {"another day": [("2026-11-13", 300)],
                              "ended": [("2026-11-09", 300)], "paused": []}[change]
    assert book.state() == before


@pytest.mark.parametrize("sent", [
    ("confirmed_due_date",), ("confirmed_amount",), ("due_marker",),
    ("occurrence_date", "confirmed_due_date"), ("occurrence_date", "confirmed_amount"),
    ("confirmed_due_date", "confirmed_amount"), ("occurrence_date", "due_marker"),
    ("occurrence_date", "confirmed_due_date", "due_marker"),
    ("occurrence_date", "confirmed_amount", "due_marker"),
    ("confirmed_due_date", "confirmed_amount", "due_marker"),
    ("confirmed_due_date", "due_marker"), ("confirmed_amount", "due_marker"),
], ids="+".join)
def test_incomplete_confirmation(book, sent):
    entry = book.entry(into=book.card)
    whole = {"occurrence_date": "2026-11-10T00:00:00", "confirmed_due_date": "2026-11-10",
             "confirmed_amount": 300, "due_marker": book.marker(book.card)}
    before = book.state()
    path = f"/budget-entries/{entry}/materialize"
    r = book.send("POST", path, {name: whole[name] for name in sent})
    assert r.status_code == 422, r.text
    # Confirmed, but not what the card owed: this entry pays one.
    r = book.send("POST", path, {k: v for k, v in whole.items() if k != "due_marker"})
    assert r.status_code == 422, r.text
    # A marker on an entry that pays no card or loan.
    r = book.send("POST", f"/budget-entries/{book.entry()}/materialize", whole)
    assert r.status_code == 422, r.text
    assert book.state()["transactions"] == before["transactions"]
    # The scheduled day alone is no confirmation, and works as before.
    _ok(book.send("POST", path, {"occurrence_date": whole["occurrence_date"]}))


@pytest.mark.parametrize("kind", ENTRY_KINDS)
def test_confirmed_bill_may_be_paid_with_another_amount_or_date(book, kind):
    entry = _recurring(book, kind)
    txn = _ok(book.mark_paid(entry, marker=_entry_marker(book, kind, book.b), who=book.b,
                             transaction_date="2026-11-03T00:00:00"))
    assert txn["transaction_date"][:10] == "2026-11-03"
    r = book.send("POST", f"/budget-entries/{entry}/materialize", {
        "occurrence_date": "2026-12-10T00:00:00", "confirmed_due_date": "2026-12-10",
        "confirmed_amount": 300, "amount": 275,
        "due_marker": _entry_marker(book, kind, book.b)}, book.b)
    assert _ok(r)["amount"] == 275


def test_charging_a_bill_to_a_card_works_as_before(book):
    entry = book.entry(account=book.card, billing_kind="bill")
    r = book.mark_paid(entry, amount=1, is_posted=False)  # not what is confirmed
    assert r.status_code == 201 and r.json()["is_posted"] is False, r.text
    # A refund tied to the occurrence is no payment: the charge is recorded, confirmed or not.
    for confirmed in (True, False):
        entry = book.entry(account=book.card, billing_kind="bill")
        refund = _linked(book, entry, book.card, "credit")
        row = book.get(f"/transactions/{refund}")
        r = (book.mark_paid(entry, is_posted=False) if confirmed else
             book.send("POST", f"/budget-entries/{entry}/materialize",
                       {"occurrence_date": "2026-11-10T00:00:00", "is_posted": False}))
        assert r.status_code == 201, r.text
        assert (r.json()["is_posted"], r.json()["transaction_type"], r.json()["amount"]) == (
            False, "debit", 300)
        assert book.get(f"/transactions/{refund}") == row


@pytest.mark.parametrize("posted", [True, False])
@pytest.mark.parametrize("kind", ["credit", "debit", "transfer"])
def test_pay_from_another_account_with_a_row_tied_to_the_bill(book, kind, posted):
    entry = book.entry()
    legs = ({"transfer_from_account_id": book.bank, "transfer_to_account_id": book.savings}
            if kind == "transfer" else {})
    txn = _linked(book, entry, book.bank, kind, is_posted=posted, **legs)
    row = book.get(f"/transactions/{txn}")
    before = book.state()
    # Without the confirmation, any row refuses it, as before.
    plain = book.send("POST", f"/budget-entries/{entry}/materialize", {
        "occurrence_date": "2026-11-10T00:00:00", "account_id": book.private})
    assert plain.status_code == 409 and book.state() == before, plain.text

    r = book.mark_paid(entry, account_id=book.private)
    if kind == "credit":
        assert r.status_code == 201, r.text
        assert (r.json()["account_id"], r.json()["transaction_type"], r.json()["amount"]) == (
            book.private, "debit", 300)
        assert book.scalar("SELECT balance FROM accounts WHERE id = :a", a=book.private) == 89_700
        assert book.get(f"/transactions/{txn}") == row
        return
    if posted:
        _already(r, txn)
    else:
        assert (r.status_code, r.json()) == (409, plain.json())
    assert book.state() == before


# --- AC7: what the refusal says ---------------------------------------------------------------

def test_conflict_shows_what_is_owed_now(book):
    marker = book.marker(book.card, book.b)
    _ok(book.pay("card", 400))
    assert _changed(book.pay("card", marker=marker, who=book.b)) == {
        "code": "due_changed", "message": "What is owed changed since you confirmed; "
                                          "check it and try again",
        "source": "statement", "source_id": book.card, "name": "Card", "currency": "PHP",
        "items": [{"due_date": "2026-10-15", "amount": 600.0},
                  {"due_date": "2026-11-16", "amount": 2_000.0}], "total": 2_600.0}

    marker = book.marker(book.loan, book.b)
    _ok(book.pay("loan", 400))
    detail = _changed(book.pay("loan", marker=marker, who=book.b))
    assert (detail["source"], detail["source_id"], detail["name"]) == ("loan", book.loan, "Loan")
    # Through 4 December, the 30 days the due list looks ahead.
    assert _items(detail) == [("2026-10-20", 600), ("2026-11-20", 1_000)]
    assert detail["total"] == 1_600


@pytest.mark.parametrize("kind", KINDS)
def test_conflict_after_full_payment(book, kind):
    into = book.into(kind)
    marker = book.marker(into, book.b)
    _ok(book.pay(kind, 3_000 if kind == "card" else 12_000))
    assert into not in {t for _, t in _rows(book, book.get("/dashboard/due", book.b))}
    detail = _changed(book.pay(kind, marker=marker, who=book.b))
    assert (detail["items"], detail["total"], detail["currency"]) == ([], 0, "PHP")


def test_loan_conflict_shows_the_next_item_after_the_window(book):
    marker = book.marker(book.loan, book.b)
    # October and November are paid: the next one is later than the due list looks.
    _ok(book.pay("loan", 2_000))
    detail = _changed(book.pay("loan", marker=marker, who=book.b))
    assert (_items(detail), detail["total"]) == ([("2026-12-20", 1_000)], 1_000)
    _ok(book.pay("loan", 10_000))
    detail = _changed(book.pay("loan", marker=marker, who=book.b))
    assert (_items(detail), detail["total"]) == ([], 0)


def test_loan_conflict_skips_what_planned_payments_cover(book):
    marker = book.marker(book.loan, book.b)
    book.transfer(book.loan, 2_000, "2026-11-08")  # October's and November's
    detail = _changed(book.pay("loan", marker=marker, who=book.b))
    assert (_items(detail), detail["total"]) == ([("2026-12-20", 1_000)], 1_000)


def test_loan_conflict_when_planned_payments_cover_it_all(book):
    """Nothing is paid until they are posted, so what is due first still shows."""
    small = book.new_loan(-1_500, "Small")
    planned = book.transfer(small, 1_500, "2026-11-08")
    # Moving a due date they cover changes no item left to pay, and is still a change.
    marker = book.marker(small)
    r = book.send("PUT", f"/accounts/{small}/loan-due-dates/2026-10-20/date",
                  {"effective_date": "2026-10-22"})
    assert r.status_code == 200, r.text
    detail = _changed(book.post_planned(planned, marker))
    assert (_items(detail), detail["total"]) == ([("2026-10-22", 1_000)], 1_000)
    marker = book.marker(small)
    book.transfer(small, 100, "2026-11-09")
    detail = _changed(book.post_planned(planned, marker))
    assert (_items(detail), detail["total"]) == ([("2026-10-22", 1_000)], 1_000)
    _ok(book.post_planned(planned, book.marker(small)))
    detail = _changed(book.pay("loan", 1, "0" * 16, account=small))
    assert (_items(detail), detail["total"]) == ([], 0)


@pytest.mark.parametrize("way", WAYS)
@pytest.mark.parametrize("lost", ["before", "while waiting"])
@pytest.mark.parametrize("kind", KINDS)
def test_conflict_respects_access(book, engine, holder, kind, lost, way):
    into = book.into(kind)
    paying = Paying(book, kind, way)
    marker = book.marker(into, book.b)
    _part_payment(book, kind)
    before = book.state()
    revoke = "UPDATE account_shares SET role = 'viewer' WHERE account_id = :a AND user_id = :u"
    if lost == "before":
        book.sql(revoke, a=into, u=book.b["id"])
        r = paying(marker, book.b)
    else:
        holder.execute(text("SELECT id FROM accounts WHERE id = :a FOR UPDATE"), {"a": into})
        holder.execute(text(revoke), {"a": into, "u": book.b["id"]})
        r = _race(engine, holder, lambda: paying(marker, book.b))
    assert r.status_code == 404, r.text
    assert r.json() == {"detail": {"direct": "Account not found",
                                   "planned": "Transaction not found",
                                   "recurring": "Budget entry not found"}[way]}
    assert book.state() == before


@pytest.mark.parametrize("kind", KINDS)
def test_hidden_payment_keeps_marker_and_outcome(book, kind):
    """The same book with and without a change in a payment Ben can't see, which leaves the
    amounts and dates he can see alone."""
    into = book.into(kind)
    if kind == "card":
        hidden = book.transfer(into, 100, "2026-11-20", source=book.private)
    seen = {who["id"]: book.marker(into, who) for who in (book.a, book.b)}
    refused = _changed(book.pay(kind, marker="0" * 16, who=book.b))

    if kind == "card":
        book.sql("UPDATE transactions SET transaction_date = '2026-11-21' WHERE id = :i",
                 i=hidden)
    else:  # a planned extra payment is taken off no due date until it is posted
        _ok(book.send("POST", f"/accounts/{into}/loan-prepayment", {
            "amount": 100, "from_account_id": book.private, "is_posted": False,
            "transaction_date": "2026-11-20T00:00:00"}))
    assert book.marker(into, book.a) != seen[book.a["id"]]
    assert book.marker(into, book.b) == seen[book.b["id"]]
    assert _changed(book.pay(kind, marker="0" * 16, who=book.b)) == refused
    _changed(book.pay(kind, marker=seen[book.a["id"]], who=book.a))
    _ok(book.pay(kind, marker=seen[book.b["id"]], who=book.b))
