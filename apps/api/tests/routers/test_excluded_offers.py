"""Removing a flight or hotel from a trip's tracking, and restoring it.

``POST /v1/trips/{id}/excluded-offers`` and ``DELETE .../{exclusion_id}``, and
how the trip list, detail, PATCH and status responses price and list offers
once some are removed.
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.middleware.csrf import CsrfTokenInvalid
from app.models.price_snapshot import PriceSnapshot
from app.models.trip_excluded_offer import TripExcludedOffer
from app.routers import trips as trips_module
from app.services.excluded_offers import MAX_EXCLUSIONS_PER_TRIP
from sqlalchemy import func
from sqlmodel import select

from tests.test_snapshot_prices import FLIGHT_A, FLIGHT_B, FLIGHT_C, _kiwi_flight, _stay_hotel
from tests.test_trips import _authorize_client, _build_trip_payload, _create_trip, _create_user

RITZ = "h1:ritz"


@pytest.fixture
def api(client_with_csrf, mock_redis, monkeypatch):
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())
    return client_with_csrf


async def _trip(api, test_session, email: str, *, payload: dict | None = None) -> str:
    user = await _create_user(test_session, email=email)
    _authorize_client(api, user)
    response = _create_trip(api, payload or _build_trip_payload(), f"idem-{email}")
    assert response.status_code == 201, response.text
    return response.json()["data"]["id"]


def _one_way_payload(**overrides) -> dict:
    payload = _build_trip_payload(name="One way")
    payload["is_round_trip"] = False
    payload.pop("return_date")
    payload.update(overrides)
    return payload


async def _snapshot(
    test_session,
    trip_id: str,
    *,
    age: timedelta = timedelta(0),
    flights: list | None = None,
    hotels: list | None = None,
    flight_price: str = "300.00",
    hotel_price: str = "200.00",
) -> PriceSnapshot:
    """A check with flights A $300 / B $350 and hotels Ritz $200 / Kama $250 by default."""
    snapshot = PriceSnapshot(
        trip_id=uuid.UUID(trip_id),
        flight_price=Decimal(flight_price),
        hotel_price=Decimal(hotel_price),
        total_price=Decimal(flight_price) + Decimal(hotel_price),
        created_at=datetime.now(UTC) - age,
        raw_data={
            "flights": {
                "data": flights if flights is not None else [_kiwi_flight(300, "UA670"), _kiwi_flight(350, "UA672")]
            },
            "hotels": {
                "provider": "searchapi",
                "data": hotels if hotels is not None else [_stay_hotel("Ritz", 200), _stay_hotel("Kama", 250)]
            },
        },
    )
    test_session.add(snapshot)
    await test_session.commit()
    return snapshot


async def _exclusion(test_session, trip_id: str, kind: str, offer_key: str, **fields) -> TripExcludedOffer:
    row = TripExcludedOffer(trip_id=uuid.UUID(trip_id), kind=kind, offer_key=offer_key, label=offer_key, **fields)
    test_session.add(row)
    await test_session.commit()
    return row


async def _fill_to(test_session, trip_id: str, count: int) -> None:
    test_session.add_all(
        TripExcludedOffer(trip_id=uuid.UUID(trip_id), kind="hotel", offer_key=f"h1:filler {i}", label=f"Filler {i}")
        for i in range(count)
    )
    await test_session.commit()


async def _exclusion_count(test_session, trip_id: str) -> int:
    return (
        await test_session.execute(
            select(func.count())
            .select_from(TripExcludedOffer)
            .where(TripExcludedOffer.trip_id == uuid.UUID(trip_id))
        )
    ).scalar_one()


async def _kinds(test_session, trip_id: str) -> list[str]:
    rows = (
        await test_session.execute(
            select(TripExcludedOffer.kind).where(TripExcludedOffer.trip_id == uuid.UUID(trip_id))
        )
    ).scalars().all()
    return sorted(rows)


def _remove(api, trip_id: str, kind: str, offer_key: str):
    return api.post(f"/v1/trips/{trip_id}/excluded-offers", json={"kind": kind, "offer_key": offer_key})


def _detail(api, trip_id: str) -> dict:
    response = api.get(f"/v1/trips/{trip_id}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _flight_keys(snapshot: dict) -> set[str]:
    return {offer["stable_key"] for offer in snapshot["flight_offers"]}


# ---------------------------------------------------------------------------
# Remove
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_remove_flight_hides_it_and_reprices(api, test_session):
    trip_id = await _trip(api, test_session, "remove@example.com")
    await _snapshot(test_session, trip_id, age=timedelta(days=1))
    await _snapshot(test_session, trip_id)

    response = _remove(api, trip_id, "flight", FLIGHT_A)

    assert response.status_code == 201, response.text
    removed = response.json()["data"]
    assert removed["kind"] == "flight"
    assert removed["offer_key"] == FLIGHT_A
    assert removed["label"] == "UA670"
    uuid.UUID(removed["id"])
    assert removed["created_at"]

    detail = _detail(api, trip_id)
    trip = detail["trip"]
    assert trip["current_flight_price"] == "350.00"
    assert trip["current_hotel_price"] == "200.00"
    assert trip["total_price"] == "550.00"
    assert [o["id"] for o in trip["excluded_offers"]] == [removed["id"]]
    assert len(detail["price_history"]) == 2
    for snapshot in detail["price_history"]:
        assert _flight_keys(snapshot) == {FLIGHT_B}
        assert snapshot["flight_price"] == "350.00"
        assert snapshot["hotel_price"] == "200.00"
        assert snapshot["total_price"] == "550.00"
        assert len(snapshot["hotel_offers"]) == 2

    listed = api.get("/v1/trips").json()["data"]
    assert [(t["id"], t["total_price"]) for t in listed] == [(trip_id, "550.00")]


@pytest.mark.asyncio
async def test_remove_hotel_hides_it_and_reprices(api, test_session):
    trip_id = await _trip(api, test_session, "remove-hotel@example.com")
    await _snapshot(test_session, trip_id)

    response = _remove(api, trip_id, "hotel", RITZ)

    assert response.status_code == 201, response.text
    assert response.json()["data"]["label"] == "Ritz"
    snapshot = _detail(api, trip_id)["price_history"][0]
    assert [o["name"] for o in snapshot["hotel_offers"]] == ["Kama"]
    assert snapshot["hotel_price"] == "250.00"
    assert snapshot["total_price"] == "550.00"
    assert len(snapshot["flight_offers"]) == 2


@pytest.mark.asyncio
async def test_list_trips_loads_exclusions_once(api, test_session, monkeypatch):
    trip_id = await _trip(api, test_session, "list-once@example.com")
    second = _create_trip(api, _build_trip_payload(name="Second"), "idem-list-once-2").json()["data"]["id"]
    await _snapshot(test_session, trip_id)
    await _snapshot(test_session, second)
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)

    real = trips_module.load_exclusions
    calls: list[list[uuid.UUID]] = []

    async def spy(session, trip_ids):
        calls.append(list(trip_ids))
        return await real(session, trip_ids)

    monkeypatch.setattr(trips_module, "load_exclusions", spy)
    listed = {t["id"]: t["total_price"] for t in api.get("/v1/trips").json()["data"]}

    assert listed == {trip_id: "550.00", second: "500.00"}
    assert len(calls) == 1
    assert {str(t) for t in calls[0]} == {trip_id, second}


@pytest.mark.asyncio
async def test_remove_is_idempotent(api, test_session):
    trip_id = await _trip(api, test_session, "idempotent@example.com")
    await _snapshot(test_session, trip_id)

    first = _remove(api, trip_id, "flight", FLIGHT_A)
    second = _remove(api, trip_id, "flight", FLIGHT_A)

    assert first.status_code == 201
    assert second.status_code == 200
    assert second.json()["data"]["id"] == first.json()["data"]["id"]
    assert await _exclusion_count(test_session, trip_id) == 1


@pytest.mark.asyncio
async def test_re_remove_at_cap_returns_existing(api, test_session):
    trip_id = await _trip(api, test_session, "re-remove-cap@example.com")
    await _snapshot(test_session, trip_id)
    await _fill_to(test_session, trip_id, MAX_EXCLUSIONS_PER_TRIP - 1)
    existing = await _exclusion(test_session, trip_id, "flight", FLIGHT_A)

    response = _remove(api, trip_id, "flight", FLIGHT_A)

    assert response.status_code == 200, response.text
    assert response.json()["data"]["id"] == str(existing.id)
    assert await _exclusion_count(test_session, trip_id) == MAX_EXCLUSIONS_PER_TRIP


@pytest.mark.asyncio
async def test_re_remove_of_a_key_no_longer_offered_returns_existing(api, test_session):
    trip_id = await _trip(api, test_session, "re-remove-gone@example.com")
    await _snapshot(test_session, trip_id)
    existing = await _exclusion(test_session, trip_id, "flight", FLIGHT_C)

    response = _remove(api, trip_id, "flight", FLIGHT_C)

    assert response.status_code == 200
    assert response.json()["data"]["id"] == str(existing.id)


@pytest.mark.asyncio
async def test_remove_unknown_key_422(api, test_session):
    trip_id = await _trip(api, test_session, "unknown@example.com")

    # No checks yet: nothing can be removed.
    assert _remove(api, trip_id, "flight", FLIGHT_A).status_code == 422

    await _snapshot(test_session, trip_id)
    response = _remove(api, trip_id, "flight", "f1:2030-01-01:ZZ1")
    assert response.status_code == 422
    assert response.json()["type"].endswith("offer-not-found")
    # A key of the other kind is not found either.
    assert _remove(api, trip_id, "hotel", FLIGHT_A).status_code == 422
    assert _remove(api, trip_id, "flight", RITZ).status_code == 422
    assert await _exclusion_count(test_session, trip_id) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        {"kind": "flight", "offer_key": ""},
        {"kind": "flight", "offer_key": "f" * 513},
        {"kind": "car", "offer_key": FLIGHT_A},
        {"offer_key": FLIGHT_A},
    ],
)
async def test_remove_rejects_malformed_body(api, test_session, body):
    trip_id = await _trip(api, test_session, "malformed@example.com")
    await _snapshot(test_session, trip_id)

    response = api.post(f"/v1/trips/{trip_id}/excluded-offers", json=body)

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_remove_cap_422(api, test_session):
    trip_id = await _trip(api, test_session, "cap@example.com")
    await _snapshot(test_session, trip_id)
    await _fill_to(test_session, trip_id, MAX_EXCLUSIONS_PER_TRIP)

    response = _remove(api, trip_id, "flight", FLIGHT_A)

    assert response.status_code == 422
    assert response.json()["type"].endswith("excluded-offer-limit-exceeded")
    assert await _exclusion_count(test_session, trip_id) == MAX_EXCLUSIONS_PER_TRIP


@pytest.mark.asyncio
async def test_remove_key_from_older_check_within_48h(api, test_session):
    """The window is 48 h back from the trip's newest check, not from now."""
    trip_id = await _trip(api, test_session, "window@example.com")
    newest_age = timedelta(days=5)
    await _snapshot(
        test_session,
        trip_id,
        age=newest_age,
        flights=[_kiwi_flight(350, "UA672")],
        hotels=[_stay_hotel("Ritz Carlton", 200)],
        flight_price="350.00",
    )
    await _snapshot(
        test_session,
        trip_id,
        age=newest_age + timedelta(hours=47),
        flights=[_kiwi_flight(300, "UA670")],
        hotels=[_stay_hotel("ritz   carlton", 210)],
        hotel_price="210.00",
    )
    await _snapshot(
        test_session,
        trip_id,
        age=newest_age + timedelta(hours=49),
        flights=[_kiwi_flight(280, "UA674")],
    )

    assert _remove(api, trip_id, "flight", FLIGHT_A).status_code == 201
    assert _remove(api, trip_id, "flight", FLIGHT_C).status_code == 422

    hotel = _remove(api, trip_id, "hotel", "h1:ritz carlton")
    assert hotel.status_code == 201
    # Labelled from the newest check that has it.
    assert hotel.json()["data"]["label"] == "Ritz Carlton"


