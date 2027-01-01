"""The free cancellation deadline of a hotel the user booked, and its reminders.

Saving one sends nothing and searches nothing: the worker reminds when the time comes
(``worker/activities/cancellation_reminders.py``). Trip detail carries what is saved.
Needs the ``hotel_cancellation_reminders`` flag to add one; what was saved before can
be changed and removed with the flag off.
"""

import logging
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.deps import get_db
from app.routers.account import require_open_account
from app.routers.auth import UserResponse, get_current_user
from app.routers.trip_legs import _owned_trip
from app.schemas.base import APIResponse
from app.schemas.hotel_cancellation import CancellationUpdate, HotelCancellationOut
from app.services.hotel_cancellation import cancellation_out, remove_cancellation, save_cancellation

logger = logging.getLogger(__name__)

router = APIRouter(tags=["trips"])

_PATH = "/v1/trips/{trip_id}/purchases/{purchase_id}/cancellation"


@router.put(_PATH, response_model=APIResponse[HotelCancellationOut], dependencies=[Depends(require_open_account)])
async def save_hotel_cancellation(
    trip_id: uuid.UUID,
    purchase_id: uuid.UUID,
    payload: CancellationUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Save until when the booked hotel can be cancelled for free, and whether to remind.

    The user confirms the day, the time and the hotel's time zone. 409 when it was
    changed since ``revision``; 422 for a time that has passed, doesn't exist that
    night, or comes twice without saying which.
    """
    trip = await _owned_trip(db, trip_id, current_user)
    row = await save_cancellation(db, trip.id, purchase_id, payload, datetime.now(UTC))
    saved = await cancellation_out(db, row)
    logger.info(
        "Saved a hotel's cancellation deadline",
        extra={
            "event": "reminders.cancellation.saved",
            "trip_id": str(trip_id),
            "remind": saved.remind,
            "pending": sum(each.status == "pending" for each in saved.reminders),
        },
    )
    return APIResponse(data=saved)


# Open to an account whose subscription ended: its reminders still go out, so it must be able to stop them.
@router.delete(_PATH, status_code=status.HTTP_204_NO_CONTENT)
async def remove_hotel_cancellation(
    trip_id: uuid.UUID,
    purchase_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Forget the deadline and stop its reminders. Nothing to forget is fine too."""
    trip = await _owned_trip(db, trip_id, current_user)
    if await remove_cancellation(db, trip.id, purchase_id):
        logger.info(
            "Removed a hotel's cancellation deadline",
            extra={"event": "reminders.cancellation.removed", "trip_id": str(trip_id)},
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
