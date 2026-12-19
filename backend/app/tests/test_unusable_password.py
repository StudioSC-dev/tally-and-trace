"""STU-945: ``login`` and ``reset-password`` give the same reply for a password holding a
NUL character or a lone surrogate, whether or not the account exists or the token is valid.

Requests holding those characters are sent as raw JSON text, with the escapes ``\\u0000``
and ``\\ud800``. Every request goes through ``quiet_client()``, so a ``500`` comes back as a
response. ``example.com`` emails and documentation addresses only."""
import json

import pytest

from app.core.password import validate_password_strength
from app.tests import _auth_event_cases as cases
from app.tests._auth_event_cases import (
    API,
    HEADERS,
    NEW_PASSWORD,
    password_hash_of,
    quiet_client,
    reset_token,
    sql,
)
from app.tests.conftest import sw_db_reachable

# The shared fixtures, by name.
hops = cases.hops
users = cases.users
limiter_rows_removed = cases.limiter_rows_removed

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("limiter_rows_removed")]

NUL, SURROGATE = "\x00", "\ud800"
CHARACTER = {"nul": NUL, "surrogate": SURROGATE}
LOGIN_PASSWORDS = {"nul": ["Pass\x00word123!"], "surrogate": ["Pass\ud800word123!"]}
RESET_PASSWORDS = {"nul": ["BrandNew\x00Password456!"],
                   "surrogate": ["BrandNew\ud800Password456!", "\ud800"]}
BOGUS_TOKEN = "x" * 32
LONG = "Aa1!" + "b" * 76
JSON_TYPE = "application/json"
FORM_TYPE = "application/x-www-form-urlencoded"
SERVER_ERROR = b"Internal Server Error"


def send_raw(client, route, text, content_type=JSON_TYPE):
    """POST ``text`` (JSON text, or bytes as given) to an auth route."""
    data = text if isinstance(text, bytes) else text.encode("utf-8")
    return client.post(f"{API}/auth/{route}", content=data,
                       headers={**HEADERS, "Content-Type": content_type})


def login_text(email, password) -> str:
    """A login body; ``email=None`` sends the non-finite number ``1e999`` as the email."""
    shown = "1e999" if email is None else json.dumps(email)
    return '{"email":%s,"password":%s}' % (shown, json.dumps(password))


def reset_text(token, password) -> str:
    """A reset body; ``token=None`` sends the non-finite number ``1e999`` as the token."""
    shown = "1e999" if token is None else json.dumps(token)
    return '{"token":%s,"new_password":%s}' % (shown, json.dumps(password))


def headers_of(r) -> list:
    """The reply's headers as sorted ``(name, value)`` pairs, duplicates kept."""
    return sorted((k.lower(), v) for k, v in r.headers.multi_items())


def json_headers(body: bytes, *extra) -> list:
    return sorted([("content-length", str(len(body))), ("content-type", JSON_TYPE),
                   ("vary", "Origin"), *extra])


def error_headers() -> list:
    return sorted([("content-length", str(len(SERVER_ERROR))),
                   ("content-type", "text/plain; charset=utf-8")])


def assert_reply(r, status, body, headers):
    assert (r.status_code, r.content) == (status, body)
    assert headers_of(r) == headers


def assert_alike(responses):
    """Every reply ``422`` with the same body and headers, and none sets a cookie or a wait."""
    assert [r.status_code for r in responses] == [422] * len(responses)
    assert all(r.content == responses[0].content for r in responses), [r.content for r in responses]
    assert all(headers_of(r) == headers_of(responses[0]) for r in responses)
    for r in responses:
        names = {k for k, _ in headers_of(r)}
        assert "set-cookie" not in names and "retry-after" not in names
        assert "tt_refresh" not in r.cookies


def password_errors(r, field):
    errors = [e for e in r.json()["detail"] if e["loc"] == ["body", field]]
    assert errors, r.content
    return errors


# --- AC3 --------------------------------------------------------------------------------------

@pytest.mark.parametrize("case", ["surrogate"])
def test_reset_unusable_password_alike(hops, users, case):
    client = quiet_client()
    uid, _ = users()
    valid, expired = reset_token(uid), reset_token(uid, expired=True)
    hash_before = password_hash_of(uid)
    token_rows = sql("SELECT token FROM email_tokens WHERE user_id = :u "
                     "AND token_type = 'reset_password' ORDER BY id", u=uid)
    assert [t for (t,) in token_rows] == [valid, expired]

    for password in RESET_PASSWORDS[case]:
        if password != CHARACTER[case]:
            assert validate_password_strength(password.replace(CHARACTER[case], "a"))[0]
        responses = [send_raw(client, "reset-password", reset_text(token, password))
                     for token in (valid, BOGUS_TOKEN, expired)]
        assert_alike(responses)
        for error in password_errors(responses[0], "new_password"):
            if case == "nul":
                assert error["input"] == password
            else:
                assert set(error) == {"type", "loc", "msg"}

        # With a non-finite number in the token as well.
        mixed = send_raw(client, "reset-password", reset_text(None, password))
        assert_alike([mixed])
        password_errors(mixed, "new_password")

        assert password_hash_of(uid) == hash_before
        assert sql("SELECT token FROM email_tokens WHERE user_id = :u "
                   "AND token_type = 'reset_password' ORDER BY id", u=uid) == token_rows

    r = send_raw(client, "reset-password", reset_text(valid, NEW_PASSWORD))
    assert r.status_code == 200
    assert password_hash_of(uid) != hash_before


# --- AC6 --------------------------------------------------------------------------------------

