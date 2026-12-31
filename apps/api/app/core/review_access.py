"""The way in for App Review, who can't use Google or Apple sign-in here. Off unless its password is set.

Two accounts, each with a made-up address that no provider can sign in with:
one with example trips, and one that has to subscribe first. They are admitted
only while ``REVIEW_SIGN_IN_PASSWORD`` is set, whatever the allowlist says, so
clearing it signs them out on their next request and stops their price checks.
"""

from __future__ import annotations

import hmac

from app.core.config import settings

#: ``.invalid`` is reserved: it can't receive email or belong to anybody (RFC 2606).
_DOMAIN = "@review.invalid"
EXAMPLES_EMAIL = f"examples{_DOMAIN}"
SUBSCRIBE_EMAIL = f"subscribe{_DOMAIN}"
#: What the reviewer types as the username. Not secret.
_EMAILS = {"reviewer": EXAMPLES_EMAIL, "reviewer-subscribe": SUBSCRIBE_EMAIL}
#: A shorter password counts as none: guessing is slowed only by the per-address request limit.
MIN_PASSWORD_LENGTH = 24


def review_sign_in_on() -> bool:
    return len(settings.review_sign_in_password) >= MIN_PASSWORD_LENGTH


def is_review_email(email: str | None) -> bool:
    return bool(email) and email.strip().lower().endswith(_DOMAIN)


def review_email(username: str, password: str) -> str | None:
    """The account these open, or None."""
    right = hmac.compare_digest(password.encode(), settings.review_sign_in_password.encode())
    return _EMAILS.get(username.strip().lower()) if review_sign_in_on() and right else None
