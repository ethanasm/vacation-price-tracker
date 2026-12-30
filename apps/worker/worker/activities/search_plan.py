"""How many SearchApi searches checks make, and how many of today's they still need.

Checks come first: the sweep of other flight combinations uses only what the
checks still to run today leave over.
"""

from __future__ import annotations

import uuid
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from app.core import plans, spend
from app.core.admission import may_use_app
from app.core.config import settings
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket
from app.models.trip_prefs import TripHotelPrefs
from app.models.user import User
from app.services.searchapi_pricing import OPEN_LOOKUPS
from sqlalchemy import select

from worker.activities.trips import HAS_SIDE_TO_TRACK, INACTIVE_STATUSES, _still_tracking, failed_checks

if TYPE_CHECKING:
    from worker.types import TripDetails

# SearchApi hotel lists: 20 places a page, vacation rentals among them.
HOTEL_PAGES = 3
# Each is a paid search, made only for a trip that asks for a room type or a view.
ROOM_LOOKUPS = 8
# The longest the daily run and a retry run are given before their checks stop counting as still to run.
RUN_TAKES = timedelta(hours=4)
RETRY_TAKES = timedelta(hours=1)


@dataclass(frozen=True)
class CheckShape:
    """What decides how many searches a trip's check needs."""

    exempt: bool
    #: For each ticket, its flights and whether all of them are picked.
    tickets: tuple[tuple[int, bool], ...] = ()
    flights: bool = False
    hotels: bool = False
    rooms: bool = False
    picked_hotel: bool = False


@dataclass(frozen=True)
class CheckPlan:
    """How far a trip's check looks, and the searches that takes in the usual case."""

    searches: int
    open_lookups: int
    insights: bool
    hotel_pages: int
    #: Of the cheapest hotels. The picked one's rooms are looked up besides.
    room_lookups: int


def plan_check(shape: CheckShape) -> CheckPlan:
    """An exempt owner's check looks as far as it can; anyone else's fits ``check_searches``.

    What a check cannot do without comes first: every flight list, the seller
    lookups, and every page of hotels when one is picked, or it could go unlisted.
    What is left goes to the route's price level, then to more rooms or hotels.
    Nothing here follows the flight picks, so a pick never changes how many
    hotels are compared.
    """
    legs, tickets = sum(count for count, _ in shape.tickets), len(shape.tickets)
    if shape.exempt:
        needed = legs + OPEN_LOOKUPS * tickets + 1 if shape.flights else 0
        if shape.hotels:
            # The picked hotel's rooms are looked up as well when it isn't among the cheapest.
            needed += HOTEL_PAGES + (ROOM_LOOKUPS + shape.picked_hotel if shape.rooms else 0)
        return CheckPlan(needed, OPEN_LOOKUPS, True, HOTEL_PAGES, ROOM_LOOKUPS)
    limit = plans.STANDARD.check_searches
    # Two are kept for a hotel page and a hotel's rooms, so hotel settings never change a flight's price.
    lookups = 2 if legs + 2 * tickets + 2 <= limit else 1
    pages = 0 if not shape.hotels else HOTEL_PAGES if shape.picked_hotel else 1
    rooms = int(shape.hotels and shape.rooms)
    left = max(0, limit - legs - lookups * tickets - pages - rooms)
    insights = shape.flights and left > 0
    left -= insights
    if rooms:
        rooms += min(ROOM_LOOKUPS - rooms, left)
    elif pages:
        pages += min(HOTEL_PAGES - pages, left)
    sellers = sum(1 if picked else lookups for _, picked in shape.tickets)
    needed = legs + sellers + insights + pages + rooms
    return CheckPlan(needed, lookups, insights, pages, rooms - (shape.picked_hotel and rooms > 0))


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


@dataclass(frozen=True)
class TripNeed:
    """One tracked trip of a user who may use the app."""

    trip_id: uuid.UUID
    exempt: bool
    #: Tickets a sweep may look up more combinations for.
    tickets: int
    searches: int


