"""MCP tool for listing user trips."""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.trip import Trip
from app.schemas.mcp import ToolResult
from app.services.excluded_offers import EMPTY_EXCLUSIONS, load_exclusions
from app.services.insights_loader import insight_cards
from app.services.purchases import has_side_to_track, purchase_facts
from app.services.trip_chat import price_facts
from app.services.trip_legs import leg_facts, load_live, route_text
from app.tools.base import BaseTool


class ListTripsTool(BaseTool):
    """List all vacation trips being tracked for the current user.

    Returns trip names, routes, dates, status, current prices and advice.
    """

    name = "list_trips"
    description = (
        "List all vacation trips being tracked for the current user. "
        "Returns trip names, routes, dates, status, and for each the current price, its lowest, its change "
        "over the past week, the advice the trip page shows, and the flights or hotel the  user already bought (a bought side is no longer tracked or priced)."
    )

    async def execute(
        self,
        args: dict[str, Any],
        user_id: str,
        db: AsyncSession,
    ) -> ToolResult:
        """List trips for the authenticated user.

        Args:
            args: No required arguments. Optional:
                - status: Filter by status ('active', 'paused', 'error')
            user_id: UUID string of the authenticated user.
            db: Database session.

        Returns:
            ToolResult with list of trips and count.
        """
        user_uuid = uuid.UUID(user_id)

        stmt = select(Trip).where(Trip.user_id == user_uuid).order_by(Trip.created_at.desc())

        # Optional status filter
        status_filter = args.get("status")
        if status_filter:
            stmt = stmt.where(Trip.status == status_filter)

        found = (await db.execute(stmt)).scalars().all()
        trip_ids = [trip.id for trip in found]
        exclusions = await load_exclusions(db, trip_ids)
        shapes = await load_live(db, trip_ids)
        cards = await insight_cards(db, found, now=datetime.now(UTC))

        trips = []
        for trip, card in zip(found, cards, strict=True):
            bought = exclusions.get(trip.id, EMPTY_EXCLUSIONS).bought
            trips.append(
                {
                    "id": str(trip.id),
                    "name": trip.name,
                    "route": route_text(trip, shapes.get(trip.id)),
                    "dates": f"{trip.depart_date} - {trip.return_date}",
                    # Every flight in order: a multi-city trip is not a round trip.
                    "legs": leg_facts(trip, shapes.get(trip.id)),
                    "status": trip.status.value,
                    # The prices cover only the sides still tracked.
                    "purchases": [purchase_facts(side) for side in bought],
                    "everything_booked": not has_side_to_track(trip, bought),
                    **price_facts(card),
                }
            )

        return self.success(
            {
                "trips": trips,
                "count": len(trips),
            }
        )
