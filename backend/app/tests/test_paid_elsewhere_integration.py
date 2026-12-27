"""A bill's date already paid from another account (STU-1018).

Owner and editor share "Joint account". "Water" is a monthly bill of 1,000 on it. The owner
paid September from a private account and tied that payment to Water by hand. The schedule
doesn't count a row on another account when the bill's own is shared, so every way of paying
the bill has to look for it: Post all due, Mark paid without a confirmation, Charged and
autopay. None records the date again, and nobody is told of a payment they can't read.

The second half is ``to_pay_count``: how many of a bill's missed dates are left to pay, for
each person. Skips without a database.
"""
import json
import threading
import uuid
from datetime import date

import pytest
from sqlalchemy import text

from app.tests.conftest import (
    API, PRIVATE, SW_REFS, sw_db_reachable, sw_leaks, sw_share)
from app.tests.test_recurring_missed_integration import (
    REF, _account, _card, _debit, _entry, _missed, _snapshot, pin_clock)

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

RECORDED = "This occurrence is already recorded"
BOTH = pytest.mark.parametrize("who", ["a", "b"], ids=["owner", "editor"])


@pytest.fixture
def home(sw, sw_client, sw_db, monkeypatch):
    """The shared household, on 2026-10-18 in Manila."""
    pin_clock(monkeypatch, REF)
    return {**sw, "client": sw_client, "db": sw_db}


def _water(home, next_day="2026-09-05", account=None, **extra) -> int:
    return _entry(home["client"], home["a"], account or home["joint"], next_day, "Water", **extra)


def _pay(home, entry_id, day="2026-09-05", account=None, posted=True, **extra) -> int:
    """A payment the owner ties to the bill by hand, from their private account."""
    return _debit(home["client"], home["a"], account or home["a_private"], day,
                  f"{PRIVATE} payment", posted=posted, budget_entry_id=entry_id, **extra)


def _shared_card(home) -> int:
    card = _card(home["client"], home["a"], home["joint"], "Joint card")
    sw_share(home["db"], card, home["b"]["id"], "editor", home["a"]["id"])
    return card


def _press(home, who, path, body=None, key=None):
    headers = dict(home[who]["headers"], **({"Idempotency-Key": key} if key else {}))
    return home["client"].post(f"{API}/budget-entries/{path}", json=body or {}, headers=headers)


def _post_all(home, who, entry_id, key=None) -> dict:
    r = _press(home, who, f"{entry_id}/materialize-due", key=key)
    assert r.status_code == 200, r.text
    return r.json()


def _results(body) -> list:
    return [(item["occurrence_date"], item["outcome"]) for item in body["results"]]


def _rows(home, entry_id) -> list:
    """``(id, account, scheduled day, posted)`` of every row tied to the bill."""
    db = home["db"]
    db.rollback()
    return [tuple(row) for row in db.execute(text(
        "SELECT id, account_id, coalesce(occurrence_date, transaction_date)::date::text, is_posted "
        "FROM transactions WHERE budget_entry_id = :e ORDER BY id"), {"e": entry_id})]


def _balance(home, account_id) -> float:
    home["db"].rollback()
    return float(home["db"].execute(text("SELECT balance FROM accounts WHERE id = :a"),
                                    {"a": account_id}).scalar_one())


def _bill_account(home, entry_id) -> int:
    """The bill's own account."""
    home["db"].rollback()
    return home["db"].execute(text("SELECT account_id FROM budget_entries WHERE id = :e"),
                              {"e": entry_id}).scalar_one()


def _next(home, entry_id) -> str:
    home["db"].rollback()
    return home["db"].execute(text("SELECT next_occurrence::date::text FROM budget_entries "
                                   "WHERE id = :e"), {"e": entry_id}).scalar_one()


def _everything(home, entry_id) -> tuple:
    """The bill, its rows and every balance of the household."""
    db = home["db"]
    db.rollback()
    entry = tuple(db.execute(text("SELECT * FROM budget_entries WHERE id = :e"),
                             {"e": entry_id}).one())
    balances = [tuple(row) for row in db.execute(text(
        "SELECT id, balance FROM accounts WHERE user_id IN (:a, :b) ORDER BY id"),
        {"a": home["a"]["id"], "b": home["b"]["id"]})]
    return entry, _rows(home, entry_id), balances