@pytest.mark.asyncio
async def test_remove_survives_a_concurrent_insert(api, test_session, monkeypatch):
    """Two removes racing past the existence check: the loser returns the winner's row."""
    trip_id = await _trip(api, test_session, "race@example.com")
    await _snapshot(test_session, trip_id)
    real = trips_module._recent_offer_label
    winner: list[TripExcludedOffer] = []

    async def racing(db, trip_uuid, kind, offer_key):
        label = await real(db, trip_uuid, kind, offer_key)
        winner.append(await _exclusion(test_session, trip_id, kind, offer_key))
        return label

    monkeypatch.setattr(trips_module, "_recent_offer_label", racing)
    response = _remove(api, trip_id, "flight", FLIGHT_A)

    assert response.status_code == 200, response.text
    assert response.json()["data"]["id"] == str(winner[0].id)
    assert await _exclusion_count(test_session, trip_id) == 1


@pytest.mark.asyncio
async def test_remove_conflict_without_a_winner_row_is_409(api, test_session, monkeypatch):
    trip_id = await _trip(api, test_session, "race-409@example.com")
    await _snapshot(test_session, trip_id)
    real = trips_module._recent_offer_label

    async def racing(db, trip_uuid, kind, offer_key):
        label = await real(db, trip_uuid, kind, offer_key)
        await _exclusion(test_session, trip_id, kind, offer_key)
        return label

    monkeypatch.setattr(trips_module, "_recent_offer_label", racing)
    monkeypatch.setattr(trips_module, "_find_exclusion", AsyncMock(return_value=None))

    assert _remove(api, trip_id, "flight", FLIGHT_A).status_code == 409


