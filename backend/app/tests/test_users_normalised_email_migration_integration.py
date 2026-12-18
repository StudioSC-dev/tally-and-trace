"""Migration a97e6a79055d: normalise stored emails and widen uq_users_lower_email (STU-922).

The scratch-database tests run alembic in a subprocess against a throwaway database on
the same server as ``DATABASE_URL``, created and dropped per test. They upgrade only to
this revision, never to ``head``. Upgrade locks ``users``, refuses (naming ids, never an
email, and changing nothing) while two rows share a normalised email, rewrites every
email to its normalised form and redefines the index on that form. AC7 runs on the test
database, already at head. Skips without a database; the revision and model checks need
none.
"""
import os
import secrets
import subprocess
import sys
import time
from pathlib import Path

import pytest
import sqlalchemy as sa
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError

from app.tests.conftest import sw_db_reachable

BACKEND_DIR = Path(__file__).resolve().parents[2]
PREVIOUS = "b8d2f4a6c9e1"
REVISION = "a97e6a79055d"
INDEX = "uq_users_lower_email"
OLD_DEF = "CREATE UNIQUE INDEX uq_users_lower_email ON public.users USING btree (lower((email)::text))"
TRIM = " \t\n\x0b\f\r"
API = "/api/v1"

needs_db = pytest.mark.skipif(not sw_db_reachable(), reason="no database available")


def _script():
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    return ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))


# --- scratch-database helpers (as test_users_lower_email_migration_integration.py) -------

@pytest.fixture
def scratch_url():
    """A brand-new empty database on the test server, dropped afterwards."""
    base = make_url(os.environ["DATABASE_URL"])
    name = f"{base.database}_norm_email_{os.urandom(3).hex()}"
    admin = create_engine(base, isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as c:
            c.execute(text(f'CREATE DATABASE "{name}"'))
        try:
            yield base.set(database=name)
        finally:
            try:
                with admin.connect() as c:
                    c.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
            except Exception as exc:
                raise RuntimeError(f"could not drop scratch database {name!r}; drop it by hand") from exc
    finally:
        admin.dispose()


def _alembic(url, *args):
    env = {**os.environ, "DATABASE_URL": url.render_as_string(hide_password=False)}
    return subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=BACKEND_DIR, env=env, capture_output=True, text=True, timeout=120,
    )


def _ok(url, *args):
    result = _alembic(url, *args)
    assert result.returncode == 0, result.stderr


def _version(conn):
    return conn.execute(text("SELECT version_num FROM alembic_version")).scalar_one()


def _indexdef(conn):
    return conn.execute(text(
        "SELECT indexdef FROM pg_indexes "
        "WHERE schemaname = 'public' AND tablename = 'users' AND indexname = :n"),
        {"n": INDEX}).scalar_one()


def _data_version(conn):
    return conn.execute(text("SELECT version FROM data_version WHERE id = 1")).scalar_one()


def _rows(conn):
    return [dict(r) for r in conn.execute(text("SELECT * FROM users ORDER BY id")).mappings()]


def _insert(engine, email):
    """One user, in its own committed transaction; returns its id."""
    with engine.begin() as c:
        return c.execute(text(
            "INSERT INTO users (email, password_hash, first_name, last_name) "
            "VALUES (:e, 'x', 'Mig', 'Ration') RETURNING id"), {"e": email}).scalar_one()


def _ac2_rows(engine):
    """The AC2 rows, inserted at PREVIOUS: {id: the email expected after the upgrade}."""
    expected = {_insert(engine, "Alice@Example.com"): "alice@example.com"}
    for n, char in enumerate(TRIM, start=1):
        expected[_insert(engine, f"{char}b{n}@example.com{char}")] = f"b{n}@example.com"
    expected[_insert(engine, " In ner@example.com ")] = "in ner@example.com"
    expected[_insert(engine, "\u00a0Nbsp@Example.com")] = "\u00a0nbsp@example.com"
    return expected


