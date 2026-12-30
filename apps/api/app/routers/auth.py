import hmac
import json
import logging
import uuid
from typing import Literal

import jwt
from authlib.integrations.starlette_client import OAuth
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select

from app.core.admins import is_admin_email
from app.core.admission import is_admitted
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.config import settings
from app.core.constants import CookieNames, JWTClaims, TokenType
from app.core.errors import (
    AccessDenied,
    AppError,
    AuthenticationRequired,
    BadRequestError,
    NoAccountYet,
    NotFoundError,
    SignInInUse,
)
from app.core.google_verify import GoogleIdentity, GoogleTokenError, verify_google_id_token
from app.core.security import create_access_token, create_refresh_token, get_cookie_params
from app.db.deps import get_db
from app.db.redis import redis_client
from app.metrics.activity import activity_log
from app.models.user import User
from app.services import sign_in
from app.services.accounts import load_account
from app.services.sign_in import Identity, NewAccount, SignInRefused


class UserResponse(BaseModel):
    """Response model for authenticated user info."""

    id: str
    email: str
    email_notifications_enabled: bool = True
    push_notifications_enabled: bool = True
    is_admin: bool = False
    #: The ways this account signs in.
    sign_in_methods: list[Literal["google", "apple"]] = []


class CurrentUserResponse(UserResponse):
    #: The app is closed to this account until it starts a trial or subscribes.
    locked: bool = False


def _user_response(user: "User") -> UserResponse:
    """Build the shared user payload (admin status derived from ADMIN_EMAILS)."""
    return UserResponse(
        id=str(user.id),
        email=user.email,
        email_notifications_enabled=user.email_notifications_enabled,
        push_notifications_enabled=user.push_notifications_enabled,
        is_admin=is_admin_email(user.email),
        sign_in_methods=[
            name for name, sub in (("google", user.google_sub), ("apple", user.apple_sub)) if sub
        ],
    )


class MobileTokenRequest(BaseModel):
    """Body the native app POSTs: a Google ID token obtained via Expo AuthSession."""

    id_token: str
    #: The app can ask "create a new account?". Older versions can't, and get one made.
    ask_new: bool = False


class MobileTokenResponse(BaseModel):
    """The JWT pair + user, returned in the BODY (never Set-Cookie) for mobile."""

    access_token: str
    refresh_token: str
    user: UserResponse


class RefreshRequest(BaseModel):
    """Optional body for the mobile refresh path (web sends the cookie instead)."""

    refresh_token: str | None = None


router = APIRouter()
logger = logging.getLogger(__name__)

E2E_SECRET_HEADER = "X-E2E-Token"
E2E_SYNTHETIC_GOOGLE_SUB = "e2e-user-000"
E2E_SYNTHETIC_EMAIL = "e2e@vpt.test"

oauth = OAuth()
oauth.register(
    name="google",
    server_metadata_url="https://accounts.google.com/.well-known/openid-configuration",
    client_id=settings.google_client_id,
    client_secret=settings.google_client_secret,
    client_kwargs={"scope": "openid email profile"},
)


def _build_jwt_data(user_id: uuid.UUID) -> dict:
    return {JWTClaims.SUBJECT: str(user_id)}


def _is_still_allowed(email: str | None) -> bool:
    """Re-check an already-signed-in user against the live sign-in allowlist.

    ``should_allow_sign_in`` only runs at sign-in (OAuth callback / mobile-token
    bridge). Without a per-request re-check, removing someone from
    ``AUTH_ALLOWED_EMAILS`` / ``AUTH_ALLOWED_DOMAINS`` never revokes them: the
    access token is validated on signature alone, and ``/v1/auth/refresh`` mints
    a replacement with a *fresh* 30-day expiry every rotation, so an active
    client stays signed in indefinitely. The allowlist is this app's only
    membership concept, so that made "remove access" a no-op.

    The block list (``AUTH_BLOCKED_EMAILS``) is checked here too, so it works
    the same way under open sign-up. Callers pair this with ``user.approved``
    (see ``_may_continue``), the switch an admin flips from the Settings page.

    Only the allowlist is re-evaluated, not ``email_verified`` — that is a
    property of the Google assertion at sign-in time and isn't available here.
    Mirrors showbook's ``resolveTrpcSession``, which re-checks on every decode.
    """
    return is_admitted(email)


