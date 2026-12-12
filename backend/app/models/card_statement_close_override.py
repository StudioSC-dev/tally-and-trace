from sqlalchemy import CheckConstraint, Column, Date, DateTime, ForeignKey, Integer, UniqueConstraint
from sqlalchemy.sql import func

from app.core.database import Base


class CardStatementCloseOverride(Base):
    """A card statement's close date as the bank printed it (STU-827).

    One row per card and cycle month (``cycle_month``, the first of the month the
    statement closes in). ``close_date`` replaces that month's usual close
    (``billing_cycle_start`` clamped to the month) everywhere a cycle is walked;
    the next statement starts the day after it. It is always in the same month
    (``ck_..._same_month``) and within 7 days of the usual close (checked by the
    service, since it depends on the card's close day). A row always differs
    from the usual close: going back to the usual date deletes the row.
    """
    __tablename__ = "card_statement_close_overrides"
    __table_args__ = (
        CheckConstraint("extract(day from cycle_month) = 1",
                        name="ck_card_statement_close_overrides_first_of_month"),
        CheckConstraint("date_trunc('month', close_date::timestamp)::date = cycle_month",
                        name="ck_card_statement_close_overrides_same_month"),
        UniqueConstraint("account_id", "cycle_month",
                         name="uq_card_statement_close_overrides_account_month"),
    )

    id = Column(Integer, primary_key=True)
    account_id = Column(
        Integer,
        ForeignKey("accounts.id", ondelete="CASCADE",
                   name="fk_card_statement_close_overrides_account_id_accounts"),
        nullable=False,
    )
    cycle_month = Column(Date, nullable=False)
    close_date = Column(Date, nullable=False)
    # Who last set it; null once that user is deleted.
    created_by_actor = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL",
                   name="fk_card_statement_close_overrides_created_by_actor_users"),
        nullable=True,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())
