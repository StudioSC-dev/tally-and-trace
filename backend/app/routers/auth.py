import secrets
import logging
from datetime import timedelta
from typing import Optional

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.auth import (
    verify_password,
    get_password_hash,
    create_access_token,
    get_current_active_user,
    create_refresh_token,
    rotate_refresh_token,
    revoke_refresh_token,
    revoke_all_refresh_tokens,
)
from app.core.client_ip import client_ip
from app.core.emails import email_taken, find_user_by_email, normalise_email
from app.core.seed import DEMO_EMAILS
from app.core.categories import ensure_default_categories
from app.core.tags import ensure_household_tag
from app.core.config import settings
from app.core.time import utc_now
from app.models.email_token import EmailToken, EmailTokenType
from app.models.user import User
from app.schemas.user import (
    EmailVerificationRequest,
    PasswordResetConfirm,
    PasswordResetRequest,
    RefreshRequest,
    ResendVerificationRequest,
    Token,
    UserCreate,
    UserLogin,
    UserResponse,
    UserUpdate,
)
from app.services import rate_limit
from app.services.forecast import main_account_or_none, require_main_account
from app.services.email import (
    build_password_reset_email,
    build_verification_email,
    send_email,
    is_email_configured,
)

logger = logging.getLogger(__name__)

router = APIRouter()

# Rate limits (STU-923, app/services/rate_limit.py). login, register and reset-password
# answer a rejection with 429 and a limiter failure with 503; the two mail routes answer
# both with their generic reply, so neither reveals whether an account exists.
TOO_MANY_REQUESTS = "Too many requests. Try again later."
LIMITER_UNAVAILABLE = "Service temporarily unavailable"


def _end_request_tx(db: Session) -> bool:
    """End the request's transaction before a judgement or release, so the request never
    holds two pooled connections at once. The request has written nothing by then.

    Returns False when the rollback fails with a database error: the route then answers as
    for a failed judgement. The session is invalidated, so its connection is discarded
    rather than handed back to the pool in an unknown state."""
    if db.new or db.dirty or db.deleted:
        raise RuntimeError("the request session has pending changes before a rate-limit step")
    try:
        db.rollback()
    except SQLAlchemyError:
        try:
            db.invalidate()
        except Exception:
            pass
        return False
    return True


def _reload_user(db: Session, user_id: int) -> tuple[bool, Optional[User]]:
    """Reload the user that ``_end_request_tx`` expired, once the limiter work is done and
    before any write or send, in the one SELECT the first attribute read would have made.

    Returns ``(False, None)`` when the database fails: the route then answers as for a
    failed judgement, and the session is invalidated as in ``_end_request_tx``. Returns
    ``(True, None)`` when the row has gone meanwhile."""
    try:
        return True, db.get(User, user_id, populate_existing=True)
    except SQLAlchemyError:
        try:
            db.invalidate()
        except Exception:
            pass
        return False, None


def _judge_or_raise(judge, *args) -> "rate_limit.Decision":
    """A judgement for a route that answers 429 when rejected and 503 when unavailable."""
    try:
        decision = judge(*args)
    except rate_limit.LimiterUnavailable:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail=LIMITER_UNAVAILABLE) from None
    if not decision.admitted:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                            detail=TOO_MANY_REQUESTS,
                            headers={"Retry-After": str(decision.retry_after)})
    return decision


def _admitted_quietly(judge, *args) -> bool:
    """A judgement for a mail route: rejected and unavailable both mean "not admitted"."""
    try:
        return judge(*args).admitted
    except rate_limit.LimiterUnavailable:
        return False


def _set_refresh_cookie(response: Response, token: str) -> None:
    """Store the refresh token in an httpOnly cookie so JS/XSS can't read it.

    Scoped to the auth path so it's only sent to /refresh and /logout, not on every
    API call. Attributes are config-driven (see REFRESH_COOKIE_* in config): host-only
    over http in dev; Domain=.studiosc.dev + Secure in prod, where web and api are
    same-site subdomains so SameSite=lax still delivers it on the cross-subdomain XHR.
    """
    response.set_cookie(
        key=settings.REFRESH_COOKIE_NAME,
        value=token,
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
        httponly=True,
        secure=settings.REFRESH_COOKIE_SECURE,
        samesite=settings.REFRESH_COOKIE_SAMESITE,
        domain=settings.REFRESH_COOKIE_DOMAIN,
        path=settings.REFRESH_COOKIE_PATH,
    )


def _clear_refresh_cookie(response: Response) -> None:
    """Delete the refresh cookie. Domain/path must match the set call or it lingers."""
    response.delete_cookie(
        key=settings.REFRESH_COOKIE_NAME,
        domain=settings.REFRESH_COOKIE_DOMAIN,
        path=settings.REFRESH_COOKIE_PATH,
    )

