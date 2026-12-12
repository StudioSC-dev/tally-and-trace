"""STU-823: the TWD currency migration (``a8c2e4f6b1d9``).

Runs alembic in a subprocess against a throwaway database made on the same server
as ``DATABASE_URL``. Skips without a database; the single-head check needs none.
"""
from datetime import datetime, timezone
from decimal import Decimal

import pytest
from sqlalchemy import create_engine, text

from app.tests.conftest import API, sw_db_reachable, sw_post
from app.tests.test_minimum_due_rule_integration import BACKEND_DIR, _alembic, scratch_url  # noqa: F401
from app.tests.test_loan_migration_integration import _db_reachable

REVISION = "a8c2e4f6b1d9"
PRECEDING = "f4b6d8a0c2e3"
SEED_SOURCE = "seed currency-api 2026-12-04"
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def test_twd_revision_descends_from_bank_on_the_single_head():
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    script = ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))
    assert script.get_revision(REVISION).down_revision == PRECEDING
    (head,) = script.get_heads()
    assert REVISION in {rev.revision for rev in script.walk_revisions("base", head)}


def _labels(engine):
    with engine.connect() as c:
        return [row[0] for row in c.execute(text(
            "SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid "
            "WHERE t.typname = 'currencytype' ORDER BY e.enumsortorder"))]


def _twd_rows(engine):
    with engine.connect() as c:
        return c.execute(text(
            "SELECT per_usd, as_of, fetched_at, source FROM fx_rates "
            "WHERE currency = 'TWD'")).all()


@pytest.mark.skipif(not _db_reachable(), reason="no database available")
def test_twd_migration_round_trip(scratch_url):  # noqa: F811
    engine = create_engine(scratch_url)
    try:
        _alembic(scratch_url, "upgrade", PRECEDING)
        before = _labels(engine)
        assert "TWD" not in before and before[-1] == "SGD"
        assert _twd_rows(engine) == []

        _alembic(scratch_url, "upgrade", REVISION)
        assert _labels(engine) == [*before, "TWD"]
        ((per_usd, as_of, fetched_at, source),) = _twd_rows(engine)
        assert (per_usd, as_of.isoformat(), fetched_at, source) == (
            Decimal("32.93744191"), "2026-12-04", EPOCH, SEED_SOURCE)

        with engine.begin() as c:
            uid = c.execute(text(
                "INSERT INTO users (email, password_hash, first_name, last_name, default_currency) "
                "VALUES ('twd@example.com', 'x', 'T', 'W', 'TWD') RETURNING id")).scalar()
            aid = c.execute(text(
                "INSERT INTO accounts (user_id, name, account_type, balance, currency) "
                "VALUES (:u, 'Taipei', 'checking', 0, 'TWD') RETURNING id"), {"u": uid}).scalar()
            c.execute(text(
                "INSERT INTO transactions (user_id, account_id, transaction_type, amount, currency, "
                "original_amount, original_currency, description, transaction_date, is_posted) "
                "VALUES (:u, :a, 'debit', 100, 'PHP', 1000, 'TWD', 'Night market', now(), false)"),
                {"u": uid, "a": aid})
        with engine.connect() as c:
            assert c.execute(text(
                "SELECT original_currency::text FROM transactions")).scalar_one() == "TWD"
            assert c.execute(text(
                "SELECT currency::text FROM accounts")).scalar_one() == "TWD"

        with engine.begin() as c:
            c.execute(text("DELETE FROM transactions"))
            c.execute(text("DELETE FROM accounts"))
            c.execute(text("DELETE FROM users"))
        _alembic(scratch_url, "downgrade", PRECEDING)
        assert _twd_rows(engine) == []
        assert _labels(engine) == [*before, "TWD"]  # PostgreSQL cannot drop an enum value
        _alembic(scratch_url, "upgrade", REVISION)
        assert len(_twd_rows(engine)) == 1
    finally:
        engine.dispose()


@pytest.mark.skipif(not _db_reachable(), reason="no database available")
def test_twd_seed_does_not_overwrite_an_existing_row(scratch_url):  # noqa: F811
    engine = create_engine(scratch_url)
    try:
        _alembic(scratch_url, "upgrade", PRECEDING)
        with engine.begin() as c:
            c.execute(text(
                "INSERT INTO fx_rates (currency, per_usd, as_of, fetched_at, source) "
                "VALUES ('TWD', 33, '2026-12-05', now(), 'currency-api')"))
        _alembic(scratch_url, "upgrade", REVISION)
        ((per_usd, as_of, _, source),) = _twd_rows(engine)
        assert (per_usd, as_of.isoformat(), source) == (Decimal("33"), "2026-12-05", "currency-api")
        _alembic(scratch_url, "downgrade", PRECEDING)
        assert len(_twd_rows(engine)) == 1  # not the seed row, so it stays
    finally:
        engine.dispose()


@pytest.mark.skipif(not sw_db_reachable(), reason="no database available")
def test_foreign_unposted_charge_in_twd_is_accepted_and_returned(sw_client, sw_people):
    me = sw_people()
    account = sw_post(sw_client, me, "/accounts/", {
        "name": "Peso checking", "account_type": "checking", "currency": "PHP",
        "balance": 0})["id"]
    created = sw_post(sw_client, me, "/transactions/", {
        "account_id": account, "transaction_type": "debit", "amount": 1000,
        "currency": "PHP", "projected_amount": 1000, "projected_currency": "TWD",
        "description": "Taipei night market", "transaction_date": "2026-11-08T00:00:00",
        "is_posted": False})
    assert created["projected_currency"] == "TWD"

    r = sw_client.get(f"{API}/transactions/{created['id']}", headers=me["headers"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["projected_currency"], body["projected_amount"], body["is_posted"]) == (
        "TWD", 1000, False)
