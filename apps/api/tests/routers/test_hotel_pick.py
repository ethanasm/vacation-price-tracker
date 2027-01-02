"""Saving the hotel picked for a trip, and the prices that follow it.

``PUT /v1/trips/{id}/hotel-pick``, and how the trip detail and list price a trip
once a hotel is picked.
"""

import uuid
from datetime import date, timedelta
from decimal import Decimal

import pytest
from app.core.constants import NotificationStatus, ThresholdType
from app.models.notification_outbox import NotificationOutbox
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripHotelPrefs
from app.routers.sse import _get_user_trips_with_snapshots
from sqlmodel import select

from tests.routers.test_excluded_offers import RITZ, _snapshot, _trip
from tests.routers.test_excluded_offers import api as api
from tests.test_snapshot_prices import _stay_hotel

KAMA = "h1:kama"


def _pick(client, trip_id, key):
    return client.put(f"/v1/trips/{trip_id}/hotel-pick", json={"key": key})


async def _prefs(test_session, trip_id) -> TripHotelPrefs | None:
    test_session.expire_all()
    return (
        await test_session.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == uuid.UUID(trip_id)))
    ).scalars().first()


@pytest.mark.asyncio
async def test_a_pick_is_saved_and_prices_the_trip_and_its_history(api, test_session):
    trip_id = await _trip(api, test_session, "pick@example.com")
    await _snapshot(
        test_session, trip_id, age=timedelta(days=1), hotels=[_stay_hotel("Ritz", 210), _stay_hotel("Kama", 240)]
    )
    await _snapshot(test_session, trip_id)

    response = _pick(api, trip_id, KAMA)

    assert response.status_code == 200, response.text
    trip = response.json()["data"]["trip"]
    assert trip["picked_hotel"] == {"key": KAMA, "name": "Kama"}
    assert Decimal(trip["current_hotel_price"]) == 250
    assert Decimal(trip["total_price"]) == 550
    reloaded = api.get(f"/v1/trips/{trip_id}").json()["data"]
    assert reloaded["trip"]["picked_hotel"]["key"] == KAMA
    assert sorted(Decimal(s["hotel_price"]) for s in reloaded["price_history"]) == [240, 250]
    listed = next(t for t in api.get("/v1/trips").json()["data"] if t["id"] == trip_id)
    assert Decimal(listed["total_price"]) == 550


@pytest.mark.asyncio
async def test_a_check_that_does_not_list_the_pick_has_no_total(api, test_session):
    trip_id = await _trip(api, test_session, "unlisted@example.com")
    await _snapshot(test_session, trip_id, age=timedelta(days=1))
    await _snapshot(test_session, trip_id, hotels=[_stay_hotel("Ritz", 200)])

    trip = _pick(api, trip_id, KAMA).json()["data"]["trip"]

    assert trip["picked_hotel"]["name"] == "Kama"
    assert trip["current_hotel_price"] is None
    assert trip["total_price"] is None
    assert Decimal(trip["current_flight_price"]) == 300
    listed = next(t for t in api.get("/v1/trips").json()["data"] if t["id"] == trip_id)
    assert listed["total_price"] is None


@pytest.mark.asyncio
async def test_the_hotel_alone_is_no_total_anywhere(api, test_session):
    trip_id = await _trip(api, test_session, "hotelonly@example.com")
    await _snapshot(test_session, trip_id)
    check = (
        await test_session.execute(select(PriceSnapshot).where(PriceSnapshot.trip_id == uuid.UUID(trip_id)))
    ).scalar_one()
    check.flight_price, check.total_price = None, check.hotel_price
    test_session.add(check)
    await test_session.commit()
    trip = (await test_session.execute(select(Trip).where(Trip.id == uuid.UUID(trip_id)))).scalar_one()

    detail = api.get(f"/v1/trips/{trip_id}").json()["data"]["trip"]
    listed = next(t for t in api.get("/v1/trips").json()["data"] if t["id"] == trip_id)
    [live] = await _get_user_trips_with_snapshots(test_session, trip.user_id)

    for shown, flight, hotel in (
        (detail, "current_flight_price", "current_hotel_price"),
        (listed, "current_flight_price", "current_hotel_price"),
        (live, "flight_price", "hotel_price"),
    ):
        assert (shown[flight], Decimal(shown[hotel]), shown["total_price"]) == (None, 200, None)


