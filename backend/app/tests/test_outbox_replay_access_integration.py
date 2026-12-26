"""Keyed replays recheck access on the nine outbox routes (STU-832).

Nine routes in ``OUTBOX_ENDPOINTS`` checked access inside the handler, after the
idempotency dependency had already answered a repeated ``Idempotency-Key`` with its
stored response: a caller who had lost access to a shared account, card or entry got
the stored answer back. They now take ``idempotency_deferred`` (STU-829's pattern): a
stored answer comes back to the handler, which rechecks the caller's permissions for
what the original request did before returning it unchanged, or returns the route's
existing refusal.

Stored records come in two formats. A legacy record is one the previous revision
wrote (no replay metadata); a fixed record carries the replay metadata committed with
the response. A legacy record is made here by clearing the metadata of a fresh one,
which leaves exactly the row the previous revision stored. On that revision (no
``replay_meta`` column) every record is legacy and each refusal scenario asserts the
old replay instead: the stored answer, byte for byte.

Reference: Thursday 2027-03-18, 02:00 UTC (10:00 in Manila). Card statements close
on the 24th (the one reconciled closes on 2027-02-24); account statements cover
February 2027. Skips without a database. Every figure is made up.
"""
import json
import os
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from functools import partial
from pathlib import Path
from typing import Any, Callable, Tuple

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.core.idempotency import OUTBOX_ENDPOINTS, request_hash
from app.models.idempotency_key import IdempotencyKey
from app.tests.conftest import API, PASSWORD, sw_db_reachable, sw_post, sw_share
from app.tests.test_card_charges_integration import pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

REF = datetime(2027, 3, 18, 2, 0)
# Whether this revision stores replay metadata (the fix); the previous one does not.
FIXED = hasattr(IdempotencyKey, "replay_meta")
FORMATS = ("fixed", "legacy")

LEGACY = "Request key format is no longer supported; resend with a new key"
CANT_EDIT = "This occurrence is recorded on a transaction you can't edit"
GONE = "Transaction no longer exists; resend with a new key"
MOVED = "Transaction moved since the original request"
ENTRY_404 = (404, {"detail": "Budget entry not found"})
ACCOUNT_404 = (404, {"detail": "Account not found"})
JOIN_TIMEOUT = 15

REPEAT = {"cadence": "monthly", "end_mode": "indefinite"}


def _detail(message):
    return {"detail": message}


def row_refusal(row_id, line_no, kind, reason):
    """The reconcile apply's existing row-refusal body (409)."""
    return {"detail": {"message": f"Row {row_id} ({kind}) was refused: {reason}",
                       "row_id": row_id, "line_no": line_no, "reason": reason}}


SNAPSHOT_SQL = {
    "transactions": "SELECT * FROM transactions WHERE user_id = ANY(:u) OR account_id = ANY(:a)"
                    " OR transfer_from_account_id = ANY(:a) OR transfer_to_account_id = ANY(:a)"
                    " ORDER BY id",
    "accounts": "SELECT * FROM accounts WHERE id = ANY(:a) OR user_id = ANY(:u) ORDER BY id",
    "budget_entries": "SELECT * FROM budget_entries WHERE user_id = ANY(:u) ORDER BY id",
    "idempotency_keys": "SELECT * FROM idempotency_keys WHERE user_id = ANY(:u)"
                        " ORDER BY user_id, key",
    "card_statements": "SELECT * FROM card_statements WHERE card_id = ANY(:a)"
                       " ORDER BY card_id, close",
    "statement_reconciliations": "SELECT * FROM statement_reconciliations"
                                 " WHERE card_id = ANY(:a) ORDER BY id",
    "account_statement_reconciliations": "SELECT * FROM account_statement_reconciliations"
                                         " WHERE account_id = ANY(:a) ORDER BY id",
    "due_overrides": "SELECT * FROM card_statement_due_overrides WHERE account_id = ANY(:a)",
    "minimums": "SELECT * FROM card_statement_minimums WHERE account_id = ANY(:a)",
}


class World:
    """An owner (Olive) whose accounts are shared with the caller (Mia), plus any
    other people a scenario needs. Every account and person is tracked for the
    state snapshot; ``sw_people`` removes them afterwards."""

    def __init__(self, client, db, make_person, people=None):
        self.client, self.db = client, db
        self._make = make_person
        self.people, self.accounts = [], []
        if people is not None:  # an existing population: owner first, then the caller
            self.people = list(people)
            self.owner, self.me = self.people[0], self.people[1]
            return
        self.owner = self.person("Olive", "Owner")
        self.me = self.person("Mia", "Member")

    def person(self, first="Pat", last="Person"):
        p = self._make(first, last)
        self.people.append(p)
        return p

    def account(self, name, who=None, account_type="checking", balance=50_000, **extra):
        account = sw_post(self.client, who or self.owner, "/accounts/", {
            "name": name, "account_type": account_type, "balance": balance, **extra})["id"]
        self.accounts.append(account)
        return account

    def card(self, name, who=None, **extra):
        payer = self.account(f"{name} payer", who)
        return self.account(name, who, "credit", 0, billing_cycle_start=24,
                            days_until_due_date=21, payment_account_id=payer, **extra)

    def share(self, account, who=None, role="editor"):
        return sw_share(self.db, account, (who or self.me)["id"], role, self.owner["id"])

    def revoke(self, share_id, how="removed"):
        """Remove the share, or downgrade it to ``how``."""
        if how == "removed":
            self.sql("DELETE FROM account_shares WHERE id = :s", s=share_id)
        else:
            self.sql("UPDATE account_shares SET role = :r WHERE id = :s", r=how, s=share_id)

    def sql(self, statement, **params):
        self.db.rollback()
        result = self.db.execute(text(statement), params)
        self.db.commit()
        return result

    def call(self, path, body=None, who=None, key=None, raw=None):
        headers = dict((who or self.me)["headers"])
        if key is not None:
            headers["Idempotency-Key"] = key
        if raw is not None:
            return self.client.post(f"{API}{path}", content=raw,
                                    headers={**headers, "Content-Type": "application/json"})
        return self.client.post(f"{API}{path}", json=body, headers=headers)

    def ok(self, path, body=None, who=None, key=None):
        r = self.call(path, body, who=who, key=key)
        assert r.status_code in (200, 201), (path, r.status_code, r.text)
        return r.json()

    def snapshot(self, *skip):
        self.db.rollback()
        params = {"u": [p["id"] for p in self.people], "a": list(self.accounts) or [0]}
        out = {name: [tuple(r) for r in self.db.execute(text(sql), params)]
               for name, sql in SNAPSHOT_SQL.items() if name not in skip}
        self.db.rollback()
        return out

    def key_row(self, who, key):
        self.db.rollback()
        row = self.db.execute(text("SELECT * FROM idempotency_keys WHERE user_id = :u AND key = :k"),
                              {"u": who["id"], "k": key}).mappings().first()
        self.db.rollback()
        return dict(row) if row is not None else None

    def make_legacy(self, who, key):
        """Turn a fresh record into the previous revision's: no replay metadata. On that
        revision every record already is one."""
        if FIXED:
            result = self.sql("UPDATE idempotency_keys SET replay_meta = NULL "
                              "WHERE user_id = :u AND key = :k", u=who["id"], k=key)
            assert result.rowcount == 1

    def meta(self, who, key):
        row = self.key_row(who, key)
        assert row is not None and row["status_code"] is not None, row
        return row.get("replay_meta")


@pytest.fixture
def w(sw_client, sw_db, sw_people, monkeypatch):
    pin_clock(monkeypatch, REF)
    return World(sw_client, sw_db, sw_people)


@pytest.fixture
def engine():
    e = create_engine(os.environ["DATABASE_URL"])
    yield e
    e.dispose()


def _headers(r):
    return {k.lower(): v for k, v in r.headers.items() if k.lower() != "date"}


@dataclass
class Case:
    request: Callable[[str], Any]   # key -> response: the original request, and its replay
    change: Callable[[], None]      # the access or state change made after the original
    expected: Tuple[int, Any]       # the refusal after the fix (status, body)
    who: dict                       # the caller


def run_refusal(w, case: Case, key_format: str):
    """The original keyed request, the change, then the replay: refused after the fix,
    the old replay on the previous revision; nothing changed either way."""
    key = str(uuid.uuid4())
    first = case.request(key)
    assert first.status_code in (200, 201), first.text
    if key_format == "legacy":
        w.make_legacy(case.who, key)
    case.change()
    before = w.snapshot()
    again = case.request(key)
    if FIXED:
        assert (again.status_code, again.json()) == case.expected, again.text
        assert again.content != first.content
    else:
        assert again.status_code == first.status_code, again.text
        assert again.content == first.content
    assert w.snapshot() == before
    return first, again


def run_preserved(w, request, who, key_format, change=None):
    """The original keyed request, any unrelated change, then the replay: the stored
    status, body and headers, and nothing changed."""
    key = str(uuid.uuid4())
    first = request(key)
    assert first.status_code in (200, 201), first.text
    if key_format == "legacy":
        w.make_legacy(who, key)
    if change is not None:
        change()
    before = w.snapshot()
    again = request(key)
    assert again.status_code == first.status_code, again.text
    assert again.content == first.content
    assert _headers(again) == _headers(first)
    assert w.snapshot() == before
    return first


def _first_answer_kept(request):
    """``request``, also keeping its first response for a change that reads it."""
    kept = {}

    def keyed(key):
        r = request(key)
        kept.setdefault("first", r)
        return r

    return keyed, kept


# --- bodies -----------------------------------------------------------------------------------

def _txn_body(account, amount=250, **extra):
    return {"account_id": account, "transaction_type": "debit", "amount": amount,
            "description": "Groceries", "transaction_date": "2027-03-01T00:00:00",
            "is_posted": True, **extra}


def _transfer_body(source, destination, amount=400, **extra):
    return {"account_id": source, "transaction_type": "transfer", "amount": amount,
            "transfer_from_account_id": source, "transfer_to_account_id": destination,
            "description": "Move", "transaction_date": "2027-03-01T00:00:00",
            "is_posted": True, **extra}


def _entry_body(account, **extra):
    return {"name": "Rent", "entry_type": "expense", "amount": 1000, "cadence": "monthly",
            "next_occurrence": "2027-04-01T00:00:00", "account_id": account, **extra}


def _revoker(w, shares, how="removed"):
    def change():
        for share in shares:
            w.revoke(share, how)
    return change


# --- transactions: POST /transactions/ ----------------------------------------------------------

def create_single(w, how="removed"):
    joint = w.account("Joint")
    share = w.share(joint)
    body = _txn_body(joint)
    return Case(lambda key: w.call("/transactions/", body, key=key), _revoker(w, [share], how),
                ACCOUNT_404, w.me)


def create_transfer(w, lost, how="removed"):
    source, destination = w.account("Joint"), w.account("Savings")
    shares = {"source": w.share(source), "destination": w.share(destination)}
    body = _transfer_body(source, destination)
    revoked = [shares["source"], shares["destination"]] if lost == "both-legs" else [shares[lost]]
    expected = (404, _detail("Destination account not found" if lost == "destination"
                             else "Source account not found"))
    return Case(lambda key: w.call("/transactions/", body, key=key),
                _revoker(w, revoked, how), expected, w.me)


# --- transactions: POST /transactions/repeating -------------------------------------------------

def repeating_single(w, how="removed"):
    joint = w.account("Joint")
    share = w.share(joint)
    body = {"transaction": _txn_body(joint), "repeat": REPEAT}
    return Case(lambda key: w.call("/transactions/repeating", body, key=key),
                _revoker(w, [share], how), ACCOUNT_404, w.me)


def repeating_transfer(w, lost, how="removed"):
    source, destination = w.account("Joint"), w.account("Savings")
    shares = {"source": w.share(source), "destination": w.share(destination)}
    body = {"transaction": _transfer_body(source, destination), "repeat": REPEAT}
    revoked = [shares["source"], shares["destination"]] if lost == "both-legs" else [shares[lost]]
    # The entry is checked before the transaction: its account, then its destination.
    expected = (404, _detail("Transfer destination account not found" if lost == "destination"
                             else "Account not found"))
    return Case(lambda key: w.call("/transactions/repeating", body, key=key),
                _revoker(w, revoked, how), expected, w.me)


