"""add twd currency

STU-823: adds ``TWD`` (New Taiwan Dollar) to the ``currencytype`` enum, which every
currency column shares, and seeds its ``fx_rates`` row the way ``e7a3c5f9b2d4`` seeded
the others: the literal value from the provider's file dated 2026-12-04
(``@fawazahmed0/currency-api@2026-12-04``) with the epoch ``fetched_at``, so it is stale
from the start and any real fetch wins the upsert.

Downgrade deletes the seeded row. PostgreSQL cannot drop an enum value, so ``TWD`` stays
in ``currencytype``.

Revision ID: a8c2e4f6b1d9
Revises: f4b6d8a0c2e3
Create Date: 2026-12-05

"""
from datetime import date, datetime, timezone
from decimal import Decimal

from alembic import op
import sqlalchemy as sa

revision = "a8c2e4f6b1d9"
down_revision = "f4b6d8a0c2e3"
branch_labels = None
depends_on = None

SEED_SOURCE = "seed currency-api 2026-12-04"
SEED_AS_OF = date(2026, 12, 4)
SEED_FETCHED_AT = datetime(1970, 1, 1, tzinfo=timezone.utc)
SEED_PER_USD = Decimal("32.93744191")


def upgrade() -> None:
    # ADD VALUE IF NOT EXISTS is safe inside a transaction on PostgreSQL 12+ as long as
    # the new value isn't used in the same transaction (it isn't here: fx_rates.currency
    # is CHAR(3), not the enum).
    op.execute("ALTER TYPE currencytype ADD VALUE IF NOT EXISTS 'TWD'")
    op.execute(
        sa.text(
            "INSERT INTO fx_rates (currency, per_usd, as_of, fetched_at, source) "
            "VALUES ('TWD', :per_usd, :as_of, :fetched_at, :source) "
            "ON CONFLICT (currency) DO NOTHING"
        ).bindparams(per_usd=SEED_PER_USD, as_of=SEED_AS_OF,
                     fetched_at=SEED_FETCHED_AT, source=SEED_SOURCE)
    )


def downgrade() -> None:
    op.execute(
        sa.text("DELETE FROM fx_rates WHERE currency = 'TWD' AND source = :source")
        .bindparams(source=SEED_SOURCE)
    )
    # The delete queued the data version's deferred bump (app/core/data_version.py): run it
    # now, so a later downgrade in this transaction can drop its table.
    op.execute("SET CONSTRAINTS ALL IMMEDIATE")
    # NOTE: PostgreSQL cannot DROP individual enum values, so 'TWD' is left in
    # currencytype on downgrade. Removing it would require recreating the type.
