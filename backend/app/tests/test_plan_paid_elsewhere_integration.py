"""A plan's date paid from another account uses up one of its payments (STU-1029).

A plan has a number of payments left: a cash bill with a last payment, or a card installment.
Water is 1,000 a month with 6 left, on a shared account or a shared card, and today is October
18. Its maker ties a payment on a private account to one of its dates. Autopay and every press
pass that date without paying again, and the plan says 5 left and 1 paid. While the payment is
only held, autopay waits for it. Skips without a database.
"""
import json
import re
import uuid

import pytest
from sqlalchemy import text

from app.tests import test_held_payment_integration as held_payment
from app.tests import test_materialize_undo_integration as undo
from app.tests import test_mcp_transport_integration as transport
from app.tests.conftest import API, PRIVATE, SW_REFS, sw_db_reachable, sw_leaks, sw_share
from app.tests.test_held_payment_integration import (
    ALREADY, DEC, NOV, OCT, RUNS, _created, _daily, _delete, _due_dates, _due_row, _hold,
    _mark, _occurrences, _payment, _put_payment, _reason, _started, _statements, _stored, _tie,
    _water)
from app.tests.test_mcp_read_tools_integration import call, token_for
from app.tests.test_paid_elsewhere_integration import (
    RECORDED, _balance, _due_changed, _press, _rows, _shared_card)
from app.tests.test_recurring_missed_integration import _debit, _put
from app.tests.test_settlement_autopay_integration import _flag
from app.tests.test_statement_reconcile_integration import _dry, _line, _post, _row, _statement

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

home = held_payment.home
in_order = undo.in_order
mcp_client = transport.mcp_client
mcp_on = transport.mcp_on

AUG, SEP, JAN = "2026-08-05", "2026-09-05", "2027-01-05"
OLDEST = "Record the oldest unrecorded month first"
OFF_SCHEDULE = "Not an occurrence of this schedule"
ONLY_CARDS = "Only a card expense can be recorded as charged"
REVIEW_CHANGED = "This installment changed since you opened the review; reopen it"
BOTH = pytest.mark.parametrize("kind", ["cash", "card"])


def _plan(home, kind, first=OCT, left=6, account=None, **extra) -> tuple:
    """``(Water with payments left, its account)``, shared unless ``account`` is given."""
    account = account or (_shared_card(home) if kind == "card" else home["joint"])
    return _water(home, first, account, end_mode="after_occurrences", max_occurrences=left,
                  **extra), account


def _autopay(home, plan, kind) -> None:
    _flag(home["db"], plan, reviewed=kind == "card")


def _autopay_is_on(home, plan) -> bool:
    home["db"].rollback()
    return home["db"].execute(text("SELECT auto_post_enabled FROM budget_entries WHERE id = :e"),
                              {"e": plan}).scalar_one()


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


