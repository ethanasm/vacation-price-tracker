"""Every reader of a snapshot's prices reports hotels as stay totals.

A snapshot stored before 2026-12-09 can hold a hotel offer priced at its nightly
rate, which then became the stored hotel minimum and total. These tests pin the
correction on each read path, not only the trip list and detail.
"""

import uuid
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from app.models.price_snapshot import PriceSnapshot
from app.routers.chat import _get_user_trips_for_context
from app.routers.sse import _format_snapshot_update
from app.services.snapshot_prices import snapshot_prices
from app.tools import GetTripDetailsTool, ListTripsTool

from tests.tools.test_trip_tools import create_test_trip, create_test_user


def mixed_basis_snapshot(trip_id: uuid.UUID | None = None) -> PriceSnapshot:
    """Stored hotel minimum $42 came from a nightly-only offer; the stay is $432.39."""
    return PriceSnapshot(
        trip_id=trip_id or uuid.uuid4(),
        flight_price=Decimal("317"),
        hotel_price=Decimal("42"),
        total_price=Decimal("359"),
        created_at=datetime.now(UTC),
        raw_data={
            "flights": {"data": []},
            "hotels": {
                "data": [
                    {"id": "kama", "name": "KAMA", "price": 432.385, "total_price": 432.385,
                     "rooms": [], "provider": "skiplagged"},
                    {"id": "pod", "name": "Pod", "price": 41.74, "rooms": [], "provider": "skiplagged"},
                ]
            },
        },
    )


def test_recomputed_hotel_price_is_rounded_to_cents():
    _, hotel, total = snapshot_prices(mixed_basis_snapshot())
    assert hotel == Decimal("432.39")
    assert total == Decimal("749.39")


def test_no_flight_and_only_nightly_hotels_leaves_everything_unpriced():
    snapshot = mixed_basis_snapshot()
    snapshot.flight_price = None
    snapshot.raw_data["hotels"]["data"] = snapshot.raw_data["hotels"]["data"][1:]
    assert snapshot_prices(snapshot) == (None, None, None)


def test_sse_price_update_uses_stay_total_prices():
    trip = type("TripStub", (), {"id": uuid.uuid4(), "name": "NYC"})()
    update = _format_snapshot_update(trip, mixed_basis_snapshot())
    assert update["hotel_price"] == "432.39"
    assert update["total_price"] == "749.39"
    assert update["flight_price"] == "317"


@pytest.mark.asyncio
async def test_list_trips_tool_reports_stay_total(test_session):
    user = await create_test_user(test_session, "stay-list@example.com")
    trip = await create_test_trip(test_session, user.id, "Stay List")
    test_session.add(mixed_basis_snapshot(trip.id))
    await test_session.commit()

    result = await ListTripsTool().execute({}, str(user.id), test_session)

    assert result.data["trips"][0]["current_price"] == 749.39


@pytest.mark.asyncio
async def test_get_trip_details_tool_history_uses_stay_totals(test_session):
    user = await create_test_user(test_session, "stay-detail@example.com")
    trip = await create_test_trip(test_session, user.id, "Stay Detail")
    test_session.add(mixed_basis_snapshot(trip.id))
    await test_session.commit()

    result = await GetTripDetailsTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    [point] = result.data["price_history"]
    assert point["hotel"] == 432.39
    assert point["total"] == 749.39


@pytest.mark.asyncio
async def test_chat_context_prices_use_stay_totals(test_session):
    user = await create_test_user(test_session, "stay-chat@example.com")
    trip = await create_test_trip(test_session, user.id, "Stay Chat")
    test_session.add(mixed_basis_snapshot(trip.id))
    await test_session.commit()

    _, prices = await _get_user_trips_for_context(user.id, test_session)

    assert prices == {str(trip.id): 749.39}
