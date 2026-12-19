from pydantic import BaseModel, EmailStr, Field, field_validator
from typing import Optional
from datetime import datetime
from app.models.user import CurrencyType
from app.core.password import validate_password_strength

class UserBase(BaseModel):
    email: EmailStr
    first_name: str = Field(..., min_length=1, max_length=100)
    last_name: str = Field(..., min_length=1, max_length=100)
    default_currency: CurrencyType = CurrencyType.PHP

class UserCreate(UserBase):
    password: str = Field(..., min_length=8, max_length=100)
    
    @field_validator('first_name', 'last_name', 'password')
    @classmethod
    def reject_nul(cls, v: str) -> str:
        # PostgreSQL text and the bcrypt hasher both refuse a NUL character, so refuse it
        # here, before register looks up the email.
        if "\x00" in v:
            raise ValueError('must not contain a NUL character')
        return v

    @field_validator('password')
    @classmethod
    def validate_password(cls, v: str) -> str:
        is_valid, errors = validate_password_strength(v)
        if not is_valid:
            raise ValueError('; '.join(errors))
        return v

class UserUpdate(BaseModel):
    first_name: Optional[str] = Field(None, min_length=1, max_length=100)
    last_name: Optional[str] = Field(None, min_length=1, max_length=100)
    default_currency: Optional[CurrencyType] = None
    is_active: Optional[bool] = None
    # The cash-flow timeline's main account (STU-326); an explicit null clears it.
    main_account_id: Optional[int] = None

class UserResponse(UserBase):
    id: int
    is_active: bool
    is_verified: bool
    onboarding_completed: bool
    created_at: datetime
    updated_at: Optional[datetime] = None
    last_login: Optional[datetime] = None
    # Null unless the stored pin still passes the rule (see main_account_or_none).
    main_account_id: Optional[int] = None

    class Config:
        from_attributes = True

class RegisterResponse(BaseModel):
    message: str

def reject_unusable_password(v: str) -> str:
    """The hasher refuses a NUL character and anything not encodable as UTF-8 (a lone surrogate),
    so both are refused at validation, before any lookup."""
    if "\x00" in v:
        raise ValueError('must not contain a NUL character')
    if any("\ud800" <= c <= "\udfff" for c in v):
        raise ValueError('must not contain a lone surrogate')
    return v


class UserLogin(BaseModel):
    email: EmailStr
    password: str

    @field_validator('password')
    @classmethod
    def reject_unusable(cls, v: str) -> str:
        return reject_unusable_password(v)

class Token(BaseModel):
    access_token: str
    # Omitted for web callers (the refresh token lives in an httpOnly cookie they
    # never read); still returned for native clients (mobile/expo-secure-store) that
    # have no cookie jar and pass it back in the request body.
    refresh_token: Optional[str] = None
    token_type: str = "bearer"
    expires_in: int

class TokenData(BaseModel):
    email: Optional[str] = None

class RefreshRequest(BaseModel):
    # Optional: web clients send nothing here and let the httpOnly cookie carry the
    # token; native clients pass it in the body. The endpoint reads cookie-or-body.
    refresh_token: Optional[str] = Field(None, min_length=10)


class EmailVerificationRequest(BaseModel):
    token: str = Field(..., min_length=10)


class ResendVerificationRequest(BaseModel):
    email: EmailStr


class PasswordResetRequest(BaseModel):
    email: EmailStr


class PasswordResetConfirm(BaseModel):
    token: str = Field(..., min_length=10)
    new_password: str = Field(..., min_length=8, max_length=100)

    @field_validator('new_password')
    @classmethod
    def reject_unusable(cls, v: str) -> str:
        return reject_unusable_password(v)

    @field_validator('new_password')
    @classmethod
    def validate_password(cls, v: str) -> str:
        is_valid, errors = validate_password_strength(v)
        if not is_valid:
            raise ValueError('; '.join(errors))
        return v