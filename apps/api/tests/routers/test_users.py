"""Tests for the user preferences endpoint + /v1/auth/me exposure."""

import uuid

import pytest
from app.core.constants import CookieNames, JWTClaims
from app.core.security import create_access_token
from app.models.user import User

from tests.test_models import set_test_timestamps


def _authorize(client, user: User) -> None:
    client.cookies.set(CookieNames.ACCESS_TOKEN, create_access_token(data={JWTClaims.SUBJECT: str(user.id)}))


async def _create_user(test_session, *, enabled: bool = True) -> User:
    user = User(
        google_sub=str(uuid.uuid4()),
        email="settings@example.com",
        email_notifications_enabled=enabled,
    )
    set_test_timestamps(user)
    test_session.add(user)
    await test_session.commit()
    await test_session.refresh(user)
    return user


@pytest.mark.asyncio
async def test_me_exposes_email_notifications_enabled(client_with_csrf, test_session):
    user = await _create_user(test_session, enabled=False)
    _authorize(client_with_csrf, user)

    response = client_with_csrf.get("/v1/auth/me")

    assert response.status_code == 200
    assert response.json()["email_notifications_enabled"] is False


@pytest.mark.asyncio
async def test_update_preferences_disables_emails(client_with_csrf, test_session):
    user = await _create_user(test_session, enabled=True)
    _authorize(client_with_csrf, user)

    response = client_with_csrf.patch(
        "/v1/users/preferences", json={"email_notifications_enabled": False}
    )

    assert response.status_code == 200
    assert response.json()["email_notifications_enabled"] is False
    await test_session.refresh(user)
    assert user.email_notifications_enabled is False


@pytest.mark.asyncio
async def test_update_preferences_requires_auth(client_with_csrf):
    response = client_with_csrf.patch(
        "/v1/users/preferences", json={"email_notifications_enabled": True}
    )
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_update_preferences_disables_push(client_with_csrf, test_session):
    user = await _create_user(test_session, enabled=True)
    _authorize(client_with_csrf, user)

    response = client_with_csrf.patch(
        "/v1/users/preferences", json={"push_notifications_enabled": False}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["push_notifications_enabled"] is False
    # Email channel untouched when only push is toggled.
    assert body["email_notifications_enabled"] is True
    await test_session.refresh(user)
    assert user.push_notifications_enabled is False
    assert user.email_notifications_enabled is True


@pytest.mark.asyncio
async def test_update_preferences_empty_body_changes_nothing(client_with_csrf, test_session):
    user = await _create_user(test_session, enabled=True)
    _authorize(client_with_csrf, user)

    response = client_with_csrf.patch("/v1/users/preferences", json={})

    assert response.status_code == 200
    body = response.json()
    assert body["email_notifications_enabled"] is True
    assert body["push_notifications_enabled"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize("enabled", [True, False])
async def test_me_exposes_push_notifications_enabled(client_with_csrf, test_session, enabled):
    """The mobile Settings toggle reads its state from here."""
    user = await _create_user(test_session)
    user.push_notifications_enabled = enabled
    test_session.add(user)
    await test_session.commit()
    _authorize(client_with_csrf, user)

    response = client_with_csrf.get("/v1/auth/me")

    assert response.json()["push_notifications_enabled"] is enabled


@pytest.mark.asyncio
async def test_ai_sharing_starts_unasked_and_keeps_the_answer(client_with_csrf, test_session):
    user = await _create_user(test_session)
    _authorize(client_with_csrf, user)
    assert client_with_csrf.get("/v1/auth/me").json()["ai_sharing_allowed"] is None

    # Another preference is not an answer.
    client_with_csrf.patch("/v1/users/preferences", json={"push_notifications_enabled": False})
    await test_session.refresh(user)
    assert user.ai_sharing_allowed is None and user.ai_sharing_decided_at is None

    for answer in (False, True):
        response = client_with_csrf.patch("/v1/users/preferences", json={"ai_sharing_allowed": answer})
        assert response.json()["ai_sharing_allowed"] is answer
        assert client_with_csrf.get("/v1/auth/me").json()["ai_sharing_allowed"] is answer
        await test_session.refresh(user)
        assert user.ai_sharing_decided_at is not None

    # The same answer again keeps the date it was first given.
    decided = user.ai_sharing_decided_at
    client_with_csrf.patch("/v1/users/preferences", json={"ai_sharing_allowed": True})
    await test_session.refresh(user)
    assert user.ai_sharing_decided_at == decided