@pytest.mark.asyncio
async def test_remove_requires_csrf(client, test_session, mock_redis, monkeypatch):
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    user = await _create_user(test_session, email="csrf@example.com")
    _authorize_client(client, user)

    # The CSRF middleware raises before the route runs (as for every trip mutation).
    with pytest.raises(CsrfTokenInvalid):
        client.post(f"/v1/trips/{uuid.uuid4()}/excluded-offers", json={"kind": "flight", "offer_key": FLIGHT_A})
    with pytest.raises(CsrfTokenInvalid):
        client.delete(f"/v1/trips/{uuid.uuid4()}/excluded-offers/{uuid.uuid4()}")


@pytest.mark.asyncio
async def test_other_users_trip_404(api, test_session):
    owner_trip = await _trip(api, test_session, "owner@example.com")
    await _snapshot(test_session, owner_trip)
    removed = _remove(api, owner_trip, "flight", FLIGHT_A).json()["data"]

    other_trip = await _trip(api, test_session, "intruder@example.com")  # now signed in as the intruder

    assert _remove(api, owner_trip, "flight", FLIGHT_B).status_code == 404
    assert api.delete(f"/v1/trips/{owner_trip}/excluded-offers/{removed['id']}").status_code == 404
    # The owner's exclusion id under the intruder's own trip is not found either.
    assert api.delete(f"/v1/trips/{other_trip}/excluded-offers/{removed['id']}").status_code == 404
    assert api.delete(f"/v1/trips/{other_trip}/excluded-offers/{uuid.uuid4()}").status_code == 404
    assert await _exclusion_count(test_session, owner_trip) == 1


