"""STU-924: no email, password, token or token link in any ``app.*`` log record written
while handling the five auth routes, and the three ``send_email`` lines carry no recipient.

The boundary is the ticket's: records from loggers under ``app.`` plus the event line.
Uvicorn, Sentry and driver exception text are outside it. ``example.com`` emails only.
"""
import logging

import pytest

from app.tests import _auth_event_cases as cases
from app.tests._auth_event_cases import (
    EVENT_CASES,
    FAILURE_CASES,
    NEW_PASSWORD,
    PASSWORD,
    WRONG_PASSWORD,
    record_text,
    ref,
    run_event_case,
    run_failure_case,
    sql,
)
from app.tests.conftest import sw_db_reachable

# The shared fixtures, by name.
captured = cases.captured
hops = cases.hops
sender = cases.sender
users = cases.users
limiter_rows_removed = cases.limiter_rows_removed


@pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")
@pytest.mark.usefixtures("limiter_rows_removed")
def test_no_secrets_in_logs(sw_client, hops, sender, captured, users, monkeypatch):
    from app.routers import auth as auth_router

    created = []
    real_token = auth_router._create_email_token

    def recording(db, **kwargs):
        value = real_token(db, **kwargs)
        created.append(value)
        return value

    monkeypatch.setattr(auth_router, "_create_email_token", recording)
    written = []
    real_reset_token = cases.reset_token

    def writing(user_id, **kwargs):
        value = real_reset_token(user_id, **kwargs)
        written.append(value)
        return value

    monkeypatch.setattr(cases, "reset_token", writing)

    emails, login_secrets = [], []
    runs = [(run_event_case, case) for case in EVENT_CASES]
    runs += [(run_failure_case, case) for case in FAILURE_CASES]
    for runner, case in runs:
        with pytest.MonkeyPatch.context() as mp:
            c = runner(case, sw_client, users, sender, mp, privacy=True)
        assert c.response.status_code == c.status, (case, c.response.text)
        emails.extend(c.emails)
        if case == "login-ok":
            body = c.response.json()
            login_secrets += [body["access_token"], body["refresh_token"],
                              c.response.cookies.get("tt_refresh")]

    user_ids = [i for (i,) in sql(
        "SELECT id FROM users WHERE lower(email) = ANY(:e)", e=[e.lower() for e in emails])]
    stored = [t for (t,) in sql("SELECT token FROM email_tokens WHERE user_id = ANY(:u)",
                                u=user_ids)]

    secrets_ = {e.lower() for e in emails}
    secrets_ |= {PASSWORD, NEW_PASSWORD, WRONG_PASSWORD}
    secrets_ |= set(created) | set(stored) | set(written)
    secrets_ |= {"token=", "/reset-password?", "/verify-email?"}
    secrets_ |= {ref(e) for e in emails}
    secrets_ |= {s for s in login_secrets if s}
    secrets_ = {s.lower() for s in secrets_}
    assert created and written and login_secrets

    app_records = [r for r in captured.records if r.name.startswith("app.")]
    leaks = [(r.name, s) for r in app_records for s in secrets_ if s in record_text(r)]
    assert leaks == []
    # Something was there to scan: the helper's warning, and the raising sender ran.
    assert [r for r in app_records if r.name == "app.routers.auth"]
    assert sender.raised > 0


def test_send_email_lines(monkeypatch, caplog):
    """The three changed ``send_email`` lines, with the provider patched (no network, no
    database)."""
    from app.core.config import settings
    from app.services import email as email_service

    monkeypatch.setattr(settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(settings, "RESEND_FROM_EMAIL", "noreply@example.com")
    # send_email sets the SDK's module-level key; registered here so teardown restores it.
    monkeypatch.setattr(email_service.resend, "api_key", getattr(email_service.resend, "api_key", None),
                        raising=False)
    caplog.set_level(logging.DEBUG)
    caplog.set_level(logging.DEBUG, logger="app.services.email")
    to = "user@example.com"

    def run(provider):
        caplog.clear()
        monkeypatch.setattr(email_service.resend.Emails, "send", provider)
        result = email_service.send_email(to=[to], subject="s", html_body="<p>b</p>")
        records = [r for r in caplog.records if r.name == "app.services.email"]
        assert len(records) == 1, records
        assert not [r for r in caplog.records if to in record_text(r)]
        return result, records[0]

    result, record = run(lambda params: {"id": "x"})
    assert result is True
    assert (record.levelno, record.getMessage()) == (logging.INFO, "Email sent")

    result, record = run(lambda params: None)
    assert result is False
    assert (record.levelno, record.getMessage()) == (
        logging.WARNING, "Email send failed: empty provider result")

    def raising(params):
        raise RuntimeError(f"bad {to} token=abc")

    result, record = run(raising)
    assert result is False
    assert (record.levelno, record.getMessage()) == (
        logging.ERROR, "Email send failed: RuntimeError")
    assert record.exc_info is None
