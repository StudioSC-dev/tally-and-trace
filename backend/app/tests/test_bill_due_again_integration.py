"""A deleted or unlinked payment gives its bill the date back (STU-1043).

Owner, admin and editor share "Joint account". "Water" is a monthly bill of 1,000 on it, due
2026-11-05 unless a test says otherwise. Mark paid moves it to December and uses up one of a
plan's payments. ``DELETE /transactions/{id}`` and a ``PUT`` that takes the payment off the
bill put both back, when that date is the last one the bill used and nothing else pays it.
Otherwise the bill stays as it is, to the byte. Skips without a database.
"""
import uuid
from datetime import datetime

import pytest
from sqlalchemy import text

from app.core.database import engine
from app.tests.conftest import API, PRIVATE, sw_db_reachable
from app.tests.test_materialize_undo_integration import (
    _bill, _due, _owed_dates, _paid, _pay, _role, _stored)
from app.tests.test_paid_elsewhere_integration import (
    _autopay_on, _balance, _next, _press, _rows, _shared_card)
from app.tests.test_recurring_missed_integration import REF, _debit, _entry, _put, pin_clock
from app.tests.test_transaction_stale_copy_integration import _race

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

OCT, NOV, DEC, JAN = "2026-10-05", "2026-11-05", "2026-12-05", "2027-01-05"
DELETED = {"message": "Transaction deleted successfully"}


@pytest.fixture
def home(sw, sw_client, sw_db, monkeypatch):
    """The shared household, on 2026-10-18 in Manila."""
    pin_clock(monkeypatch, REF)
    return {**sw, "client": sw_client, "db": sw_db}


def _today(monkeypatch, day: str) -> None:
    """10:00 in Manila on ``day``."""
    pin_clock(monkeypatch, datetime.fromisoformat(f"{day}T02:00:00"))


def _water(home, day=NOV, account=None, name="Water", who="a", **extra) -> int:
    return _entry(home["client"], home[who], account or home["joint"], day, name, **extra)


def _plan(left) -> dict:
    return {"end_mode": "after_occurrences", "max_occurrences": left}


def _until(day) -> dict:
    return {"end_mode": "on_date", "end_date": f"{day}T00:00:00"}


def _send(home, method, payment, who="a", body=None, key=None, **params):
    headers = dict(home[who]["headers"], **({"Idempotency-Key": key} if key else {}))
    return home["client"].request(method, f"{API}/transactions/{payment}", headers=headers,
                                  params=params, json=body)


def _deleted(home, payment, who="a") -> dict:
    """What the reply to the delete says on top of "deleted"."""
    r = _send(home, "DELETE", payment, who)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body.pop("message") == DELETED["message"]
    return body


def _edited(home, payment, who="a", **body) -> dict:
    r = _send(home, "PUT", payment, who, body)
    assert r.status_code == 200, r.text
    return r.json()


def _unlinked(home, payment, who="a") -> dict:
    """The same for the edit that takes the link off: its reply is the row as it reads now."""
    body = _edited(home, payment, who, budget_entry_id=None)
    said = {"bill_due_again": body.pop("bill_due_again")} if "bill_due_again" in body else {}
    r = _send(home, "GET", payment, who)
    assert (r.status_code, r.json()) == (200, body), r.text
    assert body["budget_entry_id"] is None
    return said


def _again(entry_id, day, autopay_off=False) -> dict:
    return {"bill_due_again": {"entry_id": entry_id, "due_date": day, "autopay_off": autopay_off}}


def _whole(home, entry_id) -> dict:
    """The bill's whole row, ``updated_at`` included."""
    home["db"].rollback()
    return dict(home["db"].execute(text("SELECT * FROM budget_entries WHERE id = :e"),
                                   {"e": entry_id}).mappings().one())


