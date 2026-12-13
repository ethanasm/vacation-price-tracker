"""Pick and grouping endpoints (/v1/trips/{trip_id}/legs/{leg_id}/...)."""

import uuid
from datetime import UTC, datetime
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers
from app.models.trip_leg import TripLeg
from app.routers import trip_legs as trip_legs_module
from app.routers import trips as trips_module
from sqlmodel import select

from tests.test_trips import _authorize_client, _build_trip_payload, _create_trip, _create_user


@pytest.fixture
def api(client_with_csrf, mock_redis, monkeypatch):
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())
    trigger = AsyncMock()
    monkeypatch.setattr(trip_legs_module, "trigger_price_check_workflow", trigger)
    client_with_csrf.trigger = trigger
    return client_with_csrf


def _option(key, label, price="1446.00", assumes=None):
    return {"key": key, "label": label, "price": price, "price_kind": "from", "assumes": assumes or {}}


async def _trip(api, test_session, email="pick@example.com", **overrides) -> dict:
    user = await _create_user(test_session, email=email)
    _authorize_client(api, user)
    response = _create_trip(api, {**_build_trip_payload(), **overrides}, f"idem-{email}")
    assert response.status_code == 201, response.text
    return response.json()["data"]


async def _board(test_session, trip: dict, position: int, options: list[dict]) -> None:
    trip_id = uuid.UUID(trip["id"])
    snapshot = PriceSnapshot(trip_id=trip_id, created_at=datetime.now(UTC))
    test_session.add(snapshot)
    await test_session.flush()
    test_session.add(
        SnapshotLegOffers(
            snapshot_id=snapshot.id,
            leg_id=uuid.UUID(trip["legs"][position]["id"]),
            trip_id=trip_id,
            offers=options,
        )
    )
    await test_session.commit()


def _pick(api, trip, position, key):
    leg_id = trip["legs"][position]["id"]
    return api.patch(f"/v1/trips/{trip['id']}/legs/{leg_id}/pick", json={"key": key})


def _group(api, trip, position, separate):
    leg_id = trip["legs"][position]["id"]
    return api.patch(f"/v1/trips/{trip['id']}/legs/{leg_id}/grouping", json={"separate": separate})


@pytest.mark.asyncio
async def test_pick_saves_key_and_label_and_starts_a_check(api, test_session):
    trip = await _trip(api, test_session)
    await _board(test_session, trip, 0, [_option("2027-05-04:UA837", "UA837"), _option("2027-05-04:NH7", "NH7")])
    rule = (await test_session.execute(select(NotificationRule))).scalars().one()
    rule.last_notified_price = Decimal("900")
    await test_session.commit()

    response = _pick(api, trip, 0, "2027-05-04:UA837")

    assert response.status_code == 200, response.text
    leg = response.json()["data"]["trip"]["legs"][0]
    assert (leg["picked_key"], leg["picked_label"]) == ("2027-05-04:UA837", "UA837")
    await test_session.refresh(rule)
    assert rule.last_notified_price is None
    api.trigger.assert_awaited_once()


@pytest.mark.asyncio
async def test_picking_a_return_saves_the_outbound_its_board_assumed(api, test_session):
    trip = await _trip(api, test_session)
    await _board(test_session, trip, 0, [_option("2027-05-04:UA837", "UA837")])
    await _board(
        test_session,
        trip,
        1,
        [_option("2027-05-18:UA838", "UA838", assumes={"0": "2027-05-04:UA837"})],
    )

    response = _pick(api, trip, 1, "2027-05-18:UA838")

    legs = response.json()["data"]["trip"]["legs"]
    assert [leg["picked_key"] for leg in legs] == ["2027-05-04:UA837", "2027-05-18:UA838"]
    assert legs[0]["picked_label"] == "UA837"


@pytest.mark.asyncio
async def test_an_assumed_outbound_missing_from_its_board_is_labelled_from_the_key(api, test_session):
    trip = await _trip(api, test_session)
    await _board(test_session, trip, 1, [_option("2027-05-18:UA838", "UA838", assumes={"0": "2027-05-04:UA1,UA2"})])

    legs = _pick(api, trip, 1, "2027-05-18:UA838").json()["data"]["trip"]["legs"]
    assert (legs[0]["picked_key"], legs[0]["picked_label"]) == ("2027-05-04:UA1,UA2", "UA1 + UA2")


@pytest.mark.asyncio
async def test_an_existing_outbound_pick_is_not_overwritten(api, test_session):
    trip = await _trip(api, test_session)
    await _board(test_session, trip, 0, [_option("2027-05-04:UA837", "UA837"), _option("2027-05-04:NH7", "NH7")])
    _pick(api, trip, 0, "2027-05-04:NH7")
    await _board(test_session, trip, 1, [_option("2027-05-18:UA838", "UA838", assumes={"0": "2027-05-04:UA837"})])

    legs = _pick(api, trip, 1, "2027-05-18:UA838").json()["data"]["trip"]["legs"]
    assert legs[0]["picked_key"] == "2027-05-04:NH7"


