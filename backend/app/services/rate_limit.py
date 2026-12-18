"""Durable rate limits for the five auth routes (STU-923).

A judgement decides one request against one bucket, ``<route>:<kind>:<key>``, stored as
rows of ``auth_rate_events`` (one row per admitted judgement). Each judgement runs on its
own short session, never the request's:

1. ``SET LOCAL lock_timeout = '2s'``;
2. for an email judgement, the email ref (``app.core.emails.email_ref``);
3. ``pg_advisory_xact_lock(930, hashtext(bucket))``, which serialises every decision on
   the bucket across processes, an empty bucket included;
4. the clock, read after the lock;
5. count the rows inside the window; at the limit, reject and write nothing, otherwise
   insert one row and admit;
6. commit, which releases the lock.

Any failure from opening the session to the commit raises ``LimiterUnavailable``: the
routes fail closed. After a committed judgement, ``maybe_cleanup`` deletes rows older
than the longest window, at most once per 5 minutes per process; it never raises.

Routes call this module's functions through the module, so a test patches one place.
"""
import logging
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Callable, Optional, Tuple

from sqlalchemy import text

from app.core import emails
from app.core.config import settings
from app.core.time import utc_now

logger = logging.getLogger(__name__)

LIMIT_NS = 930
CLEANUP_NS = 931
CLEANUP_EVERY = timedelta(minutes=5)
BATCH = 1000

# (route, kind) -> (limit setting, window setting); read on every judgement.
LIMITS = {
    ("login", "ip"): ("RATE_LIMIT_LOGIN_IP_LIMIT", "RATE_LIMIT_LOGIN_IP_WINDOW_SECONDS"),
    ("login", "email"): ("RATE_LIMIT_LOGIN_EMAIL_LIMIT", "RATE_LIMIT_LOGIN_EMAIL_WINDOW_SECONDS"),
    ("register", "ip"): ("RATE_LIMIT_REGISTER_IP_LIMIT", "RATE_LIMIT_REGISTER_IP_WINDOW_SECONDS"),
    ("resend-verification", "ip"): ("RATE_LIMIT_RESEND_VERIFICATION_IP_LIMIT",
                                    "RATE_LIMIT_RESEND_VERIFICATION_IP_WINDOW_SECONDS"),
    ("resend-verification", "email"): ("RATE_LIMIT_RESEND_VERIFICATION_EMAIL_LIMIT",
                                       "RATE_LIMIT_RESEND_VERIFICATION_EMAIL_WINDOW_SECONDS"),
    ("forgot-password", "ip"): ("RATE_LIMIT_FORGOT_PASSWORD_IP_LIMIT",
                                "RATE_LIMIT_FORGOT_PASSWORD_IP_WINDOW_SECONDS"),
    ("forgot-password", "email"): ("RATE_LIMIT_FORGOT_PASSWORD_EMAIL_LIMIT",
                                   "RATE_LIMIT_FORGOT_PASSWORD_EMAIL_WINDOW_SECONDS"),
    ("reset-password", "ip"): ("RATE_LIMIT_RESET_PASSWORD_IP_LIMIT",
                               "RATE_LIMIT_RESET_PASSWORD_IP_WINDOW_SECONDS"),
}

_throttle = threading.Lock()
_last_cleanup: Optional[datetime] = None


class LimiterUnavailable(Exception):
    """A judgement's database work failed; the route fails closed."""


@dataclass(frozen=True)
class Decision:
    admitted: bool
    retry_after: Optional[int]  # whole seconds, on a rejection
    row_id: Optional[int]  # the admitted row
    bucket: str
    ref: Optional[str]  # the email ref, on an email judgement


def clock() -> datetime:
    return utc_now()


def session_factory():
    from app.core.database import SessionLocal

    return SessionLocal()


def _limits(route: str, kind: str) -> Tuple[int, int]:
    """The limit and the window, in whole seconds."""
    limit_name, window_name = LIMITS[(route, kind)]
    return getattr(settings, limit_name), getattr(settings, window_name)


def _longest_window() -> int:
    return max(getattr(settings, window) for _, window in LIMITS.values())


def _since(now: datetime, window: int) -> Optional[datetime]:
    """``now`` minus ``window`` seconds, or None when that is before the earliest
    representable time: a window of any positive size then covers every row."""
    try:
        return now - timedelta(seconds=window)
    except OverflowError:
        return None


