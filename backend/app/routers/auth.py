import json
import secrets
import logging
from datetime import timedelta
from typing import Optional

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from sqlalchemy import delete
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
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
from app.core.auth_events import AuthEvent
from app.core.emails import find_user_by_email, lookup_email, normalise_email
from app.core.seed import DEMO_EMAILS
from app.core.categories import ensure_default_categories
from app.core.tags import ensure_household_tag
from app.core.config import settings
from app.core.time import utc_now
from app.models.email_token import EmailToken, EmailTokenType
from app.models.user import User
from app.schemas.iphone import MessageReply
from app.schemas.user import (
    EmailVerificationRequest,
    PasswordResetConfirm,
    PasswordResetRequest,
    RefreshRequest,
    RegisterResponse,
    ResendVerificationRequest,
    Token,
    UserCreate,
    UserLogin,
    UserResponse,
    UserUpdate,
    reject_unusable_password,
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

# Generic replies (STU-924): the same for every admitted request, so none reveals
# whether an email has an account.
REGISTER_MESSAGE = "Check your email to verify your account."
RESEND_MESSAGE = "If that account exists, a verification email has been sent."
FORGOT_MESSAGE = "If that account exists, a reset link has been sent."
# Unique indexes and constraints on users.email. Only an IntegrityError naming one of
# these is a duplicate registration. users_email_key matches nothing today; it stays
# because the ticket names it.
EMAIL_UNIQUE_CONSTRAINTS = frozenset({"uq_users_lower_email", "ix_users_email", "users_email_key"})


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


def _reload_user(db: Session, user_id: int, *, lock: bool = False) -> tuple[bool, Optional[User]]:
    """Reload the user that ``_end_request_tx`` expired, once the limiter work is done and
    before any write or send, in the one SELECT the first attribute read would have made.

    Returns ``(False, None)`` when the database fails: the route then answers as for a
    failed judgement, and the session is invalidated as in ``_end_request_tx``. Returns
    ``(True, None)`` when the row has gone meanwhile.

    ``lock`` holds the row to the transaction's end (``FOR NO KEY UPDATE``, as in
    ``app.core.locking``), so a sign-in and a password reset take turns."""
    try:
        return True, db.get(User, user_id, populate_existing=True,
                            with_for_update={"key_share": True} if lock else None)
    except SQLAlchemyError:
        try:
            db.invalidate()
        except Exception:
            pass
        return False, None


def _judge_or_raise(ev: AuthEvent, kind: str, judge, *args) -> "rate_limit.Decision":
    """A judgement for a route that answers 429 when rejected and 503 when unavailable."""
    try:
        decision = judge(*args)
    except rate_limit.LimiterUnavailable:
        ev.set("error")  # the event stays the route's event
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail=LIMITER_UNAVAILABLE) from None
    if not decision.admitted:
        ev.rate_limited(kind, decision.ref)
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                            detail=TOO_MANY_REQUESTS,
                            headers={"Retry-After": str(decision.retry_after)})
    return decision


def _admitted_quietly(ev: AuthEvent, kind: str, judge, *args) -> bool:
    """A judgement for a mail route: rejected and unavailable both mean "not admitted"."""
    try:
        decision = judge(*args)
    except rate_limit.LimiterUnavailable:
        ev.set("error")
        return False
    if not decision.admitted:
        ev.rate_limited(kind, decision.ref)
        return False
    return True


def _is_email_conflict(exc: IntegrityError) -> bool:
    """True when the violated constraint is one of the uniqueness rules on users.email."""
    diag = getattr(exc.orig, "diag", None)
    return getattr(diag, "constraint_name", None) in EMAIL_UNIQUE_CONSTRAINTS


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


_PASSWORD_FIELDS = ("password", "new_password")
_FALLBACK_MESSAGE = "Invalid value"


def _has_unusable_password(errors) -> bool:
    """True when an error is for a password field whose value the hasher cannot take."""
    for err in errors:
        loc, value = err.get("loc") or (), err.get("input")
        if loc and loc[-1] in _PASSWORD_FIELDS and isinstance(value, str):
            try:
                reject_unusable_password(value)
            except ValueError:
                return True
    return False