def _may_continue(user: User) -> bool:
    """Whether an existing account may keep using the app: approved and still allowed."""
    return bool(user.approved) and _is_still_allowed(user.email)


def _set_auth_cookies(response: Response, access_token: str, refresh_token: str) -> None:
    cookie_params = get_cookie_params()
    response.set_cookie(
        key=CookieNames.ACCESS_TOKEN,
        value=access_token,
        max_age=settings.access_token_expire_minutes * 60,
        **cookie_params,
    )
    response.set_cookie(
        key=CookieNames.REFRESH_TOKEN,
        value=refresh_token,
        max_age=settings.refresh_token_expire_seconds,
        **cookie_params,
    )


def _refresh_token_key(user_id: uuid.UUID, payload: dict) -> str:
    """Redis key for a refresh token: per-session (jti) when the token carries
    one, else the legacy per-user key (tokens minted before jti existed)."""
    return CacheKeys.refresh_token(str(user_id), payload.get(JWTClaims.JWT_ID))


def _grace_key(user_id: uuid.UUID, payload: dict) -> str:
    return CacheKeys.refresh_token_grace(str(user_id), payload.get(JWTClaims.JWT_ID))


async def _write_rotation_grace(
    user_id: uuid.UUID, payload: dict, presented_token: str, replacement_token: str
) -> None:
    """Remember presented→replacement briefly after a rotation.

    Refresh tokens are single-use: rotation deletes the presented token before
    the response reaches the client. If that response is lost (connection drop
    mid-refresh — observed bricking mobile sessions in prod), the client's only
    credential is a token the server no longer recognizes. The grace record
    lets a retry of the retired token recover the same replacement instead of
    being permanently signed out.
    """
    await redis_client.set(
        _grace_key(user_id, payload),
        json.dumps({"presented": presented_token, "replacement": replacement_token}),
        ex=CacheTTL.REFRESH_TOKEN_GRACE,
    )


async def _grace_replacement(user_id: uuid.UUID, payload: dict, presented_token: str) -> str | None:
    """The replacement refresh token if ``presented_token`` was rotated out
    within the grace window, else None.

    A replay is honored only while the replacement is still the *live* stored
    session token — i.e. the client never received it (the lost-response case).
    Once the session rotates forward or is revoked (logout), the replacement's
    own key is gone and the replay fails closed, so a leaked retired token
    cannot resurrect a dead or superseded session.
    """
    raw = await redis_client.get(_grace_key(user_id, payload))
    if not raw:
        return None
    try:
        record = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(record, dict) or record.get("presented") != presented_token:
        return None
    replacement = record.get("replacement")
    if not isinstance(replacement, str) or not replacement:
        return None
    try:
        replacement_payload = jwt.decode(
            replacement,
            settings.secret_key,
            algorithms=[settings.jwt_algorithm],
        )
    except jwt.PyJWTError:
        return None
    live = await redis_client.get(_refresh_token_key(user_id, replacement_payload))
    if live != replacement:
        return None
    return replacement


async def _store_refresh_token(user_id: uuid.UUID, refresh_token: str) -> None:
    payload = jwt.decode(
        refresh_token,
        settings.secret_key,
        algorithms=[settings.jwt_algorithm],
    )
    await redis_client.set(
        _refresh_token_key(user_id, payload),
        refresh_token,
        ex=settings.refresh_token_expire_seconds,
    )


# --- What every provider's sign-in ends with ----------------------------------------


async def set_web_session(response: Response, user: User) -> None:
    jwt_data = _build_jwt_data(user.id)
    refresh_token = create_refresh_token(data=jwt_data)
    await _store_refresh_token(user.id, refresh_token)
    _set_auth_cookies(response, create_access_token(data=jwt_data), refresh_token)


async def issue_web_session(user: User, path: str = "/trips") -> RedirectResponse:
    """Sign the browser in and send it to its trips, or another page."""
    response = RedirectResponse(url=f"{settings.frontend_url}{path}")
    await set_web_session(response, user)
    return response


