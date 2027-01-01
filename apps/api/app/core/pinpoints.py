"""Pinpoints' server as a caller: whether the link with it is on, and whether a request is its own."""

import hmac

from app.core.config import settings

MIN_SECRET_LENGTH = 32


def link_on() -> bool:
    token, secret = settings.pinpoints_token, settings.pinpoints_email_secret
    return min(len(token), len(secret)) >= MIN_SECRET_LENGTH and token != secret


def is_pinpoints(authorization: str | None) -> bool:
    expected = f"Bearer {settings.pinpoints_token}"
    return link_on() and hmac.compare_digest((authorization or "").encode(), expected.encode())
