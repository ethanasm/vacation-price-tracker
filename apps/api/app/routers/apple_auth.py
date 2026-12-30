"""Sign in with Apple, on the website and in the iPhone app.

The website goes to Apple's page and back (``/start``, ``/callback``). The app
shows the system sheet and sends its one-time code (``/mobile-token``). Both
also connect Apple to an account that is already signed in. The rules on who
may come in are shared with Google (``app.services.sign_in``).
"""

from __future__ import annotations

import hmac
import logging
import secrets
import time
import uuid
from urllib.parse import parse_qs

import jwt
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import apple_auth
from app.core.admission import may_use_app
from app.core.apple_auth import AppleCodeRejected, AppleIdentity, AppleSignInError
from app.core.config import settings
from app.core.errors import AppError, AuthenticationRequired, NotFoundError, SignInInUse
from app.db.deps import get_db
from app.models.user import User
from app.routers.auth import (
    TICKET_COOKIE,
    TICKET_PATH,
    MobileTokenResponse,
    UserResponse,
    _user_response,
    ask_mobile,
    ask_web,
    finish_web_sign_in,
    get_current_user,
    issue_mobile_session,
    log_refusal,
    mobile_refusal,
    set_web_session,
    web_refusal,
)
from app.services import sign_in
from app.services.sign_in import Identity, NewAccount, SignInRefused

router = APIRouter(prefix="/v1/auth", tags=["auth"])
logger = logging.getLogger(__name__)

STATE_COOKIE = "vpt_apple_state"
STATE_PATH = "/v1/auth/apple"
MAX_FORM_BYTES = 16_384


class SignInOptions(BaseModel):
    """Ways to sign in besides Google."""

    apple: bool


class AppleCodeRequest(BaseModel):
    """The one-time code from the iPhone's sign-in sheet."""

    code: str


@router.get("/options", response_model=SignInOptions)
async def sign_in_options() -> SignInOptions:
    """What the sign-in screens may show. Needs no sign-in."""
    return SignInOptions(apple=apple_auth.apple_enabled())


def _require_enabled() -> None:
    if not apple_auth.apple_enabled():
        raise NotFoundError("Not found.")


def _identity(apple: AppleIdentity, client_id: str) -> Identity:
    return Identity("apple", apple.sub, apple.email, apple.email_verified, apple.refresh_token, client_id)


# --- Website -------------------------------------------------------------------------


@router.get("/apple/start")
async def start_apple_auth(
    request: Request, connect: bool = False, join: bool = False, db: AsyncSession = Depends(get_db)
) -> RedirectResponse:
    """Go to Apple's sign-in page. ``connect`` and ``join`` are as for Google."""
    _require_enabled()
    claims = {"state": secrets.token_urlsafe(32), "nonce": secrets.token_urlsafe(32), "join": join}
    if connect:
        try:
            claims["connect"] = (await get_current_user(request, db)).id
        except AuthenticationRequired:
            return RedirectResponse(url=settings.frontend_url)
    if join:
        # Its own cookie is Lax, so it stays behind when Apple posts the answer.
        claims["ticket"] = request.cookies.get(TICKET_COOKIE)
    response = RedirectResponse(url=apple_auth.authorize_url(state=claims["state"], nonce=claims["nonce"]))
    lifetime = settings.oauth_session_max_age_seconds
    response.set_cookie(
        STATE_COOKIE,
        jwt.encode(claims | {"exp": int(time.time()) + lifetime}, settings.oauth_session_secret, algorithm="HS256"),
        max_age=lifetime,
        path=STATE_PATH,
        httponly=True,
        secure=True,
        # Apple answers with a form post from its own site, which leaves Lax cookies out.
        samesite="none",
    )
    return response


def _finish(response: RedirectResponse) -> RedirectResponse:
    # 303 turns Apple's POST into a GET.
    response.status_code = 303
    response.delete_cookie(STATE_COOKIE, path=STATE_PATH, secure=True, httponly=True, samesite="none")
    return response


def _state_claims(request: Request, state: str) -> dict | None:
    """The round trip this browser started, or None when the answer is not for it."""
    try:
        claims = jwt.decode(
            request.cookies.get(STATE_COOKIE, ""), settings.oauth_session_secret, algorithms=["HS256"]
        )
    except jwt.PyJWTError:
        return None
    return claims if hmac.compare_digest(str(claims.get("state", "")).encode(), state.encode()) else None


@router.post("/apple/callback")
async def apple_auth_callback(request: Request, db: AsyncSession = Depends(get_db)) -> RedirectResponse:
    """Apple's answer, posted by the browser."""
    _require_enabled()
    body = await request.body()
    form = parse_qs(body[:MAX_FORM_BYTES].decode("utf-8", "replace"))
    claims = _state_claims(request, form.get("state", [""])[0])
    connecting = (claims or {}).get("connect")
    back = f"{settings.frontend_url}/trips/settings" if connecting else f"{settings.frontend_url}/"
    failed = _finish(RedirectResponse(url=f"{back}?error=apple"))
    if form.get("error") == ["user_cancelled_authorize"]:
        return _finish(RedirectResponse(url=back))
    code = form.get("code", [""])[0]
    if claims is None or not code:
        logger.warning("Apple sign-in answer refused", extra={"event": "auth.apple.state_invalid"})
        return failed
    client_id = settings.apple_web_client_id
    try:
        apple = await apple_auth.exchange_code(code, client_id=client_id, nonce=claims["nonce"])
    except AppleSignInError as exc:
        _log_exchange_failure(exc)
        return failed

    if connecting:
        user = await db.get(User, uuid.UUID(connecting))
        if user is None or not may_use_app(email=user.email, approved=user.approved):
            return _finish(RedirectResponse(url=settings.frontend_url))
        try:
            await sign_in.connect(db, user, _identity(apple, client_id))
        except SignInInUse:
            return _finish(RedirectResponse(url=f"{back}?error=apple_in_use"))
        logger.info("Apple connected", extra={"event": "auth.apple.connected", "user_id": str(user.id)})
        return _finish(RedirectResponse(url=f"{back}?connected=apple"))

    try:
        user = await sign_in.sign_in(db, _identity(apple, client_id), create=False)
    except SignInRefused as refused:
        log_refusal("auth.apple", refused)
        return _finish(web_refusal(refused))
    except NewAccount as new:
        return _finish(ask_web(new))
    logger.info("User logged in", extra={"event": "auth.apple.success", "user_id": str(user.id)})
    return _finish(await finish_web_sign_in(db, user, joining=bool(claims.get("join")), ticket=claims.get("ticket")))