async def issue_mobile_session(user: User) -> MobileTokenResponse:
    """The JWT pair the app keeps and sends as ``Authorization: Bearer``."""
    jwt_data = _build_jwt_data(user.id)
    access_token = create_access_token(data=jwt_data)
    refresh_token = create_refresh_token(data=jwt_data)
    await _store_refresh_token(user.id, refresh_token)
    return MobileTokenResponse(access_token=access_token, refresh_token=refresh_token, user=_user_response(user))


def log_refusal(prefix: str, refused: SignInRefused) -> None:
    """``prefix`` is ``auth.google``, ``auth.apple`` or ``auth.mobile``."""
    if refused.reason == "full":
        extra = {"event": "auth.signup.full", "max_users": settings.max_users}
    else:
        extra = {"event": f"{prefix}.{refused.reason}"}
    if refused.user is not None:
        extra["user_id"] = str(refused.user.id)
    logger.warning("Sign-in refused: %s", refused.reason, extra=extra)


def web_refusal(refused: SignInRefused) -> RedirectResponse:
    reason = {"full": "?reason=full", "not_approved": "?reason=approval", "in_use": "?reason=in-use"}
    return RedirectResponse(url=f"{settings.frontend_url}/access-denied{reason.get(refused.reason, '')}")


def mobile_refusal(refused: SignInRefused) -> AccessDenied:
    detail = {"full": "signups_full", "not_approved": "not_approved", "in_use": "sign_in_in_use"}
    return AccessDenied(detail.get(refused.reason, "access_denied"))


#: Holds the ticket of a sign-in that has no account yet, while the website asks about it.
TICKET_COOKIE = "vpt_new_sign_in"
TICKET_PATH = "/v1/auth"


def ask_web(new: NewAccount) -> RedirectResponse:
    """Send the browser to the page that asks whether to create an account."""
    response = RedirectResponse(url=f"{settings.frontend_url}/new-account")
    response.set_cookie(
        TICKET_COOKIE,
        sign_in.ticket_for(new.identity),
        max_age=sign_in.TICKET_SECONDS,
        **(get_cookie_params() | {"path": TICKET_PATH}),
    )
    return response


def ask_mobile(new: NewAccount) -> NoAccountYet:
    identity = new.identity
    return NoAccountYet(
        extra={
            "ticket": sign_in.ticket_for(identity),
            "provider": identity.provider,
            "email": None if identity.email_hidden else identity.email,
        }
    )


async def finish_web_sign_in(db: AsyncSession, user: User, *, joining: bool, ticket: str | None) -> RedirectResponse:
    """Sign the browser in. ``joining`` also connects the sign-in it was asked about, held in ``ticket``."""
    if not joining:
        return await issue_web_session(user)
    joined = await sign_in.finish_joining(db, user, ticket)
    path = f"/trips/settings?connected={joined}" if joined else "/trips/settings?error=not_connected"
    response = await issue_web_session(user, path)
    response.delete_cookie(TICKET_COOKIE, path=TICKET_PATH)
    return response


# --- Google -------------------------------------------------------------------------

#: The signed-in account a round trip to Google adds it to, in the OAuth session cookie.
CONNECT_KEY = "connect_user_id"
#: The person was asked about a new account and said they already have one.
JOIN_KEY = "join"


@router.get("/v1/auth/google/start")
async def start_google_auth(
    request: Request, connect: bool = False, join: bool = False, db: AsyncSession = Depends(get_db)
):
    """Redirects the user to Google for authentication.

    ``connect`` adds Google to the signed-in account. ``join`` opens an existing
    account and connects the sign-in the person was just asked about.
    """
    request.session.pop(CONNECT_KEY, None)
    request.session[JOIN_KEY] = join
    if connect:
        try:
            request.session[CONNECT_KEY] = (await get_current_user(request, db)).id
        except AuthenticationRequired:
            return RedirectResponse(url=settings.frontend_url)
    # Behind the prod reverse proxy (Cloudflare Tunnel), the request reaching
    # uvicorn is plain http on loopback, so request.url_for() would build an
    # http/internal callback that fails Google's redirect_uri_mismatch. Use the
    # configured public origin in production; keep request-derived in dev.
    if settings.is_production:
        redirect_uri = f"{settings.backend_url.rstrip('/')}/v1/auth/google/callback"
    else:
        redirect_uri = request.url_for("google_auth_callback")
    return await oauth.google.authorize_redirect(request, redirect_uri)


