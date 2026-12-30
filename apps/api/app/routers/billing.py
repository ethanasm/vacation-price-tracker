"""Paying: checkout, the billing page, and what Stripe and RevenueCat tell us."""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients import revenuecat, stripe
from app.core.errors import BadRequestError, BillingClosed
from app.db.deps import get_db
from app.routers.auth import UserResponse, get_current_user
from app.services import billing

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


@router.post("/checkout", response_model=RedirectResponse)
async def checkout(
    db: AsyncSession = Depends(get_db), current_user: UserResponse = Depends(get_current_user)
) -> RedirectResponse:
    """Start paying on the website. Refused (409 ``already-subscribed``) for an account that is open already."""
    return RedirectResponse(url=await billing.start_checkout(db, uuid.UUID(current_user.id)))


@router.post("/checkout/finish", response_model=FinishCheckoutResponse)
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


@router.post("/refresh", status_code=204)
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
