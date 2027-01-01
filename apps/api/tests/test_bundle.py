"""The address a sign-in proves, and what Pinpoints' server is told about the account that has it."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from app.core.config import settings
from app.models.feature_flag import FeatureFlag
from app.models.subscription import Subscription
from app.models.user import User
from app.services import bundle
from app.services.sign_in import Identity, sign_in

from tests.test_models import set_test_timestamps

TOKEN = "t" * 32
ME = "me@gmail.com"
URL = "/v1/internal/entitlement"


def google(email=ME, sub="g-1", verified=True, hosted=False) -> Identity:
    return Identity("google", sub, email, verified, google_hosted=hosted)


def apple(email=ME, sub="a-1", private=False) -> Identity:
    return Identity("apple", sub, email, True if email else None, apple_private=private)


async def _user(session, **fields) -> User:
    user = User(**({"email": ME, "google_sub": "g-1", "free_access": False} | fields))
    set_test_timestamps(user)
    session.add(user)
    await session.commit()
    return user


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("identity", "proven"),
    [
        (google("Me@Gmail.com"), ME),
        (google("me@work.example", hosted=True), "me@work.example"),
        (google("me@other.example"), None),  # Google checked it once; somebody else may have it now.
        (apple("me@other.example"), "me@other.example"),
        (apple("x@privaterelay.appleid.com"), None),
        (apple("x@hidden.example", private=True), None),
    ],
)
async def test_a_new_account_keeps_only_a_proven_address(test_session, identity, proven):
    user = await sign_in(test_session, identity)
    assert (user.verified_email, user.verified_by) == (proven, identity.provider if proven else None)


@pytest.mark.asyncio
async def test_an_old_account_has_no_proof_until_it_signs_in_again(test_session):
    user = await _user(test_session)
    assert user.verified_email is None
    assert (await sign_in(test_session, google())).id == user.id
    assert user.verified_email == ME


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("identity", "left"),
    [
        (google("new@gmail.com"), "new@gmail.com"),
        (google("me@other.example"), None),
        (apple(""), ME),  # Apple may leave it out.
        (apple("x@privaterelay.appleid.com"), ME),  # Says nothing about Google's.
    ],
)
async def test_a_later_sign_in_replaces_or_clears_the_proof(test_session, identity, left):
    user = await _user(test_session, apple_sub="a-1", verified_email=ME, verified_by="google")
    await sign_in(test_session, identity)
    assert user.verified_email == left


@pytest.mark.asyncio
async def test_an_address_proves_one_account(test_session):
    before = await _user(test_session, email="old@gmail.com", google_sub="g-0", verified_email=ME, verified_by="google")
    now = await sign_in(test_session, google())
    await test_session.refresh(before)
    assert (before.verified_email, before.verified_by, now.verified_email) == (None, None, ME)


# --- What Pinpoints is told ---------------------------------------------------------


@pytest.fixture
async def on(test_session, monkeypatch):
    monkeypatch.setattr(settings, "pinpoints_token", TOKEN)
    monkeypatch.setattr(settings, "pinpoints_email_secret", "s" * 32)
    test_session.add(FeatureFlag(name="subscriptions", description="", enabled=True))
    await test_session.commit()


def _ask(client, email=ME, token=TOKEN):
    return client.post(URL, json={"email_hash": bundle.email_hash(email)}, headers={"Authorization": f"Bearer {token}"})


async def _subscribe(session, user, ends_in=timedelta(days=9), **fields):
    now = datetime.now(UTC)
    row = {"store": "stripe", "product_id": "monthly", "is_trial": False, "updated_at": now - timedelta(days=5)}
    session.add(
        Subscription(user_id=user.id, period_started_at=now + ends_in - timedelta(days=30), expires_at=now + ends_in, **(row | fields))
    )
    await session.commit()
    return int((now + ends_in).timestamp())


@pytest.mark.asyncio
@pytest.mark.parametrize("trial", [True, False])
async def test_a_trial_or_subscription_includes_pro_until_it_ends(client, test_session, on, trial):
    until = await _subscribe(test_session, await _user(test_session, verified_email=ME), is_trial=trial)
    body = _ask(client, " ME@gmail.com").json()
    assert body.pop("checked_at") == pytest.approx(datetime.now(UTC).timestamp(), abs=5)
    assert body == {"active": True, "access_until": until, "in_renewal_buffer": False}


@pytest.mark.asyncio
async def test_an_unconfirmed_renewal_says_so(client, test_session, on):
    due = await _subscribe(test_session, await _user(test_session, verified_email=ME), timedelta(hours=-1))
    body = _ask(client).json()
    assert (body["active"], body["in_renewal_buffer"], body["access_until"]) == (True, True, due + 24 * 3600)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("user", "subscription"),
    [
        ({}, {"will_renew": False, "ends_in": timedelta(hours=-1)}),
        ({}, {"payment_failed_at": datetime.now(UTC), "ends_in": timedelta(hours=-1)}),
        ({}, None),
        ({"free_access": True}, None),
        ({"verified_email": None}, {}),
        ({"approved": False}, {}),
    ],
)
async def test_nothing_is_included_otherwise(client, test_session, on, user, subscription):
    account = await _user(test_session, **({"verified_email": ME} | user))
    if subscription is not None:
        await _subscribe(test_session, account, **subscription)
    body = _ask(client).json()
    assert (body["active"], body["access_until"], body["in_renewal_buffer"]) == (False, None, False)


@pytest.mark.asyncio
@pytest.mark.parametrize("production", [True, False])
async def test_a_test_purchase_counts_only_outside_production(client, test_session, on, monkeypatch, production):
    await _subscribe(test_session, await _user(test_session, verified_email=ME), store="app_store", sandbox=True)
    monkeypatch.setattr(type(settings), "is_production", property(lambda _: production))
    assert _ask(client).json()["active"] is not production


@pytest.mark.asyncio
async def test_only_pinpoints_may_ask(client, on):
    assert _ask(client, token="wrong").status_code == 401
    assert client.post(URL, json={"email_hash": "a" * 64}).status_code in (401, 403)
    bad = client.post(URL, json={"email_hash": ME}, headers={"Authorization": f"Bearer {TOKEN}"})
    assert bad.status_code == 422


@pytest.mark.parametrize(("token", "secret"), [("", ""), (TOKEN, ""), ("", "s" * 32), (TOKEN, "short")])
def test_off_until_both_secrets_are_set(client, monkeypatch, token, secret):
    monkeypatch.setattr(settings, "pinpoints_token", token)
    monkeypatch.setattr(settings, "pinpoints_email_secret", secret)
    assert _ask(client).status_code == 404