def _without_email(rows):
    return [{k: v for k, v in row.items() if k != "email"} for row in rows]


# --- AC1 ---------------------------------------------------------------------------------

def test_alembic_single_head():
    script = _script()
    (head,) = script.get_heads()
    assert REVISION in {rev.revision for rev in script.walk_revisions("base", head)}
    assert script.get_revision(REVISION).down_revision == PREVIOUS


# --- AC2 ---------------------------------------------------------------------------------

@needs_db
def test_migration_backfills_and_redefines_index(scratch_url):
    engine = create_engine(scratch_url)
    try:
        _ok(scratch_url, "upgrade", PREVIOUS)
        expected = _ac2_rows(engine)
        with engine.connect() as c:
            before = _rows(c)
            version_before = _data_version(c)

        _ok(scratch_url, "upgrade", REVISION)
        with engine.connect() as c:
            assert _version(c) == REVISION
            after = _rows(c)
            assert {row["id"]: row["email"] for row in after} == expected
            assert _without_email(after) == _without_email(before)
            assert _data_version(c) == version_before + 1
            assert "btrim" in _indexdef(c)

        for refused in ("ALICE@example.com", "alice@example.com "):
            with pytest.raises(IntegrityError, match=INDEX):
                _insert(engine, refused)
        _insert(engine, "dave@example.com")
        with engine.connect() as c:
            assert "dave@example.com" in {row["email"] for row in _rows(c)}
    finally:
        engine.dispose()


# --- AC3 ---------------------------------------------------------------------------------

@needs_db
def test_migration_refuses_on_collision(scratch_url):
    engine = create_engine(scratch_url)
    emails = ("dup@example.com", "dup@example.com ", "pair@example.com", " Pair@example.com",
              "Solo@Example.com")
    try:
        _ok(scratch_url, "upgrade", PREVIOUS)
        a, b, c_, d, _solo = (_insert(engine, email) for email in emails)
        with engine.connect() as c:
            before = _rows(c)
            definition = _indexdef(c)
            version_before = _data_version(c)
        assert definition == OLD_DEF

        refused = _alembic(scratch_url, "upgrade", REVISION)
        assert refused.returncode != 0
        output = refused.stdout + refused.stderr
        assert f"normalised email collisions between user ids {a}, {b}; {c_}, {d}" in output
        for email in emails:
            assert email.strip().lower() not in output.lower(), "the abort message names an email"
        with engine.connect() as c:
            assert _version(c) == PREVIOUS
            assert _rows(c) == before
            assert _indexdef(c) == OLD_DEF == definition
            assert _data_version(c) == version_before
    finally:
        engine.dispose()


# --- AC4 ---------------------------------------------------------------------------------

@needs_db
def test_upgrade_times_out_behind_a_reader(scratch_url):
    engine = create_engine(scratch_url)
    try:
        _ok(scratch_url, "upgrade", PREVIOUS)
        _insert(engine, "Alice@Example.com")
        _insert(engine, "dup@example.com")
        padded = _insert(engine, "dup@example.com ")
        with engine.connect() as c:
            before = _rows(c)

        reader = engine.connect()
        try:
            reader.begin()
            reader.execute(text("SELECT 1 FROM users LIMIT 1"))
            started = time.monotonic()
            blocked = _alembic(scratch_url, "upgrade", REVISION)
            elapsed = time.monotonic() - started
            assert blocked.returncode != 0
            assert elapsed < 15
            output = blocked.stdout + blocked.stderr
            assert "lock timeout" in output
            assert "collisions" not in output, "the preflight ran before the lock"
            with engine.connect() as c:
                assert _version(c) == PREVIOUS
                assert _rows(c) == before
                assert _indexdef(c) == OLD_DEF
            reader.rollback()
        finally:
            reader.close()

        refused = _alembic(scratch_url, "upgrade", REVISION)
        assert refused.returncode != 0
        assert "normalised email collisions between user ids" in refused.stdout + refused.stderr
        with engine.begin() as c:
            c.execute(text("DELETE FROM users WHERE id = :i"), {"i": padded})
        _ok(scratch_url, "upgrade", REVISION)
        with engine.connect() as c:
            assert _version(c) == REVISION
    finally:
        engine.dispose()


