"""MCP tools for triggering price refresh."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import spend
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.constants import TripStatus
from app.core.errors import DailyLimitReached, FeatureDisabled, MeterUnavailable, SubscriptionRequired
from app.db.redis import redis_client
from app.models.trip import Trip
from app.schemas.mcp import ToolResult
from app.services import accounts, guards
from app.services.excluded_offers import load_trip_exclusions
from app.services.purchases import has_side_to_track
from app.services.temporal import start_refresh_all_workflow, trigger_price_check_workflow
from app.services.trip_drafts import NOT_A_DRAFT
from app.tools.base import BaseTool


async def _refresh_refusal(db: AsyncSession, user_id: str, *, searches: int | None = None) -> str | None:
    """Why a manual refresh may not start for this user, or None when it may.

    The same gate as the REST refresh routes: the kill switch, then the
    caller's daily provider budget. The chat route binds the billing subject;
    without one the user is treated as not exempt.
    """
    try:
        subject = spend.current_subject() or await accounts.billing_subject(db, user_id, None)
        await guards.require_manual_refresh(db, subject, searches=searches)
    except (FeatureDisabled, DailyLimitReached, MeterUnavailable, SubscriptionRequired) as exc:
        return str(exc.detail)
    return None


class RefreshAllTripPricesTool(BaseTool):
    """Trigger an immediate price refresh for all active trips.

    This will fetch the latest flight and hotel prices.
    """

    name = "refresh_all_trip_prices"
    description = (
        "Trigger an immediate price refresh for ALL active trips. "
        "Use this when the user wants to update prices or refresh their trips. "
        "This fetches the latest flight and hotel prices for every active trip."
    )

    async def execute(
        self,
        args: dict[str, Any],
        user_id: str,
        db: AsyncSession,
    ) -> ToolResult:
        """Trigger refresh workflow for all active trips.

        Args:
            args: No required arguments.
            user_id: UUID string of the authenticated user.
            db: Database session (not used but required by interface).

        Returns:
            ToolResult with workflow ID or error if refresh is in progress.
        """
        user_uuid = uuid.UUID(user_id)
        refusal = await _refresh_refusal(db, user_id, searches=await accounts.refresh_searches(db, user_uuid))
        if refusal:
            return self.error(refusal)

        lock_key = CacheKeys.refresh_lock(user_id)
        # The lock holds the workflow id, so only this run's status can clear it.
        workflow_id = f"refresh-{user_id}-{datetime.now().isoformat()}"

        # Check for existing refresh in progress
        lock_set = await redis_client.set(
            lock_key,
            workflow_id,
            ex=CacheTTL.REFRESH_LOCK,
            nx=True,
        )

        if not lock_set:
            existing = await redis_client.get(lock_key)
            if isinstance(existing, (bytes, bytearray)):
                existing = existing.decode("utf-8")
            return self.error(f"A refresh is already in progress. Please wait. (ID: {existing})")

        try:
            await start_refresh_all_workflow(user_uuid, workflow_id)
        except Exception as exc:
            # Release lock on failure
            await redis_client.delete(lock_key)
            return self.error(f"Failed to start refresh workflow: {str(exc)}")

        return self.success(
            {
                "message": "Refreshing prices for all active trips...",
                "workflow_id": workflow_id,
            }
        )


class RefreshTripPricesTool(BaseTool):
    """Trigger an immediate price refresh for a specific trip.

    This will fetch the latest flight and hotel prices for the specified trip.
    """

    name = "refresh_trip_prices"
    description = (
        "Trigger an immediate price refresh for a SPECIFIC trip. "
        "Use this when the user wants to update prices for just one trip. "
        "Requires a trip_id parameter. The trip must be active (not paused)."
    )

    async def execute(
        self,
        args: dict[str, Any],
        user_id: str,
        db: AsyncSession,
    ) -> ToolResult:
        """Trigger refresh workflow for a specific trip.

        Args:
            args: Tool arguments:
                - trip_id: UUID of the trip to refresh (required)
            user_id: UUID string of the authenticated user.
            db: Database session.

        Returns:
            ToolResult with workflow status or error.
        """
        trip_id_str = args.get("trip_id")
        if not trip_id_str:
            return self.error("trip_id is required")

        try:
            trip_id = uuid.UUID(str(trip_id_str))
        except ValueError:
            return self.error(f"Invalid trip_id format: {trip_id_str}")

        user_uuid = uuid.UUID(user_id)

        # Get trip and validate ownership
        result = await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_uuid, NOT_A_DRAFT))
        trip = result.scalars().first()

        if not trip:
            return self.error("Trip not found")

        # Check if trip is paused
        if trip.status == TripStatus.PAUSED:
            return self.error(
                f"Trip '{trip.name}' is paused. Please resume the trip first before refreshing prices."
            )

        # A trip whose every side is bought or untracked has nothing to check
        exclusions = await load_trip_exclusions(db, trip.id)
        if not has_side_to_track(trip, exclusions.bought):
            return self.error(
                f"Everything on '{trip.name}' is booked, so there are no prices left to refresh."
            )

        refusal = await _refresh_refusal(db, user_id)
        if refusal:
            return self.error(refusal)

        # The per-trip cooldown shared with POST /v1/trips/{id}/refresh.
        try:
            cooldown = await guards.claim_trip_cooldown(redis_client, trip_id)
        except MeterUnavailable as exc:
            return self.error(str(exc.detail))
        if cooldown is not None:
            minutes = max(1, round(cooldown / 60))
            return self.error(
                f"Trip '{trip.name}' was refreshed recently. It can be refreshed again in about {minutes} min."
            )

        # Trigger price check workflow
        try:
            await trigger_price_check_workflow(trip_id)
        except Exception as exc:
            # Give the cooldown back: no check started
            await guards.release_trip_cooldown(redis_client, trip_id)
            return self.error(f"Failed to start refresh workflow: {str(exc)}")

        return self.success(
            {
                "message": f"Refreshing prices for '{trip.name}'...",
                "trip_id": str(trip.id),
                "trip_name": trip.name,
            }
        )
