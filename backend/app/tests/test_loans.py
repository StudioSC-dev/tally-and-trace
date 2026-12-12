"""Pure tests for loan maths (``services/loans.py``) and loan interest in the summary."""
from datetime import date
from decimal import Decimal
from types import SimpleNamespace

import pytest

from app.models.transaction import TransactionType
from app.routers.transactions import summarize_period
from app.services.loans import (
    LoanError, amortize, cents, cover_contributors, cover_planned, default_amortization, due_date,
    propose_split, scheduled_dues, split_payment,
)

BANK, GCASH, LOAN = 1, 2, 3


def _transfer(src, dst, amount, fee="0"):
    return SimpleNamespace(transaction_type=TransactionType.TRANSFER, account_id=src,
                           amount=Decimal(amount), category_id=None, transfer_fee=Decimal(fee),
                           transfer_from_account_id=src, transfer_to_account_id=dst)


def _assert_invariant(result):
    total = sum((v["expenses"] for v in result["category_breakdown"].values()), Decimal("0"))
    assert total == result["total_expenses"]


def test_loan_interest_gets_its_own_row_and_principal_is_not_an_expense():
    result = summarize_period(
        [_transfer(BANK, LOAN, "20000", "8239"), _transfer(BANK, GCASH, "1000", "15")],
        {GCASH}, {}, {BANK, GCASH, LOAN}, loan_names={LOAN: "BDO Auto"},
    )
    rows = {name: v["expenses"] for name, v in result["category_breakdown"].items()}
    assert rows["Interest: BDO Auto"] == Decimal("8239")
    assert rows["Transfer fees"] == Decimal("15")
    assert result["total_expenses"] == Decimal("8239") + Decimal("1015")
    _assert_invariant(result)


def test_interest_on_a_wallet_funded_loan_payment_keeps_the_invariant():
    result = summarize_period(
        [_transfer(BANK, GCASH, "30000"), _transfer(GCASH, LOAN, "20000", "8000")],
        {GCASH}, {}, {BANK, GCASH, LOAN}, loan_names={LOAN: "Car"},
    )
    assert result["category_breakdown"]["Interest: Car"]["expenses"] == Decimal("8000")
    _assert_invariant(result)


def test_default_amortization_by_kind():
    assert default_amortization("home") == "reduce_term"
    assert default_amortization("auto") == "fixed"
    assert default_amortization("personal") == "fixed"


def test_due_dates_step_monthly_from_the_first_payment_and_clamp():
    assert due_date(date(2026, 3, 4), 8) == date(2026, 11, 4)
    assert due_date(date(2026, 1, 31), 1) == date(2026, 2, 28)
    assert due_date(date(2026, 1, 31), 2) == date(2026, 3, 31)


def test_propose_split_from_the_rate_and_bank_overrides():
    loan = SimpleNamespace(balance=Decimal("-100000"), loan_annual_rate=Decimal("12"),
                           loan_payment_amount=Decimal("5000"))
    assert propose_split(loan) == (Decimal("4000.00"), Decimal("1000.00"))
    assert propose_split(loan, principal=Decimal("4100"), interest=Decimal("900")) == (
        Decimal("4100.00"), Decimal("900.00"))
    assert propose_split(loan, total=Decimal("6000"), interest=Decimal("850")) == (
        Decimal("5150.00"), Decimal("850.00"))
    assert propose_split(loan, principal=Decimal("4500")) == (
        Decimal("4500.00"), Decimal("500.00"))
    # The final payment never takes more principal than is owed.
    small = SimpleNamespace(balance=Decimal("-1000"), loan_annual_rate=Decimal("12"),
                            loan_payment_amount=Decimal("5000"))
    assert propose_split(small) == (Decimal("1000.00"), Decimal("10.00"))


def test_amortize_pays_off_the_balance_and_a_prepayment_shortens_it():
    rows = amortize(Decimal("100000"), Decimal("6"), Decimal("2000"), date(2026, 11, 4))
    assert rows[0]["interest"] == Decimal("500.00")
    assert rows[0]["principal"] == Decimal("1500.00")
    assert sum(r["principal"] for r in rows) == Decimal("100000.00")
    assert rows[-1]["balance_after"] == Decimal("0.00")
    assert rows[1]["due_date"] == date(2026, 12, 4)

    shorter = amortize(Decimal("80000"), Decimal("6"), Decimal("2000"), date(2026, 11, 4))
    assert len(shorter) < len(rows)

    # A payment that never covers the interest never repays the loan.
    assert amortize(Decimal("100000"), Decimal("36"), Decimal("1000"), date(2026, 11, 4)) is None


def test_cents_normalises_whole_cents_and_refuses_finer_or_non_finite_values():
    assert cents(None) is None
    assert cents(Decimal("100.1")) == Decimal("100.10")
    assert cents(28239.05) == Decimal("28239.05")
    for bad in (Decimal("0.005"), 0.005, Decimal("NaN"), Decimal("Infinity")):
        with pytest.raises(LoanError):
            cents(bad)


def _reduce_term_loan(owed, rate="0"):
    return SimpleNamespace(loan_first_payment_date=date(2026, 10, 4), loan_kind="home",
                           loan_amortization="reduce_term", loan_payment_amount=Decimal("8000"),
                           loan_annual_rate=Decimal(rate), loan_term_months=None,
                           balance=-Decimal(owed))