def _get(home, entry_id, who="a") -> dict:
    r = home["client"].get(f"{API}/budget-entries/{entry_id}", headers=home[who]["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _n_of_m(home, entry_id) -> tuple:
    entry = _get(home, entry_id)
    return entry["occurrences_paid"], entry["occurrences_paid"] + entry["max_occurrences"]


def _occurrence(home, payment):
    home["db"].rollback()
    return home["db"].execute(text("SELECT occurrence_date::date::text FROM transactions "
                                   "WHERE id = :t"), {"t": payment}).scalar_one()


def _first_due(home, entry_id) -> str:
    """The bill's first unpaid date in the due list: a missed one, else the next."""
    missed = [m["oldest_unlinked"] for m in _due(home, "a")["missed"] if m["entry_id"] == entry_id]
    return (missed + _owed_dates(home, entry_id))[0]


DELETE_OR_UNLINK = pytest.mark.parametrize("take_off", [_deleted, _unlinked],
                                           ids=["delete", "unlink"])


# --- AC1 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("how", ["on_time", "late", "elsewhere", "held"])
@pytest.mark.parametrize("bill", ["cash", "card"])
def test_delete_gives_the_bill_its_date_back(home, monkeypatch, bill, how):
    account = _shared_card(home) if bill == "card" else home["joint"]
    water = _water(home, account=account)
    _today(monkeypatch, "2026-11-10" if how == "late" else NOV)
    paid_from = home["a_private"] if how == "elsewhere" else account
    sent = {"late": {"transaction_date": "2026-11-09T00:00:00"},
            "elsewhere": {"account_id": paid_from},
            "held": {"is_posted": bill == "cash"}}.get(how, {})

    def look():
        return (_bill(home, water), _rows(home, water), _balance(home, account),
                _balance(home, paid_from), _due(home, "a"), _due(home, "b"))

    before = look()
    assert before[:2] == ((NOV, None, True), [])
    if bill == "cash":
        assert _first_due(home, water) == NOV

    for _ in range(2):  # the second time round, it was marked paid once more
        _, payment = _paid(home, "a", water, day=NOV, **sent)
        if how == "held" and bill == "cash":  # only a card's can be recorded held
            _edited(home, payment, is_posted=False)

        paid = look()
        assert paid[0] == (DEC, None, True)
        assert [row[2:] for row in paid[1]] == [(NOV, how != "held")]
        assert paid[3] == before[3] - (0 if how == "held" else 1_000)
        if bill == "cash" and how != "held":
            assert _first_due(home, water) == DEC

        assert _deleted(home, payment) == _again(water, NOV)
        assert look() == before


def test_an_editor_gives_the_date_back_too(home, monkeypatch):
    water = _water(home)
    _today(monkeypatch, NOV)
    _, payment = _paid(home, "a", water, day=NOV)
    assert _deleted(home, payment, "b") == _again(water, NOV)
    assert _bill(home, water) == (NOV, None, True)


def test_a_moved_date_is_said_as_the_lists_show_it(home, monkeypatch):
    """Water's November date was moved to the 8th, and stays there."""
    water = _water(home)
    r = home["client"].put(f"{API}/budget-entries/{water}/occurrences/{NOV}/date",
                           json={"effective_date": "2026-11-08"}, headers=home["a"]["headers"])
    assert r.status_code == 200, r.text
    _today(monkeypatch, "2026-11-08")
    before = _due(home, "a")
    _, payment = _paid(home, "a", water, day=NOV, due="2026-11-08")
    assert _deleted(home, payment) == _again(water, "2026-11-08")
    assert _bill(home, water) == (NOV, None, True)
    assert _due(home, "a") == before


# --- AC2 ---------------------------------------------------------------------------------------

def test_taking_the_link_off_gives_the_date_back(home, monkeypatch):
    water, power = _water(home), _water(home, name="Power", day="2026-11-20")
    _today(monkeypatch, NOV)
    due = _owed_dates(home, water)
    _, payment = _paid(home, "a", water, day=NOV)
    balance = _balance(home, home["joint"])
    paid, other = _whole(home, water), _whole(home, power)

    # The same bill, or none sent: no schedule changes.
    for body in ({"budget_entry_id": water}, {"description": "Water, November"},
                 {"budget_entry_id": water, "amount": 1_000}):
        assert "bill_due_again" not in _edited(home, payment, **body)
        assert (_whole(home, water), _whole(home, power)) == (paid, other)

    assert _unlinked(home, payment) == _again(water, NOV)
    assert _bill(home, water) == (NOV, None, True)
    assert _owed_dates(home, water) == due and due[0] == NOV
    assert (_rows(home, water), _balance(home, home["joint"])) == ([], balance)

    # Paid once more, and that payment is put on another bill.
    _, payment = _paid(home, "a", water, day=NOV)
    balance = _balance(home, home["joint"])
    reply = _edited(home, payment, budget_entry_id=power)
    assert reply["bill_due_again"] == _again(water, NOV)["bill_due_again"]
    assert reply["budget_entry_id"] == power
    assert (_bill(home, water), _whole(home, power)) == ((NOV, None, True), other)
    assert ([row[0] for row in _rows(home, power)], _balance(home, home["joint"])) == (
        [payment], balance)


# --- AC3 ---------------------------------------------------------------------------------------

@DELETE_OR_UNLINK
@pytest.mark.parametrize("plan", ["cash", "card"])
def test_a_plan_gets_its_payment_back(home, monkeypatch, plan, take_off):
    account = _shared_card(home) if plan == "card" else home["joint"]
    tablet = _water(home, account=account, name="Tablet", day=OCT, occurrences_paid_offset=3,
                    **_plan(2))
    assert _get(home, tablet)["kind"] == ("installment" if plan == "card" else "cash")
    _today(monkeypatch, NOV)
    _paid(home, "a", tablet, day=OCT)
    assert (_bill(home, tablet), _n_of_m(home, tablet)) == ((NOV, 1, True), (4, 5))
    _, last = _paid(home, "a", tablet, day=NOV)
    assert (_bill(home, tablet), _n_of_m(home, tablet)) == ((NOV, 0, False), (5, 5))

    # After the last payment of all: active again, with one left.
    assert take_off(home, last) == _again(tablet, NOV)
    assert (_bill(home, tablet), _n_of_m(home, tablet)) == ((NOV, 1, True), (4, 5))

    # And one from the middle, while it is the latest.
    october = _rows(home, tablet)[0][0]
    assert take_off(home, october) == _again(tablet, OCT)
    assert (_bill(home, tablet), _n_of_m(home, tablet)) == ((OCT, 2, True), (3, 5))


@DELETE_OR_UNLINK
def test_a_plan_gets_its_payment_back_and_forgets_its_archive(home, monkeypatch, take_off):
    tablet = _water(home, account=_shared_card(home), name="Tablet", **_plan(1))
    _today(monkeypatch, NOV)
    _, last = _paid(home, "a", tablet, day=NOV)
    r = _press(home, "a", f"{tablet}/archive")
    assert (r.status_code, r.json()["archived"]) == (200, True), r.text

    # A new card installment starts with autopay on.
    assert take_off(home, last) == _again(tablet, NOV, autopay_off=True)
    entry = _get(home, tablet)
    assert (entry["archived"], entry["archive_state"]) == (False, None)

    # Paid off again, it is archived by the usual rule: once the month is over.
    _paid(home, "a", tablet, day=NOV)
    entry = _get(home, tablet)
    assert (entry["archived"], entry["archive_state"]) == (False, None)
    _today(monkeypatch, "2026-12-01")
    entry = _get(home, tablet)
    assert (entry["archived"], entry["archive_state"]) == (True, None)


# --- AC4 ---------------------------------------------------------------------------------------

@DELETE_OR_UNLINK
def test_ended_is_active_again_and_paused_stays_paused(home, monkeypatch, take_off):
    _today(monkeypatch, NOV)

    # Ended by its last date before the end date.
    ended = _water(home, name="Ended", **_until("2026-11-20"))
    _, payment = _paid(home, "a", ended, day=NOV)
    assert _bill(home, ended) == (NOV, None, False)
    assert take_off(home, payment) == _again(ended, NOV)
    assert _bill(home, ended) == (NOV, None, True)
    assert _owed_dates(home, ended) == [NOV]

    # Open-ended, or a plan with payments left, and paused after the payment.
    for name, extra in (("Paused", {}), ("Paused plan", _plan(3))):
        paused = _water(home, name=name, **extra)
        left = extra.get("max_occurrences")
        _, payment = _paid(home, "a", paused, day=NOV)
        _put(home["client"], home["a"], paused, {"is_active": False})
        assert take_off(home, payment) == _again(paused, NOV)
        assert _bill(home, paused) == (NOV, left, False)

    # The last date recorded without moving on, then paused: it looks ended.
    looks_ended = _water(home, name="Looks ended", **_until("2026-11-20"))
    _, payment = _paid(home, "a", looks_ended, day=NOV, advance=False)
    assert _bill(home, looks_ended) == (NOV, None, True)
    _put(home["client"], home["a"], looks_ended, {"is_active": False})
    assert take_off(home, payment) == _again(looks_ended, NOV)
    assert _bill(home, looks_ended) == (NOV, None, True)

    # Ends on Nov 5, paused with that date unpaid: it looks as if it had used it, so October's
    # payment doesn't bring October back.
    unpaid = _water(home, name="Last one unpaid", day=OCT, **_until(NOV))
    _, payment = _paid(home, "a", unpaid, day=OCT)
    _put(home["client"], home["a"], unpaid, {"is_active": False})
    before = _whole(home, unpaid)
    assert take_off(home, payment) == {}
    assert _whole(home, unpaid) == before
    assert _bill(home, unpaid) == (NOV, None, False)


# --- AC5 ---------------------------------------------------------------------------------------

@DELETE_OR_UNLINK
@pytest.mark.parametrize("extra, after", [({}, (DEC, None, True)), (_until(NOV), (NOV, None, False)),
                                          (_plan(2), (NOV, 0, False))],
                         ids=["open", "ends_on_the_last", "plan"])
def test_only_the_last_date_used_comes_back(home, monkeypatch, extra, after, take_off):
    _today(monkeypatch, NOV)
    left = extra.get("max_occurrences")

    def both_paid(name):
        water = _water(home, name=name, day=OCT, **extra)
        payments = [_paid(home, "a", water, day=day)[1] for day in (OCT, NOV)]
        assert _bill(home, water) == after
        return water, payments

    water, (october, november) = both_paid("Newest first")
    assert take_off(home, november) == _again(water, NOV)
    assert _bill(home, water) == (NOV, left and left - 1, True)
    assert take_off(home, october) == _again(water, OCT)
    assert _bill(home, water) == (OCT, left, True)

    water, (october, november) = both_paid("Oldest first")
    before = _whole(home, water)
    assert take_off(home, october) == {}
    assert _whole(home, water) == before
    assert take_off(home, november) == _again(water, NOV)
    assert _bill(home, water) == (NOV, left and left - 1, True)


@DELETE_OR_UNLINK
def test_the_date_paid_comes_back_after_the_day_is_edited(home, monkeypatch, take_off):
    """Paid on the 5th, then moved to the 20th: the 5th is the date the payment paid, so it is
    due again, and paying it moves the bill on to the 20th."""
    _today(monkeypatch, NOV)
    water = _water(home)
    _, payment = _paid(home, "a", water, day=NOV)
    _put(home["client"], home["a"], water, {"next_occurrence": "2026-12-20T00:00:00"})
    assert _next(home, water) == "2026-12-20"
    assert take_off(home, payment) == _again(water, NOV)
    assert _bill(home, water) == (NOV, None, True)
    assert _owed_dates(home, water)[0] == NOV
    _paid(home, "a", water, day=NOV)
    assert _next(home, water) == "2026-12-20"


# --- AC6 ---------------------------------------------------------------------------------------

def _left_alone(home, entry_id, payment, take_off=_deleted, who="a") -> None:
    """The payment goes as asked, nothing is said and the bill's row is the same, whole."""
    before = _whole(home, entry_id)
    assert take_off(home, payment, who) == {}
    assert _whole(home, entry_id) == before


def _by_hand(home, entry_id, account, posted) -> int:
    return _debit(home["client"], home["a"], account, NOV, f"{PRIVATE} payment", posted=posted,
                  budget_entry_id=entry_id)


@DELETE_OR_UNLINK
@pytest.mark.parametrize("case", ["by_hand", "not_moved_on", "schedule_edited", "refund", "income",
                                  "transfer", "autopay_on"])
def test_the_bill_is_left_alone(home, monkeypatch, case, take_off):
    extra = {"income": {"entry_type": "income"},
             "transfer": {"transfer_to_account_id": home["a_private"]}}.get(case, {})
    water = _water(home, **extra)
    _today(monkeypatch, NOV)
    if case == "by_hand":
        payment = _by_hand(home, water, home["joint"], posted=True)
        assert _occurrence(home, payment) is None
    else:
        _, payment = _paid(home, "a", water, day=NOV, advance=case not in ("not_moved_on", "autopay_on"))
        assert _occurrence(home, payment) == NOV
        assert _next(home, water) == (NOV if case in ("not_moved_on", "autopay_on") else DEC)
    if case == "schedule_edited":
        _put(home["client"], home["a"], water, {"next_occurrence": "2026-12-20T00:00:00",
                                                "cadence": "quarterly"})
    elif case == "refund":
        _edited(home, payment, transaction_type="credit")
        assert _rows(home, water)[0][0] == payment
    elif case == "autopay_on":  # recorded without moving on, and autopay stays on
        _autopay_on(home, water)
    _left_alone(home, water, payment, take_off)
    assert _whole(home, water)["auto_post_enabled"] is (case == "autopay_on")


@DELETE_OR_UNLINK
@pytest.mark.parametrize("posted", [True, False], ids=["posted", "held"])
@pytest.mark.parametrize("account", ["joint", "a_private"])
def test_the_bill_is_left_alone_while_another_payment_stands(home, monkeypatch, account, posted,
                                                             take_off):
    _today(monkeypatch, NOV)
    # The bill's own payment first: the other one, tied by hand, never gives the date back.
    water = _water(home)
    _, payment = _paid(home, "a", water, day=NOV)
    other = _by_hand(home, water, home[account], posted)
    _left_alone(home, water, payment, take_off)
    _left_alone(home, water, other, take_off)
    assert (_bill(home, water), _rows(home, water)) == ((DEC, None, True), [])

    # The one tied by hand first: then nothing else stands for the date.
    power = _water(home, name="Power")
    _, payment = _paid(home, "a", power, day=NOV)
    other = _by_hand(home, power, home[account], posted)
    _left_alone(home, power, other, take_off)
    assert take_off(home, payment) == _again(power, NOV)
    assert _bill(home, power) == (NOV, None, True)


@DELETE_OR_UNLINK
def test_the_bill_is_left_alone_with_360_payments_left(home, monkeypatch, take_off):
    _today(monkeypatch, NOV)
    for name, left in (("Most", 360), ("One fewer", 359)):
        water = _water(home, name=name, **_plan(5))
        _, payment = _paid(home, "a", water, day=NOV)
        _put(home["client"], home["a"], water, {"max_occurrences": left})
        if left == 360:
            _left_alone(home, water, payment, take_off)
        else:
            assert take_off(home, payment) == _again(water, NOV)
            assert _bill(home, water) == (NOV, 360, True)


def test_the_bill_is_left_alone_for_who_cannot_edit_it(home, monkeypatch):
    """The editor's own bill on an account the owner can't see, paid from the joint one: its
    owner may delete the payment, and learns nothing of a bill."""
    water = _water(home, account=home["b_private"], who="b", name=f"{PRIVATE} bill")
    _today(monkeypatch, NOV)
    _, payment = _paid(home, "b", water, day=NOV, account_id=home["joint"])
    seen = _send(home, "GET", payment).json()
    assert seen["permissions"]["can_delete"] is True
    before = _whole(home, water)
    r = _send(home, "DELETE", payment)
    assert (r.status_code, r.content) == (200, b'{"message":"Transaction deleted successfully"}')
    assert _whole(home, water) == before


def test_the_bill_is_left_alone_for_who_can_no_longer_edit_it(home, monkeypatch):
    """The editor's bill is on the joint account, which they may only look at now. The payment
    is on their own."""
    water = _water(home, who="b")
    _today(monkeypatch, NOV)
    payments = []
    for day in (NOV, DEC):
        payments.append(_paid(home, "b", water, day=day, account_id=home["b_private"])[1])
    _role(home, "b", "viewer")
    _left_alone(home, water, payments[1], _unlinked, "b")
    _left_alone(home, water, payments[0], _deleted, "b")


# --- AC7 ---------------------------------------------------------------------------------------

@DELETE_OR_UNLINK
@pytest.mark.parametrize("bill", ["cash", "installment"])
def test_autopay_is_turned_off_so_it_is_not_paid_again(home, monkeypatch, bill, take_off):
    card = bill == "installment"
    water = _water(home, account=_shared_card(home) if card else None, **(_plan(6) if card else {}))
    _autopay_on(home, water)
    if card:
        home["db"].execute(text("UPDATE budget_entries SET installment_reviewed_at = now() "
                                "WHERE id = :e"), {"e": water})
        home["db"].commit()
    _today(monkeypatch, NOV)

    def run_autopay():
        r = _press(home, "a", "post-due-installments")
        assert r.status_code == 200, r.text
        return [line["posted"] for line in r.json()["entries"] if line["entry_id"] == water]

    assert run_autopay() == [1]
    (payment, _, day, _), = _rows(home, water)
    assert (day, _next(home, water)) == (NOV, DEC)

    assert take_off(home, payment) == _again(water, NOV, autopay_off=True)
    entry = _whole(home, water)
    assert (entry["auto_post_enabled"], entry["installment_reviewed_at"]) == (False, None)
    assert run_autopay() in ([], [0])
    assert (_rows(home, water), _next(home, water)) == ([], NOV)

    # Off before: it isn't said to have been turned off.
    _, payment = _paid(home, "a", water, day=NOV)
    assert take_off(home, payment) == _again(water, NOV)


# --- AC8 ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("who, method, extra, answer", [
    ("a", "DELETE", {"params": {"expected_updated_at": "2020-01-01T00:00:00Z"}}, 409),
    ("a", "PUT", {"body": {"budget_entry_id": None,
                           "expected_updated_at": "2020-01-01T00:00:00Z"}}, 409),
    ("v", "DELETE", {}, 404), ("v", "PUT", {"body": {"budget_entry_id": None}}, 404),
    ("s", "DELETE", {}, 404), ("s", "PUT", {"body": {"budget_entry_id": None}}, 404),
    # The schedule link is its creator's alone.
    ("b", "PUT", {"body": {"budget_entry_id": None}}, 400),
    ("a", "PUT", {"body": {"budget_entry_id": None, "amount": -5}}, 422),
    ("a", "PUT", {"body": {"budget_entry_id": None, "account_id": 2147483000}}, 404),
    ("a", "PUT", {"body": {"budget_entry_id": 2147483000}}, 404),
])
def test_a_refused_change_moves_nothing(home, monkeypatch, who, method, extra, answer):
    water = _water(home)
    _today(monkeypatch, NOV)
    _, payment = _paid(home, "a", water, day=NOV)
    before = _stored(home)
    r = _send(home, method, payment, who, extra.get("body"), **extra.get("params", {}))
    assert r.status_code == answer, r.text
    assert "bill_due_again" not in r.text
    assert _stored(home) == before


