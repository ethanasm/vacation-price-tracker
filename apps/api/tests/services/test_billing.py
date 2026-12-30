"""Paying: what RevenueCat reports becomes who may use the app. Stripe and RevenueCat are faked at the wire."""

import hashlib
import hmac
import json
import time
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import parse_qsl

import httpx
import pytest
from app.clients import revenuecat, stripe
from app.clients.email import EmailSendError
from app.core.cache_keys import CacheKeys
from app.core.config import Settings, settings
from app.core.errors import (
    AlreadySubscribed,
    BillingClosed,
    BillingUnavailable,
    ConflictError,
    NoSubscriptionToManage,
    NothingToWithdraw,
    NotSoldHere,
)
from app.core.security import create_access_token
from app.models.feature_flag import FeatureFlag
from app.models.subscription import Subscription
from app.models.user import User
from app.routers import billing as billing_router
from app.services import billing
from app.services.account_deletion import delete_account
from app.services.accounts import as_utc, load_account, running_subscriptions, used_trial
from redis.exceptions import RedisError
from sqlalchemy import select

NOW = datetime.now(UTC).replace(microsecond=0)
DAY = timedelta(days=1)
STRIPE_PRODUCT = "prod_made_up_by_stripe"
SERVER = settings.frontend_url.rstrip("/")