def _hidden(home, payment, body) -> None:
    """Nothing in ``body`` tells of the owner's payment or its account."""
    assert sw_leaks(body, {"transaction": [payment], "account": [home["a_private"]]},
                    refs=SW_REFS) == []


def _due_changed(home, r, entry_id, payment, unpaid) -> None:
    """The refusal of a confirmed Mark paid: what is still unpaid, and no word of a payment."""
    assert r.status_code == 409, r.text
    detail = r.json()["detail"]
    assert detail == {
        "code": "due_changed", "message": detail["message"], "source": "budget_entry",
        "source_id": entry_id, "name": "Water", "currency": "PHP",
        "items": [{"due_date": day, "amount": 1000.0} for day in unpaid],
        "total": 1000.0 * len(unpaid)}
    assert "paid" not in detail["message"] and "record" not in detail["message"]
    _hidden(home, payment, r.json())


# --- Post all due ----------------------------------------------------------------------------

@BOTH
def test_post_all_due_skips_a_date_paid_elsewhere(home, who):
    water = _water(home)
    payment = _pay(home, water)

    body = _post_all(home, who, water)

    rows = _rows(home, water)
    assert [row[1:] for row in rows] == [
        (home["a_private"], "2026-09-05", True), (home["joint"], "2026-10-05", True)]
    assert _balance(home, home["joint"]) == 9_000
    assert body["next_occurrence"][:10] == _next(home, water) == "2026-11-05"
    if who == "a":
        assert _results(body) == [("2026-09-05", "already_posted"), ("2026-10-05", "created")]
        assert body["results"][0]["transaction"]["id"] == payment
    else:
        assert _results(body) == [("2026-10-05", "created")]
        _hidden(home, payment, body)
    assert _post_all(home, who, water)["results"] == []


def test_post_all_due_with_every_date_paid_elsewhere(home):
    """The editor's reply has no results at all, and the schedule still moves on."""
    water = _water(home)
    _pay(home, water)
    _pay(home, water, "2026-10-05")
    body = _post_all(home, "b", water)
    assert (body["results"], body["next_occurrence"][:10]) == ([], "2026-11-05")
    assert len(_rows(home, water)) == 2 and _balance(home, home["joint"]) == 10_000


def test_post_all_due_on_an_unshared_bill_keeps_the_existing_payment(home):
    solo = _account(home["client"], home["a"], "Solo", balance=10_000)
    water = _water(home, account=solo)
    payment = _pay(home, water)

    body = _post_all(home, "a", water)

    assert _results(body) == [("2026-09-05", "already_posted"), ("2026-10-05", "created")]
    assert body["results"][0]["transaction"]["id"] == payment
    assert [row[1:3] for row in _rows(home, water)] == [
        (home["a_private"], "2026-09-05"), (solo, "2026-10-05")]
    assert _balance(home, solo) == 9_000 and _next(home, water) == "2026-11-05"


# --- Mark paid without a confirmation, and Charged -------------------------------------------

def _bill(home, press, last_payment) -> tuple:
    """``(bill, the body of the press on September 5)``: Mark paid on the joint account or
    Charged on a shared card, with or without a last payment."""
    ends = {"end_mode": "after_occurrences", "max_occurrences": 3} if last_payment else {}
    if press == "charged":
        kind = {} if last_payment else {"billing_kind": "subscription"}
        entry = _water(home, account=_shared_card(home), **ends, **kind)
    else:
        entry = _water(home, **ends)
    return entry, {"occurrence_date": "2026-09-05T00:00:00", "is_posted": press != "charged"}


@BOTH
@pytest.mark.parametrize("last_payment", [False, True], ids=["open_ended", "with_a_last_payment"])
@pytest.mark.parametrize("press", ["mark_paid", "not_moving_on", "charged"])
def test_mark_paid_and_charged_on_a_date_paid_elsewhere(home, press, last_payment, who):
    entry, body = _bill(home, press, last_payment)
    payment = _pay(home, entry)
    if press == "not_moving_on":
        body["advance"] = False
    before = _everything(home, entry)

    r = _press(home, who, f"{entry}/materialize", body)

    if press == "not_moving_on" and last_payment:
        assert r.status_code == 400  # as today: such a bill's payment always moves it on
    elif who == "b":
        _due_changed(home, r, entry, payment, ["2026-10-05", "2026-11-05"])
    elif press == "mark_paid" and not last_payment:
        assert (r.status_code, r.headers["X-Occurrence-Outcome"], r.json()["id"]) == (
            200, "already_posted", payment)
        assert _next(home, entry) == "2026-10-05"
        assert _everything(home, entry)[1:] == before[1:]
        return
    else:
        assert (r.status_code, r.json()["detail"]) == (409, RECORDED)
    assert _everything(home, entry) == before