# ---------------------------------------------------------------------------
# PATCH, status and restore
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_patch_response_prices_exclude_removed(api, test_session):
    trip_id = await _trip(api, test_session, "patch-prices@example.com")
    await _snapshot(test_session, trip_id)
    assert _remove(api, trip_id, "flight", FLIGHT_A).status_code == 201

    patched = api.patch(f"/v1/trips/{trip_id}", json={"name": "Renamed"})
    assert patched.status_code == 200, patched.text
    data = patched.json()["data"]
    assert data["current_flight_price"] == "350.00"
    assert data["total_price"] == "550.00"
    assert [o["offer_key"] for o in data["excluded_offers"]] == [FLIGHT_A]

    paused = api.patch(f"/v1/trips/{trip_id}/status", json={"status": "paused"})
    assert paused.status_code == 200
    assert paused.json()["data"]["total_price"] == "550.00"


@pytest.mark.asyncio
async def test_restore_brings_offer_and_history_back(api, test_session):
    trip_id = await _trip(api, test_session, "restore@example.com")
    await _snapshot(test_session, trip_id, age=timedelta(days=1))
    await _snapshot(test_session, trip_id)
    removed = _remove(api, trip_id, "flight", FLIGHT_A).json()["data"]

    response = api.delete(f"/v1/trips/{trip_id}/excluded-offers/{removed['id']}")

    assert response.status_code == 204
    detail = _detail(api, trip_id)
    assert detail["trip"]["total_price"] == "500.00"
    assert detail["trip"]["excluded_offers"] == []
    for snapshot in detail["price_history"]:
        assert _flight_keys(snapshot) == {FLIGHT_A, FLIGHT_B}
        assert snapshot["flight_price"] == "300.00"
    assert api.delete(f"/v1/trips/{trip_id}/excluded-offers/{removed['id']}").status_code == 404


