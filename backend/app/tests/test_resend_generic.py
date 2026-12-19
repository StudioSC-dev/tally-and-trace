"""STU-924: ``resend-verification`` answers every admitted request with the same reply, and
only an active, unverified account gets a token, a send and a row in its email bucket.
``example.com`` emails only."""
import pytest

from app.tests import _auth_event_cases as cases
from app.tests._auth_event_cases import (
    GENERIC_RESEND,
    auth_events,
    faulty_db,
    mail_bucket,
    new_email,
    rows,
    same_headers,
    send,
    tokens,
)
from app.tests.conftest import sw_db_reachable

# The shared fixtures, by name.
captured = cases.captured
hops = cases.hops
sender = cases.sender
token_calls = cases.token_calls
users = cases.users
limiter_rows_removed = cases.limiter_rows_removed

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("limiter_rows_removed")]

STATES = {
    "unknown": (None, "not_found"),
    "inactive-unverified": (dict(active=False, verified=False), "inactive"),
    "inactive-verified": (dict(active=False, verified=True), "inactive"),
    "active-verified": (dict(active=True, verified=True), "verified"),
    "active-unverified": (dict(active=True, verified=False), "sent"),
    # Active and unverified when looked up, changed by another connection at the handoff.
    "deactivated-at-handoff": (dict(active=True, verified=False), "inactive"),
    "verified-at-handoff": (dict(active=True, verified=False), "verified"),
}


@pytest.mark.parametrize("state", list(STATES))
def test_resend_by_account_state(sw_client, hops, sender, captured, users, token_calls, state):
    flags, outcome = STATES[state]
    baseline = send(sw_client, "resend-verification", {"email": new_email("resend-base")})
    assert (baseline.status_code, baseline.json()) == (200, GENERIC_RESEND)
    captured.clear()

    if flags is None:
        user_id, email = None, new_email("resend")
    else:
        user_id, email = users(**flags)
    bucket = mail_bucket("resend-verification", email)
    assert rows(bucket) == 0
    if state.endswith("-at-handoff"):
        with faulty_db(state.split("-")[0], user_id):
            r = send(sw_client, "resend-verification", {"email": email})
    else:
        r = send(sw_client, "resend-verification", {"email": email})

    assert (r.status_code, r.json()) == (200, GENERIC_RESEND)
    same_headers([baseline, r])
    sends = 1 if state == "active-unverified" else 0
    assert len(token_calls) == sends and len(sender.calls) == sends
    if user_id is not None:  # the rows committed, not only the tokens handed out
        assert tokens(user_id, "verify_email") == sends
        assert tokens(user_id) == sends
    # The first eligibility check decides the email bucket.
    admitted = state in ("active-unverified", "deactivated-at-handoff", "verified-at-handoff")
    assert rows(bucket) == (1 if admitted else 0)
    events = auth_events(captured.records)
    assert [(e["event"], e["outcome"]) for e in events] == [("resend", outcome)]
