"""One structured log line per handled request on the five auth routes (STU-924).

Each handler runs inside ``AuthEvent``. The handler sets the outcome and what it holds about
the caller (a user id, or an email ref) as it goes; on the way out, the event writes one
``auth_event`` line to the ``app.auth_events`` logger::

    auth_event {"event":...,"route":...,"outcome":...,"status":...,"ip":...,"ip_source":...,
                "ua":...,"subject":...}

Writing the line reads only values already held: it never touches the database, an ORM
instance or the request body, and a failure while writing it never changes the reply.
Requests that fail body validation never reach a handler, so they write no line.
"""
import json
import logging
from typing import Optional

from fastapi import Request
from starlette.exceptions import HTTPException

from app.core.client_ip import client_ip

logger = logging.getLogger("app.auth_events")

KEYS = ("event", "route", "outcome", "status", "ip", "ip_source", "ua", "subject")
UA_MAX = 200
# The event a route logs when it fails or raises, before anything else is set.
ROUTE_EVENTS = {
    "login": "login_fail",
    "register": "register",
    "resend-verification": "resend",
    "forgot-password": "forgot",
    "reset-password": "reset_fail",
}


class AuthEvent:
    """The event line for one request to ``route`` (the path's last segment)."""

    def __init__(self, request: Request, route: str) -> None:
        self.route = route
        self.event = ROUTE_EVENTS[route]
        self.outcome = "error"
        self.status = 200
        self.ip, self.ip_source = client_ip(request)
        ua = request.headers.get("user-agent") or ""
        self.ua = ua[:UA_MAX] if ua else "-"
        # Held as plain values, never read from an ORM instance when the line is written.
        self.user_id: Optional[int] = None
        self.ref: Optional[str] = None

    def set(self, outcome: str, event: Optional[str] = None) -> None:
        self.outcome = outcome
        if event is not None:
            self.event = event

    def rate_limited(self, kind: str, ref: Optional[str] = None) -> None:
        """A limiter rejection on the ``kind`` bucket (``"ip"`` or ``"email"``)."""
        self.event = "rate_limited"
        self.outcome = kind
        if ref is not None and self.ref is None:
            self.ref = ref

    def subject(self) -> str:
        """The user id if held, else the first 12 hex characters of the email ref, else ``-``."""
        if self.user_id is not None:
            return str(self.user_id)
        if self.ref:
            return self.ref[:12]
        return "-"

    def __enter__(self) -> "AuthEvent":
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        if exc_type is None:
            self.status = 200
        elif isinstance(exc, HTTPException):
            self.status = exc.status_code
        else:
            self.status = 500
            self.event = ROUTE_EVENTS[self.route]
            self.outcome = "error"
        try:
            obj = {
                "event": str(self.event),
                "route": str(self.route),
                "outcome": str(self.outcome),
                "status": int(self.status),
                "ip": str(self.ip),
                "ip_source": str(self.ip_source),
                "ua": str(self.ua),
                "subject": self.subject(),
            }
            logger.info("auth_event %s",
                        json.dumps(obj, separators=(",", ":"), ensure_ascii=True))
        except Exception:
            pass
        return False
