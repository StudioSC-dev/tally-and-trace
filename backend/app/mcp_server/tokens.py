"""API token values for the MCP connector (STU-198).

A value is ``tt_`` followed by 32 random bytes (256 bits) from ``secrets``, base64url
encoded without padding (43 characters). Only ``hash_token(value)``, the SHA-256 hex
digest of the whole value, prefix included, is ever stored. Nothing here logs.
"""
import base64
import hashlib
import re
import secrets

PREFIX = "tt_"
RANDOM_BYTES = 32
# The exact shape new_token_value makes; anything else is refused before any lookup.
VALUE_PATTERN = re.compile(r"tt_[A-Za-z0-9_-]{43}")

# The scope sets a token can hold, as stored in ``api_tokens.scopes``.
SCOPE_SETS = {"read": ("read",), "read,write": ("read", "write")}

DEFAULT_DAYS = 90
MAX_DAYS = 365


def new_token_value() -> str:
    raw = secrets.token_bytes(RANDOM_BYTES)
    return PREFIX + base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def hash_token(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def well_formed(value: str) -> bool:
    return VALUE_PATTERN.fullmatch(value) is not None
