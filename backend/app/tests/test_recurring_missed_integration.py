"""Missed recurring entries, pending links and row permissions on ``/dashboard/snapshot``
(STU-384, the snapshot extension).

``missed`` lists every active entry seen in full or shared_full with occurrences
before Manila's today that no posted row records: cash expenses, income,
transfers and capped entries. Open-ended card subscriptions and bills stay in
``card_charges``' ``missed``; wallet-funded spending, paused, ended and
accountless entries are never listed. A pending linked row is split out
(``unlinked_count``, ``pending_transaction_ids``). Full budget-entry rows in
``payables`` and ``upcoming_this_month`` carry ``kind`` and ``can_mark_paid``;
upcoming budget-entry rows carry ``occurrence_date`` and ``overdue``. Skips
without a database.
"""
import json
import sys
from datetime import date, datetime
from types import SimpleNamespace

import pytest

from app.core.context import RequestContext
from app.tests.conftest import API, PRIVATE, sw_db_reachable, sw_leaks, sw_post

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("legacy_card_installments")]

# Sunday 2026-10-18, 02:00 UTC: 10:00 in Manila.
REF = datetime(2026, 10, 18, 2, 0)
MISSED_KEYS = {"view", "entry_id", "name", "entry_type", "kind", "plan_kind", "is_transfer", "capped",
               "account_name", "count", "oldest", "oldest_effective", "unlinked_count",
               "oldest_unlinked",
               "pending_transaction_ids", "to_pay_count", "amount", "currency", "can_mark_paid"}
# A card installment's row also carries its auto-post state (STU-343 Plan B).
INSTALLMENT_KEYS = MISSED_KEYS | {"auto_post", "block_reason", "can_review"}


def pin_clock(monkeypatch, when: datetime) -> None:
    """Freeze ``naive_utc_now`` in every loaded app module (Manila's today included)."""
    for name, module in list(sys.modules.items()):
        if name.startswith("app.") and hasattr(module, "naive_utc_now"):
            monkeypatch.setattr(module, "naive_utc_now", lambda: when)


def _account(client, who, name="Checking", account_type="checking", balance=50_000, **extra):
    return sw_post(client, who, "/accounts/", {
        "name": name, "account_type": account_type, "balance": balance, **extra})["id"]


def _card(client, who, checking, name="Card C"):
    return _account(client, who, name, "credit", 0, billing_cycle_start=24,
                    days_until_due_date=21, payment_account_id=checking)


def _entry(client, who, account_id, next_day, name, amount=1_000, **extra):
    return sw_post(client, who, "/budget-entries/", {
        "name": name, "entry_type": "expense", "amount": amount, "cadence": "monthly",
        "next_occurrence": f"{next_day}T00:00:00", "account_id": account_id, **extra})["id"]


def _debit(client, who, account_id, day, description, posted=False, amount=1_000, **extra):
    return sw_post(client, who, "/transactions/", {
        "account_id": account_id, "transaction_type": "debit", "amount": amount,
        "description": description, "transaction_date": f"{day}T00:00:00",
        "is_posted": posted, **extra})["id"]