@pytest.mark.asyncio
async def test_patch_dates_clears_flight_exclusions_keeps_hotels(api, test_session):
    trip_id = await _trip(api, test_session, "patch-dates@example.com")
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)
    await _exclusion(test_session, trip_id, "hotel", RITZ)

    new_depart = (date.today() + timedelta(days=31)).isoformat()
    response = api.patch(f"/v1/trips/{trip_id}", json={"depart_date": new_depart})

    assert response.status_code == 200, response.text
    assert [o["kind"] for o in response.json()["data"]["excluded_offers"]] == ["hotel"]
    assert await _kinds(test_session, trip_id) == ["hotel"]


@pytest.mark.asyncio
async def test_patch_origin_clears_flight_exclusions(api, test_session):
    trip_id = await _trip(api, test_session, "patch-flight-fields@example.com")
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)
    await _exclusion(test_session, trip_id, "hotel", RITZ)

    assert api.patch(f"/v1/trips/{trip_id}", json={"origin_airport": "OAK"}).status_code == 200
    assert await _kinds(test_session, trip_id) == ["hotel"]


@pytest.mark.asyncio
async def test_patch_return_date_clears_only_removals_that_name_a_return(api, test_session):
    trip_id = await _trip(api, test_session, "patch-return@example.com")
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)
    await _exclusion(test_session, trip_id, "flight", f"{FLIGHT_B}|2026-08-29:UA673")
    await _exclusion(test_session, trip_id, "hotel", RITZ)

    change = {"return_date": (date.today() + timedelta(days=40)).isoformat()}
    assert api.patch(f"/v1/trips/{trip_id}", json=change).status_code == 200
    assert await _kinds(test_session, trip_id) == ["flight", "hotel"]


