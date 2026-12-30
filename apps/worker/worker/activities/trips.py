import logging
import uuid
from collections.abc import Iterable
from datetime import UTC, date, datetime
from typing import Any

from app.core.admission import may_use_app
from app.core.cache_keys import CacheKeys
from app.core.constants import TripStatus
from app.core.telemetry import langfuse_context, observe
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_purchase import TripPurchase
from app.models.user import User
from app.services.accounts import load_accounts, uncovered_trips
from app.services.guards import release_refresh_lock_if_owner
from sqlalchemy import and_, exists, func, or_, update
from sqlmodel import select
from temporalio import activity

from worker.types import NEEDS_TICKETS

logger = logging.getLogger(__name__)

# Statuses that should no longer be refreshed by scheduled/manual runs.
INACTIVE_STATUSES = (TripStatus.PAUSED, TripStatus.EXPIRED)


def _still_tracking(flag, kind: str):
    """The side is tracked and not bought (a bought side is untracked whatever its flag says)."""
    bought = exists().where(TripPurchase.trip_id == Trip.id, TripPurchase.kind == kind)
    return and_(flag, ~bought)


# A trip whose every side is bought or never tracked has nothing left to check.
HAS_SIDE_TO_TRACK = or_(
    _still_tracking(Trip.track_flights, "flight"),
    _still_tracking(Trip.track_hotels, "hotel"),
)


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
        return count


@activity.defn
async def get_active_trips(user_id: str) -> list[str]:
    logger.info(
        "Fetching active trips for user_id=%s",
        user_id,
        extra={"event": "trips.active.start", "user_id": user_id},
    )
    async with AsyncSessionLocal() as session:
        result = await session.execute(
            select(Trip.id).where(
                Trip.user_id == uuid.UUID(user_id),
                Trip.status.notin_(INACTIVE_STATUSES),
                HAS_SIDE_TO_TRACK,
            )
        )
        trip_ids = [str(trip_id) for trip_id in result.scalars().all()]
        logger.info(
            "Found %d active trips for user_id=%s",
            len(trip_ids),
            user_id,
            extra={"event": "trips.active.ok", "user_id": user_id, "count": len(trip_ids)},
        )
        return trip_ids


@activity.defn
@observe(name="worker.get_all_user_ids_with_active_trips")
async def get_all_user_ids_with_active_trips() -> list[str]:
    try:
        workflow_id = activity.info().workflow_id
    except Exception:
        workflow_id = None
    langfuse_context.update_current_trace(
        name="scheduled_refresh_all_users",
        tags=["worker", "scheduled_refresh"],
        session_id=workflow_id,
        metadata={"workflow_id": workflow_id},
    )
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
    langfuse_context.update_current_observation(
        output={"user_count": len(user_ids)},
    )
    return user_ids


@activity.defn
async def get_trips_to_retry() -> list[str]:
    """Trips of admitted users whose newest check since midnight UTC failed on a side, or that had none.

    A check that ran and found the picked flights unlisted, or sold only at
    fares the trip leaves out, did not fail. Neither did one whose flights are
    not priced because the ``multi_city_trips`` flag is off: another would say the same.
    """
    midnight = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    async with AsyncSessionLocal() as session:
        rows = (
            await session.execute(
                select(Trip.id, User)
                .join(User, User.id == Trip.user_id)
                .where(Trip.status.notin_(INACTIVE_STATUSES), HAS_SIDE_TO_TRACK)
            )
        ).all()
        accounts = await load_accounts(session, [user for _, user in rows])
        uncovered = await uncovered_trips(session, accounts.values())
        trip_ids = [
            trip_id
            for trip_id, user in rows
            if may_use_app(email=user.email, approved=user.approved)
            and accounts[user.id].may_check
            and trip_id not in uncovered
        ]
        failed = await failed_checks(session, trip_ids, midnight)
        retry = [str(trip_id) for trip_id in trip_ids if trip_id in failed]
    logger.info(
        "Found %d trips to check again",
        len(retry),
        extra={"event": "trips.retry.ok", "count": len(retry)},
    )
    return retry


async def failed_checks(session: Any, trip_ids: Iterable[uuid.UUID], since: datetime) -> set[uuid.UUID]:
    """The trips whose newest check since ``since`` failed on a side, or that had none."""
    wanted = set(trip_ids)
    ranked = (
        select(
            PriceSnapshot.id,
            PriceSnapshot.trip_id,
            PriceSnapshot.raw_data["errors"].label("errors"),
            func.row_number()
            .over(partition_by=PriceSnapshot.trip_id, order_by=PriceSnapshot.created_at.desc())
            .label("rank"),
        )
        .where(PriceSnapshot.trip_id.in_(wanted), PriceSnapshot.created_at >= since)
        .subquery()
    )
    newest = (
        await session.execute(select(ranked.c.id, ranked.c.trip_id, ranked.c.errors).where(ranked.c.rank == 1))
    ).all()
    failed_tickets = set(
        (
            await session.execute(
                select(SnapshotTicketPrice.snapshot_id).where(
                    SnapshotTicketPrice.snapshot_id.in_([row[0] for row in newest]),
                    SnapshotTicketPrice.status == "failed",
                )
            )
        ).scalars()
    )
    good = {
        trip_id
        for snapshot_id, trip_id, errors in newest
        if snapshot_id not in failed_tickets
        and not (isinstance(errors, dict) and any(error and error != NEEDS_TICKETS for error in errors.values()))
    }
    return wanted - good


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
