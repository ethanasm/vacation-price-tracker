"""Paying for the app: Stripe on the website, Apple in the iPhone app, and RevenueCat between them.

Who has paid is read from the store's own record: Stripe itself for the website,
because RevenueCat goes on calling a subscription healthy after its payment
failed, and RevenueCat for Apple. A purchase, a webhook and the regular recheck
all end in :func:`refresh`, which reads both and overwrites ours, so running any
of them twice, late or out of order changes nothing. A failed payment ends
access until it is paid. Off unless ``BILLING_MODE`` is set and the
``subscriptions`` flag is on. The plan all four apps follow is in the brain
repo: ``projects/release/plans/2026-12-30-stripe-standard.md``.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, and_, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients import revenuecat, stripe
from app.clients.email import EmailError, ResendClient
from app.core import plans
from app.core.config import settings
from app.core.errors import (
    AlreadySubscribed,
    BillingClosed,
    BillingUnavailable,
    NoSubscriptionToManage,
    NotFoundError,
    NothingToWithdraw,
    NotSoldHere,
    PaymentToFix,
)
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.models.subscription import Subscription
from app.models.user import User
from app.services import bundle
from app.services.accounts import as_utc, load_account, remember_trial, tester_accounts, used_trial
from app.services.email_render import render_withdrawal

logger = logging.getLogger(__name__)

#: How long a record may go unread, and how long after its end one is still asked about.
RECHECK_AFTER = timedelta(hours=20)
RECHECK_UNTIL = timedelta(days=2)
#: RevenueCat takes one report of a purchase at a time. How long to wait for the other to finish, in seconds,
#: how often to look whether our own other report is done, when to stop trying, and how long one may hold
#: back the next.
REPORT_WAITS = (1, 3)
REPORT_LOOK = 0.5
REPORT_LIMIT = 10.0
REPORT_HELD = timedelta(seconds=30)
#: After this, whoever failed to tell RevenueCat is not still trying.
UNTOLD_AFTER = timedelta(minutes=10)
#: Apple tries a failed renewal again for 60 days, then gives up.
APPLE_RETRIES = timedelta(days=60)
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


# --- What the stores say ----------------------------------------------------------


def _when(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value else None


def _stamp(value: int | None) -> datetime | None:
    return datetime.fromtimestamp(value, UTC) if value else None


def _withdrawal_ends(start: datetime) -> datetime:
    """The end of the 14 days. The day of ``start`` doesn't count, and the last one counts whole.

    One day more than that in UTC, so it is over everywhere in the EU. The apps show the UTC date.
    """
    last_day = start.astimezone(UTC) + timedelta(days=plans.WITHDRAWAL_DAYS + 1)
    return last_day.replace(hour=23, minute=59, second=59, microsecond=0)


def _read_now(row: Subscription, now: datetime) -> None:
    # Over, yet neither cancelled nor failing: the renewal hasn't been reported, so it stays
    # unconfirmed (accounts.paid_until) and is asked about again soon.
    expires = as_utc(row.expires_at)
    awaiting = expires <= now and row.will_renew and row.payment_failed_at is None
    row.updated_at = expires - timedelta(seconds=1) if awaiting else now


def _apply_apple(row: Subscription, details: dict[str, Any], *, now: datetime) -> None:
    """Overwrite ``row`` with what RevenueCat reports about a purchase from Apple.

    Its expiry is the end of the days that are paid for. A failed payment never moves it.
    """
    expires = datetime.fromisoformat(details["expires_date"])
    failing = _when(details.get("billing_issues_detected_at"))
    refunded = _when(details.get("refunded_at"))
    # After a failed first charge RevenueCat may stop calling the last period a trial.
    still_trial = failing is not None and row.is_trial and expires <= as_utc(row.expires_at)
    row.is_trial = still_trial or details.get("period_type") == "trial"
    row.period_started_at = datetime.fromisoformat(details["purchase_date"])
    row.expires_at = expires if refunded is None else min(expires, refunded)
    row.will_renew = refunded is None and not details.get("unsubscribe_detected_at")
    fixable = failing is not None and refunded is None and now < failing + APPLE_RETRIES
    row.payment_failed_at = failing if fixable else None
    if failing is not None and not fixable:
        row.will_renew = False
    _read_now(row, now)


def _apply_stripe(row: Subscription, found: dict[str, Any], *, now: datetime) -> None:
    """Overwrite ``row`` with a Stripe subscription."""
    item = found["items"]["data"][0]
    starts, ends = _stamp(item["current_period_start"]), _stamp(item["current_period_end"])
    trial_ends, stops = _stamp(found.get("trial_end")), _stamp(found.get("cancel_at"))
    if row.subscription_id != found["id"]:
        row.refunded_at = None
    if found.get("given_back"):
        row.refunded_at = row.refunded_at or now
    row.subscription_id = found["id"]
    over, failed = found["status"] in stripe.OVER, found["status"] in stripe.UNPAID
    if over:
        expires = _stamp(found.get("ended_at")) or as_utc(row.refunded_at or now)
    elif failed:
        # Stripe begins the next period before it is paid, so the paid days end where that one starts.
        expires = min(starts, now)
    else:
        expires = min(ends, stops) if stops else ends
    if as_utc(row.period_started_at) < _stamp(found["start_date"]) - timedelta(minutes=1):
        # Another subscription than the one saved, perhaps bought from another address.
        row.country = None
    row.product_id = item["price"]["id"]
    row.currency = found["currency"] if found["currency"] in plans.PRICES else None
    row.is_trial = trial_ends is not None and expires <= trial_ends
    row.period_started_at = starts
    row.expires_at = expires
    row.will_renew = not (over or stops or found.get("cancel_at_period_end"))
    row.payment_failed_at = (row.payment_failed_at or now) if failed else None
    if not over:
        # From subscribing, and once more from the first payment after a trial.
        paid_from = trial_ends if trial_ends is not None and starts >= trial_ends else _stamp(found["start_date"])
        row.withdraw_until = _withdrawal_ends(paid_from)
    _read_now(row, now)


def _from_apple(reported: dict[str, dict[str, Any]]) -> dict[bool, tuple[str, dict[str, Any]]]:
    """Purchases of this app from Apple, by whether they are test ones. Of two products, the one that lasts longer."""
    found = [
        (product_id, details)
        for product_id, details in reported.items()
        if product_id in plans.PRODUCT_IDS
        and details.get("store") == "app_store"
        and details.get("purchase_date")
        and details.get("expires_date")
    ]
    found.sort(key=lambda item: datetime.fromisoformat(item[1]["expires_date"]))
    return {bool(details.get("is_sandbox")): (name, details) for name, details in found}


async def _given_back(bought: list[dict[str, Any]], reported: dict[str, dict[str, Any]]) -> set[str]:
    """Those still alive in Stripe whose money was given back. Looked up only where that may have happened."""
    news = [
        datetime.fromisoformat(details["refunded_at"]).timestamp()
        for details in reported.values()
        if details.get("store") == "stripe" and details.get("refunded_at")
    ]
    found_refunded = set()
    for found in bought:
        # Of several, our row remembers only one refund. One bought since the news is not what was refunded.
        suspect = len(bought) > 1 or any(found["created"] <= at for at in news)
        if suspect and found["status"] not in stripe.OVER and await stripe.given_back(found["id"]):
            found_refunded.add(found["id"])
    return found_refunded


async def _from_stripe(
    customer: str, reported: dict[str, dict[str, Any]], refunded: set[str]
) -> tuple[dict[str, Any] | None, list[str]]:
    """The customer's subscription that counts, and the ``refunded`` ones Stripe still has to cancel.

    A running one counts most, else one that can still be paid, else the newest. A refund doesn't show
    on the subscription, so one that was given back is marked and counted as over, whatever Stripe says.
    RevenueCat's word that something was refunded only makes us look in Stripe.
    """
    try:
        everything = await stripe.subscriptions(customer, ended=True)
    except stripe.StripeRefused as exc:
        if exc.code != "resource_missing":
            raise
        # Erased in Stripe, which ends its subscriptions too.
        return None, []
    # One whose first payment never went through was not bought.
    bought = [found for found in everything if found["status"] not in stripe.NEVER_PAID]
    refunded = refunded | await _given_back(bought, reported)
    to_cancel = []
    for found in bought:
        if found["id"] not in refunded:
            continue
        found["given_back"] = True
        if found["status"] not in stripe.OVER:
            found["status"] = "canceled"
            to_cancel.append(found["id"])

    def rank(found: dict[str, Any]) -> tuple[bool, bool, int]:
        return found["status"] in stripe.RUNNING, found["status"] not in stripe.OVER, found["created"]

    return max(bought, key=rank, default=None), to_cancel


def _end(row: Subscription, now: datetime) -> None:
    row.withdraw_until = None
    row.expires_at = min(as_utc(row.expires_at), now)
    row.payment_failed_at = None
    row.will_renew = False


def _apply_missing(row: Subscription, *, now: datetime, moved_away: bool) -> None:
    row.updated_at = now
    transferred = moved_away and row.store == "app_store"
    # Gone from Stripe, so nothing is left to pay.
    nothing_to_pay = row.store == "stripe" and row.payment_failed_at is not None
    if transferred or nothing_to_pay:
        _end(row, now)
    elif row.payment_failed_at is not None and now >= as_utc(row.payment_failed_at) + APPLE_RETRIES:
        row.payment_failed_at = None
        row.will_renew = False


async def _cancel_refunded(user_id: uuid.UUID, subscription_ids: list[str]) -> bool:
    """A refund doesn't stop the next charge, so the subscription goes too. False while Stripe hasn't done it all."""
    try:
        for subscription_id in subscription_ids:
            await stripe.cancel(subscription_id)
            logger.info(
                "Cancelled a refunded subscription",
                extra={"event": "billing.refund.cancelled", "user_id": str(user_id)},
            )
    except BillingUnavailable:
        return False
    return True


async def _last_paid_by(subscription_id: str, charge: dict[str, Any]) -> bool:
    payments = await stripe.newest_payments(subscription_id)
    paid_by = {payment.get(kind) for payment in payments for kind in stripe.REFUNDABLE} - {None}
    return bool(paid_by & {charge["id"], charge.get("payment_intent")})


async def _refund(session: AsyncSession, user_id: uuid.UUID, charge_id: str) -> None:
    """End what this charge paid for, if all of it was given back and it was the newest payment.

    Access ends before Stripe cancels and without asking RevenueCat, so neither can keep it open.
    """
    user = await session.get(User, user_id)
    customer = user.stripe_customer_id if user else None
    charge = await stripe.charge(charge_id)
    paid: list[str] = []
    if customer and charge["refunded"]:
        try:
            everything = await stripe.subscriptions(customer, ended=True)
        except stripe.StripeRefused as exc:
            if exc.code != "resource_missing":
                raise
            await _end_erased(session, user_id)
            return
        paid = [found["id"] for found in everything if await _last_paid_by(found["id"], charge)]
    if not paid:
        # Part of the money, or an earlier month's. We always give all of the last payment back, so look at it.
        logger.warning(
            "A refund that ends nothing",
            extra={"event": "billing.refund.ignored", "user_id": str(user_id), "whole": charge["refunded"]},
        )
        return
    await _refresh_to_report(session, user_id, refunded=set(paid))
    for subscription_id in paid:
        await _report(session, user_id, subscription_id, patient=True)


async def _end_erased(session: AsyncSession, user_id: uuid.UUID) -> None:
    """End the website subscription of a refunded customer who was erased in Stripe, so nothing is left to read."""
    user = await _locked_user(session, user_id)
    included = await _including(session, user)
    row = await _web_row(session, user_id)
    if row is not None:
        now = datetime.now(UTC)
        _end(row, now)
        row.refunded_at = row.refunded_at or now
        row.updated_at = now
    await session.commit()
    await bundle.tell_ended(session, included)


async def _including(session: AsyncSession, user: User | None) -> dict[str, int]:
    """What Pinpoints may have been told about this account. Ask with the account locked, and before changing it."""
    return await bundle.including(session, user.google_email, user.apple_email) if user is not None else {}


def _website(user_id: uuid.UUID) -> ColumnElement[bool]:
    return and_(Subscription.user_id == user_id, Subscription.store == "stripe")


async def _update(session: AsyncSession, which: ColumnElement[bool], **values: Any) -> bool:
    """Change rows without reading them, and say whether there were any."""
    done = await session.execute(
        update(Subscription).where(which).values(**values), execution_options={"synchronize_session": False}
    )
    return done.rowcount > 0


async def _start_report(session: AsyncSession, user_id: uuid.UUID) -> datetime | None:
    """Take the turn to tell RevenueCat about the website subscription. None while somebody else has it.

    Either way the row says that there is something to tell. Commits, so that nobody waits holding a connection.
    """
    now = datetime.now(UTC)
    free = or_(Subscription.telling_until.is_(None), Subscription.telling_until < now)
    await _update(session, _website(user_id), untold_since=now)
    taken = await _update(session, and_(_website(user_id), free), telling_until=now + REPORT_HELD)
    await session.commit()
    return now if taken else None


async def _finish_report(session: AsyncSession, user_id: uuid.UUID, began: datetime, *, told: bool) -> None:
    """Give the turn back, unless it ran out and is somebody else's. News since ``began`` still has to be told."""
    if told:
        await _update(session, and_(_website(user_id), Subscription.untold_since <= began), untold_since=None)
    ours = Subscription.telling_until == began + REPORT_HELD
    await _update(session, and_(_website(user_id), ours), telling_until=None)
    await session.commit()


