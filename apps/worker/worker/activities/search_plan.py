"""How many SearchApi searches a trip's check makes, from the worker's copy of the trip.

Which checks are still to run today, and what they need, is ``app.services.checks_due``.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from app.services.check_plan import CheckPlan, CheckShape, plan_check

if TYPE_CHECKING:
    from worker.types import TripDetails


def trip_plan(trip: TripDetails) -> CheckPlan:
    prefs: Any = trip.get("hotel_prefs") or {}
    return plan_check(
        CheckShape(
            exempt=bool(trip.get("owner_exempt", False)),
            tickets=tuple(
                (len(ticket["legs"]), all(leg["picked_key"] for leg in ticket["legs"]))
                for ticket in trip.get("tickets") or []
            ),
            flights=trip["track_flights"],
            hotels=trip["track_hotels"],
            rooms=bool(prefs.get("preferred_room_types") or prefs.get("preferred_views")),
            picked_hotel=bool(prefs.get("picked_hotel_key")),
        )
    )
