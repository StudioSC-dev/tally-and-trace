from sqlalchemy import CheckConstraint, Column, DateTime, ForeignKey, Integer, String
from sqlalchemy.sql import func

from app.core.database import Base


class ApiToken(Base):
    """A token for the MCP connector at ``/mcp`` (STU-198). Only the SHA-256 hex digest
    of the value is stored; the value itself is shown once, written to a file by
    ``scripts/api_tokens.py``. ``scopes`` is "read" or "read,write"."""
    __tablename__ = "api_tokens"
    __table_args__ = (
        CheckConstraint("scopes IN ('read', 'read,write')", name="ck_api_tokens_scopes"),
        CheckConstraint("token_hash ~ '^[0-9a-f]{64}$'", name="ck_api_tokens_token_hash"),
    )

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(100), nullable=False)
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    scopes = Column(String(16), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    last_used_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
