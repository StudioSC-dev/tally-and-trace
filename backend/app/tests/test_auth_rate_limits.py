"""STU-923: durable rate limits on the five auth routes, through the HTTP layer.

Every test here runs at the default limits on an empty ``auth_rate_events``
(``real_rate_limits``, conftest.py) with the limiter's clock fixed (``rl_clock``). Client
IPs come from ``X-Forwarded-For`` with ``CLIENT_IP_XFF_HOPS = 1``; documentation addresses
only. Mail is mocked: a "send" is a call to the mocked sender. Token creations are counted
by wrapping ``_create_email_token``, because the token table keeps only the latest token
per user and type.

The helpers and fixtures at the top are shared with ``test_rate_limit_store.py``.
"""
import secrets
import threading
from datetime import datetime, timedelta, timezone
from functools import lru_cache

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.pool import QueuePool

from app.tests.conftest import sw_db_reachable

pytestmark = [
    pytest.mark.real_rate_limits,
    pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable"),
]

API = "/api/v1"
PASSWORD = "Password123!"
NEW_PASSWORD = "BrandNewPassword456!"
GENERIC_RESET = {"message": "If that account exists, a reset link has been sent."}
GENERIC_RESEND = {"message": "If that account exists, a verification email has been sent."}
ALREADY_VERIFIED = {"message": "Email is already verified."}
TOO_MANY = {"detail": "Too many requests. Try again later."}
UNAVAILABLE = {"detail": "Service temporarily unavailable"}
BAD_LOGIN = {"detail": "Incorrect email or password"}
BAD_TOKEN = {"detail": "Invalid or expired token"}
EXPIRED_TOKEN = {"detail": "Token has expired"}
TAKEN = {"detail": "Email already registered"}
T0 = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)
WAIT = 30  # seconds: the deadline on every wait and join

IP1, IP2, IP3 = "198.51.100.7", "198.51.100.8", "203.0.113.9"


# --- shared helpers ---------------------------------------------------------------------------

@lru_cache(maxsize=1)
def password_hash() -> str:
    from app.core.auth import get_password_hash

    return get_password_hash(PASSWORD)


def new_email(prefix="rl") -> str:
    return f"{prefix}-{secrets.token_hex(5)}@example.com"


def xff(ip):
    return {"X-Forwarded-For": ip}


def post(client, route, body, ip):
    return client.post(f"{API}/auth/{route}", json=body, headers=xff(ip))


def login(client, email, ip, password=PASSWORD):
    return post(client, "login", {"email": email, "password": password}, ip)


def register_body(email):
    return {"email": email, "password": NEW_PASSWORD, "first_name": "Rate", "last_name": "Probe"}


class Clock:
    """The limiter's clock: fixed until a test moves it."""

    def __init__(self, at=T0):
        self.now = at

    def __call__(self):
        return self.now

    def set(self, at):
        self.now = at

    def advance(self, seconds):
        self.now = self.now + timedelta(seconds=seconds)


@pytest.fixture
def rl_clock(monkeypatch):
    from app.services import rate_limit

    clock = Clock()
    monkeypatch.setattr(rate_limit, "clock", clock)
    return clock


@pytest.fixture
def hops(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "CLIENT_IP_XFF_HOPS", 1)


@pytest.fixture
def client(sw_client, rl_clock, hops):
    return sw_client


def _engine():
    from app.core.database import engine

    return engine


def sql(statement, **params):
    """Run one statement in its own committed transaction; returns the rows, if any."""
    with _engine().begin() as c:
        result = c.execute(text(statement), params)
        return result.fetchall() if result.returns_rows else None


def rows(bucket_like) -> int:
    return sql("SELECT count(*) FROM auth_rate_events WHERE bucket LIKE :b", b=bucket_like)[0][0]


def all_buckets():
    return [b for (b,) in sql("SELECT bucket FROM auth_rate_events ORDER BY id")]


def total_rows() -> int:
    return sql("SELECT count(*) FROM auth_rate_events")[0][0]


def add_rows(bucket, count, at):
    for _ in range(count):
        sql("INSERT INTO auth_rate_events (bucket, created_at) VALUES (:b, :t)", b=bucket, t=at)


