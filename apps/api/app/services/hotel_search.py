"""What a trip asks hotels for, and whether a check answered it.

A hotel price only stands for the nights, city, rooms and filters it was asked
with. Each check saves a hash of its question (``raw_data["hotels"]["search"]``),
so an edit to any of them hides the old price until a check has priced the new one.
"""

import hashlib
import json
import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripHotelPrefs
from app.services.excluded_offers import Exclusions
from app.services.insights import as_utc, priced_nights, recorded_hotel_search
from app.services.leg_boards import CHECK_LIMIT_SECONDS
from app.services.snapshot_prices import snapshot_prices
from app.services.trip_legs import stay_dates


def hotel_search_key(trip: Trip, prefs: TripHotelPrefs | None) -> str | None:
    """The trip's hotel question as it is now; None when it has no hotel settings to ask with.

    Leaves out ``room_selection_mode`` and the picked hotel: neither changes what is asked.
    """
    if prefs is None:
        return None
    check_in, check_out = stay_dates(trip, prefs)
    search = {
        "stay": [check_in.isoformat(), check_out.isoformat() if check_out else None],
        "city": ((prefs.city or "").strip() or trip.destination_code).lower(),
        "rooms": prefs.rooms,
        "adults": prefs.adults_per_room,
        "min_stars": prefs.min_star_rating,
        "room_types": sorted({kind.lower() for kind in prefs.preferred_room_types or []}),
        "views": sorted({view.lower() for view in prefs.preferred_views or []}),
    }
    return hashlib.sha256(json.dumps(search, sort_keys=True).encode()).hexdigest()[:16]


def _hotels_status(raw_data: object) -> str | None:
    hotels = raw_data.get("hotels") if isinstance(raw_data, dict) else None
    return hotels.get("status") if isinstance(hotels, dict) else None


def asked_other_hotels(raw_data: object, trip: Trip, prefs: TripHotelPrefs | None) -> bool:
    """Whether a check priced other hotels. One that asked for none is a gap in their history, not another question."""
    return _hotels_status(raw_data) != "skipped" and not answers_hotel_search(raw_data, trip, prefs)


def answers_hotel_search(raw_data: object, trip: Trip, prefs: TripHotelPrefs | None) -> bool:
    """Whether a check priced the hotels the trip asks for now.

    Checks from before the question was saved are judged by their nights alone.
    One that asked for no hotels (they were off, or bought) answered nothing.
    A trip with no check-out can't be asked about, so it waits for nothing.
    """
    key = hotel_search_key(trip, prefs)
    recorded = recorded_hotel_search(raw_data)
    if key is not None and recorded is not None:
        return recorded == key
    stay = stay_dates(trip, prefs)
    if key is None or stay[1] is None:
        return True  # Nothing to ask with, so nothing to wait for.
    if _hotels_status(raw_data) == "error":
        return True  # Failed without saying what it asked: not known to be another question.
    return priced_nights(raw_data, trip) == stay


def awaits_hotel_check(
    trip: Trip, snapshot: PriceSnapshot | None, exclusions: Exclusions, prefs: TripHotelPrefs | None
) -> bool:
    """Whether the newest check priced other hotels than the trip tracks now."""
    return (
        snapshot is not None
        and trip.track_hotels
        and exclusions.bought_kind("hotel") is None
        and not answers_hotel_search(snapshot.raw_data, trip, prefs)
    )


def hotel_check_state(trip: Trip, running: bool | None, now: datetime) -> Literal["checking", "waiting"]:
    """What a trip whose hotels were edited is waiting for: the check running now, or the next one.

    ``running`` is None when Temporal didn't say. Either way it reads as checking
    for ten minutes from the edit at most, so a page never asks for ever.
    """
    recent = now - as_utc(trip.updated_at) <= timedelta(seconds=CHECK_LIMIT_SECONDS)
    return "checking" if recent and running is not False else "waiting"


def tracks_priceable_hotel(trip: Trip, exclusions: Exclusions, prefs: TripHotelPrefs | None) -> bool:
    """Whether checks price a hotel for this trip: tracked, not bought, with a check-out to ask for."""
    return (
        trip.track_hotels
        and prefs is not None
        and stay_dates(trip, prefs)[1] is not None
        and exclusions.bought_kind("hotel") is None
    )


def current_prices(
    trip: Trip, snapshot: PriceSnapshot | None, exclusions: Exclusions, prefs: TripHotelPrefs | None
) -> tuple[Decimal | None, Decimal | None, Decimal | None]:
    """The trip's (flight, hotel, total) prices as they stand now.

    No hotel price while the newest check answered another hotel question, and no
    total without a price for each side the trip tracks: the flights or the hotel
    alone are not the trip's price.
    """
    if snapshot is None:
        return None, None, None
    flight, hotel, total = snapshot_prices(snapshot, exclusions)
    if awaits_hotel_check(trip, snapshot, exclusions, prefs):
        hotel = None
    if hotel is None and tracks_priceable_hotel(trip, exclusions, prefs):
        total = None
    if flight is None and hotel is not None and trip.track_flights and exclusions.bought_kind("flight") is None:
        total = None
    return flight, hotel, total


async def hotel_prefs_by_trip(db: AsyncSession, trip_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, TripHotelPrefs]:
    """Each trip's hotel settings, for those that have any."""
    if not trip_ids:
        return {}
    rows = await db.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id.in_(trip_ids)))  # type: ignore[attr-defined]
    return {row.trip_id: row for row in rows.scalars().all()}