@pytest.mark.parametrize("press", ["mark_paid", "charged"])
def test_one_readable_payment_of_two_is_enough(home, press):
    """The first payment is private, the editor reads the second: that one is the answer."""
    entry, body = _bill(home, press, last_payment=False)
    savings = _account(home["client"], home["a"], "Joint savings", "savings", 5_000)
    sw_share(home["db"], savings, home["b"]["id"], "editor", home["a"]["id"])
    first = _pay(home, entry)
    second = _debit(home["client"], home["a"], savings, "2026-09-05", "Water", posted=True,
                    budget_entry_id=entry)
    rows = _rows(home, entry)

    r = _press(home, "b", f"{entry}/materialize", body)

    if press == "mark_paid":
        assert (r.status_code, r.headers["X-Occurrence-Outcome"], r.json()["id"]) == (
            200, "already_posted", second)
    else:
        assert (r.status_code, r.json()["detail"]) == (409, RECORDED)
    _hidden(home, first, r.json())
    assert _rows(home, entry) == rows and _balance(home, home["joint"]) == 10_000


# --- What counts -----------------------------------------------------------------------------

@pytest.mark.parametrize("press", ["post_all", "mark_paid", "charged", "autopay"])
@pytest.mark.parametrize("what", ["refund", "held", "another_day"])
def test_what_is_not_a_payment_elsewhere(home, what, press):
    entry, body = _bill(home, press, last_payment=False)
    _pay(home, entry, *(["2026-09-06"] if what == "another_day" else []), posted=what != "held",
         **({"transaction_type": "credit"} if what == "refund" else {}))

    if press == "post_all":
        # The owner is asked about their own held payment first (STU-1023).
        assert _results(_post_all(home, "b" if what == "held" else "a", entry)) == [
            ("2026-09-05", "created"), ("2026-10-05", "created")]
        assert _balance(home, home["joint"]) == 8_000
    elif press == "autopay":
        _autopay_on(home, entry)
        # It waits for the owner's held payment, whoever starts it (STU-1025).
        assert _run_job(home, entry) == {
            "entry_id": entry, "posted": 0 if what == "held" else 2,
            "skipped_reason": "planned_payment" if what == "held" else None}
        assert _balance(home, home["joint"]) == (10_000 if what == "held" else 8_000)
        assert _next(home, entry) == ("2026-09-05" if what == "held" else "2026-11-05")
    else:
        r = _press(home, "b", f"{entry}/materialize", body)
        assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (201, "created"), r.text
        assert len(_rows(home, entry)) == 2


@BOTH
@pytest.mark.parametrize("what", ["transfer", "income"])
def test_a_transfer_or_income_is_not_paid_elsewhere(home, what, who):
    """A transfer moves money between its own two accounts, and income arrives on its own."""
    if what == "transfer":
        savings = _account(home["client"], home["a"], "Joint savings", "savings", 0)
        sw_share(home["db"], savings, home["b"]["id"], "editor", home["a"]["id"])
        entry, tied = _water(home, transfer_to_account_id=savings), {}
    else:
        entry, tied = _water(home, entry_type="income"), {"transaction_type": "credit"}
    _pay(home, entry, **tied)
    r = _press(home, who, f"{entry}/materialize", {"occurrence_date": "2026-09-05T00:00:00"})
    assert (r.status_code, r.headers["X-Occurrence-Outcome"]) == (201, "created"), r.text
    assert _next(home, entry) == "2026-10-05" and len(_rows(home, entry)) == 2


