"""Sign in with Apple, on the website and in the iPhone app.

The website goes to Apple's page and back (``/start``, ``/callback``). The app
shows the system sheet and sends its one-time code (``/mobile-token``). The
rules on who may come in are shared with Google (``app.services.sign_in``).
"""

from __future__ import annotations

import hmac
import logging
import secrets
import time
from urllib.parse import parse_qs

import jwt
from fastapi import APIRouter, Depends, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import apple_auth
from app.core.apple_auth import AppleCodeRejected, AppleIdentity, AppleSignInError
from app.core.config import settings
from app.core.errors import AppError, AuthenticationRequired, NotFoundError
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.core.review_access import review_sign_in_on
from app.db.deps import get_db
from app.routers.auth import (
    MobileTokenResponse,
    issue_mobile_session,
    issue_web_session,
    log_refusal,
    mobile_refusal,
    web_refusal,
)
from app.services import sign_in
from app.services.accounts import sign_in_mark
from app.services.sign_in import Identity, SignInRefused

router = APIRouter(prefix="/v1/auth", tags=["auth"])
logger = logging.getLogger(__name__)

STATE_COOKIE = "vpt_apple_state"
STATE_PATH = "/v1/auth/apple"
MAX_FORM_BYTES = 16_384


class SignInOptions(BaseModel):
    """Ways to sign in besides Google."""

    apple: bool
    #: App Review's username and password. Only the iPhone app shows them.
    review: bool = False
    #: The redesigned screens are on, the one before signing in included.
    journeys_v2: bool = False


class AppleCodeRequest(BaseModel):
    """The one-time code from the iPhone's sign-in sheet."""

    code: str


@router.get("/options", response_model=SignInOptions)
async def sign_in_options(db: AsyncSession = Depends(get_db)) -> SignInOptions:
    """What the sign-in screens may show. Needs no sign-in."""
    return SignInOptions(
        apple=apple_auth.apple_enabled(),
        review=review_sign_in_on(),
        journeys_v2=await is_feature_enabled(db, FeatureFlags.JOURNEYS_V2),
    )


def _require_enabled() -> None:
    if not apple_auth.apple_enabled():
        raise NotFoundError("Not found.")


def _identity(apple: AppleIdentity, client_id: str) -> Identity:
    return Identity("apple", apple.sub, apple.email, apple.email_verified, apple.refresh_token, client_id, apple_private=apple.is_private)


# --- Website -------------------------------------------------------------------------


@router.get("/apple/start")
async def start_apple_auth() -> RedirectResponse:
    """Go to Apple's sign-in page."""
    _require_enabled()
    claims = {"state": secrets.token_urlsafe(32), "nonce": secrets.token_urlsafe(32)}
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
    back = f"{settings.frontend_url}/"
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

    try:
        user = await sign_in.sign_in(db, _identity(apple, client_id))
    except SignInRefused as refused:
        log_refusal("auth.apple", refused)
        return _finish(web_refusal(refused))
    logger.info("User logged in", extra={"event": "auth.apple.success", "user_id": str(user.id)} | sign_in_mark(user))
    return _finish(await issue_web_session(user))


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
        user = await sign_in.sign_in(db, identity)
    except SignInRefused as refused:
        log_refusal("auth.mobile", refused)
        raise mobile_refusal(refused) from None
    logger.info(
        "Mobile sign-in successful",
        extra={"event": "auth.mobile.success", "user_id": str(user.id), "provider": "apple"} | sign_in_mark(user),
    )
    return await issue_mobile_session(user)