async def tracked_trips(session: Any) -> list[TripNeed]:
    """Every trip the daily run checks, with what its check needs."""
    rows = (
        await session.execute(
            select(
                Trip.id,
                User.email,
                User.approved,
                _still_tracking(Trip.track_flights, "flight"),
                _still_tracking(Trip.track_hotels, "hotel"),
                TripHotelPrefs.preferred_room_types,
                TripHotelPrefs.preferred_views,
                TripHotelPrefs.picked_hotel_key,
            )
            .join(User, User.id == Trip.user_id)
            .outerjoin(TripHotelPrefs, TripHotelPrefs.trip_id == Trip.id)
            .where(Trip.status.notin_(INACTIVE_STATUSES), HAS_SIDE_TO_TRACK)
        )
    ).all()
    admitted = [row for row in rows if may_use_app(email=row[1], approved=row[2])]
    picks = await _picks(session, [row[0] for row in admitted])
    needs = []
    for trip_id, email, _, flights, hotels, room_types, views, picked_hotel in admitted:
        exempt = spend.is_exempt_email(email)
        tickets = tuple((len(p), all(p)) for p in picks[trip_id].values()) if flights else ()
        shape = CheckShape(
            exempt, tickets, bool(flights), bool(hotels), bool(room_types or views), bool(picked_hotel)
        )
        needs.append(TripNeed(trip_id, exempt, len(tickets), plan_check(shape).searches))
    return needs


async def _picks(session: Any, trip_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, dict[uuid.UUID, list[str | None]]]:
    """Each trip's live tickets, with the pick of each of their flights."""
    found: dict[uuid.UUID, dict[uuid.UUID, list[str | None]]] = defaultdict(lambda: defaultdict(list))
    rows = await session.execute(
        select(TripLeg.trip_id, TripLeg.ticket_id, TripLeg.picked_key)
        .join(TripTicket, TripTicket.id == TripLeg.ticket_id)
        .where(TripLeg.trip_id.in_(list(trip_ids)), TripLeg.retired_at.is_(None), TripTicket.retired_at.is_(None))
    )
    for trip_id, ticket_id, pick in rows:
        found[trip_id][ticket_id].append(pick)
    return found


def _times(cron: str, day: datetime) -> list[datetime]:
    """When a daily schedule such as ``0 10,16 * * *`` runs that day. Empty for any other kind."""
    minute, hours, *rest = [*cron.split(), "", ""]
    if rest[:3] != ["*", "*", "*"] or not minute.isdigit() or not all(hour.isdigit() for hour in hours.split(",")):
        return []
    at = day.replace(minute=int(minute), second=0, microsecond=0)
    return sorted(at.replace(hour=int(hour)) for hour in hours.split(","))


def _not_done_since(now: datetime) -> datetime | None:
    """Checks still to run today are those with no good answer since this time; None when none will run.

    The daily run checks every trip. The later retries check again those with no
    good answer since midnight UTC, and after the last of them nothing does.
    """
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    run = (_times(settings.daily_refresh_cron, now) or [midnight])[0]
    retries = [at for at in _times(settings.retry_failed_cron, now) if at > run]
    if now < run:
        return now  # No check is newer, so every trip counts.
    if now < (retries[0] if retries else run + RUN_TAKES):
        return run
    return midnight if retries and now < retries[-1] + RETRY_TAKES else None


async def searches_due(session: Any, trips: Iterable[TripNeed], now: datetime | None = None) -> int:
    """Searches the checks still to run today need: all of them before the daily run, then those that failed."""
    since = _not_done_since(now or datetime.now(UTC))
    if since is None:
        return 0
    needs = {trip.trip_id: trip.searches for trip in trips}
    return sum(needs[trip_id] for trip_id in await failed_checks(session, needs, since))
