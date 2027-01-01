"""Sign in with Apple: the client secret, the code exchange, and the revocation
Apple requires when an account is deleted (its technote TN3194).

Off unless ``APPLE_TEAM_ID``, ``APPLE_KEY_ID`` and ``APPLE_PRIVATE_KEY`` are set.
One key serves both clients: the website signs in as ``APPLE_WEB_CLIENT_ID`` (a
Services ID) and the iPhone app as ``APPLE_APP_CLIENT_ID`` (its bundle id).
"""

from __future__ import annotations

import base64
import logging
import time
from dataclasses import dataclass
from functools import lru_cache
from urllib.parse import urlencode

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePrivateKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key

from app.core.config import settings
from app.core.sealed import seal, unseal

logger = logging.getLogger(__name__)

ISSUER = "https://appleid.apple.com"
TIMEOUT_SECONDS = 10.0
#: Someone is waiting on the delete screen, and their account is already gone.
REVOKE_TIMEOUT_SECONDS = 4.0
#: Apple accepts up to six months. Each secret is signed for one use.
SECRET_SECONDS = 600


class AppleSignInError(Exception):
    """Apple could not be asked, or its answer was not usable."""


class AppleCodeRejected(AppleSignInError):
    """The one-time code was refused: expired, already used, or not ours."""


@dataclass(frozen=True)
class AppleIdentity:
    sub: str
    #: Empty when Apple left it out, which it may do for someone who has signed in before.
    email: str
    email_verified: bool | None
    refresh_token: str | None = None
    #: Apple hid the real address and made this one up ("Hide My Email").
    is_private: bool = False


@lru_cache(maxsize=4)
def _load_key(raw: str) -> EllipticCurvePrivateKey | None:
    """The .p8 file as one base64 line, or as pasted with ``\\n`` escapes."""
    try:
        text = raw.replace("\\n", "\n") if "BEGIN" in raw else base64.b64decode(raw).decode()
        key = load_pem_private_key(text.encode(), password=None)
        if isinstance(key, EllipticCurvePrivateKey):
            return key
    except ValueError:
        pass
    # The error text can quote the key, so it is not logged.
    logger.error("APPLE_PRIVATE_KEY is unreadable", extra={"event": "auth.apple.config_error"})
    return None


def apple_enabled() -> bool:
    """Whether Sign in with Apple is set up. The clients hide the button when it is not."""
    return bool(
        settings.apple_team_id
        and settings.apple_key_id
        and settings.apple_private_key
        and _load_key(settings.apple_private_key)
    )


def client_secret(client_id: str) -> str:
    """The short-lived token Apple takes as a client secret."""
    key = _load_key(settings.apple_private_key)
    if key is None:
        raise AppleSignInError("Sign in with Apple is not set up")
    now = int(time.time())
    claims = {"iss": settings.apple_team_id, "iat": now, "exp": now + SECRET_SECONDS, "aud": ISSUER, "sub": client_id}
    return jwt.encode(claims, key, algorithm="ES256", headers={"kid": settings.apple_key_id})


def web_redirect_uri() -> str:
    return f"{settings.backend_url.rstrip('/')}/v1/auth/apple/callback"


def authorize_url(*, state: str, nonce: str) -> str:
    """Apple's sign-in page. It answers with a form post, which asking for the email requires."""
    return f"{ISSUER}/auth/authorize?" + urlencode(
        {
            "client_id": settings.apple_web_client_id,
            "redirect_uri": web_redirect_uri(),
            "response_type": "code",
            "response_mode": "form_post",
            "scope": "email",
            "state": state,
            "nonce": nonce,
        }
    )