# --- transactions: POST /transactions/{transaction_id}/repeat ------------------------------------

def repeat_case(w, variant):
    """A saved debit on a shared account made to repeat. ``removed`` / ``viewer``: the
    caller loses the account; the others move the row to a second shared account
    first and revoke the current account, the stored one, or both."""
    joint, other = w.account("Joint"), w.account("Other")
    joint_share, other_share = w.share(joint), w.share(other)
    txn = w.ok("/transactions/", _txn_body(joint))["id"]
    body = {"repeat": REPEAT}

    def change():
        if variant in ("removed", "viewer"):
            w.revoke(joint_share, variant)
            return
        w.sql("UPDATE transactions SET account_id = :o WHERE id = :t", o=other, t=txn)
        if variant in ("current-account", "current-and-stored"):
            w.revoke(other_share)
        if variant in ("stored-account", "current-and-stored"):
            w.revoke(joint_share)

    expected = ACCOUNT_404 if variant == "stored-account" else (
        404, _detail("Transaction not found"))
    return Case(lambda key: w.call(f"/transactions/{txn}/repeat", body, key=key), change,
                expected, w.me)


# --- cards: POST /cards/{account_id}/payments ----------------------------------------------------

def card_payment_world(w):
    card = w.card("Shared card")
    card_share = w.share(card, role="admin")
    funding = w.account("Funding")
    funding_share = w.share(funding)
    body = {"amount": 500, "from_account_id": funding, "payment_date": "2027-03-01"}
    return card, card_share, funding, funding_share, body


def card_payment(w, variant):
    card, card_share, funding, funding_share, body = card_payment_world(w)

    def change():
        if variant == "card-removed":
            w.revoke(card_share)
        elif variant == "card-admin-to-editor":
            w.revoke(card_share, "editor")
        elif variant == "funding-removed":
            w.revoke(funding_share)
        elif variant == "funding-editor-to-viewer":
            w.revoke(funding_share, "viewer")
        elif variant == "card-and-funding":
            w.revoke(card_share)
            w.revoke(funding_share)
        elif variant == "inactive-card-funding-access":
            w.sql("UPDATE accounts SET is_active = false WHERE id = :c", c=card)
            w.revoke(funding_share)

    expected = ACCOUNT_404 if variant.startswith("card") else (
        404, _detail("from_account_id account not found"))
    return Case(lambda key: w.call(f"/cards/{card}/payments", body, key=key), change,
                expected, w.me)


# --- budget entries: POST /budget-entries/ -------------------------------------------------------

def entry_case(w, branch, lost, how="removed"):
    account, destination, overflow = w.account("Joint"), w.account("Savings"), w.account("Reserve")
    shares = {"account": w.share(account), "destination": w.share(destination),
              "overflow": w.share(overflow)}
    extra = {}
    if branch in ("transfer", "transfer-overflow"):
        extra["transfer_to_account_id"] = destination
    if branch in ("overflow", "transfer-overflow"):
        extra["overflow_account_id"] = overflow
    body = _entry_body(account, **extra)
    revoked = [shares[name] for name in lost]
    # In create order: the account, then the overflow account, then the destination.
    first = next(name for name in ("account", "overflow", "destination") if name in lost)
    expected = (404, _detail({"account": "Account not found",
                              "overflow": "Overflow account not found",
                              "destination": "Transfer destination account not found"}[first]))
    return Case(lambda key: w.call("/budget-entries/", body, key=key),
                _revoker(w, revoked, how), expected, w.me)


# --- reconcile routes ------------------------------------------------------------------------

class Recon:
    """One reconcile route's world: the statement account (Olive's), which the caller
    manages as an admin."""

    def __init__(self, w, route, role="admin"):
        self.w, self.route = w, route
        self.card = route == "card-reconcile"
        if self.card:
            self.account = w.card("Statement card")
            self.path = f"/cards/{self.account}/statements/reconcile"
        else:
            self.account = w.account("Statement account")
            self.path = f"/accounts/{self.account}/statements/reconcile"
        self.share = w.share(self.account, role=role)

    def row(self, day, amount, who=None):
        """A posted debit (a card charge) on the statement account."""
        return self.w.ok("/transactions/", _txn_body(
            self.account, amount, transaction_date=f"{day}T00:00:00"), who=who)["id"]

    def transfer(self, other, day, amount, fee=0, who=None):
        """A transfer out of the statement account (on a card, a cash advance)."""
        return self.w.ok("/transactions/", _transfer_body(
            self.account, other, amount, transfer_fee=fee,
            transaction_date=f"{day}T00:00:00"), who=who)["id"]

    def line(self, no, day, amount, posting=None, kind=None):
        out = {"line_no": no, "transaction_date": day, "amount": str(amount),
               "kind": kind or ("charge" if self.card else "debit"),
               "description": f"Line {no}"}
        if posting is not None:
            out["posting_date"] = posting
        return out

    def statement(self, lines, opening=Decimal("50000.00")):
        total = sum((Decimal(x["amount"]) for x in lines), Decimal("0"))
        if self.card:
            return {"header": {"close_date": "2027-02-24", "total_due": str(total)},
                    "lines": lines}
        return {"header": {"period_start": "2027-02-01", "period_end": "2027-02-28",
                           "opening_balance": str(opening),
                           "closing_balance": str(opening - total)}, "lines": lines}

    def request(self, statement, dry_run, who=None, fingerprint=None):
        body = {"statement": statement, "dry_run": dry_run}
        if fingerprint is not None:
            body["fingerprint"] = fingerprint
        return lambda key: self.w.call(self.path, body, who=who, key=key)

    def dry_request(self, statement, who=None):
        return self.request(statement, True, who)

    def apply_request(self, statement, who=None):
        dry = self.w.ok(self.path, {"statement": statement, "dry_run": True}, who=who)
        return self.request(statement, False, who, dry["fingerprint"])

    def transfer_update(self, other_role="editor", who=None):
        """A transfer to a second shared account (the other leg) that the statement
        updates: ``(other, other_share, txn, statement)``. With ``who`` (another
        person) the transfer is theirs, created with an editor share on both accounts
        (``creator_shares``: statement account, other leg)."""
        other = self.w.account("Other leg")
        other_share = self.w.share(other)
        if who is not None:
            self.creator_shares = (self.w.share(self.account, who=who),
                                   self.w.share(other, who=who))
        if self.card:
            txn = self.transfer(other, "2027-02-05", 3000, fee=100, who=who)
            statement = self.statement([self.line(1, "2027-02-06", "3200.00",
                                                  posting="2027-02-07")])
        else:
            txn = self.transfer(other, "2027-02-10", 5000, who=who)
            statement = self.statement([self.line(1, "2027-02-10", "5200.00")])
        if other_role != "editor":
            self.w.revoke(other_share, other_role)
        return other, other_share, txn, statement


RECONCILE_ROUTES = ("card-reconcile", "account-reconcile")


def reconcile_dry_run(w, route, how):
    r = Recon(w, route)
    _, _, _, statement = r.transfer_update()
    return Case(r.dry_request(statement), _revoker(w, [r.share], how), ACCOUNT_404, w.me)


def reconcile_apply(w, route, variant):
    """A fixed-format apply that updated a transfer, then one access change.

    ``transfer-creator-downgrade``: the transfer is another editor's; that creator is
    downgraded to viewer on the other leg while the caller keeps every role.
    ``transfer-creator-statement-leg``: that creator's share on the statement account
    alone is removed. The first request's rule is ``apply_transaction_update``'s: the
    edit right (``can_edit``: an edit role on every account for the caller and for the
    creator), else the account owner exemption, which needs the caller to own every
    account; the caller is an admin, so a first request in either state refuses the
    row."""
    r = Recon(w, route)
    creator = (w.person("Cara", "Creator") if variant.startswith("transfer-creator-")
               else None)
    other, other_share, txn, statement = r.transfer_update(who=creator)
    request = r.apply_request(statement)
    refusal = (409, row_refusal(txn, 1, "update", "Transaction not found"))

    def change():
        if variant == "share-removed":
            w.revoke(r.share)
        elif variant == "admin-to-editor":
            w.revoke(r.share, "editor")
        elif variant == "transfer-other-leg":
            w.revoke(other_share)
        elif variant == "transfer-other-leg-editor-to-viewer":
            w.revoke(other_share, "viewer")
        elif variant == "transfer-creator-downgrade":
            w.revoke(r.creator_shares[1], "viewer")
        elif variant == "transfer-creator-statement-leg":
            w.revoke(r.creator_shares[0])
        elif variant == "manage-and-other-leg":
            w.revoke(r.share)
            w.revoke(other_share)
        elif variant == "moved-transfer-and-leg-revoked":
            moved_to = w.account("Third leg")
            w.share(moved_to)
            w.sql("UPDATE transactions SET transfer_to_account_id = :m WHERE id = :t",
                  m=moved_to, t=txn)
            w.revoke(other_share)

    expected = {"share-removed": ACCOUNT_404, "admin-to-editor": ACCOUNT_404,
                "manage-and-other-leg": ACCOUNT_404,
                "moved-transfer-and-leg-revoked": (409, row_refusal(txn, 1, "update", MOVED)),
                }.get(variant, refusal)
    return Case(request, change, expected, w.me)


# --- materialize routes ----------------------------------------------------------------------

MATERIALIZE_ROUTES = ("materialize", "materialize-due")
OUTCOMES = ("created", "posted-pending", "already-posted")


class Mat:
    """One materialize route. Entries are monthly expenses due on the 10th; with
    ``next_day`` 2027-03-10 one occurrence is due, with 2027-02-10 two are."""

    def __init__(self, w, route):
        self.w, self.route = w, route

    def entry(self, account, who=None, next_day="2027-03-10", **extra):
        return self.w.ok("/budget-entries/", {
            "name": "Gym", "entry_type": "expense", "amount": 1500, "cadence": "monthly",
            "next_occurrence": f"{next_day}T00:00:00", "account_id": account, **extra},
            who=who)["id"]

    def linked(self, entry, account, posted, who=None, day="2027-03-10", **body):
        payload = body or _txn_body(account, 1500)
        payload = {**payload, "transaction_date": f"{day}T00:00:00", "is_posted": posted,
                   "budget_entry_id": entry, "description": "Gym"}
        return self.w.ok("/transactions/", payload, who=who)["id"]

    def request(self, entry, who=None, body=None):
        if self.route == "materialize":
            payload = {} if body is None else body
            return lambda key: self.w.call(f"/budget-entries/{entry}/materialize", payload,
                                           who=who, key=key)
        return lambda key: self.w.call(f"/budget-entries/{entry}/materialize-due", None,
                                       who=who, key=key)

    def setup(self, outcome, account, who=None, next_day="2027-03-10"):
        entry = self.entry(account, who, next_day)
        if outcome == "posted-pending":
            self.linked(entry, account, False, who, day=next_day)
        elif outcome == "already-posted":
            self.linked(entry, account, True, who, day=next_day)
        return entry, self.request(entry, who)

    def txn_ids(self, response):
        body = response.json()
        if self.route == "materialize":
            return [body["id"]]
        return [item["transaction"]["id"] for item in body["results"]]

    def outcomes(self, response):
        if self.route == "materialize":
            return [response.headers["x-occurrence-outcome"]]
        return [item["outcome"] for item in response.json()["results"]]

    def views(self, response):
        """The Redactor view of each transaction in the answer."""
        body = response.json()
        if self.route == "materialize":
            return [body["view"]]
        return [item["transaction"]["view"] for item in body["results"]]


def _outcome_value(outcome):
    return outcome.replace("-", "_")