# --- AC5 ---------------------------------------------------------------------------------

@needs_db
def test_upgrade_downgrade_and_upgrade_again(scratch_url):
    engine = create_engine(scratch_url)
    try:
        _ok(scratch_url, "upgrade", PREVIOUS)
        expected = _ac2_rows(engine)

        _ok(scratch_url, "upgrade", REVISION)
        with engine.connect() as c:
            new_def = _indexdef(c)
        assert new_def.startswith("CREATE UNIQUE INDEX uq_users_lower_email ON public.users")
        assert "btrim" in new_def

        _ok(scratch_url, "downgrade", PREVIOUS)
        with engine.connect() as c:
            assert _version(c) == PREVIOUS
            assert _indexdef(c) == OLD_DEF
            assert {row["id"]: row["email"] for row in _rows(c)} == expected

        _ok(scratch_url, "upgrade", REVISION)
        with engine.connect() as c:
            assert _version(c) == REVISION
            assert _indexdef(c) == new_def
    finally:
        engine.dispose()


# --- AC6 ---------------------------------------------------------------------------------

def test_user_model_index_expression():
    from sqlalchemy.dialects import postgresql
    from sqlalchemy.schema import CreateIndex

    from app.models.user import User

    (ix,) = [ix for ix in User.__table__.indexes if ix.name == INDEX]
    assert ix.unique is True
    compiled = str(CreateIndex(ix).compile(dialect=postgresql.dialect()))
    assert compiled.strip() == (
        r"CREATE UNIQUE INDEX uq_users_lower_email ON users (lower(btrim(email, E' \t\n\x0b\f\r')))")


# --- AC7 ---------------------------------------------------------------------------------

@needs_db
def test_token_survives_migration(sw_client):
    from app.core.auth import create_access_token, create_refresh_token
    from app.core.database import SessionLocal
    from app.models.user import CurrencyType, User

    tag = secrets.token_hex(5)
    stored = f"Old.User-{tag}@x.com "
    uid = None
    try:
        db = SessionLocal()
        try:
            user = User(email=stored, password_hash="x", first_name="Old", last_name="Session",
                        is_active=True, is_verified=True, onboarding_completed=False,
                        default_currency=CurrencyType.PHP)
            db.add(user)
            db.flush()
            uid = user.id
            db.commit()
            access = create_access_token({"sub": stored})
            refresh = create_refresh_token(db, user)
        finally:
            db.close()

        def me(token):
            return sw_client.get(f"{API}/auth/me", headers={"Authorization": f"Bearer {token}"})

        r = me(access)
        assert (r.status_code, r.json()["id"]) == (200, uid)

        module = _script().get_revision(REVISION).module
        db = SessionLocal()
        try:
            db.execute(sa.text(module.BACKFILL.text + " AND id = :id"), {"id": uid})
            db.commit()
        finally:
            db.close()
        db = SessionLocal()
        try:
            assert db.execute(text("SELECT email FROM users WHERE id = :i"),
                              {"i": uid}).scalar_one() == f"old.user-{tag}@x.com"
        finally:
            db.close()

        r = me(access)
        assert (r.status_code, r.json()["id"]) == (200, uid)
        r = sw_client.post(f"{API}/auth/refresh", json={"refresh_token": refresh})
        assert r.status_code == 200, r.text
        r = me(r.json()["access_token"])
        assert (r.status_code, r.json()["id"]) == (200, uid)
    finally:
        if uid is not None:
            db = SessionLocal()
            try:
                db.execute(text("DELETE FROM refresh_tokens WHERE user_id = :i"), {"i": uid})
                db.execute(text("DELETE FROM users WHERE id = :i"), {"i": uid})
                db.commit()
            finally:
                db.close()
        sw_client.cookies.clear()