async def exchange_code(code: str, *, client_id: str, nonce: str | None = None) -> AppleIdentity:
    """Trade a one-time code for who signed in.

    The identity comes back from Apple over TLS in answer to our own signed
    request, so its signature needs no separate check (OpenID Connect Core
    3.1.3.7), and a code works once, so a captured one cannot be replayed.

    Raises:
        AppleCodeRejected: the code was refused.
        AppleSignInError: anything else.
    """
    form = {
        "client_id": client_id,
        "client_secret": client_secret(client_id),
        "code": code,
        "grant_type": "authorization_code",
    }
    if client_id == settings.apple_web_client_id:
        form["redirect_uri"] = web_redirect_uri()
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            response = await client.post(f"{ISSUER}/auth/token", data=form)
        body = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise AppleSignInError("Apple did not answer the code exchange") from exc
    error = body.get("error") if isinstance(body, dict) else "not_an_object"
    if error == "invalid_grant":
        raise AppleCodeRejected("invalid_grant")
    if response.status_code != 200 or error:
        # `invalid_client` here means the key, team or client id is wrong.
        raise AppleSignInError(f"Apple refused the code exchange: {response.status_code} {error or ''}".strip())
    try:
        claims = jwt.decode(
            body["id_token"], options={"verify_signature": False, "verify_exp": True, "verify_aud": True, "verify_iss": True},
            audience=client_id, issuer=ISSUER, algorithms=["RS256"],
        )
    except (KeyError, jwt.PyJWTError) as exc:
        raise AppleSignInError("Apple's answer had no usable identity") from exc
    if nonce is not None and claims.get("nonce") != nonce:
        raise AppleSignInError("Apple's answer was for another sign-in")
    if not claims.get("sub"):
        raise AppleSignInError("Apple's answer had no account id")
    email = str(claims.get("email") or "")
    return AppleIdentity(
        sub=str(claims["sub"]),
        email=email,
        # Apple sends these two as a boolean or as a string.
        email_verified=str(claims.get("email_verified")).lower() == "true" if email else None,
        refresh_token=body.get("refresh_token"),
        is_private=str(claims.get("is_private_email")).lower() == "true",
    )


# --- Refresh tokens ---------------------------------------------------------------
#
# Kept only so that deleting an account can revoke its sign-in. Apple issues one
# per client, and a new one each time someone who removed the app comes back, so
# each sign-in replaces the one for its client.


_PURPOSE = "apple-refresh-tokens"


def keep_token(stored: str | None, client_id: str, token: str | None) -> str | None:
    """``stored`` with this client's token replaced. Unchanged when Apple sent none."""
    if not token:
        return stored
    return seal(_PURPOSE, (unseal(_PURPOSE, stored) or {}) | {client_id: token})


async def revoke(stored: str | None, user_id: str) -> bool:
    """Tell Apple the account is gone, once per client. Best effort: a failure is logged,
    and the person can still remove the app in their Apple Account settings."""
    tokens = unseal(_PURPOSE, stored)
    if not tokens or not apple_enabled():
        reason = "no_token" if not tokens else "not_configured"
        logger.warning(
            "Apple sign-in was not revoked",
            extra={"event": "auth.apple.revoke_failed", "user_id": user_id, "reason": reason},
        )
        return False
    failed: Exception | None = None
    async with httpx.AsyncClient(timeout=REVOKE_TIMEOUT_SECONDS) as client:
        for client_id, token in tokens.items():
            form = {
                "client_id": client_id,
                # A token can only be revoked by the client it was issued to.
                "client_secret": client_secret(client_id),
                "token": token,
                "token_type_hint": "refresh_token",
            }
            try:
                (await client.post(f"{ISSUER}/auth/revoke", data=form)).raise_for_status()
            except httpx.HTTPError as exc:
                failed = exc
    if failed is not None:
        logger.warning(
            "Apple revoke failed",
            exc_info=failed,
            extra={"event": "auth.apple.revoke_failed", "user_id": user_id, "reason": "request"},
        )
        return False
    logger.info("Apple sign-in revoked", extra={"event": "auth.apple.revoked", "user_id": user_id})
    return True