def materialize_entry_access(w, route, how):
    """The current entry's authorization: the caller loses the entry's account."""
    m = Mat(w, route)
    account = w.account("Joint")
    share = w.share(account)
    _, request = m.setup("created", account)
    return Case(request, _revoker(w, [share], how), ENTRY_404, w.me)


def materialize_original_account(w, route, outcome):
    """The entry moves to a second shared account; the transaction stays on the
    original one, which the caller then loses (the entry stays editable)."""
    m = Mat(w, route)
    original, second = w.account("Original"), w.account("Second")
    original_share = w.share(original)
    w.share(second)
    entry, request = m.setup(outcome, original)

    def change():
        w.sql("UPDATE budget_entries SET account_id = :s WHERE id = :e", s=second, e=entry)
        w.revoke(original_share)

    expected = {"created": ACCOUNT_404, "posted-pending": (409, _detail(CANT_EDIT)),
                "already-posted": ENTRY_404}[outcome]
    return Case(request, change, expected, w.me)


def materialize_mixed(w, route, first_outcome, second_outcome):
    """Post N due over two occurrences (2027-02-10 then 2027-03-10), then the entry
    moves and the caller loses the original account."""
    m = Mat(w, route)
    original, second = w.account("Original"), w.account("Second")
    original_share = w.share(original)
    w.share(second)
    entry = m.entry(original, next_day="2027-02-10")
    for outcome, day in ((first_outcome, "2027-02-10"), (second_outcome, "2027-03-10")):
        if outcome != "created":
            m.linked(entry, original, outcome == "already-posted", day=day)
    request = m.request(entry)

    def change():
        w.sql("UPDATE budget_entries SET account_id = :s WHERE id = :e", s=second, e=entry)
        w.revoke(original_share)

    expected = {"created": ACCOUNT_404, "posted-pending": (409, _detail(CANT_EDIT)),
                "already-posted": ENTRY_404}[first_outcome]
    return Case(request, change, expected, w.me)


def materialize_creator_downgrade(w, route):
    """The account owner posts an entry a shared editor created; the creator is then
    downgraded to viewer."""
    m = Mat(w, route)
    account = w.account("Household")
    creator = w.person("Cara", "Creator")
    share = w.share(account, who=creator)
    entry = m.entry(account, who=creator)
    return Case(m.request(entry, who=w.owner), _revoker(w, [share], "viewer"), ENTRY_404,
                w.owner)


def _assert_pay_from_recorded(w, entry, account, funding, make_entry_account):
    """What the original Pay from did: one new row for the explicit occurrence on the
    funding account, the schedule advanced past it, and the entry moved to the funding
    account only with ``make_entry_account``."""
    rows = w.sql("SELECT account_id, transaction_date FROM transactions "
                 "WHERE budget_entry_id = :e", e=entry).all()
    assert [(r[0], r[1].date().isoformat()) for r in rows] == [(funding, "2027-03-10")]
    entry_row = w.sql("SELECT account_id, next_occurrence FROM budget_entries WHERE id = :e",
                      e=entry).one()
    assert entry_row[1].date().isoformat() == "2027-04-10"
    assert entry_row[0] == (funding if make_entry_account else account)


def materialize_pay_from(w, make_entry_account):
    """Pay from (STU-843) records the explicit occurrence on a shared funding account
    and advances the schedule; the caller then loses the funding account."""
    m = Mat(w, "materialize")
    account, funding = w.account("Joint"), w.account("Funding")
    w.share(account)
    funding_share = w.share(funding)
    entry = m.entry(account)
    body = {"account_id": funding, "occurrence_date": "2027-03-10T00:00:00",
            "make_entry_account": make_entry_account}
    request = m.request(entry, body=body)

    def change():
        _assert_pay_from_recorded(w, entry, account, funding, make_entry_account)
        w.revoke(funding_share)

    expected = ENTRY_404 if make_entry_account else ACCOUNT_404
    return Case(request, change, expected, w.me)


def materialize_pay_from_overflow(w):
    """Pay from with ``make_entry_account`` on an entry with an overflow account: the
    entry update checked the overflow account too. The entry then drops it and the
    caller loses it; every other check still passes."""
    m = Mat(w, "materialize")
    account, funding, overflow = w.account("Joint"), w.account("Funding"), w.account("Reserve")
    w.share(account)
    w.share(funding)
    overflow_share = w.share(overflow)
    entry = m.entry(account, overflow_account_id=overflow)
    body = {"account_id": funding, "occurrence_date": "2027-03-10T00:00:00",
            "make_entry_account": True}

    def change():
        _assert_pay_from_recorded(w, entry, account, funding, True)
        w.sql("UPDATE budget_entries SET overflow_account_id = NULL WHERE id = :e", e=entry)
        w.revoke(overflow_share)

    return Case(m.request(entry, body=body), change,
                (404, _detail("Overflow account not found")), w.me)


def materialize_already_posted_leg(w, route):
    """An already-posted transfer from the caller's own account to a shared one stands
    for the occurrence of a cash expense on the caller's account (``already_posted``);
    the caller then loses the destination. Nothing moves. A first request in that state
    gets the transaction's limited view, so the replay may not return its full one."""
    m = Mat(w, route)
    source = w.account("Own source", who=w.me)
    destination = w.account("Shared destination")
    share = w.share(destination)
    entry = m.entry(source)
    m.linked(entry, source, True, **_transfer_body(source, destination, 1500))
    return Case(m.request(entry), _revoker(w, [share]), ENTRY_404, w.me)


@pytest.mark.parametrize("route", MATERIALIZE_ROUTES)
def test_already_posted_view_marker_is_the_stored_body_view(w, monkeypatch, route):
    """The view recorded for an already_posted transaction is the one its stored body
    was serialised with. A revocation committed between the serialisation and the
    metadata (forced here, right after the serialiser returns) cannot mark a full body
    limited, and the replay after that revocation is refused."""
    if not FIXED:
        pytest.skip("the previous revision stores no replay metadata")
    import app.routers.budget_entries as routes

    m = Mat(w, route)
    source = w.account("Own source", who=w.me)
    destination = w.account("Shared destination")
    share = w.share(destination)
    entry = m.entry(source)
    m.linked(entry, source, True, **_transfer_body(source, destination, 1500))
    real = routes.serialize_transaction
    revoked = []

    def serialize_then_revoke(db, user, txn):
        out = real(db, user, txn)
        if not revoked:
            w.db.rollback()
            w.db.execute(text("SET LOCAL lock_timeout = '5s'"))
            w.db.execute(text("DELETE FROM account_shares WHERE id = :s"), {"s": share})
            w.db.commit()
            revoked.append(share)
        return out

    key = str(uuid.uuid4())
    monkeypatch.setattr(routes, "serialize_transaction", serialize_then_revoke)
    first = m.request(entry)(key)
    monkeypatch.setattr(routes, "serialize_transaction", real)
    assert first.status_code == 200, first.text
    assert revoked == [share]
    assert m.outcomes(first) == ["already_posted"]
    assert m.views(first) == ["full"]
    meta = w.meta(w.me, key)
    assert [item["view"] for item in meta["transactions"]] == ["full"]
    before = w.snapshot()
    again = m.request(entry)(key)
    assert (again.status_code, again.json()) == ENTRY_404, again.text
    assert w.snapshot() == before


def materialize_legs_swapped(w):
    """A recurring transfer between two shared accounts, recorded (created). The entry
    then moves to other accounts, the transaction's legs are swapped (the same two
    accounts) and the caller loses the original source: a swap is a move."""
    m = Mat(w, "materialize")
    source, destination = w.account("Source"), w.account("Destination")
    source2, destination2 = w.account("Source 2"), w.account("Destination 2")
    source_share = w.share(source)
    w.share(destination)
    w.share(source2)
    w.share(destination2)
    entry = m.entry(source, transfer_to_account_id=destination)
    keyed, kept = _first_answer_kept(m.request(entry))

    def change():
        [txn] = m.txn_ids(kept["first"])
        assert m.outcomes(kept["first"]) == ["created"]
        w.sql("UPDATE budget_entries SET account_id = :s, transfer_to_account_id = :d "
              "WHERE id = :e", s=source2, d=destination2, e=entry)
        w.sql("UPDATE transactions SET account_id = :d, transfer_from_account_id = :d, "
              "transfer_to_account_id = :s WHERE id = :t", d=destination, s=source, t=txn)
        w.revoke(source_share)

    return Case(keyed, change, (409, _detail(CANT_EDIT)), w.me)


def materialize_creator_original_account(w, route, outcome):
    """The account owner posts an entry a shared editor created on account A
    (``created``: a new row the creator owns; ``already_posted``: the creator's posted
    row). The entry moves to account B, where the creator still edits; the creator is
    downgraded to viewer on A, where the row stays. The creator check the outcome ran on
    the first request fails."""
    m = Mat(w, route)
    original, second = w.account("Original"), w.account("Second")
    creator = w.person("Cara", "Creator")
    original_share = w.share(original, who=creator)
    w.share(second, who=creator)
    entry, request = m.setup(outcome, original, who=creator)
    request = m.request(entry, who=w.owner)

    def change():
        w.sql("UPDATE budget_entries SET account_id = :s WHERE id = :e", s=second, e=entry)
        w.revoke(original_share, "viewer")

    return Case(request, change, ACCOUNT_404 if outcome == "created" else ENTRY_404, w.owner)


def materialize_transfer(w, lost):
    """A recurring transfer between two shared accounts, recorded (created). The
    entry is then pointed at other accounts so its own check passes, and the caller
    loses the transaction's source, destination or both."""
    m = Mat(w, "materialize")
    source, destination = w.account("Source"), w.account("Destination")
    source2, destination2 = w.account("Source 2"), w.account("Destination 2")
    shares = {"source": w.share(source), "destination": w.share(destination)}
    w.share(source2)
    w.share(destination2)
    entry = m.entry(source, transfer_to_account_id=destination)
    request = m.request(entry)

    def change():
        w.sql("UPDATE budget_entries SET account_id = :s, transfer_to_account_id = :d "
              "WHERE id = :e", s=source2, d=destination2, e=entry)
        for name in (("source", "destination") if lost == "both-legs" else (lost,)):
            w.revoke(shares[name])

    expected = (404, _detail("Destination account not found" if lost == "destination"
                             else "Source account not found"))
    return Case(request, change, expected, w.me)


def reconcile_row_action(w, route, kind, variant):
    """A fixed-format apply whose only row action is a ``move`` (a row dated before the
    statement period) or an ``unpost`` (a posted row the statement lacks), then one
    access change: the caller's statement-account share, or the row creator's role."""
    r = Recon(w, route)
    who = None
    if variant == "creator-downgrade":
        who = w.person("Cara", "Creator")
        creator_share = w.share(r.account, who=who)
    if kind == "move":
        row = r.row("2027-01-20", 300, who=who)
        statement = r.statement([r.line(1, "2027-02-10", "300.00")])
        refusal = (409, row_refusal(row, 1, "move", "Transaction not found"))
    else:
        row = r.row("2027-02-10", 300, who=who)
        statement = r.statement([])
        refusal = (409, row_refusal(row, None, "unpost", "Transaction not found"))
    if variant == "creator-downgrade":
        change = _revoker(w, [creator_share], "viewer")
    else:
        change = _revoker(w, [r.share], "editor" if variant == "admin-to-editor" else "removed")
        refusal = ACCOUNT_404
    return Case(r.apply_request(statement), change, refusal, w.me)