def ref(email) -> str:
    from app.core.database import SessionLocal
    from app.core.emails import email_ref

    db = SessionLocal()
    try:
        return email_ref(db, email)
    finally:
        db.close()


def ip_bucket(route, ip):
    return f"{route}:ip:{ip}"


def login_email_bucket(email, ip):
    return f"login:email-ip:{ref(email)}:{ip}"


def mail_bucket(route, email):
    return f"{route}:email:{ref(email)}"


def tokens(user_id, token_type=None) -> int:
    statement = "SELECT count(*) FROM email_tokens WHERE user_id = :u"
    if token_type:
        statement += " AND token_type = :t"
    return sql(statement, u=user_id, t=token_type)[0][0]


def password_hash_of(user_id):
    return sql("SELECT password_hash FROM users WHERE id = :u", u=user_id)[0][0]


def user_ids_for(email):
    return [i for (i,) in sql(
        "SELECT id FROM users WHERE normalize(lower(btrim(email))) = normalize(lower(btrim(:e)))",
        e=email)]


def purge_users(ids):
    if not ids:
        return
    from app.core.database import SessionLocal
    from app.models.category import Category
    from app.models.user import User

    db = SessionLocal()
    try:
        db.query(Category).filter(Category.user_id.in_(ids)).delete(synchronize_session=False)
        db.query(User).filter(User.id.in_(ids)).delete(synchronize_session=False)
        db.commit()
    finally:
        db.close()


@pytest.fixture
def users():
    """``make(active=, verified=)`` inserts a user directly and returns ``(id, email)``;
    ``adopt(email)`` marks a user made through ``register`` for removal. All are removed
    afterwards, categories first."""
    from app.core.database import SessionLocal
    from app.models.user import User

    made, adopted = [], []

    def make(active=True, verified=True, email=None):
        email = email or new_email()
        db = SessionLocal()
        try:
            user = User(email=email, password_hash=password_hash(), first_name="Rate",
                        last_name="Probe", is_active=active, is_verified=verified)
            db.add(user)
            db.commit()
            made.append(user.id)
            return user.id, email
        finally:
            db.close()

    def adopt(email):
        adopted.append(email)

    make.adopt = adopt
    yield make
    ids = list(made)
    for email in adopted:
        ids.extend(user_ids_for(email))
    purge_users(sorted(set(ids)))


@pytest.fixture
def mail(monkeypatch):
    """The mocked sender: a list of the recipients it was called for."""
    sent = []

    def send_email(**payload):
        sent.append(payload["to"])
        return True

    monkeypatch.setattr("app.routers.auth.send_email", send_email)
    return sent


@pytest.fixture
def token_calls(monkeypatch):
    """Every ``_create_email_token`` call, by token type, the real helper still running."""
    from app.routers import auth as auth_router

    calls = []
    real = auth_router._create_email_token

    def wrapped(db, **kwargs):
        calls.append(kwargs["token_type"])
        return real(db, **kwargs)

    monkeypatch.setattr(auth_router, "_create_email_token", wrapped)
    return calls


@pytest.fixture
def hash_calls(monkeypatch):
    """Calls to ``get_password_hash`` and ``verify_password`` made by the auth routes."""
    from app.routers import auth as auth_router

    calls = {"hash": 0, "verify": 0}
    real_hash, real_verify = auth_router.get_password_hash, auth_router.verify_password

    def hashing(value):
        calls["hash"] += 1
        return real_hash(value)

    def verifying(plain, hashed):
        calls["verify"] += 1
        return real_verify(plain, hashed)

    monkeypatch.setattr(auth_router, "get_password_hash", hashing)
    monkeypatch.setattr(auth_router, "verify_password", verifying)
    return calls


def reset_token(user_id, *, expired=False) -> str:
    """A reset token row written directly; returns its value."""
    value = secrets.token_urlsafe(24)
    expires = datetime.now(timezone.utc) + timedelta(hours=-1 if expired else 1)
    sql("INSERT INTO email_tokens (user_id, token, token_type, expires_at) "
        "VALUES (:u, :v, 'reset_password', :e)", u=user_id, v=value, e=expires)
    return value


