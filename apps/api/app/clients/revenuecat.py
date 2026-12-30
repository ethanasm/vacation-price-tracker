"""RevenueCat, which joins Apple's purchases and Stripe's under one customer id: the account id."""

from __future__ import annotations

import hmac
import logging
from typing import Any

import httpx

from app.clients.signed_webhook import timestamped_signature_ok
from app.core.config import settings
from app.core.errors import BillingUnavailable

logger = logging.getLogger(__name__)

API = "https://api.revenuecat.com/v1"
TIMEOUT_SECONDS = 15.0
#: It works on one request about a purchase at a time, and turns the second away.
BUSY = (409, 429)


class RevenueCatRefused(BillingUnavailable):
    """RevenueCat answered, and said no. Asking the same again won't help."""


class RevenueCatBusy(BillingUnavailable):
    """RevenueCat is still working on the same purchase, or was asked too often. A moment later it answers."""

    def __init__(self, retry_after: float = 0) -> None:
        super().__init__()
        self.retry_after = retry_after


def _error_code(response: httpx.Response) -> int | None:
    """RevenueCat's own number for what went wrong. Not its message, which can quote what was sent."""
    try:
        code = response.json()["code"]
    except (ValueError, KeyError, TypeError):
        return None
    return code if isinstance(code, int) else None


def _retry_after(response: httpx.Response) -> float:
    value = response.headers.get("Retry-After", "")
    return float(value) if value.isdecimal() else 0


async def _call(
    method: str, path: str, *, key: str, accept: tuple[int, ...] = (200, 201), headers: dict[str, str] | None = None,
    json: dict[str, Any] | None = None, timeout: float = TIMEOUT_SECONDS,
) -> httpx.Response:  # fmt: skip
    sent = {"Authorization": f"Bearer {key}", **(headers or {})}
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.request(method, f"{API}/{path}", headers=sent, json=json)
    except httpx.HTTPError as exc:
        logger.warning("RevenueCat did not answer", exc_info=exc, extra={"event": "billing.revenuecat.unreachable"})
        raise BillingUnavailable() from exc
    if response.status_code not in accept:
        status, code = response.status_code, _error_code(response)
        logger.warning(
            "RevenueCat refused a request (%s, code %s)",
            status,
            code,
            extra={"event": "billing.revenuecat.refused", "call": path.split("/")[0], "status": status, "code": code},
        )
        if status == 400:
            raise RevenueCatRefused()
        if status in BUSY:
            raise RevenueCatBusy(_retry_after(response))
        raise BillingUnavailable()
    return response


async def subscriptions(user_id: str) -> dict[str, dict[str, Any]]:
    """Everything the customer ever subscribed to, by the store's product id."""
    response = await _call("GET", f"subscribers/{user_id}", key=settings.revenuecat_secret_key)
    try:
        return response.json()["subscriber"]["subscriptions"]
    except (ValueError, KeyError, TypeError) as exc:
        raise BillingUnavailable() from exc


async def record_stripe_purchase(user_id: str, subscription_id: str, *, timeout: float) -> None:
    """Tell RevenueCat about a web purchase. It ignores the ones nobody reports, which keeps the four apps apart."""
    await _call(
        "POST",
        "receipts",
        key=settings.revenuecat_stripe_public_key,
        headers={"X-Platform": "stripe"},
        json={"app_user_id": user_id, "fetch_token": subscription_id},
        timeout=timeout,
    )


async def delete_customer(user_id: str) -> None:
    await _call("DELETE", f"subscribers/{user_id}", key=settings.revenuecat_secret_key, accept=(200, 404))


def webhook_is_genuine(body: bytes, authorization: str, signature: str) -> bool:
    expected = settings.revenuecat_webhook_auth
    authorized = bool(expected) and hmac.compare_digest(authorization.encode(), expected.encode())
    return authorized and timestamped_signature_ok(body, signature, settings.revenuecat_webhook_signing_secret)
