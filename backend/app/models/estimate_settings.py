from sqlalchemy import CheckConstraint, Column, ForeignKey, Integer, String

from app.core.database import Base


class EstimateSetting(Base):
    """One person's saved mode and adjustment of the spending estimate (STU-980). No row
    means the defaults, "default" and 0."""
    __tablename__ = "estimate_settings"
    __table_args__ = (
        CheckConstraint("mode IN ('on', 'off', 'default')", name="ck_estimate_settings_mode"),
        CheckConstraint("adjust BETWEEN -30 AND 30", name="ck_estimate_settings_adjust"),
    )

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    mode = Column(String(7), nullable=False, server_default="default")
    adjust = Column(Integer, nullable=False, server_default="0")


class EstimateLeftOutCategory(Base):
    """A category one person leaves out of their spending estimate."""
    __tablename__ = "estimate_left_out_categories"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    category_id = Column(Integer, ForeignKey("categories.id", ondelete="CASCADE"),
                         primary_key=True, index=True)


class EstimateEntryChoice(Base):
    """One person's choice for one transaction: keep it in their spending estimate, or
    leave it out."""
    __tablename__ = "estimate_entry_choices"
    __table_args__ = (
        CheckConstraint("choice IN ('keep', 'leave_out')", name="ck_estimate_entry_choices_choice"),
    )

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    transaction_id = Column(Integer, ForeignKey("transactions.id", ondelete="CASCADE"),
                            primary_key=True, index=True)
    choice = Column(String(9), nullable=False)
