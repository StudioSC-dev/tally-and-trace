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
    WRONG_PASSWORD,
    auth_events,
    new_email,
    password_hash_of,
    quiet_client,
    record_text,
    reset_token,
    sql,
)
from app.tests.conftest import sw_db_reachable

# The shared fixtures, by name.
hops = cases.hops
users = cases.users
limiter_rows_removed = cases.limiter_rows_removed
captured = cases.captured
no_cleanup = cases.no_cleanup
rl = cases.rl
rl_clock = cases.rl_clock

pytestmark = [pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
              pytest.mark.usefixtures("limiter_rows_removed")]

NUL, SURROGATE = "\x00", "\ud800"
CHARACTER = {"nul": NUL, "surrogate": SURROGATE}
LOGIN_PASSWORDS = {"nul": ["Pass\x00word123!"], "surrogate": ["Pass\ud800word123!"]}
RESET_PASSWORDS = {"nul": ["BrandNew\x00Password456!"],
                   "surrogate": ["BrandNew\ud800Password456!", "\ud800"]}
BOGUS_TOKEN = "x" * 32
NON_FINITE = "1e999"
# The email validator's message for this address quotes its invalid characters.
QUOTED_EMAIL, QUOTED_CHARACTERS = "a(q)b@example.com", ("(", ")")
FALLBACK_MESSAGE = "Invalid value"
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


def spellings(value: str) -> set:
    """A submitted value as text and as JSON writes it (``ensure_ascii=True``, no quotes)."""
    return {value, json.dumps(value)[1:-1]}


def assert_fallback(r, field, submitted):
    """A fixed-shape 422: every entry is exactly ``type``, ``loc`` and ``msg``; entries for
    other fields carry the static message; no submitted value appears in the body."""
    assert_alike([r])
    detail = r.json()["detail"]
    assert detail and all(set(e) == {"type", "loc", "msg"} for e in detail), detail
    password_errors(r, field)
    for e in detail:
        if e["loc"] != ["body", field]:
            assert e["msg"] == FALLBACK_MESSAGE, e
    for value in submitted:
        for spelling in spellings(value):
            assert spelling.encode("utf-8", "surrogatepass") not in r.content, spelling


def ac_requests(users):
    """Every AC1 to AC3 request, as ``(route, JSON text, password)``."""
    _, verified = users()
    _, unverified = users(verified=False)
    unknown = new_email("login")
    uid, _ = users()
    tokens = [reset_token(uid), BOGUS_TOKEN, reset_token(uid, expired=True)]
    out = []
    for passwords in LOGIN_PASSWORDS.values():
        for password in passwords:
            for email in (verified, unverified, unknown, None):
                out.append(("login", login_text(email, password), password))
    for passwords in RESET_PASSWORDS.values():
        for password in passwords:
            for token in (*tokens, None):
                out.append(("reset-password", reset_text(token, password), password))
    return out


# --- AC1, AC2 ---------------------------------------------------------------------------------

@pytest.mark.parametrize("case", ["nul", "surrogate"])
def test_login_unusable_password_alike(hops, users, case):
    client = quiet_client()
    _, verified = users()
    _, unverified = users(verified=False)
    unknown = new_email("login")
    for password in LOGIN_PASSWORDS[case]:
        responses = [send_raw(client, "login", login_text(email, password))
                     for email in (verified, unverified, unknown)]
        assert_alike(responses)
        for error in password_errors(responses[0], "password"):
            if case == "nul":
                assert error["input"] == password
            else:
                assert set(error) == {"type", "loc", "msg"}

        # With a non-finite number in the email as well.
        mixed = send_raw(client, "login", login_text(None, password))
        assert_fallback(mixed, "password", [password, NON_FINITE])

        if case == "surrogate":
            # With an email whose validator message would quote its characters.
            quoted = send_raw(client, "login", login_text(QUOTED_EMAIL, password))
            assert_fallback(quoted, "password", [password, QUOTED_EMAIL])
            assert not any(c.encode() in quoted.content for c in QUOTED_CHARACTERS)
            (email_error,) = [e for e in quoted.json()["detail"] if e["loc"] == ["body", "email"]]
            assert email_error["msg"] == FALLBACK_MESSAGE


# --- AC3 --------------------------------------------------------------------------------------

