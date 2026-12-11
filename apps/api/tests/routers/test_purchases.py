"""Marking a trip's flights or hotel as bought, and undoing it.

``POST /v1/trips/{id}/purchases`` and ``DELETE .../{purchase_id}``, and how
the trip list, detail, PATCH, status and refresh endpoints treat a bought side:
absent from prices and offers, kept as a record, with the alert adjusted.
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.core.constants import NotificationStatus, ThresholdType
from app.core.errors import PriceCheckWorkflowStartFailed
from app.middleware.csrf import CsrfTokenInvalid
from app.models.notification_outbox import NotificationOutbox
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_purchase import TripPurchase
from app.models.user import User
from app.routers import trips as trips_module
from sqlalchemy import event, func
from sqlmodel import select

from tests.routers.test_excluded_offers import _exclusion, _kinds, _snapshot
from tests.test_snapshot_prices import FLIGHT_A
from tests.test_trips import _authorize_client, _build_trip_payload, _create_trip, _create_user

ROUTE_INSIGHTS = {
    "price_level": "low",
    "price_level_code": 1,
    "lowest_price": 300,
    "typical_low": 320,
    "typical_high": 450,
    "history": [[date.today().isoformat(), 310]],
}


@pytest.fixture
def refresh_mock():
    return AsyncMock()


@pytest.fixture
def api(client_with_csrf, mock_redis, monkeypatch, refresh_mock):
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", refresh_mock)
    return client_with_csrf


async def _trip(api, test_session, email: str, *, payload: dict | None = None) -> str:
    user = await _create_user(test_session, email=email)
    _authorize_client(api, user)
    response = _create_trip(api, payload or _build_trip_payload(), f"idem-{email}")
    assert response.status_code == 201, response.text
    return response.json()["data"]["id"]


def _mark(api, trip_id: str, kind: str, **overrides):
    body = {
        "kind": kind,
        "price": "512.00",
        "purchased_on": date.today().isoformat(),
        "label": "UA670" if kind == "flight" else "Ritz",
    }
    body.update(overrides)
    return api.post(f"/v1/trips/{trip_id}/purchases", json=body)


def _bought(api, trip_id: str, kind: str, **overrides) -> dict:
    response = _mark(api, trip_id, kind, **overrides)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _undo(api, trip_id: str, purchase_id: str):
    return api.delete(f"/v1/trips/{trip_id}/purchases/{purchase_id}")


def _detail(api, trip_id: str) -> dict:
    response = api.get(f"/v1/trips/{trip_id}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _listed(api, trip_id: str) -> dict:
    [trip] = [t for t in api.get("/v1/trips").json()["data"] if t["id"] == trip_id]
    return trip


async def _db_trip(test_session, trip_id: str) -> Trip:
    trip = (await test_session.execute(select(Trip).where(Trip.id == uuid.UUID(trip_id)))).scalars().one()
    await test_session.refresh(trip)
    return trip


async def _rule(test_session, trip_id: str) -> NotificationRule:
    rule = (
        (await test_session.execute(select(NotificationRule).where(NotificationRule.trip_id == uuid.UUID(trip_id))))
        .scalars()
        .one()
    )
    await test_session.refresh(rule)
    return rule


async def _arm(test_session, trip_id: str) -> None:
    """Set the rule's dedup marker, as the worker does when an alert fires."""
    rule = await _rule(test_session, trip_id)
    rule.last_notified_price = Decimal("450.00")
    rule.last_notified_at = datetime.now(UTC)
    await test_session.commit()


async def _purchase_count(test_session, trip_id: str) -> int:
    return (
        await test_session.execute(
            select(func.count()).select_from(TripPurchase).where(TripPurchase.trip_id == uuid.UUID(trip_id))
        )
    ).scalar_one()


async def _set_rule(test_session, trip_id: str, **fields) -> None:
    rule = await _rule(test_session, trip_id)
    for name, value in fields.items():
        setattr(rule, name, value)
    await test_session.commit()


