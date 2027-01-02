"""Permanent account deletion: every row, session and workflow tied to a user.

Three stores hold per-user state, and each is handled differently:

- **Postgres** is the source of truth and the only step that can fail the
  request once the subscription is cancelled. Rows are deleted explicitly, children first, in one transaction.
  The migrations declare ``ON DELETE CASCADE`` on every foreign key below, so
  ``DELETE FROM users`` alone would do it on Postgres; the explicit order is
  there so the result does not depend on that (``Trip.user_id`` carries no
  ``ondelete`` in the model, and the SQLite test database does not enforce
  foreign keys at all). ``USER_OWNED_TABLES`` is checked against the model
  metadata by a test, so a new table with a user or trip foreign key fails CI
  until it is added here.
- **Redis** holds refresh tokens and a few caches. Cleanup is best effort: once
  the user row is gone, both the access token and the refresh token are
  rejected by the user lookup in ``routers/auth.py``, so a Redis outage leaves
  dead keys behind, not a live session. The account's own spend counters go too;
  the app-wide ones keep what it spent, under no name.
- **Temporal** has no per-user schedule. The daily sweep reads users and trips
  from Postgres on each run, so a deleted account simply is not in the next
  one. Workflows already in flight are cancelled where their id is known
  (single-trip price checks, a manual refresh-all, the look-ups of more flight
  combinations); a check of the daily run ends when it
  saves, which finds no trip.

Before any of that, a subscription bought on the website is cancelled
(``services.billing.close_account``). If it can't be, nothing is deleted.
"""

from __future__ import annotations

import logging
import uuid

from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import apple_auth, spend
from app.core.cache_keys import CacheKeys
from app.core.errors import BillingUnavailable
from app.db.redis import redis_client
from app.models import (
    CancellationReminder,
    Conversation,
    DeviceToken,
    HotelCancellation,
    Message,
    NotificationOutbox,
    NotificationRule,
    PriceSnapshot,
    SnapshotLegOffers,
    SnapshotTicketFares,
    SnapshotTicketPrice,
    Subscription,
    Trip,
    TripComparedFlights,
    TripDraft,
    TripDraftConfirmation,
    TripExcludedOffer,
    TripExtraCosts,
    TripFlightPrefs,
    TripHotelPrefs,
    TripLeg,
    TripPurchase,
    TripTicket,
    User,
    UserActivityDay,
    WeekComparison,
)
from app.services import billing, bundle
from app.services.temporal import cancel_workflows, comparison_workflow_id, trip_workflow_ids

logger = logging.getLogger(__name__)

# Every table that hangs off a user, directly or through a trip, snapshot or
# conversation. Deletion order is children first. Checked against the model
# metadata by tests/services/test_account_deletion.py.
USER_OWNED_TABLES: tuple[str, ...] = (
    NotificationOutbox.__tablename__,
    SnapshotTicketFares.__tablename__,
    SnapshotTicketPrice.__tablename__,
    SnapshotLegOffers.__tablename__,
    TripLeg.__tablename__,
    TripTicket.__tablename__,
    PriceSnapshot.__tablename__,
    NotificationRule.__tablename__,
    TripFlightPrefs.__tablename__,
    TripHotelPrefs.__tablename__,
    TripExcludedOffer.__tablename__,
    TripComparedFlights.__tablename__,
    TripExtraCosts.__tablename__,
    TripDraft.__tablename__,
    CancellationReminder.__tablename__,
    HotelCancellation.__tablename__,
    TripPurchase.__tablename__,
    Trip.__tablename__,
    TripDraftConfirmation.__tablename__,
    Message.__tablename__,
    Conversation.__tablename__,
    DeviceToken.__tablename__,
    UserActivityDay.__tablename__,
    WeekComparison.__tablename__,
    Subscription.__tablename__,
    User.__tablename__,
)

_TRIP_CHILD_MODELS = (
    SnapshotTicketFares,
    SnapshotTicketPrice,
    SnapshotLegOffers,
    TripLeg,
    TripTicket,
    PriceSnapshot,
    NotificationRule,
    TripFlightPrefs,
    TripHotelPrefs,
    TripExcludedOffer,
    TripComparedFlights,
    TripExtraCosts,
    TripDraft,
    CancellationReminder,
    HotelCancellation,
    TripPurchase,
)


