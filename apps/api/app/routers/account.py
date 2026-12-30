"""The signed-in user's plan: what the clients need to show a trial, a subscription or its end."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import plans
from app.core.config import settings
from app.core.errors import SubscriptionRequired
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.db.deps import get_db
from app.models.user import User
from app.routers.auth import UserResponse, get_current_user
from app.services.accounts import State, checked_trips, load_account, stored_trips, used_trial

router = APIRouter(prefix="/v1/account", tags=["account"])


async def require_open_account(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> None:
    """Lock the app without a running trial or subscription (403 ``subscription-required``).

    Everything but the plan, sign-out, preferences and deleting the account sits
    behind this. Nothing is deleted: it all comes back with a subscription.
    """
    if await is_feature_enabled(db, FeatureFlags.SUBSCRIPTIONS):
        if not (await load_account(db, current_user.id)).may_check:
            raise SubscriptionRequired()


class PlanResponse(BaseModel):
    #: Off: nothing about plans is shown, and the rest describes a free account.
    subscriptions_enabled: bool
    state: State
    #: Trips that count toward the limit, and the limit.
    trips_used: int
    trips_allowed: int
    #: When the trial or the paid time ends, or ended.
    until: datetime | None = None
    will_renew: bool = False
    #: The last payment failed; checks go on until ``until``.
    payment_failed: bool = False
    #: Where the subscription was bought, so it is managed there.
    store: Literal["app_store", "stripe"] | None = None
    #: Whether a new subscription starts with the free trial. Apple decides about its own.
    trial_available: bool = False
    #: What a subscription costs a month and allows.
    price_usd: float = plans.PRICE_USD
    subscriber_trips: int = plans.STANDARD.trips
    trial_days: int = plans.TRIAL_DAYS


@router.get("/plan", response_model=PlanResponse)
async def get_plan(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> PlanResponse:
    """The caller's plan. Old clients never ask, and the limits hold for them all the same."""
    user_id = uuid.UUID(current_user.id)
    account = await load_account(db, user_id)
    running = account.state in ("trial", "subscribed")
    subscription = account.subscription if account.state != "free" else None
    user = await db.get(User, user_id)
    allowed = 0 if not account.may_check else account.plan.trips if account.plan else settings.max_trips_per_user
    return PlanResponse(
        subscriptions_enabled=await is_feature_enabled(db, FeatureFlags.SUBSCRIPTIONS),
        state=account.state,
        # Without a plan the limit counts paused and past trips too.
        trips_used=await (checked_trips if account.plan else stored_trips)(db, user_id),
        trips_allowed=allowed,
        until=account.until,
        will_renew=subscription is not None and running and subscription.will_renew,
        payment_failed=subscription is not None and running and subscription.grace_until is not None,
        trial_available=account.state == "new" and user is not None and await used_trial(db, user) is None,
        store=subscription.store if subscription is not None else None,
    )
