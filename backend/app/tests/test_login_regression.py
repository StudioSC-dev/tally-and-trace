"""STU-924: ``login``'s replies are unchanged by the event log (regression).
``example.com`` emails only."""
import pytest

from app.tests import _auth_event_cases as cases
from app.tests._auth_event_cases import (
    BAD_LOGIN,
    PASSWORD,
    WRONG_PASSWORD,
    new_email,
    send,
)
from app.tests.conftest import sw_db_reachable

# The shared fixtures, by name.
hops = cases.hops
users = cases.users
limiter_rows_removed = cases.limiter_rows_removed

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("limiter_rows_removed")]

CASES = {
    "unknown-email": (None, WRONG_PASSWORD, 401, BAD_LOGIN),
    "wrong-password": ({}, WRONG_PASSWORD, 401, BAD_LOGIN),
    "inactive-wrong-password": (dict(active=False), WRONG_PASSWORD, 401, BAD_LOGIN),
    "inactive-right-password": (dict(active=False), PASSWORD, 400, {"detail": "Inactive user"}),
    "unverified-right-password": (dict(verified=False), PASSWORD, 400,
                                  {"detail": "Email not verified"}),
}


@pytest.mark.parametrize("case", list(CASES))
def test_login_responses_unchanged(sw_client, hops, users, case):
    flags, password, status, body = CASES[case]
    email = new_email("login") if flags is None else users(**flags)[1]
    r = send(sw_client, "login", {"email": email, "password": password})
    assert (r.status_code, r.json()) == (status, body)
    if status == 401:
        assert r.headers["WWW-Authenticate"] == "Bearer"
    assert "tt_refresh" not in r.cookies
