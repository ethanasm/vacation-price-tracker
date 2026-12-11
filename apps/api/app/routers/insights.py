"""Home page price insights: one card per active, upcoming trip."""

import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.deps import get_db
from app.routers.auth import UserResponse, get_current_user
from app.schemas.base import APIResponse
from app.schemas.insights import InsightsResponse
from app.services.insights_loader import build_insights

router = APIRouter()


@router.get("/v1/insights", response_model=APIResponse[InsightsResponse])
async def get_insights(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> APIResponse[InsightsResponse]:
    """The caller's per-trip buy-now-or-wait cards."""
    return APIResponse(data=await build_insights(db, uuid.UUID(current_user.id)))