def _opened(home, plan, who) -> dict:
    """The review ``who`` opens."""
    r = home["client"].get(f"{API}/budget-entries/{plan}/auto-post-review",
                           headers=home[who]["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _binding(review) -> dict:
    return {key: review[key] for key in ("entry_version", "review_token")}


def _review(home, plan, who, sent=None):
    """Accept the installment's review as it is, or the one ``sent`` before."""
    if sent is None:
        sent = _binding(_opened(home, plan, who))
    return _press(home, who, f"{plan}/auto-post-review", sent), sent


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
@pytest.mark.parametrize("payment", ["held", "posted"])
def test_a_review_sent_again(home, payment, who):
    """One that waits has a date left, so the same request once more is refused as changed, as
    is one with an old version or another person's. One that is finished is ``replayed``."""
    other = "b" if who == "a" else "a"
    plan, _ = _plan(home, "card", AUG)
    _hold(home, plan, SEP, posted=payment == "posted")
    first, sent = _review(home, plan, who)
    waits = payment == "held"
    assert (first.status_code, [row["occurrence_date"] for row in first.json()["outcomes"]]) == (
        200, [AUG] if waits else [AUG, SEP, OCT])
    after = _stored(home)
    if not waits:
        again, _ = _review(home, plan, who, sent)
        assert (again.status_code, again.json()["replayed"]) == (200, True), again.text
        assert _stored(home) == after
        return
    now = _binding(_opened(home, plan, who))
    for by, body in ((who, sent), (who, {**now, "entry_version": sent["entry_version"]}),
                     (who, {**now, "review_token": sent["review_token"]}), (other, now)):
        again, _ = _review(home, plan, by, body)
        assert (again.status_code, again.json()["detail"]) == (409, REVIEW_CHANGED), again.text
        assert _stored(home) == after
    # The review as it is now is accepted, records nothing and keeps waiting.
    again, _ = _review(home, plan, who)
    assert (again.status_code, again.json()["replayed"], again.json()["outcomes"]) == (
        200, False, []), again.text
    assert _state(home, plan) == (5, 1, SEP, True)


# --- AC3: a press -----------------------------------------------------------------------------

def _connector(home, plan, day, client) -> tuple:
    token = token_for(home["db"], home["a"], "read,write")
    _, result = call(client, token, "mark_bill_paid", {
        "request_id": str(uuid.uuid4()), "entry_id": plan, "occurrence_date": day})
    said = result["content"][0]["text"]
    if result["isError"]:
        return said
    said = json.loads(said)
    return said["outcome"], said["transaction"]["id"]


def _app(home, plan, day, _, who="a", shown=1_000, **extra) -> tuple:
    r = _mark(home, plan, shown, str(uuid.uuid4()), who, day, **extra)
    if r.status_code < 300:
        assert r.headers["X-Occurrences-Skipped-Count"] == "0"
        return r.headers["X-Occurrence-Outcome"], r.json()["id"]
    return r


PRESSES = {
    "maker_confirmed": _app, "connector": _connector,
    "maker_unconfirmed": lambda *args: _app(*args, shown=None),
    "editor_confirmed": lambda *args: _app(*args, who="b"),
    "editor_unconfirmed": lambda *args: _app(*args, who="b", shown=None)}


def _refusal(said) -> str:
    """The sentence a press was refused with."""
    if isinstance(said, str):
        return said
    assert said.status_code == 409, said
    return said.json()["detail"]


@BOTH
@pytest.mark.parametrize("october", ["unpaid", "held", "paid"])
@pytest.mark.parametrize("press", PRESSES)
def test_a_press_moves_a_plan_past_a_paid_date(home, mcp_client, mcp_on, press, october, kind):
    plan, account = _plan(home, kind)
    payment = None if october == "unpaid" else _hold(home, plan, posted=october == "paid")
    private, before, stored = _balance(home, home["a_private"]), _balance(home, account), None
    maker = not press.startswith("editor")

    def moved(amount):
        assert _balance(home, home["a_private"]) == private
        assert abs(_balance(home, account) - before) == amount

    # November first: refused in the same words unless October is paid.
    if october != "paid":
        stored = _stored(home)
        assert OLDEST in _refusal(PRESSES[press](home, plan, NOV, mcp_client))
        assert _stored(home) == stored
    else:
        other, _ = _plan(home, kind, account=account)
        paid = _hold(home, other, posted=True)
        outcome, recorded = PRESSES[press](home, other, NOV, mcp_client)
        assert (outcome, _state(home, other)) == ("created", (4, 2, DEC, True))
        assert [row[:3] for row in _rows(home, other)] == [
            (paid, home["a_private"], OCT), (recorded, account, NOV)]
        assert _occurrence_date(home, paid) == OCT
        private, before = _balance(home, home["a_private"]), _balance(home, account)

    stored = _stored(home)
    said = PRESSES[press](home, plan, OCT, mcp_client)
    if october == "paid" and maker:
        assert (said, _state(home, plan)) == (("already_posted", payment), (5, 1, NOV, True))
        assert _occurrence_date(home, payment) == OCT
        moved(0)
    elif october == "paid":
        _due_changed(home, said, plan, payment, [NOV])
        assert _stored(home) == stored
    elif october == "held" and maker:
        assert _refusal(said) == ALREADY
        assert _stored(home) == stored
    else:
        assert (said[0], _state(home, plan)) == ("created", (5, 1, NOV, True))
        moved(1_000)


@BOTH
@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
def test_a_press_moves_a_plan_past_two_paid_dates(home, kind, who):
    plan, account = _plan(home, kind)
    for day in (OCT, NOV):
        _hold(home, plan, day, posted=True)
    _created(_mark(home, plan, 1_000, who=who, day=DEC))
    assert _state(home, plan) == (3, 3, JAN, True)
    assert [row[1:3] for row in _rows(home, plan)] == [
        (home["a_private"], OCT), (home["a_private"], NOV), (account, DEC)]


def test_a_payment_is_locked_before_the_account(home):
    """October's payment gets its date in the press of November, so it is locked too, and all
    payments are locked before an account."""
    plan, _ = _plan(home, "cash")
    _hold(home, plan, posted=True)
    with _statements() as seen:
        _created(_mark(home, plan, 1_000, day=NOV))
    locked = [re.search(r"FROM (\w+)", said)[1] for said in seen
              if re.search(r"FOR (NO KEY )?UPDATE", said)]
    assert "transactions" in locked
    assert "accounts" not in locked[:locked.index("transactions")]


@BOTH
def test_a_payment_on_no_date_of_the_plan_moves_nothing(home, kind):
    plan, _ = _plan(home, kind)
    _hold(home, plan, posted=True)
    payment = _hold(home, plan, "2026-10-12", posted=True)
    before = _stored(home, keys=False)
    assert _app(home, plan, "2026-10-12", None) == ("already_posted", payment)
    assert _stored(home, keys=False) == before


@BOTH
def test_a_later_paid_date_moves_nothing_before_the_earlier_one(home, kind):
    """November is paid and October isn't: November is "Already recorded", and October stays."""
    plan, _ = _plan(home, kind)
    payment = _hold(home, plan, NOV, posted=True)
    before = _stored(home, keys=False)
    assert _app(home, plan, NOV, None) == ("already_posted", payment)
    assert _refusal(_app(home, plan, NOV, None, shown=None)) == OLDEST
    assert _stored(home, keys=False) == before


@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
@BOTH
def test_charged_on_a_plan_with_a_paid_date(home, kind, who):
    plan, account = _plan(home, kind)
    payment = _hold(home, plan, posted=True)
    before = _stored(home)

    def charged(day):
        return _mark(home, plan, key=str(uuid.uuid4()), who=who, day=day, is_posted=False)

    october, november = charged(OCT), None
    if kind == "card" and who == "b":
        _due_changed(home, october, plan, payment, [NOV])
    else:
        assert (october.status_code, october.json()["detail"]) == (
            (409, RECORDED) if kind == "card" else (400, ONLY_CARDS))
    assert _stored(home) == before
    november = charged(NOV)
    if kind == "cash":
        assert (november.status_code, november.json()["detail"]) == (400, ONLY_CARDS)
        assert _stored(home) == before
        return
    recorded = _created(november)
    assert _state(home, plan) == (4, 2, DEC, True)
    assert _rows(home, plan) == [(payment, home["a_private"], OCT, True),
                                 (recorded, account, NOV, False)]


@BOTH
@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
@pytest.mark.parametrize("october", ["unpaid", "held", "paid"])
def test_a_plan_lists_its_dates_up_to_the_first_unpaid(home, kind, who, october):
    plan, _ = _plan(home, kind)
    if october != "unpaid":
        _hold(home, plan, posted=october == "paid")
    listed = _occurrences(home, plan, who)
    assert {day: (row["skipped_before"], row["omitted_before"]) for day, row in listed.items()
            } == {OCT: (0, 0), **({NOV: (0, 0)} if october == "paid" else {})}
    if october == "paid":  # and on, past the days a list looks ahead
        _hold(home, plan, NOV, posted=True)
        _hold(home, plan, JAN, posted=True)
        assert list(_occurrences(home, plan, who)) == [OCT, NOV, DEC]


def test_a_plan_that_is_not_shared_moves_on_too(home):
    """The maker's Mark paid, confirmed as the app sends it, left such a plan where it was."""
    plan, _ = _plan(home, "cash", account=home["peso"])
    payment = _hold(home, plan, posted=True)
    assert _app(home, plan, OCT, None) == ("already_posted", payment)
    assert _state(home, plan) == (5, 1, NOV, True)
    assert _balance(home, home["peso"]) == 10_000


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
    "deleted": ((6, 0, OCT), (6, 0, OCT)), "untied": ((6, 0, OCT), (6, 0, OCT)),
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
        # October is due again (STU-1043), so autopay is off and doesn't pay it.
        assert _autopay_is_on(home, plan) is (change not in ("deleted", "untied"))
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
        assert _app(home, plan, OCT, None) == ("already_posted", payment)
    assert _state(home, plan) == (0, 1, OCT, False)
    assert _balance(home, account) == before
    _delete(home, payment)
    assert _state(home, plan) == (1, 0, OCT, True)


@BOTH
def test_a_paused_plan_has_not_passed_its_last_date(home, kind):
    plan, _ = _plan(home, kind, left=1)
    payment = _hold(home, plan, posted=True)
    _put(home["client"], home["a"], plan, {"is_active": False})
    before = _stored(home, keys=False)
    assert _app(home, plan, OCT, None) == ("already_posted", payment)
    assert _stored(home, keys=False) == before
    assert _state(home, plan) == (1, 0, OCT, False)


def _figures(home, card) -> tuple:
    """``(owed on the card, held for installments, available)``."""
    r = home["client"].get(f"{API}/cards/{card}/credit", headers=home["a"]["headers"])
    assert r.status_code == 200, r.text
    credit = r.json()["credit"]
    return tuple(float(value) for value in (credit["opening"]["balance_owed"],
                                            credit["opening"]["installment_hold"],
                                            credit["available_now"]))


def _as_reconciler(home, card) -> dict:
    """What the reconcile tests' helpers read."""
    return {"client": home["client"], "db": home["db"], "me": home["a"], "card": card}


CLOSE = "2026-09-24"  # the statement that has September 5


def _reconcile(home, card, who="a", close=CLOSE, day=SEP, fingerprint=None) -> tuple:
    """Reconcile a statement of ``card`` that lists one charge of 100 and none of the plan's:
    ``(status, the dry run's notes, answer, its fingerprint)``."""
    world = {**_as_reconciler(home, card), "me": home[who]}
    statement = _statement([_line(1, day, 100)], close=close)
    dry = _dry(world, statement)
    r = _post(world, statement, False, fingerprint or dry["fingerprint"])
    return r.status_code, " ".join(dry["notes"]), r.json(), dry["fingerprint"]


@pytest.mark.parametrize("shared", [True, False], ids=["shared", "not_shared"])
@pytest.mark.parametrize("paid_from", ["card", "bank"])
def test_the_card_of_a_month_paid_elsewhere(home, shared, paid_from):
    client, a = home["client"], home["a"]
    card = _shared_card(home) if shared else home["card"]
    r = client.put(f"{API}/accounts/{card}", json={"credit_limit": 50_000}, headers=a["headers"])
    assert r.status_code == 200, r.text
    plan, _ = _plan(home, "card", SEP, account=card, amount=1_500)
    if paid_from == "bank":
        _hold(home, plan, SEP, amount=1_500, posted=True)

    said = _app(home, plan, SEP, None, shown=1_500)

    def charges():
        r = client.get(f"{API}/cards/{card}/statements/{CLOSE}", headers=a["headers"])
        assert r.status_code in (200, 404), r.text  # no statement without a charge
        return [float(line["amount"]) for line in r.json().get("lines", [])]

    charged = paid_from == "card"
    assert said[0] == ("created" if charged else "already_posted")
    assert _figures(home, card) == ((1_500, 7_500, 41_000) if charged else (0, 7_500, 42_500))
    assert _state(home, plan) == (5, 1, OCT, True)
    assert charges() == ([1_500] if charged else [])

    # The bank's statement lists the month: a normal charge, tied to no plan.
    world = _as_reconciler(home, card)
    statement = _statement([_line(1, SEP, "1500.00", description="Water")], close=CLOSE)
    dry = _dry(world, statement)
    r = _post(world, statement, False, dry["fingerprint"])
    assert r.status_code == 200, r.text
    assert _figures(home, card) == (1_500, 7_500, 41_000)
    assert (charges(), _state(home, plan)) == ([1_500], (5, 1, OCT, True))


def _installment_rows(home, plan, who) -> list:
    """The installment's row on each page that says how its auto-post stands: Home's
    ``installment_auto_post``, its missed list, what is coming up and the plans."""
    def read(path):
        r = home["client"].get(f"{API}/{path}", headers=home[who]["headers"])
        assert r.status_code == 200, r.text
        return r.json()

    snapshot = read("dashboard/snapshot")
    row, = [row for row in snapshot["installment_auto_post"] if row["entry_id"] == plan]
    rows = [{**row, "auto_post": row["state"]}]
    for listed in (snapshot["missed"], read("budget-entries/upcoming-occurrences")["items"],
                   read("budget-entries/installment-plans")["items"]):
        rows += [row for row in listed if row["entry_id"] == plan][:1]
    return rows


@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
def test_an_installment_says_why_it_waits(home, who):
    plan, card = _plan(home, "card", SEP)
    _autopay(home, plan, "card")

    def said() -> list:
        rows = _installment_rows(home, plan, who)
        assert len(rows) == 4
        found, = {(row["auto_post"], row["block_reason"]) for row in rows}
        return found

    assert said() == ("on", None)
    payment = _hold(home, plan, SEP)
    assert said() == (("held", "planned_payment") if who == "a" else ("on", None))
    # A possible duplicate in the month before is what it waits for first, and has no reason.
    _put_payment(home, payment, {"transaction_date": f"{OCT}T00:00:00"})
    assert said() == (("held", "planned_payment") if who == "a" else ("on", None))
    charge = _debit(home["client"], home["a"], card, SEP, "Water", posted=True)
    assert said() == ("held", None)
    _delete(home, charge)
    _put_payment(home, payment, {"is_posted": True})
    assert said() == ("on", None)


REVIEWS = {  # what September's payment is: each month's reason, the number left, what is accepted
    "posted": ([None, "paid_elsewhere", None], 3, [AUG, SEP, OCT], (3, 3, NOV, True)),
    "held": ([None, "planned_payment", "stays_due"], 5, [AUG], (5, 1, SEP, True))}


@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
@pytest.mark.parametrize("payment", REVIEWS)
def test_the_review_of_a_month_paid_elsewhere(home, payment, who):
    """August, September and October are due, with a charge on the card near each. The maker is
    asked and told only about what the review records, and an editor sees any other plan's."""
    reasons, left, recorded, after = REVIEWS[payment]
    plan, card = _plan(home, "card", AUG)
    before = _opened(home, plan, who)
    for day in (AUG, SEP, OCT):
        _debit(home["client"], home["a"], card, day, "Water", posted=True)
    plain = _opened(home, plan, who)
    assert [row["occurrence_date"] for row in plain["candidates"]] == [AUG, SEP, OCT]
    _hold(home, plan, SEP, posted=payment == "posted")

    review = _opened(home, plan, who)

    if who == "b":
        assert review == plain
        assert before["remaining_after"] == plain["remaining_after"] == 3
        assert {row["not_recorded"] for row in review["missed"]} == {None}
    else:
        assert [(row["occurrence_date"], row["not_recorded"]) for row in review["missed"]] == list(
            zip((AUG, SEP, OCT), reasons))
        assert review["remaining_after"] == left
        assert [row["occurrence_date"] for row in review["candidates"]] == [
            day for day, reason in zip((AUG, SEP, OCT), reasons) if reason is None]
    assert review["past_cycles"] is True
    accepted, _ = _review(home, plan, who, _binding(review))
    assert (accepted.status_code, [row["occurrence_date"] for row in accepted.json()["outcomes"]],
            _state(home, plan)) == (200, recorded, after), accepted.text


def test_the_review_when_the_first_month_waits(home):
    """Nothing is recorded, so nothing is asked, no closed statement changes and 6 are left. A
    month paid after it is said to be paid."""
    plan, card = _plan(home, "card", AUG)
    _debit(home["client"], home["a"], card, AUG, "Water", posted=True)
    _hold(home, plan, AUG)
    _hold(home, plan, SEP, posted=True)
    review = _opened(home, plan, "a")
    assert [row["not_recorded"] for row in review["missed"]] == [
        "planned_payment", "paid_elsewhere", "stays_due"]
    assert (review["remaining_after"], review["candidates"], review["past_cycles"]) == (
        6, [], False)
    accepted, _ = _review(home, plan, "a", _binding(review))
    assert (accepted.status_code, accepted.json()["outcomes"]) == (200, []), accepted.text
    assert _state(home, plan) == (6, 0, AUG, True)


@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
@pytest.mark.parametrize("change", ["tied", "tied_posted", "posted", "untied", "deleted"])
def test_a_payment_that_changes_while_the_review_is_open(home, change, who):
    """The maker's review is refused, as changed. An editor's isn't: they are told of none."""
    plan, _ = _plan(home, "card", AUG)
    payment = None if change.startswith("tied") else _hold(home, plan, SEP)
    review = _opened(home, plan, who)
    if payment is None:
        _hold(home, plan, SEP, posted=change == "tied_posted")
    elif change == "deleted":
        _delete(home, payment)
    else:
        _put_payment(home, payment, {"is_posted": True} if change == "posted"
                     else {"budget_entry_id": None})
    before = _stored(home)
    r, _ = _review(home, plan, who, _binding(review))
    if who == "b":
        assert r.status_code == 200, r.text
        return
    assert (r.status_code, r.json()["detail"]) == (409, REVIEW_CHANGED)
    assert _stored(home) == before


def _unposted(home, card, who) -> list:
    """The months ``(left out of the statements, of those that Post now records)``: the card's
    total, each statement's and Home's."""
    r = home["client"].get(f"{API}/cards/{card}/credit", headers=home[who]["headers"])
    snapshot = home["client"].get(f"{API}/dashboard/snapshot", headers=home[who]["headers"])
    assert (r.status_code, snapshot.status_code) == (200, 200), r.text
    detail = r.json()
    due, = [row for row in snapshot.json()["card_statements_due"] if row["account_id"] == card]
    return [tuple(detail["unposted"][key] for key in ("count", "postable")), *(
        (row["unposted_installments"], row["unposted_postable"])
        for row in (*detail["statements"], due))]


@pytest.mark.parametrize("who", ["a", "d"], ids=["maker", "admin"])
def test_a_card_counts_the_months_post_now_records(home, who):
    """July, August and September are due on closed statements, and a held payment stands for
    August: the maker's Post now records July only. Nobody else is told that it stops there."""
    card = _shared_card(home)
    sw_share(home["db"], card, home["d"]["id"], "admin", home["a"]["id"])
    _debit(home["client"], home["a"], card, "2026-06-30", "Groceries", posted=True, amount=300)
    plan, _ = _plan(home, "card", "2026-07-05", account=card)
    _autopay(home, plan, "card")
    before = _unposted(home, card, who)
    assert before == [(3, 3), (1, 1), (2, 2), (3, 3), (3, 3)]

    payment = _hold(home, plan, AUG)
    told = [(3, 1), (1, 1), (2, 1), (3, 1), (3, 1)] if who == "a" else before
    assert _unposted(home, card, who) == told
    _put_payment(home, payment, {"is_posted": True})
    assert _unposted(home, card, who) == before
    _put_payment(home, payment, {"is_posted": False})
    assert _reason(_started(home, "a"), plan)[:2] == (1, "planned_payment")
    assert _state(home, plan) == (5, 1, AUG, True)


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
    hidden(r.json())
    for trigger in ("page_open", "button"):
        said = _started(home, who, trigger)
        hidden(said)
        assert "duplicate" not in json.dumps(said)
        assert _reason(said, plan)[:2] == (0, None)
        assert _state(home, plan) == (6, 0, OCT, True)
    assert _state(home, plain) == (5, 1, NOV, True)
    look()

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
            _app(home, plan, day, None)
    assert [row for row in _due_dates(home, plan) if row[0] == account] == (
        [(account, SEP)] if later else [])
    assert _state(home, plan) == ((4, 2) if later else (5, 1)) + (NOV, True)


@BOTH
@pytest.mark.parametrize("case", ["held", "own_and_elsewhere", "two_counted", "passed_by_hand",
                                  "passed_and_moved", "finished_and_moved"])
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
        assert _app(home, plan, OCT, None)[0] == "already_posted"
        assert (len(_rows(home, plan)), _state(home, plan)) == (2, (5, 1, NOV, True))
    elif case == "two_counted":
        for on in (account, account, home["a_private"]):
            _hold(home, plan, account=on, posted=True)
        assert _app(home, plan, OCT, None)[0] == "already_posted"
        assert (len(_rows(home, plan)), _state(home, plan)) == (3, (5, 2, NOV, True))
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
    "two_runs": ("page", "job"), "run_and_press": ("job", OCT), "press_and_run": (OCT, "job"),
    "october_and_november": (OCT, NOV), "november_and_october": (NOV, OCT)}


@BOTH
@pytest.mark.parametrize("pair", PAIRS)
def test_a_plan_moves_on_once(home, in_order, kind, pair):
    """October is paid elsewhere. Each request has a session and a connection of its own, and
    the second waits for the first (``in_order``)."""
    plan, account = _plan(home, kind)
    payment = _hold(home, plan, posted=True)
    _autopay(home, plan, kind)
    acts = {"page": lambda: _started(home, "a", "page_open"), "job": lambda: _daily(home),
            OCT: lambda: _app(home, plan, OCT, None), NOV: lambda: _app(home, plan, NOV, None)}

    said = dict(zip(PAIRS[pair], in_order(*(acts[name] for name in PAIRS[pair]))))

    if OCT in said:
        assert said[OCT] == ("already_posted", payment)
    both = NOV in said
    assert not both or said[NOV][0] == "created"
    assert _state(home, plan) == ((4, 2, DEC, True) if both else (5, 1, NOV, True))
    assert [row[1:3] for row in _rows(home, plan)] == [
        (home["a_private"], OCT), *([(account, NOV)] if both else [])]


def _undo(home, plan, key, who="a"):
    return _press(home, who, f"{plan}/materialize/undo", {"payment_key": key}, str(uuid.uuid4()))


def _said(r) -> tuple:
    return r.status_code, None if r.status_code == 200 else r.json()


@BOTH
@pytest.mark.parametrize("who", ["a", "b"], ids=["maker", "editor"])
def test_undo_and_retry_of_a_press_that_passed_a_date(home, kind, who):
    plan, account = _plan(home, kind)
    payment = _hold(home, plan, posted=True)
    before, key = _balance(home, account), str(uuid.uuid4())
    first = _mark(home, plan, 1_000, key, who, NOV)
    after, recorded = _stored(home), _created(first)
    again = _mark(home, plan, 1_000, key, who, NOV)
    assert (again.status_code, again.content) == (201, first.content)
    assert _stored(home) == after and _state(home, plan) == (4, 2, DEC, True)

    assert _said(_undo(home, plan, key, who)) == (200, None)

    assert _state(home, plan) == (6, 0, OCT, True)
    assert [row[0] for row in _rows(home, plan)] == [payment] != [recorded]
    assert _balance(home, account) == before
    kept = _stored(home)["transactions"]  # October's payment, which has its date
    _autopay(home, plan, kind)
    _daily(home)
    assert _state(home, plan) == (5, 1, NOV, True) and _balance(home, account) == before
    assert _stored(home)["transactions"] == kept

    # October's payment deleted since the press: the bill changed.
    key = str(uuid.uuid4())
    _created(_mark(home, plan, 1_000, key, who, NOV))
    _delete(home, payment)
    assert _said(_undo(home, plan, key, who)) == undo.CHANGED
    assert _state(home, plan) == (4, 1, DEC, True)


@BOTH
@pytest.mark.parametrize("dated", [True, False], ids=["with_a_date", "without"])
def test_undo_and_retry_of_a_press_that_only_moved_on(home, kind, dated):
    plan, _ = _plan(home, kind, SEP)
    older, key = str(uuid.uuid4()), str(uuid.uuid4())
    payment = _hold(home, plan, posted=True)
    _created(_mark(home, plan, 1_000, older, day=SEP))

    def press(sent):
        if dated:
            return _mark(home, plan, None, sent)
        return _press(home, "a", f"{plan}/materialize", {}, sent)

    first = press(key)
    assert (first.status_code, first.json()["id"], _state(home, plan)) == (
        200, payment, (4, 2, NOV, True))
    after = _stored(home)
    assert press(key).content == first.content
    assert _said(_undo(home, plan, key)) == undo.NOTHING
    assert _said(_undo(home, plan, older)) == undo.CHANGED
    # October again, as a new press.
    assert _said(_mark(home, plan)) == (422, {"detail": OFF_SCHEDULE})
    assert _app(home, plan, OCT, None)[1] == payment
    _due_changed(home, _app(home, plan, OCT, None, "b"), plan, payment, [NOV])
    assert {**_stored(home), "idempotency_keys": None} == {**after, "idempotency_keys": None}


@BOTH
def test_a_refused_press_is_checked_again(home, kind):
    plan, _ = _plan(home, kind)
    payment, key = _hold(home, plan), str(uuid.uuid4())
    assert _said(_mark(home, plan, 1_000, key, day=NOV)) == (409, {"detail": OLDEST})
    _put_payment(home, payment, {"is_posted": True})
    _created(_mark(home, plan, 1_000, key, day=NOV))
    assert _state(home, plan) == (4, 2, DEC, True)


@BOTH
@pytest.mark.parametrize("left", [1, 2])
def test_undo_opens_a_finished_plan_again(home, kind, left):
    """Its last payment is a smaller one, on the date that is then its last."""
    plan, _ = _plan(home, kind, left=left, final_amount=700)
    if left == 2:
        _hold(home, plan, posted=True)
    day, key = (NOV if left == 2 else OCT), str(uuid.uuid4())
    recorded = _created(_mark(home, plan, 700, key, day=day))
    assert _payment(home, recorded)[1] == 700
    assert _state(home, plan) == (0, left, day, False)
    assert _said(_undo(home, plan, key)) == (200, None)
    assert _state(home, plan) == (left, 0, OCT, True)


@BOTH
@pytest.mark.parametrize("case", ["set_back_by_hand", "undone", "last_payment"])
def test_reconcile_gives_back_only_a_passed_date(home, kind, case):
    """September's payment is on another card of the maker's, whose statement doesn't list it."""
    left = 1 if case == "last_payment" else 6
    plan, _ = _plan(home, kind, SEP, left)
    if case == "set_back_by_hand":
        payment = _created(_mark(home, plan, 1_000, day=SEP))
        _put_payment(home, payment, {"account_id": home["card"]})
    else:
        payment = _hold(home, plan, SEP, home["card"], posted=True)
    _row(_as_reconciler(home, home["card"]), SEP, 100)

    def form(day, count):
        _put(home["client"], home["a"], plan, {
            "next_occurrence": f"{day}T00:00:00", "max_occurrences": count})

    if case != "last_payment":
        if case == "undone":
            key = str(uuid.uuid4())
            _created(_mark(home, plan, 1_000, key, day=OCT))
            assert _said(_undo(home, plan, key)) == (200, None)
        else:
            form(SEP, 6)
        assert _state(home, plan) == (6, 0, SEP, True)
        before = _stored(home)
        status, note, answer, _ = _reconcile(home, home["card"])
        refused = (f"Row {payment} pays {SEP} of installment {plan}, which hasn't used a payment "
                   "for that date: there is nothing to give back. Handle this row by hand and "
                   "run the dry run again")
        assert (status, answer["detail"]["message"]) == (409, refused) and refused in note
        assert _stored(home) == before
    if case == "set_back_by_hand":
        form(OCT, 5)
    else:
        assert _app(home, plan, SEP, None) == ("already_posted", payment)
    assert _state(home, plan) == ((0, 1, SEP, False) if left == 1 else (5, 1, OCT, True))

    status, note, *_ = _reconcile(home, home["card"])

    assert (status, "is given back" in note) == (200, True)
    assert _state(home, plan) == (left, 0, SEP, True)
    assert _rows(home, plan) == []


@BOTH
@pytest.mark.parametrize("change", ["deleted", "untied", "finished", "edited"])
def test_reconcile_gives_back_only_the_last_date_used(home, kind, change):
    """August and September used two payments, and September's is gone, or the form moves the
    plan's next date on: giving August back would make the plan use September's payment twice.
    A payment that went before STU-1043 left its plan like this, moved on."""
    finished, edited = change == "finished", change == "edited"
    plan, _ = _plan(home, kind, AUG, 2 if finished else 6)
    august = _hold(home, plan, AUG, home["card"], posted=True)
    if edited:
        _app(home, plan, AUG, None)
        _put(home["client"], home["a"], plan, {"next_occurrence": f"{OCT}T00:00:00"})
    else:
        september = _created(_mark(home, plan, 1_000, day=SEP))
        home["db"].execute(text(
            "UPDATE transactions SET budget_entry_id = NULL, occurrence_date = NULL WHERE id = :t"
            if change == "untied" else "DELETE FROM transactions WHERE id = :t"),
            {"t": september})
        home["db"].commit()
    # The form counts the date it leaves out as paid.
    assert _state(home, plan) == (
        (0, 1, SEP, False) if finished else (4, 2 if edited else 1, OCT, True))
    _row(_as_reconciler(home, home["card"]), AUG, 100)
    before = _stored(home)
    status, note, answer, _ = _reconcile(home, home["card"], close="2026-08-24", day=AUG)
    refused = (f"Row {august} pays {AUG} of installment {plan}, which isn't the date directly "
               "before its next one: giving it back would use another payment twice. Handle "
               "this row by hand and run the dry run again")
    assert (status, answer["detail"]["message"]) == (409, refused) and refused in note
    assert _stored(home) == before


@BOTH
@pytest.mark.parametrize("left", [2, 6])
def test_reconcile_gives_back_the_date_before_a_deleted_payment(home, kind, left):
    """Deleting September's payment puts the plan back on September (STU-1043), so August is
    the last date used and the reconcile gives it back too."""
    plan, _ = _plan(home, kind, AUG, left)
    _hold(home, plan, AUG, home["card"], posted=True)
    september = _created(_mark(home, plan, 1_000, day=SEP))
    assert _state(home, plan) == ((0, 2, SEP, False) if left == 2 else (4, 2, OCT, True))
    _delete(home, september)
    assert _state(home, plan) == (left - 1, 1, SEP, True)
    _row(_as_reconciler(home, home["card"]), AUG, 100)

    status, note, *_ = _reconcile(home, home["card"], close="2026-08-24", day=AUG)

    assert (status, "is given back" in note) == (200, True)
    assert _state(home, plan) == (left, 0, AUG, True)
    assert _rows(home, plan) == []
    for paid, day in enumerate((AUG, SEP), start=1):  # each date takes one payment again
        _created(_mark(home, plan, 1_000, day=day))
        assert _state(home, plan)[:2] == (left - paid, paid)
    assert _state(home, plan)[2:] == ((SEP, False) if left == 2 else (OCT, True))


@BOTH
@pytest.mark.parametrize("left", [1, 6])
@pytest.mark.parametrize("tied", ["by_hand", "mark_paid"])
def test_giving_a_payment_back_needs_edit_rights_on_its_plan(home, kind, tied, left):
    """An admin of the card a payment is on, who can't see its plan, can't rewind it, and is
    told nothing about it."""
    db, d = home["db"], home["d"]
    card = _shared_card(home)
    sw_share(db, card, d["id"], "admin", home["a"]["id"])
    own = home["card"] if kind == "card" else home["a_private"]
    plan, _ = _plan(home, kind, SEP, left, own)
    if tied == "mark_paid":
        payment = _created(_mark(home, plan, 1_000, day=SEP))
        _put_payment(home, payment, {"account_id": card})
    else:
        payment = _hold(home, plan, SEP, card, posted=True)
        _app(home, plan, SEP, None)
    _row(_as_reconciler(home, card), SEP, 100)
    if left == 6:
        _autopay(home, plan, kind)
    state = (0, 1, SEP, False) if left == 1 else (5, 1, OCT, True)
    assert _state(home, plan) == state
    before = _stored(home)

    status, note, answer, printed = _reconcile(home, card, "d")

    refused = (f"Row {payment} is linked to a recurring entry that you can't edit: handle this "
               "row by hand and run the dry run again")
    assert (status, answer["detail"]) == (409, {"message": refused, "row_id": payment})
    assert note == f"row {payment}: unposting it is refused: {refused}"
    assert _stored(home) == before

    # As an editor of the plan's account they may, until that ends: also between the dry run
    # and the apply.
    sw_share(db, own, d["id"], "editor", home["a"]["id"])
    world = {**_as_reconciler(home, card), "me": d}
    allowed = _dry(world, _statement([_line(1, SEP, 100)], close=CLOSE))
    assert allowed["fingerprint"] != printed and "is given back" in allowed["notes"][0]
    db.execute(text("DELETE FROM account_shares WHERE account_id = :a AND user_id = :u"),
               {"a": own, "u": d["id"]})
    db.commit()
    status, _, answer, _ = _reconcile(home, card, "d", fingerprint=allowed["fingerprint"])
    assert (status, "changed since the dry run" in answer["detail"]["message"]) == (409, True)
    assert (_state(home, plan), _rows(home, plan)[0][0]) == (state, payment)

    status, note, *_ = _reconcile(home, card)
    assert (status, "is given back" in note) == (200, True)
    assert _state(home, plan) == (left, 0, SEP, True)


@pytest.mark.parametrize("case", ["never_used", "not_latest", "not_passed"])
def test_a_reconcile_names_no_plan_its_caller_cant_see(home, case):
    """Whatever would stop the plan's maker, someone who can't edit it reads only that."""
    card = _shared_card(home)
    sw_share(home["db"], card, home["d"]["id"], "admin", home["a"]["id"])
    plan, _ = _plan(home, "cash", SEP, account=home["a_private"])
    payment = _hold(home, plan, SEP, card, posted=True)
    if case != "never_used":
        _app(home, plan, SEP, None)
    if case == "not_latest":
        _hold(home, plan, OCT, posted=True)
    elif case == "not_passed":
        _put(home["client"], home["a"], plan, {"next_occurrence": f"{SEP}T00:00:00",
                                               "max_occurrences": 6})
    _row(_as_reconciler(home, card), SEP, 100)
    before = _stored(home)
    seen = {}
    for who in "ad":
        status, note, answer, _ = _reconcile(home, card, who)
        assert status == 409 and answer["detail"]["message"] in note
        seen[who] = answer["detail"]["message"]
    assert f"installment {plan}" in seen["a"]
    assert seen["d"] == (f"Row {payment} is linked to a recurring entry that you can't edit: "
                         "handle this row by hand and run the dry run again")
    assert _stored(home) == before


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
