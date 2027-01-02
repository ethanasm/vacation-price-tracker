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
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients import pinpoints
from app.core.admission import may_use_app
from app.core.config import settings
from app.core.pinpoints import link_on
from app.models.user import User
from app.services.accounts import as_utc, load_account, paid_until, running_subscriptions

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
    if (await load_account(session, user.id)).state not in ("trial", "subscribed"):
        return nothing
    # The one that ends last counts, whichever of them the account goes by.
    bought = [row for row in await running_subscriptions(session, user.id) if not (row.sandbox and settings.is_production)]
    last = max(bought, key=lambda row: paid_until(row, now), default=None)
    if last is None or paid_until(last, now) <= now:
        return nothing
    until = paid_until(last, now)
    return Entitlement(True, int(until.timestamp()), until > as_utc(last.expires_at), checked_at)


async def including(session: AsyncSession, *emails: str | None) -> dict[str, int]:
    """Until when each of those proven addresses includes Pinpoints Pro, by its hash. Empty while the link is off."""
    if not link_on():
        return {}
    return await _ends(session, sorted({email_hash(email) for email in emails if email}))


async def _ends(session: AsyncSession, hashes: Iterable[str]) -> dict[str, int]:
    answers = {one: await entitlement(session, one) for one in hashes}
    return {one: answer.access_until for one, answer in answers.items() if answer.access_until is not None}


async def tell_ended(session: AsyncSession, before: dict[str, int]) -> None:
    """Tell Pinpoints which of ``before`` include nothing any more, or end sooner. Call it after the commit that changed them.

    Asked by address and not by account: a second subscription, or another account that proved the
    address since, still includes it, to its own end.
    Never raises: the change is saved, and what the caller does next (an email, revoking tokens) has to happen.
    """
    if not before:
        return
    try:
        after = await _ends(session, before)
        # Lets go of the connection: what follows may wait for a store.
        await session.commit()
    except Exception as exc:
        await session.rollback()
        logger.warning("Could not see which plans ended early", exc_info=exc, extra={"event": "bundle.revoked.failed"})
        return
    # Read after the change was saved, so that no answer from before it is newer.
    now = int(datetime.now(UTC).timestamp())
    for one, until in before.items():
        left = after.get(one)
        if left is None or left < until:
            pinpoints.tell_ended(one, now, left)