def _refusal_params():
    params = []

    def add(case_id, builder, key_format="fixed"):
        params.append(pytest.param(builder, key_format, id=case_id))

    for fmt in FORMATS:
        add(f"transactions-create-single-account-share-removed-{fmt}",
            partial(create_single, how="removed"), fmt)
        add(f"transactions-create-single-account-editor-to-viewer-{fmt}",
            partial(create_single, how="viewer"), fmt)
        for lost in ("source", "destination", "both-legs"):
            add(f"transactions-create-transfer-{lost}-{fmt}", partial(create_transfer, lost=lost),
                fmt)
        add(f"transactions-create-transfer-source-editor-to-viewer-{fmt}",
            partial(create_transfer, lost="source", how="viewer"), fmt)

        add(f"transactions-repeating-single-account-share-removed-{fmt}",
            partial(repeating_single, how="removed"), fmt)
        add(f"transactions-repeating-single-account-editor-to-viewer-{fmt}",
            partial(repeating_single, how="viewer"), fmt)
        for lost in ("source", "destination", "both-legs"):
            add(f"transactions-repeating-transfer-{lost}-{fmt}",
                partial(repeating_transfer, lost=lost), fmt)

        for variant in ("removed", "viewer", "current-and-stored"):
            add(f"repeat-{'share-removed' if variant == 'removed' else variant}-{fmt}"
                .replace("viewer", "editor-to-viewer"), partial(repeat_case, variant=variant),
                fmt)

        for variant in ("card-removed", "card-admin-to-editor", "funding-removed",
                        "funding-editor-to-viewer", "card-and-funding"):
            add(f"card-payment-{variant}-{fmt}", partial(card_payment, variant=variant), fmt)

        for branch, lost_sets in (
                ("single-account", (("account",),)),
                ("transfer", (("account",), ("destination",), ("account", "destination"))),
                ("overflow", (("account",), ("overflow",), ("account", "overflow"))),
                ("transfer-overflow", (("account",), ("overflow",), ("destination",),
                                       ("account", "overflow"), ("account", "destination"),
                                       ("overflow", "destination")))):
            for lost in lost_sets:
                add(f"budget-entries-{branch}-{'-and-'.join(lost)}-{fmt}",
                    partial(entry_case, branch=branch, lost=lost), fmt)
        add(f"budget-entries-single-account-editor-to-viewer-{fmt}",
            partial(entry_case, branch="single-account", lost=("account",), how="viewer"), fmt)

        for route in RECONCILE_ROUTES:
            add(f"{route}-dry-run-share-removed-{fmt}",
                partial(reconcile_dry_run, route=route, how="removed"), fmt)
    add("repeat-current-account", partial(repeat_case, variant="current-account"))
    add("repeat-stored-account", partial(repeat_case, variant="stored-account"))
    add("repeat-current-account-legacy", partial(repeat_case, variant="current-account"),
        "legacy")
    add("repeat-stored-account-legacy", partial(repeat_case, variant="stored-account"),
        "legacy")
    add("card-payment-inactive-card-funding-access",
        partial(card_payment, variant="inactive-card-funding-access"))
    add("card-payment-inactive-card-funding-access-legacy",
        partial(card_payment, variant="inactive-card-funding-access"), "legacy")

    for route in RECONCILE_ROUTES:
        add(f"{route}-dry-run-admin-to-editor",
            partial(reconcile_dry_run, route=route, how="editor"))
        add(f"{route}-dry-run-admin-to-editor-legacy",
            partial(reconcile_dry_run, route=route, how="editor"), "legacy")
        for variant in ("share-removed", "admin-to-editor", "transfer-other-leg",
                        "transfer-other-leg-editor-to-viewer", "manage-and-other-leg",
                        "moved-transfer-and-leg-revoked", "transfer-creator-downgrade",
                        "transfer-creator-statement-leg"):
            add(f"{route}-apply-{variant}-fixed",
                partial(reconcile_apply, route=route, variant=variant))
        for kind, variants in (("move", ("share-removed", "admin-to-editor", "creator-downgrade")),
                               ("unpost", ("share-removed", "admin-to-editor"))):
            for variant in variants:
                add(f"{route}-apply-{kind}-{variant}-fixed",
                    partial(reconcile_row_action, route=route, kind=kind, variant=variant))

    for route in MATERIALIZE_ROUTES:
        add(f"{route}-entry-share-removed-fixed",
            partial(materialize_entry_access, route=route, how="removed"))
        add(f"{route}-entry-editor-to-viewer-fixed",
            partial(materialize_entry_access, route=route, how="viewer"))
        add(f"{route}-created-original-account",
            partial(materialize_original_account, route=route, outcome="created"))
        add(f"{route}-posted-pending-original-account",
            partial(materialize_original_account, route=route, outcome="posted-pending"))
        add(f"{route}-already-posted-original-account",
            partial(materialize_original_account, route=route, outcome="already-posted"))
        add(f"{route}-entry-creator-downgrade",
            partial(materialize_creator_downgrade, route=route))
        add(f"{route}-already-posted-transfer-destination",
            partial(materialize_already_posted_leg, route=route))
        for outcome in ("created", "already-posted"):
            add(f"{route}-{outcome}-entry-creator-downgrade-original-account",
                partial(materialize_creator_original_account, route=route, outcome=outcome))
    for make in (False, True):
        add(f"materialize-pay-from-account-make-entry-account-{str(make).lower()}",
            partial(materialize_pay_from, make_entry_account=make))
    add("materialize-pay-from-overflow-make-entry-account-true", materialize_pay_from_overflow)
    for lost in ("source", "destination", "both-legs"):
        add(f"materialize-created-transfer-{lost}", partial(materialize_transfer, lost=lost))
    # Post N due is for expenses only, so only Mark paid records a recurring transfer.
    add("materialize-created-transfer-legs-swapped", materialize_legs_swapped)
    add("materialize-due-mixed-outcomes-original-account",
        partial(materialize_mixed, route="materialize-due", first_outcome="posted-pending",
                second_outcome="created"))
    add("materialize-due-mixed-created-then-pending-original-account",
        partial(materialize_mixed, route="materialize-due", first_outcome="created",
                second_outcome="posted-pending"))
    add("materialize-due-mixed-already-posted-then-created-original-account",
        partial(materialize_mixed, route="materialize-due", first_outcome="already-posted",
                second_outcome="created"))
    return params


# --- AC1: replay after lost access is refused --------------------------------------------------

@pytest.mark.parametrize("builder,key_format", _refusal_params())
def test_replay_after_access_revoked_is_refused(w, builder, key_format):
    run_refusal(w, builder(w), key_format)


@pytest.mark.parametrize("key_format", FORMATS)
def test_repeat_replay_deleted_transaction(w, key_format):
    joint = w.account("Joint")
    w.share(joint)
    txn = w.ok("/transactions/", _txn_body(joint))["id"]
    body = {"repeat": REPEAT}

    def change():
        w.sql("DELETE FROM transaction_tags WHERE transaction_id = :t", t=txn)
        w.sql("DELETE FROM transactions WHERE id = :t", t=txn)

    run_refusal(w, Case(lambda key: w.call(f"/transactions/{txn}/repeat", body, key=key),
                        change, (404, _detail("Transaction not found")), w.me), key_format)


@pytest.mark.parametrize("route", RECONCILE_ROUTES)
def test_reconcile_replay_missing_original_row_is_refused(w, route):
    r = Recon(w, route)
    _, _, txn, statement = r.transfer_update()

    def change():
        w.sql("DELETE FROM transaction_tags WHERE transaction_id = :t", t=txn)
        w.sql("DELETE FROM transactions WHERE id = :t", t=txn)

    run_refusal(w, Case(r.apply_request(statement), change,
                        (409, row_refusal(txn, 1, "update", "Transaction not found")), w.me),
                "fixed")


@pytest.mark.parametrize("caller", ["owner", "admin"])
@pytest.mark.parametrize("route", RECONCILE_ROUTES)
def test_reconcile_replay_unpost_creator_downgrade(w, route, caller):
    """An unlinked row a shared editor created is unposted; the creator is then
    downgraded to viewer. The account owner's replay keeps the exemption it applied
    under; an admin's is the row refusal."""
    r = Recon(w, route)
    creator = w.person("Cara", "Creator")
    creator_share = w.share(r.account, who=creator)
    row = r.row("2027-02-10", 700, who=creator)
    who = w.owner if caller == "owner" else w.me
    request = r.apply_request(r.statement([]), who=who)
    change = _revoker(w, [creator_share], "viewer")
    if caller == "owner":
        first = run_preserved(w, request, who, "fixed", change=change)
        assert [(a["kind"], a["row_id"]) for a in first.json()["actions"]] == [("unpost", row)]
    else:
        run_refusal(w, Case(request, change,
                            (409, row_refusal(row, None, "unpost", "Transaction not found")),
                            who), "fixed")


@pytest.mark.parametrize("route", RECONCILE_ROUTES)
def test_reconcile_replay_refusal_order(w, route):
    """Two transfers to one shared leg, listed on the statement in the opposite order
    of their ids; the caller loses the leg. The lower id is refused first."""
    r = Recon(w, route)
    other = w.account("Other leg")
    other_share = w.share(other)
    lower = r.transfer(other, "2027-02-10", 1000)
    higher = r.transfer(other, "2027-02-05", 2000)
    assert lower < higher
    statement = r.statement([r.line(1, "2027-02-05", "2100.00"),
                             r.line(2, "2027-02-10", "1100.00")])
    request = r.apply_request(statement)
    first, _ = run_refusal(w, Case(request, _revoker(w, [other_share]),
                                   (409, row_refusal(lower, 2, "update",
                                                     "Transaction not found")), w.me), "fixed")
    assert [(a["kind"], a["line_no"], a["row_id"]) for a in first.json()["actions"]] == [
        ("update", 1, higher), ("update", 2, lower)]


@pytest.mark.parametrize("route", RECONCILE_ROUTES)
def test_reconcile_replay_owner_exemption_uses_original_shape(w, route):
    """The account owner's apply moves in and posts a pending same-currency debit a
    shared editor created: it writes exactly ``is_posted`` and ``amount``, which is not
    the exemption's shape for that row (it needs no posting figure), so the creator's
    edit right carried it. The row then gets a foreign face (which would make ``amount``
    the posting figure) and the creator is downgraded: the replay judges the exemption
    on the original write and refuses."""
    r = Recon(w, route)
    creator = w.person("Cara", "Creator")
    creator_share = w.share(r.account, who=creator)
    row = w.ok("/transactions/", _txn_body(r.account, 300, is_posted=False,
                                           transaction_date="2027-02-10T00:00:00"),
               who=creator)["id"]
    line = r.line(1, "2027-02-10", "300.00")
    request = r.apply_request(r.statement([line]), who=w.owner)
    keyed, kept = _first_answer_kept(request)
    currency = w.sql("SELECT currency FROM accounts WHERE id = :a", a=r.account).scalar()
    foreign = "EUR" if str(currency).upper().endswith("USD") else "USD"

    def change():
        assert [(a["kind"], a["row_id"]) for a in kept["first"].json()["actions"]] == [
            ("move", row)]
        w.sql("UPDATE transactions SET projected_currency = :c WHERE id = :t", c=foreign, t=row)
        w.revoke(creator_share, "viewer")

    run_refusal(w, Case(keyed, change,
                        (409, row_refusal(row, 1, "move", "Transaction not found")),
                        w.owner), "fixed")


def _assert_reconcile_meta(w, key, txn, legs, row_type="transfer"):
    if not FIXED:
        return
    meta = w.meta(w.me, key)
    assert meta is not None
    rows = {row["row_id"]: row for row in meta["rows"]}
    assert rows[txn]["type"] == row_type
    assert [rows[txn]["transfer_from_account_id"], rows[txn]["transfer_to_account_id"]] == legs


@pytest.mark.parametrize("route", RECONCILE_ROUTES)
def test_reconcile_replay_moved_transfer(w, route):
    r = Recon(w, route)
    other, _, txn, statement = r.transfer_update()
    current = w.account("Current leg")
    w.share(current)
    request = r.apply_request(statement)
    key = str(uuid.uuid4())
    first = request(key)
    assert first.status_code == 200, first.text
    _assert_reconcile_meta(w, key, txn, [r.account, other])
    w.sql("UPDATE transactions SET transfer_to_account_id = :c WHERE id = :t", c=current, t=txn)
    before = w.snapshot()
    again = request(key)
    if FIXED:
        assert (again.status_code, again.json()) == (409, row_refusal(txn, 1, "update", MOVED))
    else:
        assert again.status_code == 200 and again.content == first.content
    assert w.snapshot() == before
    # The client resends as a new request, which goes through normal authorization.
    w.revoke(r.share, "editor")
    before = w.snapshot()
    fresh = request(str(uuid.uuid4()))
    assert (fresh.status_code, fresh.json()) == ACCOUNT_404, fresh.text
    assert w.snapshot() == before


