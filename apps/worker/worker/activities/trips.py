import logging
import uuid
from datetime import UTC, date, datetime

from app.core.admission import may_use_app
from app.core.cache_keys import CacheKeys
from app.core.constants import TripStatus
from app.core.schedules import check_to_come
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.trip import Trip
from app.models.user import User
from app.services.accounts import load_account, load_accounts, uncovered_trips
from app.services.check_plan import HAS_SIDE_TO_TRACK
from app.services.checks_due import INACTIVE_STATUSES, failed_checks, resting_trips
from app.services.comparisons import forget_old
from app.services.guards import release_refresh_lock_if_owner
from app.services.trip_drafts import purge_expired
from sqlalchemy import func, update
from sqlmodel import select
from temporalio import activity

logger = logging.getLogger(__name__)


def is_trip_past(depart_date: date, return_date: date | None, today: date) -> bool:
    """Return True when a trip's travel dates have already passed.

    A trip's effective end is its return date (round trips) or its departure
    date (one-way trips). It is considered past once that day is strictly
    before ``today``.
    """
    effective_end = return_date if return_date is not None else depart_date
    return effective_end < today


@activity.defn
async def expire_past_trips() -> int:
    """Mark active/error trips whose travel dates have passed as EXPIRED.

    Returns the number of trips transitioned. Paused trips are left untouched so
    a user's explicit pause is preserved.
    """
    today = datetime.now(UTC).date()
    # Effective end date: return_date for round trips, else depart_date.
    effective_end = func.coalesce(Trip.return_date, Trip.depart_date)
    async with AsyncSessionLocal() as session:
        result = await session.execute(
            update(Trip)
            .where(
                Trip.status.in_([TripStatus.ACTIVE, TripStatus.ERROR]),
                effective_end < today,
            )
            .values(status=TripStatus.EXPIRED)
        )
        await session.commit()
        count = result.rowcount or 0
        logger.info(
            "Marked %d past trips as expired",
            count,
            extra={"event": "trip.expire.ok", "count": count},
        )
    await _forget_old_comparisons()
    await _delete_expired_drafts()
    return count


async def _delete_expired_drafts() -> None:
    """Once a day, and never in the way of the day's checks. The API already treats them as gone."""
    try:
        async with AsyncSessionLocal() as session:
            await purge_expired(session)
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Could not delete expired drafts",
            exc_info=exc,
            extra={"event": "trip_draft.purge_failed", "alert": "action"},
        )


async def _forget_old_comparisons() -> None:
    """Once a day, and never in the way of the day's checks."""
    try:
        async with AsyncSessionLocal() as session:
            await forget_old(session)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Could not empty old comparisons", exc_info=exc, extra={"event": "comparison.forget_failed"})


@activity.defn
async def get_active_trips(user_id: str, scheduled: bool = False) -> list[str]:
    """The user's trips to check. ``scheduled`` leaves out those the daily run does not check today."""
    logger.info(
        "Fetching active trips for user_id=%s",
        user_id,
        extra={"event": "trips.active.start", "user_id": user_id},
    )
    async with AsyncSessionLocal() as session:
        result = await session.execute(
            select(Trip.id, Trip.depart_date).where(
                Trip.user_id == uuid.UUID(user_id),
                Trip.status.notin_(INACTIVE_STATUSES),
                HAS_SIDE_TO_TRACK,
            )
        )
        rows = result.all()
        if scheduled:
            account = await load_account(session, user_id)
            resting = await resting_trips(session, dict(map(tuple, rows)) if account.spaced else {}, datetime.now(UTC))
            rows = [row for row in rows if row[0] not in resting]
        trip_ids = [str(row[0]) for row in rows]
        logger.info(
            "Found %d active trips for user_id=%s",
            len(trip_ids),
            user_id,
            extra={"event": "trips.active.ok", "user_id": user_id, "count": len(trip_ids)},
        )
        return trip_ids