def run_threads(target, count):
    """``count`` threads behind one barrier; every join has a deadline."""
    barrier = threading.Barrier(count, timeout=WAIT)
    errors = []

    def body(i):
        try:
            barrier.wait()
            target(i)
        except Exception as exc:  # recorded, asserted empty by the caller
            errors.append(exc)

    threads = [threading.Thread(target=body, args=(i,)) for i in range(count)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=WAIT)
    assert not [t for t in threads if t.is_alive()], "a thread is still running"
    return errors


# --- AC1 --------------------------------------------------------------------------------------

def test_login_ip_limit(client):
    for _ in range(10):
        r = login(client, new_email("unknown"), IP1)
        assert r.status_code == 401 and r.json() == BAD_LOGIN
    r = login(client, new_email("unknown"), IP1)
    assert r.status_code == 429
    assert r.json() == TOO_MANY
    assert r.headers["Retry-After"] == "60"
    assert rows(ip_bucket("login", IP1)) == 10


# --- AC2 --------------------------------------------------------------------------------------

def _casings(email):
    local, domain = email.split("@")
    return [email, email.upper(), local.title() + "@" + domain, local.upper() + "@" + domain,
            local.swapcase() + "@" + domain.upper()]


def test_login_email_failure_limit(client, rl_clock, users):
    _, email = users()
    for i, spelling in enumerate(_casings(email)):
        rl_clock.set(T0 + timedelta(seconds=i))
        r = login(client, spelling, IP1, password="Wrong-pass1!")
        assert r.status_code == 401, (spelling, r.text)
    assert rows(login_email_bucket(email, IP1)) == 5
    rl_clock.set(T0 + timedelta(seconds=5))
    r = login(client, email, IP1)  # the right password
    assert r.status_code == 429 and r.json() == TOO_MANY
    assert r.headers["Retry-After"] == str(900 - 5)
    assert rows(login_email_bucket(email, IP1)) == 5

    # Once the oldest failure is 15 minutes old, the right password signs in.
    rl_clock.set(T0 + timedelta(seconds=900))
    r = login(client, email, IP1)
    assert r.status_code == 200, r.text
    assert rows(login_email_bucket(email, IP1)) == 5  # the five failures; nothing added


def test_login_success_does_not_count(client, users):
    cases = [
        (users(), 200, None, IP1),
        (users(active=False), 400, {"detail": "Inactive user"}, IP2),
        (users(verified=False), 400, {"detail": "Email not verified"}, IP3),
    ]
    for (_, email), status, body, ip in cases:
        for _ in range(6):  # more than the email limit
            r = login(client, email, ip)
            assert r.status_code == status, r.text
            if body is not None:
                assert r.json() == body
        assert rows(login_email_bucket(email, ip)) == 0
        assert rows(ip_bucket("login", ip)) == 6


def test_login_failures_do_not_lock_out_other_ips(client, rl_clock, users):
    _, email = users()
    for _ in range(5):
        assert login(client, email, IP1, password="Wrong-pass1!").status_code == 401
    for step in range(1, 4):
        # IP1 keeps (email, IP1) full, refilling each slot as it frees.
        rl_clock.set(T0 + timedelta(seconds=step * 901))
        refilled = 0
        while True:
            r = login(client, email, IP1, password="Wrong-pass1!")
            if r.status_code == 429:
                break
            assert r.status_code == 401
            refilled += 1
        assert refilled == 5
        assert login(client, email, IP1).status_code == 429  # IP1 is locked out
        r = login(client, email, IP2)  # the right password from elsewhere
        assert r.status_code == 200, r.text


# --- AC3 --------------------------------------------------------------------------------------

def _counts(*buckets):
    return [rows(b) for b in buckets]


