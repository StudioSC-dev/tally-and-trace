from sqlalchemy import (
    CheckConstraint,
    Column,
    Integer,
    SmallInteger,
    String,
    Text,
    Numeric,
    Enum,
    DateTime,
    Boolean,
    ForeignKey,
    text,
)
from sqlalchemy.sql import func
from sqlalchemy.orm import relationship
from app.core.database import Base
from app.models.user import CurrencyType
from app.models.transaction import RecurrenceFrequency
import enum


class BudgetEntryType(str, enum.Enum):
    INCOME = "income"
    EXPENSE = "expense"


def _enum_values(enum_cls):
    return [member.value for member in enum_cls]


class BudgetEntry(Base):
    __tablename__ = "budget_entries"
    __table_args__ = (
        CheckConstraint("anchor_day BETWEEN 1 AND 31",
                        name="ck_budget_entries_anchor_day_range"),
        CheckConstraint("billing_kind IN ('subscription','bill')",
                        name="ck_budget_entries_billing_kind"),
        CheckConstraint("final_amount IS NULL OR final_amount > 0",
                        name="ck_budget_entries_final_amount_positive"),
        CheckConstraint("archive_state IS NULL OR archive_state IN ('archived', 'kept')",
                        name="ck_budget_entries_archive_state"),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    entry_type = Column(
        Enum(BudgetEntryType, values_callable=_enum_values, name="budgetentrytype"),
        nullable=False,
    )
    name = Column(String(150), nullable=False, index=True)
    description = Column(Text, nullable=True)

    amount = Column(Numeric(15, 2), nullable=False)
    # The last occurrence's amount when it differs (STU-658): a card installment split
    # from its total bills the rounding difference on its last payment, as the banks
    # do. Null: every occurrence is ``amount``. Only on an entry with a finite count
    # (``end_mode`` "after_occurrences"); read through ``forecast.occurrence_amount``.
    final_amount = Column(Numeric(15, 2), nullable=True)
    currency = Column(Enum(CurrencyType), nullable=False, default=CurrencyType.PHP)
    cadence = Column(
        Enum(RecurrenceFrequency, values_callable=_enum_values, name="recurrencefrequency"),
        nullable=False,
        default=RecurrenceFrequency.MONTHLY,
    )
    next_occurrence = Column(DateTime, nullable=False)
    lead_time_days = Column(Integer, nullable=False, default=0)
    # Only used when cadence == SEMI_MONTHLY: the two days-of-month it fires on.
    # Stored so the pair can be changed per entry; defaults to the 1st and 15th.
    semi_monthly_day_1 = Column(Integer, nullable=False, default=1)
    semi_monthly_day_2 = Column(Integer, nullable=False, default=15)
    # Month-family cadences only (monthly, quarterly, semi-annual, annual).
    # ``day_rule`` "last_weekday" is the last Mon-Fri of the month; otherwise
    # ``anchor_day`` (1-31) is the intended day, clamped to each month's length
    # so it never drifts. Both null: the legacy schedule, stepping from the
    # current date's day.
    anchor_day = Column(SmallInteger, nullable=True)
    day_rule = Column(String(20), nullable=True)
    end_mode = Column(String(20), nullable=False, default="indefinite")
    end_date = Column(DateTime, nullable=True)
    max_occurrences = Column(Integer, nullable=True)
    # Installments only: charges already paid before this entry existed (e.g. imported
    # from a spreadsheet) that have no linked transaction. Added to the linked-transaction
    # count so "n of m" reads the real paid count without fabricating historical rows.
    occurrences_paid_offset = Column(
        Integer, nullable=False, default=0, server_default=text("0")
    )

    # Open-ended card expenses: "subscription" or "bill". Null is unset (the kind is
    # then derived, see services/recurring_kinds.py).
    billing_kind = Column(String(16), nullable=True)

    # Card installments (STU-343 Plan B). ``installment_reviewed_at`` is the settlement
    # status (set by the review, or on create for a new installment dated from today);
    # ``auto_post_enabled`` is the scheduling flag and, on a card installment, is
    # never true without it. It is the one settlement flag (services/recurring_kinds.py
    # ``settlement``).
    auto_post_enabled = Column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    installment_reviewed_at = Column(DateTime(timezone=True), nullable=True)
    # A finished card installment's archive choice (STU-826, services/archive.py):
    # "archived" (Archive), "kept" (Unarchive: never archived automatically) or null
    # (automatic: archived once Manila's month is past the last payment's).
    archive_state = Column(String(16), nullable=True)

    account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    # UC1: secondary funding source — payments draw from account_id first, overflow here.
    overflow_account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    # Recurring transfer: when set, occurrences move money from account_id to this
    # (non-credit) account and materialise as transfer transactions.
    transfer_to_account_id = Column(Integer, ForeignKey("accounts.id"), nullable=True)
    category_id = Column(Integer, ForeignKey("categories.id"), nullable=True)
    allocation_id = Column(Integer, ForeignKey("allocations.id"), nullable=True)

    is_active = Column(Boolean, default=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    user = relationship("User", back_populates="budget_entries")
    account = relationship("Account", back_populates="budget_entries", foreign_keys=[account_id])
    overflow_account = relationship("Account", foreign_keys=[overflow_account_id])
    transfer_to_account = relationship("Account", foreign_keys=[transfer_to_account_id])
    category = relationship("Category", back_populates="budget_entries")
    allocation = relationship("Allocation", back_populates="budget_entries")
    transactions = relationship(
        "Transaction",
        back_populates="budget_entry",
        foreign_keys="Transaction.budget_entry_id",
    )

    @property
    def installment_reviewed(self) -> bool:
        return self.installment_reviewed_at is not None

