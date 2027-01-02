"""Tests for the client features endpoint (/v1/features) and the multi_city_trips flag."""

import uuid
from decimal import Decimal

import pytest
from app.core.config import settings
from app.core.feature_flags import FeatureFlags, is_feature_enabled, set_feature_flag
from app.models.notification_rule import NotificationRule
from app.models.trip import Trip
from sqlmodel import select

from tests.routers.test_feature_flags import ADMIN_EMAIL, _authorize, _create_user
from tests.test_models import set_test_timestamps


async def _rule_with_marker(test_session, user) -> NotificationRule:
    from datetime import UTC, date, datetime

    trip = Trip(
        user_id=user.id,
        name=f"t-{uuid.uuid4().hex[:6]}",
        origin_airport="SFO",
        destination_code="NRT",
        depart_date=date(2027, 5, 4),
        return_date=date(2027, 5, 18),
    )
    set_test_timestamps(trip)
    test_session.add(trip)
    await test_session.flush()
    rule = NotificationRule(
        trip_id=trip.id,
        threshold_value=Decimal("1000"),
        last_notified_price=Decimal("900"),
        last_notified_at=datetime.now(UTC),
    )
    test_session.add(rule)
    await test_session.commit()
    return rule


@pytest.mark.asyncio
async def test_multi_city_flag_defaults_on(test_session):
    assert await is_feature_enabled(test_session, FeatureFlags.MULTI_CITY_TRIPS) is True


@pytest.mark.asyncio
async def test_features_visible_to_a_non_admin(client_with_csrf, test_session, monkeypatch):
    user = await _create_user(test_session, email="pleb@example.com")
    monkeypatch.setattr(settings, "admin_emails", ADMIN_EMAIL)
    _authorize(client_with_csrf, user)

    response = client_with_csrf.get("/v1/features")
    assert response.status_code == 200
    assert response.json() == {"multi_city_trips": True, "hotel_cancellation_reminders": False, "trip_receipt": False, "trip_detail_v2": False, "compare_weeks": False, "journeys_v2": False}


@pytest.mark.asyncio
async def test_features_follow_the_flag(client_with_csrf, test_session):
    user = await _create_user(test_session, email="pleb@example.com")
    _authorize(client_with_csrf, user)
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)

    assert client_with_csrf.get("/v1/features").json() == {"multi_city_trips": False, "hotel_cancellation_reminders": False, "trip_receipt": False, "trip_detail_v2": False, "compare_weeks": False, "journeys_v2": False}


@pytest.mark.asyncio
async def test_features_requires_sign_in(client_with_csrf):
    assert client_with_csrf.get("/v1/features").status_code == 401


@pytest.mark.asyncio
async def test_flipping_multi_city_flag_clears_every_alert_marker(client_with_csrf, test_session, monkeypatch):
    user = await _create_user(test_session)
    monkeypatch.setattr(settings, "admin_emails", ADMIN_EMAIL)
    _authorize(client_with_csrf, user)
    await _rule_with_marker(test_session, user)

    response = client_with_csrf.patch("/v1/feature-flags/multi_city_trips", json={"enabled": False})
    assert response.status_code == 200

    rules = (await test_session.execute(select(NotificationRule))).scalars().all()
    for rule in rules:
        await test_session.refresh(rule)
    assert rules and all(r.last_notified_price is None and r.last_notified_at is None for r in rules)


@pytest.mark.asyncio
async def test_setting_the_flag_to_its_current_value_keeps_markers(test_session):
    user = await _create_user(test_session)
    rule = await _rule_with_marker(test_session, user)

    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, True)

    await test_session.refresh(rule)
    assert rule.last_notified_price == Decimal("900")


@pytest.mark.asyncio
async def test_flipping_another_flag_keeps_markers(test_session):
    user = await _create_user(test_session)
    rule = await _rule_with_marker(test_session, user)

    await set_feature_flag(test_session, FeatureFlags.BETA_OPTIMIZER, True)

    await test_session.refresh(rule)
    assert rule.last_notified_price == Decimal("900")