# ---------------------------------------------------------------------------
# Mark bought
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_mark_flights_bought(api, test_session):
    trip_id = await _trip(api, test_session, "mark@example.com")
    today = date.today().isoformat()

    response = _mark(api, trip_id, "flight", price="512", label="  UA670 + UA671  ", offer_key=FLIGHT_A)

    assert response.status_code == 201, response.text
    purchase = response.json()["data"]
    uuid.UUID(purchase["id"])
    assert purchase == {
        "id": purchase["id"],
        "kind": "flight",
        "price": "512.00",
        "purchased_on": today,
        "label": "UA670 + UA671",
        "offer_key": FLIGHT_A,
        "created_at": purchase["created_at"],
    }
    assert purchase["created_at"]
    trip = await _db_trip(test_session, trip_id)
    assert trip.track_flights is False
    assert trip.track_hotels is True

    detail = _detail(api, trip_id)["trip"]
    assert detail["track_flights"] is False
    assert detail["purchases"] == [purchase]


@pytest.mark.asyncio
async def test_mark_requires_the_callers_trip(api, test_session):
    owner_trip = await _trip(api, test_session, "mark-owner@example.com")
    await _trip(api, test_session, "mark-intruder@example.com")  # now signed in as the intruder

    response = _mark(api, owner_trip, "flight")

    assert response.status_code == 404
    assert response.json()["type"].endswith("trip-not-found")
    assert _mark(api, str(uuid.uuid4()), "flight").status_code == 404
    assert await _purchase_count(test_session, owner_trip) == 0


@pytest.mark.asyncio
async def test_mark_twice_is_already_bought(api, test_session):
    trip_id = await _trip(api, test_session, "twice@example.com")
    first = _bought(api, trip_id, "flight")

    # Checked before "side not tracked": the first mark turned tracking off.
    response = _mark(api, trip_id, "flight", price="600")

    assert response.status_code == 409
    assert response.json()["type"].endswith("already-bought")
    assert _detail(api, trip_id)["trip"]["purchases"] == [first]


@pytest.mark.asyncio
async def test_mark_a_side_never_tracked_is_422(api, test_session):
    payload = _build_trip_payload()
    payload["track_hotels"] = False
    payload.pop("hotel_prefs")
    trip_id = await _trip(api, test_session, "untracked@example.com", payload=payload)

    response = _mark(api, trip_id, "hotel")

    assert response.status_code == 422
    assert response.json()["type"].endswith("side-not-tracked")
    assert await _purchase_count(test_session, trip_id) == 0


@pytest.mark.asyncio
async def test_mark_race_is_already_bought(api, test_session, monkeypatch):
    """Two marks racing past the existence check: the loser gets 409."""
    trip_id = await _trip(api, test_session, "mark-race@example.com")
    await _arm(test_session, trip_id)
    real = trips_module._find_purchase

    async def racing(db, trip_uuid, kind):
        found = await real(db, trip_uuid, kind)
        test_session.add(
            TripPurchase(trip_id=trip_uuid, kind=kind, price=Decimal("400"), purchased_on=date.today(), label="won")
        )
        await test_session.commit()
        return found

    monkeypatch.setattr(trips_module, "_find_purchase", racing)
    response = _mark(api, trip_id, "flight")

    assert response.status_code == 409, response.text
    assert response.json()["type"].endswith("already-bought")
    assert await _purchase_count(test_session, trip_id) == 1
    # The loser's rollback left the trip and the alert marker as they were.
    assert (await _db_trip(test_session, trip_id)).track_flights is True
    assert (await _rule(test_session, trip_id)).last_notified_price == Decimal("450.00")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "overrides",
    [
        {"price": "0"},
        {"price": "-5"},
        {"price": "100000.01"},
        {"price": "12.345"},
        {"purchased_on": "2019-12-31"},
        {"purchased_on": (date.today() + timedelta(days=2)).isoformat()},
        {"label": ""},
        {"label": "   "},
        {"label": "x" * 201},
        {"offer_key": "k" * 513},
        {"offer_key": ""},
        {"kind": "car"},
    ],
)
async def test_mark_rejects_invalid_body(api, test_session, overrides):
    trip_id = await _trip(api, test_session, "invalid@example.com")

    body = {"kind": "flight", **overrides}
    response = _mark(api, trip_id, body.pop("kind"), **body)

    assert response.status_code == 422, response.text
    assert response.json()["type"].endswith("validation-error")
    assert await _purchase_count(test_session, trip_id) == 0


