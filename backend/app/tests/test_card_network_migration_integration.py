"""STU-810: the card network migration (``e3a5c7b9d1f2``).

Runs alembic in a subprocess against a throwaway database made on the same server
as ``DATABASE_URL``. Skips without a database; the single-head check needs none.
"""
import pytest
from sqlalchemy import create_engine, inspect, text

from app.tests.test_minimum_due_rule_integration import BACKEND_DIR, _alembic, scratch_url  # noqa: F401
from app.tests.test_loan_migration_integration import _db_reachable

REVISION = "e3a5c7b9d1f2"
PRECEDING = "d9b3f5a7c2e8"
CHECK = "ck_accounts_card_network"


def test_card_network_revision_is_the_single_head():
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    script = ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))
    assert script.get_revision(REVISION).down_revision == PRECEDING
    assert REVISION in {rev.revision for rev in script.walk_revisions("base", script.get_heads()[0])}


def _state(engine):
    with engine.connect() as c:
        columns = {col["name"] for col in inspect(c).get_columns("accounts")}
        constraints = {row[0] for row in c.execute(text(
            "SELECT conname FROM pg_constraint WHERE conrelid = 'accounts'::regclass"))}
    return "card_network" in columns, CHECK in constraints


def _accounts(engine):
    with engine.connect() as c:
        return c.execute(text(
            "SELECT name, account_type::text FROM accounts ORDER BY id")).all()


@pytest.mark.skipif(not _db_reachable(), reason="no database available")
@pytest.mark.parametrize("start", ["fresh", "seeded_at_preceding"])
def test_card_network_migration_round_trip(scratch_url, start):  # noqa: F811
    engine = create_engine(scratch_url)
    try:
        if start == "fresh":
            _alembic(scratch_url, "upgrade", REVISION)
            assert _state(engine) == (True, True)
            _alembic(scratch_url, "downgrade", PRECEDING)
            assert _state(engine) == (False, False)
            _alembic(scratch_url, "upgrade", "head")
            assert _state(engine) == (True, True)
            return

        _alembic(scratch_url, "upgrade", PRECEDING)
        assert _state(engine) == (False, False)
        with engine.begin() as c:
            uid = c.execute(text(
                "INSERT INTO users (email, password_hash, first_name, last_name) "
                "VALUES ('cn@example.com', 'x', 'C', 'N') RETURNING id")).scalar()
            for name, kind in (("Card", "credit"), ("Bank", "checking")):
                c.execute(text(
                    "INSERT INTO accounts (user_id, name, account_type, balance, currency) "
                    "VALUES (:u, :n, :t, 0, 'PHP')"), {"u": uid, "n": name, "t": kind})
        seeded = _accounts(engine)
        assert seeded == [("Card", "credit"), ("Bank", "checking")]

        _alembic(scratch_url, "upgrade", REVISION)
        assert _state(engine) == (True, True)
        assert _accounts(engine) == seeded
        with engine.connect() as c:
            assert c.execute(text(
                "SELECT count(*) FROM accounts WHERE card_network IS NOT NULL")).scalar() == 0

        _alembic(scratch_url, "downgrade", PRECEDING)
        assert _state(engine) == (False, False)
        assert _accounts(engine) == seeded
    finally:
        engine.dispose()
