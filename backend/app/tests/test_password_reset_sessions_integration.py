"""STU-1036: who stays signed in, through the HTTP layer.

Requests that meet each run in their own thread, on their own connection. Nothing
sleeps, and every wait has a limit.
"""
import threading

import pytest

from app.tests import _auth_event_cases as cases
from app.tests._auth_event_cases import send
from app.tests.conftest import sw_db_reachable
from app.tests.test_auth_rate_limits import API, PASSWORD, WAIT

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

# Shared fixtures, used here by name.
users = cases.users
hops = cases.hops

BAD_REFRESH = {"detail": "Invalid or expired refresh token"}


# --- requests ---------------------------------------------------------------------------------

@pytest.fixture
def client(sw_client, hops):
    return sw_client


def login(client, email, password=PASSWORD):
    return send(client, "login", {"email": email, "password": password})


def sign_in(client, email, password=PASSWORD) -> str:
    """Sign in and return the refresh token."""
    r = login(client, email, password)
    assert r.status_code == 200, r.text
    return r.json()["refresh_token"]


def refresh(client, token):
    return client.post(f"{API}/auth/refresh", json={"refresh_token": token})


def assert_signed_in(client, token) -> str:
    """The token still refreshes; returns the one that replaces it."""
    r = refresh(client, token)
    assert r.status_code == 200, r.text
    return r.json()["refresh_token"]


# --- taking turns -----------------------------------------------------------------------------

class InBackground:
    """One request in its own thread."""

    def __init__(self, call):
        self.response = self.error = None
        self.finished = threading.Event()

        def body():
            try:
                self.response = call()
            except BaseException as exc:  # raised again in ``result``
                self.error = exc
            finally:
                self.finished.set()

        threading.Thread(target=body, daemon=True).start()

    def result(self):
        assert self.finished.wait(WAIT), "the request is still running"
        if self.error is not None:
            raise self.error
        return self.response


def test_one_refresh_wins(client, users, monkeypatch):
    from app.core import auth as auth_core

    _, email = users()
    token = sign_in(client, email)
    both_have_read = threading.Barrier(2, timeout=WAIT)
    real_read = auth_core._get_valid_refresh
    first_reads, guard = [], threading.Lock()

    def read_together(db, value):
        record = real_read(db, value)
        with guard:
            first = db not in first_reads
            first_reads.append(db)
        if first:  # each request's first read, before it asks for the row
            assert record is not None
            both_have_read.wait()
        return record

    with monkeypatch.context() as m:
        m.setattr(auth_core, "_get_valid_refresh", read_together)
        requests = [InBackground(lambda: refresh(client, token)) for _ in range(2)]
        won, lost = sorted((r.result() for r in requests), key=lambda r: r.status_code)
    assert (won.status_code, lost.status_code) == (200, 401)
    assert lost.json() == BAD_REFRESH
    assert_signed_in(client, won.json()["refresh_token"])
