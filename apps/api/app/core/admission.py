"""Who may use the app: the allowlist, the block list, approval, and the seat cap.

Worst-case daily spend is admitted users x the per-user cap, so the number of
admitted users is itself a cost control. Admission has an env half and a
database half:

- ``AUTH_ALLOWED_EMAILS`` / ``AUTH_ALLOWED_DOMAINS``: when either is set, only
  matching accounts may sign in (``app.core.auth_allowlist``). Unset is open
  sign-up.
- ``AUTH_BLOCKED_EMAILS``: never admitted, whatever the allowlist says.
- ``REVIEW_SIGN_IN_PASSWORD``: App Review's two accounts are admitted only while
  it is set, and the allowlist doesn't apply to them (``app.core.review_access``).
- ``users.approved``: the per-account switch an admin flips at runtime from the
  Settings page (``app.routers.user_access``). New accounts start approved, or
  unapproved when ``SIGNUP_REQUIRES_APPROVAL`` is on.
- ``MAX_USERS``: a new account is created, or an account approved, only while
  fewer than this many admitted accounts exist.

:func:`may_use_app` is re-checked on every authenticated request, on token
refresh, and by the worker before the daily price checks, so unapproving,
removing or blocking an account takes effect on that user's next request and
stops their scheduled checks.
"""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.auth_allowlist import is_email_allowed, parse_allowlist
from app.core.config import settings
from app.core.review_access import is_review_email, review_sign_in_on
from app.models.user import User


def is_admitted(email: str | None) -> bool:
    """Whether ``email`` passes the live env allowlist and block list."""
    if email and email.strip().lower() in parse_allowlist(settings.auth_blocked_emails):
        return False
    if is_review_email(email):
        return review_sign_in_on()
    return is_email_allowed(
        email,
        emails=parse_allowlist(settings.auth_allowed_emails),
        domains=parse_allowlist(settings.auth_allowed_domains),
    )


def may_use_app(*, email: str | None, approved: bool) -> bool:
    """Whether an existing account may use the app right now: approved and admitted."""
    return bool(approved) and is_admitted(email)


async def admitted_user_count(session: AsyncSession) -> int:
    """How many existing accounts may use the app right now. Each holds one seat."""
    rows = (await session.execute(select(User.email, User.approved))).all()
    return sum(1 for email, approved in rows if may_use_app(email=email, approved=approved))


async def has_free_seat(session: AsyncSession) -> bool:
    """Whether one more account may be admitted under ``MAX_USERS``.

    Count-then-insert is not atomic, so a burst of first sign-ins can admit a
    few more than the cap. The global spend backstops are sized from
    ``MAX_USERS`` and do not move, so that cannot raise the worst-case bill.
    """
    return await admitted_user_count(session) < settings.max_users