@pytest.mark.asyncio
async def test_mark_accepts_boundary_values(api, test_session):
    trip_id = await _trip(api, test_session, "boundary@example.com")

    flights = _bought(api, trip_id, "flight", price="100000", purchased_on="2020-01-01", label="x" * 200)
    tomorrow = (date.today() + timedelta(days=1)).isoformat()
    hotel = _bought(api, trip_id, "hotel", price="0.01", purchased_on=tomorrow, offer_key=None)

    assert flights["price"] == "100000.00"
    assert flights["purchased_on"] == "2020-01-01"
    assert len(flights["label"]) == 200
    assert flights["offer_key"] is None
    assert hotel["purchased_on"] == tomorrow
    assert hotel["price"] == "0.01"


@pytest.mark.asyncio
async def test_mark_clears_the_alert_dedup_marker(api, test_session):
    trip_id = await _trip(api, test_session, "mark-dedup@example.com")
    await _arm(test_session, trip_id)

    _bought(api, trip_id, "flight")

    rule = await _rule(test_session, trip_id)
    assert rule.last_notified_price is None
    assert rule.last_notified_at is None
    # The rule itself is never rewritten.
    assert rule.threshold_value == Decimal("2000.00")


async def _enqueue_alert(
    test_session, trip_id: str, *, status=NotificationStatus.PENDING, threshold_type=ThresholdType.TRIP_TOTAL
) -> NotificationOutbox:
    """An alert the worker enqueued from a check that still priced both sides."""
    trip = await _db_trip(test_session, trip_id)
    snapshot = await _snapshot(test_session, trip_id)
    row = NotificationOutbox(
        user_id=trip.user_id,
        trip_id=trip.id,
        snapshot_id=snapshot.id,
        new_price=Decimal("500.00"),
        threshold_type=threshold_type,
        threshold_value=Decimal("2000.00"),
        status=status,
    )
    test_session.add(row)
    await test_session.commit()
    return row


async def _outbox(test_session, trip_id: str) -> list[NotificationOutbox]:
    rows = (
        (await test_session.execute(select(NotificationOutbox).where(NotificationOutbox.trip_id == uuid.UUID(trip_id))))
        .scalars()
        .all()
    )
    for row in rows:
        await test_session.refresh(row)
    return list(rows)


@pytest.mark.asyncio
async def test_mark_drains_the_trips_pending_alerts(api, test_session):
    """An alert priced before the purchase never goes out after it."""
    trip_id = await _trip(api, test_session, "mark-outbox@example.com")
    pending = await _enqueue_alert(test_session, trip_id)
    flight_only = await _enqueue_alert(test_session, trip_id, threshold_type=ThresholdType.FLIGHT_TOTAL)
    hotel_only = await _enqueue_alert(test_session, trip_id, threshold_type=ThresholdType.HOTEL_TOTAL)
    sent = await _enqueue_alert(test_session, trip_id, status=NotificationStatus.SENT)
    other_trip = await _trip(api, test_session, "mark-outbox-other@example.com")
    other = await _enqueue_alert(test_session, other_trip)
    _authorize_client(api, await test_session.get(User, (await _db_trip(test_session, trip_id)).user_id))

    _bought(api, trip_id, "flight")

    rows = {row.id: row for row in await _outbox(test_session, trip_id)}
    # Drained the way the digest drains rows it won't send: marked sent.
    assert rows[pending.id].status == NotificationStatus.SENT
    assert rows[pending.id].sent_at is not None
    assert rows[flight_only.id].status == NotificationStatus.SENT
    # A hotel-only alert never priced the flights, so it still goes out.
    assert rows[hotel_only.id].status == NotificationStatus.PENDING
    assert rows[sent.id].status == NotificationStatus.SENT
    [other_row] = await _outbox(test_session, other_trip)
    assert (other_row.id, other_row.status) == (other.id, NotificationStatus.PENDING)


