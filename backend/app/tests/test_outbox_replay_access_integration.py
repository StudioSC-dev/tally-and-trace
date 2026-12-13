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
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime
from functools import partial
from typing import Any, Callable, Tuple

import pytest
from sqlalchemy import create_engine, text

from app.core.idempotency import OUTBOX_ENDPOINTS, request_hash
from app.models.idempotency_key import IdempotencyKey
from app.tests.conftest import API, sw_db_reachable, sw_post, sw_share
from app.tests.test_card_charges_integration import pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

REF = datetime(2027, 3, 18, 2, 0)
# Whether this revision stores replay metadata (the fix); the previous one does not.
FIXED = hasattr(IdempotencyKey, "replay_meta")
FORMATS = ("fixed", "legacy")

ACCOUNT_404 = (404, {"detail": "Account not found"})
JOIN_TIMEOUT = 15

REPEAT = {"cadence": "monthly", "end_mode": "indefinite"}


def _detail(message):
    return {"detail": message}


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

    add("repeat-current-account", partial(repeat_case, variant="current-account"))
    add("repeat-stored-account", partial(repeat_case, variant="stored-account"))
    add("repeat-current-account-legacy", partial(repeat_case, variant="current-account"),
        "legacy")
    add("repeat-stored-account-legacy", partial(repeat_case, variant="stored-account"),
        "legacy")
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
    return params


@pytest.mark.parametrize("builder,key_format", _preserve_params())
def test_replay_with_access_returns_stored_response(w, builder, key_format):
    request, change = builder(w)
    run_preserved(w, request, w.me, key_format, change=change)


# --- AC3: a revocation while the request waits on its key ------------------------------------

@pytest.mark.parametrize("route", ["transactions-create"])
def test_revocation_during_key_wait_is_refused(w, engine, route):
    """Another request holds the caller's key; the caller's retry waits on it. The
    caller loses access, then the holder commits its stored response: the waiting
    request is refused and applies nothing."""
    joint = w.account("Joint")
    share = w.share(joint)
    path, body = "/transactions/", _txn_body(joint)
    refusal = ACCOUNT_404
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
    raise AssertionError(route)


BODY_ROUTES = ("transactions-create", "transactions-repeating", "transactions-repeat")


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
    raise AssertionError(route)


ACCOUNT_META_ROUTES = ("transactions-create", "transactions-repeating", "transactions-repeat")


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
    raise AssertionError(route)


MISSING_ACCOUNT_ROUTES = ("transactions-create",)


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
        ("POST", "/budget-entries/"),
        ("POST", "/budget-entries/{entry_id}/materialize"),
        ("POST", "/budget-entries/{entry_id}/materialize-due"),
    )