@pytest.mark.asyncio
async def test_clearing_the_pick_tracks_the_cheapest_again(api, test_session):
    trip_id = await _trip(api, test_session, "clear@example.com")
    await _snapshot(test_session, trip_id)
    _pick(api, trip_id, KAMA)

    trip = _pick(api, trip_id, None).json()["data"]["trip"]

    assert trip["picked_hotel"] is None
    assert Decimal(trip["total_price"]) == 500
    assert _pick(api, trip_id, None).status_code == 200


@pytest.mark.asyncio
async def test_a_changed_pick_lets_the_alert_fire_again(api, test_session):
    trip_id = await _trip(api, test_session, "rearm@example.com")
    await _snapshot(test_session, trip_id)
    rule = (
        await test_session.execute(select(NotificationRule).where(NotificationRule.trip_id == uuid.UUID(trip_id)))
    ).scalars().one()
    rule.last_notified_price = Decimal("500")
    await test_session.commit()

    _pick(api, trip_id, KAMA)

    await test_session.refresh(rule)
    assert rule.last_notified_price is None


@pytest.mark.asyncio
async def test_a_hotel_no_check_found_or_removed_cannot_be_picked(api, test_session):
    trip_id = await _trip(api, test_session, "unknown@example.com")
    await _snapshot(test_session, trip_id)
    assert _pick(api, trip_id, "h1:nowhere").status_code == 422

    api.post(f"/v1/trips/{trip_id}/excluded-offers", json={"kind": "hotel", "offer_key": RITZ})
    assert _pick(api, trip_id, RITZ).status_code == 422


@pytest.mark.asyncio
async def test_removing_the_picked_hotel_clears_the_pick(api, test_session):
    trip_id = await _trip(api, test_session, "remove@example.com")
    await _snapshot(test_session, trip_id)
    _pick(api, trip_id, KAMA)

    api.post(f"/v1/trips/{trip_id}/excluded-offers", json={"kind": "hotel", "offer_key": RITZ})
    assert (await _prefs(test_session, trip_id)).picked_hotel_key == KAMA
    api.post(f"/v1/trips/{trip_id}/excluded-offers", json={"kind": "hotel", "offer_key": KAMA})
    assert (await _prefs(test_session, trip_id)).picked_hotel_key is None