@router.post("/register", response_model=UserResponse)
def register(user: UserCreate, request: Request, db: Session = Depends(get_db)):
    """Register a new user."""
    ip, _ = client_ip(request)
    _judge_or_raise(rate_limit.judge_ip, "register", ip)
    # Check if user already exists, in any case (an email differing only by case
    # would make share-by-email ambiguous). The demo users' fixed emails are
    # reserved too, answered as any taken email is.
    wanted = normalise_email(db, user.email)
    if email_taken(db, user.email) or wanted in DEMO_EMAILS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email already registered"
        )
    
    # Create new user
    hashed_password = get_password_hash(user.password)
    db_user = User(
        email=wanted,
        password_hash=hashed_password,
        first_name=user.first_name,
        last_name=user.last_name,
        default_currency=user.default_currency
    )
    
    db.add(db_user)
    db.flush()
    # Every user has their Household system tag from the start (same transaction).
    ensure_household_tag(db, db_user)
    ensure_default_categories(db, db_user)
    db.commit()
    db.refresh(db_user)
    
    # Send verification email (non-blocking - log warning if it fails)
    email_sent = _send_verification_email(db, db_user)
    if not email_sent:
        logger.warning(
            f"Failed to send verification email to {user.email}. "
            "User registration succeeded but email verification may not be available. "
            "Please check email configuration (RESEND_API_KEY and RESEND_FROM_EMAIL)."
        )

    return db_user