async def _report_once(
    session: AsyncSession, user_id: uuid.UUID, subscription_id: str, began: datetime, left: float
) -> float | None:
    """One report, in ``left`` seconds. None when it is done, else how long RevenueCat asks to wait."""
    told = False
    try:
        await revenuecat.record_stripe_purchase(str(user_id), subscription_id, timeout=left)
        told = True
    except revenuecat.RevenueCatRefused:
        # The payment has failed since, for instance. The same report again wouldn't help.
        told = True
    except revenuecat.RevenueCatBusy as exc:
        return exc.retry_after
    finally:
        await _finish_report(session, user_id, began, told=told)
    return None


async def _report(session: AsyncSession, user_id: uuid.UUID, subscription_id: str, *, patient: bool) -> None:
    """Tell RevenueCat that a website subscription changed, one report at a time.

    Stripe sends two events about a purchase at once, and RevenueCat turns away the second report of the
    same one. ``patient`` waits and tries again; without it nobody looking at a page is kept waiting.

    Raises:
        BillingUnavailable: it wasn't told. The row says so, and the worker tries again (:func:`untold`).
    """
    start, waited = time.monotonic(), 0.0
    waits = iter(REPORT_WAITS)
    while True:
        spent = max(time.monotonic() - start, waited)
        turn = await _start_report(session, user_id)
        if turn is not None:
            asked = await _report_once(session, user_id, subscription_id, turn, max(REPORT_LIMIT - spent, 1))
            if asked is None:
                return
            wait = max(next(waits, REPORT_LIMIT), asked)
        elif await _nothing_to_report(session, user_id):
            return
        else:
            wait = REPORT_LOOK
        if not patient or spent + wait > REPORT_LIMIT:
            raise BillingUnavailable()
        await asyncio.sleep(wait)
        waited += wait