@pytest.mark.asyncio
async def test_a_new_hotel_search_clears_the_pick_and_other_edits_keep_it(api, test_session):
    trip_id = await _trip(api, test_session, "search@example.com")
    await _snapshot(test_session, trip_id)
    _pick(api, trip_id, KAMA)

    assert api.patch(f"/v1/trips/{trip_id}", json={"name": "Renamed"}).status_code == 200
    assert (await _prefs(test_session, trip_id)).picked_hotel_key == KAMA
    # Other nights, the same hotel: the pick stands and is priced for them.
    later = (date.today() + timedelta(days=60)).isoformat()
    assert api.patch(f"/v1/trips/{trip_id}", json={"return_date": later}).status_code == 200
    assert (await _prefs(test_session, trip_id)).picked_hotel_key == KAMA
    changed = api.patch(f"/v1/trips/{trip_id}", json={"destination_code": "LIH"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["data"]["picked_hotel"] is None
    assert (await _prefs(test_session, trip_id)).picked_hotel_key is None


@pytest.mark.asyncio
async def test_a_booked_hotel_cannot_be_changed_by_a_pick(api, test_session):
    trip_id = await _trip(api, test_session, "booked@example.com")
    await _snapshot(test_session, trip_id)
    _pick(api, trip_id, KAMA)
    bought = api.post(
        f"/v1/trips/{trip_id}/purchases",
        json={"kind": "hotel", "price": "199.00", "label": "Kama", "purchased_on": date.today().isoformat()},
    )
    assert bought.status_code == 201, bought.text

    assert _pick(api, trip_id, RITZ).status_code == 409
    trip = api.get(f"/v1/trips/{trip_id}").json()["data"]["trip"]
    assert Decimal(trip["total_price"]) == 300


@pytest.mark.asyncio
async def test_another_users_trip_is_not_found(api, test_session):
    trip_id = await _trip(api, test_session, "owner@example.com")
    await _snapshot(test_session, trip_id)
    await _trip(api, test_session, "stranger@example.com")
    assert _pick(api, trip_id, KAMA).status_code == 404


@pytest.mark.asyncio
async def test_a_pick_is_ignored_while_the_trip_does_not_track_hotels(api, test_session):
    trip_id = await _trip(api, test_session, "hotels-off@example.com")
    await _snapshot(test_session, trip_id)
    _pick(api, trip_id, KAMA)
    await _snapshot(test_session, trip_id, hotels=[_stay_hotel("Ritz", 200)])

    changed = api.patch(f"/v1/trips/{trip_id}", json={"track_hotels": False})

    assert changed.status_code == 200, changed.text
    for trip in (
        changed.json()["data"],
        api.get(f"/v1/trips/{trip_id}").json()["data"]["trip"],
        next(t for t in api.get("/v1/trips").json()["data"] if t["id"] == trip_id),
    ):
        assert trip["picked_hotel"] is None
        assert Decimal(trip["total_price"]) == 500
    # Turned back on, the pick is still theirs.
    assert api.patch(f"/v1/trips/{trip_id}", json={"track_hotels": True}).json()["data"]["picked_hotel"]["key"] == KAMA


@pytest.mark.asyncio
@pytest.mark.parametrize("key", [None, KAMA])
async def test_a_changed_pick_drops_alerts_waiting_for_the_digest(api, test_session, key):
    trip_id = await _trip(api, test_session, "pending@example.com")
    await _snapshot(test_session, trip_id, age=timedelta(days=1))
    await _snapshot(test_session, trip_id)
    if key is None:
        _pick(api, trip_id, KAMA)
    owner = (await test_session.execute(select(Trip.user_id).where(Trip.id == uuid.UUID(trip_id)))).scalar_one()
    checks = (
        await test_session.execute(select(PriceSnapshot.id).where(PriceSnapshot.trip_id == uuid.UUID(trip_id)))
    ).scalars().all()
    kinds = (ThresholdType.TRIP_TOTAL, ThresholdType.FLIGHT_TOTAL)
    for kind, snapshot_id in zip(kinds, checks, strict=True):
        test_session.add(
            NotificationOutbox(
                user_id=owner, trip_id=uuid.UUID(trip_id), snapshot_id=snapshot_id, threshold_type=kind,
                old_price=Decimal("520"), new_price=Decimal("500"),
            )
        )
    await test_session.commit()

    _pick(api, trip_id, key)

    test_session.expire_all()
    rows = (await test_session.execute(select(NotificationOutbox))).scalars().all()
    pending = [row.threshold_type for row in rows if row.status == NotificationStatus.PENDING]
    assert pending == [ThresholdType.FLIGHT_TOTAL]


@pytest.mark.asyncio
async def test_the_trip_page_and_the_list_show_the_same_verdict(api, test_session):
    trip_id = await _trip(api, test_session, "verdict@example.com")
    await _snapshot(test_session, trip_id)

    page = _pick(api, trip_id, KAMA).json()["data"]["trip"]["verdict"]

    assert page["kind"] == "trip" and page["line"]
    [card] = [c for c in api.get("/v1/insights").json()["data"]["trips"] if c["trip_id"] == trip_id]
    assert card["verdict"] == page