@pytest.mark.parametrize("route", RECONCILE_ROUTES)
def test_reconcile_replay_transfer_converted_to_debit(w, route):
    r = Recon(w, route)
    _, _, txn, statement = r.transfer_update()

    def change():
        w.sql("UPDATE transactions SET transaction_type = 'debit', "
              "transfer_from_account_id = NULL, transfer_to_account_id = NULL WHERE id = :t",
              t=txn)

    run_refusal(w, Case(r.apply_request(statement), change,
                        (409, row_refusal(txn, 1, "update", MOVED)), w.me), "fixed")


def _legacy_reconcile_world(w, route, shape):
    r = Recon(w, route)
    if shape == "apply-row-action":
        lower = r.row("2027-02-01", 100)
        higher = r.row("2027-02-10", 200)
        statement = r.statement([r.line(1, "2027-02-10", "250.00")])
        expected = (409, row_refusal(lower, None, "unpost", LEGACY))
        actions = [("update", 1, higher), ("unpost", None, lower)]
    else:
        matched = r.row("2027-02-01", 100)
        statement = r.statement([r.line(1, "2027-02-01", "100.00"),
                                 r.line(2, "2027-02-15", "50.00")])
        expected = (409, _detail(LEGACY))
        actions = [("matched", 1, matched), ("create", 2, None)]
    return r, statement, expected, actions


def _legacy_materialize_world(w, route, outcome):
    m = Mat(w, route)
    account = w.account("Joint")
    share = w.share(account)
    if outcome == "empty":
        entry = m.entry(account, next_day="2027-04-10")
        request = m.request(entry)
    elif outcome == "mixed":
        entry = m.entry(account, next_day="2027-02-10")
        m.linked(entry, account, False, day="2027-02-10")
        request = m.request(entry)
    else:
        _, request = m.setup(outcome, account)
    return request, share


def _legacy_params():
    params = []
    for route in MATERIALIZE_ROUTES:
        for outcome in OUTCOMES + (("empty", "mixed") if route == "materialize-due" else ()):
            params.append(pytest.param(route, outcome, id=f"{route}-{outcome}"))
    for route in RECONCILE_ROUTES:
        for shape in ("apply-row-action", "apply-no-row-action"):
            params.append(pytest.param(route, shape, id=f"{route}-{shape}"))
    return params


@pytest.mark.parametrize("route,shape", _legacy_params())
def test_legacy_key_replay_requires_new_key(w, route, shape):
    """A legacy-format key retry of a reconcile apply or a materialize is a 409 asking
    for a new key, with every permission intact."""
    if route in RECONCILE_ROUTES:
        r, statement, expected, actions = _legacy_reconcile_world(w, route, shape)
        first, _ = run_refusal(w, Case(r.apply_request(statement), lambda: None, expected,
                                       w.me), "legacy")
        assert [(a["kind"], a["line_no"], a["row_id"] if a["kind"] != "create" else None)
                for a in first.json()["actions"]] == actions
        return
    request, _ = _legacy_materialize_world(w, route, shape)
    first, _ = run_refusal(w, Case(request, lambda: None, (409, _detail(LEGACY)), w.me),
                           "legacy")
    if shape == "empty":
        assert first.json()["results"] == []
    elif shape == "mixed":
        assert Mat(w, route).outcomes(first) == ["posted_pending", "created"]
    else:
        assert Mat(w, route).outcomes(first) == [_outcome_value(shape)]


@pytest.mark.parametrize("route", RECONCILE_ROUTES + MATERIALIZE_ROUTES)
def test_legacy_key_replay_authorization_first(w, route):
    """The route's first authorization step still runs first: its refusal, not the
    legacy 409."""
    if route in RECONCILE_ROUTES:
        r, statement, _, _ = _legacy_reconcile_world(w, route, "apply-row-action")
        case = Case(r.apply_request(statement), _revoker(w, [r.share]), ACCOUNT_404, w.me)
    else:
        request, share = _legacy_materialize_world(w, route, "created")
        case = Case(request, _revoker(w, [share]), ENTRY_404, w.me)
    run_refusal(w, case, "legacy")


@pytest.mark.parametrize("outcome", OUTCOMES)
@pytest.mark.parametrize("route", MATERIALIZE_ROUTES)
def test_materialize_replay_deleted_transaction(w, route, outcome):
    m = Mat(w, route)
    account = w.account("Joint")
    w.share(account)
    _, request = m.setup(outcome, account)
    key = str(uuid.uuid4())
    first = request(key)
    assert first.status_code in (200, 201), first.text
    [txn] = m.txn_ids(first)
    w.sql("DELETE FROM transaction_tags WHERE transaction_id = :t", t=txn)
    w.sql("DELETE FROM transactions WHERE id = :t", t=txn)
    before = w.snapshot()
    again = request(key)
    if FIXED:
        assert (again.status_code, again.json()) == (409, _detail(GONE)), again.text
    else:
        assert again.status_code == first.status_code and again.content == first.content
    assert w.snapshot() == before


@pytest.mark.parametrize("deleted", ["first", "second"])
def test_materialize_due_mixed_refusal_order(w, deleted):
    """A batch of ``posted_pending`` then ``created`` on the original account; the entry
    moves, the caller loses the original account and one transaction is deleted. The
    first occurrence in stored order decides: deleted (409, resend) or the pending
    row's refusal (409, can't edit)."""
    m = Mat(w, "materialize-due")
    original, second = w.account("Original"), w.account("Second")
    original_share = w.share(original)
    w.share(second)
    entry = m.entry(original, next_day="2027-02-10")
    m.linked(entry, original, False, day="2027-02-10")
    keyed, kept = _first_answer_kept(m.request(entry))

    def change():
        assert m.outcomes(kept["first"]) == ["posted_pending", "created"]
        txn = m.txn_ids(kept["first"])[0 if deleted == "first" else 1]
        w.sql("UPDATE budget_entries SET account_id = :s WHERE id = :e", s=second, e=entry)
        w.revoke(original_share)
        w.sql("DELETE FROM transaction_tags WHERE transaction_id = :t", t=txn)
        w.sql("DELETE FROM transactions WHERE id = :t", t=txn)

    expected = (409, _detail(GONE if deleted == "first" else CANT_EDIT))
    run_refusal(w, Case(keyed, change, expected, w.me), "fixed")


def _assert_materialize_meta(w, key, txn, accounts):
    if not FIXED:
        return
    meta = w.meta(w.me, key)
    assert meta is not None
    rows = {row["id"]: row for row in meta["transactions"]}
    assert sorted(rows[txn]["accounts"]) == sorted(accounts)


def _retarget_params():
    params = []
    for route in MATERIALIZE_ROUTES:
        for outcome in OUTCOMES:
            for revoked in ("none", "stored", "current", "entry-and-stored"):
                params.append(pytest.param(route, outcome, revoked,
                                           id=f"{route}-{outcome}-{revoked}"))
        for revoked in ("none", "stored", "current", "entry-and-stored"):
            params.append(pytest.param(route, "transfer-destination", revoked,
                                       id=f"{route}-transfer-destination-{revoked}"))
    return params


def _transfer_fixture(w, m):
    """The removed-leg fixture: on ``materialize`` a recurring transfer from the caller's
    own account to a shared one, recorded (created); on ``materialize-due`` a cash
    expense on the caller's own account whose occurrence an existing posted transfer to
    a shared account stands for (already_posted). ``(entry, request, source,
    destination, destination_share)``."""
    source = w.account("Own source", who=w.me)
    destination = w.account("Shared destination")
    destination_share = w.share(destination)
    if m.route == "materialize":
        entry = m.entry(source, transfer_to_account_id=destination)
    else:
        entry = m.entry(source)
        m.linked(entry, source, True, **_transfer_body(source, destination, 1500))
    return entry, m.request(entry), source, destination, destination_share


@pytest.mark.parametrize("route,outcome,revoked", _retarget_params())
def test_materialize_replay_retargeted_transaction(w, route, outcome, revoked):
    """The transaction moves to another account the caller can edit (the entry moves
    too, so its own check stays intact). The stored response only while the caller
    can edit both the stored and the current account."""
    m = Mat(w, route)
    entry_target = w.account("Entry target")
    entry_share = w.share(entry_target)
    current = w.account("Current")
    current_share = w.share(current)
    if outcome == "transfer-destination":
        entry, request, source, stored, stored_share = _transfer_fixture(w, m)
        expected_out = "created" if route == "materialize" else "already_posted"
    else:
        stored = w.account("Stored")
        stored_share = w.share(stored)
        entry, request = m.setup(outcome, stored)
        expected_out = _outcome_value(outcome)
    key = str(uuid.uuid4())
    first = request(key)
    assert first.status_code in (200, 201), first.text
    assert m.outcomes(first) == [expected_out]
    [txn] = m.txn_ids(first)
    if outcome == "transfer-destination":
        _assert_materialize_meta(w, key, txn, [source, stored])
        w.sql("UPDATE transactions SET transfer_to_account_id = :c WHERE id = :t",
              c=current, t=txn)
        if route == "materialize":
            w.sql("UPDATE budget_entries SET transfer_to_account_id = :a WHERE id = :e",
                  a=entry_target, e=entry)
        else:  # the cash expense moves to a shared account the caller can lose
            w.sql("UPDATE budget_entries SET account_id = :a WHERE id = :e",
                  a=entry_target, e=entry)
    else:
        _assert_materialize_meta(w, key, txn, [stored])
        w.sql("UPDATE transactions SET account_id = :c WHERE id = :t", c=current, t=txn)
        w.sql("UPDATE budget_entries SET account_id = :a WHERE id = :e", a=entry_target, e=entry)
    if revoked in ("stored", "entry-and-stored"):
        w.revoke(stored_share)
    if revoked == "current":
        w.revoke(current_share)
    if revoked == "entry-and-stored":
        w.revoke(entry_share)
    before = w.snapshot()
    again = request(key)
    if revoked == "none" or not FIXED:
        assert again.status_code == first.status_code and again.content == first.content
        assert _headers(again) == _headers(first)
    elif revoked == "entry-and-stored":
        assert (again.status_code, again.json()) == ENTRY_404, again.text
    else:
        assert (again.status_code, again.json()) == (409, _detail(CANT_EDIT)), again.text
    assert w.snapshot() == before


@pytest.mark.parametrize("route", MATERIALIZE_ROUTES)
def test_materialize_replay_removed_transfer_leg(w, route):
    m = Mat(w, route)
    entry, request, source, destination, destination_share = _transfer_fixture(w, m)
    key = str(uuid.uuid4())
    first = request(key)
    assert first.status_code in (200, 201), first.text
    assert m.outcomes(first) == ["created" if route == "materialize" else "already_posted"]
    [txn] = m.txn_ids(first)
    _assert_materialize_meta(w, key, txn, [source, destination])
    w.sql("UPDATE transactions SET transaction_type = 'debit', transfer_from_account_id = NULL, "
          "transfer_to_account_id = NULL WHERE id = :t", t=txn)
    if route == "materialize":
        # The entry stops being a transfer too, so its own check stays intact.
        w.sql("UPDATE budget_entries SET transfer_to_account_id = NULL WHERE id = :e", e=entry)
    before = w.snapshot()
    again = request(key)
    assert again.status_code == first.status_code and again.content == first.content
    assert w.snapshot() == before
    w.revoke(destination_share)
    before = w.snapshot()
    again = request(key)
    if FIXED:
        assert (again.status_code, again.json()) == (409, _detail(CANT_EDIT)), again.text
    else:
        assert again.status_code == first.status_code and again.content == first.content
    assert w.snapshot() == before


