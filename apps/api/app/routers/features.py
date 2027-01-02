"""Client-visible feature flags for any signed-in user.

The admin-only ``/v1/feature-flags`` router lists and toggles every flag; this
one reports only the flags clients use to choose what to render. It is a
separate request rather than a field on ``/v1/auth/me`` because
``get_current_user`` is also the auth dependency on most routes and would read
flags on every request.
"""

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.feature_flags import client_features
from app.db.deps import get_db
from app.routers.auth import UserResponse, get_current_user

router = APIRouter(prefix="/v1/features", tags=["features"])


class FeaturesResponse(BaseModel):
    multi_city_trips: bool
    hotel_cancellation_reminders: bool
    trip_receipt: bool
    compare_weeks: bool
    trip_detail_v2: bool
    journeys_v2: bool


@router.get("", response_model=FeaturesResponse)
async def get_features(
    db: AsyncSession = Depends(get_db),
    _user: UserResponse = Depends(get_current_user),
) -> FeaturesResponse:
    """The flags a client reads to decide which screens to show."""
    return FeaturesResponse(**await client_features(db))