def _log_exchange_failure(exc: AppleSignInError) -> None:
    if isinstance(exc, AppleCodeRejected):
        logger.warning("Apple refused the sign-in code", extra={"event": "auth.apple.code_rejected"})
    else:
        logger.error("Apple sign-in failed", exc_info=exc, extra={"event": "auth.apple.exchange_failed"})


# --- iPhone app ----------------------------------------------------------------------


async def _exchange_app_code(code: str) -> Identity:
    _require_enabled()
    client_id = settings.apple_app_client_id
    try:
        return _identity(await apple_auth.exchange_code(code, client_id=client_id), client_id)
    except AppleCodeRejected as exc:
        _log_exchange_failure(exc)
        raise AuthenticationRequired("invalid_apple_code") from None
    except AppleSignInError as exc:
        _log_exchange_failure(exc)
        raise AppError("Apple sign-in failed.") from exc


@router.post("/apple/mobile-token", response_model=MobileTokenResponse)
async def apple_mobile_token(payload: AppleCodeRequest, db: AsyncSession = Depends(get_db)) -> MobileTokenResponse:
    """Exchange the app's one-time code for the same JWT pair Google sign-in gives."""
    identity = await _exchange_app_code(payload.code)
    try:
        user = await sign_in.sign_in(db, identity, create=False)
    except SignInRefused as refused:
        log_refusal("auth.mobile", refused)
        raise mobile_refusal(refused) from None
    except NewAccount as new:
        raise ask_mobile(new) from None
    logger.info(
        "Mobile sign-in successful",
        extra={"event": "auth.mobile.success", "user_id": str(user.id), "provider": "apple"},
    )
    return await issue_mobile_session(user)


@router.post("/apple/connect", response_model=UserResponse)
async def connect_apple(
    payload: AppleCodeRequest,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> UserResponse:
    """Add Apple to the signed-in account, from the app."""
    identity = await _exchange_app_code(payload.code)
    user = await db.get(User, uuid.UUID(current_user.id))
    if user is None:
        raise AuthenticationRequired("Not authenticated")
    await sign_in.connect(db, user, identity)
    logger.info("Apple connected", extra={"event": "auth.apple.connected", "user_id": str(user.id)})
    return _user_response(user)


# --- "Create a new account?" -----------------------------------------------------------


class NewAccountInfo(BaseModel):
    """The sign-in the person is being asked about."""

    provider: sign_in.Provider
    #: None when Apple hides it.
    email: str | None


class TicketRequest(BaseModel):
    ticket: str


@router.get("/new-account", response_model=NewAccountInfo)
async def new_account(request: Request) -> NewAccountInfo:
    """What the website's question is about. 404 once it is answered or too old."""
    identity = sign_in.open_ticket(request.cookies.get(TICKET_COOKIE))
    if identity is None:
        raise NotFoundError("Not found.")
    return NewAccountInfo(provider=identity.provider, email=None if identity.email_hidden else identity.email)


async def _create(db: AsyncSession, ticket: str | None) -> User:
    identity = sign_in.open_ticket(ticket)
    if identity is None:
        raise AuthenticationRequired("sign_in_expired")
    try:
        user = await sign_in.sign_in(db, identity, create=True)
    except SignInRefused as refused:
        log_refusal(f"auth.{identity.provider}", refused)
        raise mobile_refusal(refused) from None
    logger.info(
        "Account created after asking",
        extra={"event": "auth.new_account", "user_id": str(user.id), "provider": identity.provider},
    )
    return user


@router.post("/new-account", status_code=204)
async def create_account_web(request: Request, db: AsyncSession = Depends(get_db)) -> Response:
    """Create it, and sign the browser in."""
    user = await _create(db, request.cookies.get(TICKET_COOKIE))
    response = Response(status_code=204)
    await set_web_session(response, user)
    response.delete_cookie(TICKET_COOKIE, path=TICKET_PATH)
    return response


@router.post("/new-account/mobile", response_model=MobileTokenResponse)
async def create_account_mobile(payload: TicketRequest, db: AsyncSession = Depends(get_db)) -> MobileTokenResponse:
    """Create it, for the app."""
    return await issue_mobile_session(await _create(db, payload.ticket))


@router.post("/join", response_model=UserResponse)
async def join_account(
    payload: TicketRequest,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> UserResponse:
    """Connect the sign-in the app was asked about to the account the person then opened.

    ``sign_in_methods`` in the answer says whether it worked.
    """
    user = await db.get(User, uuid.UUID(current_user.id))
    if user is None:
        raise AuthenticationRequired("Not authenticated")
    await sign_in.finish_joining(db, user, payload.ticket)
    return _user_response(user)
