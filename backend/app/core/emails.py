"""Email normalisation and lookup (STU-920).

Postgres computes every normalised email, so the application and the database
can't disagree, including for non-ASCII letters. There are two forms:

* ``normalised_email_sql`` / ``normalise_email``: ``lower(btrim(value, <six chars>))``.
  This is the definition, and what ``register`` stores.
* ``email_match_sql``: that expression followed by Unicode NFC. It is only used to
  compare, on both sides, inside ``find_user_by_email`` and ``email_taken``. It is
  never stored or returned. NFC makes an address match the spelling that request
  validation (``EmailStr``) returns for it.

``email_ref`` (STU-923) is the HMAC-SHA256 of the comparison form, so a rate-limit
bucket follows the account the lookups would find.
"""
import hashlib
import hmac
from typing import Optional

from sqlalchemy import Text, bindparam, func, literal, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.user import User

# Space, tab, line feed, vertical tab, form feed, carriage return.
EMAIL_TRIM_CHARS = " \t\n\x0b\f\r"


def _as_text(expr):
    """A plain string becomes a Text-typed bound value, so the driver never guesses."""
    return literal(expr, Text()) if isinstance(expr, str) else expr


def normalised_email_sql(expr):
    """``lower(btrim(expr, <six chars>))`` for a column or a bound value."""
    return func.lower(func.btrim(_as_text(expr), bindparam(None, EMAIL_TRIM_CHARS, type_=Text())))


def email_match_sql(expr):
    """The comparison form: the normalised email, then NFC (one-argument ``normalize``)."""
    return func.normalize(normalised_email_sql(expr))


def normalise_email(db: Session, value: str) -> str:
    """The normalised email for ``value``, as Postgres computes it."""
    return db.execute(select(normalised_email_sql(value))).scalar_one()


def _matches(db: Session, value: str) -> list:
    return (
        db.query(User)
        .filter(email_match_sql(User.email) == email_match_sql(value))
        .order_by(User.id)
        .limit(2)
        .all()
    )


def find_user_by_email(db: Session, value: str) -> Optional[User]:
    """The user whose email matches ``value``, only when exactly one row does."""
    users = _matches(db, value)
    return users[0] if len(users) == 1 else None


def email_taken(db: Session, value: str) -> bool:
    """True when one or more rows match ``value``."""
    return bool(_matches(db, value))


def email_ref(db: Session, value: str) -> str:
    """The hex HMAC-SHA256, keyed with ``SECRET_KEY``, of ``value``'s comparison form
    (``email_match_sql``). Rate-limit buckets hold this, never the email."""
    form = db.execute(select(email_match_sql(value))).scalar_one()
    return hmac.new(settings.SECRET_KEY.encode(), form.encode(), hashlib.sha256).hexdigest()
