"""Paying for the app: Stripe on the website, Apple in the iPhone app, and RevenueCat between them.

RevenueCat's record of a customer is the only truth about who has paid. A
purchase, a webhook and the regular recheck all end in :func:`refresh`, which
reads that record and overwrites ours, so running any of them twice, late or out
of order changes nothing. Off unless ``BILLING_MODE`` is set and the
``subscriptions`` flag is on. The plan all four apps follow is in the brain
repo: ``projects/release/plans/2026-12-30-stripe-standard.md``.
"""

from __future__ import annotations

import logging
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients import revenuecat, stripe
from app.clients.email import EmailError, ResendClient
from app.core import plans
from app.core.config import settings
from app.core.errors import (
    AlreadySubscribed,
    BillingClosed,
    BillingUnavailable,
    ConflictError,
    NoSubscriptionToManage,
    NotFoundError,
    NothingToWithdraw,
    NotSoldHere,
)
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.models.subscription import Subscription
from app.models.user import User
from app.services.accounts import as_utc, load_account, remember_trial, used_trial
from app.services.email_render import render_withdrawal

logger = logging.getLogger(__name__)

STORES = ("app_store", "stripe")
#: How long a record may go unread, and how long after its end one is still asked about.
RECHECK_AFTER = timedelta(hours=20)
RECHECK_UNTIL = timedelta(days=2)
#: A payment page closes after a day. A subscription that began later than this after it wasn't bought there.
CHECKOUT_LASTS = timedelta(days=2)
#: Apple's "Hide My Email" addresses only deliver mail from senders registered with Apple.
PRIVATE_EMAIL = "@privaterelay.appleid.com"


def billing_open() -> bool:
    return settings.billing_mode != "off"


#: When the missing header was last logged, so it is said once an hour.
_missing_country_said = float("-inf")


def sold_in(country: str | None) -> bool:
    """Whether someone in ``country`` can start paying on the website."""
    global _missing_country_said
    if country is None and settings.billing_mode == "live" and time.monotonic() >= _missing_country_said + 3600:
        _missing_country_said = time.monotonic()
        logger.warning("Cloudflare sends no country, so nobody can subscribe", extra={"event": "billing.country.missing"})
    return plans.sold_in(country, live=settings.billing_mode == "live")


def _require_sold_in(country: str | None) -> None:
    if not sold_in(country):
        raise NotSoldHere()


async def _require_open(session: AsyncSession) -> None:
    if not billing_open() or not await is_feature_enabled(session, FeatureFlags.SUBSCRIPTIONS):
        raise BillingClosed()


async def _locked_user(session: AsyncSession, user_id: uuid.UUID) -> User | None:
    """The user, with other billing work for the same account waiting until the commit."""
    query = select(User).where(User.id == user_id).with_for_update(key_share=True)
    return (await session.execute(query.execution_options(populate_existing=True))).scalar_one_or_none()


# --- What RevenueCat says ---------------------------------------------------------