@activity.defn
async def get_all_user_ids_with_active_trips() -> list[str]:
    async with AsyncSessionLocal() as session:
        result = await session.execute(
            select(User).where(
                User.id.in_(select(Trip.user_id).where(Trip.status.notin_(INACTIVE_STATUSES), HAS_SIDE_TO_TRACK))
            )
        )
        rows = result.scalars().all()
        # Only users who could still sign in are refreshed. Someone unapproved,
        # removed from the allowlist or put on the block list keeps their rows,
        # and without this the cron kept spending provider calls on them every day.
        admitted = [user for user in rows if may_use_app(email=user.email, approved=user.approved)]
        accounts = await load_accounts(session, admitted)
        # Paying users first, in case the day's searches run out.
        checked = sorted(
            (user for user in admitted if accounts[user.id].may_check),
            key=lambda user: accounts[user.id].state != "subscribed",
        )
        user_ids = [str(user.id) for user in checked]
        skipped = len(rows) - len(admitted)
        if skipped:
            logger.info(
                "Skipping %d users who are no longer admitted",
                skipped,
                extra={"event": "trips.users.not_admitted", "count": skipped},
            )
        logger.info(
            "Found %d users with active trips for scheduled refresh",
            len(user_ids),
            extra={"event": "trips.users.ok", "count": len(user_ids)},
        )
    return user_ids


@activity.defn
async def get_trips_to_retry() -> list[str]:
    """Trips of admitted users whose newest check since midnight UTC failed on a side, or that had none.

    A check that ran and found the picked flights unlisted, or sold only at
    fares the trip leaves out, did not fail. Neither did one whose flights are
    not priced because the ``multi_city_trips`` flag is off: another would say the same.

    None before the day's check: a retry that starts late, after midnight UTC,
    would otherwise find no check yet and check every trip.
    """
    now = datetime.now(UTC)
    if check_to_come(now):
        logger.info("Skipping a late retry: today's check covers it", extra={"event": "trips.retry.too_late"})
        return []
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    async with AsyncSessionLocal() as session:
        rows = (
            await session.execute(
                select(Trip.id, Trip.depart_date, User)
                .join(User, User.id == Trip.user_id)
                .where(Trip.status.notin_(INACTIVE_STATUSES), HAS_SIDE_TO_TRACK)
            )
        ).all()
        accounts = await load_accounts(session, [user for *_, user in rows])
        uncovered = await uncovered_trips(session, accounts.values())
        trip_ids = [
            trip_id
            for trip_id, _, user in rows
            if may_use_app(email=user.email, approved=user.approved)
            and accounts[user.id].may_check
            and trip_id not in uncovered
        ]
        spaced = {trip_id: depart for trip_id, depart, user in rows if accounts[user.id].spaced}
        resting = await resting_trips(session, spaced, now)
        trip_ids = [trip_id for trip_id in trip_ids if trip_id not in resting]
        failed = await failed_checks(session, trip_ids, midnight)
        retry = [str(trip_id) for trip_id in trip_ids if trip_id in failed]
    logger.info(
        "Found %d trips to check again",
        len(retry),
        extra={"event": "trips.retry.ok", "count": len(retry)},
    )
    return retry


@activity.defn
async def release_refresh_lock(user_id: str, workflow_id: str) -> bool:
    """Clear the user's refresh-all lock if ``workflow_id`` is the run holding it.

    The lock's value is the id of the manual run that took it. The daily
    cron's per-user runs never take the lock, so they must not clear one a
    manual run is holding.
    """
    released = await release_refresh_lock_if_owner(redis_client, user_id, workflow_id)
    logger.info(
        "Refresh lock %s",
        "cleared" if released else "left in place",
        extra={"event": "refresh.lock.cleared" if released else "refresh.lock.not_owner", "user_id": user_id},
    )
    return released


@activity.defn
async def clear_refresh_lock(user_id: str) -> bool:
    """Clear the refresh lock for a user. Kept for runs started before
    ``release_refresh_lock``; new runs use that instead."""
    lock_key = CacheKeys.refresh_lock(user_id)
    deleted = await redis_client.delete(lock_key)
    if deleted:
        logger.info(
            "Cleared refresh lock for user_id=%s",
            user_id,
            extra={"event": "refresh.lock.cleared", "user_id": user_id},
        )
    else:
        logger.debug(
            "No refresh lock to clear for user_id=%s",
            user_id,
            extra={"event": "refresh.lock.absent", "user_id": user_id},
        )
    return deleted > 0
