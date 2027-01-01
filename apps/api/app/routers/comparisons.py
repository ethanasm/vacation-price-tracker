"""Find the cheapest dates for a round trip, and save one of them as a trip (``compare_weeks`` flag, off)."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, date, datetime

from fastapi import APIRouter, Depends, status
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import NotFoundError, UnprocessableEntityError
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.db.deps import get_db
from app.models.trip import Trip
from app.models.trip_prefs import TripHotelPrefs
from app.models.week_comparison import WeekComparison
from app.routers.auth import UserResponse, get_current_user
from app.routers.trips import add_trip
from app.schemas.base import APIResponse
from app.schemas.comparison import ComparisonCreate, ComparisonOut, TrackedWeek, TrackWeek
from app.schemas.trip import HotelPrefs, TripCreate
from app.services import comparisons
from app.services.compare_dates import WindowError
from app.services.compare_weeks import Week
from app.services.hotel_identity import property_key
from app.services.leg_boards import label_from_key
from app.services.temporal import start_comparison_workflow
from app.services.trip_legs import TripShape

logger = logging.getLogger(__name__)


async def _switched_on(db: AsyncSession = Depends(get_db)) -> None:
    if not await is_feature_enabled(db, FeatureFlags.COMPARE_WEEKS):
        raise NotFoundError()


router = APIRouter(prefix="/v1/comparisons", dependencies=[Depends(_switched_on)])


@router.post("", response_model=APIResponse[ComparisonOut], status_code=status.HTTP_202_ACCEPTED)
async def start_comparison(
    payload: ComparisonCreate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Start comparing, or return the running or recent comparison for the same request."""
    try:
        payload.week_search().window.check()
        if payload.first_day < date.today():  # A trip can't be made for it, though the calendar still has it.
            raise WindowError("Pick days that haven't passed.")
    except WindowError as exc:
        raise UnprocessableEntityError(str(exc)) from exc
    row, new = await comparisons.start(db, uuid.UUID(current_user.id), current_user.email, payload)
    if new:
        try:
            await start_comparison_workflow(row.id)
        except Exception:
            await comparisons.close(db, row.id)
            raise
    return APIResponse(data=await comparisons.describe(db, row))


@router.get("/newest", response_model=APIResponse[ComparisonOut | None])
async def get_newest_comparison(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """The last comparison that can still be opened, for a page opened again or on another device."""
    row = await comparisons.newest(db, uuid.UUID(current_user.id))
    return APIResponse(data=None if row is None else await comparisons.describe(db, row))


@router.get("/{comparison_id}", response_model=APIResponse[ComparisonOut])
async def get_comparison(
    comparison_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """What is known so far. Ask again every few seconds while it is ``running``."""
    row = await comparisons.find(db, uuid.UUID(current_user.id), comparison_id)
    return APIResponse(data=await comparisons.describe(db, row))


@router.post("/{comparison_id}/trips", response_model=APIResponse[TrackedWeek])
async def track_week(
    comparison_id: uuid.UUID,
    payload: TrackWeek,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Save a verified week as an ordinary trip with its flights and hotel picked. Asking twice makes one trip.

    A refusal (no room in the plan, a name already used) leaves the comparison as it was, to try again.
    """
    user_id = uuid.UUID(current_user.id)
    row = await comparisons.find(db, user_id, comparison_id, lock=True)
    week = await comparisons.week_to_track(db, row, payload.depart)
    if isinstance(week, uuid.UUID):
        return APIResponse(data=TrackedWeek(trip_id=week, created=False))

    def finish(trip: Trip, shape: TripShape, hotel_prefs: TripHotelPrefs | None) -> None:
        _pick(week, shape, hotel_prefs)
        row.trips = {**row.trips, week.depart.isoformat(): str(trip.id)}

    try:
        wanted = _trip_of(row, week, payload)
    except ValidationError as exc:
        why = "These dates have passed. Compare again." if week.depart < date.today() else "This week can't be saved as a trip."
        raise UnprocessableEntityError(why) from exc
    trip = await add_trip(db, user_id, wanted, before_save=finish)
    logger.info(
        "Saved a compared week as a trip",
        extra={
            "event": "comparison.tracked",
            "user_id": str(user_id),
            "comparison_id": str(comparison_id),
            "trip_id": str(trip.id),
        },
    )
    return APIResponse(data=TrackedWeek(trip_id=trip.id, created=True))


def _trip_of(row: WeekComparison, week: Week, payload: TrackWeek) -> TripCreate:
    wanted = ComparisonCreate.model_validate(row.search)
    hotel = None
    if wanted.hotel is not None and week.hotel is not None:
        hotel = HotelPrefs(
            city=wanted.hotel.city,
            rooms=wanted.hotel.rooms,
            adults_per_room=wanted.hotel.adults_per_room,
            min_star_rating=wanted.hotel.min_stars,
            # The nights that were priced, which can start a day after the flight leaves.
            check_in=week.hotel.check_in,
            check_out=week.hotel.check_out,
        )
    return TripCreate(
        name=payload.name,
        origin_airport=wanted.origin,
        destination_code=wanted.destination,
        depart_date=week.depart,
        return_date=week.back,
        adults=wanted.adults,
        track_hotels=hotel is not None,
        flight_prefs=wanted.flight_prefs,
        hotel_prefs=hotel,
        notification_prefs=payload.notification_prefs,
    )


def _pick(week: Week, shape: TripShape, hotel_prefs: TripHotelPrefs | None) -> None:
    now = datetime.now(UTC)
    for leg, key, flight in zip(shape.legs, week.picks, week.legs, strict=True):
        leg.picked_key, leg.picked_at = key, now
        leg.picked_label = str(flight.get("label") or label_from_key(key))[:200]
    if hotel_prefs is not None and week.hotel is not None:
        # Not its saved key, which was the name alone until 2027-01-01.
        hotel_prefs.picked_hotel_key = property_key(week.hotel.token)
        hotel_prefs.picked_hotel_name = week.hotel.name[:300]
