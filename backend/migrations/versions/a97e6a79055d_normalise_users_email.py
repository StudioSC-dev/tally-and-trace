"""normalise stored emails and widen uq_users_lower_email to ignore whitespace

STU-922, the second step after STU-920 (which made the email lookups ignore case and
surrounding whitespace). Upgrade rewrites every ``users.email`` to its normalised form,
``lower(btrim(email, E' \\t\\n\\x0b\\f\\r'))``, and redefines ``uq_users_lower_email`` on
that expression under the same name, so two users can no longer share a normalised
email. The new index refuses everything the old ``lower(email)`` one refused.

Locks: upgrade first sets ``lock_timeout = '5s'`` and takes ``ACCESS EXCLUSIVE`` on
``users`` (the index swap's ``DROP INDEX`` needs it anyway). It holds that lock until
Alembic commits, which blocks reads as well as writes on ``users``. The 5 s bound
applies to each lock acquisition, not to the migration as a whole. While the lock is
being waited for, new requests that touch ``users`` queue behind it. A request that
already holds a lock on ``users`` and then needs a stronger one (``login`` reads the
user, then writes ``last_login`` before committing) can be delayed, and if Postgres
resolves a deadlock, one side is cancelled. Once the lock is granted, those requests
wait until commit: through the preflight, the backfill, the index rebuild and the
commit. No duration is promised.

Abort: if two or more users share a normalised email, upgrade raises naming the row
ids of every such group (never an email) and changes nothing. If the lock is not
granted within 5 s, Postgres cancels the statement and nothing changes. Either way the
build fails and the old deploy keeps serving: resolve the collisions if any, then rerun
the deploy. ``SET LOCAL`` lasts until the transaction ends, so any later migration in
the same ``alembic upgrade`` also runs with the 5 s bound on each lock it takes.

Side effect: the ``data_version_bump`` statement trigger on ``users`` fires for the
backfill ``UPDATE`` (even when it changes no row) and advances
``data_version.version`` by one at commit.

Downgrade: takes the same bounded lock and restores the ``lower(email)`` index. It
leaves emails normalised; it does not restore their old case or whitespace.

Stored form vs comparison form: the index is on the stored form above. STU-920's
lookups compare the NFC form of it (``app/core/emails.py``), which this index does not
serve and does not enforce; ``register`` refuses comparison-form duplicates.

Revision ID: a97e6a79055d
Revises: b8d2f4a6c9e1
Create Date: 2026-12-18

"""
from alembic import op
import sqlalchemy as sa

revision = "a97e6a79055d"
down_revision = "b8d2f4a6c9e1"
branch_labels = None
depends_on = None

INDEX = "uq_users_lower_email"
NORMALISED = r"lower(btrim(email, E' \t\n\x0b\f\r'))"  # raw: Postgres decodes the E-string

# One row per normalised email held by more than one user: those users' ids, lowest
# first, groups ordered by their lowest id. Ids only, so the abort names no email.
COLLISIONS = sa.text(
    f"SELECT array_agg(id ORDER BY id) FROM users GROUP BY {NORMALISED} "
    "HAVING count(*) > 1 ORDER BY min(id)")
# Loaded by the AC7 test through the revision module.
BACKFILL = sa.text(f"UPDATE users SET email = {NORMALISED} WHERE email <> {NORMALISED}")


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("SET LOCAL lock_timeout = '5s'"))
    bind.execute(sa.text("LOCK TABLE users IN ACCESS EXCLUSIVE MODE"))
    groups = bind.execute(COLLISIONS).scalars().all()
    if groups:
        listed = "; ".join(", ".join(str(i) for i in ids) for ids in groups)
        raise RuntimeError(
            f"{INDEX}: refusing to upgrade: normalised email collisions between user ids "
            f"{listed}. Nothing was changed."
        )
    bind.execute(BACKFILL)
    op.drop_index(INDEX, table_name="users")
    op.create_index(INDEX, "users", [sa.text(NORMALISED)], unique=True)


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("SET LOCAL lock_timeout = '5s'"))
    bind.execute(sa.text("LOCK TABLE users IN ACCESS EXCLUSIVE MODE"))
    op.drop_index(INDEX, table_name="users")
    op.create_index(INDEX, "users", [sa.text("lower(email)")], unique=True)