@router.get("/v1/auth/google/callback")
async def google_auth_callback(request: Request, db: AsyncSession = Depends(get_db)):
    """Handles the callback from Google and issues JWT tokens."""
    connecting = request.session.pop(CONNECT_KEY, None)
    joining = request.session.pop(JOIN_KEY, False)
    token = await oauth.google.authorize_access_token(request)
    user_info = token.get("userinfo")

    if not user_info:
        raise BadRequestError("Failed to get user info from Google.")
    if not user_info.get("sub") or not user_info.get("email"):
        raise BadRequestError("Missing required user info from Google.")
    identity = Identity("google", user_info["sub"], user_info["email"], user_info.get("email_verified"))

    if connecting:
        user = await db.get(User, uuid.UUID(connecting))
        if user is None or not _may_continue(user):
            return RedirectResponse(url=settings.frontend_url)
        back = f"{settings.frontend_url}/trips/settings"
        try:
            await sign_in.connect(db, user, identity)
        except SignInInUse:
            return RedirectResponse(url=f"{back}?error=google_in_use")
        logger.info("Google connected", extra={"event": "auth.google.connected", "user_id": str(user.id)})
        return RedirectResponse(url=f"{back}?connected=google")

    try:
        user = await sign_in.sign_in(db, identity, create=False)
    except SignInRefused as refused:
        log_refusal("auth.google", refused)
        return web_refusal(refused)
    except NewAccount as new:
        return ask_web(new)
    logger.info("User logged in", extra={"event": "auth.google.success", "user_id": str(user.id)})
    return await finish_web_sign_in(db, user, joining=joining, ticket=request.cookies.get(TICKET_COOKIE))


def _verified_google_identity(id_token: str) -> Identity:
    audiences = settings.google_oauth_mobile_audiences_list
    if not audiences:
        # Missing config is an operator error, not a client error → 500. AppError
        # is the 500-status base in app/core/errors.py.
        logger.error(
            "mobile-token called but GOOGLE_OAUTH_MOBILE_AUDIENCES is unset",
            extra={"event": "auth.mobile.config_error"},
        )
        raise AppError("Mobile auth is not configured.")
    try:
        google: GoogleIdentity = verify_google_id_token(id_token, audiences)
    except GoogleTokenError:
        # Never log the raw token (CWE-117); the event name is enough to triage.
        logger.warning(
            "Mobile Google ID token verification failed",
            extra={"event": "auth.mobile.token_invalid"},
        )
        raise AuthenticationRequired("invalid_google_token") from None
    return Identity("google", google.sub, google.email, google.email_verified)


@router.post("/v1/auth/mobile-token", response_model=MobileTokenResponse)
async def mobile_token(
    payload: MobileTokenRequest,
    db: AsyncSession = Depends(get_db),
) -> MobileTokenResponse:
    """Exchange a Google ID token (from the native app) for the same JWT pair the
    web OAuth callback issues. Returns the pair in the body — the mobile client
    stores it in expo-secure-store and sends `Authorization: Bearer`."""
    identity = _verified_google_identity(payload.id_token)
    try:
        user = await sign_in.sign_in(db, identity, create=not payload.ask_new)
    except SignInRefused as refused:
        log_refusal("auth.mobile", refused)
        raise mobile_refusal(refused) from None
    except NewAccount as new:
        raise ask_mobile(new) from None
    logger.info(
        "Mobile sign-in successful",
        extra={"event": "auth.mobile.success", "user_id": str(user.id), "provider": "google"},
    )
    return await issue_mobile_session(user)


async def _extract_refresh_body_token(request: Request) -> str | None:
    """Pull the refresh token from a mobile JSON body, or return None for the web
    (cookie) path. A present-but-malformed ``refresh_token`` field (non-string or
    empty) raises ``BadRequestError`` so the client gets a 400 instead of a
    confusing 401 from falling through to the cookie path."""
    try:
        raw = await request.json()
    except Exception:  # noqa: BLE001 - no/invalid body is the cookie (web) path
        return None
    if not isinstance(raw, dict) or "refresh_token" not in raw:
        return None
    candidate = raw["refresh_token"]
    if isinstance(candidate, str) and candidate:
        return candidate
    raise BadRequestError("Invalid refresh token in request body.")