@BOTH
@pytest.mark.parametrize("press", ["post_all", "mark_paid", "autopay"])
def test_a_posted_payment_wins_over_a_held_one(home, press, who):
    water = _water(home, "2026-10-05")
    held = _debit(home["client"], home["a"], home["joint"], "2026-10-05", "Water",
                  budget_entry_id=water)
    payment = _pay(home, water, "2026-10-05")
    rows = _rows(home, water)
    assert [(row[0], row[3]) for row in rows] == [(held, False), (payment, True)]

    if press == "post_all":
        assert _results(_post_all(home, who, water)) == (
            [("2026-10-05", "already_posted")] if who == "a" else [])
    elif press == "autopay":
        _autopay_on(home, water)
        assert _run_job(home, water, who)["posted"] == 0
    else:
        r = _press(home, who, f"{water}/materialize", {"occurrence_date": "2026-10-05T00:00:00"})
        if who == "a":
            assert (r.status_code, r.json()["id"]) == (200, payment), r.text
        else:
            _due_changed(home, r, water, payment, ["2026-11-05"])

    assert _rows(home, water) == rows and _balance(home, home["joint"]) == 10_000
    assert _next(home, water) == (
        "2026-10-05" if (press, who) == ("mark_paid", "b") else "2026-11-05")


@BOTH
@pytest.mark.parametrize("press", ["post_all", "mark_paid", "charged"])
def test_two_counted_rows_on_a_date_are_still_refused(home, press, who):
    entry, body = _bill(home, press, last_payment=False)
    for _ in range(2):
        _debit(home["client"], home["a"], _bill_account(home, entry), "2026-09-05", "Water",
               budget_entry_id=entry)
    payment = _pay(home, entry)
    before = _everything(home, entry)
    path = "materialize-due" if press == "post_all" else "materialize"
    r = _press(home, who, f"{entry}/{path}", None if press == "post_all" else body)
    assert (r.status_code, r.json()["detail"][:47]) == (
        409, "This occurrence has more than one linked transa"), r.text
    assert _everything(home, entry) == before
    if who == "b":
        _hidden(home, payment, r.json())


# --- Autopay ---------------------------------------------------------------------------------

def _autopay_on(home, entry_id) -> None:
    home["db"].execute(text("UPDATE budget_entries SET auto_post_enabled = TRUE WHERE id = :e"),
                       {"e": entry_id})
    home["db"].commit()
    home["db"].expire_all()


def _run_job(home, entry_id, who=None) -> dict:
    """The bill's line of the daily job, or of the run ``who`` starts."""
    from app.models.user import User
    from app.services import posting

    db = home["db"]
    actor = db.get(User, home[who]["id"]) if who else None
    run = posting.post_due_installments(db, through=date(2026, 10, 18), actor_scope=actor,
                                        entry_ids=[entry_id])
    return next(line for line in run.entries if line["entry_id"] == entry_id)


@pytest.mark.parametrize("start", ["job", "editor", "turned_on"])
def test_autopay_passes_a_date_paid_elsewhere(home, start):
    # 10,000 covers one payment of 6,000, not two.
    water = _water(home, amount=6_000)
    payment = _pay(home, water, amount=100)
    if start != "turned_on":
        _autopay_on(home, water)

    if start == "job":
        assert _run_job(home, water) == {"entry_id": water, "posted": 1, "skipped_reason": None}
    elif start == "editor":
        r = _press(home, "b", "post-due-installments")
        assert r.status_code == 200, r.text
        body = r.json()
        assert (body["posted"], body["skipped"]) == (1, {})
        assert [line["posted"] for line in body["entries"] if line["entry_id"] == water] == [1]
        _hidden(home, payment, body)
    else:
        r = _press(home, "a", f"{water}/auto-post", {"enabled": True, "expected_due": 2})
        assert r.status_code == 200, r.text

    assert [row[1:] for row in _rows(home, water)] == [
        (home["a_private"], "2026-09-05", True), (home["joint"], "2026-10-05", True)]
    assert _balance(home, home["joint"]) == 4_000
    assert _next(home, water) == "2026-11-05"


def test_a_lookalike_does_not_hold_back_a_date_paid_elsewhere(home):
    """A payment on the bill's own account that looks like September's holds that month back
    for someone to check, but not once September is paid."""
    water = _water(home)
    _debit(home["client"], home["a"], home["joint"], "2026-09-06", "Something", posted=True)
    _autopay_on(home, water)
    assert _run_job(home, water)["skipped_reason"] == "possible_duplicate"
    _pay(home, water)
    assert _run_job(home, water) == {"entry_id": water, "posted": 1, "skipped_reason": None}
    assert _next(home, water) == "2026-11-05"