@pytest.mark.asyncio
async def test_mark_race_keeps_pending_alerts(api, test_session, monkeypatch):
    """A mark that loses the race rolls back the drain too."""
    trip_id = await _trip(api, test_session, "mark-outbox-race@example.com")
    await _enqueue_alert(test_session, trip_id)
    real = trips_module._find_purchase

    async def racing(db, trip_uuid, kind):
        found = await real(db, trip_uuid, kind)
        test_session.add(
            TripPurchase(trip_id=trip_uuid, kind=kind, price=Decimal("400"), purchased_on=date.today(), label="won")
        )
        await test_session.commit()
        return found

    monkeypatch.setattr(trips_module, "_find_purchase", racing)
    assert _mark(api, trip_id, "flight").status_code == 409

    [row] = await _outbox(test_session, trip_id)
    assert row.status == NotificationStatus.PENDING


@pytest.mark.asyncio
async def test_mark_without_a_rule(api, test_session):
    trip_id = await _trip(api, test_session, "no-rule@example.com")
    await test_session.delete(await _rule(test_session, trip_id))
    await test_session.commit()

    purchase = _bought(api, trip_id, "hotel")
    assert _undo(api, trip_id, purchase["id"]).status_code == 204

    assert _detail(api, trip_id)["trip"]["alert_adjustment"] is None


@pytest.mark.asyncio
async def test_mark_requires_csrf(client, test_session, mock_redis, monkeypatch):
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    user = await _create_user(test_session, email="purchase-csrf@example.com")
    _authorize_client(client, user)

    with pytest.raises(CsrfTokenInvalid):
        client.post(f"/v1/trips/{uuid.uuid4()}/purchases", json={})
    with pytest.raises(CsrfTokenInvalid):
        client.delete(f"/v1/trips/{uuid.uuid4()}/purchases/{uuid.uuid4()}")


# ---------------------------------------------------------------------------
# Undo
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_undo_restores_tracking_and_clears_the_marker(api, test_session):
    trip_id = await _trip(api, test_session, "undo@example.com")
    await _snapshot(test_session, trip_id)
    purchase = _bought(api, trip_id, "flight")
    await _arm(test_session, trip_id)

    response = _undo(api, trip_id, purchase["id"])

    assert response.status_code == 204
    trip = await _db_trip(test_session, trip_id)
    assert trip.track_flights is True
    rule = await _rule(test_session, trip_id)
    assert rule.last_notified_price is None
    assert rule.last_notified_at is None
    detail = _detail(api, trip_id)
    assert detail["trip"]["purchases"] == []
    assert detail["trip"]["alert_adjustment"] is None
    assert detail["trip"]["total_price"] == "500.00"
    assert len(detail["price_history"][0]["flight_offers"]) == 2
    assert await _purchase_count(test_session, trip_id) == 0


@pytest.mark.asyncio
async def test_undo_starts_a_price_check(api, test_session, refresh_mock):
    """The latest check left the undone side out; a fresh one prices it again."""
    trip_id = await _trip(api, test_session, "undo-refresh@example.com")
    purchase = _bought(api, trip_id, "flight")
    refresh_mock.reset_mock()

    assert _undo(api, trip_id, purchase["id"]).status_code == 204

    refresh_mock.assert_awaited_once_with(uuid.UUID(trip_id))


@pytest.mark.asyncio
async def test_undo_succeeds_when_the_check_cannot_start(api, test_session, refresh_mock, caplog):
    trip_id = await _trip(api, test_session, "undo-refresh-fail@example.com")
    purchase = _bought(api, trip_id, "flight")
    refresh_mock.side_effect = PriceCheckWorkflowStartFailed(extra={"trip_id": trip_id})

    with caplog.at_level("WARNING", logger=trips_module.__name__):
        response = _undo(api, trip_id, purchase["id"])

    assert response.status_code == 204
    assert (await _db_trip(test_session, trip_id)).track_flights is True
    assert await _purchase_count(test_session, trip_id) == 0
    [record] = [r for r in caplog.records if getattr(r, "event", None) == "trips.purchase.refresh_start_failed"]
    assert record.levelname == "WARNING"
    assert record.trip_id == trip_id