@pytest.mark.asyncio
async def test_pick_null_clears(api, test_session):
    trip = await _trip(api, test_session)
    await _board(test_session, trip, 0, [_option("2027-05-04:UA837", "UA837")])
    _pick(api, trip, 0, "2027-05-04:UA837")

    response = _pick(api, trip, 0, None)

    leg = response.json()["data"]["trip"]["legs"][0]
    assert leg["picked_key"] is None and leg["picked_label"] is None
    row = await test_session.get(TripLeg, uuid.UUID(leg["id"]))
    await test_session.refresh(row)
    assert row.picked_at is not None


@pytest.mark.asyncio
async def test_pick_unknown_key_is_422(api, test_session):
    trip = await _trip(api, test_session)
    await _board(test_session, trip, 0, [_option("2027-05-04:UA837", "UA837")])

    response = _pick(api, trip, 0, "2027-05-04:ZZ1")
    assert response.status_code == 422
    assert response.json()["detail"] == "That flight is not in today's list."


@pytest.mark.asyncio
async def test_pick_without_any_board_is_422(api, test_session):
    trip = await _trip(api, test_session)
    assert _pick(api, trip, 0, "2027-05-04:UA837").status_code == 422


@pytest.mark.asyncio
async def test_pick_refused_when_flag_off(api, test_session):
    trip = await _trip(api, test_session)
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)

    response = _pick(api, trip, 0, None)
    assert response.status_code == 409
    assert response.json()["detail"] == "Picking flights is turned off right now."
    assert _group(api, trip, 1, True).status_code == 409


@pytest.mark.asyncio
async def test_pick_refused_when_flights_are_bought(api, test_session):
    trip = await _trip(api, test_session)
    from datetime import date

    bought = api.post(
        f"/v1/trips/{trip['id']}/purchases",
        json={"kind": "flight", "price": "1446.00", "purchased_on": date.today().isoformat(), "label": "UA837"},
    )
    assert bought.status_code == 201, bought.text

    response = _pick(api, trip, 0, None)
    assert response.status_code == 409
    assert response.json()["detail"] == "These flights are marked as bought."


@pytest.mark.asyncio
async def test_pick_on_another_users_trip_is_404(api, test_session):
    trip = await _trip(api, test_session)
    other = await _create_user(test_session, email="other@example.com")
    _authorize_client(api, other)
    assert _pick(api, trip, 0, None).status_code == 404


@pytest.mark.asyncio
async def test_pick_on_an_unknown_leg_is_404(api, test_session):
    trip = await _trip(api, test_session)
    response = api.patch(f"/v1/trips/{trip['id']}/legs/{uuid.uuid4()}/pick", json={"key": None})
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_grouping_separate_then_together(api, test_session):
    trip = await _trip(api, test_session)

    split = _group(api, trip, 1, True)
    assert split.status_code == 200, split.text
    legs = split.json()["data"]["trip"]["legs"]
    assert legs[0]["ticket_id"] != legs[1]["ticket_id"]
    api.trigger.assert_awaited_once()

    together = _group(api, trip, 1, False).json()["data"]["trip"]["legs"]
    assert together[0]["ticket_id"] == together[1]["ticket_id"]


@pytest.mark.asyncio
async def test_grouping_that_changes_nothing_starts_no_check(api, test_session):
    trip = await _trip(api, test_session)
    _group(api, trip, 1, True)
    api.trigger.reset_mock()

    # Leg 0 is still on the shared ticket, so "together" changes nothing.
    same = _group(api, trip, 0, False)
    assert same.status_code == 200, same.text
    legs = same.json()["data"]["trip"]["legs"]
    assert legs[0]["ticket_id"] != legs[1]["ticket_id"]
    api.trigger.assert_not_awaited()


@pytest.mark.asyncio
async def test_grouping_refused_on_a_one_leg_trip(api, test_session):
    trip = await _trip(api, test_session, is_round_trip=False, return_date=None, track_hotels=False)
    response = _group(api, trip, 0, True)
    assert response.status_code == 422
    assert response.json()["detail"] == "This trip has one flight."


@pytest.mark.asyncio
async def test_a_failed_check_start_still_saves_the_pick(api, test_session, monkeypatch):
    from app.core.errors import PriceCheckWorkflowStartFailed

    monkeypatch.setattr(
        trip_legs_module, "trigger_price_check_workflow", AsyncMock(side_effect=PriceCheckWorkflowStartFailed())
    )
    trip = await _trip(api, test_session)
    await _board(test_session, trip, 0, [_option("2027-05-04:UA837", "UA837")])

    response = _pick(api, trip, 0, "2027-05-04:UA837")
    assert response.status_code == 200
    assert response.json()["data"]["trip"]["legs"][0]["picked_key"] == "2027-05-04:UA837"


@pytest.mark.asyncio
async def test_grouping_an_unknown_leg_is_404(api, test_session):
    trip = await _trip(api, test_session)
    response = api.patch(f"/v1/trips/{trip['id']}/legs/{uuid.uuid4()}/grouping", json={"separate": True})
    assert response.status_code == 404