@pytest.mark.parametrize("scenario", ["ip1_full", "e1_ip1_full", "both_full"])
def test_limits_keyed_independently(client, rl_clock, scenario):
    e1, e2 = new_email("e1"), new_email("e2")
    bad = "Wrong-pass1!"
    if scenario == "ip1_full":
        for _ in range(10):
            assert login(client, new_email("fill"), IP1, bad).status_code == 401
        before = total_rows()
        r = login(client, e1, IP1, bad)
        assert r.status_code == 429
        assert total_rows() == before and rows(login_email_bucket(e1, IP1)) == 0
        r = login(client, e1, IP2, bad)
        assert r.status_code == 401
        assert _counts(ip_bucket("login", IP2), login_email_bucket(e1, IP2)) == [1, 1]
    elif scenario == "e1_ip1_full":
        for _ in range(5):
            assert login(client, e1, IP1, bad).status_code == 401
        assert _counts(ip_bucket("login", IP1), login_email_bucket(e1, IP1)) == [5, 5]
        r = login(client, e1, IP1, bad)
        assert r.status_code == 429
        assert _counts(ip_bucket("login", IP1), login_email_bucket(e1, IP1)) == [6, 5]
        r = login(client, e1, IP2, bad)
        assert r.status_code == 401
        assert _counts(ip_bucket("login", IP2), login_email_bucket(e1, IP2)) == [1, 1]
        r = login(client, e2, IP1, bad)
        assert r.status_code == 401
        assert _counts(ip_bucket("login", IP1), login_email_bucket(e2, IP1)) == [7, 1]
    else:
        for _ in range(5):
            assert login(client, e1, IP1, bad).status_code == 401
        rl_clock.set(T0 + timedelta(seconds=10))
        for _ in range(5):
            assert login(client, new_email("fill"), IP1, bad).status_code == 401
        rl_clock.set(T0 + timedelta(seconds=20))
        r = login(client, e1, IP1, bad)
        assert r.status_code == 429
        assert r.headers["Retry-After"] == "40"  # IP1's, not (e1, IP1)'s 880


# --- AC4 --------------------------------------------------------------------------------------

def test_retry_after(client, rl_clock):
    bucket = ip_bucket("login", IP1)
    add_rows(bucket, 1, T0)
    add_rows(bucket, 9, T0 + timedelta(seconds=30))

    rl_clock.set(T0 + timedelta(seconds=59.8))
    r = login(client, new_email(), IP1)
    assert r.status_code == 429 and r.headers["Retry-After"] == "1"

    rl_clock.set(T0 + timedelta(seconds=1))
    r = login(client, new_email(), IP1)
    assert r.status_code == 429 and r.headers["Retry-After"] == "59"

    # 1.2 s left gives 2: rounded up, not floored and then clamped to 1.
    rl_clock.set(T0 + timedelta(seconds=58.8))
    r = login(client, new_email(), IP1)
    assert r.status_code == 429 and r.headers["Retry-After"] == "2"

    # Exactly at the oldest row's created_at + window: admitted.
    rl_clock.set(T0 + timedelta(seconds=60))
    assert login(client, new_email(), IP1).status_code == 401

    add_rows(ip_bucket("register", IP2), 5, T0)
    add_rows(ip_bucket("reset-password", IP2), 10, T0)
    rl_clock.set(T0 + timedelta(seconds=100))
    r = post(client, "register", register_body(new_email()), IP2)
    assert r.status_code == 429 and r.json() == TOO_MANY and r.headers["Retry-After"] == "3500"
    r = post(client, "reset-password", {"token": "x" * 20, "new_password": NEW_PASSWORD}, IP2)
    assert r.status_code == 429 and r.json() == TOO_MANY and r.headers["Retry-After"] == "3500"


# --- AC5 --------------------------------------------------------------------------------------

MAIL_ROUTES = {
    "forgot-password": (GENERIC_RESET, "RESET_PASSWORD", dict(active=True, verified=True)),
    "resend-verification": (GENERIC_RESEND, "VERIFY_EMAIL", dict(active=True, verified=False)),
}


def _mail_limits(client, users, mail, token_calls, route):
    generic, token_type, eligible = MAIL_ROUTES[route]
    # One email from different IPs: 3 sends, then the generic reply with nothing sent.
    _, email = users(**eligible)
    for i, ip in enumerate(["192.0.2.1", "192.0.2.2", "192.0.2.3"], start=1):
        r = post(client, route, {"email": email}, ip)
        assert r.status_code == 200 and r.json() == generic
        assert len(token_calls) == i and len(mail) == i
    r = post(client, route, {"email": email}, "192.0.2.4")
    assert r.status_code == 200 and r.json() == generic
    assert "retry-after" not in r.headers
    assert len(token_calls) == 3 and len(mail) == 3
    assert rows(mail_bucket(route, email)) == 3

    # One IP, six eligible emails: 5 sends, then the generic reply with nothing sent.
    token_calls.clear()
    mail.clear()
    for i in range(1, 7):
        _, other = users(**eligible)
        r = post(client, route, {"email": other}, IP3)
        assert r.status_code == 200 and r.json() == generic
        assert len(token_calls) == min(i, 5) and len(mail) == min(i, 5)
    assert rows(ip_bucket(route, IP3)) == 5
    from app.models.email_token import EmailTokenType

    assert set(token_calls) == {EmailTokenType[token_type]}


