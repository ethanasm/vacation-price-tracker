"""Paying: checkout, the billing page, and what Stripe and RevenueCat tell us."""

from __future__ import annotations

import json
import logging
import uuid
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients import revenuecat, stripe
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.errors import BadRequestError, BillingClosed, BillingUnavailable
from app.db.deps import get_db
from app.db.redis import redis_client
from app.middleware.country import visitor_country
from app.routers.auth import UserResponse, get_current_user
from app.services import billing
from app.services.guards import RELEASE_IF_OWNER_LUA

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1/billing", tags=["billing"])


class RedirectResponse(BaseModel):
    #: A page of Stripe's to send the browser to.
    url: str


class FinishCheckoutRequest(BaseModel):
    session_id: str = Field(pattern=r"^cs_[A-Za-z0-9_]{1,200}$")


class FinishCheckoutResponse(BaseModel):
    #: False: not paid yet. The webhook opens the account when it is.
    finished: bool


async def one_at_a_time(current_user: UserResponse = Depends(get_current_user)) -> AsyncIterator[None]:
    """Refuse a second payment request while the account's first still runs.

    They wait for each other on the account's database row, so one person
    repeating them could otherwise hold every database connection.
    """
    lock, mine = CacheKeys.billing_lock(current_user.id), uuid.uuid4().hex
    try:
        claimed = await redis_client.set(lock, mine, nx=True, ex=CacheTTL.BILLING_LOCK)
    except (RedisError, OSError) as exc:
        raise BillingUnavailable() from exc
    if not claimed:
        raise BillingUnavailable("Still working on your last request. Try again in a moment.")
    try:
        yield
    finally:
        try:
            await redis_client.eval(RELEASE_IF_OWNER_LUA, 1, lock, mine)
        except (RedisError, OSError):
            logger.warning("A payment request's lock was left to expire", extra={"event": "billing.lock.kept"})


@router.post("/checkout", response_model=RedirectResponse, dependencies=[Depends(one_at_a_time)])
async def checkout(
    country: str | None = Depends(visitor_country),
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> RedirectResponse:
    """Start paying on the website. Refused (409 ``already-subscribed``) for an account that is open already."""
    return RedirectResponse(url=await billing.start_checkout(db, uuid.UUID(current_user.id), country))


@router.post("/checkout/finish", response_model=FinishCheckoutResponse, dependencies=[Depends(one_at_a_time)])
async def finish_checkout(
    payload: FinishCheckoutRequest,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> FinishCheckoutResponse:
    """Open the account at once when the browser comes back from Stripe, without waiting for the webhook."""
    finished = await billing.finish_checkout(db, payload.session_id, uuid.UUID(current_user.id))
    return FinishCheckoutResponse(finished=finished)


@router.post("/portal", response_model=RedirectResponse)
async def portal(
    db: AsyncSession = Depends(get_db), current_user: UserResponse = Depends(get_current_user)
) -> RedirectResponse:
    """Stripe's page for cancelling, changing the card and seeing invoices."""
    return RedirectResponse(url=await billing.open_portal(db, uuid.UUID(current_user.id)))


@router.post("/withdraw", status_code=204, dependencies=[Depends(one_at_a_time)])
async def withdraw(
    db: AsyncSession = Depends(get_db), current_user: UserResponse = Depends(get_current_user)
) -> None:
    """End a website subscription at once with the last payment back (EU and UK, 14 days)."""
    await billing.withdraw(db, uuid.UUID(current_user.id))


@router.post("/refresh", status_code=204, dependencies=[Depends(one_at_a_time)])
async def refresh(
    db: AsyncSession = Depends(get_db), current_user: UserResponse = Depends(get_current_user)
) -> None:
    """Read the account from RevenueCat now. The iPhone app calls this after a purchase or a restore."""
    if not billing.billing_open():
        raise BillingClosed()
    await billing.refresh(db, uuid.UUID(current_user.id))


# --- Webhooks ---------------------------------------------------------------------
# 200 only once everything is saved: any other answer makes the sender try again.


def _event(body: bytes) -> dict[str, Any]:
    try:
        event = json.loads(body)
    except ValueError as exc:
        raise BadRequestError("Not JSON") from exc
    if not isinstance(event, dict):
        raise BadRequestError("Not an event")
    return event


@router.post("/webhooks/stripe", include_in_schema=False)
async def stripe_webhook(request: Request, db: AsyncSession = Depends(get_db)) -> dict[str, bool]:
    """A finished checkout. Every app's checkouts arrive here, and the other apps' are ignored."""
    if not billing.billing_open():
        raise BillingClosed()
    body = await request.body()
    if not stripe.webhook_is_genuine(body, request.headers.get("Stripe-Signature", "")):
        raise BadRequestError("Bad signature")
    event = _event(body)
    if event.get("type") == "checkout.session.completed":
        checkout = event["data"]["object"]
        if (checkout.get("metadata") or {}).get("app") == stripe.APP:
            await billing.finish_checkout(db, checkout["id"])
    return {"ok": True}


@router.post("/webhooks/revenuecat", include_in_schema=False)
async def revenuecat_webhook(request: Request, db: AsyncSession = Depends(get_db)) -> dict[str, bool]:
    """Something changed about a customer. What changed is read from RevenueCat, not from the event."""
    if not billing.billing_open():
        raise BillingClosed()
    body = await request.body()
    genuine = revenuecat.webhook_is_genuine(
        body, request.headers.get("Authorization", ""), request.headers.get("X-RevenueCat-Webhook-Signature", "")
    )
    if not genuine:
        raise BadRequestError("Bad signature")
    event = _event(body).get("event") or {}
    done = await billing.apply_event(db, event)
    logger.info(
        "RevenueCat event applied",
        extra={"event": "billing.revenuecat.event", "kind": event.get("type"), "accounts": done},
    )
    return {"ok": True}