@pytest.mark.asyncio
async def test_undo_hotel_restores_hotel_tracking(api, test_session):
    trip_id = await _trip(api, test_session, "undo-hotel@example.com")
    purchase = _bought(api, trip_id, "hotel")
    assert (await _db_trip(test_session, trip_id)).track_hotels is False

    assert _undo(api, trip_id, purchase["id"]).status_code == 204

    trip = await _db_trip(test_session, trip_id)
    assert (trip.track_flights, trip.track_hotels) == (True, True)


@pytest.mark.asyncio
async def test_undo_not_found(api, test_session):
    owner_trip = await _trip(api, test_session, "undo-owner@example.com")
    purchase = _bought(api, owner_trip, "flight")

    other_trip = await _trip(api, test_session, "undo-intruder@example.com")  # signed in as the intruder

    assert _undo(api, owner_trip, purchase["id"]).status_code == 404
    # The owner's purchase id under the intruder's own trip is not found either.
    response = _undo(api, other_trip, purchase["id"])
    assert response.status_code == 404
    assert response.json()["type"].endswith("purchase-not-found")
    assert _undo(api, other_trip, str(uuid.uuid4())).status_code == 404
    assert await _purchase_count(test_session, owner_trip) == 1


@pytest.mark.asyncio
async def test_undo_twice_is_404(api, test_session):
    trip_id = await _trip(api, test_session, "undo-twice@example.com")
    purchase = _bought(api, trip_id, "flight")

    assert _undo(api, trip_id, purchase["id"]).status_code == 204
    assert _undo(api, trip_id, purchase["id"]).status_code == 404


# ---------------------------------------------------------------------------
# A bought side is absent from list, detail and history
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_flights_bought_after_the_latest_check(api, test_session):
    """Review Focus 1: the latest check predates the purchase and still holds
    flight prices; every reader shows only the hotel at once."""
    trip_id = await _trip(api, test_session, "flights-bought@example.com")
    for age in (timedelta(days=3), timedelta(days=2)):
        snapshot = await _snapshot(test_session, trip_id, age=age)
        snapshot.route_insights = ROUTE_INSIGHTS
    await test_session.commit()
    assert all(s["route_insights"] for s in _detail(api, trip_id)["price_history"])
    purchase = _bought(api, trip_id, "flight")

    listed = _listed(api, trip_id)
    assert (listed["current_flight_price"], listed["current_hotel_price"], listed["total_price"]) == (
        None,
        "200.00",
        "200.00",
    )
    assert listed["purchases"] == [purchase]
    assert listed["track_flights"] is False

    detail = _detail(api, trip_id)
    trip = detail["trip"]
    assert (trip["current_flight_price"], trip["current_hotel_price"], trip["total_price"]) == (
        None,
        "200.00",
        "200.00",
    )
    assert len(detail["price_history"]) == 2
    for snapshot in detail["price_history"]:
        assert snapshot["flight_price"] is None
        assert snapshot["hotel_price"] == "200.00"
        assert snapshot["total_price"] == "200.00"
        assert snapshot["flight_offers"] == []
        assert snapshot["route_insights"] is None
        assert [o["name"] for o in snapshot["hotel_offers"]] == ["Ritz", "Kama"]


@pytest.mark.asyncio
async def test_hotel_bought(api, test_session):
    trip_id = await _trip(api, test_session, "hotel-bought@example.com")
    await _snapshot(test_session, trip_id, age=timedelta(days=1))
    _bought(api, trip_id, "hotel")

    listed = _listed(api, trip_id)
    assert (listed["current_flight_price"], listed["current_hotel_price"], listed["total_price"]) == (
        "300.00",
        None,
        "300.00",
    )
    detail = _detail(api, trip_id)
    assert detail["trip"]["total_price"] == "300.00"
    [snapshot] = detail["price_history"]
    assert (snapshot["flight_price"], snapshot["hotel_price"], snapshot["total_price"]) == ("300.00", None, "300.00")
    assert snapshot["hotel_offers"] == []
    assert len(snapshot["flight_offers"]) == 2