def test_forgot_password_limits(client, users, mail, token_calls):
    _mail_limits(client, users, mail, token_calls, "forgot-password")


def test_resend_limits(client, users, mail, token_calls):
    _mail_limits(client, users, mail, token_calls, "resend-verification")


def _reply(r):
    headers = {k: v for k, v in r.headers.items() if k.lower() != "date"}
    return r.status_code, r.content, headers


@pytest.mark.parametrize("route", sorted(MAIL_ROUTES))
def test_limited_reply_identical(client, users, mail, route):
    generic, _, eligible = MAIL_ROUTES[route]
    unlimited = post(client, route, {"email": new_email("unknown")}, "192.0.2.50")
    assert unlimited.status_code == 200 and unlimited.json() == generic

    # Limited by the email bucket.
    _, email = users(**eligible)
    add_rows(mail_bucket(route, email), 3, T0)
    by_email = post(client, route, {"email": email}, "192.0.2.51")
    # Limited by the IP bucket.
    add_rows(ip_bucket(route, "192.0.2.52"), 5, T0)
    by_ip = post(client, route, {"email": email}, "192.0.2.52")

    assert mail == []
    for limited in (by_email, by_ip):
        assert _reply(limited) == _reply(unlimited)
        assert "retry-after" not in limited.headers


def test_ineligible_skips_email_bucket(client, users, mail, token_calls):
    _, verified = users(verified=True)
    _, inactive = users(active=False)
    _, inactive_unverified = users(active=False, verified=False)
    unknown = new_email("unknown")

    for route, email, body in [
        ("forgot-password", unknown, GENERIC_RESET),
        ("forgot-password", inactive, GENERIC_RESET),
        ("resend-verification", unknown, GENERIC_RESEND),
        ("resend-verification", verified, ALREADY_VERIFIED),
    ]:
        r = post(client, route, {"email": email}, IP1)
        assert r.status_code == 200 and r.json() == body
    assert rows("%:email:%") == 0
    assert token_calls == [] and mail == []

    # Until STU-924, an inactive, unverified account still gets its mail under the limits.
    r = post(client, "resend-verification", {"email": inactive_unverified}, IP2)
    assert r.status_code == 200 and r.json() == GENERIC_RESEND
    assert len(token_calls) == 1 and len(mail) == 1
    assert rows(mail_bucket("resend-verification", inactive_unverified)) == 1


# --- AC6 --------------------------------------------------------------------------------------

def test_register_limit(client, users, mail, token_calls, hash_calls):
    for _ in range(5):
        email = new_email("reg")
        users.adopt(email)
        r = post(client, "register", register_body(email), IP1)
        assert r.status_code == 200, r.text
    assert len(mail) == 5 and len(token_calls) == 5
    mail.clear()
    token_calls.clear()
    hash_calls.update(hash=0, verify=0)

    email = new_email("reg")
    users.adopt(email)
    r = post(client, "register", register_body(email), IP1)
    assert r.status_code == 429 and r.json() == TOO_MANY
    assert user_ids_for(email) == []
    assert token_calls == [] and mail == [] and hash_calls["hash"] == 0


def test_reset_limit(client):
    body = {"token": "x" * 20, "new_password": NEW_PASSWORD}
    for _ in range(10):
        r = post(client, "reset-password", body, IP1)
        assert r.status_code == 400 and r.json() == BAD_TOKEN
    r = post(client, "reset-password", body, IP1)
    assert r.status_code == 429 and r.json() == TOO_MANY and r.headers["Retry-After"] == "3600"


def test_throttled_reset_changes_nothing(client, users, hash_calls):
    user_id, _ = users()
    token = reset_token(user_id)
    before = password_hash_of(user_id)
    token_rows = "SELECT * FROM email_tokens WHERE user_id = :u ORDER BY id"
    tokens_before = [tuple(row) for row in sql(token_rows, u=user_id)]
    assert len(tokens_before) == 1
    add_rows(ip_bucket("reset-password", IP1), 10, T0)
    r = post(client, "reset-password", {"token": token, "new_password": NEW_PASSWORD}, IP1)
    assert r.status_code == 429
    assert password_hash_of(user_id) == before
    assert [tuple(row) for row in sql(token_rows, u=user_id)] == tokens_before  # expiry too
    assert hash_calls["hash"] == 0


