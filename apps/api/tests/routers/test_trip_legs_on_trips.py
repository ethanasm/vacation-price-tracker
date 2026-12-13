"""Trip legs on trip create, edit, list and detail (Task 4)."""

import uuid
from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.models.notification_rule import NotificationRule
from app.models.trip import Trip
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_leg import TripLeg
from app.routers import trips as trips_module
from sqlmodel import select

from tests.test_models import set_test_timestamps
from tests.test_trips import _authorize_client, _build_trip_payload, _create_trip, _create_user


@pytest.fixture
def api(client_with_csrf, mock_redis, monkeypatch):
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    trigger = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger)
    client_with_csrf.trigger = trigger
    return client_with_csrf


def _patch(client, trip_id, body):
    return client.patch(f"/v1/trips/{trip_id}", json=body, headers={"X-CSRF-Token": client.headers.get("X-CSRF-Token")})


async def _created(api, test_session, email="legs@example.com", **overrides):
    user = await _create_user(test_session, email=email)
    _authorize_client(api, user)
    payload = {**_build_trip_payload(), **overrides}
    response = _create_trip(api, payload, f"idem-{email}")
    assert response.status_code == 201, response.text
    return user, response.json()["data"]


@pytest.mark.asyncio
async def test_create_round_trip_returns_two_legs(api, test_session):
    _, trip = await _created(api, test_session)
    legs = trip["legs"]
    assert [(leg["position"], leg["origin"], leg["destination"]) for leg in legs] == [
        (0, "SFO", "HNL"),
        (1, "HNL", "SFO"),
    ]
    assert all(leg["id"] and leg["ticket_id"] and leg["picked_key"] is None for leg in legs)
    assert legs[1]["depart_date"] == trip["return_date"]


@pytest.mark.asyncio
async def test_create_one_way_returns_one_leg(api, test_session):
    _, trip = await _created(api, test_session, is_round_trip=False, return_date=None, track_hotels=False)
    assert [leg["destination"] for leg in trip["legs"]] == ["HNL"]


@pytest.mark.asyncio
async def test_list_returns_legs_in_order(api, test_session):
    await _created(api, test_session)
    listed = api.get("/v1/trips").json()["data"]
    assert [leg["position"] for leg in listed[0]["legs"]] == [0, 1]


@pytest.mark.asyncio
async def test_patch_return_date_keeps_leg_0_and_clears_the_alert_marker(api, test_session):
    _, trip = await _created(api, test_session)
    rule = (await test_session.execute(select(NotificationRule))).scalars().one()
    rule.last_notified_price = Decimal("900")
    await test_session.commit()
    api.trigger.reset_mock()

    new_return = (date.fromisoformat(trip["return_date"]) + timedelta(days=2)).isoformat()
    response = _patch(api, trip["id"], {"return_date": new_return})

    assert response.status_code == 200, response.text
    legs = response.json()["data"]["legs"]
    assert legs[0]["id"] == trip["legs"][0]["id"]
    assert legs[1]["id"] != trip["legs"][1]["id"] and legs[1]["depart_date"] == new_return
    await test_session.refresh(rule)
    assert rule.last_notified_price is None
    api.trigger.assert_awaited_once()


@pytest.mark.asyncio
async def test_patch_name_only_keeps_legs_and_starts_no_check(api, test_session):
    _, trip = await _created(api, test_session)
    api.trigger.reset_mock()

    response = _patch(api, trip["id"], {"name": "Renamed"})

    assert [leg["id"] for leg in response.json()["data"]["legs"]] == [leg["id"] for leg in trip["legs"]]
    api.trigger.assert_not_awaited()


@pytest.mark.asyncio
async def test_detail_creates_legs_for_a_trip_without_any(api, test_session):
    user = await _create_user(test_session, email="bare@example.com")
    _authorize_client(api, user)
    trip = Trip(
        user_id=user.id,
        name="Bare",
        origin_airport="SFO",
        destination_code="NRT",
        depart_date=date.today() + timedelta(days=40),
        return_date=date.today() + timedelta(days=50),
    )
    set_test_timestamps(trip)
    test_session.add(trip)
    await test_session.commit()

    detail = api.get(f"/v1/trips/{trip.id}")
    assert detail.status_code == 200, detail.text
    assert [leg["origin"] for leg in detail.json()["data"]["trip"]["legs"]] == ["SFO", "NRT"]
    listed = api.get("/v1/trips").json()["data"]
    assert [leg["origin"] for leg in listed[0]["legs"]] == ["SFO", "NRT"]
    live = (await test_session.execute(select(TripLeg).where(TripLeg.trip_id == trip.id))).scalars().all()
    assert len(live) == 2


@pytest.mark.asyncio
async def test_list_creates_legs_for_a_trip_without_any(api, test_session):
    user = await _create_user(test_session, email="bare-list@example.com")
    _authorize_client(api, user)
    trip = Trip(
        user_id=user.id,
        name="Bare",
        origin_airport="SFO",
        destination_code="LHR",
        is_round_trip=False,
        depart_date=date.today() + timedelta(days=40),
    )
    set_test_timestamps(trip)
    test_session.add(trip)
    await test_session.commit()

    listed = api.get("/v1/trips").json()["data"]
    assert [leg["destination"] for leg in listed[0]["legs"]] == ["LHR"]


@pytest.mark.asyncio
async def test_changing_only_the_return_keeps_outbound_removals(api, test_session):
    _, trip = await _created(api, test_session)
    for key in ("f1:2027-05-04:UA837|rt", "f1:2027-05-04:UA837|2027-05-18:UA838", "f1:2027-05-04:UA1"):
        row = TripExcludedOffer(trip_id=uuid.UUID(trip["id"]), kind="flight", offer_key=key, label=key)
        test_session.add(row)
    await test_session.commit()

    new_return = (date.fromisoformat(trip["return_date"]) + timedelta(days=1)).isoformat()
    _patch(api, trip["id"], {"return_date": new_return})

    keys = (await test_session.execute(select(TripExcludedOffer.offer_key))).scalars().all()
    assert sorted(keys) == ["f1:2027-05-04:UA1", "f1:2027-05-04:UA837|rt"]


@pytest.mark.asyncio
async def test_changing_the_outbound_clears_every_flight_removal(api, test_session):
    _, trip = await _created(api, test_session)
    test_session.add(
        TripExcludedOffer(trip_id=uuid.UUID(trip["id"]), kind="flight", offer_key="f1:2027-05-04:UA837|rt", label="x")
    )
    await test_session.commit()

    new_depart = (date.fromisoformat(trip["depart_date"]) + timedelta(days=1)).isoformat()
    _patch(api, trip["id"], {"depart_date": new_depart})

    assert (await test_session.execute(select(TripExcludedOffer))).scalars().all() == []