def test_autopay_of_a_bill_with_a_last_payment_keeps_its_rule(home):
    """Passing the date would use up a payment the plan never counted."""
    water = _water(home, end_mode="after_occurrences", max_occurrences=3)
    _pay(home, water)
    _autopay_on(home, water)
    assert _run_job(home, water)["posted"] == 2
    assert _balance(home, home["joint"]) == 8_000


# --- The same key again, and two people at once ----------------------------------------------

@BOTH
def test_post_all_due_elsewhere_replays(home, who):
    water = _water(home)
    payment = _pay(home, water)
    key = str(uuid.uuid4())

    first = _press(home, who, f"{water}/materialize-due", key=key)
    after = _everything(home, water)
    again = _press(home, who, f"{water}/materialize-due", key=key)

    assert (first.status_code, again.status_code) == (200, 200), again.text
    assert again.content == first.content
    assert _everything(home, water) == after and len(after[1]) == 2

    stored = home["db"].execute(text(
        "SELECT response_json, response_headers, replay_meta FROM idempotency_keys "
        "WHERE user_id = :u AND key = :k"), {"u": home[who]["id"], "k": key}).one()
    kept = stored.replay_meta["transactions"]
    accounts = {account for item in kept for account in item["accounts"]}
    if who == "a":
        assert [item["id"] for item in kept] == [payment, after[1][1][0]]
        return
    assert [item["id"] for item in kept] == [after[1][1][0]] != [payment]
    assert accounts | set(stored.replay_meta["entry"]["accounts"]) == {home["joint"]}
    _hidden(home, payment, stored.response_json)
    assert PRIVATE not in json.dumps([list(stored)])


@pytest.mark.parametrize("share", ["kept", "taken_away"])
@pytest.mark.parametrize("press", ["post_all", "mark_paid", "confirmed"])
def test_a_repeat_needs_the_payment_to_be_readable_still(home, press, share):
    """The editor may look at the account that paid September, so the first answer has a
    limited view of the payment. The bill's own account stays shared with them."""
    from app.models.account_share import AccountShare

    db = home["db"]
    viewer = sw_share(db, home["a_private"], home["b"]["id"], "viewer", home["a"]["id"])
    water = _water(home)
    payment = _pay(home, water)
    path, body = {
        "post_all": ("materialize-due", None),
        "mark_paid": ("materialize", {"occurrence_date": "2026-09-05T00:00:00"}),
        "confirmed": ("materialize", {"occurrence_date": "2026-09-05T00:00:00",
                                      "confirmed_due_date": "2026-09-05",
                                      "confirmed_amount": 1_000})}[press]
    key = str(uuid.uuid4())

    first = _press(home, "b", f"{water}/{path}", body, key)
    assert first.status_code == 200, first.text
    shown = first.json()["results"][0]["transaction"] if press == "post_all" else first.json()
    assert (shown["view"], shown["amount"]) == ("limited", 1_000)
    if share == "taken_away":
        db.query(AccountShare).filter(AccountShare.id == viewer).delete()
        db.commit()
    after = _everything(home, water)
    again = _press(home, "b", f"{water}/{path}", body, key)

    assert _everything(home, water) == after
    if share == "kept":
        assert (again.status_code, again.content) == (200, first.content)
        return
    assert (again.status_code, again.json()) == (404, {"detail": "Budget entry not found"})
    _hidden(home, payment, dict(again.headers))


def test_two_people_post_all_due_at_once(home, monkeypatch):
    """Both have read the bill before either takes the owner's lock, each on a session of
    their own: the second finds nothing due."""
    from app.core.access import get_record_or_404
    from app.models.budget_entry import BudgetEntry
    from app.routers import budget_entries

    water = _water(home)
    _pay(home, water)
    both_read = threading.Barrier(2, timeout=30)
    real = budget_entries._lock_entry_to_post
    sessions, replies = set(), {}

    def read_then_lock(db, user, entry_id):
        get_record_or_404(db, BudgetEntry, entry_id, user, "Budget entry not found")
        sessions.add(id(db))
        both_read.wait()
        return real(db, user, entry_id)

    monkeypatch.setattr(budget_entries, "_lock_entry_to_post", read_then_lock)

    def press(who):
        replies[who] = _press(home, who, f"{water}/materialize-due", key=str(uuid.uuid4()))

    threads = [threading.Thread(target=press, args=(who,)) for who in ("a", "b")]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(60)

    assert len(sessions) == 2
    assert [replies[who].status_code for who in ("a", "b")] == [200, 200]
    assert sorted(bool(r.json()["results"]) for r in replies.values()) == [False, True]
    assert [row[1:3] for row in _rows(home, water)] == [
        (home["a_private"], "2026-09-05"), (home["joint"], "2026-10-05")]
    assert _balance(home, home["joint"]) == 9_000 and _next(home, water) == "2026-11-05"


