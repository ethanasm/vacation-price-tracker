"""How many SearchApi searches one check of a trip needs, and how each trip's settings decide it.

The worker asks before a check, and ``services.accounts`` when it sets searches aside for the checks to come.
"""

from __future__ import annotations

import uuid
from collections import defaultdict
from collections.abc import Collection
from dataclasses import dataclass, replace

from sqlalchemy import and_, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import plans
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket
from app.models.trip_prefs import TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.services.searchapi_pricing import OPEN_LOOKUPS

# SearchApi hotel lists: 20 places a page, vacation rentals among them.
HOTEL_PAGES = 3
# Each is a paid search, made only for a trip that asks for a room type or a view.
ROOM_LOOKUPS = 8


def _still_tracking(flag, kind: str):
    """The side is tracked and not bought (a bought side is untracked whatever its flag says)."""
    bought = exists().where(TripPurchase.trip_id == Trip.id, TripPurchase.kind == kind)
    return and_(flag, ~bought)


TRACKS_FLIGHTS = _still_tracking(Trip.track_flights, "flight")
TRACKS_HOTEL = _still_tracking(Trip.track_hotels, "hotel")
# A trip whose every side is bought or never tracked has nothing left to check.
HAS_SIDE_TO_TRACK = or_(TRACKS_FLIGHTS, TRACKS_HOTEL)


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
    lookups, and every page of hotels when one is picked: the last is spent on the hotel itself if it is unlisted.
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


def most_searches(shape: CheckShape) -> int:
    """What a check of the trip takes with no flight picked. Clearing a pick asks for more sellers."""
    return plan_check(replace(shape, tickets=tuple((flights, False) for flights, _ in shape.tickets))).searches


async def check_shapes(session: AsyncSession, trips: Collection[uuid.UUID], *, exempt: Collection[uuid.UUID] = ()) -> dict[uuid.UUID, CheckShape]:
    """What each of ``trips`` with a side left to track needs; ``exempt`` are those of exempt owners."""
    if not trips:
        return {}
    picks: dict[uuid.UUID, dict[uuid.UUID, list[str | None]]] = defaultdict(lambda: defaultdict(list))
    legs = await session.execute(
        select(TripLeg.trip_id, TripLeg.ticket_id, TripLeg.picked_key)
        .join(TripTicket, TripTicket.id == TripLeg.ticket_id)
        .where(TripLeg.trip_id.in_(trips), TripLeg.retired_at.is_(None), TripTicket.retired_at.is_(None))
    )
    for trip_id, ticket_id, pick in legs:
        picks[trip_id][ticket_id].append(pick)
    rows = await session.execute(
        select(
            Trip.id,
            TRACKS_FLIGHTS,
            TRACKS_HOTEL,
            TripHotelPrefs.preferred_room_types,
            TripHotelPrefs.preferred_views,
            TripHotelPrefs.picked_hotel_key,
        )
        .outerjoin(TripHotelPrefs, TripHotelPrefs.trip_id == Trip.id)
        .where(Trip.id.in_(trips), HAS_SIDE_TO_TRACK)
    )
    return {
        trip_id: CheckShape(
            exempt=trip_id in exempt,
            tickets=tuple((len(p), all(p)) for p in picks[trip_id].values()) if flights else (),
            flights=bool(flights),
            hotels=bool(hotel),
            rooms=bool(rooms or views),
            picked_hotel=bool(picked),
        )
        for trip_id, flights, hotel, rooms, views, picked in rows
    }