@pytest.mark.parametrize("method", ["DELETE", "PUT"])
def test_a_repeat_gives_nothing_back_twice(home, monkeypatch, method):
    water = _water(home, day=OCT, **_plan(3))
    _today(monkeypatch, NOV)
    _paid(home, "a", water, day=OCT)
    _, payment = _paid(home, "a", water, day=NOV)
    version, key = _send(home, "GET", payment).json()["updated_at"], str(uuid.uuid4())
    sent = ({"expected_updated_at": version or "null"} if method == "DELETE" else
            {"body": {"budget_entry_id": None, "expected_updated_at": version}})

    first = _send(home, method, payment, key=key, **sent)
    assert first.status_code == 200, first.text
    assert first.json()["bill_due_again"] == _again(water, NOV)["bill_due_again"]
    after = _stored(home)
    assert _bill(home, water) == (NOV, 2, True)

    again = _send(home, method, payment, key=key, **sent)
    assert again.status_code == 200, again.text
    assert again.json() == {
        "outcome": "deleted" if method == "DELETE" else "saved", "id": payment,
        "updated_at": version if method == "DELETE" else first.json()["updated_at"]}
    assert _stored(home) == after


@pytest.mark.parametrize("ahead", ["delete", "mark_paid"])
def test_a_delete_and_a_mark_paid_queue(home, monkeypatch, ahead):
    """November is paid and December next. Whichever takes the owner's lock first, the other
    waits for it, and both finish."""
    water = _water(home)
    _today(monkeypatch, NOV)
    _, november = _paid(home, "a", water, day=NOV)

    def delete():
        return _send(home, "DELETE", november)

    def mark_paid():
        return _pay(home, "b", water, day=DEC)[1]

    if ahead == "delete":
        deleted, paid = _race(monkeypatch, engine, delete, mark_paid)
    else:
        paid, deleted = _race(monkeypatch, engine, mark_paid, delete)

    assert (deleted.status_code, deleted.json()) == (
        200, {**DELETED, **(_again(water, NOV) if ahead == "delete" else {})})
    assert (paid.status_code, paid.headers["X-Occurrence-Outcome"]) == (201, "created"), paid.text
    assert [row[2:] for row in _rows(home, water)] == [(DEC, True)]
    assert _bill(home, water) == (JAN, None, True)
