"""A plan's date paid from another account uses up one of its payments (STU-1029).

A plan has a number of payments left: a cash bill with a last payment, or a card installment.
Water is 1,000 a month with 6 left, on a shared account or a shared card, and today is October
18. Its maker ties a payment on a private account to one of its dates. Autopay and Mark paid
pass that date without paying again, and the plan says 5 left and 1 paid. While the payment is
only held, autopay waits for it. Skips without a database.
"""
import json
import uuid

import pytest
from sqlalchemy import text

from app.tests import test_held_payment_integration as held_payment
from app.tests import test_materialize_undo_integration as undo
from app.tests.conftest import API, PRIVATE, SW_REFS, sw_db_reachable, sw_leaks, sw_share
from app.tests.test_held_payment_integration import (
    DEC, NOV, OCT, RUNS, _created, _daily, _delete, _due_dates, _due_row, _hold, _mark,
    _put_payment, _reason, _started, _statements, _stored, _tie, _water)
from app.tests.test_paid_elsewhere_integration import (
    _balance, _due_changed, _press, _rows, _shared_card)
from app.tests.test_recurring_missed_integration import _debit, _put
from app.tests.test_settlement_autopay_integration import _flag
from app.tests.test_statement_reconcile_integration import _dry, _line, _post, _row, _statement

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

home = held_payment.home
in_order = undo.in_order

AUG, SEP = "2026-08-05", "2026-09-05"
OLDEST = "Record the oldest unrecorded month first"
BOTH = pytest.mark.parametrize("kind", ["cash", "card"])


def _plan(home, kind, first=OCT, left=6, account=None, **extra) -> tuple:
    """``(Water with payments left, its account)``, shared unless ``account`` is given."""
    account = account or (_shared_card(home) if kind == "card" else home["joint"])
    return _water(home, first, account, end_mode="after_occurrences", max_occurrences=left,
                  **extra), account


def _autopay(home, plan, kind) -> None:
    _flag(home["db"], plan, reviewed=kind == "card")


def _state(home, plan) -> tuple:
    """``(payments left, payments made, next date, active)``."""
    r = home["client"].get(f"{API}/budget-entries/{plan}", headers=home["a"]["headers"])
    assert r.status_code == 200, r.text
    body = r.json()
    return (body["max_occurrences"], body["occurrences_paid"], body["next_occurrence"][:10],
            body["is_active"])


def _occurrence_date(home, txn_id):
    home["db"].rollback()
    return home["db"].execute(text("SELECT occurrence_date::date::text FROM transactions "
                                   "WHERE id = :t"), {"t": txn_id}).scalar_one()


def _review(home, plan, who, sent=None):
    """Accept the installment's review as it is, or the one ``sent`` before."""
    path = f"{plan}/auto-post-review"
    if sent is None:
        r = home["client"].get(f"{API}/budget-entries/{path}", headers=home[who]["headers"])
        assert r.status_code == 200, r.text
        sent = {key: r.json()[key] for key in ("entry_version", "review_token")}
    return _press(home, who, path, sent), sent


def _reviewed(home, plan, who) -> dict:
    r, _ = _review(home, plan, who)
    assert r.status_code == 200, r.text
    return r.json()


def _installment_row(home, plan, who) -> dict:
    """The installment's row in the snapshot's ``installment_auto_post``."""
    r = home["client"].get(f"{API}/dashboard/snapshot", headers=home[who]["headers"])
    assert r.status_code == 200, r.text
    row, = [row for row in r.json()["installment_auto_post"] if row["entry_id"] == plan]
    return row


STARTS = {**RUNS, "maker_reviews": lambda home, plan: _reviewed(home, plan, "a"),
          "editor_reviews": lambda home, plan: _reviewed(home, plan, "b")}
EACH_START = pytest.mark.parametrize("kind, start", [
    (kind, start) for kind in ("cash", "card") for start in STARTS
    if not (kind == "card" and start.startswith("turned_on")
            or kind == "cash" and start.endswith("reviews"))])


