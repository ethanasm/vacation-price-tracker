"""Paying: what RevenueCat reports becomes who may use the app. Stripe and RevenueCat are faked at the wire."""

import hashlib
import hmac
import json
import time
import uuid
from datetime import UTC, datetime, timedelta
from string import ascii_uppercase
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import parse_qsl

import httpx
import pytest
from app.clients import pinpoints, revenuecat, stripe
from app.clients.email import EmailSendError
from app.core import plans
from app.core.cache_keys import CacheKeys
from app.core.config import Settings, settings
from app.core.errors import (
    AlreadySubscribed,
    BillingClosed,
    BillingUnavailable,
    NoSubscriptionToManage,
    NothingToWithdraw,
    PaymentToFix,
)
from app.core.security import create_access_token
from app.models.feature_flag import FeatureFlag
from app.models.subscription import Subscription
from app.models.user import User
from app.routers import billing as billing_router
from app.services import billing, bundle
from app.services.account_deletion import delete_account
from app.services.accounts import as_utc, load_account, running_subscriptions, used_trial
from redis.exceptions import RedisError
from sqlalchemy import select, update

NOW = datetime.now(UTC).replace(microsecond=0)
DAY = timedelta(days=1)
STRIPE_PRODUCT = "prod_made_up_by_stripe"  # As RevenueCat names it. Its own words about the website are not used.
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
        # As read back from Stripe. It counts forints in hundredths too.
        cents_abroad = {
            "eur": 599, "gbp": 499, "czk": 12900, "dkk": 3900, "huf": 199000, "pln": 2499, "ron": 2999, "sek": 6900,
        }  # fmt: skip
        self.prices = [
            {
                "id": "price_1",
                "product": STRIPE_PRODUCT,
                "active": True,
                "currency": "usd",
                "unit_amount": 499,
                "tax_behavior": "exclusive",
                "currency_options": {name: {"unit_amount": cents, **inside} for name, cents in cents_abroad.items()},
            }
        ]
        self.invoices: list[dict] = []
        self.charges: dict[str, dict] = {}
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
        if request.method == "GET" and path == "subscriptions" and form.get("status") != "all":
            running = [found for found in self.stripe_subscriptions if found["status"] not in stripe.OVER]
            if ("GET", path) not in self.fail:
                return httpx.Response(200, json={"data": running})
        if (request.method, path) in self.fail:
            status, answer = self.fail[request.method, path]
            return httpx.Response(status, json=answer)
        if request.method == "DELETE" and path.startswith("subscriptions/"):
            for found in self.stripe_subscriptions:
                if found["id"] == path.partition("/")[2]:
                    found |= {"status": "canceled", "ended_at": int(NOW.timestamp())}
        return httpx.Response(200, json=self._body(request.method, path, form))

    def _body(self, method: str, path: str, form: dict[str, str]) -> dict:
        kind, _, rest = path.partition("/")
        if kind == "subscribers":
            return {"subscriber": {"subscriptions": self.reported.get(rest, {})}} if method == "GET" else {}
        if path == "checkout/sessions":
            if form.get("subscription"):
                return {"data": [c for c in self.checkouts.values() if c.get("subscription") == form["subscription"]]}
            return {"data": self.open_checkouts} if method == "GET" else {"id": "cs_new", "url": "https://pay.example/cs_new"}
        if path.startswith("checkout/sessions/"):
            return self.checkouts.get(path.split("/")[2], {})
        if kind == "charges":
            paid_by = [charge for charge in self.charges.values() if charge["payment_intent"] == form.get("payment_intent")]
            return self.charges[rest] if rest else {"data": paid_by}
        return {
            "prices": {"data": self.prices},
            "customers": {"id": "cus_new"},
            "subscriptions": {"data": self.stripe_subscriptions},
            # An invoice that names no subscription belongs to whichever is asked about.
            "invoices": {"data": [i for i in self.invoices if i.get("of") in (None, form.get("subscription"))]},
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


def _web(name="sub_1", *, status="trialing", started=NOW - DAY, ends=NOW + 13 * DAY, trial_ends=None, **extra) -> dict:
    """A subscription as Stripe lists it. One on trial, unless ``status`` says otherwise."""
    if status == "trialing":
        trial_ends = ends
    dates = {"trial_end": trial_ends, "cancel_at": None, "ended_at": None} | extra
    return {
        "id": name,
        "status": status,
        "livemode": True,
        "created": int(started.timestamp()),
        "start_date": int(started.timestamp()),
        "currency": "usd",
        "cancel_at_period_end": False,
        "items": {
            "data": [
                {
                    "price": {"id": "price_1"},
                    "current_period_start": int((extra.pop("period", None) or started).timestamp()),
                    "current_period_end": int(ends.timestamp()),
                }
            ]
        },
        **{k: int(v.timestamp()) if isinstance(v, datetime) else v for k, v in dates.items() if k != "period"},
    }


async def _payer(session, wire, *subscriptions, **extra) -> User:
    """Someone with these subscriptions on the website, read once."""
    user = await _user(session, stripe_customer_id="cus_1", **extra)
    wire.stripe_subscriptions = list(subscriptions)
    await billing.refresh(session, user.id)
    return user


async def _set(session, user, **values) -> None:
    await session.execute(
        update(Subscription).where(Subscription.user_id == user.id).values(**values),
        execution_options={"synchronize_session": False},
    )
    await session.commit()


async def _rows(session, user) -> dict[str, Subscription]:
    found = await session.execute(
        select(Subscription).where(Subscription.user_id == user.id).execution_options(populate_existing=True)
    )
    return {row.store: row for row in found.scalars()}


async def _state(session, user) -> str:
    return (await load_account(session, user.id)).state


# --- Reading the stores -----------------------------------------------------------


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
    user = await _user(test_session, stripe_customer_id="cus_1")
    apple = _bought(kind="normal", ends=NOW + 9 * DAY)
    web = _web(status="active", ends=NOW + 20 * DAY)
    over = apple | {"expires_date": (NOW - DAY).isoformat(), "unsubscribe_detected_at": NOW.isoformat()}
    for reported, listed, left in (
        (apple, web, ["app_store", "stripe"]),
        (over, web, ["stripe"]),
        (apple, web | {"status": "canceled", "ended_at": int(NOW.timestamp())}, ["app_store"]),
    ):
        wire.reported[str(user.id)], wire.stripe_subscriptions = {"vpt_monthly": reported}, [listed]
        await billing.refresh(test_session, user.id)
        assert await _state(test_session, user) == "subscribed"
        assert [row.store for row in await running_subscriptions(test_session, user.id)] == left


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


async def test_a_web_subscription_goes_by_stripe_and_not_by_revenuecat(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe", kind="normal", ends=NOW + 99 * DAY)}
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "new"
    wire.stripe_subscriptions = [_web()]
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["stripe"]
    assert (await _state(test_session, user), as_utc(row.expires_at)) == ("trial", NOW + 13 * DAY)
    assert (row.product_id, row.currency, row.will_renew) == ("price_1", "usd", True)
    assert await used_trial(test_session, user) == NOW - DAY


@pytest.mark.parametrize(
    ("status", "state"),
    [
        ("trialing", "subscribed"),
        ("active", "subscribed"),
        ("past_due", "ended"),
        ("unpaid", "ended"),
        ("paused", "ended"),
        ("canceled", "ended"),
        ("incomplete", "new"),
        ("incomplete_expired", "new"),
    ],
)
async def test_only_a_paid_state_opens_the_account(test_session, wire, status, state):
    user = await _payer(test_session, wire, _web(status=status, ends=NOW + 29 * DAY) | {"trial_end": None})
    assert await _state(test_session, user) == state


async def test_of_several_web_subscriptions_the_good_one_counts(test_session, wire):
    old = _web("sub_0", status="canceled", started=NOW, ended_at=NOW)
    owing = _web("sub_2", status="past_due", started=NOW - timedelta(hours=1))
    user = await _payer(test_session, wire, old, owing, _web(status="active", ends=NOW + 9 * DAY))
    assert await _state(test_session, user) == "subscribed"
    wire.stripe_subscriptions.pop()
    await billing.refresh(test_session, user.id)
    assert (await _rows(test_session, user))["stripe"].payment_failed_at is not None


@pytest.mark.parametrize(
    ("cancelled", "ends"), [({"cancel_at_period_end": True}, 13), ({"cancel_at": NOW + 5 * DAY}, 5)]
)
async def test_a_cancelled_web_subscription_runs_to_its_end(test_session, wire, cancelled, ends):
    user = await _payer(test_session, wire, _web(**cancelled))
    row = (await _rows(test_session, user))["stripe"]
    assert (as_utc(row.expires_at), row.will_renew) == (NOW + ends * DAY, False)
    assert await _state(test_session, user) == "trial"


async def test_a_customer_erased_in_stripe_has_nothing_left_to_pay(test_session, wire):
    user = await _payer(test_session, wire, _web(status="past_due"))
    wire.fail["GET", "subscriptions"] = (404, {"error": {"code": "resource_missing"}})
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["stripe"]
    assert (row.payment_failed_at, row.will_renew) == (None, False)
    wire.fail["GET", "subscriptions"] = (500, {"error": {}})
    with pytest.raises(BillingUnavailable):
        await billing.refresh(test_session, user.id)


async def test_other_products_and_stores_open_nothing(test_session, wire):
    user = await _user(test_session)
    wire.reported[str(user.id)] = {
        "showbook_monthly": _bought(),
        "vpt_monthly": _bought("promotional"),
    }
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "new"


async def test_a_failed_renewal_on_the_website_ends_access_until_it_is_paid(test_session, wire):
    user = await _payer(test_session, wire, _web(status="active", started=NOW - 30 * DAY, ends=NOW + DAY))
    assert await _state(test_session, user) == "subscribed"
    # Stripe has begun the next month, unpaid. RevenueCat still calls it healthy.
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe", kind="normal", ends=NOW + 31 * DAY)}
    failed = _web(status="past_due", started=NOW - 30 * DAY, period=NOW - timedelta(minutes=5), ends=NOW + 30 * DAY)
    wire.stripe_subscriptions = [failed]
    await billing.refresh(test_session, user.id)
    first = (await _rows(test_session, user))["stripe"].payment_failed_at
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["stripe"]
    assert await _state(test_session, user) == "ended"
    assert (as_utc(row.expires_at), row.is_trial) == (NOW - timedelta(minutes=5), False)
    assert row.payment_failed_at == first is not None
    # A retry works.
    failed["status"] = "active"
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "subscribed"
    assert (await _rows(test_session, user))["stripe"].payment_failed_at is None


async def test_a_failed_renewal_with_apple_ends_access_after_the_paid_days(test_session, wire):
    user = await _user(test_session)

    async def read(ends, failed, **extra):
        wire.reported[str(user.id)] = {
            "vpt_monthly": _bought(
                kind="normal", started=NOW - 90 * DAY, ends=ends, billing_issues_detected_at=failed, **extra
            )
        }
        await billing.refresh(test_session, user.id)
        return (await _rows(test_session, user))["app_store"]

    # Apple starts trying a day early.
    row = await read(NOW + DAY, NOW)
    assert (await _state(test_session, user), as_utc(row.payment_failed_at)) == ("subscribed", NOW)
    # Those days pass, and nobody has asked again since.
    row.expires_at, row.updated_at = NOW - timedelta(minutes=1), NOW - DAY
    await test_session.commit()
    assert await _state(test_session, user) == "ended"
    # A grace period set at Apple by mistake changes nothing.
    await read(NOW - DAY, NOW - DAY, grace_period_expires_date=NOW + 5 * DAY)
    assert await _state(test_session, user) == "ended"
    row = await read(NOW + 29 * DAY, None)
    assert (await _state(test_session, user), row.payment_failed_at) == ("subscribed", None)
    # Apple gave up long ago, so there is nothing left to fix.
    row = await read(NOW - 61 * DAY, NOW - 61 * DAY)
    assert (await _state(test_session, user), row.payment_failed_at, row.will_renew) == ("ended", None, False)


async def test_a_failed_first_charge_ends_access_with_the_trial(test_session, wire):
    ended = NOW - timedelta(hours=1)
    user = await _payer(test_session, wire, _web(ends=ended))
    # The trial is over and Stripe hasn't said yet if the charge worked.
    assert await _state(test_session, user) == "trial"
    after = {"period": ended, "trial_ends": ended, "ends": NOW + 30 * DAY}
    wire.stripe_subscriptions = [_web(status="past_due", **after)]
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["stripe"]
    assert (await _state(test_session, user), as_utc(row.expires_at), row.is_trial) == ("ended", ended, True)
    # The card works after all.
    wire.stripe_subscriptions = [_web(status="active", **after)]
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "subscribed"


async def test_a_failed_first_charge_with_apple_ends_access_with_the_trial(test_session, wire):
    user = await _user(test_session)
    ended = NOW - timedelta(hours=1)
    wire.reported[str(user.id)] = {"vpt_monthly": _bought(ends=ended)}
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "trial"
    wire.reported[str(user.id)] = {"vpt_monthly": _bought(kind="normal", ends=ended, billing_issues_detected_at=ended)}
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["app_store"]
    assert (await _state(test_session, user), row.is_trial) == ("ended", True)


def _charge(**extra) -> dict:
    return {"id": "ch_1", "payment_intent": "pi_1", "refunded": True, "disputed": False, "customer": "cus_1"} | extra


def _cancelled(wire) -> list[str]:
    return [path for verb, path, _ in wire.calls if verb == "DELETE"]


@pytest.mark.parametrize("kind", ["payment_intent", "charge"])
@pytest.mark.parametrize("sign", ["refunded", "disputed"])
async def test_a_refund_only_revenuecat_told_us_of_is_looked_up(test_session, wire, sign, kind):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe", kind="normal", refunded_at=NOW)}
    given_back, since = _web("sub_refunded", status="active"), _web("sub_since", status="active", started=NOW + DAY)
    wire.stripe_subscriptions = [given_back]
    wire.invoices = [_invoice(499, kind) | {"of": "sub_refunded"}]
    wire.invoices[0]["payments"]["data"][0]["payment"][kind] = {"charge": "ch_1", "payment_intent": "pi_1"}[kind]
    # Part of the money, say: Stripe knows nothing of a full refund or a dispute.
    wire.charges["ch_1"] = _charge(refunded=False)
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "subscribed"
    wire.charges["ch_1"] = _charge(refunded=False) | {sign: True}
    for _ in range(2):
        await billing.refresh(test_session, user.id)
        assert await _state(test_session, user) == "ended"
    wire.stripe_subscriptions.append(since)
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "subscribed"
    assert _cancelled(wire) == ["subscriptions/sub_refunded"]


async def test_a_payment_that_names_no_charge_was_not_given_back(wire):
    wire.invoices = [{"amount_paid": 499, "payments": {"data": []}}]
    assert not await stripe.given_back("sub_1")


async def test_a_refund_ends_access_while_revenuecat_is_busy_and_stripe_cannot_cancel(test_session, wire, naps):
    user = await _payer(test_session, wire, _web("sub_1", status="active"))
    # The next month's invoice may be open already, and must not be charged either.
    wire.invoices, wire.charges["ch_1"] = [_invoice(0) | {"of": "sub_1"}, _invoice(499) | {"of": "sub_1"}], _charge()
    wire.fail = {("DELETE", "subscriptions/sub_1"): (500, {}), ("POST", "receipts"): (429, {"code": 7638})}
    refunded = _event("charge.refunded", _charge())
    asked = len([path for _, path, _ in wire.calls if path.startswith("subscribers/")])
    with pytest.raises(BillingUnavailable):
        await billing.apply_stripe_event(test_session, refunded)
    assert await _state(test_session, user) == "ended"
    assert len([path for _, path, _ in wire.calls if path.startswith("subscribers/")]) == asked
    # Nothing opens it again: not RevenueCat's word, and not a late payment event.
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe", kind="normal")}
    with pytest.raises(BillingUnavailable):
        await billing.refresh(test_session, user.id)
    billed = {"metadata": _labelled(user)["metadata"], "subscription": "sub_1"}
    paid = _event("invoice.paid", {"parent": {"subscription_details": billed}})
    del wire.fail["DELETE", "subscriptions/sub_1"]
    with pytest.raises(BillingUnavailable):
        await billing.apply_stripe_event(test_session, paid)
    assert await _state(test_session, user) == "ended"
    assert wire.stripe_subscriptions[0]["status"] == "canceled"
    # RevenueCat hears of it once it has time, and the old charge doesn't end what was bought since.
    wire.fail.clear()
    await billing.apply_stripe_event(test_session, refunded)
    row = (await _rows(test_session, user))["stripe"]
    assert (row.untold_since, row.telling_until) == (None, None)
    wire.stripe_subscriptions.append(_web("sub_since", status="active", started=NOW))
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["stripe"]
    assert (await _state(test_session, user), row.subscription_id, row.refunded_at) == ("subscribed", "sub_since", None)


@pytest.mark.parametrize("change", [{"refunded": False}, {"id": "ch_old", "payment_intent": "pi_old"}])
async def test_part_of_the_money_or_an_earlier_month_ends_nothing(test_session, wire, caplog, change):
    user = await _payer(test_session, wire, _web("sub_1", status="active"))
    charge = _charge(**change)
    wire.invoices, wire.charges[charge["id"]] = [_invoice(499)], charge
    await billing.apply_stripe_event(test_session, _event("charge.refunded", charge | {"refunded": True}))
    assert await _state(test_session, user) == "subscribed"
    assert _cancelled(wire) == wire.sent("POST", "receipts") == []
    assert [record.event for record in caplog.records] == ["billing.refund.ignored"]


async def test_a_refund_from_apple_ends_access(test_session, wire):
    user = await _user(test_session)
    refunded = _bought(kind="normal", refunded_at=NOW - timedelta(minutes=1), billing_issues_detected_at=NOW)
    wire.reported[str(user.id)] = {"vpt_monthly": refunded}
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["app_store"]
    assert (await _state(test_session, user), row.will_renew, row.payment_failed_at) == ("ended", False, None)


async def test_one_store_is_read_while_the_other_is_down(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions, wire.checkouts["cs_1"] = [_web()], _paid(user)
    wire.reported[str(user.id)] = {"vpt_monthly": _bought(kind="normal", ends=NOW + 9 * DAY)}
    wire.down.add("api.revenuecat.com")
    # Someone who just paid by card gets in, and a card that fails locks.
    assert await billing.finish_checkout(test_session, "cs_1", user.id)
    assert await _state(test_session, user) == "trial"
    wire.stripe_subscriptions = [_web(status="past_due")]
    with pytest.raises(BillingUnavailable):
        await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "ended"
    with pytest.raises(BillingUnavailable):
        await billing.start_checkout(test_session, user.id)
    # Apple's word counts while Stripe is down, and the website's row stays as it was.
    wire.down = {"api.stripe.com"}
    with pytest.raises(BillingUnavailable):
        await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "subscribed"
    assert (await _rows(test_session, user))["stripe"].payment_failed_at is not None


async def test_an_apple_payment_nobody_lists_any_more_stops_counting_as_open(test_session, wire):
    user = await _user(test_session)
    row = Subscription(
        user_id=user.id, store="app_store", product_id="vpt_monthly", is_trial=False,
        period_started_at=NOW - 91 * DAY, expires_at=NOW - 61 * DAY, payment_failed_at=NOW - 59 * DAY,
    )  # fmt: skip
    test_session.add(row)
    await test_session.commit()
    with pytest.raises(PaymentToFix):
        await billing.start_checkout(test_session, user.id)
    row.payment_failed_at = NOW - 60 * DAY
    await test_session.commit()
    assert await billing.start_checkout(test_session, user.id)


async def test_a_second_web_subscription_has_its_own_country(test_session, wire):
    user = await _subscriber(test_session, wire, country="US", currency="usd")
    await billing.refresh(test_session, user.id)
    assert (await _rows(test_session, user))["stripe"].country == "US"
    # Bought a day later, and the news that arrives is still about the old one.
    old = _web(status="canceled", ended_at=NOW, metadata={"app": "vpt", "server": SERVER, "app_user_id": str(user.id)})
    wire.stripe_subscriptions = [old, _web("sub_2", started=NOW)]
    await billing.apply_stripe_event(test_session, _event("customer.subscription.updated", old))
    assert (await _rows(test_session, user))["stripe"].country is None
    address = {"address": {"country": "DE"}}
    wire.checkouts["cs_2"] = _paid(user, subscription="sub_2", customer_details=address)
    await billing.apply_stripe_event(test_session, _event("customer.subscription.updated", old))
    assert (await _rows(test_session, user))["stripe"].country == "DE"


async def test_the_country_is_asked_for_again_when_stripe_did_not_say(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions, wire.fail["GET", "checkout/sessions"] = [_web()], (500, {})
    with pytest.raises(BillingUnavailable):
        await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "trial"
    wire.fail.clear()
    wire.checkouts["cs_1"] = _paid(user, customer_details={"address": {"country": "FR"}})
    await billing.refresh(test_session, user.id)
    assert (await _rows(test_session, user))["stripe"].country == "FR"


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
    def row(user, ends, read, failed=None):
        return Subscription(
            user_id=user.id, store="app_store", product_id="vpt_monthly", is_trial=False,
            period_started_at=NOW - 30 * DAY, expires_at=ends, updated_at=read, payment_failed_at=failed,
        )  # fmt: skip

    users = [await _user(test_session) for _ in range(6)]
    hour = timedelta(hours=1)
    test_session.add_all(
        [
            row(users[0], NOW - hour, NOW - 2 * hour),  # ended since it was read
            row(users[1], NOW + 9 * DAY, NOW - 21 * hour),  # not read today
            row(users[2], NOW - 9 * DAY, NOW - 2 * DAY, NOW - 9 * DAY),  # may still be paid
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
    user = await _user(test_session)
    wire.reported[str(user.id)] = {"vpt_monthly": _bought(billing_issues_detected_at=NOW)}
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["app_store"]
    assert (await _state(test_session, user), as_utc(row.expires_at)) == ("trial", NOW + 13 * DAY)
    assert row.payment_failed_at is not None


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
    ended = _web("sub_0", status="canceled", started=NOW - 40 * DAY, ends=NOW - 26 * DAY, ended_at=NOW - 26 * DAY)
    user = await _payer(test_session, wire, ended, _web("sub_declined", status="incomplete"))
    wire.open_checkouts = [{"id": "cs_old"}]
    # The open page was paid or closed a moment ago.
    wire.fail["POST", "checkout/sessions/cs_old/expire"] = (400, {"error": {"type": "invalid_request_error"}})
    await billing.start_checkout(test_session, user.id)
    assert "subscription_data[trial_period_days]" not in wire.sent("POST", "checkout/sessions")[0]
    assert wire.sent("POST", "customers") == []
    assert [path for verb, path, _ in wire.calls if verb == "DELETE"] == ["subscriptions/sub_declined"]


@pytest.mark.parametrize("country", ["US", "CA"])
async def test_nothing_new_is_sold_while_a_payment_can_still_be_fixed(test_session, wire, country):
    # Not known here yet: the failure is read from Stripe first.
    web = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions = [_web(status="past_due")]
    apple = await _user(test_session)
    wire.reported[str(apple.id)] = {
        "vpt_monthly": _bought(kind="normal", ends=NOW - DAY, billing_issues_detected_at=NOW - DAY)
    }
    for user in (web, apple):
        with pytest.raises(PaymentToFix):
            await billing.start_checkout(test_session, user.id, country)
    assert wire.sent("POST", "checkout/sessions") == []
    assert [path for verb, path, _ in wire.calls if verb == "DELETE"] == []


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
    wire.stripe_subscriptions = [_web()]
    with pytest.raises(AlreadySubscribed):
        await billing.start_checkout(test_session, user.id)
    assert await _state(test_session, user) == "trial"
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
    user, other = await _user(test_session, stripe_customer_id="cus_1"), await _user(test_session)
    wire.stripe_subscriptions = [_web()]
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
    assert wire.sent("POST", "receipts")[0] == {"app_user_id": str(user.id), "fetch_token": "sub_1"}


def _event(kind: str, about: dict) -> dict:
    return {"type": kind, "data": {"object": about}}


def _labelled(user, **extra) -> dict:
    return _web(**extra) | {"metadata": {"app": "vpt", "server": SERVER, "app_user_id": str(user.id)}}


async def test_a_subscription_paid_for_a_deleted_account_is_cancelled(test_session, wire, monkeypatch, caplog):
    gone = User(id=uuid.uuid4(), email="gone@example.com")
    await billing.apply_stripe_event(test_session, _event("customer.subscription.created", _labelled(gone)))
    assert wire.sent("POST", "receipts") == []
    assert [path for verb, path, _ in wire.calls if verb == "DELETE"] == ["subscriptions/sub_1"]
    # What deleting an account leaves behind is no news.
    caplog.clear()
    over = _labelled(gone, status="canceled")
    await billing.apply_stripe_event(test_session, _event("customer.subscription.deleted", over))
    assert caplog.records == []
    # Deleted between the look and the lock.
    user = await _user(test_session)
    wire.checkouts["cs_1"] = _paid(user)
    monkeypatch.setattr(billing, "refresh", AsyncMock(return_value=False))
    assert not await billing.finish_checkout(test_session, "cs_1", user.id)
    assert len(wire.sent("DELETE", "subscriptions/sub_1")) == 2


async def test_a_checkout_is_not_done_until_stripe_lists_it(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.checkouts["cs_1"] = _paid(user)
    with pytest.raises(BillingUnavailable):
        await billing.finish_checkout(test_session, "cs_1", user.id)
    # An earlier subscription, long over, is not this one.
    wire.stripe_subscriptions = [_web("sub_0", status="canceled", started=NOW - 40 * DAY, ended_at=NOW - 10 * DAY)]
    with pytest.raises(BillingUnavailable):
        await billing.finish_checkout(test_session, "cs_1", user.id)
    # The page for that earlier one, opened again, has nothing left to do.
    wire.checkouts["cs_1"] = _paid(user, created=int((NOW - 41 * DAY).timestamp()))
    assert await billing.finish_checkout(test_session, "cs_1", user.id)


async def test_finishing_does_not_wait_for_revenuecat_to_hear_of_it(test_session, wire, monkeypatch):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.checkouts["cs_1"], wire.stripe_subscriptions = _paid(user), [_web()]
    wire.fail["POST", "receipts"] = (500, {})
    assert await billing.finish_checkout(test_session, "cs_1", user.id)
    # The webhook does, unless RevenueCat has a reason to refuse.
    created = _event("customer.subscription.created", _labelled(user))
    with pytest.raises(BillingUnavailable):
        await billing.apply_stripe_event(test_session, created)
    wire.fail["POST", "receipts"] = (400, {"code": 7103})
    await billing.apply_stripe_event(test_session, created)
    monkeypatch.setattr(settings, "billing_mode", "off")
    with pytest.raises(BillingClosed):
        await billing.finish_checkout(test_session, "cs_1", user.id)


@pytest.fixture
def naps(test_session, monkeypatch) -> list[float]:
    """The waits asked for, without the waiting. No database connection may be held during one."""
    waits: list[float] = []

    async def sleep(seconds: float) -> None:
        assert not test_session.in_transaction()
        waits.append(seconds)

    monkeypatch.setattr(billing.asyncio, "sleep", sleep)
    return waits


@pytest.mark.parametrize("status", [409, 429])
async def test_a_busy_revenuecat_is_told_again(test_session, wire, naps, status):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.checkouts["cs_1"], wire.stripe_subscriptions = _paid(user), [_web()]
    wire.fail["POST", "receipts"] = (status, {"code": 7638})
    # The buyer is looking at the page, and isn't kept waiting.
    assert await billing.finish_checkout(test_session, "cs_1", user.id)
    assert (naps, len(wire.sent("POST", "receipts"))) == ([], 1)
    created = _event("customer.subscription.created", _labelled(user))
    with pytest.raises(BillingUnavailable):
        await billing.apply_stripe_event(test_session, created)
    assert (naps, len(wire.sent("POST", "receipts"))) == ([1, 3], 4)
    assert (await _rows(test_session, user))["stripe"].untold_since is not None
    # The recheck tells it too, but not while somebody may still be at it.
    assert await billing.untold(test_session) == []
    await _set(test_session, user, untold_since=NOW - timedelta(hours=1))
    assert await billing.untold(test_session) == [(user.id, "sub_1")]
    wire.fail.clear()
    await billing.report_again(test_session, user.id, "sub_1")
    assert (await _rows(test_session, user))["stripe"].untold_since is None


@pytest.mark.parametrize(("header", "waits"), [("4", [4, 4]), ("60", []), ("soon", [1, 3])])
async def test_revenuecat_may_ask_for_a_longer_wait(test_session, wire, naps, monkeypatch, header, waits):
    user = await _payer(test_session, wire, _web())
    answer = wire.answer
    busy = httpx.Response(429, json=["odd"], headers={"Retry-After": header})
    monkeypatch.setattr(wire, "answer", lambda request: busy if request.url.path.endswith("receipts") else answer(request))
    with pytest.raises(BillingUnavailable):
        await billing.apply_stripe_event(test_session, _event("customer.subscription.updated", _labelled(user)))
    assert naps == waits


async def test_a_report_waits_for_the_one_before_it(test_session, wire, naps, monkeypatch):
    user = await _payer(test_session, wire, _web())
    await _set(test_session, user, telling_until=datetime.now(UTC) + timedelta(minutes=1))
    created = _event("customer.subscription.created", _labelled(user))
    with pytest.raises(BillingUnavailable):
        await billing.apply_stripe_event(test_session, created)
    assert (sum(naps), wire.sent("POST", "receipts")) == (billing.REPORT_LIMIT, [])
    assert (await _rows(test_session, user))["stripe"].untold_since is not None
    # The other one finishes meanwhile.
    other = await _turn(test_session, user)

    async def finish(_seconds: float) -> None:
        await billing._finish_report(test_session, user.id, other, told=True)
        # What the waiting one has to say is news to RevenueCat still.
        assert (await _rows(test_session, user))["stripe"].untold_since is not None
        await test_session.commit()

    monkeypatch.setattr(billing.asyncio, "sleep", finish)
    await billing.apply_stripe_event(test_session, created)
    row = (await _rows(test_session, user))["stripe"]
    assert (len(wire.sent("POST", "receipts")), row.untold_since, row.telling_until) == (1, None, None)


async def _turn(session, user) -> datetime:
    await _set(session, user, telling_until=None)
    return await billing._start_report(session, user.id)


async def test_a_turn_that_ran_out_is_not_given_back(test_session, wire):
    user = await _payer(test_session, wire, _web())
    slow = await _turn(test_session, user)
    await _set(test_session, user, telling_until=NOW - timedelta(minutes=1))
    now = await billing._start_report(test_session, user.id)
    await billing._finish_report(test_session, user.id, slow, told=True)
    row = (await _rows(test_session, user))["stripe"]
    assert as_utc(row.telling_until) == now + billing.REPORT_HELD
    assert as_utc(row.untold_since) == now


async def test_news_that_could_not_be_read_is_told_later(test_session, wire):
    user = await _payer(test_session, wire, _web())
    wire.fail["GET", f"subscribers/{user.id}"] = (429, {})
    for kind, status in (("created", "trialing"), ("deleted", "canceled")):
        await _set(test_session, user, untold_since=None)
        event = _event(f"customer.subscription.{kind}", _labelled(user, status=status))
        with pytest.raises(BillingUnavailable):
            await billing.apply_stripe_event(test_session, event)
        assert (await _rows(test_session, user))["stripe"].untold_since is not None


async def test_a_refund_while_only_revenuecat_is_busy(test_session, wire, naps):
    user = await _payer(test_session, wire, _web(status="active"))
    wire.invoices, wire.charges["ch_1"] = [_invoice(499)], _charge()
    wire.fail["POST", "receipts"] = (429, {"code": 7638})
    with pytest.raises(BillingUnavailable):
        await billing.apply_stripe_event(test_session, _event("charge.refunded", _charge()))
    assert (await _state(test_session, user), _cancelled(wire), naps) == ("ended", ["subscriptions/sub_1"], [1, 3])


@pytest.mark.parametrize(("code", "state"), [("resource_missing", "ended"), ("api_key_expired", "subscribed")])
async def test_a_refund_for_a_customer_erased_in_stripe(test_session, wire, code, state):
    user = await _payer(test_session, wire, _web(status="active"))
    wire.charges["ch_1"] = _charge()
    wire.fail["GET", "subscriptions"] = (400, {"error": {"code": code}})
    refunded = _event("charge.refunded", _charge())
    if state == "ended":
        await billing.apply_stripe_event(test_session, refunded)
    else:
        with pytest.raises(BillingUnavailable):
            await billing.apply_stripe_event(test_session, refunded)
    assert await _state(test_session, user) == state


async def test_of_two_running_ones_each_refund_is_looked_up(test_session, wire):
    older, newer = _web("sub_older", status="active"), _web("sub_newer", status="active", started=NOW)
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions, wire.invoices, wire.charges["ch_1"] = [older, newer], [_invoice(499)], _charge()
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "ended"
    assert _cancelled(wire) == ["subscriptions/sub_older", "subscriptions/sub_newer"]


async def test_a_refunded_one_stays_closed_after_the_other_ended(test_session, wire):
    over, given_back = _web("sub_over", status="canceled", ended_at=NOW), _web("sub_back", status="active", started=NOW)
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions, wire.invoices, wire.charges["ch_1"] = [over, given_back], [_invoice(499)], _charge()
    await billing.refresh(test_session, user.id)
    assert (await _state(test_session, user), _cancelled(wire)) == ("ended", ["subscriptions/sub_back"])


async def test_nothing_is_reported_without_a_website_subscription(test_session, wire, monkeypatch):
    user = await _user(test_session)
    over = _labelled(user, status="canceled")
    await billing.apply_stripe_event(test_session, _event("customer.subscription.deleted", over))
    assert wire.sent("POST", "receipts") == []
    monkeypatch.setattr(settings, "billing_mode", "off")
    assert await billing.untold(test_session) == []


def _portal(**features: bool) -> dict:
    return {
        "id": "bpc_vpt",
        "metadata": {"app": "vpt"},
        "features": {name: {"enabled": on} for name, on in features.items()},
    }


@pytest.mark.parametrize("refused", [False, True])
@pytest.mark.parametrize(
    "older",
    [
        {"invoice_history": True, "browser_binding": True},
        {"invoice_history": False, "browser_binding": True},
        {"invoice_history": True},
    ],
)
async def test_older_portal_settings_lose_the_invoice_list_and_the_browser_lock(test_session, wire, older, refused):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.configurations = [_portal(**older)]
    path = "billing_portal/configurations/bpc_vpt"
    if refused:
        wire.fail["POST", path] = (400, {"error": {}})
    assert await billing.open_portal(test_session, user.id) == "https://portal.example"
    # Every feature is sent, so none is left to how Stripe treats a missing one.
    assert wire.sent("POST", path) == [
        {
            "features[subscription_cancel][enabled]": "true",
            "features[subscription_cancel][mode]": "at_period_end",
            "features[payment_method_update][enabled]": "true",
            "features[invoice_history][enabled]": "false",
            "features[browser_binding][enabled]": "false",
        }
    ]
    assert wire.sent("POST", "billing_portal/sessions")[0]["configuration"] == "bpc_vpt"


async def test_portal_settings_without_the_browser_lock_are_left_alone(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    missing = _portal(invoice_history=False)
    for older in (missing, missing | {"features": missing["features"] | {"browser_binding": None}}):
        wire.configurations = [older]
        assert await billing.open_portal(test_session, user.id) == "https://portal.example"
    assert wire.sent("POST", "billing_portal/configurations/bpc_vpt") == []


async def test_the_portal_uses_this_apps_own_settings(test_session, wire, monkeypatch):
    user = await _user(test_session)
    with pytest.raises(NoSubscriptionToManage):
        await billing.open_portal(test_session, user.id)
    user.stripe_customer_id = "cus_1"
    await test_session.commit()
    wire.configurations = [{"id": "bpc_showbook", "metadata": {"app": "showbook"}}]
    assert await billing.open_portal(test_session, user.id) == "https://portal.example"
    assert wire.sent("POST", "billing_portal/sessions")[0]["return_url"].endswith("/trips/settings?from=billing")
    [made] = wire.sent("POST", "billing_portal/configurations")
    assert made["features[subscription_cancel][mode]"] == "at_period_end"
    assert made["features[browser_binding][enabled]"] == "false"
    assert made["features[invoice_history][enabled]"] == "false"
    wire.configurations.append(_portal(subscription_cancel=True, invoice_history=False, browser_binding=False))
    await billing.open_portal(test_session, user.id)
    assert wire.sent("POST", "billing_portal/configurations/bpc_vpt") == []
    assert [form["configuration"] for form in wire.sent("POST", "billing_portal/sessions")] == ["bpc_new", "bpc_vpt"]
    monkeypatch.setattr(settings, "billing_mode", "off")
    with pytest.raises(BillingClosed):
        await billing.open_portal(test_session, user.id)


# --- The EU and the UK --------------------------------------------------------------


@pytest.mark.parametrize(("country", "currency"), [(None, "usd"), ("US", "usd"), ("DE", "eur"), ("SE", "sek"), ("HU", "huf"), ("GB", "gbp")])
async def test_checkout_is_in_the_visitors_money(test_session, wire, country, currency):
    user = await _user(test_session)
    await billing.start_checkout(test_session, user.id, country)
    [form] = wire.sent("POST", "checkout/sessions")
    assert form["currency"] == currency


@pytest.mark.parametrize(
    ("mode", "country", "sold"),
    [
        ("test", None, True),
        ("test", "GB", True),
        *[(mode, country, False) for mode in ("test", "live") for country in ("AU", "NO", "CA", "XX", "T1")],
        ("live", "US", True),
        *[("live", country, False) for country in ("DE", "RE", "GB", "PR", "us", None)],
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


def test_real_money_comes_from_the_us_alone():
    everywhere = [a + b for a in ascii_uppercase for b in ascii_uppercase] + ["XX", "T1", "", None]
    assert {country for country in everywhere if plans.sold_in(country, live=True)} == {"US"}


async def test_a_payer_gets_in_from_anywhere(test_session, wire):
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions = [_web(status="active")]
    with pytest.raises(AlreadySubscribed):
        await billing.start_checkout(test_session, user.id, "AU")


async def test_a_sale_to_an_address_we_dont_sell_to_is_reported(test_session, wire, caplog):
    user = await _subscriber(test_session, wire, country="CA", currency="usd")
    assert await _state(test_session, user) == "trial"
    (said,) = [r for r in caplog.records if getattr(r, "event", "") == "billing.checkout.not_sold_here"]
    # The country finds the sale in our own table, so the log names nobody.
    assert (said.country, hasattr(said, "user_id")) == ("CA", False)
    assert (await _rows(test_session, user))["stripe"].country == "CA"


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


async def _subscriber(session, wire, *, country="DE", currency="eur") -> User:
    user = await _user(session, stripe_customer_id=f"cus_{uuid.uuid4().hex}")
    wire.checkouts["cs_1"] = _paid(user, currency=currency, customer_details={"address": {"country": country}})
    wire.stripe_subscriptions = [_web(currency=currency)]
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
    paid = {"status": "active", "started": NOW - 14 * DAY, "trial_ends": NOW, "currency": "gbp"}
    wire.stripe_subscriptions = [_web(period=NOW, ends=NOW + 30 * DAY, **paid)]
    await billing.refresh(test_session, user.id)
    row = (await _rows(test_session, user))["stripe"]
    assert as_utc(row.withdraw_until).date() == (NOW + 15 * DAY).date()
    first = row.withdraw_until
    # Neither another reading nor the next month's payment starts them again.
    wire.stripe_subscriptions = [_web(period=NOW + 30 * DAY, ends=NOW + 60 * DAY, **paid)]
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


@pytest.mark.parametrize(("country", "currency"), [(None, "gbp"), ("US", "eur"), ("FR", "usd"), ("RE", "usd"), ("SE", "sek"), ("PL", "usd"), ("US", "ron")])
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
        _web("sub_0", status="canceled", started=NOW - 9 * DAY),
        _web("sub_1", status="canceled"),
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
    assert [call.args for call in tell.await_args_list] == [(str(user.id), "sub_1")]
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


async def test_after_a_withdrawal_the_account_stays_closed(test_session, wire, mail):
    user = await _subscriber(test_session, wire)
    # RevenueCat may go on calling it healthy for hours.
    wire.reported[str(user.id)] = {STRIPE_PRODUCT: _bought("stripe")}
    await billing.withdraw(test_session, user.id)
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "ended"
    with pytest.raises(NothingToWithdraw):
        await billing.withdraw(test_session, user.id)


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
    wire.stripe_subscriptions = [_web(status="active")]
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


async def test_closing_an_account(test_session, wire, monkeypatch, caplog):
    # Opening the iPhone's subscribe screen is enough to be known at RevenueCat.
    never_paid = await _user(test_session)
    forget = ("DELETE", f"subscribers/{never_paid.id}")
    await billing.close_account(test_session, never_paid.id)
    assert [call[:2] for call in wire.calls] == [forget]
    wire.fail[forget] = (503, {})
    wire.calls.clear()
    await billing.close_account(test_session, never_paid.id)
    assert forget in [call[:2] for call in wire.calls]
    assert "billing.close.not_forgotten" in [getattr(record, "event", None) for record in caplog.records]
    wire.calls.clear()
    monkeypatch.setattr(settings, "billing_mode", "off")
    await billing.close_account(test_session, never_paid.id)
    assert wire.calls == []
    monkeypatch.setattr(settings, "billing_mode", "test")
    erased = await _user(test_session, stripe_customer_id="cus_erased")
    wire.fail["GET", "checkout/sessions"] = (400, {"error": {"code": "resource_missing"}})
    await billing.close_account(test_session, erased.id)
    wire.fail["GET", "checkout/sessions"] = (401, {"error": {}})
    with pytest.raises(BillingUnavailable):
        await billing.close_account(test_session, erased.id)
    # Somebody who has paid stays until RevenueCat has answered.
    wire.fail["GET", "checkout/sessions"] = (400, {"error": {"code": "resource_missing"}})
    wire.fail["DELETE", f"subscribers/{erased.id}"] = (503, {})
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
    wire.stripe_subscriptions = [_web()]
    wire.reported[str(user.id)] = {"vpt_monthly": _bought()}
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
    user = await _user(test_session, stripe_customer_id="cus_1")
    wire.stripe_subscriptions = [_web(currency="eur")]
    wire.checkouts["cs_1"] = _paid(user, customer_details={"address": {"country": "DE"}})

    def post(event, secret="whsec", at=None):
        body = json.dumps(event).encode()
        return client.post("/v1/billing/webhooks/stripe", content=body, headers={"Stripe-Signature": _signed(secret, body, at)})

    def event(kind, subscription):
        return _event(f"customer.subscription.{kind}", subscription)

    bought = event("created", _labelled(user))
    assert post(bought, secret="wrong").status_code == 400
    assert post(bought, at=time.time() - 600).status_code == 400
    assert client.post("/v1/billing/webhooks/stripe", content=b"{}", headers={"Stripe-Signature": "t=x"}).status_code == 400
    theirs = _web() | {"metadata": {"app": "showbook", "app_user_id": str(user.id)}}
    # Another server on the same sandbox: its account is there, not here.
    elsewhere = _web() | {"metadata": {"app": "vpt", "server": "https://other.example", "app_user_id": str(user.id)}}
    for ignored in (
        event("created", theirs),
        event("created", elsewhere),
        {"type": "invoice.paid"},
        _event("invoice.paid", {"parent": {"subscription_details": {"metadata": {"app": "showbook"}, "subscription": "sub_9"}}}),
        _event("charge.refunded", _charge(customer="cus_showbook")),
        {"type": "customer.created", "data": {"object": _labelled(user)}},
    ):
        assert post(ignored).status_code == 200
    assert wire.calls == []
    wire.down.add("api.stripe.com")
    assert post(bought).status_code == 503
    wire.down.clear()
    assert post(bought).status_code == 200
    assert await _state(test_session, user) == "trial"
    # The country comes from the checkout, for someone who never came back from Stripe's page.
    assert (await _rows(test_session, user))["stripe"].country == "DE"
    assert wire.sent("POST", "receipts")[0]["fetch_token"] == "sub_1"
    # The event is old news: what counts is what Stripe says now.
    wire.stripe_subscriptions = [_web(status="past_due")]
    assert post(event("updated", _labelled(user, status="active"))).status_code == 200
    assert await _state(test_session, user) == "ended"
    receipts = len(wire.sent("POST", "receipts"))
    assert post(event("updated", _labelled(user, status="past_due"))).status_code == 200
    assert len(wire.sent("POST", "receipts")) == receipts
    # Paid after all.
    wire.stripe_subscriptions = [_web(status="active")]
    billed = {"metadata": _labelled(user)["metadata"], "subscription": "sub_1"}
    assert post(_event("invoice.paid", {"parent": {"subscription_details": billed}})).status_code == 200
    assert await _state(test_session, user) == "subscribed"
    wire.stripe_subscriptions = [_web(status="canceled")]
    assert post(event("deleted", _labelled(user, status="canceled"))).status_code == 200
    assert len(wire.sent("POST", "receipts")) == receipts + 2
    assert await _state(test_session, user) == "ended"
    assert (await _rows(test_session, user))["stripe"].payment_failed_at is None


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


@pytest.mark.asyncio
@pytest.mark.parametrize(("places", "level"), [(2, "INFO"), (1, "WARNING")])
async def test_a_test_purchase_in_production_is_reported(test_session, wire, monkeypatch, caplog, places, level):
    caplog.set_level("INFO")
    monkeypatch.setattr(plans, "TEST_PURCHASE_ACCOUNTS", places)
    user = await _user(test_session)
    wire.reported = {str(user.id): {"vpt_monthly": _bought(is_sandbox=True)}}
    await billing.refresh(test_session, user.id)
    monkeypatch.setattr(settings, "environment", "production")
    await billing.refresh(test_session, user.id)
    (said,) = [r for r in caplog.records if getattr(r, "event", "") == "billing.test_purchase"]
    assert (said.levelname, said.accounts, said.full) == (level, 1, places == 1)


# --- Telling Pinpoints that a plan ended early --------------------------------------


@pytest.fixture
def told(monkeypatch):
    """When Pinpoints was told that a plan ended, and the sooner end of what is left."""
    sent = []
    monkeypatch.setattr(settings, "pinpoints_token", "t" * 32)
    monkeypatch.setattr(settings, "pinpoints_email_secret", "s" * 32)
    monkeypatch.setattr(pinpoints, "tell_ended", lambda _hash, at, until: sent.append((at, until)))
    real = bundle.tell_ended

    async def after_the_commit(session, before):
        assert not session.in_transaction()
        await real(session, before)

    monkeypatch.setattr(bundle, "tell_ended", after_the_commit)
    return sent


async def test_a_failed_payment_is_told_once_and_a_renewal_or_cancelling_is_not(test_session, wire, told):
    user = await _payer(test_session, wire, _web(status="active"), google_email="me@gmail.com")
    for good in (_web(status="active", ends=NOW + 40 * DAY), _web(status="active", ends=NOW + 40 * DAY, cancel_at_period_end=True)):
        wire.stripe_subscriptions = [good]
        await billing.refresh(test_session, user.id)
    assert told == []
    wire.stripe_subscriptions = [_web(status="past_due")]
    for _ in range(2):
        await billing.refresh(test_session, user.id)
    assert told == [(pytest.approx(time.time(), abs=5), None)]


async def test_a_second_running_subscription_still_includes_it(test_session, wire, told):
    user = await _payer(test_session, wire, _web(status="active"), google_email="me@gmail.com")
    wire.reported[str(user.id)] = {"vpt_monthly": _bought(kind="normal")}
    wire.stripe_subscriptions = [_web(status="past_due")]
    await billing.refresh(test_session, user.id)
    assert (await _state(test_session, user), told) == ("subscribed", [])


async def test_a_trial_that_outlasts_a_paid_plan_sets_the_end(test_session, wire, told):
    user = await _payer(test_session, wire, _web(), google_email="me@gmail.com")
    paid = _bought(kind="normal", ends=NOW + 5 * DAY, unsubscribe_detected_at=NOW)
    wire.reported[str(user.id)] = {"vpt_monthly": paid}
    await billing.refresh(test_session, user.id)
    answer = await bundle.entitlement(test_session, bundle.email_hash("me@gmail.com"))
    assert (answer.access_until, told) == (int((NOW + 13 * DAY).timestamp()), [])


@pytest.mark.parametrize("refund", [False, True])
async def test_what_still_runs_to_a_sooner_end_is_told_with_it(test_session, wire, told, refund):
    user = await _payer(test_session, wire, _web("sub_1", status="active"), google_email="me@gmail.com")
    ends = NOW + timedelta(minutes=10)
    wire.reported[str(user.id)] = {"vpt_monthly": _bought(kind="normal", ends=ends, unsubscribe_detected_at=NOW)}
    await billing.refresh(test_session, user.id)
    assert told == []
    if refund:
        wire.invoices, wire.charges["ch_1"] = [_invoice(499) | {"of": "sub_1"}], _charge()
        await billing.apply_stripe_event(test_session, _event("charge.refunded", _charge()))
    else:
        wire.stripe_subscriptions = [_web("sub_1", status="past_due")]
        await billing.refresh(test_session, user.id)
    await billing.refresh(test_session, user.id)
    assert await _state(test_session, user) == "subscribed"
    assert told == [(pytest.approx(time.time(), abs=5), int(ends.timestamp()))]


@pytest.mark.parametrize("erased", [False, True])
async def test_a_refund_is_told_even_if_stripe_cannot_cancel_yet(test_session, wire, told, erased):
    user = await _payer(test_session, wire, _web("sub_1", status="active"), google_email="me@gmail.com")
    wire.invoices, wire.charges["ch_1"] = [_invoice(499) | {"of": "sub_1"}], _charge()
    if erased:
        wire.fail = {("GET", "subscriptions"): (404, {"error": {"code": "resource_missing"}})}
        await billing.apply_stripe_event(test_session, _event("charge.refunded", _charge()))
    else:
        wire.fail = {("DELETE", "subscriptions/sub_1"): (500, {})}
        with pytest.raises(BillingUnavailable):
            await billing.apply_stripe_event(test_session, _event("charge.refunded", _charge()))
    assert (await _state(test_session, user), len(told)) == ("ended", 1)


async def test_a_withdrawal_is_told(test_session, wire, mail, told):
    user = await _subscriber(test_session, wire)
    user.google_email = "me@gmail.com"
    await test_session.commit()
    await billing.withdraw(test_session, user.id)
    assert len(told) == 1