@pytest.mark.parametrize("route", MATERIALIZE_ROUTES)
def test_materialize_replay_added_transfer_leg(w, route):
    m = Mat(w, route)
    source = w.account("Own source", who=w.me)
    destination = w.account("New destination")
    destination_share = w.share(destination)
    _, request = m.setup("created", source)

    def change():
        [txn] = m.txn_ids(first_holder["r"])
        w.sql("UPDATE transactions SET transaction_type = 'transfer', "
              "transfer_from_account_id = account_id, transfer_to_account_id = :d "
              "WHERE id = :t", d=destination, t=txn)
        w.revoke(destination_share)

    first_holder = {}

    def keyed(key):
        r = request(key)
        first_holder.setdefault("r", r)
        return r

    run_refusal(w, Case(keyed, change, (409, _detail(CANT_EDIT)), w.me), "fixed")


@pytest.mark.parametrize("route", MATERIALIZE_ROUTES)
def test_materialize_replay_moved_pending_creator_downgrade(w, route):
    """A shared editor's pending occurrence, posted by the account owner; the entry and
    the transaction then move to a second account the creator can edit, and the
    creator is downgraded to viewer on the original one."""
    m = Mat(w, route)
    original, second = w.account("Original"), w.account("Second")
    creator = w.person("Cara", "Creator")
    original_share = w.share(original, who=creator)
    w.share(second, who=creator)
    entry = m.entry(original, who=creator)
    m.linked(entry, original, False, who=creator)
    request = m.request(entry, who=w.owner)
    holder = {}

    def keyed(key):
        r = request(key)
        holder.setdefault("r", r)
        return r

    def change():
        [txn] = m.txn_ids(holder["r"])
        assert m.outcomes(holder["r"]) == ["posted_pending"]
        w.sql("UPDATE budget_entries SET account_id = :s WHERE id = :e", s=second, e=entry)
        w.sql("UPDATE transactions SET account_id = :s WHERE id = :t", s=second, t=txn)
        w.revoke(original_share, "viewer")

    run_refusal(w, Case(keyed, change, (409, _detail(CANT_EDIT)), w.owner), "fixed")


@pytest.mark.parametrize("route", ["card-payment"])
def test_first_request_keeps_authorization_order(w, route):
    """An unused key, an inactive card the caller manages and a funding account they
    cannot edit: the card's 400 comes first, and nothing is written."""
    card, _, _, funding_share, body = card_payment_world(w)
    w.sql("UPDATE accounts SET is_active = false WHERE id = :c", c=card)
    w.revoke(funding_share)
    before = w.snapshot()
    r = w.call(f"/cards/{card}/payments", body, key=str(uuid.uuid4()))
    assert (r.status_code, r.json()) == (400, _detail("This card is inactive")), r.text
    assert w.snapshot() == before


# --- AC2: replay with access intact returns the stored response --------------------------------

def _preserve_params():
    params = []

    def add(case_id, fn, key_format="fixed"):
        params.append(pytest.param(fn, key_format, id=case_id))

    def create(w, branch):
        joint, other = w.account("Joint"), w.account("Savings")
        w.share(joint)
        w.share(other)
        body = _txn_body(joint) if branch == "single-account" else _transfer_body(joint, other)
        return lambda key: w.call("/transactions/", body, key=key), None

    def repeating(w, branch):
        joint, other = w.account("Joint"), w.account("Savings")
        w.share(joint)
        w.share(other)
        txn = _txn_body(joint) if branch == "single-account" else _transfer_body(joint, other)
        body = {"transaction": txn, "repeat": REPEAT}
        return lambda key: w.call("/transactions/repeating", body, key=key), None

    def repeat(w):
        joint = w.account("Joint")
        w.share(joint)
        txn = w.ok("/transactions/", _txn_body(joint))["id"]
        return lambda key: w.call(f"/transactions/{txn}/repeat", {"repeat": REPEAT},
                                  key=key), None

    def repeat_retargeted(w):
        joint, other = w.account("Joint"), w.account("Other")
        joint_share = w.share(joint)
        w.share(other)
        txn = w.ok("/transactions/", _txn_body(joint))["id"]
        body = {"transaction": {"account_id": other}, "repeat": REPEAT}
        return (lambda key: w.call(f"/transactions/{txn}/repeat", body, key=key),
                _revoker(w, [joint_share]))

    def payment(w, inactive=False):
        card, _, _, _, body = card_payment_world(w)
        change = None
        if inactive:
            def change():
                w.sql("UPDATE accounts SET is_active = false WHERE id = :c", c=card)
        return lambda key: w.call(f"/cards/{card}/payments", body, key=key), change

    def entry(w, branch):
        account, destination, overflow = (w.account("Joint"), w.account("Savings"),
                                          w.account("Reserve"))
        for a in (account, destination, overflow):
            w.share(a)
        if branch == "accountless":
            body = _entry_body(None)
            body.pop("account_id")
        else:
            extra = {}
            if branch in ("transfer", "transfer-overflow"):
                extra["transfer_to_account_id"] = destination
            if branch in ("overflow", "transfer-overflow"):
                extra["overflow_account_id"] = overflow
            body = _entry_body(account, **extra)
        return lambda key: w.call("/budget-entries/", body, key=key), None

    def recon_dry(w, route):
        r = Recon(w, route)
        _, _, _, statement = r.transfer_update(other_role="viewer")
        return r.dry_request(statement), None

    def recon_apply(w, route, branch):
        r = Recon(w, route)
        if branch == "transfer-update":
            _, _, _, statement = r.transfer_update()
        elif branch == "move":
            r.row("2027-01-20", 300)
            statement = r.statement([r.line(1, "2027-02-10", "300.00")])
        elif branch == "unpost":
            r.row("2027-02-10", 300)
            statement = r.statement([])
        else:
            r.row("2027-02-01", 100)
            statement = r.statement([r.line(1, "2027-02-01", "100.00"),
                                     r.line(2, "2027-02-15", "50.00")])
        return r.apply_request(statement), None

    def mat(w, route, outcome):
        m = Mat(w, route)
        account = w.account("Joint")
        w.share(account)
        if outcome == "empty":
            return m.request(m.entry(account, next_day="2027-04-10")), None
        if outcome == "mixed":
            entry = m.entry(account, next_day="2027-02-10")
            m.linked(entry, account, False, day="2027-02-10")
            return m.request(entry), None
        if outcome == "created-transfer":
            other = w.account("Savings")
            w.share(other)
            return m.request(m.entry(account, transfer_to_account_id=other)), None
        return m.setup(outcome, account)[1], None

    def pay_from(w, make):
        m = Mat(w, "materialize")
        account, funding = w.account("Joint"), w.account("Funding")
        w.share(account)
        w.share(funding)
        entry_id = m.entry(account)
        request = m.request(entry_id, body={"account_id": funding,
                                            "occurrence_date": "2027-03-10T00:00:00",
                                            "make_entry_account": make})
        return request, partial(_assert_pay_from_recorded, w, entry_id, account, funding, make)

    def already_posted_view(w, route, variant):
        """The caller's own entry on their own account, whose occurrence the caller's
        posted transfer to a shared account stands for (``already_posted``). Before the
        first request the caller loses that account (the limited first answer) or
        becomes a viewer on it (still the creator's full view, which needs only view
        access on every account). The replay, with the same roles, is the stored answer:
        the route never required an edit role on the linked transaction."""
        m = Mat(w, route)
        source = w.account("Own source", who=w.me)
        destination = w.account("Shared destination")
        destination_share = w.share(destination)
        entry = m.entry(source)
        m.linked(entry, source, True, **_transfer_body(source, destination, 1500))
        limited = variant == "limited-first-answer"
        w.revoke(destination_share, "removed" if limited else "viewer")
        keyed, kept = _first_answer_kept(m.request(entry))

        def change():
            assert m.outcomes(kept["first"]) == ["already_posted"]
            assert m.views(kept["first"]) == ["limited" if limited else "full"]

        return keyed, change

    for branch in ("single-account", "transfer"):
        # The single-account branch's legacy case is the route's ``-legacy-key`` case.
        legacy = "" if branch == "single-account" else f"-{branch}"
        add(f"transactions-create-{branch}-fixed", partial(create, branch=branch))
        add(f"transactions-create{legacy}-legacy-key", partial(create, branch=branch), "legacy")
        add(f"transactions-repeating-{branch}-fixed", partial(repeating, branch=branch))
        add(f"transactions-repeating{legacy}-legacy-key", partial(repeating, branch=branch),
            "legacy")
    add("repeat-fixed", repeat)
    add("repeat-legacy-key", repeat, "legacy")
    add("repeat-retargeted-account", repeat_retargeted)
    add("repeat-retargeted-account-legacy-key", repeat_retargeted, "legacy")
    add("card-payment-fixed", payment)
    add("card-payment-legacy-key", payment, "legacy")
    add("card-payment-inactive-card", partial(payment, inactive=True))
    add("card-payment-inactive-card-legacy-key", partial(payment, inactive=True), "legacy")
    for branch in ("single-account", "transfer", "overflow", "transfer-overflow", "accountless"):
        legacy = "" if branch == "single-account" else f"-{branch}"
        add(f"budget-entries-{branch}-fixed", partial(entry, branch=branch))
        add(f"budget-entries{legacy}-legacy-key", partial(entry, branch=branch), "legacy")
    for route in RECONCILE_ROUTES:
        for fmt in FORMATS:
            add(f"{route}-dry-run-transfer-{fmt}", partial(recon_dry, route=route), fmt)
        for branch in ("transfer-update", "move", "unpost", "no-row-action"):
            add(f"{route}-apply-{branch}", partial(recon_apply, route=route, branch=branch))
    for outcome in ("created", "created-transfer", "posted-pending", "already-posted"):
        add(f"materialize-{outcome}", partial(mat, route="materialize", outcome=outcome))
    for make in (False, True):
        add(f"materialize-pay-from-make-entry-account-{str(make).lower()}",
            partial(pay_from, make=make))
    for outcome in ("empty", "created", "posted-pending", "already-posted", "mixed"):
        add(f"materialize-due-{outcome}", partial(mat, route="materialize-due", outcome=outcome))
    for route in MATERIALIZE_ROUTES:
        for variant in ("limited-first-answer", "creator-viewer-destination"):
            add(f"{route}-already-posted-{variant}",
                partial(already_posted_view, route=route, variant=variant))
    return params


@pytest.mark.parametrize("builder,key_format", _preserve_params())
def test_replay_with_access_returns_stored_response(w, builder, key_format):
    request, change = builder(w)
    run_preserved(w, request, w.me, key_format, change=change)


# --- AC3: a revocation while the request waits on its key ------------------------------------