def _start(home, plan, kind, start):
    """Autopay runs as ``start`` says, turned on before unless that turns it on."""
    if not start.startswith("turned_on") and not start.endswith("reviews"):
        _autopay(home, plan, kind)
    return STARTS[start](home, plan)


# --- AC1, AC2: autopay ------------------------------------------------------------------------

@EACH_START
def test_autopay_skips_a_date_paid_elsewhere(home, kind, start):
    plan, account = _plan(home, kind, AUG)
    payment = _hold(home, plan, SEP, posted=True)
    before, private = _balance(home, account), _balance(home, home["a_private"])

    _start(home, plan, kind, start)

    assert _due_dates(home, plan) == [(account, AUG), (home["a_private"], SEP), (account, OCT)]
    assert _state(home, plan) == (3, 3, NOV, True)
    assert abs(_balance(home, account) - before) == 2_000
    assert _balance(home, home["a_private"]) == private
    assert _occurrence_date(home, payment) == SEP
    after = _stored(home)
    _daily(home)
    for who in "ab":
        _started(home, who)
    assert _stored(home) == after


@EACH_START
def test_autopay_of_a_plan_waits_for_a_held_payment(home, kind, start):
    plan, account = _plan(home, kind, AUG)
    payment = _hold(home, plan, SEP)
    before = _balance(home, account)

    said = _start(home, plan, kind, start)

    assert _due_dates(home, plan) == [(account, AUG)]
    assert _state(home, plan) == (5, 1, SEP, True)
    assert abs(_balance(home, account) - before) == 1_000
    if start.startswith(("job", "maker_posts", "maker_opens")):
        assert _reason(said, plan)[:2] == (1, "planned_payment")
    elif start.startswith("editor") and not start.endswith("reviews"):
        assert _reason(said, plan)[:2] == (1, None)
    if kind == "cash":
        rows = {who: _due_row(home, plan, who) for who in "ab"}
        assert (rows["a"]["block_reason"], rows["a"]["postable_count"],
                rows["a"]["blocking_payment"]["id"]) == ("planned_payment", 0, payment)
        assert (rows["b"]["block_reason"], rows["b"]["postable_count"]) == (None, 2)
    else:
        rows = {who: _installment_row(home, plan, who) for who in "ab"}
        assert (rows["a"]["state"], rows["a"]["postable_count"]) == ("held", 0)
        assert (rows["b"]["state"], rows["b"]["postable_count"]) == ("on", 2)
    assert _occurrence_date(home, payment) is None
    after = _stored(home)
    _daily(home)
    _started(home, "b")
    assert _stored(home) == after

    _put_payment(home, payment, {"is_posted": True})
    _daily(home)

    assert _due_dates(home, plan) == [(account, AUG), (home["a_private"], SEP), (account, OCT)]
    assert _state(home, plan) == (3, 3, NOV, True)


@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
def test_a_review_that_waits_is_accepted_again(home, who):
    """The same request once more changes nothing and is no refusal."""
    plan, _ = _plan(home, "card", AUG)
    _hold(home, plan, SEP)
    first, sent = _review(home, plan, who)
    assert (first.status_code, [row["occurrence_date"] for row in first.json()["outcomes"]]) == (
        200, [AUG])
    after = _stored(home)
    again, _ = _review(home, plan, who, sent)
    assert (again.status_code, again.json()["replayed"]) == (200, True), again.text
    assert _stored(home) == after


def _app(home, plan, day, _, who="a", shown=1_000, **extra) -> tuple:
    r = _mark(home, plan, shown, str(uuid.uuid4()), who, day, **extra)
    if r.status_code < 300:
        assert r.headers["X-Occurrences-Skipped-Count"] == "0"
        return r.headers["X-Occurrence-Outcome"], r.json()["id"]
    return r


def _refusal(said) -> str:
    """The sentence a press was refused with."""
    if isinstance(said, str):
        return said
    assert said.status_code == 409, said
    return said.json()["detail"]


# --- AC4, AC5: what counts, and a payment that goes back --------------------------------------

