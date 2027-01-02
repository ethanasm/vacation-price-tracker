"""Pinpoints Pro comes with a VPT subscription: what Pinpoints' server may ask about an account.

Off until ``PINPOINTS_TOKEN`` and ``PINPOINTS_EMAIL_SECRET`` are set. Pinpoints never sends an
address: it sends a keyed hash of the one its own user proved, made with the same secret.

Pinpoints keeps an answer until ``access_until``, so it has to hear of a plan that ends before that.
Whatever can end one asks :func:`including` before its commit and calls :func:`tell_ended` after it.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients import pinpoints
from app.core.admission import may_use_app
from app.core.config import settings
from app.core.pinpoints import link_on
from app.models.user import User
from app.services.accounts import as_utc, load_account

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Entitlement:
    active: bool
    #: When it ends, as far as is known now. None when there is nothing to include.
    access_until: int | None
    #: The renewal is due and nobody has confirmed it yet, so ask again soon.
    in_renewal_buffer: bool
    checked_at: int


def email_hash(email: str) -> str:
    return hmac.new(settings.pinpoints_email_secret.encode(), email.strip().lower().encode(), hashlib.sha256).hexdigest()


def _proved(user: User, wanted: str) -> bool:
    return any(email and hmac.compare_digest(email_hash(email), wanted) for email in (user.google_email, user.apple_email))


async def entitlement(session: AsyncSession, wanted: str) -> Entitlement:
    """Whether the account that proved the hashed address is on a trial or a subscription.

    An account that never pays has nothing to include, and neither has a store's test purchase in
    production, which opens VPT for Apple's reviewer only.
    """
    now = datetime.now(UTC)
    checked_at = int(now.timestamp())
    nothing = Entitlement(False, None, False, checked_at)
    # Hashed on each question, so that changing the secret needs no rewrite. MAX_USERS keeps the list short.
    users = (await session.execute(select(User).where(or_(User.google_email.is_not(None), User.apple_email.is_not(None))))).scalars()
    user = next((user for user in users if _proved(user, wanted)), None)
    if user is None or not may_use_app(email=user.email, approved=user.approved):
        return nothing
    account = await load_account(session, user.id)
    bought = account.subscription
    if account.state not in ("trial", "subscribed") or bought is None or account.until is None:
        return nothing
    if bought.sandbox and settings.is_production:
        return nothing
    return Entitlement(True, int(account.until.timestamp()), account.until > as_utc(bought.expires_at), checked_at)


async def including(session: AsyncSession, *emails: str | None) -> list[str]:
    """The hashes of those proven addresses that include Pinpoints Pro now. None while the link is off."""
    if not link_on():
        return []
    wanted = sorted({email_hash(email) for email in emails if email})
    return [one for one in wanted if (await entitlement(session, one)).active]


async def tell_ended(session: AsyncSession, before: list[str]) -> None:
    """Tell Pinpoints which of ``before`` include nothing any more. Call it after the commit that changed them.

    Asked by address and not by account: a second subscription, or another account that proved the
    address since, still includes it. A plan that only got shorter is left to Pinpoints' daily question.
    Never raises: the change is saved, and what the caller does next (an email, revoking tokens) has to happen.
    """
    if not before:
        return
    try:
        ended = [one for one in before if not (await entitlement(session, one)).active]
        # Lets go of the connection: what follows may wait for a store.
        await session.commit()
    except Exception as exc:
        await session.rollback()
        logger.warning("Could not see which plans ended early", exc_info=exc, extra={"event": "bundle.revoked.failed"})
        return
    # Read after the change was saved, so that no answer from before it is newer.
    now = int(datetime.now(UTC).timestamp())
    for one in ended:
        pinpoints.tell_ended(one, now)
