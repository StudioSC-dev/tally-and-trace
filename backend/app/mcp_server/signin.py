"""Signing in at ``/mcp`` with an API token (STU-198).

``authenticate`` looks the token up by its hash in a session of its own and closes it
before returning, so no database session is open while a tool runs. A token signs in
only while it is unexpired and unrevoked and its user is active; every other outcome is
a refusal reason the gateway answers with the same 401.

``record_use`` writes ``last_used_at`` at most once every ``TOUCH_INTERVAL`` per token.
The write is one conditional ``UPDATE`` (``last_used_at`` null or older than the
interval), so of two concurrent calls on a stale token only one changes the row: the
second waits on the first's row lock, then finds the fresh value and updates nothing.

Nothing here logs, and no value or hash leaves this module except in the query.
"""
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Optional, Tuple

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.core.time import utc_now
from app.mcp_server import tokens
from app.models.api_token import ApiToken
from app.models.user import User

TOUCH_INTERVAL = timedelta(minutes=10)
# Where the gateway leaves the signed-in ``Principal`` in the ASGI scope for the tools.
PRINCIPAL_KEY = "tt.mcp.principal"


@dataclass(frozen=True)
class Principal:
    """Who a request at ``/mcp`` signed in as. Carries no credential."""
    token_id: int
    user_id: int
    email: str
    scopes: Tuple[str, ...]
    touch_due: bool


def authenticate(value: str, now: Optional[datetime] = None) -> Tuple[Optional[Principal], str]:
    """``(principal, "ok")`` or ``(None, reason)``. ``value`` must already be well formed."""
    now = now or utc_now()
    db = SessionLocal()
    try:
        row = db.execute(
            select(ApiToken.id, ApiToken.user_id, ApiToken.scopes, ApiToken.expires_at,
                   ApiToken.revoked_at, ApiToken.last_used_at, User.email, User.is_active)
            .join(User, User.id == ApiToken.user_id)
            .where(ApiToken.token_hash == tokens.hash_token(value))
        ).first()
        db.rollback()
    finally:
        db.close()
    if row is None:
        return None, "unknown_token"
    if row.revoked_at is not None:
        return None, "revoked_token"
    if row.expires_at <= now:
        return None, "expired_token"
    if not row.is_active:
        return None, "inactive_user"
    scopes = tokens.SCOPE_SETS.get(row.scopes)
    if scopes is None:
        return None, "unknown_scopes"
    due = row.last_used_at is None or row.last_used_at < now - TOUCH_INTERVAL
    return Principal(row.id, row.user_id, row.email, scopes, due), "ok"


def touch_last_used(db: Session, token_id: int, now: datetime) -> bool:
    """Set ``last_used_at`` to ``now`` unless it was set within the interval. Returns whether
    the row changed. The caller commits."""
    result = db.execute(
        update(ApiToken)
        .where(ApiToken.id == token_id,
               or_(ApiToken.last_used_at.is_(None),
                   ApiToken.last_used_at < now - TOUCH_INTERVAL))
        .values(last_used_at=now)
    )
    return result.rowcount == 1


def record_use(token_id: int, now: Optional[datetime] = None) -> bool:
    """``touch_last_used`` in a session of its own, committed and closed."""
    now = now or utc_now()
    db = SessionLocal()
    try:
        changed = touch_last_used(db, token_id, now)
        db.commit()
        return changed
    finally:
        db.close()