@router.post("/v1/auth/refresh")
async def refresh_token(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Refresh the access token. Web sends the refresh token in the
    ``refresh_token_cookie`` cookie and gets new cookies back; mobile sends it in
    a JSON body (``{"refresh_token": ...}``) and gets the new pair in the body."""
    # Detect the mode: a JSON body with a refresh_token means the mobile path.
    body_token = await _extract_refresh_body_token(request)
    refresh_token_value = body_token or request.cookies.get(CookieNames.REFRESH_TOKEN)
    body_mode = body_token is not None

    if not refresh_token_value:
        raise AuthenticationRequired("Refresh token not found.")

    try:
        payload = jwt.decode(
            refresh_token_value,
            settings.secret_key,
            algorithms=[settings.jwt_algorithm],
        )
        user_id = uuid.UUID(payload.get(JWTClaims.SUBJECT))
    except (jwt.PyJWTError, ValueError) as exc:
        raise AuthenticationRequired("Invalid refresh token.") from exc

    # An access token presented here would only fail incidentally (its key is
    # never in Redis); reject it explicitly, mirroring get_current_user.
    if payload.get(JWTClaims.TYPE) != TokenType.REFRESH.value:
        raise AuthenticationRequired("Invalid refresh token.")

    presented_key = _refresh_token_key(user_id, payload)
    stored_token = await redis_client.get(presented_key)
    replayed = False
    if stored_token == refresh_token_value:
        jwt_data = _build_jwt_data(user_id)
        new_access_token = create_access_token(data=jwt_data)
        new_refresh_token = create_refresh_token(data=jwt_data)
        # Rotate within this session only: drop the presented token's key, store
        # the replacement under its own jti. Other sessions' tokens are
        # untouched. The grace record is written before the delete so there is
        # no instant where the presented token is neither valid nor replayable.
        await _write_rotation_grace(user_id, payload, refresh_token_value, new_refresh_token)
        await redis_client.delete(presented_key)
        await _store_refresh_token(user_id, new_refresh_token)
    else:
        # The presented token was already rotated out. If that happened within
        # the grace window, the client likely never received the rotation
        # response (connection dropped mid-refresh) — hand back the same
        # replacement idempotently instead of stranding the session.
        new_refresh_token_or_none = await _grace_replacement(user_id, payload, refresh_token_value)
        if new_refresh_token_or_none is None:
            raise AuthenticationRequired("Refresh token has been rotated or invalidated.")
        new_access_token = create_access_token(data=_build_jwt_data(user_id))
        new_refresh_token = new_refresh_token_or_none
        replayed = True

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalars().first()

    # A refresh mints a replacement with a fresh 30-day expiry, so this is the
    # hop that would otherwise let a removed user stay signed in forever. Reject
    # before handing out new credentials, and drop the stored session so the
    # rotation we just performed can't be reused either.
    if user is None or not _may_continue(user):
        await redis_client.delete(
            _refresh_token_key(user_id, payload),
            _grace_key(user_id, payload),
        )
        logger.warning(
            "Refresh denied by allowlist",
            extra={"event": "auth.token.refresh_deallowlisted", "user_id": str(user_id)},
        )
        raise AuthenticationRequired("Refresh token has been rotated or invalidated.")

    logger.info(
        "User token refresh replayed within grace" if replayed else "User token refreshed",
        extra={
            "event": "auth.token.refresh_replayed" if replayed else "auth.token.refresh",
            "user_id": str(user.id),
        },
    )

    if body_mode:
        return MobileTokenResponse(
            access_token=new_access_token,
            refresh_token=new_refresh_token,
            user=_user_response(user),
        )

    response = Response("Tokens refreshed.", status_code=200)
    _set_auth_cookies(response, new_access_token, new_refresh_token)
    return response


@router.post("/v1/auth/logout")
async def logout(request: Request, db: AsyncSession = Depends(get_db)):
    """Logs the user out by clearing cookies and invalidating the refresh token."""
    refresh_token_value = request.cookies.get(CookieNames.REFRESH_TOKEN)
    if refresh_token_value:
        try:
            payload = jwt.decode(
                refresh_token_value,
                settings.secret_key,
                algorithms=[settings.jwt_algorithm],
            )
            user_id = uuid.UUID(payload.get(JWTClaims.SUBJECT))
            # Revoke only this session's refresh token; other devices stay in.
            # The grace record goes with it so a retired token can't be
            # replayed to resurrect the session after an explicit logout.
            await redis_client.delete(
                _refresh_token_key(user_id, payload),
                _grace_key(user_id, payload),
            )
            result = await db.execute(select(User).where(User.id == user_id))
            user = result.scalars().first()
            if user:
                logger.info(
                    "User logged out: id=%s email=%s",
                    user.id,
                    user.email,
                    extra={"event": "auth.token.revoke", "user_id": str(user.id)},
                )
        except (jwt.PyJWTError, ValueError):
            # If token is invalid, we can't do much but clear cookies anyway
            pass

    response = Response("Logged out successfully.", status_code=200)
    response.delete_cookie(CookieNames.ACCESS_TOKEN, path="/")
    response.delete_cookie(CookieNames.REFRESH_TOKEN, path="/")
    return response


@router.post("/v1/auth/test-login")
async def test_login(
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    """Test-only login. Creates a test user, wipes their existing trips, and
    sets JWT cookies. Only available when ENVIRONMENT=test.

    The trip wipe keeps E2E runs idempotent — without it, the per-user
    `MAX_TRIPS_PER_USER` cap (10) is hit after a few runs of any test that
    creates a trip, and subsequent POST /v1/trips calls fail with 400
    `TripLimitExceeded` even though the request itself is valid.
    """
    from fastapi import HTTPException

    from app.models.trip import Trip

    if settings.environment != "test":
        raise HTTPException(status_code=403, detail="Test login only available in test environment")

    # Find or create test user
    test_google_sub = "test-user-000"
    result = await db.execute(select(User).where(User.google_sub == test_google_sub))
    user = result.scalars().first()
    if not user:
        user = User(
            google_sub=test_google_sub,
            email="test@example.com",
        )
        db.add(user)
        await db.commit()
        await db.refresh(user)

    # Reset trip state so each test run starts from zero
    await db.execute(delete(Trip).where(Trip.user_id == user.id))
    await db.commit()

    # Create access and refresh tokens
    jwt_data = _build_jwt_data(user.id)
    access_token = create_access_token(data=jwt_data)
    refresh_token = create_refresh_token(data=jwt_data)

    # Store refresh token
    await _store_refresh_token(user.id, refresh_token)

    _set_auth_cookies(response, access_token, refresh_token)
    return {"id": str(user.id), "email": user.email}


@router.post("/v1/e2e/mint-token", response_model=MobileTokenResponse)
async def e2e_mint_token(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> MobileTokenResponse:
    """Mint a bearer JWT pair for the synthetic e2e user (P4 mobile-e2e harness).

    Doubly gated: inert (404) unless `E2E_MODE` is on, and requires the shared
    `X-E2E-Token` secret. Returns the pair in the body; the access_token then
    authenticates via the Bearer path in get_current_user (Task 1). Only ever
    enabled on the isolated vpt-e2e backend, never normal prod.
    """
    if not settings.e2e_mode:
        # Endpoint is inert outside e2e — behave as if it does not exist.
        raise NotFoundError("Not found.")

    if not settings.vpt_e2e_backend_token:
        logger.error(
            "e2e mint-token called but VPT_E2E_BACKEND_TOKEN is unset",
            extra={"event": "auth.e2e.config_error"},
        )
        raise AppError("E2E token minting is not configured.")

    provided = request.headers.get(E2E_SECRET_HEADER, "")
    if not provided or not hmac.compare_digest(provided, settings.vpt_e2e_backend_token):
        logger.warning(
            "e2e mint-token rejected: bad or missing secret",
            extra={"event": "auth.e2e.denied"},
        )
        raise AccessDenied("Invalid e2e token.")

    from app.models.trip import Trip

    result = await db.execute(select(User).where(User.google_sub == E2E_SYNTHETIC_GOOGLE_SUB))
    user = result.scalars().first()
    if not user:
        user = User(google_sub=E2E_SYNTHETIC_GOOGLE_SUB, email=E2E_SYNTHETIC_EMAIL)
        db.add(user)
        await db.commit()
        await db.refresh(user)

    # Reset the synthetic user's trip state so each e2e run starts from zero
    # (mirrors the test-login wipe). Without it the mobile create-trip flow's
    # fixed-name "Maestro Test Trip" collides on re-run (409 DuplicateTripName),
    # and the per-user MAX_TRIPS_PER_USER cap is eventually hit. The mint step
    # runs once per run before any flow, so trip-detail / trips-list still read
    # the trip create-trip seeds within the same run.
    await db.execute(delete(Trip).where(Trip.user_id == user.id))
    await db.commit()

    jwt_data = _build_jwt_data(user.id)
    access_token = create_access_token(data=jwt_data)
    refresh_token = create_refresh_token(data=jwt_data)
    await _store_refresh_token(user.id, refresh_token)

    logger.info(
        "Minted e2e bearer token",
        extra={"event": "auth.e2e.minted", "user_id": str(user.id)},
    )
    return MobileTokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        user=_user_response(user),
    )


def _extract_access_token(request: Request) -> str | None:
    """Resolve the access-token JWT from the cookie (web) or, failing that, an
    ``Authorization: Bearer <jwt>`` header (mobile). The cookie wins so the web
    flow is unchanged; the bearer path is additive and backwards-compatible."""
    cookie_token = request.cookies.get(CookieNames.ACCESS_TOKEN)
    if cookie_token:
        return cookie_token
    auth_header = request.headers.get("Authorization")
    if auth_header:
        scheme, _, credential = auth_header.partition(" ")
        if scheme.lower() == "bearer" and credential:
            return credential
    return None


async def get_current_user(request: Request, db: AsyncSession = Depends(get_db)) -> UserResponse:
    """The signed-in user, or 401."""
    access_token = _extract_access_token(request)

    if not access_token:
        raise AuthenticationRequired("Not authenticated")

    try:
        payload = jwt.decode(
            access_token,
            settings.secret_key,
            algorithms=[settings.jwt_algorithm],
        )

        # Verify this is an access token, not a refresh token
        token_type = payload.get(JWTClaims.TYPE)
        if token_type != TokenType.ACCESS.value:
            raise AuthenticationRequired("Invalid token type")

        user_id = uuid.UUID(payload.get(JWTClaims.SUBJECT))

    except jwt.ExpiredSignatureError:
        raise AuthenticationRequired("Token has expired") from None
    except (jwt.PyJWTError, ValueError):
        raise AuthenticationRequired("Invalid token") from None

    # Fetch user from database
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalars().first()

    if not user:
        raise AuthenticationRequired("User not found")

    # Deauthorization takes effect on the next request, not when the token
    # happens to expire. See _is_still_allowed.
    if not _may_continue(user):
        logger.warning(
            "Access denied for an existing session: unapproved or no longer allowed",
            extra={"event": "auth.session.deallowlisted", "user_id": str(user.id)},
        )
        raise AuthenticationRequired("Not authenticated")

    activity_log.record(user.id)
    return _user_response(user)


@router.get("/v1/auth/me", response_model=CurrentUserResponse)
async def get_me(
    db: AsyncSession = Depends(get_db), current_user: UserResponse = Depends(get_current_user)
) -> CurrentUserResponse:
    """Who is signed in, and whether the app is open to them. The clients ask this first."""
    account = await load_account(db, current_user.id)
    return CurrentUserResponse(**current_user.model_dump(), locked=not account.may_check)


@router.post("/v1/auth/google/connect", response_model=UserResponse)
async def connect_google(
    payload: MobileTokenRequest,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> UserResponse:
    """Add Google to the signed-in account, from the app."""
    identity = _verified_google_identity(payload.id_token)
    user = await db.get(User, uuid.UUID(current_user.id))
    if user is None:
        raise AuthenticationRequired("Not authenticated")
    await sign_in.connect(db, user, identity)
    logger.info("Google connected", extra={"event": "auth.google.connected", "user_id": str(user.id)})
    return _user_response(user)