async def delete_user_rows(db: AsyncSession, user_id: uuid.UUID) -> list[uuid.UUID]:
    """Delete the user and everything they own. Commits. Returns the deleted trip ids."""
    trip_ids = list((await db.execute(select(Trip.id).where(Trip.user_id == user_id))).scalars().all())
    owned_trips = select(Trip.id).where(Trip.user_id == user_id)
    owned_conversations = select(Conversation.id).where(Conversation.user_id == user_id)

    statements = [
        delete(NotificationOutbox).where(
            or_(NotificationOutbox.user_id == user_id, NotificationOutbox.trip_id.in_(owned_trips))
        ),
        *(delete(model).where(model.trip_id.in_(owned_trips)) for model in _TRIP_CHILD_MODELS),
        delete(Trip).where(Trip.user_id == user_id),
        delete(Message).where(Message.conversation_id.in_(owned_conversations)),
        delete(Conversation).where(Conversation.user_id == user_id),
        delete(DeviceToken).where(DeviceToken.user_id == user_id),
        delete(UserActivityDay).where(UserActivityDay.user_id == user_id),
        delete(WeekComparison).where(WeekComparison.user_id == user_id),
        delete(TripDraftConfirmation).where(TripDraftConfirmation.user_id == user_id),
        delete(Subscription).where(Subscription.user_id == user_id),
        delete(User).where(User.id == user_id),
    ]
    for statement in statements:
        await db.execute(statement.execution_options(synchronize_session=False))
    await db.commit()
    return trip_ids


def _redis_key_patterns(user_id: uuid.UUID, trip_ids: list[uuid.UUID]) -> list[str]:
    uid = str(user_id)
    patterns = [
        # Legacy per-user key and every per-session (jti) key, plus grace records.
        f"{CacheKeys.refresh_token(uid)}*",
        f"{CacheKeys.refresh_token_grace(uid)}*",
        f"{CacheKeys.insights_summary(uid, '')}*",
        CacheKeys.rate_limit(f"user:{uid}", "*"),
    ]
    for trip_id in trip_ids:
        tid = str(trip_id)
        patterns.append(f"{CacheKeys.insights_memo(tid, '')}*")
        # Memos written before the v2 key (they carry no basis key) until they expire.
        patterns.append(f"insights:memo:{tid}:*")
        patterns.append(f"{CacheKeys.insights_card(tid, '')}*")
    return patterns


async def purge_user_redis(user_id: uuid.UUID, trip_ids: list[uuid.UUID]) -> str | None:
    """Revoke every refresh token and drop the user's caches. Best effort.

    Returns the id of a manual refresh-all workflow that was in flight (read
    from the refresh lock before it is dropped), if any.
    """
    refresh_group_id: str | None = None
    try:
        lock_key = CacheKeys.refresh_lock(str(user_id))
        existing = await redis_client.get(lock_key)
        if isinstance(existing, (bytes, bytearray)):
            existing = existing.decode("utf-8")
        if isinstance(existing, str) and existing:
            refresh_group_id = existing

        keys = [lock_key, *(CacheKeys.trip_refresh_lock(str(trip_id)) for trip_id in trip_ids)]
        for pattern in _redis_key_patterns(user_id, trip_ids):
            async for key in redis_client.scan_iter(match=pattern, count=500):
                keys.append(key)
        await redis_client.delete(*keys)
    except Exception as exc:
        logger.warning(
            "Account deletion could not clear Redis keys",
            exc_info=exc,
            extra={"event": "users.delete.redis_failed", "user_id": str(user_id)},
        )
    return refresh_group_id


async def forget_spend(user_id: uuid.UUID) -> None:
    """Drop the account's own spend counters. Best effort: they expire by themselves."""
    try:
        await spend.forget_user(str(user_id))
    except Exception as exc:
        logger.warning(
            "Account deletion could not clear the spend counters",
            exc_info=exc,
            extra={"event": "users.delete.redis_failed", "user_id": str(user_id)},
        )


async def delete_account(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Permanently delete a user: their subscription, database rows, Redis sessions and caches, in-flight workflows.

    Raises:
        BillingUnavailable: the website subscription could not be cancelled, so nothing was deleted.
    """
    try:
        await billing.close_account(db, user_id)
    except BillingUnavailable as exc:
        raise BillingUnavailable(
            "We couldn't cancel your subscription just now, so nothing was deleted. Try again in a few minutes."
        ) from exc
    proven = (await db.execute(select(User.google_email, User.apple_email).where(User.id == user_id))).first()
    included = await bundle.including(db, *(proven or ()))
    apple = (await db.execute(select(User.apple_sub, User.apple_tokens).where(User.id == user_id))).first()
    owned = list((await db.execute(select(Trip.id).where(Trip.user_id == user_id))).scalars())
    workflow_ids = await trip_workflow_ids(db, owned)
    comparing = select(WeekComparison.id).where(WeekComparison.user_id == user_id, WeekComparison.status == "running")
    workflow_ids += [comparison_workflow_id(running) for running in (await db.execute(comparing)).scalars()]
    trip_ids = await delete_user_rows(db, user_id)
    await bundle.tell_ended(db, included)
    if apple is not None and apple.apple_sub:
        await apple_auth.revoke(apple.apple_tokens, str(user_id))
    refresh_group_id = await purge_user_redis(user_id, trip_ids)
    cancelled = await cancel_workflows([*workflow_ids, *([refresh_group_id] if refresh_group_id else [])])
    # After the work is cancelled, so that less of it is still being counted.
    await forget_spend(user_id)
    logger.info(
        "Account deleted",
        extra={
            "event": "users.delete.ok",
            "user_id": str(user_id),
            "trip_count": len(trip_ids),
            "workflows_cancelled": cancelled,
        },
    )