class Wire:
    """Stripe and RevenueCat, answering from what a test puts here and remembering what was asked."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, str]]] = []
        self.reported: dict[str, dict[str, dict]] = {}
        self.stripe_subscriptions: list[dict] = []
        self.checkouts: dict[str, dict] = {}
        self.open_checkouts: list[dict] = []
        self.configurations: list[dict] = []
        inside = {"tax_behavior": "inclusive"}
        self.prices = [
            {
                "id": "price_1",
                "product": STRIPE_PRODUCT,
                "active": True,
                "currency": "usd",
                "unit_amount": 499,
                "tax_behavior": "exclusive",
                "currency_options": {"eur": {"unit_amount": 599, **inside}, "gbp": {"unit_amount": 499, **inside}},
            }
        ]
        self.invoices: list[dict] = []
        self.fail: dict[tuple[str, str], tuple[int, dict]] = {}
        self.down: set[str] = set()

    def sent(self, method: str, path: str) -> list[dict[str, str]]:
        return [form for verb, where, form in self.calls if (verb, where) == (method, path)]

    def answer(self, request: httpx.Request) -> httpx.Response:
        host, path = request.url.host, request.url.path.removeprefix("/v1/")
        if host in self.down:
            raise httpx.ConnectError("down", request=request)
        body = request.content.decode()
        form = json.loads(body) if body.startswith("{") else dict(parse_qsl(body)) or dict(request.url.params)
        self.calls.append((request.method, path, form))
        if (request.method, path) in self.fail:
            status, answer = self.fail[request.method, path]
            return httpx.Response(status, json=answer)
        return httpx.Response(200, json=self._body(request.method, path))

    def _body(self, method: str, path: str) -> dict:
        kind, _, rest = path.partition("/")
        if kind == "subscribers":
            return {"subscriber": {"subscriptions": self.reported.get(rest, {})}} if method == "GET" else {}
        if path == "checkout/sessions":
            return {"data": self.open_checkouts} if method == "GET" else {"id": "cs_new", "url": "https://pay.example/cs_new"}
        if path.startswith("checkout/sessions/"):
            return self.checkouts.get(path.split("/")[2], {})
        return {
            "prices": {"data": self.prices},
            "customers": {"id": "cus_new"},
            "subscriptions": {"data": self.stripe_subscriptions},
            "invoices": {"data": self.invoices},
            "billing_portal/configurations": {"data": self.configurations, "id": "bpc_new"},
            "billing_portal/sessions": {"url": "https://portal.example"},
        }.get(path, {})


class FakeRedis:
    """Just enough of Redis for a lock."""

    def __init__(self) -> None:
        self.held: dict[str, str] = {}
        self.down = False

    async def set(self, key, value, *, nx, ex):
        if self.down:
            raise RedisError("down")
        assert nx and ex
        return self.held.setdefault(key, value) == value

    async def eval(self, _script, _count, key, value):
        if self.down:
            raise RedisError("down")
        if self.held.get(key) == value:
            del self.held[key]


@pytest.fixture
def wire(monkeypatch):
    wire = Wire()
    real = httpx.AsyncClient
    for module in (stripe, revenuecat):
        monkeypatch.setattr(
            module.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(wire.answer), **kw)
        )
    monkeypatch.setattr(settings, "billing_mode", "test")
    monkeypatch.setattr(settings, "stripe_secret_key", "rk_test_x")
    monkeypatch.setattr(settings, "stripe_webhook_secret", "whsec")
    monkeypatch.setattr(settings, "revenuecat_webhook_auth", "Bearer hook")
    monkeypatch.setattr(settings, "revenuecat_webhook_signing_secret", "rcsec")
    monkeypatch.setattr(billing_router, "redis_client", FakeRedis())
    return wire


async def _user(session, *, on=True, **extra) -> User:
    user = User(google_sub=f"g-{uuid.uuid4()}", email=f"{uuid.uuid4().hex}@example.com", free_access=False)
    for name, value in extra.items():
        setattr(user, name, value)
    session.add(user)
    if on:
        await session.merge(FeatureFlag(name="subscriptions", description="", enabled=True))
    await session.commit()
    return user


def _bought(store="app_store", *, started=NOW - DAY, ends=NOW + 13 * DAY, kind="trial", **extra) -> dict:
    dates = {name: value.isoformat() if isinstance(value, datetime) else value for name, value in extra.items()}
    return {
        "store": store,
        "is_sandbox": False,
        "period_type": kind,
        "purchase_date": started.isoformat(),
        "original_purchase_date": started.isoformat(),
        "expires_date": ends.isoformat().replace("+00:00", "Z"),
        **dates,
    }


async def _rows(session, user) -> dict[str, Subscription]:
    found = await session.execute(
        select(Subscription).where(Subscription.user_id == user.id).execution_options(populate_existing=True)
    )
    return {row.store: row for row in found.scalars()}


async def _state(session, user) -> str:
    return (await load_account(session, user.id)).state


# --- Reading RevenueCat -----------------------------------------------------------


async def test_a_trial_opens_the_account_and_is_remembered(test_session, wire):
    user = await _user(test_session)
    wire.reported[str(user.id)] = {"vpt_monthly": _bought()}
    assert await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "trial"
    assert await used_trial(test_session, user) == NOW - DAY
    # Nothing changes when it is read again.
    assert await billing.refresh(test_session, user.id)
    assert len(await _rows(test_session, user)) == 1


async def test_the_same_plan_in_both_stores_is_two_rows_and_either_one_keeps_access(test_session, wire):
    user = await _user(test_session)
    both = {
        "vpt_monthly": _bought(kind="normal", ends=NOW + 9 * DAY),
        STRIPE_PRODUCT: _bought("stripe", kind="normal", ends=NOW + 20 * DAY),
    }
    wire.reported[str(user.id)] = both
    await billing.refresh(test_session, user.id)
    assert [row.store for row in await running_subscriptions(test_session, user.id)] == ["app_store", "stripe"]
    for ended, left in ((STRIPE_PRODUCT, "app_store"), ("vpt_monthly", "stripe")):
        over = both[ended] | {"expires_date": (NOW - DAY).isoformat(), "unsubscribe_detected_at": NOW.isoformat()}
        wire.reported[str(user.id)] = both | {ended: over}
        await billing.refresh(test_session, user.id)
        assert await _state(test_session, user) == "subscribed"
        assert [row.store for row in await running_subscriptions(test_session, user.id)] == [left]


async def test_a_purchase_missing_from_the_answer_runs_to_its_own_end(test_session, wire):
    user = await _user(test_session)
    wire.reported[str(user.id)] = {"vpt_monthly": _bought(kind="normal", ends=NOW + 9 * DAY)}
    await billing.refresh(test_session, user.id)
    wire.reported[str(user.id)] = {}
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["app_store"]
    assert (await _state(test_session, user), as_utc(row.expires_at)) == ("subscribed", NOW + 9 * DAY)
    # Its end passes, and the next reading still doesn't list it: over, with no day of doubt.
    row.expires_at = NOW - DAY
    await test_session.commit()
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "ended"


async def test_a_transfer_moves_an_apple_purchase_and_leaves_a_web_one(test_session, wire):
    old, new = await _user(test_session), await _user(test_session)
    wire.reported[str(old.id)] = {"vpt_monthly": _bought(kind="normal")}
    await billing.refresh(test_session, old.id)
    wire.reported = {str(new.id): {"vpt_monthly": _bought(kind="normal")}}
    event = {
        "type": "TRANSFER",
        "transferred_from": [str(old.id), "$RCAnonymousID:1"],
        "transferred_to": [str(new.id)],
        "event_timestamp_ms": NOW.timestamp() * 1000,
    }
    assert await billing.apply_event(test_session, event) == 2
    assert (await _state(test_session, old), await _state(test_session, new)) == ("ended", "subscribed")
    assert as_utc((await _rows(test_session, new))["app_store"].last_event_at) == NOW

    web = await _user(test_session)
    test_session.add(
        Subscription(user_id=web.id, store="stripe", product_id="p", is_trial=False,
                     period_started_at=NOW, expires_at=NOW + DAY)  # fmt: skip
    )
    await test_session.commit()
    await billing.apply_event(test_session, {"transferred_from": [str(web.id)]})
    assert await _state(test_session, web) == "subscribed"


@pytest.mark.parametrize("named", [STRIPE_PRODUCT, "price_1"])
async def test_a_web_purchase_is_known_by_its_product_or_its_price(test_session, wire, named):
    user = await _user(test_session)
    wire.reported[str(user.id)] = {named: _bought("stripe"), "prod_showbook": _bought("stripe", ends=NOW + 99 * DAY)}
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["stripe"]
    assert (row.product_id, as_utc(row.expires_at)) == (named, NOW + 13 * DAY)


async def test_other_products_and_stores_open_nothing(test_session, wire):
    user = await _user(test_session)
    wire.reported[str(user.id)] = {
        "showbook_monthly": _bought(),
        "vpt_monthly": _bought("promotional"),
    }
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "new"


async def test_a_failed_renewal_keeps_access_for_the_grace_days(test_session, wire):
    user = await _user(test_session)
    failed = NOW - DAY
    # Apple names the day; for Stripe the expiry already holds the days it retries.
    wire.reported[str(user.id)] = {
        "vpt_monthly": _bought(
            kind="normal", ends=failed, billing_issues_detected_at=failed, grace_period_expires_date=NOW + 5 * DAY
        ),
        STRIPE_PRODUCT: _bought("stripe", kind="normal", ends=NOW + 30 * DAY, billing_issues_detected_at=failed),
    }
    await billing.refresh(test_session, user.id)
    rows = await _rows(test_session, user)
    assert as_utc(rows["app_store"].grace_until) == NOW + 5 * DAY
    assert as_utc(rows["stripe"].grace_until) == as_utc(rows["stripe"].expires_at) == failed + 16 * DAY
    assert await _state(test_session, user) == "subscribed"
    # Stripe gave up, so RevenueCat moved the end back.
    wire.reported[str(user.id)] = {
        STRIPE_PRODUCT: _bought("stripe", kind="normal", ends=NOW - DAY / 2, billing_issues_detected_at=failed)
    }
    rows["app_store"].grace_until = None
    await test_session.commit()
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "ended"


async def test_a_failed_first_charge_ends_access_with_the_trial(test_session, wire):
    user = await _user(test_session)
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe", ends=NOW - timedelta(hours=1))}
    await billing.refresh(test_session, user.id)
    # The trial is over and nobody knows yet if the charge worked.
    assert await _state(test_session, user) == "trial"
    paid_to = NOW + 14 * DAY
    wire.reported[str(user.id)] = {
        STRIPE_PRODUCT: _bought("stripe", kind="normal", ends=paid_to, billing_issues_detected_at=NOW)
    }
    for _ in range(2):
        await billing.refresh(test_session, user.id)
        assert await _state(test_session, user) == "ended"
    # The card works after all.
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe", kind="normal", ends=paid_to)}
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "subscribed"


async def test_a_refund_ends_access_and_the_subscription(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.reported[str(user.id)] = {
        STRIPE_PRODUCT: _bought("stripe", kind="normal", refunded_at=NOW - timedelta(minutes=1))
    }
    wire.stripe_subscriptions = [
        {"id": "sub_refunded", "status": "active", "created": (NOW - DAY).timestamp()},
        {"id": "sub_bought_since", "status": "active", "created": (NOW + DAY).timestamp()},
    ]
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "ended"
    assert [path for verb, path, _ in wire.calls if verb == "DELETE"] == ["subscriptions/sub_refunded"]


async def test_an_outage_keeps_subscribers_in_for_a_day(test_session, wire):
    user = await _user(test_session)
    test_session.add(
        Subscription(user_id=user.id, store="app_store", product_id="vpt_monthly", is_trial=False,
                     period_started_at=NOW - 30 * DAY, expires_at=NOW - timedelta(hours=1), updated_at=NOW - DAY)  # fmt: skip
    )
    await test_session.commit()
    wire.down.add("api.revenuecat.com")
    with pytest.raises(BillingUnavailable):
        await billing.refresh(test_session, user.id)
    await test_session.rollback()
    await test_session.refresh(user)
    assert await _state(test_session, user) == "subscribed"
    row = (await _rows(test_session, user))["app_store"]
    row.expires_at, row.updated_at = NOW - timedelta(hours=25), NOW - 3 * DAY
    await test_session.commit()
    assert await _state(test_session, user) == "ended"


async def test_recheck_finds_what_just_ended_and_what_was_not_read_lately(test_session, wire, monkeypatch):
    def row(user, ends, read, grace=None):
        return Subscription(
            user_id=user.id, store="app_store", product_id="vpt_monthly", is_trial=False,
            period_started_at=NOW - 30 * DAY, expires_at=ends, updated_at=read, grace_until=grace,
        )  # fmt: skip

    users = [await _user(test_session) for _ in range(6)]
    hour = timedelta(hours=1)
    test_session.add_all(
        [
            row(users[0], NOW - hour, NOW - 2 * hour),  # ended since it was read
            row(users[1], NOW + 9 * DAY, NOW - 21 * hour),  # not read today
            row(users[2], NOW - 3 * DAY, NOW - 2 * DAY, NOW + DAY),  # in its grace days
            row(users[3], NOW - hour, NOW - hour / 2),  # known to have ended
            row(users[4], NOW + 9 * DAY, NOW - hour),  # read lately
            row(users[5], NOW - 9 * DAY, NOW - 8 * DAY),  # long over
        ]
    )
    await test_session.commit()
    assert set(await billing.accounts_to_recheck(test_session)) == {user.id for user in users[:3]}
    monkeypatch.setattr(settings, "billing_mode", "off")
    assert await billing.accounts_to_recheck(test_session) == []


async def test_a_renewal_not_seen_yet_stays_unconfirmed(test_session, wire):
    """Saving the event's time and the first trial are updates of their own, which must not date the row as read."""
    user = await _user(test_session)
    ended = NOW - timedelta(minutes=5)
    wire.reported[str(user.id)] = {"vpt_monthly": _bought(kind="normal", started=NOW - 30 * DAY, ends=ended)}
    for minutes in (3, 4, 1):
        await billing.refresh(test_session, user.id, event_at=NOW - timedelta(minutes=minutes))
        row = (await _rows(test_session, user))["app_store"]
        assert as_utc(row.updated_at) < ended
        assert await billing.accounts_to_recheck(test_session) == [user.id]
    await billing.refresh(test_session, user.id, event_at=NOW - timedelta(minutes=9))
    row = (await _rows(test_session, user))["app_store"]
    assert as_utc(row.last_event_at) == NOW - timedelta(minutes=1)


