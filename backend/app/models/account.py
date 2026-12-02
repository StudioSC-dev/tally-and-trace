from sqlalchemy import (
    CheckConstraint, Column, Integer, String, Numeric, Date, DateTime, Text, Boolean,
    ForeignKey, Enum, JSON, text,
)
from sqlalchemy.sql import func
from sqlalchemy.orm import relationship
from app.core.database import Base
import enum
from app.models.user import CurrencyType

class AccountType(str, enum.Enum):
    CASH = "cash"
    E_WALLET = "e_wallet"
    SAVINGS = "savings"
    CHECKING = "checking"
    CREDIT = "credit"
    LOAN = "loan"


LOAN_KINDS = ("personal", "auto", "home")
LOAN_AMORTIZATIONS = ("fixed", "reduce_term")

def _enum_values(enum_cls):
    return [member.value for member in enum_cls]


class Account(Base):
    __tablename__ = "accounts"
    __table_args__ = (
        CheckConstraint(
            "loan_kind IS NULL OR loan_kind IN ('personal', 'auto', 'home')",
            name="ck_accounts_loan_kind",
        ),
        CheckConstraint(
            "loan_amortization IS NULL OR loan_amortization IN ('fixed', 'reduce_term')",
            name="ck_accounts_loan_amortization",
        ),
        CheckConstraint(
            "card_network IS NULL OR card_network IN "
            "('visa', 'mastercard', 'amex', 'jcb', 'unionpay', 'discover')",
            name="ck_accounts_card_network",
        ),
        CheckConstraint(
            "bank IS NULL OR bank IN "
            "('bdo', 'bpi', 'metrobank', 'unionbank', 'security_bank', 'rcbc', 'landbank', "
            "'pnb', 'chinabank', 'eastwest', 'aub', 'gotyme', 'gcash', 'maya', 'hsbc', "
            "'cimb', 'tonik', 'maribank')",
            name="ck_accounts_bank",
        ),
        CheckConstraint(
            "shares_limit_with_account_id IS NULL OR shares_limit_with_account_id <> id",
            name="ck_accounts_shared_limit_not_self",
        ),
        CheckConstraint(
            "shares_limit_with_account_id IS NULL OR credit_limit IS NULL",
            name="ck_accounts_shared_limit_no_own_limit",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    name = Column(String(100), nullable=False, index=True)
    account_type = Column(
        Enum(AccountType, values_callable=_enum_values, name="accounttype"),
        nullable=False,
    )
    balance = Column(Numeric(15, 2), default=0, nullable=False)
    currency = Column(Enum(CurrencyType), nullable=False, default=CurrencyType.PHP)
    description = Column(Text, nullable=True)
    
    # Credit card specific fields
    credit_limit = Column(Numeric(15, 2), nullable=True)
    # Credit cards only: the card whose credit_limit this card shares (the
    # primary). A linked card keeps no limit of its own, and the primary points
    # at nothing (no chains); routers/accounts.py ``_validate_shared_limit``.
    shares_limit_with_account_id = Column(
        Integer,
        ForeignKey("accounts.id", ondelete="SET NULL",
                   name="fk_accounts_shares_limit_with_account_id"),
        nullable=True,
        index=True,
    )
    due_date = Column(Integer, nullable=True)  # Day of month for due date (legacy support)
    billing_cycle_start = Column(Integer, nullable=True)  # Day of month the statement closes
    days_until_due_date = Column(Integer, nullable=True, default=21)
    # How the bank works out the minimum amount due (credit cards only): a
    # MinimumDueRule stored as rule.model_dump(mode="json"), so Decimals are
    # strings; parsed back through the schema on read. Null means no rule.
    minimum_due_rule = Column(JSON, nullable=True)
    # Credit cards only: the card network (visa, mastercard, amex, jcb, unionpay or
    # discover); null when unset and on every other account type. The router keeps
    # it null off a credit card (routers/accounts.py ``_validate_card_network``).
    card_network = Column(String(16), nullable=True)
    # Any account but cash: the bank or e-wallet it belongs to (one of 18 keys, see
    # ``ck_accounts_bank``); null when unset and on cash. The router keeps it null on
    # cash (routers/accounts.py ``_validate_bank``).
    bank = Column(String(16), nullable=True)

    # Where this card's statement payment is funded from. Mirrors the UC1
    # primary -> overflow routing on budget_entries: the statement draws on
    # payment_account_id first, and anything it can't cover spills to
    # payment_overflow_account_id. A loan reuses payment_account_id as the account
    # its payments are funded from. Null on other account types.
    payment_account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    payment_overflow_account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    

    # Spending wallet (cash on hand, e-wallets): the balance is shown but is not
    # projection cash. Topping one up is the expense; spending from it is
    # categorised without being counted again.
    is_spending_wallet = Column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    # Loan terms (loan accounts only; null elsewhere). A loan's balance is
    # negative while money is owed. Payments are transfers into the loan:
    # principal as the amount, interest as the transfer fee. The loan's
    # payment_account_id is where its payments are funded from by default.
    loan_kind = Column(String(16), nullable=True)  # personal / auto / home
    loan_annual_rate = Column(Numeric(7, 4), nullable=True)  # percent, e.g. 6.5
    loan_term_months = Column(Integer, nullable=True)
    loan_payment_amount = Column(Numeric(15, 2), nullable=True)
    loan_first_payment_date = Column(Date, nullable=True)
    # fixed: the bank's schedule (payments left are counted); reduce_term: a
    # prepayment shortens the term.
    loan_amortization = Column(String(16), nullable=True)
    # Scheduled payments made before the loan was tracked here. The due dates
    # after them are settled by the combined amount (principal + interest) of
    # the posted transfers with a loan_payment_kind of "scheduled", oldest
    # first. Legacy transfers (loan_payment_kind null) never count: their
    # payments belong in this offset. Back-filled history recorded as scheduled
    # payments, or a legacy transfer moved out of the loan and back in (which
    # stamps it), is counted again, so this offset must be lowered for it.
    loan_payments_made_offset = Column(Integer, nullable=True)
    # Loans only: the settlement flag, as on budget entries. True means the app
    # posts each due payment by itself (settlement "autopay"), false that it
    # waits for the owner ("manual"). Read-only on the API.
    auto_post_enabled = Column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )

    # Account status
    is_active = Column(Boolean, default=True)
    
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())
    
    # Relationships
    user = relationship("User", back_populates="accounts", foreign_keys=[user_id])
    # Loaded on access (``select``); app/models/__init__.py redeclares it the same way.
    transactions = relationship(
        "Transaction",
        back_populates="account",
        foreign_keys="Transaction.account_id",
        lazy="select",
    )
    allocations = relationship("Allocation", back_populates="account")
    budget_entries = relationship("BudgetEntry", back_populates="account")
    # Who else holds a role on the account. Access never reads it (app/core/access.py
    # queries account_shares as data), so it is never loaded implicitly: a lazy
    # load raises; load it explicitly (selectinload) where it is rendered.
    shares = relationship("AccountShare", back_populates="account", lazy="raise",
                          cascade="all, delete-orphan", passive_deletes=True)
    # Every tag on the account, whoever's. Never serialized (responses read
    # ``visible_tags``) and never read for access (app/core/access.py queries
    # account_tags), so a lazy load raises.
    tag_links = relationship("Tag", secondary="account_tags", viewonly=True, lazy="raise")
