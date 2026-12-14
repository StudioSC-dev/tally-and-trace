"""STU-903: the tag kind, dates and archive state migration (``e2f4a6c8b0d3``).

Runs alembic in a subprocess against a throwaway database made on the same server
as ``DATABASE_URL``. Skips without a database; the lineage check needs none.
"""
import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError

from app.tests.test_minimum_due_rule_integration import BACKEND_DIR, _alembic, scratch_url  # noqa: F401
from app.tests.test_loan_migration_integration import _db_reachable

REVISION = "e2f4a6c8b0d3"
PRECEDING = "d7e9f1a3b5c8"
NEW_COLUMNS = {"kind", "starts_on", "ends_on", "archive_state", "archived_at"}
CHECKS = {"ck_tags_kind", "ck_tags_archive_state"}


def test_tag_kind_revision_descends_from_replay_meta():
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    script = ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))
    assert script.get_revision(REVISION).down_revision == PRECEDING
    assert len(script.get_heads()) == 1
    assert REVISION in {rev.revision for rev in script.walk_revisions("base", script.get_heads()[0])}


def _state(engine):
    with engine.connect() as c:
        columns = {col["name"] for col in inspect(c).get_columns("tags")}
        constraints = {row[0] for row in c.execute(text(
            "SELECT conname FROM pg_constraint WHERE conrelid = 'tags'::regclass"))}
    return NEW_COLUMNS & columns, CHECKS & constraints


def _tags(engine):
    with engine.connect() as c:
        return c.execute(text(
            "SELECT id, user_id, name, color, is_system FROM tags ORDER BY id")).all()


def _new_fields(engine, tag_id):
    with engine.connect() as c:
        return tuple(c.execute(text(
            "SELECT kind, starts_on, ends_on, archive_state, archived_at FROM tags "
            "WHERE id = :t"), {"t": tag_id}).one())


@pytest.mark.skipif(not _db_reachable(), reason="no database available")
def test_tag_kind_migration_round_trip(scratch_url):  # noqa: F811
    engine = create_engine(scratch_url)
    try:
        _alembic(scratch_url, "upgrade", PRECEDING)
        assert _state(engine) == (set(), set())
        # A user's own tag and their Household tag, written in the preceding schema.
        with engine.begin() as c:
            uid = c.execute(text(
                "INSERT INTO users (email, password_hash, first_name, last_name) "
                "VALUES ('tk@example.com', 'x', 'T', 'K') RETURNING id")).scalar()
            c.execute(text(
                "INSERT INTO tags (user_id, name, color, is_system) VALUES "
                "(:u, 'Household', NULL, true), (:u, 'Taiwan Trip', '#2563EB', false)"),
                {"u": uid})
        seeded = _tags(engine)
        assert [tuple(r)[2:] for r in seeded] == [
            ("Household", None, True), ("Taiwan Trip", "#2563EB", False)]

        _alembic(scratch_url, "upgrade", REVISION)
        assert _state(engine) == (NEW_COLUMNS, CHECKS)
        assert _tags(engine) == seeded
        for tag_id, *_ in seeded:
            assert _new_fields(engine, tag_id) == ("long_lived", None, None, None, None)
        # A raw insert naming no kind (as backfill_household_tags does) is long-lived.
        with engine.begin() as c:
            later = c.execute(text(
                "INSERT INTO tags (user_id, name) VALUES (:u, 'Later') RETURNING id"),
                {"u": uid}).scalar()
        assert _new_fields(engine, later)[0] == "long_lived"
        with engine.begin() as c:
            c.execute(text("DELETE FROM tags WHERE id = :t"), {"t": later})

        trip = seeded[1][0]
        with engine.begin() as c:
            c.execute(text(
                "UPDATE tags SET kind = 'temporary', starts_on = '2027-02-01', "
                "ends_on = '2027-02-11' WHERE id = :t"), {"t": trip})
        for value in (None, "archived", "kept"):
            with engine.begin() as c:
                c.execute(text("UPDATE tags SET archive_state = :v WHERE id = :t"),
                          {"v": value, "t": trip})
            assert _new_fields(engine, trip)[3] == value
        with pytest.raises(IntegrityError, match="ck_tags_kind"):
            with engine.begin() as c:
                c.execute(text("UPDATE tags SET kind = 'forever' WHERE id = :t"), {"t": trip})
        with pytest.raises(IntegrityError, match="ck_tags_archive_state"):
            with engine.begin() as c:
                c.execute(text("UPDATE tags SET archive_state = 'hidden' WHERE id = :t"),
                          {"t": trip})
        assert _new_fields(engine, trip)[0] == "temporary"
        assert _new_fields(engine, trip)[3] == "kept"

        _alembic(scratch_url, "downgrade", PRECEDING)
        assert _state(engine) == (set(), set())
        assert _tags(engine) == seeded
    finally:
        engine.dispose()
