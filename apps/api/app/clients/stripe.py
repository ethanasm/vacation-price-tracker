"""Stripe, as far as selling one subscription needs it: customers, checkout, the portal and cancelling.

One Stripe account sells four apps, so everything made here carries ``app`` and
``app_user_id`` (the account id, never an email) in its metadata.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from typing import Any

import httpx

from app.clients.signed_webhook import timestamped_signature_ok
from app.core.config import settings
from app.core.errors import BillingUnavailable

logger = logging.getLogger(__name__)

API = "https://api.stripe.com/v1"
#: Pinned, and the same in all four apps. Managed Payments and branding_settings need 2025-09-30.clover
#: or later, and the billing page's browser_binding needs this one.
API_VERSION = "2026-12-16.endive"
APP = "vpt"
TIMEOUT_SECONDS = 15.0
SESSIONS = "checkout/sessions"
#: Only these open the app.
RUNNING = ("trialing", "active")
#: Running once, and waiting for a payment, which Stripe may still take.
UNPAID = ("past_due", "unpaid", "paused")
#: Nothing more can happen to these.
OVER = ("canceled", "incomplete_expired")
#: Bought without a trial, and the first payment didn't go through.
NEVER_PAID = ("incomplete", "incomplete_expired")
#: Kinds of invoice payment that a refund can name.
REFUNDABLE = ("payment_intent", "charge")
#: What Stripe's billing page offers. No invoice list: paying an overdue bill from
#: there leaves the failed card on the plan, so the next renewal fails too.
#: Paying on the plan's page changes the card.
#: No lock to one browser either: someone who adds Cash App on a phone and comes back in
#: another browser is stuck on a spinner. So whoever has a link can open it: never email or log one.
PORTAL_FEATURES = {
    "subscription_cancel": {"enabled": True, "mode": "at_period_end"},
    "payment_method_update": {"enabled": True},
    "invoice_history": {"enabled": False},
    "browser_binding": {"enabled": False},
}


class StripeRefused(BillingUnavailable):
    """Stripe answered, and said no."""

    def __init__(self, status: int, code: str, param: str) -> None:
        super().__init__()
        self.status = status
        self.code = code
        self.param = param


def _flat(value: Any, key: str = "") -> Iterator[tuple[str, str]]:
    """Stripe's form encoding: ``{"a": {"b": [1]}}`` is ``a[b][0]=1``."""
    if isinstance(value, dict | list):
        items = value.items() if isinstance(value, dict) else enumerate(value)
        for name, item in items:
            yield from _flat(item, f"{key}[{name}]" if key else str(name))
    else:
        yield key, str(value).lower() if isinstance(value, bool) else str(value)