def test_reduce_term_rows_keep_what_each_open_due_date_still_owes():
    # Oct 4 is unpaid, Nov 4 half paid, Dec 4 a quarter paid; 74,000 is owed at 0%.
    loan = _reduce_term_loan("74000")
    state = {"open": [(0, Decimal("8000.00")), (1, Decimal("4000.00")), (2, Decimal("6000.00")),
                      *((step, Decimal("8000.00")) for step in range(3, 40))]}

    rows = scheduled_dues(loan, state)
    assert [r["payment"] for r in rows[:4]] == [Decimal("8000.00"), Decimal("4000.00"),
                                                 Decimal("6000.00"), Decimal("8000.00")]
    assert [r["due_date"] for r in rows[:3]] == [date(2026, 10, 4), date(2026, 11, 4),
                                                  date(2026, 12, 4)]
    assert sum(r["principal"] for r in rows) == Decimal("74000.00")
    assert rows[-1]["balance_after"] == Decimal("0.00")


def test_reduce_term_rows_split_a_part_paid_due_date_interest_first():
    # 6% on 50,000 is 250 a month; 300 already paid on Nov 4 covers its interest.
    loan = _reduce_term_loan("50000", rate="6")
    state = {"open": [(0, Decimal("8000.00")), (1, Decimal("7700.00")),
                      *((step, Decimal("8000.00")) for step in range(2, 40))]}

    rows = scheduled_dues(loan, state)
    assert (rows[0]["interest"], rows[0]["principal"]) == (Decimal("250.00"), Decimal("7750.00"))
    assert rows[1]["payment"] == Decimal("7700.00")
    assert rows[1]["interest"] == Decimal("0.00")  # 211.25 due, already paid
    assert sum(r["principal"] for r in rows) == Decimal("50000.00")


def test_a_fully_paid_loan_has_no_due_dates_left():
    loan = SimpleNamespace(loan_first_payment_date=date(2026, 10, 4), loan_kind="auto",
                           loan_amortization="fixed", loan_payment_amount=Decimal("8000"),
                           loan_annual_rate=Decimal("6"), loan_term_months=12,
                           balance=Decimal("0"))
    state = {"open": [(step, Decimal("8000.00")) for step in range(12)]}
    assert scheduled_dues(loan, state) == []


def test_a_payment_above_what_is_owed_plus_interest_is_refused_not_split():
    # 1,000 owed at 12%: 10 interest this month, so 1,010 is the final payment.
    loan = SimpleNamespace(balance=Decimal("-1000"), loan_annual_rate=Decimal("12"),
                           loan_payment_amount=Decimal("5000"))
    assert split_payment(loan, Decimal("1010")) == (Decimal("1000.00"), Decimal("10.00"))
    assert split_payment(loan, Decimal("600")) == (Decimal("590.00"), Decimal("10.00"))
    with pytest.raises(LoanError, match="final payment"):
        split_payment(loan, Decimal("5000"))


# STU-828: who pays each due date, beside ``cover_planned`` ---------------------------------

def test_payments_tied_on_date_and_cash_both_contribute_the_lower_id_first():
    """AC4 (a): two payments with the same date and cash both pay part of the due date;
    the lower id comes first whatever order they arrive in."""
    dues = [(date(2026, 12, 4), Decimal("10000"))]
    payments = [(date(2026, 12, 19), Decimal("3000"), 9), (date(2026, 12, 19), Decimal("3000"), 7)]
    assert cover_contributors(dues, payments) == [[7, 9]]
    assert cover_planned(dues, [(day, cash) for day, cash, _ in payments]) == [Decimal("4000")]


def test_a_payment_used_up_by_an_earlier_due_date_does_not_contribute_to_a_later_one():
    """AC4 (b): the first payment's cash is spent on Oct 25, so only the second pays
    Nov 25."""
    dues = [(date(2026, 10, 25), Decimal("10000")), (date(2026, 11, 25), Decimal("10000"))]
    payments = [(date(2026, 10, 20), Decimal("10000"), 1), (date(2026, 10, 22), Decimal("4000"), 2)]
    assert cover_contributors(dues, payments) == [[1], [2]]


def test_a_payment_reaches_back_one_month_only():
    """A payment pays nothing on a due date more than ``PLANNED_LOOKBACK`` before it."""
    dues = [(date(2026, 10, 25), Decimal("10000")), (date(2026, 11, 25), Decimal("10000"))]
    assert cover_contributors(dues, [(date(2026, 12, 20), Decimal("4000"), 5)]) == [[], [5]]


def test_contributors_follow_cover_planned_exactly():
    """A due date has a contributor exactly when ``cover_planned`` leaves it owing less."""
    dues = [(date(2026, 10, 25), Decimal("10000")), (date(2026, 11, 25), Decimal("10000")),
            (date(2026, 12, 25), Decimal("10000"))]
    payments = [(date(2026, 11, 1), Decimal("12000"), 3), (date(2026, 10, 1), Decimal("2500"), 4),
                (date(2026, 11, 1), Decimal("12000"), 2), (date(2027, 2, 1), Decimal("1"), 6)]
    left = cover_planned(dues, [(day, cash) for day, cash, _ in payments])
    paid_by = cover_contributors(dues, payments)
    assert paid_by == [[4, 2], [2, 3], [3]]
    assert [bool(ids) for ids in paid_by] == [rest < owed for rest, (_, owed) in zip(left, dues)]