@BOTH
@pytest.mark.parametrize("case", ["elsewhere", "on_both", "second_payment", "another_day",
                                  "not_shared"])
def test_a_date_counts_once(home, kind, case):
    if case == "not_shared":
        plan, account = _plan(home, kind, account=home["card" if kind == "card" else "peso"])
    else:
        plan, account = _plan(home, kind)
    if case == "second_payment":
        held = _hold(home, plan)
        assert _state(home, plan) == (6, 0, OCT, True)
        _created(_mark(home, plan, 1_000, second_payment=True))
        assert _state(home, plan) == (5, 1, NOV, True)
        _put_payment(home, held, {"is_posted": True})
        assert _state(home, plan) == (5, 1, NOV, True)
        return
    _hold(home, plan, posted=True)
    if case == "on_both":
        _hold(home, plan, account=account, posted=True)
    elif case == "another_day":
        _hold(home, plan, "2026-10-12", posted=True)
    counted = case in ("on_both", "not_shared")
    assert _state(home, plan) == (6, int(counted), OCT, True)
    _autopay(home, plan, kind)
    _daily(home)
    assert _state(home, plan) == (5, 1, NOV, True)


@BOTH
def test_a_payment_made_a_refund_elsewhere_counts_no_more(home, kind):
    plan, _ = _plan(home, kind)
    payment = _created(_mark(home, plan, 1_000))
    _put_payment(home, payment, {"account_id": home["a_private"]})
    assert _state(home, plan) == (5, 1, NOV, True)

    _put_payment(home, payment, {"transaction_type": "credit"})

    assert _state(home, plan) == (5, 0, NOV, True)


CHANGES = {
    # What the person does: the plan's (left, paid, next date) right after, before the schedule
    # passed October and after it.
    "deleted": ((6, 0, OCT), (5, 0, NOV)), "untied": ((6, 0, OCT), (5, 0, NOV)),
    "later": ((6, 0, OCT), (5, 1, NOV)), "unposted": ((6, 0, OCT), (5, 0, NOV)),
    "other_account": ((6, 0, OCT), (5, 1, NOV)), "own_account": ((6, 1, OCT), (5, 1, NOV))}


@BOTH
@pytest.mark.parametrize("passed", [False, True], ids=["before", "after"])
@pytest.mark.parametrize("change", CHANGES)
def test_a_payment_that_goes_back(home, kind, change, passed):
    plan, account = _plan(home, kind)
    payment = _hold(home, plan, posted=True)
    _autopay(home, plan, kind)
    if passed:
        _daily(home)
        assert _state(home, plan) == (5, 1, NOV, True)
    if change == "deleted":
        _delete(home, payment)
    elif change == "untied":
        _tie(home, payment, None)
    else:
        _put_payment(home, payment, {
            "later": {"transaction_date": f"{NOV}T00:00:00"}, "unposted": {"is_posted": False},
            "other_account": {"account_id": home["peso"]},
            "own_account": {"account_id": account}}[change])
    assert _state(home, plan) == (*CHANGES[change][passed], True)

    _daily(home)

    own = [row for row in _rows(home, plan) if row[0] != payment]
    if passed:
        assert (own, _state(home, plan)) == ([], (*CHANGES[change][True], True))
        if change == "later":  # November isn't paid by it
            _created(_mark(home, plan, 1_000, day=NOV))
            assert _state(home, plan) == (4, 2, DEC, True)
        elif change == "unposted":
            _put_payment(home, payment, {"is_posted": True})
            assert _state(home, plan) == (5, 1, NOV, True)
        elif change == "own_account":
            _put_payment(home, payment, {"account_id": home["a_private"]})
            assert _state(home, plan) == (5, 1, NOV, True)
    elif change == "unposted":  # autopay waits for it
        assert (own, _state(home, plan)) == ([], (6, 0, OCT, True))
    elif change in ("other_account", "own_account"):
        assert (own, _state(home, plan)) == ([], (5, 1, NOV, True))
    else:  # October is due again, and paid
        assert [row[1:] for row in own] == [(account, OCT, True)]
        assert _state(home, plan) == (5, 1, NOV, True)