@pytest.mark.parametrize("case", ["nul", "surrogate"])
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
        assert_fallback(mixed, "new_password", [password, NON_FINITE])

        assert password_hash_of(uid) == hash_before
        assert sql("SELECT token FROM email_tokens WHERE user_id = :u "
                   "AND token_type = 'reset_password' ORDER BY id", u=uid) == token_rows

    r = send_raw(client, "reset-password", reset_text(valid, NEW_PASSWORD))
    assert r.status_code == 200
    assert password_hash_of(uid) != hash_before


# --- AC4 --------------------------------------------------------------------------------------

def test_unusable_password_event_lines(hops, users, captured):
    client = quiet_client()
    requests = ac_requests(users)
    captured.clear()
    for route, text, _ in requests:
        assert send_raw(client, route, text).status_code == 422
    assert auth_events(captured.records) == []
    texts = [record_text(r) for r in captured.records]
    for _, _, password in requests:
        character = NUL if NUL in password else SURROGATE
        shown = [password.lower(), json.dumps(password)[1:-1].lower()]
        if password != character:
            shown.append(password.replace(character, "a").lower())
        for value in shown:
            assert not any(value in t for t in texts), value

    # Control: an ordinary wrong password writes exactly one line, without the password.
    _, email = users()
    captured.clear()
    r = send_raw(client, "login", login_text(email, WRONG_PASSWORD))
    assert r.status_code == 401
    assert len(auth_events(captured.records)) == 1
    assert not any(WRONG_PASSWORD.lower() in record_text(rec) for rec in captured.records)


# --- AC5 --------------------------------------------------------------------------------------

def total_rows() -> int:
    return sql("SELECT count(*) FROM auth_rate_events")[0][0]


def test_unusable_password_limiter_rows(hops, users, no_cleanup):
    client = quiet_client()
    for route, text, _ in ac_requests(users):
        before = total_rows()
        assert send_raw(client, route, text).status_code == 422
        assert total_rows() == before, text

    # An ordinary 422 is not counted either.
    before = total_rows()
    r = send_raw(client, "reset-password", reset_text(BOGUS_TOKEN, "abc"))
    assert r.status_code == 422
    assert total_rows() == before

    # Control: handled replies are counted (login: ip and email-ip; reset: ip).
    before = total_rows()
    r = send_raw(client, "login", login_text(new_email("login"), WRONG_PASSWORD))
    assert r.status_code == 401
    assert total_rows() == before + 2
    before = total_rows()
    r = send_raw(client, "reset-password", reset_text(BOGUS_TOKEN, NEW_PASSWORD))
    assert r.status_code == 400
    assert total_rows() == before + 1


# --- AC6 --------------------------------------------------------------------------------------

def test_reset_password_responses_unchanged(hops, users):
    client = quiet_client()
    uid, _ = users()
    valid, expired = reset_token(uid), reset_token(uid, expired=True)
    hash_before = password_hash_of(uid)

    bogus_body = b'{"detail":"Invalid or expired token"}'
    r = send_raw(client, "reset-password", reset_text(BOGUS_TOKEN, NEW_PASSWORD))
    assert_reply(r, 400, bogus_body, json_headers(bogus_body))
    assert password_hash_of(uid) == hash_before

    expired_body = b'{"detail":"Token has expired"}'
    r = send_raw(client, "reset-password", reset_text(expired, NEW_PASSWORD))
    assert_reply(r, 400, expired_body, json_headers(expired_body))
    assert password_hash_of(uid) == hash_before

    ok_body = b'{"message":"Password updated successfully."}'
    r = send_raw(client, "reset-password", reset_text(valid, NEW_PASSWORD))
    assert_reply(r, 200, ok_body, json_headers(ok_body))
    assert password_hash_of(uid) != hash_before


@pytest.mark.parametrize("route", ["login", "reset"])
def test_long_password_still_works(hops, users, route):
    from app.core.auth import get_password_hash

    assert len(LONG.encode("utf-8")) == 80
    client = quiet_client()
    uid, email = users()
    if route == "login":
        sql("UPDATE users SET password_hash = :h WHERE id = :u", h=get_password_hash(LONG), u=uid)
    else:
        r = send_raw(client, "reset-password", reset_text(reset_token(uid), LONG))
        assert (r.status_code, r.content) == (200, b'{"message":"Password updated successfully."}')
    r = send_raw(client, "login", login_text(email, LONG))
    assert r.status_code == 200
    assert "tt_refresh" in r.cookies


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