def _fallback_entry(err) -> dict:
    """One error of the fixed-shape reply. A password-field error keeps its message, which is
    static; any other validator's message can quote the submitted value, so it is replaced."""
    loc = list(err.get("loc") or ())
    msg = err.get("msg") if loc and loc[-1] in _PASSWORD_FIELDS else _FALLBACK_MESSAGE
    return {"type": err.get("type"), "loc": loc, "msg": msg}


class _EscapedJSONResponse(JSONResponse):
    """JSON with non-ASCII escaped, so a lone surrogate in the content still encodes."""

    def render(self, content) -> bytes:
        return json.dumps(content, ensure_ascii=True, allow_nan=False, indent=None,
                          separators=(",", ":")).encode("ascii")


class _ValidationReplyRoute(APIRoute):
    """A route whose 422 for an unusable password always builds. The default validation reply repeats
    the rejected input; when that cannot be serialised the caller would get a 500. Only then, and only
    when a password field holds an unusable value, a fixed-shape 422 is returned. Every other
    validation error is left to the app's handler unchanged."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def route_handler(request: Request) -> Response:
            try:
                return await handler(request)
            except RequestValidationError as exc:
                errors = exc.errors()
                try:
                    JSONResponse({"detail": jsonable_encoder(errors)})  # as FastAPI's default handler
                except ValueError:  # UnicodeEncodeError (surrogate) or a non-finite number
                    if _has_unusable_password(errors):
                        detail = [_fallback_entry(e) for e in errors]
                        return _EscapedJSONResponse({"detail": detail}, status_code=422)
                raise

        return route_handler


def _post_with_validation_reply(path: str, **kwargs):
    """``router.post`` with ``_ValidationReplyRoute``, registered at the handler's own position."""
    def decorator(func):
        router.add_api_route(path, func, methods=["POST"],
                             route_class_override=_ValidationReplyRoute, **kwargs)
        return func
    return decorator


@router.post("/register", response_model=RegisterResponse)
def register(user: UserCreate, request: Request, db: Session = Depends(get_db)):
    """Register a new user. Every admitted request gets the same reply, whether or not
    the email already has an account."""
    with AuthEvent(request, "register") as ev:
        _judge_or_raise(ev, "ip", rate_limit.judge_ip, "register", ev.ip)
        # An email is taken in any case (an email differing only by case would make
        # share-by-email ambiguous). The demo users' fixed emails are reserved too,
        # answered as any taken email is.
        wanted = normalise_email(db, user.email)
        found = lookup_email(db, user.email)
        ev.ref = found.ref
        if wanted in DEMO_EMAILS:
            # Reserved: the subject is the ref, even where a demo row exists.
            ev.set("exists")
            return {"message": REGISTER_MESSAGE}
        if found.users:
            if found.user is not None:
                ev.user_id = found.user.id  # loaded by the lookup, not expired
            ev.set("exists")  # an ambiguous match keeps the ref as the subject
            return {"message": REGISTER_MESSAGE}

        # Create new user
        hashed_password = get_password_hash(user.password)
        db_user = User(
            email=wanted,
            password_hash=hashed_password,
            first_name=user.first_name,
            last_name=user.last_name,
            default_currency=user.default_currency
        )
        try:
            db.add(db_user)
            db.flush()
            new_id = db_user.id  # read before the commit expires it
            # Every user has their Household system tag from the start (same transaction).
            ensure_household_tag(db, db_user)
            ensure_default_categories(db, db_user)
            db.commit()
        except IntegrityError as exc:
            if not _is_email_conflict(exc):
                raise
            # A concurrent request registered the same email first.
            db.rollback()
            try:
                winner = find_user_by_email(db, user.email)
            except SQLAlchemyError:
                winner = None  # the reply is unchanged; the subject stays the ref
            if winner is not None:
                ev.user_id = winner.id
            ev.set("exists")
            return {"message": REGISTER_MESSAGE}
        ev.user_id = new_id
        db.refresh(db_user)

        # A failed token or send still answers 200: the account exists.
        ev.set("created" if _send_verification_email(db, db_user) else "error")
        return {"message": REGISTER_MESSAGE}