# --- AC7 --------------------------------------------------------------------------------------

INVALID = {
    "register": ({"email": "a@example.com", "first_name": "A", "last_name": "B"}, 5),
    "login": ({"password": PASSWORD}, 10),
    "resend-verification": ({"email": "not-an-email"}, 5),
    "forgot-password": ({}, 5),
    "reset-password": ({"token": "x" * 20, "new_password": "abc"}, 10),
}


@pytest.mark.parametrize("state", ["empty", "full"])
@pytest.mark.parametrize("route", sorted(INVALID))
def test_invalid_body_not_counted(client, route, state):
    body, limit = INVALID[route]
    if state == "full":
        add_rows(ip_bucket(route, IP1), limit, T0)
    before = total_rows()
    r = post(client, route, body, IP1)
    assert r.status_code == 422
    assert total_rows() == before


# --- AC8 (routes) -----------------------------------------------------------------------------

def test_concurrent_same_ip(client):
    emails = [new_email("conc") for _ in range(20)]
    statuses = []

    def call(i):
        statuses.append(login(client, emails[i], IP1, "Wrong-pass1!").status_code)

    assert run_threads(call, 20) == []
    assert sorted(statuses) == [401] * 10 + [429] * 10
    assert rows(ip_bucket("login", IP1)) == 10


def test_concurrent_same_email(client, users):
    _, email = users()
    statuses = []

    def call(i):
        statuses.append(login(client, email, IP1, "Wrong-pass1!").status_code)

    assert run_threads(call, 12) == []
    assert sorted(statuses) == [401] * 5 + [429] * 7
    assert rows(ip_bucket("login", IP1)) == 10
    assert rows(login_email_bucket(email, IP1)) == 5


class RecordingQueuePool(QueuePool):
    """A QueuePool that records every checkout failure (and re-raises it)."""

    failures = []

    def _do_get(self):
        try:
            return super()._do_get()
        except Exception as exc:
            type(self).failures.append(exc)
            raise


def test_small_pool_mail_route(client, rl_clock, users, mail, monkeypatch):
    from sqlalchemy.orm import sessionmaker

    from app.core.database import get_db, pin_utc
    from app.main import app
    from app.routers import auth as auth_router
    from app.services import rate_limit

    RecordingQueuePool.failures = []
    small = create_engine(str(_engine().url.render_as_string(hide_password=False)),
                          poolclass=RecordingQueuePool, pool_size=2, max_overflow=0,
                          pool_timeout=3)
    event.listen(small, "begin", pin_utc)
    errors = []
    event.listen(small, "handle_error", lambda ctx: errors.append(ctx.original_exception))
    Small = sessionmaker(autocommit=False, autoflush=False, bind=small)

    def small_db():
        db = Small()
        try:
            yield db
        finally:
            db.close()

    stub_calls = []

    def stub(db, **kwargs):
        db.execute(text("SELECT 1"))
        stub_calls.append(kwargs["token_type"])
        return f"stub-{secrets.token_hex(8)}"

    judge_errors = []
    real_ip, real_email = rate_limit.judge_ip, rate_limit.judge_email

    def spy(real):
        def judged(*args, **kwargs):
            try:
                return real(*args, **kwargs)
            except Exception as exc:
                judge_errors.append(exc)
                raise
        return judged

    _, email = users()
    rate_limit._last_cleanup = rl_clock()  # no cleanup session in this test
    monkeypatch.setattr(rate_limit, "session_factory", Small)
    monkeypatch.setattr(rate_limit, "judge_ip", spy(real_ip))
    monkeypatch.setattr(rate_limit, "judge_email", spy(real_email))
    monkeypatch.setattr(auth_router, "_create_email_token", stub)
    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = small_db
    statuses = []
    try:
        try:
            def call(i):
                r = post(client, "forgot-password", {"email": email}, f"192.0.2.{100 + i}")
                statuses.append((r.status_code, r.json()))

            assert run_threads(call, 8) == []
        finally:
            if previous is None:
                app.dependency_overrides.pop(get_db, None)
            else:
                app.dependency_overrides[get_db] = previous
        assert statuses == [(200, GENERIC_RESET)] * 8
        assert RecordingQueuePool.failures == []
        assert errors == []
        assert judge_errors == []
        assert len(stub_calls) == 3 and len(mail) == 3
        assert rows(mail_bucket("forgot-password", email)) == 3
        assert small.pool.checkedout() == 0
    finally:
        small.dispose()