# --- AC6, AC7: the last payment, and the card -------------------------------------------------

@BOTH
@pytest.mark.parametrize("who", ["job", "a", "b"], ids=["job", "maker", "editor"])
def test_the_last_payment_made_elsewhere(home, kind, who):
    plan, account = _plan(home, kind, left=1)
    payment = _hold(home, plan, posted=True)
    before, stored = _balance(home, account), _stored(home)
    if who == "b":
        _due_changed(home, _app(home, plan, OCT, None, "b"), plan, payment, [])
        _due_changed(home, _app(home, plan, OCT, None, "b", shown=None), plan, payment, [])
        assert _stored(home) == stored
        return
    if who == "job":
        _autopay(home, plan, kind)
        _daily(home)
    else:
        assert _app(home, plan, OCT, None, shown=None) == ("already_posted", payment)
    assert _state(home, plan) == (0, 1, OCT, False)
    assert _balance(home, account) == before
    _delete(home, payment)
    assert _state(home, plan) == (0, 0, OCT, False)


def _as_reconciler(home, card) -> dict:
    """What the reconcile tests' helpers read."""
    return {"client": home["client"], "db": home["db"], "me": home["a"], "card": card}


CLOSE = "2026-09-24"  # the statement that has September 5


# --- AC8: what others see ---------------------------------------------------------------------

VOLATILE = {"id", "entry_id", "source_id", "created_at", "updated_at"}
PAGES = ("budget-entries/", "budget-entries/upcoming-occurrences", "transactions/",
         "budget-entries/installment-plans", "dashboard/snapshot", "dashboard/due")


def _pages(home, who, plan) -> dict:
    found = {}
    for path in (f"budget-entries/{plan}", f"budget-entries/{plan}/occurrences", *PAGES):
        r = home["client"].get(f"{API}/{path}", headers=home[who]["headers"])
        assert r.status_code == 200, (path, r.text)
        found[path.replace(str(plan), "plan")] = r.json()
    return found


def _about(value, plan) -> list:
    """Every row of a page about the plan, without what tells it from another one."""
    if isinstance(value, dict):
        if plan in (value.get("entry_id"), value.get("source_id"),
                    value.get("id") if "end_mode" in value else None):
            return [{k: v for k, v in value.items() if k not in VOLATILE}]
        value = list(value.values())
    return [row for item in value for row in _about(item, plan)] if isinstance(value, list) else []


@BOTH
@pytest.mark.parametrize("who", ["b", "d"], ids=["editor", "admin"])
def test_others_see_the_count_and_no_payment(home, kind, who):
    plan, account = _plan(home, kind)
    if kind == "card":
        sw_share(home["db"], account, home["d"]["id"], "admin", home["a"]["id"])
    plain, _ = _plan(home, kind, account=account)
    payment = _debit(home["client"], home["a"], home["a_private"], OCT, f"{PRIVATE} payment",
                     amount=1_234.56, budget_entry_id=plan)
    for bill in (plan, plain):
        _autopay(home, bill, kind)

    def hidden(body):
        assert sw_leaks(body, {"transaction": [payment], "account": [home["a_private"]]},
                        [1_234.56], refs=SW_REFS) == []
        assert "planned" not in json.dumps(body) and "blocking" not in json.dumps(body)

    def look() -> dict:
        pages = _pages(home, who, plan)
        hidden(pages)
        return {name: _about(page, plan) for name, page in pages.items()}

    held, like = look(), {name: _about(page, plain)
                          for name, page in _pages(home, who, plain).items()}
    assert held == like and any(held.values())
    r = _app(home, plan, NOV, None, who)
    assert _refusal(r) == _refusal(_app(home, plain, NOV, None, who)) == OLDEST

    _put_payment(home, payment, {"is_posted": True})

    look()
    for shown in (1_000, None):
        r = _app(home, plan, OCT, None, who, shown=shown)
        assert r.status_code == 409 and r.json()["detail"]["code"] == "due_changed"
        hidden(r.json())
    hidden(_started(home, who))
    assert _state(home, plan) == (5, 1, NOV, True)
    look()
    seen = home["client"].get(f"{API}/budget-entries/{plan}", headers=home[who]["headers"]).json()
    assert (seen["max_occurrences"], seen["occurrences_paid"]) == (5, 1)


