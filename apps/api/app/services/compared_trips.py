"""Whether a trip saved from a comparison of dates is the week the comparison showed.

Read twice: when the trip is saved, and after each price check while the comparison can still be
opened. A difference that only a bug makes is logged as ``comparison.mismatch`` with
``alert: urgent``, which emails Ethan. These are not one:

- a price that moved, which fares and rooms do all day;
- flights or a hotel that are sold out, so the trip has no price (``comparison.unpriced``, no alert);
- a trip its owner changed since.

Nothing here may fail a save or a check, or hold one up.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.models.week_comparison import WeekComparison
from app.schemas.comparison import ComparisonCreate
from app.services.accounts import as_utc
from app.services.compare_weeks import Week
from app.services.comparisons import OPEN, result_of
from app.services.excluded_offers import load_trip_exclusions
from app.services.hotel_identity import property_key
from app.services.hotel_search import current_prices, hotel_prefs_by_trip
from app.services.insights import priced_nights
from app.services.ticket_fares import SEARCH, current_searches, ticket_search
from app.services.trip_legs import flight_basis_key, load_live

logger = logging.getLogger(__name__)

#: Within an hour, a price this many times the other is not a fare that moved. It is one traveler's
#: price for the party's, or one room's for two.
SOON = timedelta(hours=1)
TIMES = Decimal("1.9")
#: The worker saves a check in 10 seconds at most, and doesn't try again.
SECONDS = 2.0


async def _saved_otherwise(session: AsyncSession, trip_id: uuid.UUID, row: WeekComparison, week: Week) -> list[str]:
    """What the saved trip asks for that the compared week did not, read from the database."""
    wanted = ComparisonCreate.model_validate(row.search)
    fresh: dict[str, Any] = {"execution_options": {"populate_existing": True}}
    trip = (await session.execute(select(Trip).where(Trip.id == trip_id), **fresh)).scalar_one()
    legs = (
        await session.execute(
            select(TripLeg)
            .where(TripLeg.trip_id == trip_id, TripLeg.retired_at.is_(None))  # type: ignore[union-attr]
            .order_by(TripLeg.position),  # type: ignore[arg-type]
            **fresh,
        )
    ).scalars()
    tickets = await session.execute(
        select(TripTicket).where(TripTicket.trip_id == trip_id, TripTicket.retired_at.is_(None)), **fresh  # type: ignore[union-attr]
    )
    prefs = (
        await session.execute(select(TripFlightPrefs).where(TripFlightPrefs.trip_id == trip_id), **fresh)
    ).scalar_one_or_none()
    stay = (
        await session.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip_id), **fresh)
    ).scalar_one_or_none()

    pairs: dict[str, tuple[Any, Any]] = {
        "route": ((trip.origin_airport, trip.destination_code), (wanted.origin, wanted.destination)),
        "dates": ((trip.depart_date, trip.return_date), (week.depart, week.back)),
        "travelers": (trip.adults, wanted.adults),
        "tracked": ((trip.track_flights, trip.track_hotels), (True, week.hotel is not None)),
        "flights": ([leg.picked_key for leg in legs], week.picks),
        # The return can be moved to a ticket of its own, which keeps the flights and not the price.
        "tickets": ([ticket.kind for ticket in tickets.scalars()], ["round_trip"]),
        "fare_settings": (
            prefs and {name: getattr(prefs, name) for name in wanted.flight_prefs.model_dump()},
            wanted.flight_prefs.model_dump(),
        ),
    }
    if week.hotel is not None and wanted.hotel is not None:
        pairs["hotel"] = (stay and stay.picked_hotel_key, property_key(week.hotel.token))
        pairs["nights"] = (stay and (stay.check_in, stay.check_out), (week.hotel.check_in, week.hotel.check_out))
        pairs["rooms"] = (
            stay and (stay.city, stay.rooms, stay.adults_per_room, stay.min_star_rating),
            (wanted.hotel.city, wanted.hotel.rooms, wanted.hotel.adults_per_room, wanted.hotel.min_stars),
        )
        # A comparison asks for neither, so the cheapest room was priced.
        pairs["room_kind"] = (stay and [*stay.preferred_room_types, *stay.preferred_views], [])
    return [name for name, (saved, compared) in pairs.items() if saved != compared]


def _mismatch(row: WeekComparison, trip_id: uuid.UUID, stage: str, differs: list[str]) -> None:
    logger.error(
        "A trip saved from a comparison differs from it: %s",
        ", ".join(differs),
        extra={
            "event": "comparison.mismatch",
            "alert": "urgent",
            "stage": stage,
            "differs": ",".join(differs),
            "user_id": str(row.user_id),
            "comparison_id": str(row.id),
            "trip_id": str(trip_id),
        },
    )


def _not_checked(stage: str, exc: Exception, **ids: uuid.UUID) -> None:
    logger.warning(
        "Could not compare a trip with the comparison it came from",
        exc_info=exc,
        extra={"event": "comparison.match_unread", "stage": stage, **{name: str(value) for name, value in ids.items()}},
    )


async def check_saved(session: AsyncSession, row: WeekComparison, week: Week, trip_id: uuid.UUID) -> None:
    """Log a trip that was just saved as something else than its week."""
    try:
        async with asyncio.timeout(SECONDS):
            differs = await _saved_otherwise(session, trip_id, row, week)
        if differs:
            _mismatch(row, trip_id, "saved", differs)
    except Exception as exc:  # noqa: BLE001 - the trip is saved
        _not_checked("saved", exc, trip_id=trip_id)


async def _origin(session: AsyncSession, trip: Trip) -> tuple[WeekComparison, Week] | None:
    """The comparison a trip came from and its week, while it can still be opened."""
    since = datetime.now(UTC) - OPEN
    if as_utc(trip.created_at) < since:
        return None
    rows = await session.execute(
        select(WeekComparison).where(
            WeekComparison.user_id == trip.user_id,
            WeekComparison.search.is_not(None),  # type: ignore[union-attr]
            WeekComparison.created_at > since,
        )
    )
    for row in rows.scalars():
        day = next((day for day, made in row.trips.items() if made == str(trip.id)), None)
        found = result_of(row)
        week = next((week for week in found.verified if week.depart.isoformat() == day), None) if found else None
        if week is not None:
            return row, week
    return None


def _times(shown: Decimal | None, compared: Decimal | None) -> Decimal | None:
    return shown / compared if shown and compared else None


async def _still_the_week(
    session: AsyncSession, snapshot: PriceSnapshot, trip: Trip, row: WeekComparison, week: Week
) -> bool:
    """False once its owner changed the trip, also while the check ran. That it was saved right was checked then."""
    shape = (await load_live(session, [trip.id])).get(trip.id)
    # The basis key has the flights, and this the travelers and the fare settings.
    asks = ticket_search((await current_searches(session, [trip.id]))[trip.id])
    asked = await session.execute(select(SnapshotTicketFares.fares).where(SnapshotTicketFares.snapshot_id == snapshot.id))
    return (
        shape is not None
        and snapshot.flight_basis_key == flight_basis_key(shape)
        and all(fares.get(SEARCH, asks) == asks for fares in asked.scalars())
        and not await _saved_otherwise(session, trip.id, row, week)
    )


def _priced_otherwise(
    week: Week,
    snapshot: PriceSnapshot,
    trip: Trip,
    tickets: Sequence[SnapshotTicketPrice],
    times: tuple[Decimal | None, Decimal | None],
) -> list[str]:
    """What the check priced that the compared week was not. ``times`` has None for a side without a price."""
    soon = week.checked_at is not None and as_utc(snapshot.created_at) - as_utc(week.checked_at) < SOON

    def off(ratio: Decimal) -> bool:
        return soon and not 1 / TIMES < ratio < TIMES

    flights, hotel = times
    differs = []
    if flights is not None and off(flights) and all(_same_fare(ticket.fare, week) for ticket in tickets):
        differs.append("flight_price")
    if hotel is not None and week.hotel is not None:
        if priced_nights(snapshot.raw_data, trip) != (week.hotel.check_in, week.hotel.check_out):
            differs.append("nights")
        elif off(hotel):
            differs.append("hotel_price")
    return differs


async def check_priced(session: AsyncSession, snapshot_id: uuid.UUID) -> None:
    """Log a check whose price the trip now shows, and that is not for what its comparison priced."""
    try:
        async with asyncio.timeout(SECONDS):
            await _check_priced(session, snapshot_id)
    except Exception as exc:  # noqa: BLE001 - the check is saved
        _not_checked("priced", exc, snapshot_id=snapshot_id)


async def _check_priced(session: AsyncSession, snapshot_id: uuid.UUID) -> None:
    snapshot = await session.get(PriceSnapshot, snapshot_id)
    trip = await session.get(Trip, snapshot.trip_id) if snapshot else None
    origin = await _origin(session, trip) if trip else None
    if snapshot is None or trip is None or origin is None:
        return
    row, week = origin
    if not await _still_the_week(session, snapshot, trip, row, week):
        return
    stay = (await hotel_prefs_by_trip(session, [trip.id])).get(trip.id)
    exclusions = await load_trip_exclusions(session, trip.id)
    flights, hotel, _ = current_prices(trip, snapshot, exclusions, stay)
    times = _times(flights, week.flights), _times(hotel, week.hotel.total if week.hotel else None)
    if unpriced := [
        side for side, price, bought in (
            ("flights", flights, exclusions.bought_kind("flight")),
            ("hotel", hotel, exclusions.bought_kind("hotel") or week.hotel is None),
        ) if price is None and not bought
    ]:
        logger.info(
            "A compared week has no price: sold out, or the check failed",
            extra={
                "event": "comparison.unpriced",
                "sides": ",".join(unpriced),
                "comparison_id": str(row.id),
                "trip_id": str(trip.id),
            },
        )
    if times == (None, None):
        return
    found = await session.execute(select(SnapshotTicketPrice).where(SnapshotTicketPrice.snapshot_id == snapshot_id))
    if differs := _priced_otherwise(week, snapshot, trip, found.scalars().all(), times):
        _mismatch(row, trip.id, "priced", differs)
        return
    logger.info(
        "A trip's prices are for the week it was compared as",
        extra={
            "event": "comparison.matched",
            "comparison_id": str(row.id),
            "trip_id": str(trip.id),
            "flight_times": None if times[0] is None else round(float(times[0]), 3),
            "hotel_times": None if times[1] is None else round(float(times[1]), 3),
        },
    )


def _same_fare(fare: dict[str, Any] | None, week: Week) -> bool:
    """One seller's same fare: another may just be what is left."""
    return bool(fare and week.fare) and (fare["seller"], fare["name"]) == (week.fare["seller"], week.fare["name"])