@pytest.mark.asyncio
async def test_patch_round_trip_to_one_way_clears_flights(api, test_session):
    trip_id = await _trip(api, test_session, "patch-one-way@example.com")
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)
    await _exclusion(test_session, trip_id, "hotel", RITZ)

    response = api.patch(f"/v1/trips/{trip_id}", json={"is_round_trip": False})

    assert response.status_code == 200, response.text
    assert response.json()["data"]["return_date"] is None
    assert await _kinds(test_session, trip_id) == ["hotel"]


@pytest.mark.asyncio
async def test_patch_destination_clears_hotels(api, test_session):
    trip_id = await _trip(api, test_session, "patch-destination@example.com")
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)
    await _exclusion(test_session, trip_id, "hotel", RITZ)

    response = api.patch(f"/v1/trips/{trip_id}", json={"destination_code": "OGG"})

    assert response.status_code == 200, response.text
    assert response.json()["data"]["excluded_offers"] == []
    assert await _kinds(test_session, trip_id) == []


@pytest.mark.asyncio
async def test_patch_hotel_city_clears_hotels_only(api, test_session):
    trip_id = await _trip(api, test_session, "patch-city@example.com")
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)
    await _exclusion(test_session, trip_id, "hotel", RITZ)

    response = api.patch(f"/v1/trips/{trip_id}", json={"hotel_prefs": {"city": "Waikiki"}})

    assert response.status_code == 200, response.text
    assert await _kinds(test_session, trip_id) == ["flight"]


@pytest.mark.asyncio
async def test_patch_unchanged_values_keeps_exclusions(api, test_session):
    payload = _build_trip_payload()
    trip_id = await _trip(api, test_session, "patch-same@example.com", payload=payload)
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)
    await _exclusion(test_session, trip_id, "hotel", RITZ)

    response = api.patch(
        f"/v1/trips/{trip_id}",
        json={
            "name": "Renamed",
            "origin_airport": payload["origin_airport"],
            "destination_code": payload["destination_code"],
            "depart_date": payload["depart_date"],
            "return_date": payload["return_date"],
            "is_round_trip": True,
            "adults": 2,
            "hotel_prefs": {"city": "Honolulu", "rooms": 2},
        },
    )

    assert response.status_code == 200, response.text
    assert await _kinds(test_session, trip_id) == ["flight", "hotel"]


@pytest.mark.asyncio
async def test_patch_one_way_resending_one_way_keeps_exclusions(api, test_session):
    """A one-way trip re-sending is_round_trip=false (return_date stays None) keeps them,
    and a missing hotel city compares equal to an empty one."""
    payload = _one_way_payload(track_hotels=False)
    payload.pop("hotel_prefs")
    trip_id = await _trip(api, test_session, "patch-one-way-same@example.com", payload=payload)
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)
    await _exclusion(test_session, trip_id, "hotel", RITZ)

    response = api.patch(
        f"/v1/trips/{trip_id}",
        json={"is_round_trip": False, "hotel_prefs": {"city": ""}},
    )

    assert response.status_code == 200, response.text
    assert await _kinds(test_session, trip_id) == ["flight", "hotel"]


@pytest.mark.asyncio
async def test_detail_lists_excluded_offers_newest_first(api, test_session):
    trip_id = await _trip(api, test_session, "listing@example.com")
    now = datetime.now(UTC)
    oldest = await _exclusion(test_session, trip_id, "hotel", RITZ, created_at=now - timedelta(days=2))
    newest = await _exclusion(test_session, trip_id, "flight", FLIGHT_B, created_at=now)
    middle = await _exclusion(test_session, trip_id, "flight", FLIGHT_A, created_at=now - timedelta(days=1))

    listed = _detail(api, trip_id)["trip"]["excluded_offers"]

    assert [o["id"] for o in listed] == [str(newest.id), str(middle.id), str(oldest.id)]
    assert listed[0] == {
        "id": str(newest.id),
        "kind": "flight",
        "offer_key": FLIGHT_B,
        "label": FLIGHT_B,
        "created_at": listed[0]["created_at"],
    }
