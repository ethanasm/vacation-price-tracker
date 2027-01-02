"""Whether a price alert or a reminder has a way to reach its user."""

import uuid
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.models.device_token import DeviceToken
from app.models.user import User

Channel = Literal["email", "push"]

_APP_OFF = "Email and push alerts are switched off for this app, so this alert can't reach you."
_EMAIL_OFF = "Turn on email notifications in Settings to get this alert."
# Push is the only channel, and only the iPhone app can turn it on.
_PUSH_OFF = "Turn on push notifications in the iPhone app to get this alert."


async def open_channels(session: AsyncSession, user_id: uuid.UUID) -> list[Channel]:
    """The ways a message can reach the user now.

    Mirrors what the worker sends: an email needs its flag and the user's
    setting, a push needs its flag, the user's setting and a device.
    """
    user = await session.get(User, user_id)
    if user is None:
        return []
    channels: list[Channel] = []
    if user.email_notifications_enabled and await is_feature_enabled(session, FeatureFlags.EMAIL_NOTIFICATIONS):
        channels.append("email")
    if user.push_notifications_enabled and await is_feature_enabled(session, FeatureFlags.PUSH_NOTIFICATIONS):
        device = await session.execute(select(DeviceToken.id).where(DeviceToken.user_id == user_id).limit(1))
        if device.first() is not None:
            channels.append("push")
    return channels


async def alert_blocked_reason(session: AsyncSession, user_id: uuid.UUID) -> str | None:
    """Why no alert can reach the user, as display copy; None when one can."""
    if await open_channels(session, user_id):
        return None
    if await is_feature_enabled(session, FeatureFlags.EMAIL_NOTIFICATIONS):
        return _EMAIL_OFF
    return _PUSH_OFF if await is_feature_enabled(session, FeatureFlags.PUSH_NOTIFICATIONS) else _APP_OFF