@pytest.mark.asyncio
async def test_both_bought(api, test_session):
    trip_id = await _trip(api, test_session, "both-bought@example.com")
    await _snapshot(test_session, trip_id)
    flights = _bought(api, trip_id, "flight")
    hotel = _bought(api, trip_id, "hotel")

    listed = _listed(api, trip_id)
    assert (listed["current_flight_price"], listed["current_hotel_price"], listed["total_price"]) == (
        None,
        None,
        None,
    )
    # Flights before hotel.
    assert [p["id"] for p in listed["purchases"]] == [flights["id"], hotel["id"]]
    detail = _detail(api, trip_id)
    assert (detail["trip"]["track_flights"], detail["trip"]["track_hotels"]) == (False, False)
    [snapshot] = detail["price_history"]
    assert (snapshot["flight_price"], snapshot["hotel_price"], snapshot["total_price"]) == (None, None, None)
    assert snapshot["flight_offers"] == []
    assert snapshot["hotel_offers"] == []


@pytest.mark.asyncio
async def test_bought_side_with_removed_offer_on_the_other(api, test_session):
    trip_id = await _trip(api, test_session, "bought-and-removed@example.com")
    await _snapshot(test_session, trip_id)
    await _exclusion(test_session, trip_id, "hotel", "h1:ritz")
    _bought(api, trip_id, "flight")

    detail = _detail(api, trip_id)
    assert detail["trip"]["total_price"] == "250.00"
    [snapshot] = detail["price_history"]
    assert [o["name"] for o in snapshot["hotel_offers"]] == ["Kama"]
    assert snapshot["flight_offers"] == []


@pytest.mark.asyncio
async def test_status_response_carries_purchases(api, test_session):
    trip_id = await _trip(api, test_session, "status@example.com")
    await _snapshot(test_session, trip_id)
    purchase = _bought(api, trip_id, "flight")

    response = api.patch(f"/v1/trips/{trip_id}/status", json={"status": "paused"})

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["purchases"] == [purchase]
    assert data["total_price"] == "200.00"


@pytest.mark.asyncio
async def test_new_trip_has_no_purchases(api, test_session):
    user = await _create_user(test_session, email="new-trip@example.com")
    _authorize_client(api, user)

    data = _create_trip(api, _build_trip_payload(), "idem-new-trip").json()["data"]

    assert data["purchases"] == []
    assert data["alert_adjustment"] is None


# ---------------------------------------------------------------------------
# Alert adjustment
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_alert_adjustment_converts_a_trip_budget(api, test_session):
    trip_id = await _trip(api, test_session, "convert@example.com")
    assert _detail(api, trip_id)["trip"]["alert_adjustment"] is None

    _bought(api, trip_id, "flight", price="512")

    trip = _detail(api, trip_id)["trip"]
    assert trip["alert_adjustment"] == {
        "threshold_type": "hotel_total",
        "threshold_value": "1488.00",
        "notify_without_threshold": False,
        "reason": "Watching hotels under $1,488: your $2,000 trip budget minus the $512 you paid for flights.",
    }
    # The stored alert is untouched.
    assert trip["notification_prefs"]["threshold_type"] == "trip_total"
    assert trip["notification_prefs"]["threshold_value"] == "2000.00"


@pytest.mark.asyncio
async def test_alert_adjustment_budget_used_up(api, test_session):
    trip_id = await _trip(api, test_session, "used-up@example.com")

    _bought(api, trip_id, "hotel", price="2000")

    assert _detail(api, trip_id)["trip"]["alert_adjustment"] == {
        "threshold_type": None,
        "threshold_value": None,
        "notify_without_threshold": False,
        "reason": "Off: the hotel used up your $2,000 trip budget.",
    }