@_post_with_validation_reply("/login", response_model=Token)
def login(
    user_credentials: UserLogin,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """Login user and return access token."""
    with AuthEvent(request, "login") as ev:
        _judge_or_raise(ev, "ip", rate_limit.judge_ip, "login", ev.ip)
        # The email judgement reserves a failure slot before the password check, so
        # concurrent attempts can't overshoot; a correct password releases it below.
        reservation = _judge_or_raise(ev, "email", rate_limit.judge_email, "login",
                                      user_credentials.email, ev.ip)
        ev.ref = reservation.ref
        # Verify user credentials
        wrong_credentials = HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )
        user = find_user_by_email(db, user_credentials.email)
        if user is not None:
            ev.user_id = user.id  # a wrong password on an existing account logs the id
        if not user or not verify_password(user_credentials.password, user.password_hash):
            ev.set("bad_credentials")
            raise wrong_credentials
        user_id, checked_hash = user.id, user.password_hash
        if not _end_request_tx(db):
            ev.set("error")
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                                detail=LIMITER_UNAVAILABLE)
        rate_limit.release(reservation.row_id)
        # After the release, so the request still holds one connection at a time; the
        # password was correct, so the slot is freed whatever the reload finds.
        loaded, user = _reload_user(db, user_id, lock=True)
        if not loaded:
            ev.set("error")
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                                detail=LIMITER_UNAVAILABLE)
        if user is None or user.password_hash != checked_hash:
            # The row went, or a reset changed the password: the held id stays the subject.
            ev.set("bad_credentials")
            raise wrong_credentials

        if not user.is_active:
            ev.set("inactive")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Inactive user"
            )

        if not user.is_verified:
            ev.set("unverified")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Email not verified"
            )

        # Update last login (saved with the refresh token below, under the row's lock)
        user.last_login = utc_now()

        # Create access + refresh tokens
        access_token = create_access_token(
            data={"sub": user.email},
            expires_delta=timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES),
        )
        refresh_token = create_refresh_token(db, user)
        _set_refresh_cookie(response, refresh_token)

        ev.set("ok", event="login_ok")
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
    db.commit()
    _clear_refresh_cookie(response)

    logger.info("Account deactivated for user id=%s", current_user.id)
    return {"message": "Account deactivated"}


@router.post("/logout", responses={200: {"model": MessageReply}})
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
    """Resend verification email to user. Every admitted request gets the same reply;
    only an active, unverified account gets a token and a send."""
    with AuthEvent(request, "resend-verification") as ev:
        if not _admitted_quietly(ev, "ip", rate_limit.judge_ip, "resend-verification", ev.ip):
            return {"message": RESEND_MESSAGE}
        found = lookup_email(db, payload.email)
        user = found.user
        if not user:
            ev.ref = found.ref
            ev.set("not_found")
            return {"message": RESEND_MESSAGE}
        user_id = user.id
        ev.user_id = user_id
        if not user.is_active:  # inactive before verified
            ev.set("inactive")
            return {"message": RESEND_MESSAGE}
        if user.is_verified:
            ev.set("verified")
            return {"message": RESEND_MESSAGE}

        if not _end_request_tx(db):
            ev.set("error")
            return {"message": RESEND_MESSAGE}
        if not _admitted_quietly(ev, "email", rate_limit.judge_email, "resend-verification",
                                 payload.email):
            return {"message": RESEND_MESSAGE}
        loaded, user = _reload_user(db, user_id)
        if not loaded:
            ev.set("error")
            return {"message": RESEND_MESSAGE}
        if user is None:  # the row went: answered as for no account
            ev.set("not_found")
            return {"message": RESEND_MESSAGE}
        # Checked again on the reloaded row, in the same order.
        if not user.is_active:
            ev.set("inactive")
            return {"message": RESEND_MESSAGE}
        if user.is_verified:
            ev.set("verified")
            return {"message": RESEND_MESSAGE}

        ev.set("sent" if _send_verification_email(db, user) else "error")
        return {"message": RESEND_MESSAGE}


