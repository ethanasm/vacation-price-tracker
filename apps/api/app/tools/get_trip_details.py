"""MCP tool for getting trip details."""

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.schemas.mcp import ToolResult
from app.services.excluded_offers import load_trip_exclusions
from app.services.purchases import effective_alert, has_side_to_track, purchase_facts
from app.services.snapshot_prices import snapshot_prices
from app.services.trip_legs import leg_facts, load_live, route_text
from app.tools.base import BaseTool


class GetTripDetailsTool(BaseTool):
    """Get detailed information about a specific trip.

    Returns flight preferences, hotel preferences, notification settings,
    and price history.
    """

    name = "get_trip_details"
    description = (
        "Get detailed information about a specific trip including flight preferences, "
        "hotel preferences, notification settings, price history, and the flights or hotel "
        "the user already bought (a bought side is no longer tracked or priced)."
    )

    async def execute(
        self,
        args: dict[str, Any],
        user_id: str,
        db: AsyncSession,
    ) -> ToolResult:
        """Get detailed trip information.

        Args:
            args: Tool arguments:
                - trip_id: UUID of the trip (required)
            user_id: UUID string of the authenticated user.
            db: Database session.

        Returns:
            ToolResult with trip details or error if not found.
        """
        trip_id_str = args.get("trip_id")
        if not trip_id_str:
            return self.error("trip_id is required")

        try:
            trip_id = uuid.UUID(str(trip_id_str))
        except ValueError:
            return self.error(f"Invalid trip_id format: {trip_id_str}")

        user_uuid = uuid.UUID(user_id)

        # Get trip
        result = await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_uuid))
        trip = result.scalars().first()
        if not trip:
            return self.error("Trip not found")

        # Get preferences
        flight_prefs = (
            (await db.execute(select(TripFlightPrefs).where(TripFlightPrefs.trip_id == trip_id))).scalars().first()
        )

        hotel_prefs = (
            (await db.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip_id))).scalars().first()
        )

        notification_rule = (
            (await db.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))).scalars().first()
        )

        # Get recent price snapshots (last 10)
        snapshots = (
            (
                await db.execute(
                    select(PriceSnapshot)
                    .where(PriceSnapshot.trip_id == trip_id)
                    .order_by(PriceSnapshot.created_at.desc())
                    .limit(10)
                )
            )
            .scalars()
            .all()
        )

        # Build response
        shape = (await load_live(db, [trip.id])).get(trip.id)
        data: dict[str, Any] = {
            "id": str(trip.id),
            "name": trip.name,
            "origin": trip.origin_airport,
            "destination": trip.destination_code,
            "dates": {
                "depart": str(trip.depart_date),
                "return": str(trip.return_date),
            },
            "adults": trip.adults,
            "is_round_trip": trip.is_round_trip,
            "route": route_text(trip, shape),
            # Every flight in order: a multi-city trip is not a round trip.
            "legs": leg_facts(trip, shape),
            "status": trip.status.value,
        }

        # Add flight prefs
        if flight_prefs:
            data["flight_prefs"] = {
                "airlines": flight_prefs.airlines,
                "stops_mode": flight_prefs.stops_mode.value,
                "max_stops": flight_prefs.max_stops,
                "cabin": flight_prefs.cabin.value,
                "include_basic_fares": flight_prefs.include_basic_fares,
                "include_agency_fares": flight_prefs.include_agency_fares,
            }

        # Add hotel prefs
        if hotel_prefs:
            data["hotel_prefs"] = {
                "rooms": hotel_prefs.rooms,
                "adults_per_room": hotel_prefs.adults_per_room,
                "room_selection_mode": hotel_prefs.room_selection_mode.value,
                "preferred_room_types": hotel_prefs.preferred_room_types,
                "preferred_views": hotel_prefs.preferred_views,
            }

        # Removed offers and purchases: a bought side is absent from every price
        exclusions = await load_trip_exclusions(db, trip_id)
        data["purchases"] = [purchase_facts(side) for side in exclusions.bought]
        data["everything_booked"] = not has_side_to_track(trip, exclusions.bought)

        # Add notification settings, with why the alert in force differs from
        # the stored rule once a side is bought
        if notification_rule:
            effective = effective_alert(notification_rule, trip, exclusions.bought)
            data["notification"] = {
                "threshold_type": notification_rule.threshold_type.value,
                "threshold_value": float(notification_rule.threshold_value),
                # A price of 0 means none was set, as effective_alert reads it.
                "notify_without_threshold": (
                    notification_rule.notify_without_threshold or notification_rule.threshold_value <= 0
                ),
                "email_enabled": notification_rule.email_enabled,
                "adjustment": effective.reason if effective else None,
            }

        # Add price history, priced without removed offers and bought sides
        data["price_history"] = []
        for s in snapshots:
            flight, hotel, total = snapshot_prices(s, exclusions)
            data["price_history"].append(
                {
                    "date": str(s.created_at),
                    "flight": float(flight) if flight else None,
                    "hotel": float(hotel) if hotel else None,
                    "total": float(total) if total else None,
                }
            )

        return self.success(data)