# --- AC16 -------------------------------------------------------------------------------------

UNTHROTTLED = [
    "register-new", "register-duplicate", "register-demo",
    "login-ok", "login-wrong", "login-inactive", "login-unverified",
    "resend-unknown", "resend-verified", "resend-unverified",
    "forgot-unknown", "forgot-inactive", "forgot-active",
    "reset-invalid", "reset-expired", "reset-valid",
]


@pytest.mark.parametrize("case", UNTHROTTLED)
def test_unthrottled_replies_unchanged(client, users, mail, token_calls, case):
    from app.core.seed import DEMO_EMAIL

    if case.startswith("register"):
        if case == "register-new":
            email = new_email("reg")
        elif case == "register-duplicate":
            _, existing = users()
            email = existing.upper()
        else:
            email = DEMO_EMAIL
        if case == "register-new":
            users.adopt(email)
        r = post(client, "register", register_body(email), IP1)
        if case == "register-new":
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["email"] == email and body["is_verified"] is False
            (user_id,) = user_ids_for(email)
            assert sql("SELECT count(*) FROM tags WHERE user_id = :u AND name = 'Household'",
                       u=user_id)[0][0] == 1
            assert len(mail) == 1 and len(token_calls) == 1
        else:
            assert r.status_code == 400 and r.json() == TAKEN
            assert mail == [] and token_calls == []
        return

    if case.startswith("login"):
        flags = {"login-inactive": dict(active=False), "login-unverified": dict(verified=False)}
        _, email = users(**flags.get(case, {}))
        password = "Wrong-pass1!" if case == "login-wrong" else PASSWORD
        r = login(client, email, IP1, password)
        expected = {
            "login-wrong": (401, BAD_LOGIN),
            "login-inactive": (400, {"detail": "Inactive user"}),
            "login-unverified": (400, {"detail": "Email not verified"}),
        }
        if case == "login-ok":
            from app.core.config import settings

            assert r.status_code == 200
            body = r.json()
            assert body["token_type"] == "bearer" and body["access_token"] and body["refresh_token"]
            assert type(body["expires_in"]) is int
            assert body["expires_in"] == settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60
            assert "tt_refresh" in r.cookies
        else:
            assert (r.status_code, r.json()) == expected[case]
            if case == "login-wrong":
                assert r.headers["WWW-Authenticate"] == "Bearer"
        return

    if case.startswith("resend") or case.startswith("forgot"):
        route = "resend-verification" if case.startswith("resend") else "forgot-password"
        kind = case.split("-")[1]
        flags = {"verified": dict(verified=True), "unverified": dict(verified=False),
                 "inactive": dict(active=False), "active": dict()}
        if kind == "unknown":
            email = new_email("unknown")
        else:
            _, email = users(**flags[kind])
        r = post(client, route, {"email": email}, IP1)
        assert r.status_code == 200
        if kind == "verified":
            assert r.json() == ALREADY_VERIFIED
        else:
            assert r.json() == MAIL_ROUTES[route][0]
        sends = 1 if kind in ("unverified", "active") else 0
        assert len(mail) == sends and len(token_calls) == sends
        return

    user_id, _ = users()
    if case == "reset-invalid":
        token, expected = "x" * 20, (400, BAD_TOKEN)
    elif case == "reset-expired":
        token, expected = reset_token(user_id, expired=True), (400, EXPIRED_TOKEN)
    else:
        token, expected = reset_token(user_id), (200, {"message": "Password updated successfully."})
    before = password_hash_of(user_id)
    r = post(client, "reset-password", {"token": token, "new_password": NEW_PASSWORD}, IP1)
    assert (r.status_code, r.json()) == expected
    assert (password_hash_of(user_id) != before) == (case == "reset-valid")