@pytest.mark.parametrize("route", ["transactions-create", "card-payment"])
def test_revocation_during_key_wait_is_refused(w, engine, route):
    """Another request holds the caller's key; the caller's retry waits on it. The
    caller loses access, then the holder commits its stored response: the waiting
    request is refused and applies nothing."""
    if route == "transactions-create":
        joint = w.account("Joint")
        share = w.share(joint)
        path, body = "/transactions/", _txn_body(joint)
        refusal = ACCOUNT_404
    else:
        card, _, _, share, body = card_payment_world(w)
        path = f"/cards/{card}/payments"
        refusal = (404, _detail("from_account_id account not found"))
    model = w.call(path, body, key=str(uuid.uuid4()))  # the answer the holder will store
    assert model.status_code in (200, 201), model.text
    key = str(uuid.uuid4())
    held = {"route": f"POST {API}{path}", "request_hash": request_hash(json.dumps(body).encode())}
    holder = engine.connect()
    holder.execute(text("INSERT INTO idempotency_keys (user_id, key, route, request_hash) "
                        "VALUES (:u, :k, :r, :h)"),
                   {"u": w.me["id"], "k": key, "r": held["route"], "h": held["request_hash"]})
    holder_pid = holder.execute(text("SELECT pg_backend_pid()")).scalar()
    before = w.snapshot("idempotency_keys")
    outcome = {}

    def run():
        try:
            outcome["result"] = w.call(path, body, key=key)
        except BaseException as exc:  # re-raised in the test thread
            outcome["error"] = exc

    worker = threading.Thread(target=run, daemon=True)
    try:
        worker.start()
        deadline, blocked = time.monotonic() + 10, False
        with engine.connect() as probe:
            while not blocked and worker.is_alive() and time.monotonic() < deadline:
                blocked = bool(probe.execute(text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE pg_blocking_pids(pid) @> ARRAY[CAST(:h AS integer)]"),
                    {"h": holder_pid}).scalar())
                probe.rollback()
                time.sleep(0.05)
        assert blocked, ("the request did not wait on the held key", outcome)
        w.revoke(share)
        stored = "replay_meta = CAST(:m AS jsonb), " if FIXED else ""
        holder.execute(text(
            f"UPDATE idempotency_keys SET {stored}status_code = :s, "
            "response_json = CAST(:j AS jsonb) WHERE user_id = :u AND key = :k"),
            {"s": model.status_code, "j": model.text, "m": json.dumps({"format": 1}),
             "u": w.me["id"], "k": key})
        held_row = dict(holder.execute(text(
            "SELECT * FROM idempotency_keys WHERE user_id = :u AND key = :k"),
            {"u": w.me["id"], "k": key}).mappings().one())
        holder.commit()
    finally:
        holder.rollback()
        holder.close()
        worker.join(JOIN_TIMEOUT)
    assert not worker.is_alive(), "the request did not finish"
    if "error" in outcome:
        raise outcome["error"]
    r = outcome["result"]
    if FIXED:
        assert (r.status_code, r.json()) == refusal, r.text
    else:
        assert r.status_code == model.status_code and r.json() == model.json()
    assert w.snapshot("idempotency_keys") == before
    # The row the holder committed, exactly as it committed it: every column,
    # ``created_at`` included.
    row = w.key_row(w.me, key)
    assert row == held_row
    committed = {**held, "status_code": model.status_code, "response_json": model.json(),
                 "response_headers": None}
    assert {name: row[name] for name in committed} == committed
    if FIXED:
        assert row["replay_meta"] == {"format": 1}


# --- AC4: bodies are still validated ------------------------------------------------------------

def _body_route(w, route):
    """``(path, valid body, invalid bodies)`` for a route that declares a body."""
    if route == "transactions-create":
        joint = w.account("Joint")
        w.share(joint)
        return "/transactions/", _txn_body(joint), [{"account_id": joint}]
    if route == "transactions-repeating":
        joint = w.account("Joint")
        w.share(joint)
        return ("/transactions/repeating", {"transaction": _txn_body(joint), "repeat": REPEAT},
                [{"transaction": _txn_body(joint)}])
    if route == "transactions-repeat":
        joint = w.account("Joint")
        w.share(joint)
        txn = w.ok("/transactions/", _txn_body(joint))["id"]
        return f"/transactions/{txn}/repeat", {"repeat": REPEAT}, [{"repeat": {}}]
    if route == "card-payment":
        card, _, _, _, body = card_payment_world(w)
        return f"/cards/{card}/payments", body, [{**body, "amount": -5}]
    if route in RECONCILE_ROUTES:
        r = Recon(w, route)
        r.row("2027-02-01", 100)
        statement = r.statement([r.line(1, "2027-02-01", "100.00")])
        return r.path, {"statement": statement, "dry_run": True}, [
            {"statement": statement}, {"statement": {}, "dry_run": True}]
    if route == "budget-entries":
        joint = w.account("Joint")
        w.share(joint)
        return "/budget-entries/", _entry_body(joint), [{"name": "Rent"}]
    if route == "materialize":
        joint = w.account("Joint")
        w.share(joint)
        entry = Mat(w, route).entry(joint)
        return f"/budget-entries/{entry}/materialize", {}, [{"amount": -5}, {"advance": "x"}]
    raise AssertionError(route)


BODY_ROUTES = ("transactions-create", "transactions-repeating", "transactions-repeat",
               "card-payment", "card-reconcile", "account-reconcile", "budget-entries",
               "materialize")


@pytest.mark.parametrize("route", BODY_ROUTES)
def test_invalid_body_still_422(w, route):
    path, valid, invalid = _body_route(w, route)
    used = str(uuid.uuid4())
    first = w.call(path, valid, key=used)
    assert first.status_code in (200, 201), first.text
    before = w.snapshot()
    for key in (str(uuid.uuid4()), used):
        for body in invalid:
            r = w.call(path, body, key=key)
            assert r.status_code == 422, (key == used, body, r.text)
        r = w.call(path, key=key, raw=b"{not json")
        assert r.status_code == 422, (key == used, r.text)
    assert w.snapshot() == before


def test_materialize_due_remains_bodyless(w):
    spec = w.client.get(f"{API}/openapi.json").json()
    operation = spec["paths"][f"{API}/budget-entries/{{entry_id}}/materialize-due"]["post"]
    assert "requestBody" not in operation
    joint = w.account("Joint")
    w.share(joint)
    entry = Mat(w, "materialize-due").entry(joint)
    r = w.client.post(f"{API}/budget-entries/{entry}/materialize-due",
                      headers={**w.me["headers"], "Idempotency-Key": str(uuid.uuid4())})
    assert r.status_code == 200, r.text
    assert [item["outcome"] for item in r.json()["results"]] == ["created"]


def test_materialize_accepts_no_body(w):
    joint = w.account("Joint")
    w.share(joint)
    entry = Mat(w, "materialize").entry(joint)
    headers = {**w.me["headers"], "Idempotency-Key": str(uuid.uuid4())}
    path = f"{API}/budget-entries/{entry}/materialize"
    first = w.client.post(path, headers=headers)
    assert first.status_code == 201, first.text
    assert first.headers["x-occurrence-outcome"] == "created"
    assert first.headers["x-occurrence-recorded"] == "2027-03-10"
    before = w.snapshot()
    again = w.client.post(path, headers=headers)
    assert again.status_code == 201 and again.content == first.content, again.text
    assert _headers(again) == _headers(first)
    assert w.snapshot() == before


# --- replay metadata: committed with the response -----------------------------------------------

@pytest.mark.parametrize("route", MATERIALIZE_ROUTES + RECONCILE_ROUTES)
def test_replay_metadata_commits_with_response(w, engine, route):
    """Observed from a separate session at each commit of the original keyed request:
    the stored response and its replay metadata first appear at the same commit."""
    if not FIXED:
        pytest.skip("the previous revision stores no replay metadata")
    if route in MATERIALIZE_ROUTES:
        m = Mat(w, route)
        account = w.account("Joint")
        w.share(account)
        _, request = m.setup("created", account)
    else:
        r = Recon(w, route)
        _, _, _, statement = r.transfer_update()
        request = r.apply_request(statement)
    key = str(uuid.uuid4())
    seen = []

    def after_commit(_session):
        with engine.connect() as c:
            row = c.execute(text(
                "SELECT status_code, response_json IS NOT NULL AS has_body, replay_meta "
                "FROM idempotency_keys WHERE user_id = :u AND key = :k"),
                {"u": w.me["id"], "k": key}).mappings().first()
            seen.append(dict(row) if row is not None else None)

    event.listen(Session, "after_commit", after_commit)
    try:
        first = request(key)
    finally:
        event.remove(Session, "after_commit", after_commit)
    assert first.status_code in (200, 201), first.text
    assert seen, "no commit was observed"
    done = [i for i, row in enumerate(seen) if row is not None and row["status_code"] is not None]
    assert done, seen
    at = done[0]
    assert seen[at]["has_body"] and seen[at]["replay_meta"] is not None, seen
    for row in seen[:at]:
        assert row is None or (row["status_code"] is None and not row["has_body"]
                               and row["replay_meta"] is None), seen
    meta = seen[at]["replay_meta"]
    if route in MATERIALIZE_ROUTES:
        assert [t["accounts"] for t in meta["transactions"]] == [[account]]
    else:
        assert [(row["kind"], row["type"]) for row in meta["rows"]] == [("update", "transfer")]


# --- replay metadata: the original accounts, outside the stored body ---------------------------

LEG_KEYS = ("transaction_type", "account_id", "transfer_from_account_id",
            "transfer_to_account_id")
ENTRY_KEYS = ("account_id", "transfer_to_account_id", "overflow_account_id")


def _picked(items, keys):
    return [{key: item[key] for key in keys} for item in items]


def _transfer_legs(source, destination):
    return {"transaction_type": "transfer", "account_id": source,
            "transfer_from_account_id": source, "transfer_to_account_id": destination}


def _accounts_case(w, route):
    """``(request, the transactions' legs, the entries' accounts)`` the committed replay
    metadata of a route that rechecks from the stored body must record."""
    if route == "card-payment":
        card, _, funding, _, body = card_payment_world(w)
        return (lambda key: w.call(f"/cards/{card}/payments", body, key=key),
                [_transfer_legs(funding, card)], None)
    source, destination, overflow = w.account("Joint"), w.account("Savings"), w.account("Reserve")
    for account in (source, destination, overflow):
        w.share(account)
    if route == "transactions-create":
        body = _transfer_body(source, destination)
        return (lambda key: w.call("/transactions/", body, key=key),
                [_transfer_legs(source, destination)], None)
    if route == "transactions-repeating":
        body = {"transaction": _transfer_body(source, destination), "repeat": REPEAT}
        return (lambda key: w.call("/transactions/repeating", body, key=key),
                [_transfer_legs(source, destination)],
                [{"account_id": source, "transfer_to_account_id": destination,
                  "overflow_account_id": None}])
    if route == "transactions-repeat":
        txn = w.ok("/transactions/", _txn_body(source))["id"]
        body = {"transaction": {"account_id": destination}, "repeat": REPEAT}
        return (lambda key: w.call(f"/transactions/{txn}/repeat", body, key=key),
                [{"transaction_type": "debit", "account_id": destination,
                  "transfer_from_account_id": None, "transfer_to_account_id": None}],
                [{"account_id": destination, "transfer_to_account_id": None,
                  "overflow_account_id": None}])
    if route == "budget-entries":
        body = _entry_body(source, transfer_to_account_id=destination,
                           overflow_account_id=overflow)
        return (lambda key: w.call("/budget-entries/", body, key=key), None,
                [{"account_id": source, "transfer_to_account_id": destination,
                  "overflow_account_id": overflow}])
    raise AssertionError(route)


ACCOUNT_META_ROUTES = ("transactions-create", "transactions-repeating", "transactions-repeat",
                       "card-payment", "budget-entries")


@pytest.mark.parametrize("route", ACCOUNT_META_ROUTES)
def test_replay_metadata_records_original_accounts(w, route):
    """The routes that recheck a replay from the stored body also record the original
    account ids (both legs of a transfer, an entry's accounts) in the replay metadata
    committed with the response."""
    if not FIXED:
        pytest.skip("the previous revision stores no replay metadata")
    request, legs, entries = _accounts_case(w, route)
    key = str(uuid.uuid4())
    first = request(key)
    assert first.status_code in (200, 201), first.text
    meta = w.meta(w.me, key)
    assert meta["format"] == 1
    if legs is not None:
        assert _picked(meta["transactions"], LEG_KEYS) == legs
    if entries is not None:
        assert _picked(meta["entries"], ENTRY_KEYS) == entries


def _missing_account_case(w, route):
    """``(path, body, refusal)`` for a keyed request whose stored answer names a required
    account id: a transfer's source, a card payment's funding account. (A non-transfer
    stored answer naming no account keeps the previous skip: AC5 keeps the existing
    idempotent-creates suite unchanged.)"""
    if route == "transactions-create":
        source, destination = w.account("Joint"), w.account("Savings")
        w.share(source)
        w.share(destination)
        return ("/transactions/", _transfer_body(source, destination),
                (404, _detail("Source account not found")))
    if route == "card-payment":
        card, _, _, _, body = card_payment_world(w)
        return (f"/cards/{card}/payments", body,
                (404, _detail("from_account_id account not found")))
    raise AssertionError(route)