@router.post("/forgot-password")
def forgot_password(
    payload: PasswordResetRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    with AuthEvent(request, "forgot-password") as ev:
        if not _admitted_quietly(ev, "ip", rate_limit.judge_ip, "forgot-password", ev.ip):
            return {"message": FORGOT_MESSAGE}
        # Respond generically to avoid email enumeration
        found = lookup_email(db, payload.email)
        user = found.user
        if not user:
            ev.ref = found.ref
            ev.set("not_found")
            return {"message": FORGOT_MESSAGE}
        user_id = user.id
        ev.user_id = user_id
        if not user.is_active:
            ev.set("inactive")
            return {"message": FORGOT_MESSAGE}

        if not _end_request_tx(db):
            ev.set("error")
            return {"message": FORGOT_MESSAGE}
        if not _admitted_quietly(ev, "email", rate_limit.judge_email, "forgot-password",
                                 payload.email):
            return {"message": FORGOT_MESSAGE}
        loaded, user = _reload_user(db, user_id)
        if not loaded:
            ev.set("error")
            return {"message": FORGOT_MESSAGE}
        if user is None:  # the row went: answered as for no account
            ev.set("not_found")
            return {"message": FORGOT_MESSAGE}
        if not user.is_active:  # checked again on the reloaded row
            ev.set("inactive")
            return {"message": FORGOT_MESSAGE}

        token = _create_email_token(
            db,
            user=user,
            token_type=EmailTokenType.RESET_PASSWORD,
            expire_hours=settings.PASSWORD_RESET_EXPIRE_HOURS,
        )

        reset_url = f"{settings.FRONTEND_BASE_URL.rstrip('/')}/reset-password?token={token}"
        email_payload = build_password_reset_email(recipient=user.email, reset_url=reset_url)
        try:
            sent = send_email(**email_payload)
        except Exception:
            sent = False
        ev.set("sent" if sent else "error")
        return {"message": FORGOT_MESSAGE}


@_post_with_validation_reply("/reset-password")
def reset_password(payload: PasswordResetConfirm, request: Request, db: Session = Depends(get_db)):
    with AuthEvent(request, "reset-password") as ev:
        _judge_or_raise(ev, "ip", rate_limit.judge_ip, "reset-password", ev.ip)
        token = (
            db.query(EmailToken)
            .filter(
                EmailToken.token == payload.token,
                EmailToken.token_type == EmailTokenType.RESET_PASSWORD,
            )
            .first()
        )
        if not token:
            ev.set("invalid_token")
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid or expired token")

        if token.expires_at < utc_now():
            db.delete(token)
            db.commit()
            ev.set("expired_token")
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Token has expired")

        user = token.user
        token_id = token.id
        ev.user_id = user.id
        # Hashed first: the UPDATE takes the user's row, on which a sign-in, a refresh and a
        # reset take turns, and it is held to the end of the transaction.
        user.password_hash = get_password_hash(payload.new_password)
        user.updated_at = utc_now()
        db.flush()
        # The link is judged again now that the row is held. One statement removes all of
        # the person's links, in the order ``_create_email_token`` does.
        removed = dict(db.execute(
            delete(EmailToken).where(
                EmailToken.user_id == user.id,
                EmailToken.token_type == EmailTokenType.RESET_PASSWORD,
            ).returning(EmailToken.id, EmailToken.expires_at)
            .execution_options(synchronize_session=False)
        ).tuples().all())
        expires_at = removed.get(token_id)
        if expires_at is None or expires_at < utc_now():
            db.rollback()
            ev.user_id = None  # as for any bad link, the line names nobody
            if expires_at is None:
                ev.set("invalid_token")
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                                    detail="Invalid or expired token")
            ev.set("expired_token")
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Token has expired")
        revoke_all_refresh_tokens(db, user)
        db.commit()

        ev.set("ok", event="reset_ok")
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
        return send_email(**email_payload)
    except Exception as exc:
        try:
            db.rollback()  # a failed token commit leaves the session unusable
        except Exception:
            pass
        logger.warning("Verification email failed: %s", type(exc).__name__)
        return False
