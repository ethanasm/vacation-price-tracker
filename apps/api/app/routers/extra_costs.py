"""The costs a user adds to a trip's estimate. They show on the trip's ``receipt``.

Saving them searches nothing and starts no check, and the alert doesn't see them.
"""

import logging
import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.deps import get_db
from app.routers.auth import UserResponse, get_current_user
from app.routers.trips import _owned_trip, trip_detail_response
from app.schemas.base import APIResponse
from app.schemas.receipt import ExtraCostsUpdate
from app.schemas.trip import TripDetailResponse
from app.services.receipts import save_extra_costs

logger = logging.getLogger(__name__)

router = APIRouter(tags=["trips"])


@router.put("/v1/trips/{trip_id}/extra-costs", response_model=APIResponse[TripDetailResponse])
async def put_extra_costs(
    trip_id: uuid.UUID,
    payload: ExtraCostsUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Replace the trip's added costs; an empty list removes them. 409 when they changed since ``revision``."""
    trip = await _owned_trip(db, trip_id, current_user)
    saved = await save_extra_costs(db, trip.id, payload)
    if saved:
        logger.info(
            "Saved a trip's added costs",
            extra={"event": "trips.extra_costs.saved", "trip_id": str(trip_id), "count": len(payload.items)},
        )
    await db.refresh(trip)
    data, _ = await trip_detail_response(db, trip)
    return APIResponse(data=data)