async def _nothing_to_report(session: AsyncSession, user_id: uuid.UUID) -> bool:
    """Whether the row is gone, with the account, or was never made because Stripe erased the customer."""
    gone = await _web_row(session, user_id) is None
    await session.commit()
    return gone


async def _refresh_to_report(session: AsyncSession, user_id: uuid.UUID, *, refunded: set[str] | None = None) -> bool:
    """:func:`refresh` before a report. If it fails, the row says that RevenueCat still has to be told."""
    try:
        return await refresh(session, user_id, refunded=refunded)
    except BillingUnavailable:
        await _update(session, _website(user_id), untold_since=datetime.now(UTC))
        await session.commit()
        raise


async def refresh(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    event_at: datetime | None = None,
    moved_away: bool = False,
    refunded: set[str] | None = None,
) -> bool:
    """Read the account from Stripe and RevenueCat, save it, and commit. False for an account that is gone.

    A purchase missing from RevenueCat's answer has not ended: it lists them by
    product id, so one can hide another, and its row runs to its own end. Only
    after a transfer (``moved_away``) does a missing App Store purchase mean
    that another account has it now. ``refunded`` names website subscriptions
    whose money was just given back; RevenueCat isn't asked then.

    Raises:
        BillingUnavailable: RevenueCat or Stripe could not be asked. What the other one said is saved.
    """
    # Locked before reading, so that the newest answer is the one saved last.
    user = await _locked_user(session, user_id)
    if user is None:
        await session.rollback()
        return False
    included = await _including(session, user)
    # Each store's news counts without the other's: an outage at RevenueCat locks out nobody who pays by card.
    unread: set[str] = set()
    failed = False
    reported: dict[str, dict[str, Any]] = {}
    web, to_cancel = None, []
    if refunded:
        unread.add("app_store")
    else:
        try:
            reported = await revenuecat.subscriptions(str(user_id))
        except BillingUnavailable:
            unread.add("app_store")
            failed = True
    saved = await _web_row(session, user_id)
    known = {saved.subscription_id} if saved and saved.subscription_id and saved.refunded_at else set()
    try:
        if user.stripe_customer_id:
            web, to_cancel = await _from_stripe(user.stripe_customer_id, reported, known | (refunded or set()))
    except BillingUnavailable:
        unread.add("stripe")
        failed = True
    await _save(session, user, reported, web, unread, event_at=event_at, moved_away=moved_away)
    await session.commit()
    await bundle.tell_ended(session, included)
    # After saving: a refund ends access even if Stripe can't be told to stop charging yet.
    failed = not await _cancel_refunded(user_id, to_cancel) or failed
    if web is not None:
        try:
            await _find_country(session, user_id, web["id"])
        except BillingUnavailable:
            failed = True
    if settings.is_production and True in _from_apple(reported):
        await _log_test_purchase(session, user_id)
    if failed:
        raise BillingUnavailable()
    return True


