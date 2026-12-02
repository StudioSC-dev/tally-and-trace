"""add bank to accounts

STU-814: ``accounts.bank`` stores which bank or e-wallet an account belongs to, one of
18 keys. It is nullable, so every existing account keeps null, and ``ck_accounts_bank``
refuses any other value. A cash account may not hold one; the API enforces that, as it
does for the card network.

Revision ID: f4b6d8a0c2e3
Revises: e3a5c7b9d1f2
Create Date: 2026-12-02

"""
from alembic import op
import sqlalchemy as sa

revision = "f4b6d8a0c2e3"
down_revision = "e3a5c7b9d1f2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("accounts", sa.Column("bank", sa.String(16), nullable=True))
    op.create_check_constraint(
        "ck_accounts_bank", "accounts",
        "bank IS NULL OR bank IN "
        "('bdo', 'bpi', 'metrobank', 'unionbank', 'security_bank', 'rcbc', 'landbank', "
        "'pnb', 'chinabank', 'eastwest', 'aub', 'gotyme', 'gcash', 'maya', 'hsbc', "
        "'cimb', 'tonik', 'maribank')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_accounts_bank", "accounts", type_="check")
    op.drop_column("accounts", "bank")