async def _call(method: str, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    form = dict(_flat(params or {}))
    sent = {"data": form} if method == "POST" else {"params": form}
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            response = await client.request(
                method,
                f"{API}/{path}",
                headers={"Authorization": f"Bearer {settings.stripe_secret_key}", "Stripe-Version": API_VERSION},
                **sent,
            )
        body = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("Stripe did not answer", exc_info=exc, extra={"event": "billing.stripe.unreachable"})
        raise BillingUnavailable() from exc
    if response.status_code >= 400:
        error = body.get("error") or {}
        refused = StripeRefused(
            response.status_code, error.get("code") or error.get("type") or "", error.get("param") or ""
        )
        # Not Stripe's message: it can quote what was sent.
        logger.warning(
            "Stripe refused a request",
            extra={
                "event": "billing.stripe.refused",
                "call": path.split("/")[0],
                "status": refused.status,
                "code": refused.code,
                "param": refused.param,
            },
        )
        raise refused
    return body


def webhook_is_genuine(body: bytes, signature: str) -> bool:
    return timestamped_signature_ok(body, signature, settings.stripe_webhook_secret)


async def prices(lookup_keys: tuple[str, ...]) -> list[dict[str, Any]]:
    """The prices with these lookup keys, in every currency. Their ids differ between the sandbox and live."""
    params = {"lookup_keys": list(lookup_keys), "expand": ["data.currency_options"]}
    return (await _call("GET", "prices", params))["data"]


async def create_customer(user_id: str, email: str | None) -> str:
    params: dict[str, Any] = {"metadata": {"app": APP, "app_user_id": user_id}}
    if email:
        params["email"] = email
    return (await _call("POST", "customers", params))["id"]


async def create_checkout(params: dict[str, Any]) -> dict[str, Any]:
    return await _call("POST", SESSIONS, params)


async def checkout_session(session_id: str) -> dict[str, Any]:
    return await _call("GET", f"{SESSIONS}/{session_id}")


async def checkouts_of(subscription_id: str) -> list[dict[str, Any]]:
    """The checkout a subscription was bought in."""
    return (await _call("GET", SESSIONS, {"subscription": subscription_id}))["data"]


async def expire_open_checkouts(customer: str) -> None:
    """Close payment pages still open in another tab, so that only one can be paid."""
    for session in (await _call("GET", SESSIONS, {"customer": customer, "status": "open"}))["data"]:
        try:
            await _call("POST", f"{SESSIONS}/{session['id']}/expire")
        except StripeRefused as exc:
            # Paid or expired a moment ago. Whoever asked looks at the subscriptions next.
            if exc.status != 400:
                raise


async def subscriptions(customer: str, *, ended: bool = False) -> list[dict[str, Any]]:
    """The customer's subscriptions that have not ended, or with ``ended`` all of them."""
    params = {"customer": customer, "limit": 100} | ({"status": "all"} if ended else {})
    return (await _call("GET", "subscriptions", params))["data"]


async def newest_payments(subscription_id: str) -> list[dict[str, Any]]:
    """What paid the subscription's newest paid invoice. Newer ones, still open or failing, are passed over.

    Empty before the first payment: a trial's invoice is for nothing.
    """
    params = {"subscription": subscription_id, "limit": 10, "expand": ["data.payments"]}
    for invoice in (await _call("GET", "invoices", params))["data"]:
        if invoice["amount_paid"] > 0:
            # Paid, yet by nothing listed: still told apart from "never paid".
            return [found["payment"] for found in invoice["payments"]["data"] if found["status"] == "paid"] or [{}]
    return []


async def last_payments(subscription_id: str) -> list[dict[str, str]]:
    """:func:`newest_payments`, as ``refund`` takes them.

    Raises:
        BillingUnavailable: money came in, by a way that can't be refunded here.
    """
    paid = await newest_payments(subscription_id)
    if any(payment.get("type") not in REFUNDABLE for payment in paid):
        logger.error("A payment can't be refunded here", extra={"event": "billing.refund.unknown_payment"})
        raise BillingUnavailable()
    return [{payment["type"]: payment[payment["type"]]} for payment in paid]


async def charge(charge_id: str) -> dict[str, Any]:
    return await _call("GET", f"charges/{charge_id}")


async def given_back(subscription_id: str) -> bool:
    """Whether the subscription's newest payment was refunded in full, or is disputed at the bank."""
    for payment in await newest_payments(subscription_id):
        if payment.get("charge"):
            charges = [await charge(payment["charge"])]
        elif payment.get("payment_intent"):
            charges = (await _call("GET", "charges", {"payment_intent": payment["payment_intent"]}))["data"]
        else:
            continue
        if any(found["refunded"] or found["disputed"] for found in charges):
            return True
    return False


async def refund(payment: dict[str, str]) -> None:
    """Give all of it back. Given back already is fine."""
    try:
        await _call("POST", "refunds", {**payment, "reason": "requested_by_customer"})
    except StripeRefused as exc:
        if exc.code != "charge_already_refunded":
            raise


async def cancel(subscription_id: str) -> None:
    """Cancel at once. Already cancelled is fine."""
    try:
        await _call("DELETE", f"subscriptions/{subscription_id}")
    except StripeRefused as exc:
        if exc.status != 404:
            raise


async def portal_url(customer: str, configuration: str, return_url: str) -> str:
    params = {"customer": customer, "configuration": configuration, "return_url": return_url}
    return (await _call("POST", "billing_portal/sessions", params))["url"]


async def _update_portal(configuration: dict[str, Any]) -> None:
    """Turn off what older settings still have on. The page opens either way."""
    has = configuration["features"]
    if not any((has.get(name) or {}).get("enabled") for name, wanted in PORTAL_FEATURES.items() if not wanted["enabled"]):
        return
    try:
        await _call("POST", f"billing_portal/configurations/{configuration['id']}", {"features": PORTAL_FEATURES})
    except BillingUnavailable:  # Logged by the call. The next visit tries again.
        return
    logger.info("Updated the billing page settings", extra={"event": "billing.portal.updated"})


async def portal_configuration(site: str) -> str:
    """This app's own billing page settings, made the first time they are needed."""
    found = await _call("GET", "billing_portal/configurations", {"active": True, "limit": 100})
    for configuration in found["data"]:
        if (configuration.get("metadata") or {}).get("app") == APP:
            await _update_portal(configuration)
            return configuration["id"]
    made = await _call(
        "POST",
        "billing_portal/configurations",
        {
            "metadata": {"app": APP},
            "business_profile": {"privacy_policy_url": f"{site}/privacy", "terms_of_service_url": f"{site}/terms"},
            "features": PORTAL_FEATURES,
        },
    )
    return made["id"]