async def _log_test_purchase(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Apple's reviewers and TestFlight get in without paying, so say who did and whether the places ran out."""
    accounts = await tester_accounts(session)
    if user_id not in accounts:
        return
    full = len(accounts) >= plans.TEST_PURCHASE_ACCOUNTS
    logger.log(
        logging.WARNING if full else logging.INFO,
        "Apple test purchase read",
        extra={"event": "billing.test_purchase", "user_id": str(user_id), "accounts": len(accounts), "full": full},
    )


async def _save(
    session: AsyncSession,
    user: User,
    reported: dict[str, dict[str, Any]],
    web: dict[str, Any] | None,
    unread: set[str],
    *,
    event_at: datetime | None,
    moved_away: bool,
) -> None:
    """Write what the stores said. Rows of an ``unread`` store stay as they are."""
    user_id = user.id
    stored = await session.execute(select(Subscription).where(Subscription.user_id == user_id))
    rows = {(row.store, row.sandbox): row for row in stored.scalars()}
    now = datetime.now(UTC)
    seen = set()

    def row_for(store: str, sandbox: bool) -> Subscription:
        key = (store, sandbox)
        seen.add(key)
        if key not in rows:
            rows[key] = Subscription(
                user_id=user_id, store=store, sandbox=sandbox, product_id="", is_trial=False,
                period_started_at=now, expires_at=now,
            )  # fmt: skip
            session.add(rows[key])
        return rows[key]

    # Whoever has subscribed once pays from the first day the next time.
    for sandbox, (product_id, details) in _from_apple(reported).items():
        row = row_for("app_store", sandbox)
        row.product_id = product_id
        _apply_apple(row, details, now=now)
        await remember_trial(session, user, _when(details.get("original_purchase_date")) or row.period_started_at)
    if web is not None:
        _apply_stripe(row_for("stripe", not web["livemode"]), web, now=now)
        await remember_trial(session, user, _stamp(web["start_date"]))
    for key in rows.keys() - seen:
        if key[0] not in unread:
            _apply_missing(rows[key], now=now, moved_away=moved_away)
    if event_at is not None:
        for row in rows.values():
            row.last_event_at = max(event_at, as_utc(row.last_event_at)) if row.last_event_at else event_at


# --- Buying on the website --------------------------------------------------------


async def start_checkout(session: AsyncSession, user_id: uuid.UUID, country: str | None = None) -> str:
    """The address of Stripe's payment page for this account, in the money of ``country``.

    Raises:
        BillingClosed: nobody can pay yet.
        AlreadySubscribed: the account is open already, through either store.
        PaymentToFix: its subscription is waiting for a payment, and could still charge beside a new one.
        NotSoldHere: the website doesn't sell in ``country``.
        BillingUnavailable: Stripe or RevenueCat could not be asked.
    """
    await _require_open(session)
    if (await load_account(session, user_id)).may_check:
        raise AlreadySubscribed()
    user = await _locked_user(session, user_id)
    if user is None:
        raise NotFoundError("User not found")
    await _require_nothing_bought(session, user)
    user = await _locked_user(session, user_id)
    if user is None:
        raise NotFoundError("User not found")
    # Only now, so that someone who paid already gets in from anywhere.
    _require_sold_in(country)
    if user.stripe_customer_id:
        for found in await stripe.subscriptions(user.stripe_customer_id):
            if found["status"] in stripe.NEVER_PAID:
                await stripe.cancel(found["id"])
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


async def _require_nothing_bought(session: AsyncSession, user: User) -> None:
    """Refuse a checkout beside a subscription that runs or can still charge. Read now: the news may not have reached us."""
    user_id = user.id
    if user.stripe_customer_id:
        try:
            await stripe.expire_open_checkouts(user.stripe_customer_id)
        except stripe.StripeRefused as exc:
            if exc.code != "resource_missing":
                raise
            # Deleted in Stripe, by a request to erase personal data.
            user.stripe_customer_id = None
            await session.commit()
    await refresh(session, user_id)
    account = await load_account(session, user_id)
    if account.may_check:
        raise AlreadySubscribed()
    if account.subscription is not None and account.subscription.payment_failed_at is not None:
        raise PaymentToFix()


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
        # Always sent, dollars too: left out, Stripe picks one itself by where it thinks the buyer is.
        "currency": currency,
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


async def finish_checkout(session: AsyncSession, session_id: str, user_id: uuid.UUID) -> bool:
    """Open the account when its owner comes back from paying. False while it isn't finished, or isn't theirs.

    Stripe's webhook does the same for a browser that never comes back (:func:`apply_stripe_event`).

    Raises:
        BillingUnavailable: the purchase can't be read yet, so it has to be tried again.
    """
    if not billing_open():
        raise BillingClosed()
    checkout = await stripe.checkout_session(session_id)
    if not is_ours(checkout) or checkout["metadata"].get("app_user_id") != str(user_id):
        return False
    if checkout.get("status") != "complete" or not checkout.get("subscription"):
        return False
    try:
        if not await _read_purchase(session, user_id, checkout["subscription"]):
            return False
    except BillingUnavailable:
        # Stripe may have answered and only RevenueCat not. What was saved decides.
        pass
    if not await _has_purchase(session, user_id, since=datetime.fromtimestamp(checkout["created"], UTC)):
        logger.error(
            "Stripe doesn't list a finished checkout",
            extra={"event": "billing.checkout.unlisted", "user_id": str(user_id)},
        )
        raise BillingUnavailable()
    try:
        await _report(session, user_id, checkout["subscription"], patient=False)
    except BillingUnavailable:
        # The account is open, and the webhook tells RevenueCat again.
        pass
    logger.info("Checkout finished", extra={"event": "billing.checkout.finished", "user_id": str(user_id)})
    return True


def is_ours(labelled: dict[str, Any]) -> bool:
    """Whether a checkout or subscription was made by this server. All four apps share one Stripe account."""
    labels = labelled.get("metadata") or {}
    return labels.get("app") == stripe.APP and labels.get("server") == _site()


async def apply_stripe_event(session: AsyncSession, event: dict[str, Any]) -> None:
    """Refresh the account a Stripe event is about. Every app's events arrive, and the other apps' are ignored.

    Never listen to ``checkout.session.completed`` or ``invoice.created``: Stripe holds the
    buyer on its page, or everyone's renewals, until each app has answered.

    Raises:
        BillingUnavailable: not everything is saved, so Stripe has to send the event again.
    """
    kind, found = str(event.get("type")), (event.get("data") or {}).get("object") or {}
    if kind.startswith("customer.subscription.") and is_ours(found):
        await _subscription_changed(session, found["metadata"], found["id"], found["status"])
    elif kind == "invoice.paid":
        # A renewal is running before it is paid, and RevenueCat wants to hear of the payment.
        billed = (found.get("parent") or {}).get("subscription_details") or {}
        if is_ours(billed):
            await _subscription_changed(session, billed["metadata"], billed["subscription"], "active")
    elif kind == "charge.refunded" and found.get("customer"):
        user = (
            await session.execute(select(User.id).where(User.stripe_customer_id == found["customer"]))
        ).scalar_one_or_none()
        if user is not None:
            await _refund(session, user, found["id"])


async def _subscription_changed(
    session: AsyncSession, labels: dict[str, str], subscription_id: str, status: str
) -> None:
    user_id = uuid.UUID(labels["app_user_id"])
    if status in stripe.OVER:
        # An account that is gone leaves this behind when it is deleted.
        if not await _refresh_to_report(session, user_id):
            return
    elif not await _read_purchase(session, user_id, subscription_id):
        return
    if status in stripe.UNPAID + stripe.NEVER_PAID:
        # RevenueCat takes none of these.
        return
    await _report(session, user_id, subscription_id, patient=True)


async def _read_purchase(session: AsyncSession, user_id: uuid.UUID, subscription_id: str) -> bool:
    """:func:`refresh`, cancelling a subscription whose account is gone. False then."""
    if await _refresh_to_report(session, user_id):
        return True
    # Paid while the account was being deleted. Nobody could cancel it from the app any more.
    await stripe.cancel(subscription_id)
    logger.error(
        "A subscription was paid for an account that is gone",
        extra={"event": "billing.checkout.no_account", "user_id": str(user_id)},
    )
    return False


async def _find_country(session: AsyncSession, user_id: uuid.UUID, subscription_id: str) -> None:
    """Save the billing address's country with the subscription just saved. Only its checkout says it."""
    row = await _web_row(session, user_id)
    if row is None or row.country is not None:
        return
    checkouts = await stripe.checkouts_of(subscription_id)
    addresses = [(checkout.get("customer_details") or {}).get("address") or {} for checkout in checkouts]
    country = next((address["country"] for address in addresses if address.get("country")), None)
    if country is None:
        return
    row.country = country
    await session.commit()
    if not sold_in(country):
        # Behind a VPN, or with an address abroad. The sale stands, and somebody has to look at it: the
        # row has the country, so the log needs no account.
        logger.error(
            "Sold to an address where the website doesn't sell",
            extra={"event": "billing.checkout.not_sold_here", "country": country},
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
    """The address of Stripe's page for cancelling, changing the card and paying what is owed."""
    if not billing_open():
        raise BillingClosed()
    user = await session.get(User, user_id)
    if user is None or not user.stripe_customer_id:
        raise NoSubscriptionToManage()
    site = _site()
    configuration = await stripe.portal_configuration(site)
    return await stripe.portal_url(user.stripe_customer_id, configuration, f"{site}/trips/settings?from=billing")


# --- The 14 days to withdraw, in the EU and the UK ---------------------------------


def can_withdraw_until(row: Subscription, now: datetime) -> datetime | None:
    """Until when this subscription can be withdrawn from, or None. Apple handles its own."""
    if row.store != "stripe" or row.withdraw_until is None or as_utc(row.withdraw_until) <= now:
        return None
    # By billing address, or by the page they bought from: every price but the dollar one comes with the promise.
    dollars = plans.currency_for(row.country) == "usd" and (row.currency or "usd") == "usd"
    return None if dollars else as_utc(row.withdraw_until)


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
    included = await _including(session, user)
    _end(row, now)
    row.updated_at = now
    email = user.email
    await session.commit()
    await bundle.tell_ended(session, included)
    logger.info(
        "Withdrew from a subscription",
        extra={"event": "billing.withdrawn", "user_id": str(user_id), "refunded": refunded},
    )
    try:
        # Makes RevenueCat look at Stripe again.
        await _report(session, user_id, mine[0]["id"], patient=False)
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
            # A failed payment is asked about for as long as it can still be paid.
            (Subscription.expires_at > now - RECHECK_UNTIL) | Subscription.payment_failed_at.is_not(None),
            ended_unread | (Subscription.updated_at < now - RECHECK_AFTER),
        )
        .distinct()
    )
    return list(rows.scalars())