@pytest.mark.asyncio
async def test_alert_adjustment_any_drop_keeps_the_stored_value(api, test_session):
    trip_id = await _trip(api, test_session, "any-drop@example.com")
    await _set_rule(test_session, trip_id, notify_without_threshold=True)

    _bought(api, trip_id, "hotel")

    assert _detail(api, trip_id)["trip"]["alert_adjustment"] == {
        "threshold_type": "flight_total",
        "threshold_value": "2000.00",
        "notify_without_threshold": True,
        "reason": "Watching flight prices for any drop, since the hotel is booked.",
    }


@pytest.mark.asyncio
async def test_alert_adjustment_side_only_rule_off(api, test_session):
    trip_id = await _trip(api, test_session, "side-only@example.com")
    await _set_rule(test_session, trip_id, threshold_type=ThresholdType.FLIGHT_TOTAL)

    _bought(api, trip_id, "flight")

    adjustment = _detail(api, trip_id)["trip"]["alert_adjustment"]
    assert adjustment["threshold_type"] is None
    assert adjustment["reason"] == "Off: flights are bought."


@pytest.mark.asyncio
async def test_alert_adjustment_side_only_rule_on_the_other_side_unchanged(api, test_session):
    trip_id = await _trip(api, test_session, "other-side@example.com")
    await _set_rule(test_session, trip_id, threshold_type=ThresholdType.HOTEL_TOTAL)

    _bought(api, trip_id, "flight")

    # The hotel-only alert still applies as stored: no adjustment to show.
    assert _detail(api, trip_id)["trip"]["alert_adjustment"] is None


@pytest.mark.asyncio
async def test_alert_adjustment_everything_booked(api, test_session):
    trip_id = await _trip(api, test_session, "everything@example.com")
    _bought(api, trip_id, "flight")
    _bought(api, trip_id, "hotel")

    adjustment = _detail(api, trip_id)["trip"]["alert_adjustment"]
    assert adjustment == {
        "threshold_type": None,
        "threshold_value": None,
        "notify_without_threshold": False,
        "reason": "Off: everything is booked.",
    }


@pytest.mark.asyncio
async def test_alert_adjustment_none_when_email_off(api, test_session):
    trip_id = await _trip(api, test_session, "email-off@example.com")
    await _set_rule(test_session, trip_id, email_enabled=False)

    _bought(api, trip_id, "flight")

    assert _detail(api, trip_id)["trip"]["alert_adjustment"] is None


# ---------------------------------------------------------------------------
# PATCH and refresh
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_patch_tracking_on_for_a_bought_side_is_409(api, test_session):
    trip_id = await _trip(api, test_session, "patch-409@example.com")
    _bought(api, trip_id, "flight")

    response = api.patch(f"/v1/trips/{trip_id}", json={"track_flights": True, "name": "Renamed"})

    assert response.status_code == 409
    assert response.json()["type"].endswith("side-bought")
    trip = await _db_trip(test_session, trip_id)
    assert trip.track_flights is False
    assert trip.name == "Hawaii Vacation"


@pytest.mark.asyncio
async def test_patch_tracking_off_for_a_bought_side_is_a_no_op(api, test_session):
    """Review Focus 5: mark then Save sends the switch as off, and is not refused."""
    trip_id = await _trip(api, test_session, "patch-off@example.com")
    await _snapshot(test_session, trip_id)
    purchase = _bought(api, trip_id, "flight")

    response = api.patch(f"/v1/trips/{trip_id}", json={"track_flights": False, "track_hotels": True})

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["track_flights"] is False
    assert data["purchases"] == [purchase]
    assert data["current_flight_price"] is None
    assert data["total_price"] == "200.00"
    assert data["alert_adjustment"]["threshold_type"] == "hotel_total"


