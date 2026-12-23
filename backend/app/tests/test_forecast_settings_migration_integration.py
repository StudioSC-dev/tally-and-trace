"""STU-980 AC9: the estimate settings migration. One head with this revision in its
ancestry; on a scratch database, upgrade from the parent, downgrade and upgrade again,
with the three tables, their data-version triggers and no drift from the models. Skips
without a database."""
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
REVISION = "e4b7c9d1a2f6"
PREVIOUS = "c3f5a7e9b1d4"
TABLES = {"estimate_settings", "estimate_left_out_categories", "estimate_entry_choices"}


@pytest.fixture
def scratch_url():
    base = make_url(os.environ["DATABASE_URL"])
    name = f"{base.database}_est_{os.urandom(3).hex()}"
    admin = create_engine(base, isolation_level="AUTOCOMMIT")
    with admin.connect() as c:
        c.execute(text(f'CREATE DATABASE "{name}"'))
    try:
        yield base.set(database=name)
    finally:
        with admin.connect() as c:
            c.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


def _alembic(url, *args):
    env = {**os.environ, "DATABASE_URL": url.render_as_string(hide_password=False)}
    result = subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND_DIR, env=env,
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def _state(url):
    """(the settings tables there, those with the trigger, the alembic version)."""
    engine = create_engine(url)
    try:
        with engine.connect() as c:
            tables = {t for t, in c.execute(text(
                "SELECT tablename FROM pg_tables WHERE schemaname = 'public' "
                "AND tablename LIKE 'estimate%'"))}
            triggered = {t for t, in c.execute(text(
                "SELECT r.relname FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid "
                "WHERE t.tgname = 'data_version_bump' AND r.relname LIKE 'estimate%'"))}
            version = c.execute(text("SELECT version_num FROM alembic_version")).scalar()
            return tables, triggered, version
    finally:
        engine.dispose()


def test_settings_upgrade_downgrade_upgrade(scratch_url):
    from alembic.autogenerate import compare_metadata
    from alembic.config import Config
    from alembic.migration import MigrationContext
    from alembic.script import ScriptDirectory

    import app.main  # noqa: F401  every model registered on Base.metadata
    from app.core.database import Base, include_object

    script = ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))
    (head,) = script.get_heads()
    assert REVISION in {rev.revision for rev in script.walk_revisions("base", head)}
    assert script.get_revision(REVISION).down_revision == PREVIOUS

    url = scratch_url
    _alembic(url, "upgrade", PREVIOUS)
    assert _state(url) == (set(), set(), PREVIOUS)
    _alembic(url, "upgrade", REVISION)
    assert _state(url) == (TABLES, TABLES, REVISION)
    _alembic(url, "downgrade", PREVIOUS)
    assert _state(url) == (set(), set(), PREVIOUS)
    _alembic(url, "upgrade", REVISION)
    assert _state(url) == (TABLES, TABLES, REVISION)

    _alembic(url, "upgrade", "head")
    engine = create_engine(url)
    try:
        with engine.connect() as c:
            diff = compare_metadata(
                MigrationContext.configure(c, opts={"include_object": include_object}),
                Base.metadata)
    finally:
        engine.dispose()
    assert [d for d in diff if "estimate_" in repr(d)] == []