async def untold(session: AsyncSession) -> list[tuple[uuid.UUID, str]]:
    """Website subscriptions RevenueCat hasn't heard the latest of, and nobody is telling it. Longest first."""
    if not billing_open():
        return []
    rows = await session.execute(
        select(Subscription.user_id, Subscription.subscription_id)
        .where(Subscription.untold_since < datetime.now(UTC) - UNTOLD_AFTER, Subscription.subscription_id.is_not(None))
        .order_by(Subscription.untold_since)
    )
    return [(user_id, subscription_id) for user_id, subscription_id in rows.all()]


async def report_again(session: AsyncSession, user_id: uuid.UUID, subscription_id: str) -> None:
    await _report(session, user_id, subscription_id, patient=False)


async def _forget_at_revenuecat(user_id: uuid.UUID, *, required: bool) -> None:
    """Delete RevenueCat's record, also of somebody who never paid.

    Opening the iPhone's subscribe screen is enough to be known there. For them
    a failure is only logged, because it must not stop them from leaving. Nothing
    asks again: delete the customer the warning names by hand in RevenueCat.
    """
    try:
        await revenuecat.delete_customer(str(user_id))
    except BillingUnavailable:
        if required:
            raise
        logger.warning(
            "RevenueCat could not be asked to delete somebody who never paid",
            extra={"event": "billing.close.not_forgotten", "user_id": str(user_id)},
        )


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
    if user is None:
        return
    has_paid = bool(user.stripe_customer_id) or bought.first() is not None
    if not billing_open():
        if not has_paid:
            return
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
    await _forget_at_revenuecat(user_id, required=has_paid)