@pytest.mark.asyncio
async def test_patch_tracking_on_for_the_other_side_is_allowed(api, test_session):
    trip_id = await _trip(api, test_session, "patch-other@example.com")
    _bought(api, trip_id, "flight")

    response = api.patch(f"/v1/trips/{trip_id}", json={"track_hotels": True})

    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_undo_then_patch_keeps_tracking_on(api, test_session):
    trip_id = await _trip(api, test_session, "undo-save@example.com")
    purchase = _bought(api, trip_id, "flight")
    assert _undo(api, trip_id, purchase["id"]).status_code == 204

    response = api.patch(f"/v1/trips/{trip_id}", json={"track_flights": True})

    assert response.status_code == 200, response.text
    assert response.json()["data"]["track_flights"] is True


@pytest.mark.asyncio
async def test_patch_dates_keeps_purchases(api, test_session):
    trip_id = await _trip(api, test_session, "patch-dates-keep@example.com")
    await _exclusion(test_session, trip_id, "flight", FLIGHT_A)
    purchase = _bought(api, trip_id, "hotel")

    new_depart = (date.today() + timedelta(days=31)).isoformat()
    response = api.patch(f"/v1/trips/{trip_id}", json={"depart_date": new_depart, "destination_code": "OGG"})

    assert response.status_code == 200, response.text
    assert response.json()["data"]["purchases"] == [purchase]
    assert await _purchase_count(test_session, trip_id) == 1
    # Removed offers still clear on a search change; purchases do not.
    assert await _kinds(test_session, trip_id) == []


@pytest.mark.asyncio
async def test_fully_booked_trip_can_be_renamed(api, test_session):
    trip_id = await _trip(api, test_session, "rename@example.com")
    _bought(api, trip_id, "flight")
    _bought(api, trip_id, "hotel")

    response = api.patch(
        f"/v1/trips/{trip_id}",
        json={"name": "Booked", "track_flights": False, "track_hotels": False},
    )

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["name"] == "Booked"
    assert len(data["purchases"]) == 2
    assert data["alert_adjustment"]["reason"] == "Off: everything is booked."


@pytest.mark.asyncio
async def test_refresh_with_nothing_to_track_is_409(api, test_session, refresh_mock):
    trip_id = await _trip(api, test_session, "nothing@example.com")
    refresh_mock.reset_mock()
    _bought(api, trip_id, "flight")

    # One side left: still refreshable.
    assert api.post(f"/v1/trips/{trip_id}/refresh").status_code == 200
    assert refresh_mock.await_count == 1

    _bought(api, trip_id, "hotel")
    response = api.post(f"/v1/trips/{trip_id}/refresh")

    assert response.status_code == 409
    assert response.json()["type"].endswith("nothing-to-track")
    assert refresh_mock.await_count == 1


@pytest.mark.asyncio
async def test_refresh_ignores_a_stale_tracking_flag_on_a_bought_side(api, test_session, refresh_mock):
    """A bought side counts as untracked even if its stored flag says otherwise."""
    trip_id = await _trip(api, test_session, "stale-flag@example.com")
    _bought(api, trip_id, "flight")
    _bought(api, trip_id, "hotel")
    trip = await _db_trip(test_session, trip_id)
    trip.track_flights = True
    await test_session.commit()
    refresh_mock.reset_mock()

    assert api.post(f"/v1/trips/{trip_id}/refresh").status_code == 409
    refresh_mock.assert_not_awaited()


# ---------------------------------------------------------------------------
# Trip delete
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_trip_delete_cascades_to_purchases(api, test_session, test_engine):
    def foreign_keys_on(dbapi_connection, _record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    event.listen(test_engine.sync_engine, "connect", foreign_keys_on)
    try:
        trip_id = await _trip(api, test_session, "cascade@example.com")
        await _snapshot(test_session, trip_id)
        _bought(api, trip_id, "flight")
        _bought(api, trip_id, "hotel")
        assert await _purchase_count(test_session, trip_id) == 2

        assert api.delete(f"/v1/trips/{trip_id}").status_code == 204

        assert await _purchase_count(test_session, trip_id) == 0
        assert (await test_session.execute(select(func.count()).select_from(PriceSnapshot))).scalar_one() == 0
    finally:
        event.remove(test_engine.sync_engine, "connect", foreign_keys_on)
