"""add card network to accounts

STU-810: ``accounts.card_network`` stores which network a credit card is on
(visa, mastercard, amex, jcb, unionpay or discover). It is nullable, so every
existing account keeps null, and ``ck_accounts_card_network`` refuses any other
value. Only credit accounts may hold one; the API enforces that, as it does for
the loan terms.

Revision ID: e3a5c7b9d1f2
Revises: d9b3f5a7c2e8
Create Date: 2026-12-01

"""
from alembic import op
import sqlalchemy as sa

revision = "e3a5c7b9d1f2"
down_revision = "d9b3f5a7c2e8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("accounts", sa.Column("card_network", sa.String(16), nullable=True))
    op.create_check_constraint(
        "ck_accounts_card_network", "accounts",
        "card_network IS NULL OR card_network IN "
        "('visa', 'mastercard', 'amex', 'jcb', 'unionpay', 'discover')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_accounts_card_network", "accounts", type_="check")
    op.drop_column("accounts", "card_network")