def _put(client, who, entry_id, body):
    r = client.put(f"{API}/budget-entries/{entry_id}", json=body, headers=who["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _snapshot(client, who, **params):
    r = client.get(f"{API}/dashboard/snapshot", headers=who["headers"], params=params)
    assert r.status_code == 200, r.text
    body = r.json()
    for row in body["missed"]:
        # A transfer into a card or loan also carries ``due_marker`` (STU-982).
        marker = {"due_marker"} if row["is_transfer"] and "due_marker" in row else set()
        assert set(row) - marker == (
            INSTALLMENT_KEYS if row["kind"] == "installment" else MISSED_KEYS)
    return body


def _missed(body):
    return {row["entry_id"]: row for row in body["missed"]}


def _rows(items, entry_id):
    return [i for i in items if i.get("source") == "budget_entry"
            and i.get("source_id") == entry_id]


@pytest.fixture
def me(sw_client, sw_people, monkeypatch):
    who = sw_people()
    checking = _account(sw_client, who)
    pin_clock(monkeypatch, REF)
    return SimpleNamespace(client=sw_client, who=who, checking=checking)


def test_rule_counts_occurrences_before_today_and_splits_pending_links(me):
    client, who = me.client, me.who
    rent = _entry(client, who, me.checking, "2026-07-18", "Rent")
    _debit(client, who, me.checking, "2026-07-18", "Rent Jul", posted=True, budget_entry_id=rent)
    today_bill = _entry(client, who, me.checking, "2026-10-18", "Today bill")

    missed = _missed(_snapshot(client, who))
    assert today_bill not in missed
    assert missed[rent] == {
        "view": "full", "entry_id": rent, "name": "Rent", "entry_type": "expense",
        "kind": "cash", "plan_kind": None, "is_transfer": False, "capped": False,
        "account_name": "Checking",
        "count": 2, "oldest": "2026-08-18", "oldest_effective": "2026-08-18", "unlinked_count": 2,
        "oldest_unlinked": "2026-08-18", "pending_transaction_ids": [], "to_pay_count": 2,
        "amount": None, "currency": None, "can_mark_paid": True}

    # A pending row linked by hand to a missed day: still missed, but not unlinked.
    pending = _debit(client, who, me.checking, "2026-08-18", "Rent Aug", budget_entry_id=rent)
    row = _missed(_snapshot(client, who))[rent]
    assert (row["count"], row["oldest"], row["unlinked_count"], row["oldest_unlinked"],
            row["pending_transaction_ids"]) == (2, "2026-08-18", 1, "2026-09-18", [pending])


def test_clamped_semi_monthly_days_count_once(sw_client, sw_people, monkeypatch):
    client, who = sw_client, sw_people()
    checking = _account(client, who)
    gym = _entry(client, who, checking, "2027-01-30", "Gym", cadence="semi_monthly",
                 semi_monthly_day_1=30, semi_monthly_day_2=31)
    pin_clock(monkeypatch, datetime(2027, 3, 31, 2, 0))

    row = _missed(_snapshot(client, who))[gym]
    assert (row["count"], row["oldest"]) == (4, "2027-01-30")
    r = client.get(f"{API}/budget-entries/{gym}/occurrences", headers=who["headers"])
    assert r.status_code == 200, r.text
    assert r.json()["due_unposted"] == row["count"] + 1  # today's too


def test_income_transfers_and_loan_payments_are_listed(me):
    client, who = me.client, me.who
    savings = _account(client, who, "Savings", "savings", 0)
    loan = _account(client, who, "Car loan", "loan", -100_000, loan_kind="auto",
                    loan_annual_rate=12, loan_term_months=24, loan_payment_amount=5_000,
                    loan_first_payment_date="2026-09-20", payment_account_id=me.checking)
    salary = _entry(client, who, me.checking, "2026-09-01", "Salary", entry_type="income")
    save = _entry(client, who, me.checking, "2026-09-05", "Save",
                  transfer_to_account_id=savings)
    loan_pay = _entry(client, who, me.checking, "2026-09-20", "Loan pay", amount=5_000,
                      transfer_to_account_id=loan)

    missed = _missed(_snapshot(client, who))
    got = {k: (missed[k]["entry_type"], missed[k]["kind"], missed[k]["is_transfer"],
               missed[k]["capped"], missed[k]["count"], missed[k]["oldest"],
               missed[k]["can_mark_paid"])
           for k in (salary, save, loan_pay)}
    assert got == {
        salary: ("income", None, False, False, 2, "2026-09-01", True),
        save: ("expense", None, True, False, 2, "2026-09-05", True),
        loan_pay: ("expense", None, True, False, 1, "2026-09-20", True),
    }
    assert {k for k in got if "due_marker" in missed[k]} == {loan_pay}


def test_capped_entries_are_listed_with_their_real_months(me):
    client, who = me.client, me.who
    card = _card(client, who, me.checking)
    iphone = _entry(client, who, card, "2026-08-25", "iPhone", amount=5_000,
                    end_mode="after_occurrences", max_occurrences=12)
    bonus = _entry(client, who, me.checking, "2026-09-25", "Bonus", entry_type="income",
                   end_mode="after_occurrences", max_occurrences=6)
    sofa = _entry(client, who, me.checking, "2026-09-10", "Sofa",
                  end_mode="after_occurrences", max_occurrences=6)

    body = _snapshot(client, who)
    missed = _missed(body)
    assert {k: (missed[k]["kind"], missed[k]["capped"], missed[k]["count"], missed[k]["oldest"])
            for k in (iphone, bonus, sofa)} == {
        iphone: ("installment", True, 2, "2026-08-25"),
        bonus: (None, True, 1, "2026-09-25"),
        sofa: ("cash", True, 2, "2026-09-10"),
    }

    # A billed card's lapsed installment months are in no card list.
    for section in body["card_charges"]:
        assert iphone not in [m["entry_id"] for m in section["missed"]]
        for charge in section["charges"]:
            if charge.get("source") == "budget_entry" and charge.get("source_id") == iphone:
                assert charge["overdue"] is False and charge["occurrence_date"] >= "2026-10-18"

    # The capped income's overdue month sits on the window start, with its real day.
    assert [(u["due_date"], u["occurrence_date"], u["overdue"], u["kind"], u["can_mark_paid"])
            for u in _rows(body["upcoming_this_month"], bonus)] == [
        ("2026-10-18", "2026-09-25", True, None, True),
        ("2026-10-25", "2026-10-25", False, None, True)]

    # The capped cash installment is overdue in payables too.
    assert [(p["occurrence_date"], p["overdue"], p["kind"], p["can_mark_paid"])
            for p in _rows(body["payables"], sofa) if p["overdue"]] == [
        ("2026-09-10", True, "cash", True), ("2026-10-10", True, "cash", True)]


def _amounts(body):
    return {row["entry_id"]: (row["amount"], row["currency"]) for row in body["missed"]}


def _left(body, entry_id):
    """``(count, unlinked_count, to_pay_count, amount, currency)`` of one missed row."""
    row = _missed(body)[entry_id]
    return (row["count"], row["unlinked_count"], row["to_pay_count"], row["amount"],
            row["currency"])


def test_one_missed_date_has_its_amount(me):
    """AC1 (STU-1024): what that date costs, in the bill's own currency."""
    client, who = me.client, me.who
    endless = _entry(client, who, me.checking, "2026-10-05", "Rent", amount=9_000)
    ending = _entry(client, who, me.checking, "2026-10-05", "Gym", amount=1_200,
                    end_mode="on_date", end_date="2026-12-31T00:00:00")
    capped = _entry(client, who, me.checking, "2026-10-05", "Course", amount=500,
                    end_mode="after_occurrences", max_occurrences=3, final_amount=480)
    last = _entry(client, who, me.checking, "2026-10-05", "Sofa", amount=800,
                  end_mode="after_occurrences", max_occurrences=1, final_amount=433.21)
    foreign = _entry(client, who, me.checking, "2026-10-05", "Hosting", amount=20,
                     currency="USD")
    # Two dates, of which a held payment stands for the first: the amount is the other's,
    # which on a bill with two payments left is the last one's own.
    held = _entry(client, who, me.checking, "2026-09-05", "Laptop", amount=500,
                  end_mode="after_occurrences", max_occurrences=2, final_amount=480)
    _debit(client, who, me.checking, "2026-09-05", "Laptop Sep", amount=500,
           budget_entry_id=held)

    body = _snapshot(client, who)
    assert _amounts(body) == {
        endless: (9_000, "PHP"), ending: (1_200, "PHP"), capped: (500, "PHP"),
        last: (433.21, "PHP"), foreign: (20, "USD"), held: (480, "PHP")}
    assert _left(body, held) == (2, 1, 1, 480, "PHP")


def test_no_amount_unless_one_bill_date_is_left_to_pay(me):
    """AC2 (STU-1024), the rows that aren't a bill with one date."""
    client, who = me.client, me.who
    savings = _account(client, who, "Savings", "savings", 0)
    card = _card(client, who, me.checking)
    two = _entry(client, who, me.checking, "2026-09-05", "Two dates")
    salary = _entry(client, who, me.checking, "2026-10-05", "Salary", entry_type="income")
    save = _entry(client, who, me.checking, "2026-10-05", "Save",
                  transfer_to_account_id=savings)
    phone = _entry(client, who, card, "2026-09-25", "Phone", amount=5_000,
                   end_mode="after_occurrences", max_occurrences=12)

    body = _snapshot(client, who)
    assert {k: (r["kind"], r["unlinked_count"], r["to_pay_count"], r["amount"], r["currency"])
            for k, r in _missed(body).items()} == {
        two: ("cash", 2, 2, None, None),
        salary: (None, 1, 1, None, None),
        save: (None, 1, 1, None, None),
        phone: ("installment", 1, 1, None, None),
    }


@pytest.mark.parametrize("posted", [False, True], ids=["held", "posted"])
def test_no_amount_unless_one_bill_date_is_left_to_pay_after_a_private_payment(
        sw, sw_client, monkeypatch, posted):
    """AC2: A paid, or holds a payment for, the shared bill's one date from a private account."""
    client, a = sw_client, sw["a"]
    rent = _entry(client, a, sw["joint"], "2026-10-05", "Joint rent")
    pin_clock(monkeypatch, REF)
    assert _left(_snapshot(client, a), rent) == (1, 1, 1, 1_000, "PHP")

    _debit(client, a, sw["a_private"], "2026-10-05", f"{PRIVATE} payment", posted=posted,
           budget_entry_id=rent)

    row = _missed(_snapshot(client, a))[rent]
    assert (row["to_pay_count"], row["amount"], row["currency"]) == (0, None, None)


def test_no_amount_unless_one_bill_date_is_left_to_pay_when_it_is_held(
        sw, sw_client, monkeypatch):
    """AC2: one date held on the bill's own account, for who holds it and for an editor."""
    client, a, b = sw_client, sw["a"], sw["b"]
    rent = _entry(client, a, sw["joint"], "2026-10-05", "Joint rent")
    _debit(client, a, sw["joint"], "2026-10-05", "Rent Oct", budget_entry_id=rent)
    pin_clock(monkeypatch, REF)

    assert _left(_snapshot(client, a), rent) == (1, 0, 0, None, None)
    assert _left(_snapshot(client, b), rent) == (1, 1, 0, None, None)

    # Two dates of which one is held: whoever doesn't see it tied has two dates without a
    # payment, though one is left to pay.
    water = _entry(client, a, sw["joint"], "2026-09-05", "Joint water")
    _debit(client, a, sw["joint"], "2026-09-05", "Water Sep", budget_entry_id=water)
    assert _left(_snapshot(client, a), water) == (2, 1, 1, 1_000, "PHP")
    assert _left(_snapshot(client, b), water) == (2, 2, 1, None, None)


def test_who_gets_the_missed_amount(sw, sw_client, monkeypatch):
    """AC3 (STU-1024): the people who get the row today, and no payment they can't see."""
    client, a, b = sw_client, sw["a"], sw["b"]
    rent = _entry(client, a, sw["joint"], "2026-10-05", "Joint rent")
    pin_clock(monkeypatch, REF)

    assert _left(_snapshot(client, a), rent) == (1, 1, 1, 1_000, "PHP")
    before = _snapshot(client, b)["missed"]
    assert [(r["view"], r["amount"], r["currency"]) for r in before] == [
        ("shared_full", 1_000, "PHP")]
    for who in (sw["v"], sw["s"]):
        assert _snapshot(client, who)["missed"] == []

    _debit(client, a, sw["a_private"], "2026-10-05", f"{PRIVATE} payment", budget_entry_id=rent)
    assert _snapshot(client, b)["missed"] == before


def test_exclusions(me):
    client, who = me.client, me.who
    card = _card(client, who, me.checking)
    wallet = _account(client, who, "GCash", "checking", 2_000, is_spending_wallet=True)
    rent = _entry(client, who, me.checking, "2026-09-01", "Rent")
    gym = _entry(client, who, me.checking, "2026-09-01", "Gym")
    _put(client, who, gym, {"is_active": False})
    course = _entry(client, who, me.checking, "2026-09-01", "Course",
                    end_mode="after_occurrences", max_occurrences=1)
    r = client.post(f"{API}/budget-entries/{course}/materialize", json={},
                    headers=who["headers"])
    assert r.status_code == 201, r.text
    spotify = _entry(client, who, card, "2026-09-01", "Spotify", amount=279)
    coffee = _entry(client, who, wallet, "2026-09-01", "Coffee", amount=150)
    _entry(client, who, None, "2026-09-01", "Loose cash")

    body = _snapshot(client, who)
    assert [row["entry_id"] for row in body["missed"]] == [rent]
    assert coffee not in _missed(body)
    (section,) = [c for c in body["card_charges"] if c["account_id"] == card]
    assert [m["entry_id"] for m in section["missed"]] == [spotify]


def test_visibility(sw, sw_client, sw_db, monkeypatch):
    client = sw_client
    a, b, v, d, s = sw["a"], sw["b"], sw["v"], sw["d"], sw["s"]
    joint_rent = _entry(client, a, sw["joint"], "2026-09-05", "Joint rent")
    private = _entry(client, a, sw["a_private"], "2026-09-05", f"{PRIVATE} bill")
    tag = sw_post(client, a, "/tags/", {"name": "Home"}, expect=(201,))["id"]
    _put(client, a, joint_rent, {"tag_ids": [tag]})
    pin_clock(monkeypatch, REF)

    bodies = {k: _snapshot(client, w) for k, w in (("a", a), ("b", b), ("d", d), ("v", v),
                                                     ("s", s))}
    assert {k: (r["view"], r["can_mark_paid"], r["count"])
            for k, r in _missed(bodies["a"]).items()} == {
        joint_rent: ("full", True, 2), private: ("full", True, 2)}
    for k in ("b", "d"):
        assert {e: (r["view"], r["can_mark_paid"], r["account_name"])
                for e, r in _missed(bodies[k]).items()} == {
            joint_rent: ("shared_full", True, "Joint account")}
    assert bodies["v"]["missed"] == []  # their view of it is Limited
    assert bodies["s"]["missed"] == []
    for k in ("b", "d", "v", "s"):
        assert PRIVATE not in json.dumps(bodies[k]["missed"])
        assert sw_leaks(bodies[k]["missed"], private_ids={"entry": [private]}) == []

    assert [r["entry_id"] for r in _snapshot(client, a, tag=tag)["missed"]] == [joint_rent]
    assert _snapshot(client, a, tag=999_999_999)["missed"] == []


def test_pending_ids_hold_only_readable_full_rows(me, sw_db):
    from app.core.redaction import FULL, LIMITED, SHARED_FULL
    from app.models.budget_entry import BudgetEntry
    from app.services import forecast as fc
    from app.services.missed import split_pending_links

    client, who = me.client, me.who
    rent = _entry(client, who, me.checking, "2026-09-01", "Rent")
    pending = _debit(client, who, me.checking, "2026-09-01", "Rent Sep", budget_entry_id=rent)
    entry = sw_db.query(BudgetEntry).filter(BudgetEntry.id == rent).one()
    unrecorded = fc.unrecorded_occurrences(sw_db, [entry], through=date(2026, 10, 17))

    class Redactor:
        def __init__(self, readable, view):
            self.access = SimpleNamespace(readable=lambda record: readable)
            self._view = view

        def view(self, record):
            return self._view

    assert split_pending_links(sw_db, [entry], unrecorded, Redactor(True, FULL))[rent] == {
        "unlinked_count": 1, "oldest_unlinked": "2026-10-01",
        "pending_transaction_ids": [pending]}
    # Unreadable, shared_full or Limited: never named, and the occurrence stays unlinked.
    for redactor in (Redactor(False, FULL), Redactor(True, SHARED_FULL),
                     Redactor(True, LIMITED)):
        assert split_pending_links(sw_db, [entry], unrecorded, redactor)[rent] == {
            "unlinked_count": 2, "oldest_unlinked": "2026-09-01",
            "pending_transaction_ids": []}


def test_a_limited_pending_row_stays_unlinked(sw, sw_client, sw_db, monkeypatch):
    """B sees the entry shared_full but its hand-linked pending row Limited (it
    also touches A's private account): the row is not named, and its occurrence
    stays unlinked, so it is still listed as missed."""
    from app.models.transaction import Transaction, TransactionType
    from app.tests.conftest import sw_share

    client, db, a, b = sw_client, sw_db, sw["a"], sw["b"]
    savings = _account(client, a, "Joint savings", "savings", 0)
    sw_share(db, savings, b["id"], "editor", a["id"])
    save = _entry(client, a, sw["joint"], "2026-09-05", "Save", transfer_to_account_id=savings)
    txn = Transaction(user_id=a["id"], account_id=sw["a_private"], budget_entry_id=save,
                      amount=1_000, transaction_type=TransactionType.TRANSFER,
                      transfer_from_account_id=sw["joint"], transfer_to_account_id=savings,
                      description="Save Sep", is_posted=False,
                      transaction_date=datetime(2026, 9, 5))
    db.add(txn)
    db.commit()
    pin_clock(monkeypatch, REF)

    def links(who):
        row = _missed(_snapshot(client, who))[save]
        return (row["view"], row["count"], row["unlinked_count"], row["oldest_unlinked"],
                row["pending_transaction_ids"])

    assert links(a) == ("full", 2, 1, "2026-10-05", [txn.id])
    assert links(b) == ("shared_full", 2, 2, "2026-09-05", [])


def test_a_shared_full_pending_row_stays_unlinked(sw, sw_client, monkeypatch):
    """B, an editor, sees both the entry and its pending linked row shared_full,
    which drops the row's ``budget_entry_id``: naming the row beside its entry
    would rebuild that link, so it is not named and its occurrence stays
    unlinked. A, the creator, still sees it linked."""
    client, a, b = sw_client, sw["a"], sw["b"]
    rent = _entry(client, a, sw["joint"], "2026-09-05", "Joint rent")
    pending = _debit(client, a, sw["joint"], "2026-09-05", "Rent Sep", budget_entry_id=rent)
    pin_clock(monkeypatch, REF)

    def links(who):
        row = _missed(_snapshot(client, who))[rent]
        return (row["view"], row["count"], row["unlinked_count"], row["oldest_unlinked"],
                row["pending_transaction_ids"])

    assert links(a) == ("full", 2, 1, "2026-10-05", [pending])
    assert links(b) == ("shared_full", 2, 2, "2026-09-05", [])


@pytest.mark.parametrize("posted", [False, True], ids=["held", "posted"])
def test_a_private_payment_changes_nothing_for_an_editor(sw, sw_client, monkeypatch, posted):
    """A pays September from a private account and ties the payment to the bill: B's missed
    rows are the same as before it, whole."""
    client, a, b = sw_client, sw["a"], sw["b"]
    rent = _entry(client, a, sw["joint"], "2026-09-05", "Joint rent")
    pin_clock(monkeypatch, REF)

    before = _snapshot(client, b)["missed"]
    _debit(client, a, sw["a_private"], "2026-09-05", f"{PRIVATE} payment", posted=posted,
           budget_entry_id=rent)
    after = _snapshot(client, b)["missed"]

    assert after == before
    assert [(row["entry_id"], row["count"], row["unlinked_count"], row["to_pay_count"])
            for row in after] == [(rent, 2, 2, 2)]
    # The payment does count for A.
    assert _missed(_snapshot(client, a))[rent]["to_pay_count"] == 1


def test_row_fields_on_snapshot_rows_only(sw, sw_client, sw_db, monkeypatch):
    from app.models.account_share import AccountShare
    from app.services import forecast as fc

    client = sw_client
    a, b, v = sw["a"], sw["b"], sw["v"]
    rent = _entry(client, a, sw["joint"], "2026-10-25", "Joint rent")
    salary = _entry(client, a, sw["joint"], "2026-10-30", "Salary", entry_type="income")
    loose = _entry(client, a, None, "2026-10-26", "Loose cash")
    bea = _entry(client, b, sw["joint"], "2026-10-27", "Bea bill")
    # Bea keeps a full view of her own entry but loses the right to post it.
    sw_db.query(AccountShare).filter(AccountShare.id == sw["shares"]["b"]).update(
        {"role": "viewer"})
    sw_db.commit()
    pin_clock(monkeypatch, REF)

    body = _snapshot(client, a)
    fields = {(k, i["source_id"]): (i["kind"], i["can_mark_paid"])
              for k in ("payables", "upcoming_this_month") for i in body[k]
              if i.get("source") == "budget_entry" and i["source_id"] in (rent, salary, loose)}
    assert fields == {
        ("payables", rent): ("cash", True),
        ("upcoming_this_month", rent): ("cash", True),
        ("upcoming_this_month", salary): (None, True),
        ("payables", loose): ("cash", False),
        ("upcoming_this_month", loose): ("cash", False),
    }

    body = _snapshot(client, b)
    assert {(i["kind"], i["can_mark_paid"]) for k in ("payables", "upcoming_this_month")
            for i in _rows(body[k], bea)} == {("cash", False)}

    # Limited rows keep their public shape (their own ``kind`` label included).
    body = _snapshot(client, v)
    limited = [i for k in ("payables", "upcoming_this_month") for i in body[k]
               if i.get("view") == "limited"]
    assert limited and all("can_mark_paid" not in i for i in limited)

    # /forecast/upcoming gets the occurrence fields but not the row permissions,
    # and the payables service is unchanged.
    r = client.get(f"{API}/forecast/upcoming", headers=a["headers"])
    assert r.status_code == 200, r.text
    items = _rows(r.json()["items"], rent)
    assert [(i["occurrence_date"], i["overdue"]) for i in items] == [("2026-10-25", False)]
    assert all("kind" not in i and "can_mark_paid" not in i for i in items)
    payables = fc.payables_by_currency(RequestContext(sw_db, a["id"]), days=30)
    assert _rows(payables, rent)
    assert all("kind" not in p and "can_mark_paid" not in p for p in payables if p)


def test_recording_clears_the_row(me):
    client, who = me.client, me.who
    rent = _entry(client, who, me.checking, "2026-08-05", "Rent")
    salary = _entry(client, who, me.checking, "2026-09-01", "Salary", entry_type="income")
    missed = _missed(_snapshot(client, who))
    assert (missed[rent]["count"], missed[salary]["count"]) == (3, 2)

    r = client.post(f"{API}/budget-entries/{rent}/materialize-due", headers=who["headers"])
    assert r.status_code == 200, r.text
    assert len(r.json()["results"]) == 3
    for _ in range(2):
        r = client.post(f"{API}/budget-entries/{salary}/materialize", json={},
                        headers=who["headers"])
        assert r.status_code == 201, r.text
    assert _snapshot(client, who)["missed"] == []


def test_a_resumed_entry_has_no_missed_row(me):
    client, who = me.client, me.who
    gym = _entry(client, who, me.checking, "2026-08-10", "Gym")
    assert gym in _missed(_snapshot(client, who))
    _put(client, who, gym, {"is_active": False})
    assert gym not in _missed(_snapshot(client, who))
    _put(client, who, gym, {"is_active": True})
    assert gym not in _missed(_snapshot(client, who))


def test_the_snapshot_carries_its_manila_day(me, monkeypatch):
    """``today`` (STU-511): the Manila day the snapshot was computed for."""
    client, who = me.client, me.who
    assert _snapshot(client, who)["today"] == "2026-10-18"
    pin_clock(monkeypatch, datetime(2026, 10, 18, 15, 59))  # 23:59 in Manila
    assert _snapshot(client, who)["today"] == "2026-10-18"
    pin_clock(monkeypatch, datetime(2026, 10, 18, 16, 1))  # 00:01 on Oct 19
    assert _snapshot(client, who)["today"] == "2026-10-19"


def test_the_snapshot_day_is_stamped_before_its_lists(me, monkeypatch):
    """A request that crosses Manila midnight while it computes its lists
    reports the day it started on, never the new day over yesterday's rows."""
    from app.services import card_charges

    client, who = me.client, me.who
    pin_clock(monkeypatch, datetime(2026, 10, 18, 15, 59))  # 23:59 in Manila
    real = card_charges.card_charges_by_card

    def crossing(*args, **kwargs):
        pin_clock(monkeypatch, datetime(2026, 10, 18, 16, 1))  # 00:01 on Oct 19
        return real(*args, **kwargs)

    monkeypatch.setattr(card_charges, "card_charges_by_card", crossing)
    assert _snapshot(client, who)["today"] == "2026-10-18"
    assert _snapshot(client, who)["today"] == "2026-10-19"  # the next request