# --- AC9: plans from before -------------------------------------------------------------------

@BOTH
@pytest.mark.parametrize("later", [False, True], ids=["next_date", "later_date"])
@pytest.mark.parametrize("how", ["run", "press"])
def test_plans_from_before_with_a_posted_payment(home, kind, later, how):
    first = SEP if later else OCT
    plan, account = _plan(home, kind, first)
    _hold(home, plan, OCT, posted=True)
    if how == "run":
        _autopay(home, plan, kind)
        _daily(home)
    else:
        for day in ([SEP] if later else []) + [OCT]:
            _app(home, plan, day, None, shown=None)
    assert [row for row in _due_dates(home, plan) if row[0] == account] == (
        [(account, SEP)] if later else [])
    assert _state(home, plan) == ((4, 2) if later else (5, 1)) + (NOV, True)


@BOTH
@pytest.mark.parametrize("case", ["held", "own_and_elsewhere", "passed_by_hand", "passed_and_moved",
                                  "finished_and_moved"])
def test_plans_from_before(home, kind, case):
    plan, account = _plan(home, kind, NOV if case == "passed_by_hand" else OCT,
                          left=1 if case == "finished_and_moved" else 6)
    if case == "held":
        _hold(home, plan)
        _autopay(home, plan, kind)
        assert _reason(_daily(home), plan)[:2] == (0, "planned_payment")
        assert _state(home, plan) == (6, 0, OCT, True)
    elif case == "own_and_elsewhere":
        for on in (account, home["a_private"]):
            _hold(home, plan, account=on, posted=True)
        assert _app(home, plan, OCT, None, shown=None)[0] == "already_posted"
        assert (len(_rows(home, plan)), _state(home, plan)) == (2, (5, 1, NOV, True))
    elif case == "passed_by_hand":
        _hold(home, plan, posted=True)
        assert _state(home, plan) == (6, 0, NOV, True)
        _created(_mark(home, plan, 1_000, day=NOV))
        assert _state(home, plan) == (5, 1, DEC, True)
    else:
        payment = _created(_mark(home, plan, 1_000))
        _put_payment(home, payment, {"account_id": home["a_private"]})
        assert _state(home, plan) == (
            (0, 1, OCT, False) if case == "finished_and_moved" else (5, 1, NOV, True))


# --- AC10: at the same time, Undo and Retry ---------------------------------------------------

PAIRS = {  # Two requests at once, in the order they get the bill
    "two_runs": ("page", "job"), "press_and_run": (OCT, "job")}


@BOTH
@pytest.mark.parametrize("pair", PAIRS)
def test_a_plan_moves_on_once(home, in_order, kind, pair):
    """October is paid elsewhere. Each request has a session and a connection of its own, and
    the second waits for the first (``in_order``)."""
    plan, _ = _plan(home, kind)
    payment = _hold(home, plan, posted=True)
    _autopay(home, plan, kind)
    acts = {"page": lambda: _started(home, "a", "page_open"), "job": lambda: _daily(home),
            OCT: lambda: _app(home, plan, OCT, None, shown=None)}

    said = dict(zip(PAIRS[pair], in_order(*(acts[name] for name in PAIRS[pair]))))

    assert said.get(OCT, ("already_posted", payment)) == ("already_posted", payment)
    assert _state(home, plan) == (5, 1, NOV, True)
    assert [row[1:3] for row in _rows(home, plan)] == [(home["a_private"], OCT)]