async def test_a_card_that_fails_during_the_trial_cuts_nothing_off(test_session, wire):
    seen, unseen = await _user(test_session), await _user(test_session)
    wire.reported[str(seen.id)] = {STRIPE_PRODUCT: _bought("stripe")}
    await billing.refresh(test_session, seen.id)
    # Stripe's retries move the reported end.
    failing = _bought("stripe", ends=NOW + 28 * DAY, billing_issues_detected_at=NOW)
    for user in (seen, unseen):
        wire.reported[str(user.id)] = {STRIPE_PRODUCT: failing}
        await billing.refresh(test_session, user.id)
        assert as_utc((await _rows(test_session, user))["stripe"].expires_at) == NOW + 13 * DAY
        assert await _state(test_session, user) == "trial"


async def test_refreshing_a_deleted_account_does_nothing(test_session, wire):
    assert not await billing.refresh(test_session, uuid.uuid4())
    assert wire.calls == []


# --- Checkout ---------------------------------------------------------------------


async def test_checkout_asks_for_a_card_and_starts_the_trial(test_session, wire):
    user = await _user(test_session)
    assert await billing.start_checkout(test_session, user.id) == "https://pay.example/cs_new"
    [customer] = wire.sent("POST", "customers")
    assert customer == {"metadata[app]": "vpt", "metadata[app_user_id]": str(user.id), "email": user.email}
    [form] = wire.sent("POST", "checkout/sessions")
    assert form["managed_payments[enabled]"] == "true"
    assert form["line_items[0][price]"] == "price_1"
    assert form["customer"] == user.stripe_customer_id == "cus_new"
    assert form["subscription_data[trial_period_days]"] == "14"
    assert form["payment_method_collection"] == "always"
    assert form["metadata[app_user_id]"] == form["subscription_data[metadata][app_user_id]"] == str(user.id)
    assert form["metadata[server]"] == form["subscription_data[metadata][server]"] == SERVER
    assert form["success_url"].endswith("/trips/subscribed?session_id={CHECKOUT_SESSION_ID}")
    refused_by_managed_payments = ("automatic_tax", "payment_method_types", "adaptive_pricing", "tax_id", "invoice_c")
    assert not [name for name in form if name.startswith(refused_by_managed_payments)]


async def test_an_address_hidden_by_apple_is_not_given_to_stripe(test_session, wire):
    user = await _user(test_session, email="x1@privaterelay.appleid.com")
    await billing.start_checkout(test_session, user.id)
    assert "email" not in wire.sent("POST", "customers")[0]


