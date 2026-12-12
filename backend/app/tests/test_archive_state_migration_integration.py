"""STU-826: the budget-entry archive state migration (``b7d9f1a3c5e7``).

Runs alembic in a subprocess against a throwaway database made on the same server
as ``DATABASE_URL``. Skips without a database; the lineage check needs none.
"""
import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError

from app.tests.test_minimum_due_rule_integration import BACKEND_DIR, _alembic, scratch_url  # noqa: F401
from app.tests.test_loan_migration_integration import _db_reachable

REVISION = "b7d9f1a3c5e7"
PRECEDING = "a8c2e4f6b1d9"
CHECK = "ck_budget_entries_archive_state"


def test_archive_state_revision_descends_from_bank():
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    script = ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))
    assert script.get_revision(REVISION).down_revision == PRECEDING
    assert len(script.get_heads()) == 1
    assert REVISION in {rev.revision for rev in script.walk_revisions("base", script.get_heads()[0])}


def _state(engine):
    with engine.connect() as c:
        columns = {col["name"] for col in inspect(c).get_columns("budget_entries")}
        constraints = {row[0] for row in c.execute(text(
            "SELECT conname FROM pg_constraint WHERE conrelid = 'budget_entries'::regclass"))}
    return "archive_state" in columns, CHECK in constraints


def _entries(engine):
    with engine.connect() as c:
        return c.execute(text(
            "SELECT id, name, end_mode, max_occurrences, is_active FROM budget_entries "
            "ORDER BY id")).all()


@pytest.mark.skipif(not _db_reachable(), reason="no database available")
def test_archive_state_migration_round_trip(scratch_url):  # noqa: F811
    engine = create_engine(scratch_url)
    try:
        _alembic(scratch_url, "upgrade", PRECEDING)
        assert _state(engine) == (False, False)
        # A finished card installment, written in the preceding schema.
        with engine.begin() as c:
            uid = c.execute(text(
                "INSERT INTO users (email, password_hash, first_name, last_name) "
                "VALUES ('ar@example.com', 'x', 'A', 'R') RETURNING id")).scalar()
            card = c.execute(text(
                "INSERT INTO accounts (user_id, name, account_type, balance, currency) "
                "VALUES (:u, 'Card', 'credit', 0, 'PHP') RETURNING id"), {"u": uid}).scalar()
            c.execute(text(
                "INSERT INTO budget_entries (user_id, entry_type, name, amount, currency, "
                "cadence, next_occurrence, lead_time_days, semi_monthly_day_1, "
                "semi_monthly_day_2, end_mode, max_occurrences, account_id, is_active) "
                "VALUES (:u, 'expense', 'Tablet', 5000, 'PHP', 'monthly', "
                "'2026-12-10', 0, 1, 15, 'after_occurrences', 0, :a, false)"),
                {"u": uid, "a": card})
        seeded = _entries(engine)
        assert [tuple(r)[1:] for r in seeded] == [("Tablet", "after_occurrences", 0, False)]
        entry_id = seeded[0][0]

        _alembic(scratch_url, "upgrade", REVISION)
        assert _state(engine) == (True, True)
        assert _entries(engine) == seeded
        with engine.connect() as c:
            assert c.execute(text("SELECT archive_state FROM budget_entries WHERE id = :e"),
                             {"e": entry_id}).scalar() is None

        for value in (None, "archived", "kept"):
            with engine.begin() as c:
                c.execute(text("UPDATE budget_entries SET archive_state = :v WHERE id = :e"),
                          {"v": value, "e": entry_id})
            with engine.connect() as c:
                assert c.execute(text("SELECT archive_state FROM budget_entries WHERE id = :e"),
                                 {"e": entry_id}).scalar() == value
        with pytest.raises(IntegrityError, match=CHECK):
            with engine.begin() as c:
                c.execute(text("UPDATE budget_entries SET archive_state = 'hidden' "
                               "WHERE id = :e"), {"e": entry_id})
        with engine.connect() as c:
            assert c.execute(text("SELECT archive_state FROM budget_entries WHERE id = :e"),
                             {"e": entry_id}).scalar() == "kept"

        _alembic(scratch_url, "downgrade", PRECEDING)
        assert _state(engine) == (False, False)
        assert _entries(engine) == seeded
    finally:
        engine.dispose()