MISSING_ACCOUNT_ROUTES = ("transactions-create", "card-payment")


@pytest.mark.parametrize("route", MISSING_ACCOUNT_ROUTES)
def test_replay_with_missing_stored_account_is_refused(w, route):
    """A stored answer without a required account id is refused with the check's
    refusal, never replayed with that check skipped. The previous revision replays the
    stored answer as it is."""
    path, body, refusal = _missing_account_case(w, route)
    key = str(uuid.uuid4())
    first = w.call(path, body, key=key)
    assert first.status_code in (200, 201), first.text
    w.sql("UPDATE idempotency_keys SET response_json = response_json - 'transfer_from_account_id' "
          "WHERE user_id = :u AND key = :k", u=w.me["id"], k=key)
    stored = w.key_row(w.me, key)["response_json"]
    assert "transfer_from_account_id" not in stored
    before = w.snapshot()
    again = w.call(path, body, key=key)
    if FIXED:
        assert (again.status_code, again.json()) == refusal, again.text
    else:
        assert again.status_code == first.status_code and again.json() == stored
    assert w.snapshot() == before


# --- AC5: nothing else changes ------------------------------------------------------------------

def test_outbox_endpoints_tuple_is_unchanged():
    assert OUTBOX_ENDPOINTS == (
        ("POST", "/transactions/"),
        ("POST", "/transactions/repeating"),
        ("POST", "/transactions/{transaction_id}/repeat"),
        ("POST", "/cards/{account_id}/payments"),
        ("POST", "/cards/{account_id}/statements/reconcile"),
        ("POST", "/cards/{account_id}/closing-day"),
        ("POST", "/cards/{account_id}/statements/{close_date}/dates"),
        ("POST", "/accounts/{account_id}/statements/reconcile"),
        ("POST", "/accounts/{account_id}/loan-payment"),  # STU-982
        ("POST", "/accounts/{account_id}/loan-prepayment"),  # STU-982
        ("POST", "/budget-entries/"),
        ("POST", "/budget-entries/{entry_id}/materialize"),
        ("POST", "/budget-entries/{entry_id}/materialize-due"),
        ("POST", "/budget-entries/{entry_id}/materialize/undo"),  # STU-1020
    )


BACKEND_DIR = Path(__file__).resolve().parents[2]
# The revision the previous release's schema stands at (the fix's migration revises it).
LEGACY_REVISION = "a8c4e6f0b2d5"
# The storage upgrade runs on a scratch database, never DATABASE_URL's. The application
# binds its engine to DATABASE_URL on import, so each phase on that database is a pytest
# process of its own: ``populate`` (records, and the manifest describing them) and
# ``verify`` (after the migration).
STORAGE_PHASE = os.environ.get("STU832_STORAGE_PHASE")
LEGACY_MANIFEST = os.environ.get("STU832_LEGACY_MANIFEST")
# Cross-revision mode: a scratch database origin/main populated (its ``populate`` phase,
# writing STU832_LEGACY_MANIFEST). Unset, this revision populates a fresh scratch
# database and takes its schema back to the previous revision's first.
LEGACY_DATABASE_URL = os.environ.get("STU832_LEGACY_DATABASE_URL")
STORED_FIELDS = ("route", "request_hash", "status_code", "response_json", "response_headers")


@pytest.fixture
def scratch_url():
    base = make_url(os.environ["DATABASE_URL"])
    name = f"tt_test_stu832_upgrade_{os.urandom(3).hex()}"
    admin = create_engine(base, isolation_level="AUTOCOMMIT")
    with admin.connect() as c:
        c.execute(text(f'CREATE DATABASE "{name}"'))
    try:
        yield base.set(database=name).render_as_string(hide_password=False)
    finally:
        with admin.connect() as c:
            c.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


def _alembic(url, *args):
    """``alembic *args`` on ``url``; its log is printed (shown under ``-s``)."""
    result = subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND_DIR,
                            env={**os.environ, "DATABASE_URL": url},
                            capture_output=True, text=True)
    print(f"$ alembic {' '.join(args)}\n{result.stdout}{result.stderr}", end="")
    assert result.returncode == 0, result.stderr


def _columns(url):
    engine = create_engine(url)
    try:
        with engine.connect() as c:
            return {r[0] for r in c.execute(text(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_name = 'idempotency_keys'"))}
    finally:
        engine.dispose()


def _phase(url, phase, manifest):
    env = {**os.environ, "DATABASE_URL": url, "STU832_STORAGE_PHASE": phase,
           "STU832_LEGACY_MANIFEST": str(manifest)}
    env.pop("STU832_LEGACY_DATABASE_URL", None)
    node = (f"{Path(__file__).resolve().relative_to(BACKEND_DIR)}"
            "::test_storage_upgrade_preserves_legacy_replay_records")
    result = subprocess.run([sys.executable, "-m", "pytest", "-v", "-p", "no:cacheprovider",
                             "-p", "no:warnings", node], cwd=BACKEND_DIR, env=env, capture_output=True, text=True)
    print(f"$ STU832_STORAGE_PHASE={phase} pytest -v {node}\n{result.stdout}", end="")
    assert result.returncode == 0 and "1 passed" in result.stdout, (
        result.stdout[-4000:] + result.stderr[-2000:])


def _populate_legacy(w):
    """A keyed transaction create and a keyed materialize on a shared account:
    ``{name: {path, body, key, status, content, headers}}``."""
    joint = w.account("Joint")
    w.share(joint)
    entry = Mat(w, "materialize").entry(joint)
    out = {}
    for name, path, body in (("create", "/transactions/", _txn_body(joint)),
                             ("materialize", f"/budget-entries/{entry}/materialize", {})):
        key = str(uuid.uuid4())
        r = w.call(path, body, key=key)
        assert r.status_code in (200, 201), r.text
        out[name] = {"path": path, "body": body, "key": key, "status": r.status_code,
                     "content": r.text, "headers": _headers(r)}
    return out


def test_storage_upgrade_preserves_legacy_replay_records(request, tmp_path, monkeypatch):
    """AC5 on a scratch database: records written before the fix's migration keep their
    request hashes and stored answers after it and are read as legacy format; with
    permissions intact the create replays its stored answer and the materialize gets the
    legacy 409, and neither changes anything."""
    if STORAGE_PHASE == "populate":
        _populate_phase(request.getfixturevalue("sw_client"),
                        request.getfixturevalue("sw_db"), monkeypatch)
        return
    if STORAGE_PHASE == "verify":
        _verify_phase(request.getfixturevalue("sw_client"),
                      request.getfixturevalue("sw_db"), monkeypatch)
        return
    if not FIXED:
        pytest.skip("the storage upgrade is the fix's migration")
    if LEGACY_DATABASE_URL:
        url, manifest = _cross_revision_target()
    else:
        url, manifest = request.getfixturevalue("scratch_url"), tmp_path / "legacy.json"
        _alembic(url, "upgrade", "head")
        _phase(url, "populate", manifest)
        _alembic(url, "downgrade", LEGACY_REVISION)
        assert "replay_meta" not in _columns(url)
    _alembic(url, "upgrade", "head")
    assert "replay_meta" in _columns(url)
    _phase(url, "verify", manifest)


def _vetted(url, name):
    """``url`` when it passes DATABASE_URL's guard (a local throwaway test database),
    else a failure naming ``name``: checked before any connection or migration."""
    from app.tests import _db_guard

    reason = _db_guard.check_test_database_url(url)
    if reason is not None:
        pytest.fail(f"{name} is not a local test database: {reason}", pytrace=False)
    return url


def _cross_revision_target():
    """The cross-revision database and its manifest: the URL vetted first, then the
    schema checked to be the previous revision's."""
    url = _vetted(LEGACY_DATABASE_URL, "STU832_LEGACY_DATABASE_URL")
    assert LEGACY_MANIFEST, "cross-revision mode needs STU832_LEGACY_MANIFEST"
    assert "replay_meta" not in _columns(url)
    return url, Path(LEGACY_MANIFEST)


@pytest.mark.parametrize("url", [
    "postgresql://u:p@db.example.com:5432/tt_test_legacy",
    "postgresql://u:p@127.0.0.1:5432/tally_trace",
    "postgresql://u:p@127.0.0.1:5432/tt_test_legacy?host=db.example.com",
    "mysql://u:p@127.0.0.1:3306/tt_test_legacy",
], ids=["remote-host", "not-a-test-name", "query-host", "other-scheme"])
def test_cross_revision_database_is_vetted_first(monkeypatch, url):
    """A cross-revision URL that is not a local test database is refused before any
    connection or migration touches it."""
    module = sys.modules[__name__]
    touched = []
    monkeypatch.setattr(module, "LEGACY_DATABASE_URL", url)
    monkeypatch.setattr(module, "LEGACY_MANIFEST", "/nonexistent/manifest.json")
    monkeypatch.setattr(module, "_columns", lambda *a: touched.append(("columns", a)) or set())
    monkeypatch.setattr(module, "_alembic", lambda *a: touched.append(("alembic", a)))
    with pytest.raises(pytest.fail.Exception, match="not a local test database"):
        _cross_revision_target()
    assert touched == []


def _populate_phase(client, db, monkeypatch):
    """On the database being upgraded: people (kept: the database is a scratch one),
    their keyed records, and each record's stored row, written to the manifest."""
    import secrets

    from app.core.auth import get_password_hash
    from app.models.user import User

    pin_clock(monkeypatch, REF)

    def person(first="Pat", last="Person"):
        email = f"legacy-{secrets.token_hex(6)}@example.com"
        user = User(email=email, password_hash=get_password_hash(PASSWORD),
                    first_name=first, last_name=last, is_verified=True)
        db.add(user)
        db.commit()
        login = client.post(f"{API}/auth/login", json={"email": email, "password": PASSWORD})
        assert login.status_code == 200, login.text
        return {"id": user.id, "email": email,
                "headers": {"Authorization": f"Bearer {login.json()['access_token']}"}}

    w = World(client, db, person)
    records = _populate_legacy(w)
    for record in records.values():
        row = w.key_row(w.me, record["key"])
        record["stored"] = {name: row[name] for name in STORED_FIELDS}
    Path(LEGACY_MANIFEST).write_text(json.dumps({
        "records": records, "accounts": w.accounts,
        "people": [{"id": p["id"], "email": p["email"]} for p in w.people]}, default=str))


def _verify_phase(client, db, monkeypatch):
    """After the migration: every stored row as the populate phase read it, with no
    replay metadata; then each replay, with a state snapshot just before and after."""
    pin_clock(monkeypatch, REF)
    manifest = json.loads(Path(LEGACY_MANIFEST).read_text())
    owner, caller = manifest["people"][0], manifest["people"][1]
    login = client.post(f"{API}/auth/login", json={"email": caller["email"], "password": PASSWORD})
    assert login.status_code == 200, login.text
    caller = {**caller, "headers": {"Authorization": f"Bearer {login.json()['access_token']}"}}
    w = World(client, db, None, people=[owner, caller])
    w.accounts = list(manifest["accounts"])
    records = manifest["records"]
    for record in records.values():
        row = w.key_row(caller, record["key"])
        assert row is not None
        assert {name: row[name] for name in STORED_FIELDS} == record["stored"]
        assert row["request_hash"] == request_hash(json.dumps(record["body"]).encode())
        assert row["replay_meta"] is None  # recognised as a legacy-format record
    create = records["create"]
    before = w.snapshot()
    again = w.call(create["path"], create["body"], who=caller, key=create["key"])
    assert again.status_code == create["status"] and again.text == create["content"]
    assert _headers(again) == create["headers"]
    assert w.snapshot() == before
    mat = records["materialize"]
    before = w.snapshot()
    again = w.call(mat["path"], mat["body"], who=caller, key=mat["key"])
    assert (again.status_code, again.json()) == (409, _detail(LEGACY)), again.text
    assert w.snapshot() == before