async def test_a_second_checkout_closes_the_first_and_a_used_trial_is_not_repeated(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    ended = _bought("stripe", started=NOW - 40 * DAY, ends=NOW - 26 * DAY, unsubscribe_detected_at=NOW - 30 * DAY)
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: ended}
    await billing.refresh(test_session, user.id)
    wire.open_checkouts = [{"id": "cs_old"}]
    wire.stripe_subscriptions = [{"id": "sub_unpaid", "status": "past_due", "created": 1}]
    # The open page was paid or closed a moment ago.
    wire.fail["POST", "checkout/sessions/cs_old/expire"] = (400, {"error": {"type": "invalid_request_error"}})
    await billing.start_checkout(test_session, user.id)
    assert "subscription_data[trial_period_days]" not in wire.sent("POST", "checkout/sessions")[0]
    assert wire.sent("POST", "customers") == []
    assert [path for verb, path, _ in wire.calls if verb == "DELETE"] == ["subscriptions/sub_unpaid"]


async def test_checkout_is_refused_for_an_open_account_and_while_closed(test_session, wire, monkeypatch):
    free = await _user(test_session, free_access=True)
    with pytest.raises(AlreadySubscribed):
        await billing.start_checkout(test_session, free.id)
    user = await _user(test_session)
    monkeypatch.setattr(settings, "billing_mode", "off")
    with pytest.raises(BillingClosed):
        await billing.start_checkout(test_session, user.id)
    monkeypatch.setattr(settings, "billing_mode", "test")
    await test_session.merge(FeatureFlag(name="subscriptions", description="", enabled=False))
    await test_session.commit()
    with pytest.raises(BillingClosed):
        await billing.start_checkout(test_session, user.id)
    assert wire.calls == []


