"""MCP tools for pausing and resuming trip tracking."""

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import TripStatus
from app.core.errors import MeterUnavailable, SubscriptionRequired, TripLimitExceeded
from app.db.redis import redis_client
from app.models.trip import Trip
from app.schemas.mcp import ToolResult
from app.services import accounts, capacity, guards
from app.services.excluded_offers import load_trip_exclusions
from app.services.purchases import has_side_to_track
from app.services.temporal import trigger_price_check_workflow
from app.services.trip_drafts import NOT_A_DRAFT
from app.tools.base import BaseTool


class PauseTripTool(BaseTool):
    """Pause price tracking for a trip.

    The trip will not be refreshed until resumed.
    """

    name = "pause_trip"
    description = "Pause price tracking for a trip. The trip will not be refreshed until resumed."

    async def execute(
        self,
        args: dict[str, Any],
        user_id: str,
        db: AsyncSession,
    ) -> ToolResult:
        """Pause tracking for a trip.

        Args:
            args: Tool arguments:
                - trip_id: UUID of the trip to pause (required)
            user_id: UUID string of the authenticated user.
            db: Database session.

        Returns:
            ToolResult with confirmation or error.
        """
        trip_id_str = args.get("trip_id")
        if not trip_id_str:
            return self.error("trip_id is required")

        try:
            trip_id = uuid.UUID(str(trip_id_str))
        except ValueError:
            return self.error(f"Invalid trip_id format: {trip_id_str}")

        user_uuid = uuid.UUID(user_id)

        # Get and update trip
        result = await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_uuid, NOT_A_DRAFT))
        trip = result.scalars().first()
        if not trip:
            return self.error("Trip not found")

        if trip.status == TripStatus.PAUSED:
            return self.success(
                {
                    "message": f"Trip '{trip.name}' is already paused",
                    "trip_id": str(trip.id),
                    "status": TripStatus.PAUSED.value,
                }
            )

        trip.status = TripStatus.PAUSED
        db.add(trip)
        await db.commit()

        return self.success(
            {
                "message": f"Paused tracking for '{trip.name}'",
                "trip_id": str(trip.id),
                "status": TripStatus.PAUSED.value,
            }
        )


class ResumeTripTool(BaseTool):
    """Resume price tracking for a paused trip.

    This will also trigger an immediate price refresh.
    """

    name = "resume_trip"
    description = (
        "Resume price tracking for a trip that is currently PAUSED. "
        "Only use this tool when the trip status is 'paused'. "
        "Do NOT use this for active trips - use trigger_refresh instead to refresh prices."
    )

    async def execute(
        self,
        args: dict[str, Any],
        user_id: str,
        db: AsyncSession,
    ) -> ToolResult:
        """Resume tracking for a paused trip.

        Args:
            args: Tool arguments:
                - trip_id: UUID of the trip to resume (required)
            user_id: UUID string of the authenticated user.
            db: Database session.

        Returns:
            ToolResult with confirmation or error.
        """
        trip_id_str = args.get("trip_id")
        if not trip_id_str:
            return self.error("trip_id is required")

        try:
            trip_id = uuid.UUID(str(trip_id_str))
        except ValueError:
            return self.error(f"Invalid trip_id format: {trip_id_str}")

        user_uuid = uuid.UUID(user_id)

        # Get and update trip
        result = await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_uuid, NOT_A_DRAFT))
        trip = result.scalars().first()
        if not trip:
            return self.error("Trip not found")

        if trip.status == TripStatus.ACTIVE:
            return self.success(
                {
                    "message": f"Trip '{trip.name}' is already active",
                    "trip_id": str(trip.id),
                    "status": TripStatus.ACTIVE.value,
                }
            )

        try:
            await accounts.hold_room_for_trip(db, user_uuid, new=False)
            room = await capacity.measure(db, user_uuid)
            async with db.begin_nested():  # A refusal takes back only this: the chat goes on.
                trip.status = TripStatus.ACTIVE
                db.add(trip)
                await room.check()
        except (MeterUnavailable, SubscriptionRequired, TripLimitExceeded) as exc:
            return self.error(str(exc.detail))
        await db.commit()

        # Nothing left to track: resuming starts no check
        exclusions = await load_trip_exclusions(db, trip.id)
        if not has_side_to_track(trip, exclusions.bought):
            return self.success(
                {
                    "message": (
                        f"Resumed '{trip.name}'. Everything on it is booked, so there are no prices to check."
                    ),
                    "trip_id": str(trip.id),
                    "status": TripStatus.ACTIVE.value,
                }
            )

        # Trigger an immediate price check, unless the trip is inside its
        # refresh cooldown (pause, resume, pause, resume would otherwise start a
        # check each time); the next scheduled check covers it.
        message = f"Resumed tracking for '{trip.name}'"
        try:
            if not await accounts.may_start_check(db, user_uuid):
                message += ". The next check is the daily one."
            elif await guards.claim_trip_cooldown(redis_client, trip.id) is None:
                await trigger_price_check_workflow(trip.id)
                message += ". Fetching latest prices..."
            else:
                message += ". Prices were checked recently, so the next check is the daily one."
        except Exception:
            message += ", but price refresh failed to start."

        return self.success(
            {
                "message": message,
                "trip_id": str(trip.id),
                "status": TripStatus.ACTIVE.value,
            }
        )
