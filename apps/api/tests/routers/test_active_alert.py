"""The alert in force on the trip list, detail and status responses."""

import uuid
from datetime import date

import pytest
import pytest_asyncio
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.device_token import DeviceToken
from app.models.trip import Trip
from app.models.user import User
from app.services.alert_reach import alert_blocked_reason
from sqlalchemy import select

from tests.routers.test_excluded_offers import _snapshot, _trip
from tests.routers.test_excluded_offers import api as api


def _listed(client, trip_id):
    return next(t for t in client.get("/v1/trips").json()["data"] if t["id"] == trip_id)


def _set(client, trip_id, **prefs):
    body = {"notification_prefs": {"threshold_type": "trip_total", "threshold_value": "0", **prefs}}
    response = client.patch(f"/v1/trips/{trip_id}", json=body)
    assert response.status_code == 200, response.text
    return response.json()["data"]["alert"]


@pytest.mark.asyncio
async def test_the_alert_price_is_on_the_list_the_detail_and_a_status_change(api, test_session):
    trip_id = await _trip(api, test_session, "alert-price@example.com")
    await _snapshot(test_session, trip_id)
    expected = {"threshold_type": "trip_total", "threshold_value": "480.00"}

    assert _set(api, trip_id, threshold_value="480.00") == expected
    assert _listed(api, trip_id)["alert"] == expected
    assert api.get(f"/v1/trips/{trip_id}").json()["data"]["trip"]["alert"] == expected
    paused = api.patch(f"/v1/trips/{trip_id}/status", json={"status": "paused"})
    assert paused.json()["data"]["alert"] == expected


@pytest.mark.asyncio
async def test_any_drop_has_no_price_and_off_has_no_alert(api, test_session):
    trip_id = await _trip(api, test_session, "alert-any@example.com")
    any_drop = {"threshold_type": "trip_total", "threshold_value": None}

    assert _set(api, trip_id, notify_without_threshold=True) == any_drop
    # A price of 0 means none was set.
    assert _set(api, trip_id) == any_drop
    assert _set(api, trip_id, threshold_value="480", email_enabled=False) is None
    assert _listed(api, trip_id)["alert"] is None


@pytest.mark.asyncio
async def test_a_purchase_moves_the_alert_to_the_side_left(api, test_session):
    trip_id = await _trip(api, test_session, "alert-bought@example.com")
    await _snapshot(test_session, trip_id)
    _set(api, trip_id, threshold_value="480")
    body = {"kind": "hotel", "price": "180", "label": "Ritz", "purchased_on": date.today().isoformat()}
    assert api.post(f"/v1/trips/{trip_id}/purchases", json=body).status_code == 201

    assert _listed(api, trip_id)["alert"] == {"threshold_type": "flight_total", "threshold_value": "300.00"}


@pytest_asyncio.fixture
async def flags(test_session):
    async def _flags(*, email: bool, push: bool):
        await set_feature_flag(test_session, FeatureFlags.EMAIL_NOTIFICATIONS, email)
        await set_feature_flag(test_session, FeatureFlags.PUSH_NOTIFICATIONS, push)

    yield _flags
    await _flags(email=False, push=False)


@pytest.mark.asyncio
async def test_the_trip_page_says_when_no_alert_can_reach_the_user(api, test_session, flags):
    trip_id = await _trip(api, test_session, "alert-reach@example.com")
    await _snapshot(test_session, trip_id)

    def blocked():
        return api.get(f"/v1/trips/{trip_id}").json()["data"]["trip"]["alert_blocked"]

    await flags(email=False, push=False)
    _set(api, trip_id, threshold_value="480")
    assert blocked() == "Email and push alerts are switched off for this app, so this alert can't reach you."

    await flags(email=True, push=False)
    assert blocked() is None

    # No alert, so nothing to warn about.
    await flags(email=False, push=False)
    _set(api, trip_id, threshold_value="480", email_enabled=False)
    assert blocked() is None


@pytest.mark.asyncio
async def test_the_users_own_settings_and_devices_count(api, test_session, flags):
    trip_id = await _trip(api, test_session, "alert-reach-user@example.com")
    owner = (await test_session.execute(select(Trip.user_id).where(Trip.id == uuid.UUID(str(trip_id))))).scalar_one()
    user = await test_session.get(User, owner)
    user.email_notifications_enabled = False
    test_session.add(user)
    await test_session.commit()
    off = "Turn on email notifications in Settings to get this alert."

    await flags(email=True, push=False)
    assert await alert_blocked_reason(test_session, owner) == off
    await flags(email=True, push=True)
    assert await alert_blocked_reason(test_session, owner) == off
    # Only the iPhone app can turn push on, so web's Settings would be a dead end.
    await flags(email=False, push=True)
    assert await alert_blocked_reason(test_session, owner) == (
        "Turn on push notifications in the iPhone app to get this alert."
    )
    test_session.add(DeviceToken(user_id=owner, expo_push_token="ExponentPushToken[reach]", platform="ios"))
    await test_session.commit()
    assert await alert_blocked_reason(test_session, owner) is None
    await flags(email=True, push=True)
    assert await alert_blocked_reason(test_session, uuid.uuid4()) == off
