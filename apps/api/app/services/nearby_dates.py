"""A tracked trip as a comparison of the days around it, so that nobody types the trip a second time."""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import TripStatus
from app.core.errors import ConflictError, UnprocessableEntityError
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.schemas.comparison import ComparisonCreate, NearbyStart, TrackedPrice
from app.schemas.receipt import ReceiptSide
from app.schemas.trip import FlightPrefs
from app.services.accounts import as_utc
from app.services.compare_dates import HORIZON_DAYS, MAX_NIGHTS, MIN_NIGHTS, calendar_today
from app.services.compare_weeks import HotelWish
from app.services.hotel_identity import property_token
from app.services.receipts import trip_sides
from app.services.trip_legs import ensure_trip_legs, stay_dates

#: Days before and after the trip's own departure.
AROUND = timedelta(days=7)


class NotComparable(UnprocessableEntityError):
    detail = "Nearby dates can be compared for a round trip that isn't booked yet."


async def nearby_start(session: AsyncSession, trip: Trip) -> NearbyStart:
    """The trip's route, party, flight settings and hotel, with a week of departures either side.

    Raises:
        NotComparable: it is no round trip with flights still to buy.
        ConflictError: it is paused, so its price is no longer kept up to date.
        UnprocessableEntityError: its length or dates are outside what can be compared.
    """
    shape = await ensure_trip_legs(session, trip)
    depart, back = trip.depart_date, trip.return_date
    if not trip.track_flights or back is None or not _is_round_trip([(leg.origin, leg.destination) for leg in shape.legs]):
        raise NotComparable()
    nights = (back - depart).days
    if not MIN_NIGHTS <= nights <= MAX_NIGHTS:
        raise UnprocessableEntityError(f"Only trips of {MIN_NIGHTS} to {MAX_NIGHTS} nights can be compared.")
    today = max(date.today(), calendar_today())
    first = max(depart - AROUND, today)
    last = min(depart + AROUND, calendar_today() + timedelta(days=HORIZON_DAYS - nights))
    if depart < today or last < first:
        raise UnprocessableEntityError("These dates can't be compared any more." if depart < today else "Prices don't reach these dates yet.")
    if trip.status != TripStatus.ACTIVE:
        raise ConflictError("This trip is paused. Resume it to compare nearby dates.")

    newest = (
        await session.execute(
            select(PriceSnapshot).where(PriceSnapshot.trip_id == trip.id).order_by(PriceSnapshot.created_at.desc()).limit(1)  # type: ignore[attr-defined]
        )
    ).scalar_one_or_none()
    sides = (await trip_sides(session, [(trip, newest)]))[trip.id]
    if any(side.state == "bought" for side in sides):
        raise NotComparable()

    flights = await _one(session, TripFlightPrefs, trip.id)
    rooms = await _one(session, TripHotelPrefs, trip.id) if trip.track_hotels else None
    wish = None if rooms is None else _wish(rooms, trip)
    return NearbyStart(
        trip_id=trip.id,
        name=trip.name,
        depart=depart,
        back=back,
        search=ComparisonCreate(
            origin=trip.origin_airport,
            destination=trip.destination_code,
            first_day=first,
            last_day=last,
            nights=nights,
            adults=trip.adults,
            flight_prefs=FlightPrefs() if flights is None else FlightPrefs.model_validate(flights, from_attributes=True),
            hotel=wish,
        ),
        tracked=_tracked(sides, trip, rooms, wish, newest),
    )


async def _one[T: (TripFlightPrefs, TripHotelPrefs)](session: AsyncSession, model: type[T], trip_id: uuid.UUID) -> T | None:
    return (await session.execute(select(model).where(model.trip_id == trip_id))).scalars().first()  # type: ignore[arg-type]


def _is_round_trip(legs: list[tuple[str, str]]) -> bool:
    return len(legs) == 2 and legs[1] == legs[0][::-1]


def _wish(prefs: TripHotelPrefs, trip: Trip) -> HotelWish:
    token = property_token(prefs.picked_hotel_key) if prefs.picked_hotel_key else None
    named = token is not None and bool((prefs.picked_hotel_name or "").strip())
    return HotelWish(
        city=(prefs.city or "").strip() or trip.destination_code,
        token=token if named else None,
        name=(prefs.picked_hotel_name or "")[:290] if named else None,
        min_stars=prefs.min_star_rating,
        rooms=prefs.rooms,
        # A trip may have been saved with fewer beds than travelers, which a comparison refuses.
        adults_per_room=max(prefs.adults_per_room, min(4, -(-trip.adults // prefs.rooms))),
    )


def _tracked(
    sides: list[ReceiptSide], trip: Trip, prefs: TripHotelPrefs | None, wish: HotelWish | None, newest: PriceSnapshot | None
) -> TrackedPrice | None:
    amounts = [side.amount for side in sides if side.state == "tracked" and side.amount is not None]
    if newest is None or len(amounts) != len(sides) or not amounts:
        return None
    nights: int | None = 0
    if prefs is not None and wish is not None:
        check_in, check_out = stay_dates(trip, prefs)
        other_hotel = prefs.picked_hotel_key is not None and wish.token is None
        other_rooms = bool(prefs.preferred_room_types or prefs.preferred_views) or wish.adults_per_room != prefs.adults_per_room
        nights = None if other_hotel or other_rooms or check_out is None else (check_out - check_in).days
    return TrackedPrice(total=sum(amounts, Decimal(0)), nights=nights, checked_at=as_utc(newest.created_at))