def _retry_after(oldest: datetime, window: int, now: datetime) -> int:
    """``oldest + window - now`` rounded up to whole seconds, at least 1. Integer
    arithmetic, so no window is too large for it."""
    us = (oldest - now) // timedelta(microseconds=1) + window * 1_000_000
    return max(1, -(-us // 1_000_000))


def _judge(bucket_of: Callable, route: str, kind: str) -> Decision:
    s = None
    try:
        limit, window = _limits(route, kind)
        s = session_factory()
        s.execute(text("SET LOCAL lock_timeout = '2s'"))
        bucket, ref = bucket_of(s)
        s.execute(text(f"SELECT pg_advisory_xact_lock({LIMIT_NS}, hashtext(:b))"), {"b": bucket})
        now = clock()
        since = _since(now, window)
        if since is None:
            count, oldest = s.execute(text(
                "SELECT count(*), min(created_at) FROM auth_rate_events WHERE bucket = :b"),
                {"b": bucket}).one()
        else:
            count, oldest = s.execute(text(
                "SELECT count(*), min(created_at) FROM auth_rate_events "
                "WHERE bucket = :b AND created_at > :since"),
                {"b": bucket, "since": since}).one()
        if count >= limit:
            decision = Decision(False, _retry_after(oldest, window, now), None, bucket, ref)
        else:
            row_id = s.execute(text(
                "INSERT INTO auth_rate_events (bucket, created_at) VALUES (:b, :now) "
                "RETURNING id"), {"b": bucket, "now": now}).scalar_one()
            decision = Decision(True, None, row_id, bucket, ref)
        s.commit()
    except Exception as exc:
        if s is not None:
            try:
                s.rollback()
            except Exception:
                pass
        raise LimiterUnavailable() from exc
    finally:
        if s is not None:
            try:
                s.close()
            except Exception:
                pass
    return decision


def judge_ip(route: str, ip: str) -> Decision:
    """Judge ``route`` for the client IP ``ip``."""
    decision = _judge(lambda s: (f"{route}:ip:{ip}", None), route, "ip")
    maybe_cleanup()
    return decision


def judge_email(route: str, raw_email: str, ip: Optional[str] = None) -> Decision:
    """Judge ``route`` for an email. On ``login`` the bucket is the email plus the client
    IP (``login:email-ip:<ref>:<ip>``); on the mail routes it is the email alone."""
    def bucket_of(s):
        ref = emails.email_ref(s, raw_email)
        if route == "login":
            return f"login:email-ip:{ref}:{ip}", ref
        return f"{route}:email:{ref}", ref

    decision = _judge(bucket_of, route, "email")
    maybe_cleanup()
    return decision


def release(row_id: Optional[int]) -> None:
    """Delete an admitted row (a ``login`` reservation after a correct password). Never
    raises: after a failure the slot stays used, or may be freed if the outcome of the
    commit is unknown."""
    if row_id is None:
        return
    s = None
    try:
        s = session_factory()
        s.execute(text("DELETE FROM auth_rate_events WHERE id = :id"), {"id": row_id})
        s.commit()
    except Exception:
        if s is not None:
            try:
                s.rollback()
            except Exception:
                pass
    finally:
        if s is not None:
            try:
                s.close()
            except Exception:
                pass


def maybe_cleanup() -> None:
    """Run a cleanup if this process hasn't started one in the last 5 minutes. Never
    raises; a failure logs one warning with the exception's class name only."""
    global _last_cleanup
    try:
        if not _throttle.acquire(blocking=False):  # another thread here is deciding
            return
        try:
            now = clock()
            if _last_cleanup is not None and now - _last_cleanup < CLEANUP_EVERY:
                return
            _last_cleanup = now  # stamped before running: a failure waits 5 minutes
        finally:
            _throttle.release()
        _run_cleanup()
    except Exception as exc:
        logger.warning("auth rate cleanup failed: %s", type(exc).__name__)


def _run_cleanup() -> None:
    """Delete rows older than the longest window, in batches, in one transaction. Skips
    when another cleanup holds the cleanup lock. Rows at exactly the cutoff stay."""
    s = None
    try:
        s = session_factory()
        if not s.execute(text(f"SELECT pg_try_advisory_xact_lock({CLEANUP_NS}, 0)")).scalar():
            s.commit()
            return
        cutoff = _since(clock(), _longest_window())
        while cutoff is not None and _delete_batch(s, cutoff) >= BATCH:
            pass
        s.commit()
    except Exception:
        if s is not None:
            try:
                s.rollback()
            except Exception:
                pass
        raise
    finally:
        if s is not None:
            try:
                s.close()
            except Exception:
                pass


def _delete_batch(s, cutoff: datetime) -> int:
    return s.execute(text(
        "DELETE FROM auth_rate_events WHERE id IN (SELECT id FROM auth_rate_events "
        "WHERE created_at < :cutoff ORDER BY id LIMIT :batch)"),
        {"cutoff": cutoff, "batch": BATCH}).rowcount
