"""Home page price insights: one card per active, upcoming trip."""

import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import spend
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.db.deps import get_db
from app.routers.auth import UserResponse, get_current_user
from app.schemas.base import APIResponse
from app.schemas.insights import InsightsResponse, InsightsSummary
from app.services import accounts
from app.services.insights_loader import build_insights
from app.services.insights_summary import get_summary

router = APIRouter()


@router.get("/v1/insights", response_model=APIResponse[InsightsResponse])
async def get_insights(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> APIResponse[InsightsResponse]:
    """The caller's per-trip buy-now-or-wait cards."""
    return APIResponse(data=await build_insights(db, uuid.UUID(current_user.id)))


@router.get("/v1/insights/summary", response_model=APIResponse[InsightsSummary])
async def get_insights_summary(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> APIResponse[InsightsSummary]:
    """A short summary across the caller's trips, written by the assistant or a plain fallback.

    Always 200 for a model, quota or cache problem: the fallback text stands in.
    """
    user_id = uuid.UUID(current_user.id)
    insights = await build_insights(db, user_id)
    # The `chat` kill switch covers every Groq call, this one included.
    # So does the user's own answer: without their yes the plain summary stands in.
    ai_enabled = current_user.ai_sharing_allowed is True and await is_feature_enabled(db, FeatureFlags.CHAT)
    # The model call, when one is made, is billed to the caller.
    with spend.bill_to(await accounts.billing_subject(db, current_user.id, current_user.email)):
        return APIResponse(data=await get_summary(user_id, insights, ai_enabled=ai_enabled))