# --- The missed dates left to pay ------------------------------------------------------------

def _to_pay(home, entry_id) -> dict:
    """``{person: to_pay_count}``, the same in both routes; None without a row."""
    found = {}
    for who in ("a", "b", "d", "v"):
        rows = _missed(_snapshot(home["client"], home[who]))
        r = home["client"].get(f"{API}/dashboard/due", headers=home[who]["headers"])
        assert r.status_code == 200, r.text
        assert _missed(r.json()) == rows
        found[who] = rows[entry_id]["to_pay_count"] if entry_id in rows else None
    return found


@pytest.mark.parametrize("account, posted, expected", [
    ("joint", False, {"a": 0, "b": 0, "d": 0}),
    ("a_private", False, {"a": 0, "b": 1, "d": 1}),
    ("a_private", True, {"a": 0, "b": 1, "d": 1}),
    (None, False, {"a": 1, "b": 1, "d": 1}),
], ids=["held_on_the_joint_account", "held_on_a_private_one", "posted_on_a_private_one",
        "nothing_held"])
def test_to_pay_count_for_each_person(home, account, posted, expected):
    water = _water(home, "2026-10-05")
    if account:
        _pay(home, water, "2026-10-05", account=home[account], posted=posted)
    assert _to_pay(home, water) == {**expected, "v": None}


def test_to_pay_count_takes_each_date_once(home):
    water = _water(home)
    for _ in range(2):
        _pay(home, water, "2026-10-05", account=home["joint"], posted=False)
    assert _to_pay(home, water) == {"a": 1, "b": 1, "d": 1, "v": None}


@pytest.mark.parametrize("what", ["refund", "another_day", "income", "transfer"])
def test_to_pay_count_leaves_out_what_does_not_pay(home, what):
    """On the owner's private account, held: none of these is a payment of the bill."""
    extra, tied, day = {}, {}, "2026-10-05"
    if what == "refund":
        tied = {"transaction_type": "credit"}
    elif what == "another_day":
        day = "2026-10-06"
    elif what == "income":
        extra, tied = {"entry_type": "income"}, {"transaction_type": "credit"}
    else:
        extra = {"transfer_to_account_id": _account(
            home["client"], home["a"], "Savings", "savings", 0)}
    water = _water(home, "2026-10-05", **extra)
    _pay(home, water, day, posted=False, **tied)
    assert _to_pay(home, water)["a"] == 1


def test_to_pay_count_leaves_out_a_payment_nobody_here_can_read(home):
    """The editor's bill on the joint account, once it isn't shared any more: the held payment
    on their own account counts for the schedule, but the owner can't see it."""
    from app.models.account_share import AccountShare

    client, db, b = home["client"], home["db"], home["b"]
    water = _entry(client, b, home["joint"], "2026-10-05", "Water")
    _debit(client, b, home["b_private"], "2026-10-05", "Water", budget_entry_id=water)
    db.query(AccountShare).filter(AccountShare.account_id == home["joint"]).delete()
    db.commit()
    assert _missed(_snapshot(client, home["a"]))[water]["to_pay_count"] == 1


def test_to_pay_count_leaves_out_an_own_payment_not_shown_in_full(home):
    """The editor paid their bill from an account of the owner's they have lost since: they
    still read their own payment, without its account, so it takes no date off."""
    from app.models.account_share import AccountShare

    client, db, b = home["client"], home["db"], home["b"]
    savings = _account(client, home["a"], "Joint savings", "savings", 5_000)
    share = sw_share(db, savings, b["id"], "editor", home["a"]["id"])
    water = _entry(client, b, home["joint"], "2026-10-05", "Water")
    _debit(client, b, savings, "2026-10-05", "Water", posted=True, budget_entry_id=water)
    assert _missed(_snapshot(client, b))[water]["to_pay_count"] == 0
    db.query(AccountShare).filter(AccountShare.id == share).delete()
    db.commit()
    assert _missed(_snapshot(client, b))[water]["to_pay_count"] == 1