async def test_a_paid_subscription_nobody_reported_is_found_instead_of_sold_twice(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions = [{"id": "sub_1", "status": "trialing", "created": 1}]
    # Even RevenueCat doesn't open the account: support has to look, and nothing is cancelled or sold.
    with pytest.raises(ConflictError, match="support"):
        await billing.start_checkout(test_session, user.id)
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe")}
    with pytest.raises(AlreadySubscribed):
        await billing.start_checkout(test_session, user.id)
    assert wire.sent("POST", "receipts")[0] == {"app_user_id": str(user.id), "fetch_token": "sub_1"}
    assert wire.sent("POST", "checkout/sessions") == []


async def test_a_customer_erased_in_stripe_is_made_again(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_erased")
    wire.fail["GET", "checkout/sessions"] = (400, {"error": {"code": "resource_missing", "param": "customer"}})
    await billing.start_checkout(test_session, user.id)
    assert user.stripe_customer_id == "cus_new"


async def test_checkout_fails_cleanly_without_a_price_or_stripe(test_session, wire):
    user = await _user(test_session)
    wire.prices = [{"id": "price_old", "product": "prod_old", "active": False}]
    with pytest.raises(BillingUnavailable):
        await billing.start_checkout(test_session, user.id)
    wire.down.add("api.stripe.com")
    with pytest.raises(BillingUnavailable):
        await billing.start_checkout(test_session, user.id)
    known = await _user(test_session, stripe_customer_id="cus_1")
    wire.down.clear()
    wire.fail["GET", "subscriptions"] = (500, {"error": {}})
    with pytest.raises(BillingUnavailable):
        await billing.start_checkout(test_session, known.id)


def _paid(user, **extra) -> dict:
    labels = {"app": "vpt", "server": SERVER, "app_user_id": str(user.id)}
    made = int((NOW - DAY).timestamp())
    return {"id": "cs_1", "status": "complete", "subscription": "sub_1", "metadata": labels, "created": made} | extra


async def test_finishing_a_checkout_opens_the_account(test_session, wire):
    user, other = await _user(test_session), await _user(test_session)
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe")}
    for not_ours in (
        _paid(user, status="open", subscription=None),
        _paid(user, metadata={"app": "showbook", "app_user_id": str(user.id)}),
        _paid(other),
    ):
        wire.checkouts["cs_1"] = not_ours
        assert not await billing.finish_checkout(test_session, "cs_1", user.id)
    assert wire.sent("POST", "receipts") == []
    wire.checkouts["cs_1"] = _paid(user)
    for _ in range(2):
        assert await billing.finish_checkout(test_session, "cs_1", user.id)
    assert await _state(test_session, user) == "trial"


async def test_a_checkout_paid_for_a_deleted_account_is_cancelled(test_session, wire, monkeypatch):
    gone = User(id=uuid.uuid4(), email="gone@example.com")
    wire.checkouts["cs_1"] = _paid(gone)
    assert not await billing.finish_checkout(test_session, "cs_1")
    assert wire.sent("POST", "receipts") == []
    assert [path for verb, path, _ in wire.calls if verb == "DELETE"] == ["subscriptions/sub_1"]
    # One from another server on the same sandbox is left alone: its account is there, not here.
    wire.calls.clear()
    wire.checkouts["cs_1"] = _paid(gone, metadata={"app": "vpt", "server": "https://other.example", "app_user_id": str(gone.id)})
    assert not await billing.finish_checkout(test_session, "cs_1")
    assert [(verb, path) for verb, path, _ in wire.calls] == [("GET", "checkout/sessions/cs_1")]
    # Deleted between the look and the lock.
    user = await _user(test_session)
    wire.checkouts["cs_1"] = _paid(user)
    monkeypatch.setattr(billing, "refresh", AsyncMock(return_value=False))
    assert not await billing.finish_checkout(test_session, "cs_1")
    assert len(wire.sent("DELETE", "subscriptions/sub_1")) == 1


async def test_a_checkout_is_not_done_until_revenuecat_lists_it(test_session, wire):
    user = await _user(test_session)
    wire.checkouts["cs_1"] = _paid(user)
    with pytest.raises(BillingUnavailable):
        await billing.finish_checkout(test_session, "cs_1")
    # An earlier subscription, long over, is not this one.
    over = _bought("stripe", kind="normal", started=NOW - 40 * DAY, ends=NOW - 10 * DAY, unsubscribe_detected_at=NOW - 20 * DAY)
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: over}
    with pytest.raises(BillingUnavailable):
        await billing.finish_checkout(test_session, "cs_1")
    # The webhook for that earlier one, sent again, has nothing left to do.
    wire.checkouts["cs_1"] = _paid(user, created=int((NOW - 41 * DAY).timestamp()))
    assert await billing.finish_checkout(test_session, "cs_1")


async def test_finishing_fails_until_revenuecat_has_the_purchase(test_session, wire, monkeypatch):
    user = await _user(test_session)
    wire.checkouts["cs_1"] = _paid(user)
    wire.fail["POST", "receipts"] = (500, {})
    with pytest.raises(BillingUnavailable):
        await billing.finish_checkout(test_session, "cs_1")
    monkeypatch.setattr(settings, "billing_mode", "off")
    with pytest.raises(BillingClosed):
        await billing.finish_checkout(test_session, "cs_1")


async def test_the_portal_uses_this_apps_own_settings(test_session, wire, monkeypatch):
    user = await _user(test_session)
    with pytest.raises(NoSubscriptionToManage):
        await billing.open_portal(test_session, user.id)
    user.stripe_customer_id = "cus_1"
    await test_session.commit()
    wire.configurations = [{"id": "bpc_showbook", "metadata": {"app": "showbook"}}]
    assert await billing.open_portal(test_session, user.id) == "https://portal.example"
    [made] = wire.sent("POST", "billing_portal/configurations")
    assert made["features[subscription_cancel][mode]"] == "at_period_end"
    assert made["features[browser_binding][enabled]"] == "true"
    wire.configurations.append({"id": "bpc_vpt", "metadata": {"app": "vpt"}})
    await billing.open_portal(test_session, user.id)
    assert [form["configuration"] for form in wire.sent("POST", "billing_portal/sessions")] == ["bpc_new", "bpc_vpt"]
    monkeypatch.setattr(settings, "billing_mode", "off")
    with pytest.raises(BillingClosed):
        await billing.open_portal(test_session, user.id)


# --- The EU and the UK --------------------------------------------------------------


@pytest.mark.parametrize(("country", "currency"), [(None, None), ("US", None), ("DE", "eur"), ("SE", "eur"), ("GB", "gbp")])
async def test_checkout_is_in_the_visitors_money(test_session, wire, country, currency):
    user = await _user(test_session)
    await billing.start_checkout(test_session, user.id, country)
    [form] = wire.sent("POST", "checkout/sessions")
    assert form.get("currency") == currency


@pytest.mark.parametrize(
    ("mode", "country", "sold"),
    [
        ("test", None, True),
        ("test", "GB", True),
        *[(mode, country, False) for mode in ("test", "live") for country in ("AU", "NO", "CA", "XX", "T1")],
        *[("live", country, True) for country in ("US", "DE", "RE")],
        ("live", None, False),
        ("live", "GB", False),
    ],
)
async def test_where_the_website_sells(client, test_session, wire, monkeypatch, mode, country, sold):
    user = await _user(test_session)
    monkeypatch.setattr(settings, "billing_mode", mode)
    client.headers["Authorization"] = f"Bearer {create_access_token(data={'sub': str(user.id)})}"
    headers = {"CF-IPCountry": country} if country else {}
    assert client.get("/v1/account/plan", headers=headers).json()["sold_here"] is sold
    answer = client.post("/v1/billing/checkout", headers=headers)
    assert (answer.status_code == 200) is sold
    if not sold:
        assert answer.json()["type"].endswith("/not-sold-here")
        assert wire.sent("POST", "customers") == [] and wire.sent("POST", "checkout/sessions") == []


async def test_a_payer_gets_in_from_anywhere(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions = [{"id": "sub_1", "status": "active", "created": 0}]
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe", kind="normal")}
    with pytest.raises(AlreadySubscribed):
        await billing.start_checkout(test_session, user.id, "AU")


async def test_a_refused_country_keeps_an_unpaid_subscription(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions = [{"id": "sub_1", "status": "past_due", "created": 0}]
    with pytest.raises(NotSoldHere):
        await billing.start_checkout(test_session, user.id, "CA")
    assert wire.sent("DELETE", "subscriptions/sub_1") == []


async def test_a_sale_to_an_address_we_dont_sell_to_is_reported(test_session, wire, caplog):
    user = await _subscriber(test_session, wire, country="CA", currency="usd")
    assert await _state(test_session, user) == "trial"
    assert "billing.checkout.not_sold_here" in [getattr(r, "event", "") for r in caplog.records]


async def test_a_missing_country_in_live_is_said_once_an_hour(monkeypatch, caplog):
    monkeypatch.setattr(settings, "billing_mode", "live")
    monkeypatch.setattr(billing, "_missing_country_said", float("-inf"))
    assert not billing.sold_in(None) and not billing.sold_in(None)
    assert [r.event for r in caplog.records] == ["billing.country.missing"]


@pytest.mark.parametrize(
    "change",
    [
        {"currency_options": {}},
        {"currency_options": {"eur": {"unit_amount": 699, "tax_behavior": "inclusive"}}},
        {"currency_options": {"eur": {"unit_amount": 599, "tax_behavior": "exclusive"}}},
    ],
)
async def test_nothing_is_sold_at_another_price_than_shown(test_session, wire, change):
    user = await _user(test_session)
    wire.prices[0] |= change
    with pytest.raises(BillingUnavailable):
        await billing.start_checkout(test_session, user.id, "DE")
    assert wire.sent("POST", "checkout/sessions") == []
    assert await billing.start_checkout(test_session, user.id, "US")


def _invoice(paid: int, kind: str = "payment_intent") -> dict:
    payment = {"status": "paid", "payment": {"type": kind, kind: "pi_1"}}
    return {"amount_paid": paid, "payments": {"data": [payment] if paid else []}}


async def _subscriber(session, wire, *, country="DE", currency="eur", **bought) -> User:
    user = await _user(session, stripe_customer_id=f"cus_{uuid.uuid4().hex}")
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe", **bought)}
    wire.checkouts["cs_1"] = _paid(user, currency=currency, customer_details={"address": {"country": country}})
    wire.stripe_subscriptions = [{"id": "sub_1", "status": "trialing", "created": 0}]
    wire.invoices = [_invoice(0)]
    assert await billing.finish_checkout(session, "cs_1", user.id)
    return user


@pytest.fixture
def mail(monkeypatch):
    send = AsyncMock()
    monkeypatch.setattr(billing.ResendClient, "send", send)
    return send


async def test_withdrawing_in_the_trial_ends_it_and_is_confirmed(test_session, wire, mail):
    user = await _subscriber(test_session, wire)
    row = (await _rows(test_session, user))["stripe"]
    assert (row.currency, row.country) == ("eur", "DE")
    # Bought yesterday: 14 days after that day, and one more so that it is over everywhere in the EU.
    ends = billing.can_withdraw_until(row, NOW)
    assert ends.date() == (NOW + 14 * DAY).date() and (ends.hour, ends.minute) == (23, 59)
    await billing.withdraw(test_session, user.id)
    assert await _state(test_session, user) == "ended"
    assert wire.sent("POST", "refunds") == []
    assert len(wire.sent("DELETE", "subscriptions/sub_1")) == 1
    sent = mail.await_args.kwargs
    assert sent["to"] == user.email and "nothing to pay back" in sent["html"] and "UTC" in sent["html"]
    # A second press finds nothing left.
    with pytest.raises(NothingToWithdraw):
        await billing.withdraw(test_session, user.id)
    assert mail.await_count == 1


async def test_the_first_payment_gives_14_new_days_and_comes_back(test_session, wire, mail):
    user = await _subscriber(test_session, wire, country="GB", currency="gbp")
    row = (await _rows(test_session, user))["stripe"]
    row.withdraw_until = NOW - DAY
    await test_session.commit()
    paid = _bought("stripe", kind="normal", started=NOW, ends=NOW + 30 * DAY)
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: paid}
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["stripe"]
    assert as_utc(row.withdraw_until).date() == (NOW + 15 * DAY).date()
    first = row.withdraw_until
    # Neither another reading nor the next month's payment starts them again.
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: paid | {"purchase_date": (NOW + DAY).isoformat()}}
    await billing.refresh(test_session, user.id)
    assert (await _rows(test_session, user))["stripe"].withdraw_until == first
    wire.invoices = [_invoice(499)]
    # Cancelling fails after the money went back: the next press finishes it.
    wire.fail["DELETE", "subscriptions/sub_1"] = (500, {"error": {}})
    with pytest.raises(BillingUnavailable):
        await billing.withdraw(test_session, user.id)
    await test_session.rollback()
    await test_session.refresh(user)
    assert mail.await_count == 0
    del wire.fail["DELETE", "subscriptions/sub_1"]
    wire.fail["POST", "refunds"] = (400, {"error": {"code": "charge_already_refunded"}})
    await billing.withdraw(test_session, user.id)
    assert [form["payment_intent"] for form in wire.sent("POST", "refunds")] == ["pi_1", "pi_1"]
    assert await _state(test_session, user) == "ended"
    assert "sent your last payment back in full" in mail.await_args.kwargs["html"]


async def test_a_refund_stripe_refuses_changes_nothing(test_session, wire, mail):
    user = await _subscriber(test_session, wire)
    wire.invoices = [_invoice(599)]
    wire.fail["POST", "refunds"] = (400, {"error": {"code": "other"}})
    with pytest.raises(BillingUnavailable):
        await billing.withdraw(test_session, user.id)
    await test_session.rollback()
    await test_session.refresh(user)
    assert await _state(test_session, user) == "trial"
    assert wire.sent("DELETE", "subscriptions/sub_1") == []


async def test_who_cannot_withdraw(test_session, wire, mail, monkeypatch):
    american = await _subscriber(test_session, wire, country="US", currency="usd")
    apple = await _user(test_session)
    wire.reported[str(apple.id)] = {"vpt_monthly": _bought()}
    await billing.refresh(test_session, apple.id)
    late = await _subscriber(test_session, wire)
    (await _rows(test_session, late))["stripe"].withdraw_until = NOW - DAY
    await test_session.commit()
    for user_id in [user.id for user in (american, apple, late, await _user(test_session))]:
        with pytest.raises(NothingToWithdraw):
            await billing.withdraw(test_session, user_id)
    assert wire.sent("DELETE", "subscriptions/sub_1") == []
    monkeypatch.setattr(settings, "billing_mode", "off")
    with pytest.raises(BillingClosed):
        await billing.withdraw(test_session, american.id)


@pytest.mark.parametrize(("country", "currency"), [(None, "gbp"), ("US", "eur"), ("FR", "usd"), ("RE", "usd")])
async def test_the_address_or_the_money_gives_the_right(test_session, wire, country, currency):
    user = await _subscriber(test_session, wire, country=country, currency=currency)
    assert billing.can_withdraw_until((await _rows(test_session, user))["stripe"], NOW)


async def test_a_charge_is_refunded_too_and_an_unknown_payment_stops_everything(test_session, wire, mail, caplog):
    user = await _subscriber(test_session, wire)
    wire.invoices = [_invoice(599, "payment_record")]
    with pytest.raises(BillingUnavailable):
        await billing.withdraw(test_session, user.id)
    await test_session.rollback()
    await test_session.refresh(user)
    assert wire.sent("DELETE", "subscriptions/sub_1") == [] and mail.await_count == 0
    assert "billing.refund.unknown_payment" in [getattr(r, "event", "") for r in caplog.records]
    wire.invoices = [_invoice(599, "charge")]
    await billing.withdraw(test_session, user.id)
    assert [form["charge"] for form in wire.sent("POST", "refunds")] == ["pi_1"]


async def test_trying_again_after_the_cancellation_tells_the_truth(test_session, wire, mail):
    user = await _subscriber(test_session, wire)
    wire.invoices = [_invoice(599)]
    wire.stripe_subscriptions = [
        {"id": "sub_0", "status": "canceled", "created": 0},
        {"id": "sub_1", "status": "canceled", "created": 5},
    ]
    wire.fail["POST", "refunds"] = (400, {"error": {"code": "charge_already_refunded"}})
    await billing.withdraw(test_session, user.id)
    assert [form["subscription"] for form in wire.sent("GET", "invoices")] == ["sub_1"]
    assert "sent your last payment back in full" in mail.await_args.kwargs["html"]
    assert mail.await_args.kwargs["idempotency_key"] == "withdrawal-sub_1"


async def test_a_customer_with_no_subscription_in_stripe_is_not_told_it_ended(test_session, wire, mail):
    user = await _subscriber(test_session, wire)
    wire.stripe_subscriptions = []
    with pytest.raises(BillingUnavailable):
        await billing.withdraw(test_session, user.id)


async def test_a_withdrawn_subscription_is_not_asked_about_right_away(test_session, wire, mail, monkeypatch):
    user = await _subscriber(test_session, wire)
    tell = AsyncMock(side_effect=BillingUnavailable())
    monkeypatch.setattr(revenuecat, "record_stripe_purchase", tell)
    await billing.withdraw(test_session, user.id)
    tell.assert_awaited_once_with(str(user.id), "sub_1")
    assert user.id not in await billing.accounts_to_recheck(test_session)
    assert mail.await_count == 1


async def test_an_old_checkout_changes_nothing(test_session, wire):
    user = await _subscriber(test_session, wire)
    before = (await _rows(test_session, user))["stripe"].withdraw_until
    old = {"created": int((NOW - 90 * DAY).timestamp()), "currency": "usd"}
    wire.checkouts["cs_1"] |= old | {"customer_details": {"address": {"country": "US"}}}
    assert await billing.finish_checkout(test_session, "cs_1", user.id)
    row = (await _rows(test_session, user))["stripe"]
    assert (row.currency, row.country, row.withdraw_until) == ("eur", "DE", before)


async def test_a_currency_without_a_price_is_not_kept(test_session, wire):
    user = await _subscriber(test_session, wire, country="CA", currency="cad")
    assert (await _rows(test_session, user))["stripe"].currency is None


async def test_a_withdrawal_stands_when_its_email_fails(test_session, wire, mail, caplog):
    user = await _subscriber(test_session, wire)
    mail.side_effect = EmailSendError("down")
    await billing.withdraw(test_session, user.id)
    assert await _state(test_session, user) == "ended"
    assert [r.event for r in caplog.records if r.levelname == "ERROR"] == ["billing.withdrawn.no_email"]


async def test_the_plan_shows_the_visitors_price_and_the_buyers_right(client, test_session, wire, mail):
    user = await _subscriber(test_session, wire)
    client.headers["Authorization"] = f"Bearer {create_access_token(data={'sub': str(user.id)})}"
    plan = client.get("/v1/account/plan", headers={"CF-IPCountry": "GB"}).json()
    assert (plan["price"], plan["currency"]) == (4.99, "gbp")
    [row] = plan["subscriptions"]
    assert (row["price"], row["currency"]) == (5.99, "eur")
    assert row["withdraw_until"] is not None
    assert client.get("/v1/account/plan").json()["currency"] == "usd"
    assert client.post("/v1/billing/withdraw").status_code == 204
    again = client.post("/v1/billing/withdraw")
    assert (again.status_code, again.json()["type"].rsplit("/")[-1]) == (409, "nothing-to-withdraw")


# --- Deleting the account ---------------------------------------------------------


async def test_deleting_an_account_cancels_first_and_waits_for_it(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.open_checkouts = [{"id": "cs_open"}]
    wire.stripe_subscriptions = [{"id": "sub_1", "status": "active", "created": 1}]
    wire.fail["DELETE", "subscriptions/sub_1"] = (500, {"error": {"type": "api_error"}})
    with pytest.raises(BillingUnavailable, match="nothing was deleted"):
        await delete_account(test_session, user.id)
    assert await test_session.get(User, user.id) is not None
    # Cancelled by hand meanwhile, which is as good.
    wire.fail["DELETE", "subscriptions/sub_1"] = (404, {"error": {"code": "resource_missing"}})
    await delete_account(test_session, user.id)
    assert ("DELETE", f"subscribers/{user.id}") in [(verb, path) for verb, path, _ in wire.calls]
    assert wire.sent("POST", "checkout/sessions/cs_open/expire")
    left = await test_session.execute(select(User.id).where(User.id == user.id))
    assert left.first() is None


async def test_closing_an_account(test_session, wire, monkeypatch):
    never_paid = await _user(test_session)
    await billing.close_account(test_session, never_paid.id)
    assert wire.calls == []
    erased = await _user(test_session, stripe_customer_id="cus_erased")
    wire.fail["GET", "checkout/sessions"] = (400, {"error": {"code": "resource_missing"}})
    await billing.close_account(test_session, erased.id)
    wire.fail["GET", "checkout/sessions"] = (401, {"error": {}})
    with pytest.raises(BillingUnavailable):
        await billing.close_account(test_session, erased.id)
    wire.calls.clear()
    monkeypatch.setattr(settings, "billing_mode", "off")
    # A website subscription may still be running, and nobody could ask.
    with pytest.raises(BillingUnavailable, match="nothing was deleted"):
        await delete_account(test_session, erased.id)
    assert await test_session.get(User, erased.id) is not None
    # One of Apple's is cancelled in Apple's settings either way.
    monkeypatch.setattr(settings, "billing_mode", "test")
    apple = await _user(test_session)
    wire.reported[str(apple.id)] = {"vpt_monthly": _bought()}
    await billing.refresh(test_session, apple.id)
    wire.calls.clear()
    monkeypatch.setattr(settings, "billing_mode", "off")
    await billing.close_account(test_session, apple.id)
    assert wire.calls == []


# --- Routes -----------------------------------------------------------------------


def _signed(secret: str, body: bytes, at: float | None = None) -> str:
    sent_at = int(at or time.time())
    return f"t={sent_at},v1={hmac.new(secret.encode(), f'{sent_at}.'.encode() + body, hashlib.sha256).hexdigest()}"


async def test_paying_through_the_routes(client, test_session, wire):
    user = await _user(test_session)
    client.headers["Authorization"] = f"Bearer {create_access_token(data={'sub': str(user.id)})}"
    plan = client.get("/v1/account/plan").json()
    assert (plan["state"], plan["checkout_open"], plan["trial_available"], plan["subscriptions"]) == ("new", True, True, [])
    assert client.post("/v1/billing/checkout").json() == {"url": "https://pay.example/cs_new"}
    wire.checkouts["cs_1"] = _paid(user)
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe"), "vpt_monthly": _bought()}
    assert client.post("/v1/billing/checkout/finish", json={"session_id": "cs_1/../x"}).status_code == 422
    assert client.post("/v1/billing/checkout/finish", json={"session_id": "cs_1"}).json() == {"finished": True}
    plan = client.get("/v1/account/plan").json()
    assert plan["state"] == "trial"
    assert [found["store"] for found in plan["subscriptions"]] == ["app_store", "stripe"]
    refused = client.post("/v1/billing/checkout")
    assert (refused.status_code, refused.json()["type"].rsplit("/")[-1]) == (409, "already-subscribed")
    assert client.post("/v1/billing/portal").json() == {"url": "https://portal.example"}
    assert client.post("/v1/billing/refresh").status_code == 204


async def test_one_payment_request_at_a_time(client, test_session, wire):
    user = await _user(test_session)
    client.headers["Authorization"] = f"Bearer {create_access_token(data={'sub': str(user.id)})}"
    redis = billing_router.redis_client
    redis.held[CacheKeys.billing_lock(str(user.id))] = "another"
    for path, body in (("checkout", None), ("checkout/finish", {"session_id": "cs_1"}), ("refresh", None)):
        assert client.post(f"/v1/billing/{path}", json=body).status_code == 503
    assert wire.calls == []
    redis.held.clear()
    assert client.post("/v1/billing/refresh").status_code == client.post("/v1/billing/refresh").status_code == 204
    assert redis.held == {}
    redis.down = True
    assert client.post("/v1/billing/refresh").status_code == 503


async def test_a_lock_that_cannot_be_freed_expires(monkeypatch, wire):
    redis, user = billing_router.redis_client, SimpleNamespace(id="u")
    request = billing_router.one_at_a_time(user)
    await anext(request)
    redis.down = True
    with pytest.raises(StopAsyncIteration):
        await anext(request)


async def test_a_failed_first_charge_is_told(client, test_session, wire):
    user = await _user(test_session)
    client.headers["Authorization"] = f"Bearer {create_access_token(data={'sub': str(user.id)})}"
    ended = _bought(ends=NOW - DAY, billing_issues_detected_at=NOW - DAY)
    wire.reported[str(user.id)] = {"vpt_monthly": ended}
    await billing.refresh(test_session, user.id)
    plan = client.get("/v1/account/plan").json()
    assert (plan["state"], plan["payment_failed"], plan["trial_available"]) == ("ended", True, False)


async def test_stripe_webhook(client, test_session, wire):
    user = await _user(test_session)
    wire.checkouts["cs_1"] = _paid(user)
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe")}

    def post(event, secret="whsec", at=None):
        body = json.dumps(event).encode()
        return client.post("/v1/billing/webhooks/stripe", content=body, headers={"Stripe-Signature": _signed(secret, body, at)})

    done = {"type": "checkout.session.completed", "data": {"object": _paid(user)}}
    assert post(done, secret="wrong").status_code == 400
    assert post(done, at=time.time() - 600).status_code == 400
    assert client.post("/v1/billing/webhooks/stripe", content=b"{}", headers={"Stripe-Signature": "t=x"}).status_code == 400
    theirs = {"type": "checkout.session.completed", "data": {"object": {"id": "cs_2", "metadata": {"app": "showbook"}}}}
    assert post(theirs).status_code == post({"type": "invoice.paid"}).status_code == 200
    assert wire.calls == []
    wire.down.add("api.revenuecat.com")
    assert post(done).status_code == 503
    wire.down.clear()
    assert post(done).status_code == 200
    assert await _state(test_session, user) == "trial"


async def test_revenuecat_webhook(client, test_session, wire, monkeypatch):
    user = await _user(test_session)
    wire.reported[str(user.id)] = {"vpt_monthly": _bought()}

    def post(body: bytes, secret="rcsec", auth="Bearer hook"):
        headers = {"Authorization": auth, "X-RevenueCat-Webhook-Signature": _signed(secret, body)}
        return client.post("/v1/billing/webhooks/revenuecat", content=body, headers=headers)

    body = json.dumps({"event": {"type": "INITIAL_PURCHASE", "app_user_id": str(user.id)}}).encode()
    assert post(body, secret="wrong").status_code == post(body, auth="Bearer guess").status_code == 400
    assert post(b"not json").status_code == post(b"[]").status_code == 400
    assert post(b'{"event": {"type": "TEST", "app_user_id": "$RCAnonymousID:9"}}').status_code == 200
    assert wire.calls == []
    assert post(body).status_code == 200
    assert await _state(test_session, user) == "trial"
    monkeypatch.setattr(settings, "billing_mode", "off")
    assert post(body).status_code == client.post("/v1/billing/webhooks/stripe", content=b"{}").status_code == 503
    client.headers["Authorization"] = f"Bearer {create_access_token(data={'sub': str(user.id)})}"
    assert client.post("/v1/billing/refresh").status_code == 503


async def test_an_unreadable_answer_from_revenuecat_changes_nothing(test_session, wire):
    user = await _user(test_session)
    wire.fail["GET", f"subscribers/{user.id}"] = (200, {"unexpected": True})
    with pytest.raises(BillingUnavailable):
        await billing.refresh(test_session, user.id)


# --- Settings ---------------------------------------------------------------------

_KEYS = {
    "stripe_webhook_secret": "a",
    "revenuecat_secret_key": "b",
    "revenuecat_stripe_public_key": "c",
    "revenuecat_webhook_auth": "d",
    "revenuecat_webhook_signing_secret": "e",
}


@pytest.mark.parametrize(
    ("changes", "complaint"),
    [
        ({"stripe_secret_key": "rk_live_x"}, "not for this BILLING_MODE"),
        ({"billing_mode": "live"}, "only there"),
        ({"environment": "production"}, "only there"),
        ({"billing_mode": "live", "environment": "production"}, "not for this BILLING_MODE"),
        ({"revenuecat_webhook_auth": ""}, "needs REVENUECAT_WEBHOOK_AUTH"),
        ({}, None),
        ({"billing_mode": "live", "environment": "production", "stripe_secret_key": "rk_live_x"}, None),
    ],
)
def test_it_refuses_to_start_with_mismatched_billing_settings(changes, complaint):
    values = {"billing_mode": "test", "environment": "development", "stripe_secret_key": "rk_test_x", **_KEYS, **changes}
    if complaint is None:
        assert Settings(**values).billing_mode == values["billing_mode"]
        return
    with pytest.raises(ValueError, match=complaint) as refused:
        Settings(**values)
    assert "rk_" not in str(refused.value)
