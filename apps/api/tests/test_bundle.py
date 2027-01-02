"""The address a sign-in proves, and what Pinpoints' server is told about the account that has it."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import httpx
import pytest
from app.clients import pinpoints
from app.core.config import settings
from app.core.constants import CookieNames, JWTClaims
from app.core.security import create_access_token
from app.middleware import rate_limit
from app.models.feature_flag import FeatureFlag
from app.models.subscription import Subscription
from app.models.user import User
from app.services import account_deletion, bundle
from app.services.sign_in import Identity, sign_in
from sqlalchemy import select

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
    assert getattr(user, f"{identity.provider}_email") == proven


@pytest.mark.asyncio
async def test_an_old_account_has_no_proof_until_it_signs_in_again(test_session):
    user = await _user(test_session)
    assert user.google_email is None
    assert (await sign_in(test_session, google())).id == user.id
    assert user.google_email == ME


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("identity", "left"),
    [
        (google("new@gmail.com"), ("new@gmail.com", "me@other.example")),
        (google("me@other.example"), (None, "me@other.example")),
        (apple("new@gmail.com"), (ME, "new@gmail.com")),
        (apple(""), (ME, "me@other.example")),  # Apple may leave it out.
        (apple("x@privaterelay.appleid.com"), (ME, None)),
    ],
)
async def test_a_later_sign_in_replaces_or_clears_its_own_proof(test_session, identity, left):
    user = await _user(test_session, apple_sub="a-1", google_email=ME, apple_email="me@other.example")
    await sign_in(test_session, identity)
    assert (user.google_email, user.apple_email) == left


@pytest.mark.asyncio
@pytest.mark.parametrize("already", [None, ME])
async def test_an_address_proves_one_account(test_session, already):
    await _user(test_session, google_email=already)
    before = await _user(test_session, email="old@gmail.com", google_sub="g-0", google_email=ME, apple_email=ME)
    now = await sign_in(test_session, google())
    await test_session.refresh(before)
    assert (before.google_email, before.apple_email, now.google_email) == (None, None, ME)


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
    until = await _subscribe(test_session, await _user(test_session, google_email=ME), is_trial=trial)
    body = _ask(client, " ME@gmail.com").json()
    assert body.pop("checked_at") == pytest.approx(datetime.now(UTC).timestamp(), abs=5)
    assert body == {"active": True, "access_until": until, "in_renewal_buffer": False}


@pytest.mark.asyncio
async def test_an_unconfirmed_renewal_says_so(client, test_session, on):
    due = await _subscribe(test_session, await _user(test_session, google_email=ME), timedelta(hours=-1))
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
        ({"google_email": None}, {}),
        ({"approved": False}, {}),
        ({"email": "blocked@gmail.com"}, {}),
    ],
)
async def test_nothing_is_included_otherwise(client, test_session, on, monkeypatch, user, subscription):
    monkeypatch.setattr(settings, "auth_blocked_emails", "blocked@gmail.com")
    account = await _user(test_session, **({"google_email": ME} | user))
    if subscription is not None:
        await _subscribe(test_session, account, **subscription)
    body = _ask(client).json()
    assert (body["active"], body["access_until"], body["in_renewal_buffer"]) == (False, None, False)


@pytest.mark.asyncio
@pytest.mark.parametrize("production", [True, False])
async def test_a_test_purchase_counts_only_outside_production(client, test_session, on, monkeypatch, production):
    await _subscribe(test_session, await _user(test_session, google_email=ME), store="app_store", sandbox=True)
    monkeypatch.setattr(type(settings), "is_production", property(lambda _: production))
    assert _ask(client).json()["active"] is not production


@pytest.mark.asyncio
async def test_either_proven_address_finds_the_account(client, test_session, on):
    await _subscribe(test_session, await _user(test_session, google_email="g@gmail.com", apple_email="a@work.example"))
    assert [_ask(client, email).json()["active"] for email in ("g@gmail.com", "a@work.example", ME)] == [True, True, False]


@pytest.mark.asyncio
async def test_pinpoints_is_not_held_to_a_limit_it_shares(client, on, monkeypatch):
    async def used_up(*_, **__):
        return False, 0, 30

    monkeypatch.setattr(rate_limit, "_check_rate_limit", used_up)
    assert (_ask(client).status_code, _ask(client, token="wrong").status_code) == (200, 429)


@pytest.mark.asyncio
async def test_only_pinpoints_may_ask(client, on):
    assert _ask(client, token="wrong").status_code == 401
    assert client.post(URL, json={"email_hash": "a" * 64}).status_code in (401, 403)
    bad = client.post(URL, json={"email_hash": ME}, headers={"Authorization": f"Bearer {TOKEN}"})
    assert bad.status_code == 422


@pytest.mark.parametrize(("token", "secret"), [("", ""), (TOKEN, ""), ("", "s" * 32), (TOKEN, "short"), (TOKEN, TOKEN)])
def test_off_until_both_secrets_are_set(client, monkeypatch, token, secret):
    monkeypatch.setattr(settings, "pinpoints_token", token)
    monkeypatch.setattr(settings, "pinpoints_email_secret", secret)
    assert _ask(client).status_code == 404


# --- Telling Pinpoints that a plan ended early ---------------------------------------


@pytest.fixture
def told(on, monkeypatch):
    """The addresses Pinpoints was told about, and when they ended."""
    sent = {}
    names = {bundle.email_hash(email): email for email in (ME, "new@gmail.com", "a@work.example")}
    monkeypatch.setattr(pinpoints, "tell_ended", lambda one, at, until=None: sent.update({names[one]: at if until is None else (at, until)}))
    real = bundle.tell_ended

    async def after_the_commit(session, before):
        assert not session.in_transaction()
        await real(session, before)

    monkeypatch.setattr(bundle, "tell_ended", after_the_commit)
    return sent


@pytest.mark.asyncio
async def test_an_address_that_changes_is_told_and_the_one_kept_is_not(test_session, told):
    user = await _user(test_session, apple_sub="a-1", google_email=ME, apple_email="a@work.example")
    await _subscribe(test_session, user)
    await sign_in(test_session, google())
    assert told == {}
    await sign_in(test_session, google("new@gmail.com"))
    assert told == {ME: pytest.approx(datetime.now(UTC).timestamp(), abs=5)}


@pytest.mark.asyncio
@pytest.mark.parametrize("subscribed", [True, False])
async def test_an_address_another_account_proves_is_told_unless_that_one_pays_too(test_session, told, subscribed):
    await _subscribe(test_session, await _user(test_session, email="old@gmail.com", google_sub="g-0", google_email=ME))
    now = await _user(test_session)
    if subscribed:
        await _subscribe(test_session, now)
    await sign_in(test_session, google())
    assert list(told) == ([] if subscribed else [ME])


@pytest.mark.asyncio
async def test_a_deleted_account_is_told(test_session, told, mock_temporal_client):
    user = await _user(test_session, google_email=ME, apple_email="a@work.example")
    await _subscribe(test_session, user)
    await account_deletion.delete_account(test_session, user.id)
    assert set(told) == {ME, "a@work.example"}


@pytest.mark.asyncio
async def test_a_deletion_finishes_when_the_database_fails_after_it(
    test_session, told, monkeypatch, mock_temporal_client, caplog
):
    user = await _user(test_session, google_email=ME, apple_sub="a-1")
    await _subscribe(test_session, user)
    user_id, real, asked = user.id, bundle.entitlement, []

    async def once(session, wanted):
        asked.append(wanted)
        if len(asked) > 1:
            raise OSError("connection lost")
        return await real(session, wanted)

    revoke = AsyncMock()
    monkeypatch.setattr(bundle, "entitlement", once)
    monkeypatch.setattr(account_deletion.apple_auth, "revoke", revoke)
    await account_deletion.delete_account(test_session, user_id)
    left = (await test_session.execute(select(User.id))).all()
    assert (told, revoke.await_count, left) == ({}, 1, [])
    assert "bundle.revoked.failed" in [getattr(record, "event", None) for record in caplog.records]
    assert asked[0] not in caplog.text


@pytest.mark.asyncio
async def test_nothing_is_told_without_a_plan_or_with_the_link_off(test_session, told, monkeypatch, mock_temporal_client):
    await account_deletion.delete_account(test_session, (await _user(test_session, google_email=ME)).id)
    user = await _user(test_session, google_email=ME)
    await _subscribe(test_session, user)
    monkeypatch.setattr(settings, "pinpoints_token", "")
    await account_deletion.delete_account(test_session, user.id)
    assert told == {}


@pytest.mark.asyncio
async def test_an_account_an_admin_turns_off_is_told(client_with_csrf, test_session, told, monkeypatch):
    monkeypatch.setattr(settings, "admin_emails", "admin@gmail.com")
    admin = await _user(test_session, email="admin@gmail.com", google_sub="g-0")
    client_with_csrf.cookies.set(CookieNames.ACCESS_TOKEN, create_access_token(data={JWTClaims.SUBJECT: str(admin.id)}))
    user = await _user(test_session, google_email=ME)
    await _subscribe(test_session, user)
    for approved in (True, False):
        assert told == {}
        assert client_with_csrf.patch(f"/v1/user-access/{user.id}", json={"approved": approved}).status_code == 200
    assert list(told) == [ME]


@pytest.mark.asyncio
async def test_an_address_that_moves_to_a_shorter_plan_is_told_the_sooner_end(test_session, told):
    await _subscribe(test_session, await _user(test_session, email="old@gmail.com", google_sub="g-0", google_email=ME))
    until = await _subscribe(test_session, await _user(test_session), timedelta(days=2))
    await sign_in(test_session, google())
    assert told == {ME: (pytest.approx(datetime.now(UTC).timestamp(), abs=5), until)}


@pytest.mark.asyncio
@pytest.mark.parametrize(("until", "extra"), [(None, {}), (1_800_000_600, {"access_until": 1_800_000_600})])
async def test_the_message_has_an_end_only_when_something_still_runs(answers, until, extra):
    waiting, asked = answers
    waiting.append(200)
    pinpoints.tell_ended("a" * 64, 1_800_000_000, until)
    await asyncio.gather(*pinpoints._sending)
    assert json.loads(asked[0].content) == {"email_hash": "a" * 64, "revoked_at": 1_800_000_000, **extra}


@pytest.fixture
def answers(monkeypatch):
    """What Pinpoints answers, in turn, and what it was asked."""
    replies, asked, real = [], [], httpx.AsyncClient

    def reply(request):
        asked.append(request)
        answer = replies.pop(0)
        if isinstance(answer, int):
            return httpx.Response(answer)
        raise answer

    monkeypatch.setattr(pinpoints.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(reply), **kw))
    monkeypatch.setattr(pinpoints, "TRIES_AFTER", (0, 0, 0))
    monkeypatch.setattr(settings, "pinpoints_token", TOKEN)
    return replies, asked


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("replies", "left", "event"),
    [
        ([200, 200], 1, "bundle.revoked.sent"),
        ([503, httpx.ConnectError("down"), 200], 0, "bundle.revoked.sent"),
        ([429, httpx.InvalidURL("bad"), 200], 0, "bundle.revoked.sent"),
        ([401, 200], 1, "bundle.revoked.failed"),
        ([503, 503, 503, 200], 1, "bundle.revoked.failed"),
    ],
)
async def test_an_outage_is_tried_again_and_a_refusal_is_not(answers, caplog, replies, left, event):
    caplog.set_level("INFO")
    waiting, asked = answers
    waiting += replies
    pinpoints.tell_ended("a" * 64, 1_800_000_000)
    await asyncio.gather(*pinpoints._sending)
    assert len(waiting) == left
    assert str(asked[0].url) == "https://pinpoints.ethanasm.me/internal/v1/vpt-entitlement-revoked"
    assert asked[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert {request.content for request in asked} == {b'{"email_hash":"%s","revoked_at":1800000000}' % (b"a" * 64)}
    assert [record.event for record in caplog.records if hasattr(record, "event")] == [event]
    assert "a" * 64 not in caplog.text
