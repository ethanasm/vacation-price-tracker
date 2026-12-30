"""The signed-in user's plan: what the clients need to show a trial, a subscription or its end."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import plans
from app.core.config import settings
from app.core.errors import SubscriptionRequired
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.db.deps import get_db
from app.middleware.country import visitor_country
from app.models.user import User
from app.routers.auth import UserResponse, get_current_user
from app.services.accounts import (
    State,
    checked_trips,
    load_account,
    paid_until,
    running_subscriptions,
    stored_trips,
    used_trial,
)
from app.services.billing import billing_open, can_withdraw_until, sold_in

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


class RunningSubscription(BaseModel):
    """A subscription that is open now. Two mean the person pays twice and has to cancel one."""

    store: Literal["app_store", "stripe"]
    until: datetime
    is_trial: bool
    will_renew: bool
    payment_failed: bool
    #: What it costs a month. None with Apple, which has a price for each country.
    price: float | None = None
    currency: plans.Currency = "usd"
    #: Until when it can be ended with the last payment back. Only bought on the website, in the EU and the UK.
    withdraw_until: datetime | None = None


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
    #: The last payment failed. Checks go on until ``until``, or have stopped if it was the first one after the trial.
    payment_failed: bool = False
    #: Every subscription running now, to manage each where it was bought.
    subscriptions: list[RunningSubscription] = []
    #: Whether the website can take a payment.
    checkout_open: bool = False
    #: Whether the website sells where the visitor is. The iPhone app ignores this: Apple sells there.
    sold_here: bool = True
    #: Where the subscription was bought, so it is managed there.
    store: Literal["app_store", "stripe"] | None = None
    #: Whether a new subscription starts with the free trial. Apple decides about its own.
    trial_available: bool = False
    #: What a subscription costs a month and allows.
    price: float = plans.PRICES["usd"]
    #: The dollar price again, for iPhone apps from before ``price``.
    price_usd: float = plans.PRICES["usd"]
    #: By where the visitor is. Euro and pound prices include VAT, and come with 14 days to withdraw.
    currency: plans.Currency = "usd"
    subscriber_trips: int = plans.STANDARD.trips
    trial_days: int = plans.TRIAL_DAYS


@router.get("/plan", response_model=PlanResponse)
async def get_plan(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
    country: str | None = Depends(visitor_country),
) -> PlanResponse:
    """The caller's plan. Old clients never ask, and the limits hold for them all the same."""
    user_id = uuid.UUID(current_user.id)
    now = datetime.now(UTC)
    account = await load_account(db, user_id)
    running = account.state in ("trial", "subscribed")
    subscription = account.subscription if account.state != "free" else None
    user = await db.get(User, user_id)
    # A trial that ended although nobody cancelled it: the first charge failed.
    first_charge_failed = (
        account.state == "ended" and subscription is not None and subscription.is_trial and subscription.will_renew
    )
    enabled = await is_feature_enabled(db, FeatureFlags.SUBSCRIPTIONS)
    running_now = await running_subscriptions(db, user_id) if enabled else []
    currency = plans.currency_for(country)
    allowed = 0 if not account.may_check else account.plan.trips if account.plan else settings.max_trips_per_user
    return PlanResponse(
        subscriptions_enabled=enabled,
        state=account.state,
        # Without a plan the limit counts paused and past trips too.
        trips_used=await (checked_trips if account.plan else stored_trips)(db, user_id),
        trips_allowed=allowed,
        until=account.until,
        will_renew=subscription is not None and running and subscription.will_renew,
        payment_failed=first_charge_failed or (running and subscription is not None and subscription.grace_until is not None),
        subscriptions=[
            RunningSubscription(
                store=row.store,
                until=paid_until(row, now),
                is_trial=row.is_trial,
                will_renew=row.will_renew,
                payment_failed=row.grace_until is not None,
                price=plans.PRICES[row.currency or "usd"] if row.store == "stripe" else None,
                currency=row.currency or "usd",
                withdraw_until=can_withdraw_until(row, now),
            )
            for row in running_now
        ],
        checkout_open=billing_open(),
        sold_here=sold_in(country),
        price=plans.PRICES[currency],
        currency=currency,
        trial_available=account.state == "new" and user is not None and await used_trial(db, user) is None,
        store=subscription.store if subscription is not None else None,
    )
