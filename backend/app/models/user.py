from sqlalchemy import Column, Integer, String, Boolean, DateTime, Enum, ForeignKey, Index, JSON, literal_column
from sqlalchemy.sql import func
from sqlalchemy.orm import relationship
from app.core.database import Base
import enum

class CurrencyType(str, enum.Enum):
    PHP = "PHP"
    USD = "USD"
    EUR = "EUR"
    GBP = "GBP"
    JPY = "JPY"
    AUD = "AUD"
    CAD = "CAD"
    CHF = "CHF"
    CNY = "CNY"
    SGD = "SGD"
    TWD = "TWD"

class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    email = Column(String(255), unique=True, index=True, nullable=False)
    password_hash = Column(String(255), nullable=False)
    first_name = Column(String(100), nullable=False)
    last_name = Column(String(100), nullable=False)
    is_active = Column(Boolean, default=True)
    is_verified = Column(Boolean, default=False)
    onboarding_completed = Column(Boolean, default=False)
    default_currency = Column(Enum(CurrencyType), default=CurrencyType.PHP)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())
    last_login = Column(DateTime(timezone=True), nullable=True)
    # The cash-flow timeline's optional main account (STU-326). A preference,
    # never trusted on read: app/services/forecast.py main_account_or_none
    # re-checks it. use_alter breaks the users <-> accounts table cycle.
    main_account_id = Column(
        Integer,
        ForeignKey("accounts.id", ondelete="SET NULL", name="fk_users_main_account_id",
                   use_alter=True),
        nullable=True,
    )
    # The dashboard's pinned quick balance accounts (STU-578): an ordered list of
    # at most 6 account ids, null for the defaults. A preference, stored as sent
    # and re-checked on every read: services/quick_balances.py ``pinned_accounts``.
    quick_balance_account_ids = Column(JSON, nullable=True)
    # The last page-open run of the card installment auto-post (STU-343 Plan B):
    # one run per user per 15 minutes (services/posting.py ``claim_page_open``).
    # Operational state: not exported, not in any response.
    installments_page_posted_at = Column(DateTime(timezone=True), nullable=True)

    # One user per email ignoring case (STU-241), widened by STU-922 to ignore
    # surrounding whitespace too: the database enforces one user per normalised email.
    __table_args__ = (
        Index("uq_users_lower_email",
              func.lower(func.btrim(email, literal_column(r"E' \t\n\x0b\f\r'"))), unique=True),
    )

    # Relationships
    accounts = relationship("Account", back_populates="user", foreign_keys="Account.user_id")
    transactions = relationship(
        "Transaction", back_populates="user", foreign_keys="Transaction.user_id")
    allocations = relationship("Allocation", back_populates="user")
    categories = relationship("Category", back_populates="user")
    budget_entries = relationship("BudgetEntry", back_populates="user")
    email_tokens = relationship(
        "EmailToken",
        back_populates="user",
        cascade="all, delete-orphan",
    )
