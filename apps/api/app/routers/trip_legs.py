"""Pick a flight for a leg, or book a leg on its own ticket.

Pick and grouping write at once and start the trip's normal price check, so
the new price arrives as an ordinary snapshot. Both answer with the trip
detail body, the same one ``GET /v1/trips/{trip_id}`` returns. Both are gated
by the ``multi_city_trips`` flag: with it off the server refuses, whatever a
client believes.
"""

import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.errors import (
    FlightsBought,
    OfferNotFound,
    OneFlightTrip,
    PicksDisabled,
    PriceCheckWorkflowStartFailed,
    TripNotFound,
)
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.db.deps import get_db
from app.models.snapshot_ticket import SnapshotLegOffers
from app.models.trip import Trip
from app.models.trip_leg import TripLeg
from app.models.trip_purchase import TripPurchase
from app.routers.auth import UserResponse, get_current_user
from app.routers.trips import clear_alert_marker, trip_detail_response
from app.schemas.base import APIResponse
from app.schemas.trip import LegGroupingUpdate, LegPickUpdate, TripDetailResponse
from app.services import capacity, trip_drafts
from app.services.accounts import may_start_check
from app.services.leg_boards import label_from_key
from app.services.temporal import trigger_price_check_workflow
from app.services.trip_legs import ensure_trip_legs, set_separate

logger = logging.getLogger(__name__)

router = APIRouter(tags=["trips"])


async def _owned_trip(db: AsyncSession, trip_id: uuid.UUID, user: UserResponse) -> Trip:
    trip = (
        (await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == uuid.UUID(user.id)))).scalars().first()
    )
    if trip is None:
        raise TripNotFound()
    return trip


async def _guard(db: AsyncSession, trip: Trip) -> None:
    if not await is_feature_enabled(db, FeatureFlags.MULTI_CITY_TRIPS):
        raise PicksDisabled()
    bought = (
        await db.execute(select(TripPurchase.id).where(TripPurchase.trip_id == trip.id, TripPurchase.kind == "flight"))
    ).first()
    if bought is not None:
        raise FlightsBought()


async def _newest_board(db: AsyncSession, leg_id: uuid.UUID) -> list[dict[str, Any]]:
    return _offers_of(await _newest_board_row(db, leg_id))


def _offers_of(row: SnapshotLegOffers | None) -> list[dict[str, Any]]:
    if row is None or not isinstance(row.offers, list):
        return []
    return [option for option in row.offers if isinstance(option, dict)]


async def _newest_board_row(db: AsyncSession, leg_id: uuid.UUID) -> SnapshotLegOffers | None:
    return (
        (
            await db.execute(
                select(SnapshotLegOffers)
                .where(SnapshotLegOffers.leg_id == leg_id)
                .order_by(SnapshotLegOffers.created_at.desc())  # type: ignore[attr-defined]
                .limit(1)
            )
        )
        .scalars()
        .first()
    )


def _find(board: list[dict[str, Any]], key: str) -> dict[str, Any] | None:
    return next((option for option in board if option.get("key") == key), None)


async def _respond(db: AsyncSession, trip: Trip) -> APIResponse[TripDetailResponse]:
    await clear_alert_marker(db, trip.id)
    await db.commit()
    await db.refresh(trip)
    try:
        if await may_start_check(db, trip.user_id):
            await trigger_price_check_workflow(trip.id)
    except PriceCheckWorkflowStartFailed:
        logger.warning(
            "Price check did not start after a flight change",
            extra={"event": "trips.legs.price_check_start_failed", "trip_id": str(trip.id)},
        )
    data, _ = await trip_detail_response(db, trip)
    return APIResponse(data=data)


@router.patch("/v1/trips/{trip_id}/legs/{leg_id}/pick", response_model=APIResponse[TripDetailResponse])
async def pick_flight(
    trip_id: uuid.UUID,
    leg_id: uuid.UUID,
    payload: LegPickUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Save the flight picked for a leg (or clear it) and re-price the trip."""
    trip = await _owned_trip(db, trip_id, current_user)
    await _guard(db, trip)
    shape = await ensure_trip_legs(db, trip)
    leg: TripLeg | None = next((item for item in shape.legs if item.id == leg_id), None)
    if leg is None:
        raise TripNotFound()
    now = datetime.now(UTC)
    await trip_drafts.answer(db, trip.id, leg.position)
    if payload.key is None:
        leg.picked_key = None
        leg.picked_label = None
        leg.picked_at = now
        return await _respond(db, trip)

    option = _find(await _newest_board(db, leg.id), payload.key)
    if option is None:
        raise OfferNotFound("That flight is not in today's list.")
    leg.picked_key = payload.key
    leg.picked_label = str(option.get("label") or label_from_key(payload.key))[:200]
    leg.picked_at = now

    # ``assumes`` names the other legs of this leg's ticket by their index on it.
    assumes = option.get("assumes") if isinstance(option.get("assumes"), dict) else {}
    by_index = {str(index): item for index, item in enumerate(shape.legs_of(leg.ticket_id))}
    for index, key in assumes.items():
        other = by_index.get(str(index))
        if other is None or other.id == leg.id or other.picked_key or not isinstance(key, str):
            continue
        named = _find(await _newest_board(db, other.id), key)
        other.picked_key = key
        other.picked_label = str((named or {}).get("label") or label_from_key(key))[:200]
        other.picked_at = now
    return await _respond(db, trip)


@router.patch("/v1/trips/{trip_id}/legs/{leg_id}/grouping", response_model=APIResponse[TripDetailResponse])
async def set_leg_grouping(
    trip_id: uuid.UUID,
    leg_id: uuid.UUID,
    payload: LegGroupingUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Book a leg on its own ticket, or back with the other flights, and re-price."""
    trip = await _owned_trip(db, trip_id, current_user)
    await _guard(db, trip)
    shape = await ensure_trip_legs(db, trip)
    if len(shape.legs) < 2:
        raise OneFlightTrip()
    before = {leg.id: leg.ticket_id for leg in shape.legs}
    room = await capacity.measure(db, trip.user_id)
    try:
        after = await set_separate(db, trip, leg_id, payload.separate)
    except LookupError as exc:
        raise TripNotFound() from exc
    if {leg.id: leg.ticket_id for leg in after.legs} == before:
        # Nothing moved: no alert reset and no price check.
        data, _ = await trip_detail_response(db, trip)
        return APIResponse(data=data)
    await room.check()
    return await _respond(db, trip)