@BOTH
def test_reconcile_gives_back_only_a_passed_date(home, kind):
    """September's payment is on another card of the maker's, whose statement doesn't list it.
    The plan is set back to September by hand, so September is still to pay."""
    plan, _ = _plan(home, kind, SEP)
    payment = _created(_mark(home, plan, 1_000, day=SEP))
    _put_payment(home, payment, {"account_id": home["card"]})
    world = _as_reconciler(home, home["card"])
    _row(world, SEP, 100)
    statement = _statement([_line(1, SEP, 100)], close=CLOSE)

    def reconcile() -> tuple:
        dry = _dry(world, statement)
        r = _post(world, statement, False, dry["fingerprint"])
        return r.status_code, " ".join(dry["notes"]), r.json()

    def form(day, count):
        _put(home["client"], home["a"], plan, {
            "next_occurrence": f"{day}T00:00:00", "max_occurrences": count})

    form(SEP, 6)
    assert _state(home, plan) == (6, 0, SEP, True)
    before = _stored(home)
    status, note, answer = reconcile()
    refused = (f"Row {payment} pays {SEP} of installment {plan}, which hasn't used a payment "
               "for that date: there is nothing to give back. Handle this row by hand and "
               "run the dry run again")
    assert (status, answer["detail"]["message"]) == (409, refused) and refused in note
    assert _stored(home) == before
    form(OCT, 5)
    assert _state(home, plan) == (5, 1, OCT, True)

    status, note, _ = reconcile()

    assert (status, "is given back" in note) == (200, True)
    assert _state(home, plan) == (6, 0, SEP, True)
    assert _rows(home, plan) == []


# --- AC11, AC12 -------------------------------------------------------------------------------

def test_plans_cost_a_fixed_number_of_reads(home):
    """One shared plan and ten. Each has used a payment for October, on another account."""
    client, a, card = home["client"], home["a"], _shared_card(home)
    plans = []

    def add():
        plan, _ = _plan(home, "card", account=card)
        payment = _created(_mark(home, plan, 1_000))
        _put_payment(home, payment, {"account_id": home["a_private"]})
        plans.append(plan)

    def read(path, row):
        with _statements() as seen:
            r = client.get(f"{API}/{path}", headers=a["headers"])
        assert r.status_code == 200, r.text
        assert row(r.json()) == {plan: (5, 1) for plan in plans}
        return len(seen)

    def both() -> tuple:
        return (read("budget-entries/", lambda body: {
                    e["id"]: (e["max_occurrences"], e["occurrences_paid"]) for e in body["items"]}),
                read("budget-entries/installment-plans", lambda body: {
                    e["entry_id"]: (e["payments_left"], e["payments_total"] - e["payments_left"])
                    for e in body["items"]}))

    add()
    both()
    few = both()
    for _ in range(9):
        add()
    assert both() == few


@pytest.mark.parametrize("posted", [True, False], ids=["paid", "held"])
def test_other_bills_keep_their_payment_rule(home, posted):
    """A plan that isn't shared, and a shared bill with an end date."""
    plan, _ = _plan(home, "cash", account=home["peso"])
    bill = _water(home, end_mode="on_date", end_date="2027-03-05T00:00:00")
    for entry in (plan, bill):
        _hold(home, entry, posted=posted)
        _autopay(home, entry, "cash")
    private = _balance(home, home["a_private"])
    assert (_state(home, plan), _state(home, bill)[1:]) == ((6, 1, OCT, True), (None, OCT, True))
    if posted:  # a press on the bill's paid date moves nothing
        assert _app(home, bill, OCT, None)[0] == "already_posted"
        assert _state(home, bill)[2] == OCT

    _daily(home)

    assert _state(home, plan) == (5, 1, NOV, True)
    assert _state(home, bill)[2] == (NOV if posted else OCT)
    assert (_balance(home, home["peso"]), _balance(home, home["joint"])) == (10_000, 10_000)
    # The plan's held payment counts on any account, so autopay posted it.
    assert private - _balance(home, home["a_private"]) == (0 if posted else 1_000)
    if not posted:  # a later date of the bill is recorded while an earlier one waits
        r = _mark(home, bill, 1_000, day=NOV)
        _created(r)
        assert (r.headers["X-Occurrences-Skipped"], _state(home, bill)[2]) == (OCT, DEC)
