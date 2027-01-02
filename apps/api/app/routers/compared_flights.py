"""The flights a trip's chart draws beside the tracked ones.

They are saved with the trip, so the website and the app show the same lines. Adding or removing one starts no
check; tracking one is a pick, and is priced like any other.
"""

import logging
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import OfferNotFound
from app.db.deps import get_db
from app.models.trip import Trip
from app.models.trip_compared_flights import TripComparedFlights
from app.routers.auth import UserResponse, get_current_user
from app.routers.trip_legs import _guard, _owned_trip, _respond
from app.routers.trips import trip_detail_response
from app.schemas.base import APIResponse
from app.schemas.trip import ComparedFlightsCreate, ComparedFlightsOptions, TripDetailResponse
from app.services import trip_drafts
from app.services.compared_flights import add_set, is_drawn, options_for, track_set
from app.services.excluded_offers import load_trip_exclusions
from app.services.trip_legs import ensure_trip_legs

logger = logging.getLogger(__name__)

router = APIRouter(tags=["trips"])


async def _detail(db: AsyncSession, trip: Trip) -> APIResponse[TripDetailResponse]:
    await db.commit()
    await db.refresh(trip)
    data, _ = await trip_detail_response(db, trip)
    return APIResponse(data=data)


async def _own_and_hold(db: AsyncSession, trip_id: uuid.UUID, user: UserResponse) -> Trip:
    """The user's trip, its row locked until the commit, so that two devices change its chart one after the other."""
    await db.execute(select(Trip.id).where(Trip.id == trip_id, Trip.user_id == uuid.UUID(user.id)).with_for_update())
    return await _owned_trip(db, trip_id, user)


async def _set(db: AsyncSession, trip_id: uuid.UUID, set_id: uuid.UUID) -> TripComparedFlights | None:
    row = await db.get(TripComparedFlights, set_id)
    return row if row is not None and row.trip_id == trip_id else None


@router.get("/v1/trips/{trip_id}/compared-flights/options", response_model=APIResponse[ComparedFlightsOptions])
async def list_options(
    trip_id: uuid.UUID,
    flight: list[str] = Query(default=[], max_length=6, description="A flight to keep to, as `<leg id>|<pick key>`."),
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """The sets of flights with a price from the last week, for the chart. Searches nothing."""
    trip = await _owned_trip(db, trip_id, current_user)
    await _guard(db, trip)
    shape = await ensure_trip_legs(db, trip)
    excluded = (await load_trip_exclusions(db, trip_id)).flights
    chosen = {leg: key for leg, _, key in (each.partition("|") for each in flight)}
    return APIResponse(data=await options_for(db, trip_id, shape, excluded, chosen, datetime.now(UTC)))


@router.post("/v1/trips/{trip_id}/compared-flights", response_model=APIResponse[TripDetailResponse])
async def add_flights(
    trip_id: uuid.UUID,
    payload: ComparedFlightsCreate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Draw a set of flights on the chart; 409 when three are there. Adding one twice changes nothing."""
    trip = await _own_and_hold(db, trip_id, current_user)
    await _guard(db, trip)
    shape = await ensure_trip_legs(db, trip)
    excluded = (await load_trip_exclusions(db, trip_id)).flights
    picks = {str(flight.leg_id): flight.key for flight in payload.flights}
    if await add_set(db, trip_id, shape, excluded, picks):
        logger.info(
            "Added flights to a trip's chart",
            extra={"event": "trips.compared_flights.added", "trip_id": str(trip_id)},
        )
    return await _detail(db, trip)


@router.delete("/v1/trips/{trip_id}/compared-flights/{set_id}", response_model=APIResponse[TripDetailResponse])
async def remove_flights(
    trip_id: uuid.UUID,
    set_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Take a set of flights off the chart. One that is gone already is no error."""
    trip = await _own_and_hold(db, trip_id, current_user)
    row = await _set(db, trip_id, set_id)
    if row is not None:
        await db.delete(row)
    return await _detail(db, trip)


@router.post("/v1/trips/{trip_id}/compared-flights/{set_id}/track", response_model=APIResponse[TripDetailResponse])
async def track_flights(
    trip_id: uuid.UUID,
    set_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Pick a compared set's flights and re-price the trip. The flights picked until now take its line."""
    trip = await _own_and_hold(db, trip_id, current_user)
    await _guard(db, trip)
    shape = await ensure_trip_legs(db, trip)
    row = await _set(db, trip_id, set_id)
    if row is None or not is_drawn(row, shape, (await load_trip_exclusions(db, trip_id)).flights):
        raise OfferNotFound("Those flights are no longer on the chart.")
    for leg in shape.legs:
        await trip_drafts.answer(db, trip.id, leg.id)
    await track_set(db, row, shape, datetime.now(UTC))
    return await _respond(db, trip)
