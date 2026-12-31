"""The trips App Review finds in its account (``services.review_accounts``).

They have to be there the first time somebody signs in, with weeks of prices, so
the past prices are made up and marked as such (``MOCK_SOURCE``). Real checks
follow from then on, like any trip's. The flights and hotels are real ones, at
about the prices SearchApi gave in December 2026, so that the real checks go on
from there.
"""

from __future__ import annotations

import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import MOCK_SOURCE
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_leg import TripLeg
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.schemas.trip import FlightItinerary, FlightSegment
from app.services.ticket_fares import SEARCH, search_digest, ticket_search
from app.services.ticket_pricing import LegOption, PriceKind, _option
from app.services.trip_legs import ensure_trip_legs, flight_basis_key

HISTORY_DAYS = 45
#: The prices over that time, as shares of the newest one: an ordinary stretch, then a drop.
_COURSE = (1.16, 1.20, 1.14, 1.22, 1.17, 1.08, 1.0)
_WIGGLE = (0.0, 0.012, -0.008, 0.02, 0.005, -0.015, 0.01)


@dataclass(frozen=True)
class _Flight:
    number: str
    departs: str
    arrives: str
    minutes: int
    #: For everyone, with the cheapest flight the other way.
    price: int
    next_day: bool = False


@dataclass(frozen=True)
class _Example:
    name: str
    origin: str
    destination: str
    #: The first one this weekday (Monday is 0), at least so many days away.
    weekday: int
    days_away: int
    nights: int
    adults: int
    city: str
    alert_below: int
    out: tuple[_Flight, ...]
    back: tuple[_Flight, ...]
    #: Name, stars and the price of the stay.
    hotels: tuple[tuple[str, int, int], ...]


EXAMPLES = (
    _Example(
        name="Example: New York weekend",
        origin="SFO",
        destination="JFK",
        weekday=3,
        days_away=75,
        nights=4,
        adults=1,
        city="New York",
        alert_below=800,
        out=(
            _Flight("AA166", "13:31", "22:00", 329, 404),
            _Flight("B61216", "12:00", "21:00", 360, 412),
            _Flight("AS30", "07:20", "15:56", 336, 446),
        ),
        back=(
            _Flight("AA76", "06:30", "10:03", 393, 404),
            _Flight("AA177", "21:00", "00:44", 404, 404, next_day=True),
            _Flight("AA15", "17:00", "20:44", 404, 451),
        ),
        hotels=(
            ("DoubleTree by Hilton Hotel Newark Airport", 4, 420),
            ("Crowne Plaza Englewood by IHG", 4, 501),
            ("Four Points by Sheraton Flushing", 4, 524),
            ("voco Fiorello - LaGuardia Airport by IHG", 4, 577),
        ),
    ),
    _Example(
        name="Example: Week on Maui",
        origin="SFO",
        destination="OGG",
        weekday=5,
        days_away=100,
        nights=7,
        adults=2,
        city="Kihei",
        alert_below=3000,
        out=(
            _Flight("AS1720", "17:59", "20:40", 341, 1528),
            _Flight("UA1749", "16:50", "19:39", 349, 1604),
            _Flight("UA2623", "08:10", "10:51", 341, 1820),
        ),
        back=(
            _Flight("AS1721", "23:30", "07:20", 290, 1528, next_day=True),
            _Flight("UA1958", "07:00", "15:09", 309, 1773),
            _Flight("AS942", "10:44", "18:44", 300, 1927),
        ),
        hotels=(
            ("Kamaole Sands", 4, 1550),
            ("Wailuku Guesthouse", 4, 1579),
            ("Nona Lani Cottages", 4, 1887),
            ("Lumeria Maui Retreat Center", 5, 2980),
        ),
    ),
)


def _share(day: int) -> Decimal:
    """That day's price as a share of the newest day's, which is 1. Day 0 is the oldest."""
    last = HISTORY_DAYS - 1
    if day == last:
        return Decimal(1)
    at = day / last * (len(_COURSE) - 1)
    before = int(at)
    course = _COURSE[before] + (_COURSE[before + 1] - _COURSE[before]) * (at - before)
    return Decimal(str(round(course + _WIGGLE[day % len(_WIGGLE)], 4)))


def _on(day: Decimal, price: int) -> Decimal:
    return (price * day).quantize(Decimal(1))


