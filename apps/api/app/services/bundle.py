"""Pinpoints Pro comes with a VPT subscription: what Pinpoints' server may ask about an account.

Off until ``PINPOINTS_TOKEN`` and ``PINPOINTS_EMAIL_SECRET`` are set. Pinpoints never sends an
address: it sends a keyed hash of the one its own user proved, made with the same secret.
"""

from __future__ import annotations

import hashlib
import hmac
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.user import User
from app.services.accounts import as_utc, load_account

MIN_SECRET_LENGTH = 32


@dataclass(frozen=True)
class Entitlement:
    active: bool
    #: When it ends, as far as is known now. None when there is nothing to include.
    access_until: int | None
    #: The renewal is due and nobody has confirmed it yet, so ask again soon.
    in_renewal_buffer: bool
    checked_at: int


def bundle_on() -> bool:
    secrets = (settings.pinpoints_token, settings.pinpoints_email_secret)
    return min(len(secret) for secret in secrets) >= MIN_SECRET_LENGTH


def email_hash(email: str) -> str:
    return hmac.new(settings.pinpoints_email_secret.encode(), email.strip().lower().encode(), hashlib.sha256).hexdigest()


async def entitlement(session: AsyncSession, wanted: str) -> Entitlement:
    """Whether the account that proved the hashed address is on a trial or a subscription.

    An account that never pays has nothing to include, and neither has a store's test purchase in
    production, which opens VPT for Apple's reviewer only.
    """
    now = datetime.now(UTC)
    checked_at = int(now.timestamp())
    nothing = Entitlement(False, None, False, checked_at)
    # Hashed on each question, so that changing the secret needs no rewrite. MAX_USERS keeps the list short.
    rows = await session.execute(select(User.id, User.verified_email).where(User.verified_email.is_not(None), User.approved))
    user_id = next((id_ for id_, email in rows if hmac.compare_digest(email_hash(email), wanted)), None)
    if user_id is None:
        return nothing
    account = await load_account(session, user_id)
    bought = account.subscription
    if account.state not in ("trial", "subscribed") or bought is None or account.until is None:
        return nothing
    if bought.sandbox and settings.is_production:
        return nothing
    return Entitlement(True, int(account.until.timestamp()), now >= as_utc(bought.expires_at), checked_at)