@router.post("/login", response_model=Token)
def login(
    user_credentials: UserLogin,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """Login user and return access token."""
    ip, _ = client_ip(request)
    _judge_or_raise(rate_limit.judge_ip, "login", ip)
    # The email judgement reserves a failure slot before the password check, so
    # concurrent attempts can't overshoot; a correct password releases it below.
    reservation = _judge_or_raise(rate_limit.judge_email, "login", user_credentials.email, ip)
    # Verify user credentials
    wrong_credentials = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Incorrect email or password",
        headers={"WWW-Authenticate": "Bearer"},
    )
    user = find_user_by_email(db, user_credentials.email)
    if not user or not verify_password(user_credentials.password, user.password_hash):
        raise wrong_credentials
    user_id = user.id
    if not _end_request_tx(db):
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail=LIMITER_UNAVAILABLE)
    rate_limit.release(reservation.row_id)
    # After the release, so the request still holds one connection at a time; the
    # password was correct, so the slot is freed whatever the reload finds.
    loaded, user = _reload_user(db, user_id)
    if not loaded:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail=LIMITER_UNAVAILABLE)
    if user is None:
        raise wrong_credentials

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Inactive user"
        )

    if not user.is_verified:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email not verified"
        )
    
    # Update last login
    user.last_login = utc_now()
    db.commit()
    
    # Create access + refresh tokens
    access_token = create_access_token(
        data={"sub": user.email},
        expires_delta=timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    refresh_token = create_refresh_token(db, user)
    _set_refresh_cookie(response, refresh_token)

    return {
        "access_token": access_token,
        # Also returned in the body for native clients (no cookie jar). Web ignores it.
        "refresh_token": refresh_token,
        "token_type": "bearer",
        "expires_in": settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    }


@router.post("/refresh", response_model=Token)
def refresh(
    response: Response,
    payload: RefreshRequest = RefreshRequest(),
    db: Session = Depends(get_db),
    tt_refresh: Optional[str] = Cookie(default=None, alias=settings.REFRESH_COOKIE_NAME),
):
    """Exchange a valid refresh token for a new access token (rotates the refresh token).

    Reads the token from the httpOnly cookie (web) or the request body (native).
    """
    token = payload.refresh_token or tt_refresh
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No refresh token provided",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user, new_refresh = rotate_refresh_token(db, token)
    if not user:
        # Rotation failed: the token is bad or already used. Clear any stale cookie
        # so the browser stops presenting it on every retry.
        _clear_refresh_cookie(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired refresh token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    access_token = create_access_token(
        data={"sub": user.email},
        expires_delta=timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    _set_refresh_cookie(response, new_refresh)
    return {
        "access_token": access_token,
        "refresh_token": new_refresh,
        "token_type": "bearer",
        "expires_in": settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    }

def _user_out(db: Session, user: User) -> UserResponse:
    """The user as returned, with ``main_account_id`` only while it still
    passes the pin rule. The stored row is never changed here."""
    return UserResponse.model_validate(user).model_copy(
        update={"main_account_id": main_account_or_none(db, user)})


@router.get("/me", response_model=UserResponse)
def get_current_user_info(
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Get current user information."""
    return _user_out(db, current_user)

@router.put("/me", response_model=UserResponse)
def update_current_user(
    user_update: UserUpdate,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db)
):
    """Update current user information."""
    update_data = user_update.dict(exclude_unset=True)
    if update_data.get("main_account_id") is not None:
        require_main_account(db, current_user, update_data["main_account_id"])
    for field, value in update_data.items():
        setattr(current_user, field, value)
    
    current_user.updated_at = utc_now()
    db.commit()
    db.refresh(current_user)
    
    return _user_out(db, current_user)

@router.delete("/me")
def deactivate_current_user(
    response: Response,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Deactivate the current user's account (soft delete).

    Financial records are never destroyed — this flips `is_active` to False and
    revokes every outstanding refresh token. All protected endpoints depend on
    `get_current_active_user`, so access is cut off on the next request rather
    than lingering until the access token expires. Reactivation is deliberate
    and manual; there is no self-service path back.
    """
    current_user.is_active = False
    current_user.updated_at = utc_now()
    db.commit()

    revoke_all_refresh_tokens(db, current_user)
    _clear_refresh_cookie(response)

    logger.info("Account deactivated for user id=%s", current_user.id)
    return {"message": "Account deactivated"}


@router.post("/logout")
def logout(
    response: Response,
    payload: RefreshRequest = RefreshRequest(),
    db: Session = Depends(get_db),
    tt_refresh: Optional[str] = Cookie(default=None, alias=settings.REFRESH_COOKIE_NAME),
):
    """Revoke the refresh token (from cookie or body) and clear the cookie.

    Always clears the cookie and returns 200, even if no token was presented, so
    logout is idempotent and can't fail the client's sign-out flow.
    """
    token = payload.refresh_token or tt_refresh
    if token:
        revoke_refresh_token(db, token)
    _clear_refresh_cookie(response)
    return {"message": "Successfully logged out"}


@router.patch("/complete-onboarding", response_model=UserResponse)
def complete_onboarding(current_user: User = Depends(get_current_active_user), db: Session = Depends(get_db)):
    """Mark onboarding as completed for the current user."""
    current_user.onboarding_completed = True
    current_user.updated_at = utc_now()
    db.commit()
    db.refresh(current_user)
    return _user_out(db, current_user)


@router.post("/verify-email")
def verify_email(payload: EmailVerificationRequest, db: Session = Depends(get_db)):
    token = (
        db.query(EmailToken)
        .filter(
            EmailToken.token == payload.token,
            EmailToken.token_type == EmailTokenType.VERIFY_EMAIL,
        )
        .first()
    )
    if not token:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid or expired token")

    if token.expires_at < utc_now():
        db.delete(token)
        db.commit()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Token has expired")

    user = token.user
    user.is_verified = True
    user.updated_at = utc_now()
    db.query(EmailToken).filter(
        EmailToken.user_id == user.id,
        EmailToken.token_type == EmailTokenType.VERIFY_EMAIL,
    ).delete()
    db.commit()

    return {"message": "Email verified successfully"}


@router.post("/resend-verification")
def resend_verification(
    payload: ResendVerificationRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """Resend verification email to user."""
    ip, _ = client_ip(request)
    if not _admitted_quietly(rate_limit.judge_ip, "resend-verification", ip):
        return {"message": "If that account exists, a verification email has been sent."}
    user = find_user_by_email(db, payload.email)
    if not user:
        # Do not leak registered emails
        return {"message": "If that account exists, a verification email has been sent."}

    if user.is_verified:
        return {"message": "Email is already verified."}

    user_id = user.id
    if not _end_request_tx(db) or not _admitted_quietly(
            rate_limit.judge_email, "resend-verification", payload.email):
        return {"message": "If that account exists, a verification email has been sent."}
    _, user = _reload_user(db, user_id)
    if user is None:
        return {"message": "If that account exists, a verification email has been sent."}

    email_sent = _send_verification_email(db, user)
    if not email_sent:
        logger.warning(f"Failed to resend verification email to {payload.email}")
    
    return {"message": "If that account exists, a verification email has been sent."}


@router.post("/forgot-password")
def forgot_password(
    payload: PasswordResetRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    ip, _ = client_ip(request)
    if not _admitted_quietly(rate_limit.judge_ip, "forgot-password", ip):
        return {"message": "If that account exists, a reset link has been sent."}
    user = find_user_by_email(db, payload.email)
    if not user or not user.is_active:
        # Respond generically to avoid email enumeration
        return {"message": "If that account exists, a reset link has been sent."}

    user_id = user.id
    if not _end_request_tx(db) or not _admitted_quietly(
            rate_limit.judge_email, "forgot-password", payload.email):
        return {"message": "If that account exists, a reset link has been sent."}
    _, user = _reload_user(db, user_id)
    if user is None:
        return {"message": "If that account exists, a reset link has been sent."}

    token = _create_email_token(
        db,
        user=user,
        token_type=EmailTokenType.RESET_PASSWORD,
        expire_hours=settings.PASSWORD_RESET_EXPIRE_HOURS,
    )

    reset_url = f"{settings.FRONTEND_BASE_URL.rstrip('/')}/reset-password?token={token}"
    email_payload = build_password_reset_email(recipient=user.email, reset_url=reset_url)
    send_email(**email_payload)
    return {"message": "If that account exists, a reset link has been sent."}


@router.post("/reset-password")
def reset_password(payload: PasswordResetConfirm, request: Request, db: Session = Depends(get_db)):
    ip, _ = client_ip(request)
    _judge_or_raise(rate_limit.judge_ip, "reset-password", ip)
    token = (
        db.query(EmailToken)
        .filter(
            EmailToken.token == payload.token,
            EmailToken.token_type == EmailTokenType.RESET_PASSWORD,
        )
        .first()
    )
    if not token:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid or expired token")

    if token.expires_at < utc_now():
        db.delete(token)
        db.commit()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Token has expired")

    user = token.user
    user.password_hash = get_password_hash(payload.new_password)
    user.updated_at = utc_now()
    db.query(EmailToken).filter(
        EmailToken.user_id == user.id,
        EmailToken.token_type == EmailTokenType.RESET_PASSWORD,
    ).delete()
    db.commit()

    return {"message": "Password updated successfully."}


@router.get("/email-config")
def check_email_config():
    """Diagnostic endpoint to check email service configuration."""
    logger.info("Email configuration check requested")
    is_configured = is_email_configured()
    config_status = {
        "configured": is_configured,
        "has_api_key": bool(settings.RESEND_API_KEY),
        "has_from_email": bool(settings.RESEND_FROM_EMAIL),
        "from_email": settings.RESEND_FROM_EMAIL if settings.RESEND_FROM_EMAIL else None,
        "frontend_base_url": settings.FRONTEND_BASE_URL,
        "environment": settings.ENVIRONMENT,
    }
    
    if not is_configured:
        config_status["message"] = "Email service is not configured. Please set RESEND_API_KEY and RESEND_FROM_EMAIL environment variables."
        if not settings.RESEND_API_KEY:
            config_status["issues"] = config_status.get("issues", []) + ["RESEND_API_KEY is missing"]
            logger.warning("RESEND_API_KEY is missing")
        if not settings.RESEND_FROM_EMAIL:
            config_status["issues"] = config_status.get("issues", []) + ["RESEND_FROM_EMAIL is missing"]
            logger.warning("RESEND_FROM_EMAIL is missing")
    else:
        config_status["message"] = "Email service is configured."
        logger.info(f"Email service is configured - From: {settings.RESEND_FROM_EMAIL}")
        # Check if API key looks valid (starts with 're_')
        if settings.RESEND_API_KEY and not settings.RESEND_API_KEY.startswith('re_'):
            config_status["warning"] = "RESEND_API_KEY does not start with 're_' - it may be invalid."
            logger.warning("RESEND_API_KEY does not start with 're_' - it may be invalid")
    
    logger.info(f"Email config check result: {config_status}")
    return config_status


def _create_email_token(
    db: Session,
    *,
    user: User,
    token_type: EmailTokenType,
    expire_hours: int,
) -> str:
    # Remove existing tokens of the same type
    db.query(EmailToken).filter(EmailToken.user_id == user.id, EmailToken.token_type == token_type).delete()

    token_value = secrets.token_urlsafe(48)
    expires_at = utc_now() + timedelta(hours=expire_hours)
    db_token = EmailToken(
        user_id=user.id,
        token=token_value,
        token_type=token_type,
        expires_at=expires_at,
    )
    db.add(db_token)
    db.commit()
    db.refresh(db_token)
    return token_value


def _send_verification_email(db: Session, user: User) -> bool:
    """Send verification email to user. Returns True if email was sent successfully."""
    try:
        token = _create_email_token(
            db,
            user=user,
            token_type=EmailTokenType.VERIFY_EMAIL,
            expire_hours=settings.EMAIL_VERIFICATION_EXPIRE_HOURS,
        )
        verification_url = f"{settings.FRONTEND_BASE_URL.rstrip('/')}/verify-email?token={token}"
        email_payload = build_verification_email(recipient=user.email, verification_url=verification_url)
        result = send_email(**email_payload)
        return result
    except Exception as e:
        logger.exception(f"Error sending verification email to {user.email}: {e}")
        return False