def _board(flights: Sequence[_Flight], leg: TripLeg, kind: PriceKind, assumes: dict[str, str]) -> list[LegOption]:
    options = []
    for flight in flights:
        lands = leg.depart_date + timedelta(days=int(flight.next_day))
        segment = FlightSegment(
            carrier_code=flight.number[:2],
            flight_number=flight.number,
            departure_airport=leg.origin,
            arrival_airport=leg.destination,
            departure_time=f"{leg.depart_date}T{flight.departs}:00",
            arrival_time=f"{lands}T{flight.arrives}:00",
            duration_minutes=flight.minutes,
        )
        itinerary = FlightItinerary(direction="outbound", segments=[segment], total_duration_minutes=flight.minutes)
        option = _option(itinerary, flight.price, kind, assumes)
        if option is not None:
            options.append(option)
    return options


def _first(weekday: int, not_before: date) -> date:
    return not_before + timedelta(days=(weekday - not_before.weekday()) % 7)


async def add_example_trips(session: AsyncSession, user_id: uuid.UUID, names: Collection[str]) -> list[uuid.UUID]:
    """Add the named ones, with a price for each of the past ``HISTORY_DAYS`` days. The caller commits."""
    now = datetime.now(UTC)
    return [await _add(session, user_id, example, now) for example in EXAMPLES if example.name in names]


async def _add(session: AsyncSession, user_id: uuid.UUID, example: _Example, now: datetime) -> uuid.UUID:
    departs = _first(example.weekday, now.date() + timedelta(days=example.days_away))
    returns = departs + timedelta(days=example.nights)
    trip = Trip(
        user_id=user_id,
        name=example.name,
        origin_airport=example.origin,
        destination_code=example.destination,
        depart_date=departs,
        return_date=returns,
        adults=example.adults,
        created_at=now - timedelta(days=HISTORY_DAYS),
        updated_at=now,
    )
    session.add(trip)
    await session.flush()
    session.add(TripFlightPrefs(trip_id=trip.id))
    session.add(
        TripHotelPrefs(trip_id=trip.id, adults_per_room=example.adults, city=example.city, min_star_rating=4)
    )
    session.add(NotificationRule(trip_id=trip.id, threshold_value=Decimal(example.alert_below)))
    shape = await ensure_trip_legs(session, trip)
    [ticket], basis = shape.tickets, flight_basis_key(shape)
    search = ticket_search(search_digest(example.adults, {}))

    snapshots = []
    for day in range(HISTORY_DAYS):
        share = _share(day)
        flight, hotel = _on(share, example.out[0].price), _on(share, example.hotels[0][2])
        stay = {"check_in": departs.isoformat(), "check_out": returns.isoformat()}
        hotels = [
            {
                "id": name,
                "name": name,
                "star_rating": stars,
                "price": str(_on(share, price)),
                "price_per_night": str((_on(share, price) / example.nights).quantize(Decimal(1))),
            }
            for name, stars, price in example.hotels
        ]
        snapshots.append(
            PriceSnapshot(
                trip_id=trip.id,
                created_at=now - timedelta(days=HISTORY_DAYS - day),
                flight_price=flight,
                hotel_price=hotel,
                total_price=flight + hotel,
                provider=MOCK_SOURCE,
                flight_basis_key=basis,
                raw_data={
                    "flights": {"provider": MOCK_SOURCE},
                    "hotels": {"provider": MOCK_SOURCE, **stay, "data": hotels},
                    "errors": {"flights": None, "hotels": None},
                },
            )
        )
    session.add_all(snapshots)
    await session.flush()
    for snapshot in snapshots:
        row = {
            "snapshot_id": snapshot.id,
            "ticket_id": ticket.id,
            "trip_id": trip.id,
            "created_at": snapshot.created_at,
        }
        price = snapshot.flight_price
        session.add(
            SnapshotTicketPrice(
                **row, price=price, cheapest_price=price, basis="cheapest", provider=MOCK_SOURCE, status="ok"
            )
        )
        session.add(SnapshotTicketFares(**row, fares={"": str(price), SEARCH: search}))

    # Only the newest check's flights are shown.
    newest = snapshots[-1]
    out, back = shape.legs
    first = _board(example.out, out, "from", {})
    second = _board(example.back, back, "total", {"0": first[0]["key"]})
    for leg, board in ((out, first), (back, second)):
        session.add(
            SnapshotLegOffers(
                snapshot_id=newest.id, leg_id=leg.id, trip_id=trip.id, created_at=newest.created_at, offers=board
            )
        )
    return trip.id
