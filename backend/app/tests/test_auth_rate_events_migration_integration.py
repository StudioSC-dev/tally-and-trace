"""STU-923 AC15: the auth_rate_events migration. One head with this revision in its
ancestry; on scratch databases, upgrade from the parent, downgrade and re-upgrade; and
autogenerate leaves the hand-written table alone. Skips without a database."""
import os
import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from app.tests.conftest import sw_db_reachable

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

BACKEND_DIR = Path(__file__).resolve().parents[2]
REVISION = "c3f5a7e9b1d4"
PREVIOUS = "a97e6a79055d"
TABLE = "auth_rate_events"
INDEXES = {
    "ix_auth_rate_events_bucket_created_at": "(bucket, created_at)",
    "ix_auth_rate_events_created_at": "(created_at)",
}


def _script():
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    return ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))


def test_alembic_single_head():
    script = _script()
    heads = script.get_heads()
    assert len(heads) == 1
    ancestry = {rev.revision for rev in script.walk_revisions("base", heads[0])}
    assert REVISION in ancestry
    assert script.get_revision(REVISION).down_revision == PREVIOUS


@pytest.fixture
def scratch_url():
    """A throwaway database per call, dropped afterwards."""
    base = make_url(os.environ["DATABASE_URL"])
    admin = create_engine(base, isolation_level="AUTOCOMMIT")
    made = []

    def make():
        name = f"{base.database}_rate_{os.urandom(3).hex()}"
        with admin.connect() as c:
            c.execute(text(f'CREATE DATABASE "{name}"'))
        made.append(name)
        return base.set(database=name)

    try:
        yield make
    finally:
        with admin.connect() as c:
            for name in made:
                c.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


def _alembic(url, *args):
    env = {**os.environ, "DATABASE_URL": url.render_as_string(hide_password=False)}
    result = subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND_DIR, env=env,
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    return result.stdout


def _state(url):
    """(table exists, {index name: column list}, alembic version)."""
    engine = create_engine(url)
    try:
        with engine.connect() as c:
            exists = c.execute(text(f"SELECT to_regclass('public.{TABLE}')")).scalar() is not None
            indexes = {}
            for name, definition in c.execute(text(
                    "SELECT indexname, indexdef FROM pg_indexes "
                    "WHERE schemaname = 'public' AND tablename = :t"), {"t": TABLE}):
                indexes[name] = definition[definition.index("("):]
            version = c.execute(text("SELECT version_num FROM alembic_version")).scalar()
            return exists, indexes, version
    finally:
        engine.dispose()


def _columns(url):
    engine = create_engine(url)
    try:
        with engine.connect() as c:
            return {r[0]: (r[1], r[2]) for r in c.execute(text(
                "SELECT column_name, data_type, is_nullable FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = :t"), {"t": TABLE})}
    finally:
        engine.dispose()


def _assert_present(url):
    exists, indexes, version = _state(url)
    assert exists
    assert version == REVISION
    for name, columns in INDEXES.items():
        assert indexes.get(name) == columns, (name, indexes)
    assert _columns(url) == {
        "id": ("bigint", "NO"),
        "bucket": ("text", "NO"),
        "created_at": ("timestamp with time zone", "NO"),
    }


def test_upgrade_and_downgrade(scratch_url):
    url = scratch_url()
    _alembic(url, "upgrade", PREVIOUS)
    exists, indexes, version = _state(url)
    assert not exists and indexes == {} and version == PREVIOUS

    _alembic(url, "upgrade", REVISION)
    _assert_present(url)

    _alembic(url, "downgrade", PREVIOUS)
    exists, indexes, version = _state(url)
    assert not exists and indexes == {} and version == PREVIOUS

    # Re-applying after a downgrade.
    _alembic(url, "upgrade", REVISION)
    _assert_present(url)


def test_autogenerate_ignores_table(scratch_url):
    from alembic.autogenerate import compare_metadata
    from alembic.migration import MigrationContext

    import app.main  # noqa: F401  every model registered on Base.metadata
    from app.core.database import Base, include_object

    url = scratch_url()
    _alembic(url, "upgrade", "head")

    def names(diff):
        flat = []
        for entry in diff:
            for item in (entry if isinstance(entry, list) else [entry]):
                flat.append(repr(item))
        return flat

    engine = create_engine(url)
    try:
        with engine.connect() as c:
            filtered = compare_metadata(
                MigrationContext.configure(c, opts={"include_object": include_object}),
                Base.metadata)
            unfiltered = compare_metadata(MigrationContext.configure(c), Base.metadata)
    finally:
        engine.dispose()

    assert not [d for d in names(filtered) if TABLE in d], filtered
    removed = [d for d in unfiltered if not isinstance(d, list)
               and d[0] == "remove_table" and d[1].name == TABLE]
    assert len(removed) == 1, unfiltered
