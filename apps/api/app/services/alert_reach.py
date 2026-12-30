"""Whether a price alert has a way to reach its user."""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.models.device_token import DeviceToken
from app.models.user import User

_APP_OFF = "Email and push alerts are switched off for this app, so this alert can't reach you."
_EMAIL_OFF = "Turn on email notifications in Settings to get this alert."
# Push is the only channel, and only the iPhone app can turn it on.
_PUSH_OFF = "Turn on push notifications in the iPhone app to get this alert."


async def alert_blocked_reason(session: AsyncSession, user_id: uuid.UUID) -> str | None:
    """Why no alert can reach the user, as display copy; None when one can.

    Mirrors what the worker sends: the daily email needs its flag and the
    user's setting, a push needs its flag, the user's setting and a device.
    """
    email = await is_feature_enabled(session, FeatureFlags.EMAIL_NOTIFICATIONS)
    push = await is_feature_enabled(session, FeatureFlags.PUSH_NOTIFICATIONS)
    if not email and not push:
        return _APP_OFF
    user_off = _EMAIL_OFF if email else _PUSH_OFF
    user = await session.get(User, user_id)
    if user is None:
        return user_off
    if email and user.email_notifications_enabled:
        return None
    if push and user.push_notifications_enabled:
        device = await session.execute(select(DeviceToken.id).where(DeviceToken.user_id == user_id).limit(1))
        if device.first() is not None:
            return None
    return user_off