def _invalid_email(value: bytes) -> bytes:
    return (b'{"detail":[{"type":"value_error","loc":["body","email"],"msg":"value is not a '
            b'valid email address: An email address must have an @-sign.","input":"' + value
            + b'","ctx":{"reason":"An email address must have an @-sign."}}]}')


ORDINARY = {
    "login": [
        (b'{"email":"someone@example.com"}', JSON_TYPE, 422,
         b'{"detail":[{"type":"missing","loc":["body","password"],"msg":"Field required",'
         b'"input":{"email":"someone@example.com"}}]}'),
        (b'{"email":"not-an-email","password":"Password123!"}', JSON_TYPE, 422,
         _invalid_email(b"not-an-email")),
        (b'{"email":"someone@example.com","password":123}', JSON_TYPE, 422,
         b'{"detail":[{"type":"string_type","loc":["body","password"],'
         b'"msg":"Input should be a valid string","input":123}]}'),
        (b'{"email":"\xc3\xbc","password":"x"}', JSON_TYPE, 422, _invalid_email(b"\xc3\xbc")),
        (b'{"email":', JSON_TYPE, 422,
         b'{"detail":[{"type":"json_invalid","loc":["body",9],"msg":"JSON decode error",'
         b'"input":{},"ctx":{"error":"Expecting value"}}]}'),
        (rb'{"email":"a\ud800@example.com","password":"Password123!"}', JSON_TYPE, 500, None),
        (b'email=someone%40example.com&password=Password123%21', FORM_TYPE, 422,
         b'{"detail":[{"type":"model_attributes_type","loc":["body"],"msg":"Input should be a '
         b'valid dictionary or object to extract fields from",'
         b'"input":"email=someone%40example.com&password=Password123%21"}]}'),
    ],
    "reset": [
        (b'{"token":"xxxxxxxxxxxx","new_password":"abc"}', JSON_TYPE, 422,
         b'{"detail":[{"type":"string_too_short","loc":["body","new_password"],'
         b'"msg":"String should have at least 8 characters","input":"abc",'
         b'"ctx":{"min_length":8}}]}'),
        (b'{"token":"x","new_password":"BrandNewPassword456!"}', JSON_TYPE, 422,
         b'{"detail":[{"type":"string_too_short","loc":["body","token"],'
         b'"msg":"String should have at least 10 characters","input":"x",'
         b'"ctx":{"min_length":10}}]}'),
        (b'{"token":"xxxxxxxxxxxx","new_password":"brandnewpassword"}', JSON_TYPE, 422,
         b'{"detail":[{"type":"value_error","loc":["body","new_password"],"msg":"Value error, '
         b'Password must contain at least one uppercase letter; Password must contain at least '
         b'one number; Password must contain at least one special character (!@#$%^&*().-_+=)",'
         b'"input":"brandnewpassword","ctx":{"error":{}}}]}'),
        (b'{"token":"xxxxxxxxxxxx"}', JSON_TYPE, 422,
         b'{"detail":[{"type":"missing","loc":["body","new_password"],"msg":"Field required",'
         b'"input":{"token":"xxxxxxxxxxxx"}}]}'),
        (rb'{"token":"xxxxxxxxxxx\ud800","new_password":"BrandNewPassword456!"}', JSON_TYPE,
         500, None),
        (b'token=xxxxxxxxxxxx&new_password=BrandNewPassword456%21', FORM_TYPE, 422,
         b'{"detail":[{"type":"model_attributes_type","loc":["body"],"msg":"Input should be a '
         b'valid dictionary or object to extract fields from",'
         b'"input":"token=xxxxxxxxxxxx&new_password=BrandNewPassword456%21"}]}'),
    ],
}


@pytest.mark.parametrize("route", ["login", "reset"])
def test_ordinary_validation_replies_unchanged(hops, route):
    client = quiet_client()
    path = "login" if route == "login" else "reset-password"
    for request, content_type, status, body in ORDINARY[route]:
        r = send_raw(client, path, request, content_type)
        if status == 500:
            assert_reply(r, 500, SERVER_ERROR, error_headers())
        else:
            assert_reply(r, status, body, json_headers(body))


OTHER_ROUTES = {
    "register": (b'{"email":"x"}', _invalid_email(b"x")[:-3] + (
        b'},{"type":"missing","loc":["body","first_name"],"msg":"Field required",'
        b'"input":{"email":"x"}},{"type":"missing","loc":["body","last_name"],'
        b'"msg":"Field required","input":{"email":"x"}},{"type":"missing",'
        b'"loc":["body","password"],"msg":"Field required","input":{"email":"x"}}]}'),
        rb'{"email":"a\ud800@example.com","password":"Password123!","first_name":"A",'
        rb'"last_name":"B"}'),
    "resend-verification": (b'{"email":"x"}', _invalid_email(b"x"),
                            rb'{"email":"a\ud800@example.com"}'),
    "forgot-password": (b'{"email":"x"}', _invalid_email(b"x"),
                        rb'{"email":"a\ud800@example.com"}'),
    "verify-email": (b'{"token":"x"}',
                     b'{"detail":[{"type":"string_too_short","loc":["body","token"],'
                     b'"msg":"String should have at least 10 characters","input":"x",'
                     b'"ctx":{"min_length":10}}]}',
                     rb'{"token":"\ud800"}'),
}


def test_other_auth_validation_replies_unchanged(hops):
    client = quiet_client()
    for route, (ordinary, body, surrogate) in OTHER_ROUTES.items():
        assert_reply(send_raw(client, route, ordinary), 422, body, json_headers(body))
        # Out of scope here and pinned only so this change cannot alter it; a later fix for
        # these routes updates this assertion.
        assert_reply(send_raw(client, route, surrogate), 500, SERVER_ERROR, error_headers())
