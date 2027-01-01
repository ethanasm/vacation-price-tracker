"""Route-level gates for the two expensive features: the assistant and manual price refresh.

Each gate runs at the edge of a request, before any work: the operator's kill
switch, then the caller's own daily allowance. They fail closed: a meter that
cannot answer refuses the request (``MeterUnavailable``). The provider and
model chokepoints in ``app.core.spend`` still enforce the limits per call;
these gates exist so a refused request costs nothing and gets a clean error.

Also here: the per-trip refresh cooldown and the owner-checked release of the
refresh-all lock.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import spend
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.errors import AiPermissionNeeded, FeatureDisabled, MeterUnavailable
from app.core.feature_flags import FeatureFlags, is_feature_enabled

logger = logging.getLogger(__name__)

# Delete the refresh-all lock only when it still holds the caller's workflow id.
RELEASE_IF_OWNER_LUA = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
end
return 0
"""


async def require_chat(db: AsyncSession, subject: spend.Subject) -> None:
    """Refuse an assistant request when chat is switched off or the caller is out of budget.

    Raises:
        FeatureDisabled: the ``chat`` flag is off.
        DailyLimitReached: the caller's daily dollar cap is used up.
        GlobalBudgetExceeded: the paid-API backstop is used up.
        MeterUnavailable: the meter cannot answer.
    """
    if not await is_feature_enabled(db, FeatureFlags.CHAT):
        raise FeatureDisabled("The assistant is turned off right now.")
    await spend.ensure_paid_budget(subject)


def require_ai_permission(allowed: bool | None) -> None:
    """Refuse a request that would send the user's data to the AI companies before they said yes.

    Raises:
        AiPermissionNeeded: the user said no, or was never asked.
    """
    if allowed is not True:
        raise AiPermissionNeeded()


async def require_manual_refresh(db: AsyncSession, subject: spend.Subject, *, searches: int | None = None) -> None:
    """Refuse a manual refresh when it is switched off or the caller cannot afford it.

    One check has to fit in the day's budget, and ``searches``, which refreshing every trip takes, in what the
    plan leaves for refreshes. One trip's refresh gives none and is counted as a full check.

    Raises:
        FeatureDisabled: the ``manual_refresh`` flag is off.
        DailyLimitReached: fewer than one check's worth of searches left today.
        AllowanceUsedUp: the plan leaves too few this period.
        MeterUnavailable: the meter cannot answer.
    """
    if not await is_feature_enabled(db, FeatureFlags.MANUAL_REFRESH):
        raise FeatureDisabled("Manual refresh is turned off right now. Prices still update daily.")
    if searches is None or subject.allowance is None:
        await spend.ensure_search_budget(subject)
    else:
        await spend.ensure_allowance(subject, searches)
        await spend.ensure_search_budget(subject, max(1, min(searches, spend.PRICE_CHECK_SEARCHES)))


async def claim_trip_cooldown(redis: Any, trip_id: uuid.UUID | str) -> int | None:
    """Start a trip's refresh cooldown.

    Returns ``None`` when the cooldown was free and is now held, else the
    seconds until it ends. One check is about 12 paid searches, so a trip is
    checked on demand at most once per ``CacheTTL.REFRESH_LOCK``.

    Raises:
        MeterUnavailable: Redis cannot answer (a refresh must not start unguarded).
    """
    key = CacheKeys.trip_refresh_lock(str(trip_id))
    try:
        claimed = await redis.set(key, datetime.now(UTC).isoformat(), ex=CacheTTL.REFRESH_LOCK, nx=True)
        if claimed:
            return None
        remaining = await redis.ttl(key)
    except (RedisError, OSError) as exc:
        logger.warning(
            "Refresh cooldown unavailable; refusing the refresh",
            extra={"event": "refresh.cooldown.unavailable", "error": type(exc).__name__},
        )
        raise MeterUnavailable() from exc
    return remaining if isinstance(remaining, int) and remaining > 0 else CacheTTL.REFRESH_LOCK


async def release_trip_cooldown(redis: Any, trip_id: uuid.UUID | str) -> None:
    """Give a cooldown back when the check it guarded never started. Best effort."""
    try:
        await redis.delete(CacheKeys.trip_refresh_lock(str(trip_id)))
    except (RedisError, OSError) as exc:
        logger.warning(
            "Could not release a refresh cooldown",
            extra={"event": "refresh.cooldown.release_failed", "error": type(exc).__name__},
        )


async def release_refresh_lock_if_owner(redis: Any, user_id: uuid.UUID | str, refresh_group_id: str) -> bool:
    """Clear the user's refresh-all lock only if ``refresh_group_id`` is the run that holds it.

    Any finished workflow id used to clear the lock, so polling the status of
    an old run (or of a single-trip check) released a refresh-all that was
    still running and let another start.
    """
    deleted = await redis.eval(RELEASE_IF_OWNER_LUA, 1, CacheKeys.refresh_lock(str(user_id)), refresh_group_id)
    return bool(deleted)
