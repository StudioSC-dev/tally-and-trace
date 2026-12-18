"""The api_tokens migration (STU-198, AC1): one head, upgrade from an empty database and
from the previous head, a downgrade of one step, and the table's ownership and unique-hash
rules. Skips without a database."""
import hashlib
import os
import subprocess
import sys
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError

from app.tests.conftest import sw_db_reachable

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

BACKEND_DIR = Path(__file__).resolve().parents[2]
REVISION = "b8d2f4a6c9e1"
PARENT = "e2f4a6c8b0d3"
# Postgres SQLSTATEs.
UNIQUE, NOT_NULL, FOREIGN_KEY, CHECK = "23505", "23502", "23503", "23514"
COLUMNS = {"id", "user_id", "name", "token_hash", "scopes", "expires_at", "revoked_at",
           "last_used_at", "created_at"}


def _script():
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    return ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))


def test_alembic_has_one_head():
    script = _script()
    (head,) = script.get_heads()
    assert REVISION in {rev.revision for rev in script.walk_revisions("base", head)}
    assert script.get_revision(REVISION).down_revision == PARENT


@pytest.fixture
def scratch_url():
    """A throwaway database per call, dropped afterwards."""
    base = make_url(os.environ["DATABASE_URL"])
    admin = create_engine(base, isolation_level="AUTOCOMMIT")
    made = []

    def make():
        name = f"{base.database}_tok_{os.urandom(3).hex()}"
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


def _has_table(url) -> bool:
    engine = create_engine(url)
    try:
        with engine.connect() as c:
            return c.execute(text("SELECT to_regclass('public.api_tokens')")).scalar() is not None
    finally:
        engine.dispose()


def _version(url) -> str:
    engine = create_engine(url)
    try:
        with engine.connect() as c:
            return c.execute(text("SELECT version_num FROM alembic_version")).scalar()
    finally:
        engine.dispose()


def test_migration_upgrades_from_empty_and_from_previous_head(scratch_url):
    empty = scratch_url()
    _alembic(empty, "upgrade", REVISION)
    assert _has_table(empty)
    assert _version(empty) == REVISION

    previous = scratch_url()
    _alembic(previous, "upgrade", PARENT)
    assert not _has_table(previous)
    _alembic(previous, "upgrade", REVISION)
    assert _has_table(previous)
    assert _version(previous) == REVISION


def test_migration_downgrade_removes_the_table(scratch_url):
    url = scratch_url()
    _alembic(url, "upgrade", REVISION)
    assert _has_table(url)
    _alembic(url, "downgrade", "-1")
    assert not _has_table(url)
    assert _version(url) == PARENT
    _alembic(url, "upgrade", "head")
    assert _has_table(url)


def _sha(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def test_api_tokens_table_enforces_ownership_and_unique_hashes():
    """On the suite's own database, upgraded to head. Everything runs in one transaction
    that is rolled back, with a savepoint around each insert that must fail."""
    engine = create_engine(os.environ["DATABASE_URL"])
    try:
        with engine.connect() as c:
            cols = {r[0]: r[1] for r in c.execute(text(
                "SELECT column_name, is_nullable FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = 'api_tokens'"))}
            assert set(cols) == COLUMNS
            assert cols["user_id"] == "NO" and cols["token_hash"] == "NO"
            assert cols["revoked_at"] == "YES" and cols["last_used_at"] == "YES"
            c.rollback()

            trans = c.begin()
            try:
                user_id = c.execute(text(
                    "INSERT INTO users (email, password_hash, first_name, last_name, is_active) "
                    "VALUES (:e, 'x', 'Tok', 'Owner', true) RETURNING id"),
                    {"e": f"tok-{os.urandom(4).hex()}@example.com"}).scalar()
                other_user = c.execute(text(
                    "INSERT INTO users (email, password_hash, first_name, last_name, is_active) "
                    "VALUES (:e, 'x', 'Tok', 'Other', true) RETURNING id"),
                    {"e": f"tok-{os.urandom(4).hex()}@example.com"}).scalar()
                missing_user = c.execute(text("SELECT COALESCE(MAX(id), 0) + 1000 FROM users")).scalar()

                def insert(uid, token_hash, scopes="read"):
                    c.execute(text(
                        "INSERT INTO api_tokens (user_id, name, token_hash, scopes, expires_at) "
                        "VALUES (:u, 'n', :h, :s, now() + :d)"),
                        {"u": uid, "h": token_hash, "s": scopes, "d": timedelta(days=90)})

                def refused(code, uid, token_hash, scopes="read"):
                    sp = c.begin_nested()
                    with pytest.raises(IntegrityError) as caught:
                        insert(uid, token_hash, scopes)
                    sp.rollback()
                    assert caught.value.orig.pgcode == code

                insert(user_id, _sha("tt_one"))
                insert(user_id, _sha("tt_two"), "read,write")
                assert c.execute(text("SELECT count(*) FROM api_tokens WHERE user_id = :u"),
                                 {"u": user_id}).scalar() == 2
                refused(UNIQUE, user_id, _sha("tt_one"))           # a duplicate hash
                refused(UNIQUE, other_user, _sha("tt_one"))        # the same hash, another user
                refused(NOT_NULL, None, _sha("tt_three"))          # no user
                refused(FOREIGN_KEY, missing_user, _sha("tt_four"))  # a user that does not exist
                refused(CHECK, user_id, _sha("tt_five"), "write")  # an unsupported scope set
                refused(CHECK, user_id, "tt_plain_value")          # not a SHA-256 hex digest
                created = c.execute(text(
                    "SELECT created_at IS NOT NULL FROM api_tokens WHERE token_hash = :h"),
                    {"h": _sha("tt_one")}).scalar()
                assert created is True
            finally:
                trans.rollback()
    finally:
        engine.dispose()