def _when(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value else None


async def _our_products(reported: dict[str, dict[str, Any]]) -> set[str]:
    """This app's product ids among the reported ones.

    Stripe makes up its own ids, so it is asked for them. RevenueCat names a
    purchase by its product or its price, depending on how the project is set up.
    """
    ours = set(plans.PRODUCT_IDS)
    if any(details.get("store") == "stripe" for details in reported.values()):
        for price in await stripe.prices(plans.PRODUCT_IDS):
            ours |= {price["product"], price["id"]}
    return ours


def _withdrawal_ends(start: datetime) -> datetime:
    """The end of the 14 days. The day of ``start`` doesn't count, and the last one counts whole.

    One day more than that in UTC, so it is over everywhere in the EU. The apps show the UTC date.
    """
    last_day = start.astimezone(UTC) + timedelta(days=plans.WITHDRAWAL_DAYS + 1)
    return last_day.replace(hour=23, minute=59, second=59, microsecond=0)


def _apply(row: Subscription, details: dict[str, Any], *, now: datetime) -> None:
    """Overwrite ``row`` with what RevenueCat reports."""
    expires = datetime.fromisoformat(details["expires_date"])
    failing = _when(details.get("billing_issues_detected_at"))
    refunded = _when(details.get("refunded_at"))
    row.will_renew = refunded is None and not details.get("unsubscribe_detected_at")
    row.grace_until = None
    if failing is not None and row.is_trial:
        # The first charge after the trial failed, or the card did before it. The trial's own end
        # stands: every promised day, and none after it on a bad card.
        expires = as_utc(row.expires_at)
    else:
        on_trial = details.get("period_type") == "trial"
        if row.is_trial and not on_trial and row.store == "stripe":
            # The first payment after the trial just came in, so 14 new days to withdraw start.
            row.withdraw_until = _withdrawal_ends(datetime.fromisoformat(details["purchase_date"]))
        row.is_trial = on_trial
        row.period_started_at = datetime.fromisoformat(details["purchase_date"])
        if failing is not None:
            last_day = failing + timedelta(days=plans.GRACE_DAYS)
            # Apple names the day. For Stripe, RevenueCat moves the expiry instead, by as long as Stripe retries.
            row.grace_until = _when(details.get("grace_period_expires_date")) or min(expires, last_day)
            expires = min(expires, row.grace_until)
    if refunded is not None:
        row.grace_until = None
        expires = min(expires, refunded)
    row.expires_at = expires
    # Over, yet neither cancelled nor failing: the renewal hasn't reached RevenueCat, so it stays
    # unconfirmed (accounts.paid_until) and is asked about again soon.
    awaiting = expires <= now and row.will_renew and failing is None
    row.updated_at = expires - timedelta(seconds=1) if awaiting else now


def _newest(reported: dict[str, dict[str, Any]], ours: set[str]) -> dict[tuple[str, bool], tuple[str, dict[str, Any]]]:
    """This app's purchases by (store, sandbox). Of two products in one store, the one that lasts longer."""
    found = [
        (product_id, details)
        for product_id, details in reported.items()
        if product_id in ours
        and details.get("store") in STORES
        and details.get("purchase_date")
        and details.get("expires_date")
    ]
    found.sort(key=lambda item: datetime.fromisoformat(item[1]["expires_date"]))
    return {(details["store"], bool(details.get("is_sandbox"))): (name, details) for name, details in found}


def _first_row(user_id: uuid.UUID, store: str, sandbox: bool, details: dict[str, Any]) -> Subscription:
    started = datetime.fromisoformat(details["purchase_date"])
    expires = datetime.fromisoformat(details["expires_date"])
    is_trial = details.get("period_type") == "trial"
    if is_trial and details.get("billing_issues_detected_at"):
        # Stripe's retries have moved this day past the trial's end already.
        expires = min(expires, started + timedelta(days=plans.TRIAL_DAYS))
    return Subscription(
        user_id=user_id,
        store=store,
        sandbox=sandbox,
        product_id="",
        period_started_at=started,
        expires_at=expires,
        is_trial=is_trial,
    )


def _end(row: Subscription, now: datetime) -> None:
    row.withdraw_until = None
    row.expires_at = min(as_utc(row.expires_at), now)
    row.grace_until = None
    row.will_renew = False


async def refresh(
    session: AsyncSession, user_id: uuid.UUID, *, event_at: datetime | None = None, moved_away: bool = False
) -> bool:
    """Read the account from RevenueCat, save it, and commit. False for an account that is gone.

    A purchase missing from the answer has not ended: RevenueCat lists them by
    product id, so one can hide another, and its row runs to its own end. Only
    after a transfer (``moved_away``) does a missing App Store purchase mean
    that another account has it now.

    Raises:
        BillingUnavailable: RevenueCat or Stripe could not be asked. Nothing is changed.
    """
    # Locked before reading, so that the newest answer is the one saved last.
    user = await _locked_user(session, user_id)
    if user is None:
        await session.rollback()
        return False
    reported = await revenuecat.subscriptions(str(user_id))
    listed = _newest(reported, await _our_products(reported))
    stored = await session.execute(select(Subscription).where(Subscription.user_id == user_id))
    rows = {(row.store, row.sandbox): row for row in stored.scalars()}
    now = datetime.now(UTC)
    for key, (product_id, details) in listed.items():
        if key not in rows:
            rows[key] = _first_row(user_id, *key, details)
            session.add(rows[key])
        rows[key].product_id = product_id
        _apply(rows[key], details, now=now)
        # Whoever has subscribed once pays from the first day the next time.
        first = _when(details.get("original_purchase_date")) or rows[key].period_started_at
        await remember_trial(session, user, first)
    for key in rows.keys() - listed.keys():
        rows[key].updated_at = now
        if moved_away and rows[key].store == "app_store":
            _end(rows[key], now)
    if event_at is not None:
        for row in rows.values():
            row.last_event_at = max(event_at, as_utc(row.last_event_at)) if row.last_event_at else event_at
    customer = user.stripe_customer_id
    await session.commit()
    for (store, _), (_, details) in listed.items():
        refunded_at = _when(details.get("refunded_at"))
        if customer and store == "stripe" and refunded_at is not None:
            await _cancel_refunded(customer, refunded_at, user_id)
    return True


async def _cancel_refunded(customer: str, refunded_at: datetime, user_id: uuid.UUID) -> None:
    """A refund doesn't stop the next charge, so the subscription goes too. One bought since stays."""
    for subscription in await stripe.subscriptions(customer):
        if subscription["created"] <= refunded_at.timestamp():
            await stripe.cancel(subscription["id"])
            logger.info(
                "Cancelled a refunded subscription", extra={"event": "billing.refund.cancelled", "user_id": str(user_id)}
            )


# --- Buying on the website --------------------------------------------------------


async def start_checkout(session: AsyncSession, user_id: uuid.UUID, country: str | None = None) -> str:
    """The address of Stripe's payment page for this account, in the money of ``country``.

    Raises:
        BillingClosed: nobody can pay yet.
        AlreadySubscribed: the account is open already, through either store.
        NotSoldHere: the website doesn't sell in ``country``.
        BillingUnavailable: Stripe or RevenueCat could not be asked.
    """
    await _require_open(session)
    if (await load_account(session, user_id)).may_check:
        raise AlreadySubscribed()
    user = await _locked_user(session, user_id)
    if user is None:
        raise NotFoundError("User not found")
    if user.stripe_customer_id:
        customer = user.stripe_customer_id
        try:
            await stripe.expire_open_checkouts(customer)
            existing = await stripe.subscriptions(customer)
        except stripe.StripeRefused as exc:
            if exc.code != "resource_missing":
                raise
            # Deleted in Stripe, by a request to erase personal data.
            user.stripe_customer_id = None
        else:
            if await _found_paid(session, user, existing, country):
                raise AlreadySubscribed()
            user = await _locked_user(session, user_id)
            if user is None:
                raise NotFoundError("User not found")
    # Only now, so that someone who paid already gets in from anywhere.
    _require_sold_in(country)
    if not user.stripe_customer_id:
        email = None if user.email.lower().endswith(PRIVATE_EMAIL) else user.email
        user.stripe_customer_id = await stripe.create_customer(str(user_id), email)
    trial = await used_trial(session, user) is None
    checkout = await stripe.create_checkout(await _checkout_params(user, plans.currency_for(country), trial=trial))
    await session.commit()
    logger.info(
        "Checkout started", extra={"event": "billing.checkout.started", "user_id": str(user_id), "trial": trial}
    )
    return checkout["url"]


async def _found_paid(
    session: AsyncSession, user: User, existing: list[dict[str, Any]], country: str | None
) -> bool:
    """Whether the customer turns out to have a good subscription.

    Ones whose payment failed are cancelled, unless the website wouldn't sell a new one.
    """
    user_id = user.id
    running = [found["id"] for found in existing if found["status"] in stripe.RUNNING]
    if running:
        # Paid, but the news never reached us.
        for subscription_id in running:
            await revenuecat.record_stripe_purchase(str(user_id), subscription_id)
        await refresh(session, user_id)
        if (await load_account(session, user_id)).may_check:
            return True
        logger.error(
            "A running Stripe subscription does not open its account",
            extra={"event": "billing.checkout.unmatched", "user_id": str(user_id)},
        )
        raise ConflictError("You already have a subscription that isn't working. Please write to support before paying again.")
    _require_sold_in(country)
    for found in existing:
        if found["status"] in stripe.UNPAID:
            await stripe.cancel(found["id"])
    return False


def _site() -> str:
    """This server's public address."""
    return settings.frontend_url.rstrip("/")


def _sells(price: dict[str, Any], currency: plans.Currency) -> bool:
    """Whether Stripe charges exactly what our page shows, with the tax inside it where ours says so."""
    option = price if price.get("currency") == currency else (price.get("currency_options") or {}).get(currency) or {}
    tax = "exclusive" if currency == "usd" else "inclusive"
    right_price = option.get("unit_amount") == round(plans.PRICES[currency] * 100)
    return bool(price.get("active")) and right_price and option.get("tax_behavior") == tax


async def _checkout_params(user: User, currency: plans.Currency, *, trial: bool) -> dict[str, Any]:
    price = next((p for p in await stripe.prices(plans.PRODUCT_IDS[:1]) if _sells(p, currency)), None)
    if price is None:
        logger.error(
            "Stripe doesn't sell at the price we show",
            extra={"event": "billing.checkout.no_price", "currency": currency},
        )
        raise BillingUnavailable()
    site = _site()
    # Servers that share Stripe's sandbox hear about each other's checkouts, hence the address.
    labels = {"app": stripe.APP, "server": site, "app_user_id": str(user.id)}
    subscription: dict[str, Any] = {"metadata": labels}
    if trial:
        subscription["trial_period_days"] = plans.TRIAL_DAYS
    # Managed Payments refuses automatic_tax, payment_method_types, adaptive_pricing,
    # tax_id_collection and invoice_creation: it does all of that itself.
    return {
        "mode": "subscription",
        "managed_payments": {"enabled": True},
        "line_items": [{"price": price["id"], "quantity": 1}],
        # Left out, Stripe would turn the dollars into the visitor's money and add tax on top.
        **({} if currency == "usd" else {"currency": currency}),
        "customer": user.stripe_customer_id,
        "client_reference_id": str(user.id),
        "subscription_data": subscription,
        "payment_method_collection": "always",
        "metadata": labels,
        "branding_settings": {
            "display_name": settings.project_name,
            "icon": {"type": "url", "url": f"{site}/icon.png"},
        },
        "success_url": f"{site}/trips/subscribed?session_id={{CHECKOUT_SESSION_ID}}",
        "cancel_url": f"{site}/trips",
    }


async def finish_checkout(session: AsyncSession, session_id: str, user_id: uuid.UUID | None = None) -> bool:
    """Open the account a finished checkout paid for. False while it isn't finished, or isn't ours.

    The page people return to and Stripe's webhook both call this. The page
    gives the signed-in ``user_id``, which has to be the one that paid.

    Raises:
        BillingUnavailable: the purchase isn't in RevenueCat's answer yet, so it has to be tried again.
    """
    if not billing_open():
        raise BillingClosed()
    checkout = await stripe.checkout_session(session_id)
    labels = checkout.get("metadata") or {}
    if labels.get("app") != stripe.APP or labels.get("server") != _site():
        return False
    if user_id is not None and labels.get("app_user_id") != str(user_id):
        return False
    if checkout.get("status") != "complete" or not checkout.get("subscription"):
        return False
    paid_by = uuid.UUID(labels["app_user_id"])
    found = await session.get(User, paid_by) is not None
    if found:
        await revenuecat.record_stripe_purchase(str(paid_by), checkout["subscription"])
        found = await refresh(session, paid_by)
    if not found:
        # Paid while the account was being deleted. Nobody could cancel it from the app any more.
        await stripe.cancel(checkout["subscription"])
        logger.error(
            "A checkout was paid for an account that is gone",
            extra={"event": "billing.checkout.no_account", "user_id": str(paid_by)},
        )
        return False
    if not await _has_purchase(session, paid_by, since=datetime.fromtimestamp(checkout["created"], UTC)):
        logger.error(
            "RevenueCat doesn't list a finished checkout",
            extra={"event": "billing.checkout.unlisted", "user_id": str(paid_by)},
        )
        raise BillingUnavailable()
    await _remember_sale(session, paid_by, checkout)
    logger.info("Checkout finished", extra={"event": "billing.checkout.finished", "user_id": str(paid_by)})
    return True


async def _remember_sale(session: AsyncSession, user_id: uuid.UUID, checkout: dict[str, Any]) -> None:
    """Keep what only the checkout says: the currency and the country. The first 14 days start too."""
    row = await _web_row(session, user_id)
    if row is None or not row.will_renew or as_utc(row.expires_at) <= datetime.now(UTC):
        return
    started = as_utc(row.period_started_at)
    if abs(started - datetime.fromtimestamp(checkout["created"], UTC)) > CHECKOUT_LASTS:
        # An old success page or a repeated event: another purchase, or this one's later months.
        return
    currency = checkout.get("currency")
    row.currency = currency if currency in plans.PRICES else None
    row.country = ((checkout.get("customer_details") or {}).get("address") or {}).get("country")
    row.withdraw_until = _withdrawal_ends(started)
    address = row.country
    await session.commit()
    if address and not sold_in(address):
        # Behind a VPN, or with an address abroad. The sale stands, and somebody has to look at it.
        logger.error(
            "Sold to an address where the website doesn't sell",
            extra={"event": "billing.checkout.not_sold_here", "user_id": str(user_id), "country": address},
        )


async def _web_row(session: AsyncSession, user_id: uuid.UUID) -> Subscription | None:
    """The account's newest website subscription."""
    found = await session.execute(
        select(Subscription)
        .where(Subscription.user_id == user_id, Subscription.store == "stripe")
        .order_by(Subscription.expires_at.desc())
        .limit(1)
    )
    return found.scalar_one_or_none()


async def _has_purchase(session: AsyncSession, user_id: uuid.UUID, *, since: datetime) -> bool:
    """Whether a website subscription that ran at ``since`` or later is saved. It may have ended by now."""
    found = await session.execute(
        select(Subscription.store)
        .where(Subscription.user_id == user_id, Subscription.store == "stripe", Subscription.expires_at >= since)
        .limit(1)
    )
    return found.first() is not None


async def open_portal(session: AsyncSession, user_id: uuid.UUID) -> str:
    """The address of Stripe's page for cancelling, changing the card and seeing invoices."""
    if not billing_open():
        raise BillingClosed()
    user = await session.get(User, user_id)
    if user is None or not user.stripe_customer_id:
        raise NoSubscriptionToManage()
    site = _site()
    configuration = await stripe.portal_configuration(site)
    return await stripe.portal_url(user.stripe_customer_id, configuration, f"{site}/trips/settings")


# --- The 14 days to withdraw, in the EU and the UK ---------------------------------


def can_withdraw_until(row: Subscription, now: datetime) -> datetime | None:
    """Until when this subscription can be withdrawn from, or None. Apple handles its own."""
    if row.store != "stripe" or row.withdraw_until is None or as_utc(row.withdraw_until) <= now:
        return None
    # By billing address, or by the page they bought from: euros and pounds come with the promise.
    europe = {plans.currency_for(row.country), row.currency} & {"eur", "gbp"}
    return as_utc(row.withdraw_until) if europe else None


async def withdraw(session: AsyncSession, user_id: uuid.UUID) -> None:
    """End the website subscription now, give the last payment back, and confirm it by email.

    The money goes back first, so nobody is left cancelled and unpaid. Stripe
    refunds nothing twice, and a try that failed after the cancellation finds the
    ended subscription again.

    Raises:
        NothingToWithdraw: the 14 days are over, or never applied.
        BillingUnavailable: Stripe could not be asked. Pressing again is safe.
    """
    if not billing_open():
        raise BillingClosed()
    user = await _locked_user(session, user_id)
    row = await _web_row(session, user_id)
    now = datetime.now(UTC)
    if user is None or not user.stripe_customer_id or row is None or can_withdraw_until(row, now) is None:
        raise NothingToWithdraw()
    everything = await stripe.subscriptions(user.stripe_customer_id, ended=True)
    running = [found for found in everything if found["status"] not in stripe.OVER]
    mine = running or sorted(everything, key=lambda found: found["created"])[-1:]
    if not mine:
        raise BillingUnavailable()
    refunded = False
    for subscription in mine:
        for payment in await stripe.last_payments(subscription["id"]):
            await stripe.refund(payment)
            refunded = True
        if subscription["status"] not in stripe.OVER:
            await stripe.cancel(subscription["id"])
    _end(row, now)
    # Read, as far as the recheck goes: RevenueCat may not know yet, and would open the account again.
    row.updated_at = now
    email = user.email
    await session.commit()
    logger.info(
        "Withdrew from a subscription",
        extra={"event": "billing.withdrawn", "user_id": str(user_id), "refunded": refunded},
    )
    try:
        # Makes RevenueCat look at Stripe again.
        await revenuecat.record_stripe_purchase(str(user_id), mine[0]["id"])
    except BillingUnavailable:
        logger.warning(
            "RevenueCat wasn't told about a withdrawal",
            extra={"event": "billing.withdrawn.not_told", "user_id": str(user_id)},
        )
    try:
        await ResendClient().send(
            to=email,
            subject="You withdrew from your Price Tracker subscription",
            html=render_withdrawal(at=now, refunded=refunded, site=_site()),
            idempotency_key=f"withdrawal-{mine[0]['id']}",
        )
    except EmailError as exc:
        # The law asks for this email, so somebody has to send it by hand.
        logger.error(
            "A withdrawal was not confirmed by email",
            exc_info=exc,
            extra={"event": "billing.withdrawn.no_email", "user_id": str(user_id)},
        )


# --- Staying right without being told ---------------------------------------------


async def apply_event(session: AsyncSession, event: dict[str, Any]) -> int:
    """Refresh the accounts a RevenueCat event names, and say how many. Its anonymous ids match none.

    What the event says happened is not used: events repeat and arrive out of order.
    """
    sent_ms = event.get("event_timestamp_ms")
    event_at = datetime.fromtimestamp(sent_ms / 1000, UTC) if isinstance(sent_ms, int | float) else None
    left = {str(value) for value in event.get("transferred_from") or []}
    others = {str(value) for value in [event.get("app_user_id"), *(event.get("transferred_to") or [])] if value}
    done = 0
    for value in left | others:
        try:
            user_id = uuid.UUID(value)
        except ValueError:
            continue
        done += await refresh(session, user_id, event_at=event_at, moved_away=value in left)
    return done


async def accounts_to_recheck(session: AsyncSession) -> list[uuid.UUID]:
    """Accounts with a subscription that just ended or has not been read for most of a day."""
    if not billing_open():
        return []
    now = datetime.now(UTC)
    ended_unread = (Subscription.expires_at <= now) & (Subscription.updated_at < Subscription.expires_at)
    rows = await session.execute(
        select(Subscription.user_id)
        .where(
            (Subscription.expires_at > now - RECHECK_UNTIL) | (Subscription.grace_until > now),
            ended_unread | (Subscription.updated_at < now - RECHECK_AFTER),
        )
        .distinct()
    )
    return list(rows.scalars())


async def close_account(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Stop the website subscription and forget the customer, before the account is deleted.

    Only Apple can cancel a subscription bought there, so the app says that first.
    The account stays locked until the caller commits, so no checkout can start
    or finish between the cancelling and the deleting.

    Raises:
        BillingUnavailable: it may still be running, so the account must stay.
    """
    user = await _locked_user(session, user_id)
    bought = await session.execute(select(Subscription.store).where(Subscription.user_id == user_id).limit(1))
    if user is None or (not user.stripe_customer_id and bought.first() is None):
        return
    if not billing_open():
        logger.error(
            "An account that has paid is being deleted while billing is off",
            extra={"event": "billing.close.closed", "user_id": str(user_id)},
        )
        if user.stripe_customer_id:
            raise BillingUnavailable()
        return
    if user.stripe_customer_id:
        try:
            await stripe.expire_open_checkouts(user.stripe_customer_id)
            for subscription in await stripe.subscriptions(user.stripe_customer_id):
                await stripe.cancel(subscription["id"])
        except stripe.StripeRefused as exc:
            if exc.code != "resource_missing":
                raise
    await revenuecat.delete_customer(str(user_id))
