"""Save two finished comparisons of dates: one for Nearby Dates, one for the Best Week Finder.

The prices are made up; what is ranked, which days get checked and what the
screens say about them is the app's own. Each screen opens on its user's last
comparison, so the Best Week Finder's belongs to a second traveler. Run after
``seed.py`` and ``legs.py``: ``python comparisons.py <seed-json>``.
"""

from __future__ import annotations

import asyncio
import json
import sys
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from app.db.session import AsyncSessionLocal, async_engine
from app.models.trip import Trip
from app.models.user import User
from app.models.week_comparison import WeekComparison
from app.schemas.comparison import ComparisonCreate
from app.services.compare_weeks import (
    WEEKS,
    Comparison,
    Day,
    HotelStay,
    HotelWish,
    SampledHotel,
    Week,
    hotel_nights,
    rank_days,
)
from app.services.comparisons import search_key
from app.services.fare_rules import Fare
from app.services.nearby_dates import nearby_start
from app.services.offers import _keyed_flight_offer
from app.services.ticket_pricing import _option
from seed import TODAY, TRIPS, Flight, TripSpec, fixed_id, flight_payload, leg

#: What a departure day adds to the fare, Monday first: weekends cost the most.
WEEKDAY = (40, -60, -75, -20, 95, 130, 70)
#: The checked price beside the estimate, for the first, second and third day that is checked.
CHECKED = (Decimal(-12), Decimal(9), Decimal(-4))

BARCELONA = TripSpec(
    key="barcelona", name="Barcelona", origin="SFO", destination="BCN", depart=TODAY, ret=None, adults=2, days=0,
    flights=[
        Flight("IB", "Iberia", leg(("IB", "2628", "SFO", "BCN", "19:05", 1280)), leg(("IB", "2627", "BCN", "SFO", "13:10", 260)), 1460),
    ],
)  # fmt: skip


def finished(
    search: ComparisonCreate, flight: Flight, *, airline: str, hotel: str, flights: int, stay: int, dip: date
) -> Comparison:
    """``flights`` and ``stay`` are what an average day costs the party; the days around ``dip`` cost the least."""
    spec = BARCELONA if search.destination == "BCN" else next(t for t in TRIPS if t.destination == search.destination)
    days = []
    for depart_stay in search.week_search().window.stays():
        depart = depart_stay.depart
        away = min(abs((depart - dip).days), 12)
        fare = Decimal(flights + WEEKDAY[depart.weekday()] + 14 * away)
        room = Decimal(stay + 11 * away)
        days.append(
            Day(depart=depart, back=depart_stay.back, flights=fare, hotel=room, total=fare + room, status="estimated")
        )
    weeks = []
    for day, change in zip(rank_days(days)[:WEEKS], CHECKED, strict=False):
        assert day.flights is not None and day.hotel is not None and search.hotel is not None
        spec.depart, spec.ret = day.depart, day.back
        offer = _keyed_flight_offer(flight_payload(spec, flight, int(day.flights), 0), 0, {})
        assert offer is not None
        legs = [_option(itinerary, day.flights + change, "from", {}) for itinerary in offer.itineraries]
        nights = hotel_nights(*legs)
        assert nights is not None
        weeks.append(
            Week(
                depart=day.depart,
                back=day.back,
                status="verified",
                flights=day.flights + change,
                fare=Fare(
                    seller=airline, name="Main Cabin", seat="free", basic=False, sold_by_airline=True,
                    changes="Changes without a fee", refunds="Refund for travel credit",
                ),  # fmt: skip
                picks=[option["key"] for option in legs],
                legs=legs,
                hotel=HotelStay(
                    token="readme-hotel", name=hotel, key=None, check_in=nights[0], check_out=nights[1],
                    nights=(nights[1] - nights[0]).days, rooms=search.hotel.rooms, seller=hotel,
                    room_total=day.hotel / search.hotel.rooms, total=day.hotel,
                ),  # fmt: skip
                total=day.flights + change + day.hotel,
                checked_at=datetime.now(UTC),
            )
        )
    weeks.sort(key=lambda week: week.total or 0)
    return Comparison(
        days=days, hotels=[SampledHotel(token="readme-hotel", name=hotel)], weeks=weeks, searches=22, done=True
    )


def row(user_id: uuid.UUID, search: ComparisonCreate, result: Comparison) -> WeekComparison:
    now = datetime.now(UTC)
    return WeekComparison(
        user_id=user_id, search_key=search_key(search), status="done", search=search.model_dump(mode="json"),
        result=result.model_dump(mode="json"), counted=True, created_at=now, finished_at=now,
    )  # fmt: skip


async def main(seed_path: str) -> None:
    if async_engine.url.database != "vpt_readme":
        raise SystemExit("comparisons.py only writes to the vpt_readme database")
    with open(seed_path, encoding="utf-8") as handle:
        seed = json.load(handle)
    ids = seed["ids"]
    async with AsyncSessionLocal() as session:
        trip = await session.get(Trip, uuid.UUID(ids["maui"]))
        assert trip is not None
        around = (await nearby_start(session, trip)).search
        hawaiian = next(t for t in TRIPS if t.key == "maui").flights[0]
        found = finished(
            around, hawaiian, airline="Hawaiian Airlines", hotel="Kaanapali Beach Hotel",
            flights=1390, stay=3920, dip=trip.depart_date + timedelta(days=4),
        )  # fmt: skip
        session.add(row(trip.user_id, around, found))

        finder = User(
            id=fixed_id("finder"), email="avery.reyes@example.com", google_sub="readme-finder", ai_sharing_allowed=True
        )
        session.add(finder)
        await session.flush()
        first = (TODAY.replace(day=1) + timedelta(days=130)).replace(day=1)
        wanted = ComparisonCreate(
            origin="SFO", destination="BCN", first_day=first, last_day=first + timedelta(days=45), nights=8, adults=2,
            hotel=HotelWish(city="Barcelona", min_stars=4),
        )  # fmt: skip
        found = finished(
            wanted, BARCELONA.flights[0], airline="Iberia", hotel="Hotel Jazz",
            flights=1380, stay=1610, dip=first + timedelta(days=18),
        )  # fmt: skip
        session.add(row(finder.id, wanted, found))
        await session.commit()
    await async_engine.dispose()
    ids["finder"] = str(fixed_id("finder"))
    with open(seed_path, "w", encoding="utf-8") as handle:
        json.dump(seed, handle, indent=2)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
