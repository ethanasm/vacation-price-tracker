"""Tests for trip CRUD endpoints."""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.core.config import settings
from app.core.constants import CookieNames, JWTClaims, TripStatus
from app.core.errors import PriceCheckWorkflowStartFailed
from app.core.security import create_access_token
from app.middleware import idempotency as idempotency_module
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.user import User
from app.routers import trips as trips_module
from app.schemas.trip import TripCreate, TripStatusUpdate, TripUpdate
from redis.exceptions import RedisError
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlmodel import select
from temporalio import client as temporal_client
from temporalio import exceptions as temporal_exceptions

from tests.test_models import set_test_timestamps


class _FakeRedis:
    def __init__(self) -> None:
        self._store: dict[str, str] = {}

    async def get(self, key: str):
        return self._store.get(key)

    async def set(self, key: str, value: str, ex: int | None = None, nx: bool = False):
        if nx and key in self._store:
            return None
        self._store[key] = value
        return True

    async def delete(self, key: str):
        existed = key in self._store
        self._store.pop(key, None)
        return 1 if existed else 0


def _authorize_client(client, user: User) -> None:
    access_token = create_access_token(data={JWTClaims.SUBJECT: str(user.id)})
    client.cookies.set(CookieNames.ACCESS_TOKEN, access_token)


def _build_trip_payload(name: str = "Hawaii Vacation") -> dict:
    today = date.today()
    return {
        "name": name,
        "origin_airport": "SFO",
        "destination_code": "HNL",
        "depart_date": (today + timedelta(days=30)).isoformat(),
        "return_date": (today + timedelta(days=37)).isoformat(),
        "track_flights": True,
        "track_hotels": True,
        "hotel_prefs": {"city": "Honolulu"},
        "notification_prefs": {"threshold_value": "2000.00"},
    }


async def _create_user(test_session, email: str = "user@example.com") -> User:
    user = User(google_sub=str(uuid.uuid4()), email=email)
    set_test_timestamps(user)
    test_session.add(user)
    await test_session.commit()
    await test_session.refresh(user)
    return user


def _create_trip(client, payload: dict, idempotency_key: str):
    csrf_token = client.headers.get("X-CSRF-Token")
    headers = {"X-Idempotency-Key": idempotency_key}
    if csrf_token:
        headers["X-CSRF-Token"] = csrf_token
    return client.post(
        "/v1/trips",
        json=payload,
        headers=headers,
    )


@pytest.mark.asyncio
async def test_create_trip_success(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="create@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    trigger_mock = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger_mock)

    payload = _build_trip_payload()
    response = _create_trip(client_with_csrf, payload, "trip-create-1")

    assert response.status_code == 201
    data = response.json()["data"]
    assert data["name"] == payload["name"]
    assert data["notification_prefs"]["threshold_value"] == payload["notification_prefs"]["threshold_value"]
    trigger_mock.assert_called_once()


@pytest.mark.asyncio
async def test_create_trip_via_bearer_skips_csrf(client, test_session, mock_redis, monkeypatch):
    """Mobile clients authenticate with `Authorization: Bearer` and carry no CSRF
    cookie/header. Regression: every mobile write 500'd at the CSRF middleware
    before reaching the endpoint; a bearer request must be CSRF-exempt and create
    the trip."""
    user = await _create_user(test_session, email="bearer-create@example.com")
    token = create_access_token(data={JWTClaims.SUBJECT: str(user.id)})

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    # No CSRF cookie/header anywhere — only the bearer credential the mobile sends.
    response = client.post(
        "/v1/trips",
        json=_build_trip_payload(name="Bearer Trip"),
        headers={
            "Authorization": f"Bearer {token}",
            "X-Idempotency-Key": "trip-bearer-csrf-1",
        },
    )

    assert response.status_code == 201, response.text
    assert response.json()["data"]["name"] == "Bearer Trip"


@pytest.mark.asyncio
async def test_create_trip_one_way_success(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="oneway@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="One-way to Tokyo")
    payload["is_round_trip"] = False
    payload.pop("return_date")
    response = _create_trip(client_with_csrf, payload, "trip-oneway-1")

    assert response.status_code == 201
    data = response.json()["data"]
    assert data["is_round_trip"] is False
    assert data["return_date"] is None

    trip = await test_session.get(Trip, uuid.UUID(data["id"]))
    assert trip is not None
    assert trip.return_date is None
    assert trip.is_round_trip is False


@pytest.mark.asyncio
async def test_create_trip_round_trip_missing_return_date(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="roundfail@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Round trip without return")
    payload.pop("return_date")  # is_round_trip defaults to True
    response = _create_trip(client_with_csrf, payload, "trip-round-missing-1")

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_create_trip_reports_price_check_failure(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="create-fail@example.com")
    _authorize_client(client_with_csrf, user)

    async def trigger_error(trip_id):
        raise PriceCheckWorkflowStartFailed(extra={"trip_id": str(trip_id)})

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger_error)

    payload = _build_trip_payload(name="Failure Trip")
    response = _create_trip(client_with_csrf, payload, "trip-create-fail-1")

    assert response.status_code == 502
    body = response.json()
    assert body["detail"] == "Trip created, but initial price check failed to start."
    trip_id = body["trip_id"]

    trip = await test_session.get(Trip, uuid.UUID(trip_id))
    assert trip is not None
    assert trip.status == TripStatus.ERROR


@pytest.mark.asyncio
async def test_create_trip_rejects_duplicate_name(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="duplicate@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Duplicate Trip")
    response_one = _create_trip(client_with_csrf, payload, "trip-duplicate-1")
    response_two = _create_trip(client_with_csrf, payload, "trip-duplicate-2")

    assert response_one.status_code == 201
    assert response_two.status_code == 409
    assert response_two.json()["detail"] == "Trip name already exists."


@pytest.mark.asyncio
async def test_create_trip_rejects_when_limit_exceeded(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="limit@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())
    monkeypatch.setattr(settings, "max_trips_per_user", 1)

    payload = _build_trip_payload(name="First Trip")
    response_one = _create_trip(client_with_csrf, payload, "trip-limit-1")
    response_two = _create_trip(client_with_csrf, _build_trip_payload(name="Second Trip"), "trip-limit-2")

    assert response_one.status_code == 201
    assert response_two.status_code == 400
    assert response_two.json()["detail"] == "Trip limit reached (1)."


@pytest.mark.asyncio
async def test_create_trip_duplicate_idempotency(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="dupe@example.com")
    _authorize_client(client_with_csrf, user)

    fake_redis = _FakeRedis()
    monkeypatch.setattr(idempotency_module, "redis_client", fake_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload_one = _build_trip_payload(name="First Trip")
    response_one = _create_trip(client_with_csrf, payload_one, "trip-dupe")
    response_two = _create_trip(client_with_csrf, payload_one, "trip-dupe")

    assert response_one.status_code == 201
    assert response_two.status_code == 201
    assert response_one.json()["data"]["id"] == response_two.json()["data"]["id"]


@pytest.mark.asyncio
async def test_create_trip_idempotency_conflict(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="conflict@example.com")
    _authorize_client(client_with_csrf, user)

    fake_redis = _FakeRedis()
    monkeypatch.setattr(idempotency_module, "redis_client", fake_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload_one = _build_trip_payload(name="First Trip")
    payload_two = _build_trip_payload(name="Second Trip")

    response_one = _create_trip(client_with_csrf, payload_one, "trip-conflict")
    response_two = _create_trip(client_with_csrf, payload_two, "trip-conflict")

    assert response_one.status_code == 201
    assert response_two.status_code == 409
    assert response_two.json()["detail"] == "Idempotency key conflict"


@pytest.mark.asyncio
async def test_create_trip_idempotency_returns_cached_response(client_with_csrf, test_session, monkeypatch):
    user = await _create_user(test_session, email="cache@example.com")
    _authorize_client(client_with_csrf, user)

    fake_redis = _FakeRedis()
    monkeypatch.setattr(idempotency_module, "redis_client", fake_redis)
    trigger_mock = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger_mock)

    payload = _build_trip_payload(name="Cached Trip")
    response_one = _create_trip(client_with_csrf, payload, "trip-cache")
    response_two = _create_trip(client_with_csrf, payload, "trip-cache")

    assert response_one.status_code == 201
    assert response_two.status_code == 201
    assert response_one.json()["data"]["id"] == response_two.json()["data"]["id"]
    assert trigger_mock.call_count == 1

    count_stmt = select(func.count()).select_from(Trip).where(Trip.user_id == user.id)
    trip_count = (await test_session.execute(count_stmt)).scalar_one()
    assert trip_count == 1


@pytest.mark.asyncio
async def test_create_trip_requires_idempotency_key(client_with_csrf, test_session, monkeypatch):
    user = User(google_sub=str(uuid.uuid4()), email="missing-key@example.com")
    set_test_timestamps(user)
    test_session.add(user)
    await test_session.commit()
    await test_session.refresh(user)

    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Missing Key Trip")
    response = client_with_csrf.post("/v1/trips", json=payload)

    assert response.status_code == 400
    assert response.json()["detail"] == "X-Idempotency-Key header required"


@pytest.mark.asyncio
async def test_list_trips_includes_latest_snapshot(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="list@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload_one = _build_trip_payload(name="Trip One")
    payload_two = _build_trip_payload(name="Trip Two")

    response_one = _create_trip(client_with_csrf, payload_one, "trip-list-1")
    response_two = _create_trip(client_with_csrf, payload_two, "trip-list-2")

    trip_one_id = response_one.json()["data"]["id"]
    trip_two_id = response_two.json()["data"]["id"]

    now = datetime.now(UTC)
    snapshots = [
        PriceSnapshot(
            trip_id=uuid.UUID(trip_one_id),
            flight_price=Decimal("100.00"),
            hotel_price=Decimal("200.00"),
            total_price=Decimal("300.00"),
            created_at=now - timedelta(days=1),
        ),
        PriceSnapshot(
            trip_id=uuid.UUID(trip_one_id),
            flight_price=Decimal("120.00"),
            hotel_price=Decimal("210.00"),
            total_price=Decimal("330.00"),
            created_at=now,
        ),
        PriceSnapshot(
            trip_id=uuid.UUID(trip_two_id),
            flight_price=Decimal("80.00"),
            hotel_price=Decimal("150.00"),
            total_price=Decimal("230.00"),
            created_at=now - timedelta(hours=2),
        ),
    ]

    test_session.add_all(snapshots)
    await test_session.commit()

    response = client_with_csrf.get("/v1/trips?page=1&limit=10")

    assert response.status_code == 200
    body = response.json()
    trip_map = {trip["id"]: trip for trip in body["data"]}

    assert trip_map[trip_one_id]["total_price"] == "330.00"
    assert trip_map[trip_two_id]["total_price"] == "230.00"
    assert body["meta"]["total"] == 2


@pytest.mark.asyncio
async def test_list_trips_filters_by_status(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="filter@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    response_one = _create_trip(client_with_csrf, _build_trip_payload(name="Active Trip"), "trip-filter-1")
    response_two = _create_trip(client_with_csrf, _build_trip_payload(name="Paused Trip"), "trip-filter-2")

    trip_one_id = response_one.json()["data"]["id"]
    trip_two_id = response_two.json()["data"]["id"]

    pause_response = client_with_csrf.patch(
        f"/v1/trips/{trip_two_id}/status",
        json={"status": TripStatus.PAUSED.value},
    )
    assert pause_response.status_code == 200

    paused_list = client_with_csrf.get("/v1/trips?status=paused")
    assert paused_list.status_code == 200
    paused_ids = {trip["id"] for trip in paused_list.json()["data"]}
    assert paused_ids == {trip_two_id}

    active_list = client_with_csrf.get("/v1/trips?status=active")
    assert active_list.status_code == 200
    active_ids = {trip["id"] for trip in active_list.json()["data"]}
    assert active_ids == {trip_one_id}


@pytest.mark.asyncio
async def test_list_trips_empty_returns_meta(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="empty-list@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)

    response = client_with_csrf.get("/v1/trips?page=1&limit=10")

    assert response.status_code == 200
    body = response.json()
    assert body["data"] == []
    assert body["meta"]["total"] == 0


async def _detail_with_snapshot(client_with_csrf, test_session, mock_redis, monkeypatch, email, **snapshot_kwargs):
    user = await _create_user(test_session, email=email)
    _authorize_client(client_with_csrf, user)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())
    trip_id = _create_trip(client_with_csrf, _build_trip_payload(name="Insights Trip"), f"ins-{email}").json()["data"][
        "id"
    ]
    test_session.add(
        PriceSnapshot(
            trip_id=uuid.UUID(trip_id),
            flight_price=Decimal("150.00"),
            total_price=Decimal("150.00"),
            created_at=datetime.now(UTC),
            **snapshot_kwargs,
        )
    )
    await test_session.commit()
    response = client_with_csrf.get(f"/v1/trips/{trip_id}")
    assert response.status_code == 200
    return response.json()["data"]["price_history"][0]


@pytest.mark.asyncio
async def test_trip_detail_returns_route_insights(client_with_csrf, test_session, mock_redis, monkeypatch):
    insights = {
        "price_level": "low",
        "price_level_code": 1,
        "lowest_price": 88,
        "typical_low": 90,
        "typical_high": 140,
        "history": [["2026-10-10", 120], ["2026-10-11", 115]],
    }
    snap = await _detail_with_snapshot(
        client_with_csrf, test_session, mock_redis, monkeypatch, "ri@example.com", route_insights=insights
    )
    assert snap["route_insights"]["typical_low"] == 90
    assert snap["route_insights"]["price_level"] == "low"
    assert snap["route_insights"]["history"][0] == ["2026-10-10", 120]


@pytest.mark.asyncio
async def test_trip_detail_route_insights_empty_history_round_trips(
    client_with_csrf, test_session, mock_redis, monkeypatch
):
    insights = {
        "price_level": None,
        "price_level_code": None,
        "lowest_price": None,
        "typical_low": 90,
        "typical_high": 140,
        "history": [],
    }
    snap = await _detail_with_snapshot(
        client_with_csrf, test_session, mock_redis, monkeypatch, "rie@example.com", route_insights=insights
    )
    assert snap["route_insights"]["history"] == []
    assert snap["route_insights"]["typical_high"] == 140


@pytest.mark.asyncio
async def test_trip_detail_route_insights_null_when_absent(client_with_csrf, test_session, mock_redis, monkeypatch):
    snap = await _detail_with_snapshot(client_with_csrf, test_session, mock_redis, monkeypatch, "ria@example.com")
    assert snap["route_insights"] is None


@pytest.mark.asyncio
async def test_malformed_route_insights_degrade_to_null(client_with_csrf, test_session, mock_redis, monkeypatch):
    snap = await _detail_with_snapshot(
        client_with_csrf,
        test_session,
        mock_redis,
        monkeypatch,
        "rim@example.com",
        route_insights={"typical_low": "cheap", "history": "x"},
    )
    assert snap["route_insights"] is None


def test_malformed_route_insights_warning_carries_an_event(caplog):
    """Only records with an ``event`` field ship to Axiom."""
    import logging

    snapshot = PriceSnapshot(
        id=uuid.uuid4(), trip_id=uuid.uuid4(), created_at=datetime.now(UTC), raw_data={},
        route_insights={"typical_low": "cheap"},
    )
    with caplog.at_level(logging.WARNING):
        trips_module._snapshot_to_response(snapshot)
    [record] = [r for r in caplog.records if "route_insights" in r.getMessage()]
    assert record.event == "trips.route_insights.malformed"
    assert record.snapshot_id == str(snapshot.id)


@pytest.mark.asyncio
async def test_missing_route_insights_store_as_sql_null(test_session):
    """A snapshot without insights matches ``route_insights IS NULL``, not JSON null."""
    trip = Trip(
        id=uuid.uuid4(), user_id=uuid.uuid4(), name="Null insights", origin_airport="SFO",
        destination_code="JFK", depart_date=date(2027, 1, 20), return_date=date(2027, 1, 27),
    )
    snapshot = PriceSnapshot(trip_id=trip.id, created_at=datetime.now(UTC), route_insights=None)
    test_session.add(snapshot)
    await test_session.commit()

    found = (
        await test_session.execute(
            select(PriceSnapshot.id).where(
                PriceSnapshot.id == snapshot.id, PriceSnapshot.route_insights.is_(None)
            )
        )
    ).first()
    assert found is not None


@pytest.mark.asyncio
async def test_get_trip_details_includes_history(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="detail@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Detail Trip")
    payload["flight_prefs"] = {"airlines": ["UA"]}
    payload["hotel_prefs"] = {"rooms": 2, "city": "Honolulu", "preferred_views": ["Ocean"]}

    create_response = _create_trip(client_with_csrf, payload, "trip-detail-1")
    trip_id = create_response.json()["data"]["id"]

    now = datetime.now(UTC)
    test_session.add_all(
        [
            PriceSnapshot(
                trip_id=uuid.UUID(trip_id),
                flight_price=Decimal("150.00"),
                hotel_price=Decimal("250.00"),
                total_price=Decimal("400.00"),
                created_at=now - timedelta(days=1),
            ),
            PriceSnapshot(
                trip_id=uuid.UUID(trip_id),
                flight_price=Decimal("140.00"),
                hotel_price=Decimal("240.00"),
                total_price=Decimal("380.00"),
                created_at=now,
            ),
        ]
    )
    await test_session.commit()

    response = client_with_csrf.get(f"/v1/trips/{trip_id}?page=1&limit=1")

    assert response.status_code == 200
    body = response.json()
    assert body["meta"]["total"] == 2
    assert len(body["data"]["price_history"]) == 1
    assert body["data"]["trip"]["flight_prefs"]["airlines"] == ["UA"]
    assert body["data"]["trip"]["hotel_prefs"]["rooms"] == 2
    assert body["data"]["trip"]["current_flight_price"] == "140.00"


@pytest.mark.asyncio
async def test_get_trip_details_not_found(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="detail-missing@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)

    response = client_with_csrf.get(f"/v1/trips/{uuid.uuid4()}")

    assert response.status_code == 404
    assert response.json()["detail"] == "Trip not found."


@pytest.mark.asyncio
async def test_update_trip_status(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="status@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Status Trip")
    create_response = _create_trip(client_with_csrf, payload, "trip-status-1")
    trip_id = create_response.json()["data"]["id"]

    response = client_with_csrf.patch(
        f"/v1/trips/{trip_id}/status",
        json={"status": TripStatus.PAUSED.value},
    )

    assert response.status_code == 200
    assert response.json()["data"]["status"] == TripStatus.PAUSED.value


@pytest.mark.asyncio
async def test_update_trip_status_not_found(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="status-missing@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)

    response = client_with_csrf.patch(
        f"/v1/trips/{uuid.uuid4()}/status",
        json={"status": TripStatus.PAUSED.value},
    )

    assert response.status_code == 404
    assert response.json()["detail"] == "Trip not found."


@pytest.mark.asyncio
async def test_update_trip_success(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="update@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Original Name")
    create_response = _create_trip(client_with_csrf, payload, "trip-update-1")
    trip_id = create_response.json()["data"]["id"]

    response = client_with_csrf.patch(
        f"/v1/trips/{trip_id}",
        json={"name": "Updated Name", "adults": 3},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["name"] == "Updated Name"
    assert data["adults"] == 3
    assert data["origin_airport"] == "SFO"


@pytest.mark.asyncio
async def test_update_trip_not_found(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="update-missing@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)

    response = client_with_csrf.patch(
        f"/v1/trips/{uuid.uuid4()}",
        json={"name": "Ghost"},
    )

    assert response.status_code == 404
    assert response.json()["detail"] == "Trip not found."


@pytest.mark.asyncio
async def test_update_trip_duplicate_name(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="update-dup@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    _create_trip(client_with_csrf, _build_trip_payload(name="Trip A"), "trip-dup-a")
    create_b = _create_trip(client_with_csrf, _build_trip_payload(name="Trip B"), "trip-dup-b")
    trip_b_id = create_b.json()["data"]["id"]

    response = client_with_csrf.patch(
        f"/v1/trips/{trip_b_id}",
        json={"name": "Trip A"},
    )

    assert response.status_code == 409
    assert response.json()["detail"] == "Trip name already exists."


@pytest.mark.asyncio
async def test_update_trip_same_name_allowed(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="update-same@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    create_response = _create_trip(client_with_csrf, _build_trip_payload(name="Keep Name"), "trip-same-1")
    trip_id = create_response.json()["data"]["id"]

    response = client_with_csrf.patch(
        f"/v1/trips/{trip_id}",
        json={"name": "Keep Name", "adults": 2},
    )

    assert response.status_code == 200
    assert response.json()["data"]["name"] == "Keep Name"


@pytest.mark.asyncio
async def test_update_trip_flight_prefs(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="update-fprefs@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Flight Prefs Trip")
    payload["flight_prefs"] = {"airlines": ["UA"]}
    create_response = _create_trip(client_with_csrf, payload, "trip-fprefs-1")
    trip_id = create_response.json()["data"]["id"]

    response = client_with_csrf.patch(
        f"/v1/trips/{trip_id}",
        json={"flight_prefs": {"airlines": ["AA", "DL"], "cabin": "business"}},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["flight_prefs"]["airlines"] == ["AA", "DL"]
    assert data["flight_prefs"]["cabin"] == "business"


@pytest.mark.asyncio
async def test_update_trip_hotel_prefs(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="update-hprefs@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Hotel Prefs Trip")
    create_response = _create_trip(client_with_csrf, payload, "trip-hprefs-1")
    trip_id = create_response.json()["data"]["id"]

    response = client_with_csrf.patch(
        f"/v1/trips/{trip_id}",
        json={
            "hotel_prefs": {
                "rooms": 2,
                "city": "Waikiki",
                "min_star_rating": 4,
                "preferred_views": ["Ocean"],
            }
        },
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["hotel_prefs"]["rooms"] == 2
    assert data["hotel_prefs"]["city"] == "Waikiki"
    assert data["hotel_prefs"]["min_star_rating"] == 4
    assert data["hotel_prefs"]["preferred_views"] == ["Ocean"]


@pytest.mark.asyncio
async def test_changing_the_alert_forgets_the_last_one(client_with_csrf, test_session, mock_redis, monkeypatch):
    """Saving the same alert keeps its last price; a different alert starts fresh."""
    user = await _create_user(test_session, email="rearm-nprefs@example.com")
    _authorize_client(client_with_csrf, user)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())
    created = _create_trip(client_with_csrf, _build_trip_payload(name="Rearm Trip"), "trip-rearm-1").json()["data"]
    trip_id = uuid.UUID(created["id"])
    query = select(NotificationRule).where(NotificationRule.trip_id == trip_id)
    rule = (await test_session.execute(query)).scalars().one()
    rule.last_notified_price = Decimal("1500")
    await test_session.commit()

    for value, expected in (("2000.00", Decimal("1500")), ("3000.00", None)):
        response = client_with_csrf.patch(
            f"/v1/trips/{trip_id}", json={"notification_prefs": {"threshold_value": value}}
        )
        assert response.status_code == 200
        await test_session.refresh(rule)
        assert rule.last_notified_price == expected


@pytest.mark.asyncio
async def test_update_trip_notification_prefs(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="update-nprefs@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Notification Prefs Trip")
    create_response = _create_trip(client_with_csrf, payload, "trip-nprefs-1")
    trip_id = create_response.json()["data"]["id"]

    response = client_with_csrf.patch(
        f"/v1/trips/{trip_id}",
        json={
            "notification_prefs": {
                "threshold_type": "flight_total",
                "threshold_value": "500.00",
                "notify_without_threshold": True,
                "email_enabled": False,
                # Installed mobile builds still send this; it must be ignored,
                # not rejected.
                "sms_enabled": True,
            }
        },
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["notification_prefs"]["threshold_type"] == "flight_total"
    assert data["notification_prefs"]["threshold_value"] == "500.00"
    assert data["notification_prefs"]["notify_without_threshold"] is True
    assert data["notification_prefs"]["email_enabled"] is False
    assert "sms_enabled" not in data["notification_prefs"]


@pytest.mark.asyncio
async def test_update_trip_creates_prefs_when_missing(client_with_csrf, test_session, mock_redis, monkeypatch):
    """Updating flight_prefs on a flights-only trip that had no flight_prefs creates them."""
    user = await _create_user(test_session, email="update-create-prefs@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="No Prefs Trip")
    payload["flight_prefs"] = None
    create_response = _create_trip(client_with_csrf, payload, "trip-no-prefs-1")
    trip_id = create_response.json()["data"]["id"]
    assert create_response.json()["data"]["flight_prefs"] is None

    response = client_with_csrf.patch(
        f"/v1/trips/{trip_id}",
        json={"flight_prefs": {"airlines": ["NH"]}},
    )

    assert response.status_code == 200
    assert response.json()["data"]["flight_prefs"]["airlines"] == ["NH"]


@pytest.mark.asyncio
async def test_update_trip_to_one_way_clears_return_date(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="update-oneway@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Round to One-way")
    create_response = _create_trip(client_with_csrf, payload, "trip-oneway-update-1")
    trip_id = create_response.json()["data"]["id"]
    assert create_response.json()["data"]["return_date"] is not None

    response = client_with_csrf.patch(
        f"/v1/trips/{trip_id}",
        json={"is_round_trip": False},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["is_round_trip"] is False
    assert data["return_date"] is None


@pytest.mark.asyncio
async def test_update_trip_direct_call(test_session, monkeypatch):
    user = await _create_user(test_session, email="update-direct@example.com")
    user_response = trips_module.UserResponse(id=str(user.id), email=user.email)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = TripCreate(**_build_trip_payload(name="Direct Update Trip"))
    create_response = await trips_module.create_trip(
        payload,
        db=test_session,
        current_user=user_response,
    )
    trip_id = create_response.data.id

    update_payload = TripUpdate(name="Updated Direct Trip", adults=4)
    update_response = await trips_module.update_trip(
        trip_id=trip_id,
        payload=update_payload,
        db=test_session,
        current_user=user_response,
    )

    assert update_response.data.name == "Updated Direct Trip"
    assert update_response.data.adults == 4


@pytest.mark.asyncio
async def test_update_trip_empty_payload(client_with_csrf, test_session, mock_redis, monkeypatch):
    """PATCH with empty body should succeed and return unchanged trip."""
    user = await _create_user(test_session, email="update-empty@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="No Change Trip")
    create_response = _create_trip(client_with_csrf, payload, "trip-empty-update-1")
    trip_id = create_response.json()["data"]["id"]

    response = client_with_csrf.patch(f"/v1/trips/{trip_id}", json={})

    assert response.status_code == 200
    assert response.json()["data"]["name"] == "No Change Trip"


@pytest.mark.asyncio
async def test_update_trip_other_user_cannot_access(client_with_csrf, test_session, mock_redis, monkeypatch):
    user_a = await _create_user(test_session, email="update-owner@example.com")
    user_b = await _create_user(test_session, email="update-intruder@example.com")

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    _authorize_client(client_with_csrf, user_a)
    create_response = _create_trip(client_with_csrf, _build_trip_payload(name="Private Trip"), "trip-priv-1")
    trip_id = create_response.json()["data"]["id"]

    _authorize_client(client_with_csrf, user_b)
    response = client_with_csrf.patch(
        f"/v1/trips/{trip_id}",
        json={"name": "Hijacked"},
    )

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_update_trip_integrity_error(test_session, monkeypatch):
    """IntegrityError during commit returns 409."""
    user = await _create_user(test_session, email="update-integrity@example.com")
    user_response = trips_module.UserResponse(id=str(user.id), email=user.email)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    from app.schemas.trip import TripUpdate

    payload = TripCreate(**_build_trip_payload(name="Integrity Trip"))
    create_response = await trips_module.create_trip(
        payload, db=test_session, current_user=user_response,
    )
    trip_id = create_response.data.id

    original_commit = test_session.commit

    async def exploding_commit():
        await test_session.rollback()
        raise IntegrityError("duplicate", {}, Exception())

    test_session.commit = exploding_commit

    from app.core.errors import ConflictError
    with pytest.raises(ConflictError):
        await trips_module.update_trip(
            trip_id=trip_id,
            payload=TripUpdate(name="Boom"),
            db=test_session,
            current_user=user_response,
        )

    test_session.commit = original_commit


@pytest.mark.asyncio
async def test_delete_trip(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="delete@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Delete Trip")
    create_response = _create_trip(client_with_csrf, payload, "trip-delete-1")
    trip_id = create_response.json()["data"]["id"]

    delete_response = client_with_csrf.delete(f"/v1/trips/{trip_id}")
    assert delete_response.status_code == 204

    fetch_response = client_with_csrf.get(f"/v1/trips/{trip_id}")
    assert fetch_response.status_code == 404


@pytest.mark.asyncio
async def test_delete_trip_not_found(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="delete-missing@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)

    response = client_with_csrf.delete(f"/v1/trips/{uuid.uuid4()}")

    assert response.status_code == 404
    assert response.json()["detail"] == "Trip not found."


@pytest.mark.asyncio
async def test_delete_all_trips(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="delete-all@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    # Create 3 trips
    for i in range(3):
        _create_trip(client_with_csrf, _build_trip_payload(name=f"Trip {i}"), f"bulk-del-{i}")

    # Verify they exist
    list_response = client_with_csrf.get("/v1/trips")
    assert len(list_response.json()["data"]) == 3

    # Delete all
    delete_response = client_with_csrf.delete("/v1/trips")
    assert delete_response.status_code == 200
    assert delete_response.json()["data"]["deleted_count"] == 3

    # Verify none remain
    list_response = client_with_csrf.get("/v1/trips")
    assert len(list_response.json()["data"]) == 0


@pytest.mark.asyncio
async def test_delete_all_trips_empty(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="delete-all-empty@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)

    delete_response = client_with_csrf.delete("/v1/trips")
    assert delete_response.status_code == 200
    assert delete_response.json()["data"]["deleted_count"] == 0


@pytest.mark.asyncio
async def test_delete_all_trips_only_own(client_with_csrf, test_session, mock_redis, monkeypatch):
    """Bulk delete should only delete the current user's trips."""
    user_a = await _create_user(test_session, email="bulk-a@example.com")
    user_b = await _create_user(test_session, email="bulk-b@example.com")

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    # User A creates 2 trips
    _authorize_client(client_with_csrf, user_a)
    _create_trip(client_with_csrf, _build_trip_payload(name="A Trip 1"), "bulk-own-a1")
    _create_trip(client_with_csrf, _build_trip_payload(name="A Trip 2"), "bulk-own-a2")

    # User B creates 1 trip
    _authorize_client(client_with_csrf, user_b)
    _create_trip(client_with_csrf, _build_trip_payload(name="B Trip 1"), "bulk-own-b1")

    # User B deletes all — should only delete their 1 trip
    delete_response = client_with_csrf.delete("/v1/trips")
    assert delete_response.status_code == 200
    assert delete_response.json()["data"]["deleted_count"] == 1

    # User A's trips should still exist
    _authorize_client(client_with_csrf, user_a)
    list_response = client_with_csrf.get("/v1/trips")
    assert len(list_response.json()["data"]) == 2


@pytest.mark.asyncio
async def test_trip_helpers_handle_missing_data(test_session):
    assert trips_module._flight_prefs_to_schema(None) is None
    assert trips_module._hotel_prefs_to_schema(None) is None
    assert trips_module._notification_prefs_to_schema(None) is None

    latest_snapshot = await trips_module._get_latest_snapshot(test_session, uuid.uuid4())
    assert latest_snapshot is None


def test_skiplagged_trip_segments_parsing():
    """Test parsing of full trip= portion of Skiplagged flight IDs."""
    # Single outbound segment
    outbound, return_segs = trips_module._parse_skiplagged_trip_segments(
        "SFO-CDG-2026-06-15-trip=AF81"
    )
    assert outbound == [("AF", "81")]
    assert return_segs == []

    # Multi-segment outbound, no return
    outbound, return_segs = trips_module._parse_skiplagged_trip_segments(
        "SFO-CDG-2026-06-15-trip=AC744-LH6825"
    )
    assert outbound == [("AC", "744"), ("LH", "6825")]
    assert return_segs == []

    # Round trip
    outbound, return_segs = trips_module._parse_skiplagged_trip_segments(
        "SFO-CDG-2026-06-15-2026-06-22-trip=AF81,TS251-AC401"
    )
    assert outbound == [("AF", "81")]
    assert return_segs == [("TS", "251"), ("AC", "401")]

    # Hidden-city marker
    outbound, return_segs = trips_module._parse_skiplagged_trip_segments(
        "SFO-CDG-2026-06-15-trip=AF81~"
    )
    assert outbound == [("AF", "81")]

    # No trip marker
    outbound, return_segs = trips_module._parse_skiplagged_trip_segments("SFO-CDG-2026-06-15")
    assert outbound == []
    assert return_segs == []


def test_extract_price_helper():
    """Test _extract_price helper for Skiplagged-shaped offers."""
    # Direct price value (Skiplagged flight offers store price as string)
    assert trips_module._extract_price({"price": "99.99"}) == "99.99"

    # From price.amount (Skiplagged raw response)
    assert trips_module._extract_price({"price": {"amount": 399.99}}) == 399.99

    # From price.total (legacy shape)
    assert trips_module._extract_price({"price": {"total": "199.99"}}) == "199.99"

    # From total_price
    assert trips_module._extract_price({"total_price": 149.99}) == "149.99"

    # Missing price
    assert trips_module._extract_price({}) is None

    # Hotel offer with rooms array: takes cheapest room total
    hotel_with_rooms = {
        "name": "Test Hotel",
        "rooms": [
            {"title": "Deluxe", "price_total": 500.00},
            {"title": "Standard", "price_total": 300.00},
            {"title": "Suite", "price_total": 800.00},
        ],
    }
    assert trips_module._extract_price(hotel_with_rooms) == "300.0"

    # No rooms, no price
    assert trips_module._extract_price({"name": "Test Hotel"}) is None

    # A zero `amount` must not be swallowed by the old `amount or total` idiom:
    # it should be returned as 0 (and rejected later by _coerce_positive_price),
    # not fall through to `total`.
    assert trips_module._extract_price({"price": {"amount": 0}}) == 0
    assert trips_module._extract_price({"price": {"amount": 0, "total": 250}}) == 0


def test_coerce_positive_price_rejects_non_positive():
    """Zero / negative / unparseable prices are treated as missing."""
    assert trips_module._coerce_positive_price(0) is None
    assert trips_module._coerce_positive_price("0") is None
    assert trips_module._coerce_positive_price("0.00") is None
    assert trips_module._coerce_positive_price(-5) is None
    assert trips_module._coerce_positive_price(None) is None
    assert trips_module._coerce_positive_price("not-a-number") is None
    assert trips_module._coerce_positive_price("177") == Decimal("177")
    assert trips_module._coerce_positive_price(399.99) == Decimal("399.99")


def test_snapshot_to_response_drops_zero_priced_offers(test_session):
    """Degraded provider responses (amount: 0) must not render as $0 offers.

    Regression for the SFO->RDM trip where Skiplagged returned three flights all
    priced 0; the old `amount or total` extraction dropped them via a falsy 0,
    and the worker stored a misleading $0. The trip-detail response must expose
    zero flight/hotel offers for such data.
    """
    snapshot = PriceSnapshot(
        id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        flight_price=None,
        hotel_price=None,
        total_price=None,
        created_at=datetime.now(UTC),
        raw_data={
            "flights": {
                "data": [
                    {
                        "id": "SFO-RDM-2026-08-22-2026-08-26-trip=AS3361,AS3360",
                        "airlines": "Alaska Airlines",
                        "carrier_code": "AS",
                        "price": {"amount": 0, "currency": "USD"},
                    },
                    {
                        "id": "SFO-RDM-2026-08-22-2026-08-26-trip=UA670,UA702",
                        "airlines": "United Airlines",
                        "carrier_code": "UA",
                        "price": {"amount": 0, "currency": "USD"},
                    },
                ],
            },
            "hotels": {
                "data": [
                    {"id": "h1", "name": "Zero Inn", "price": {"amount": 0}},
                ]
            },
        },
    )

    response = trips_module._snapshot_to_response(snapshot)

    assert response.flight_offers == []
    assert response.hotel_offers == []


def _mixed_basis_snapshot() -> PriceSnapshot:
    """A stored snapshot whose hotel minimum came from a nightly-only offer.

    Before 2026-12-09 the worker priced a hotel whose detail call failed at its
    search-level nightly rate (no ``total_price`` key, empty ``rooms``), next to
    detailed offers priced as the whole stay. The stored hotel minimum ($42)
    is therefore one night of one room, not a stay.
    """
    return PriceSnapshot(
        id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        flight_price=Decimal("317"),
        hotel_price=Decimal("42"),
        total_price=Decimal("359"),
        created_at=datetime.now(UTC),
        raw_data={
            "flights": {"data": []},
            "hotels": {
                "data": [
                    {"id": "kama", "name": "KAMA", "price": 432.39, "total_price": 432.39,
                     "rooms": [{"title": "Queen", "price_total": 432.39}], "provider": "skiplagged"},
                    {"id": "pod", "name": "Pod", "price": 41.74, "rooms": [], "provider": "skiplagged"},
                    {"id": "new", "name": "New Fallback", "price": None, "price_per_night": 60.0,
                     "rooms": [], "provider": "skiplagged"},
                ]
            },
        },
    )


def test_snapshot_to_response_prices_hotels_as_stay_totals_only():
    """Nightly-only hotel offers are not priced, and the stored hotel minimum
    and total are recomputed from the stay-total offers that remain."""
    response = trips_module._snapshot_to_response(_mixed_basis_snapshot())

    assert [o.id for o in response.hotel_offers] == ["kama"]
    assert response.hotel_price == Decimal("432.39")
    assert response.total_price == Decimal("749.39")
    assert response.flight_price == Decimal("317")


def test_build_trip_response_recomputes_mixed_basis_hotel_price():
    """The trip list reads the same corrected prices as trip detail."""
    trip = Trip(
        id=uuid.uuid4(), user_id=uuid.uuid4(), name="NYC", origin_airport="SFO",
        destination_code="JFK", depart_date=date(2027, 1, 20), return_date=date(2027, 1, 27),
    )
    response = trips_module._build_trip_response(trip, _mixed_basis_snapshot())

    assert response.current_hotel_price == Decimal("432.39")
    assert response.total_price == Decimal("749.39")


def test_snapshot_prices_unchanged_without_nightly_only_offers():
    """Snapshots with no nightly-only offer keep their stored columns."""
    snapshot = _mixed_basis_snapshot()
    snapshot.raw_data["hotels"]["data"] = snapshot.raw_data["hotels"]["data"][:1]
    snapshot.hotel_price = Decimal("400")
    snapshot.total_price = Decimal("717")

    response = trips_module._snapshot_to_response(snapshot)

    assert response.hotel_price == Decimal("400")
    assert response.total_price == Decimal("717")


def test_snapshot_prices_hotel_none_when_only_nightly_offers():
    """If every hotel offer is nightly-only, the hotel side is unpriced and the
    total falls back to the flight alone, as the worker does for a missing side."""
    snapshot = _mixed_basis_snapshot()
    snapshot.raw_data["hotels"]["data"] = snapshot.raw_data["hotels"]["data"][1:]

    response = trips_module._snapshot_to_response(snapshot)

    assert response.hotel_offers == []
    assert response.hotel_price is None
    assert response.total_price == Decimal("317")


def test_snapshot_to_response_with_skiplagged_data(test_session):
    """Test _snapshot_to_response extracts Skiplagged-shaped flight and hotel data."""
    snapshot = PriceSnapshot(
        id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        flight_price=Decimal("350.00"),
        hotel_price=Decimal("500.00"),
        total_price=Decimal("850.00"),
        created_at=datetime.now(UTC),
        raw_data={
            "flights": {
                "data": [
                    {
                        "id": "SFO-CDG-2026-06-15-2026-06-22-trip=UA1234,UA5678",
                        "airlines": "United Airlines",
                        "carrier_code": "UA",
                        "departure_airport": "SFO",
                        "arrival_airport": "CDG",
                        "departure_time": "2026-06-15T21:30:00",
                        "arrival_time": "2026-06-15T22:36:00",
                        "duration_minutes": 66,
                        "stops": 0,
                        "price": "350.00",
                        "price_currency": "USD",
                        "booking_link": "https://skiplagged.com/test",
                        "provider": "skiplagged",
                        "return_flight": {
                            "departure_airport": "CDG",
                            "arrival_airport": "SFO",
                            "departure_time": "2026-06-20T14:00:00",
                            "arrival_time": "2026-06-20T15:10:00",
                            "duration_minutes": 70,
                        },
                    }
                ],
            },
            "hotels": {
                "data": [
                    {
                        "id": "hotel_123",
                        "name": "Grand Hotel",
                        "price": "500.00",
                        "rating": 4,
                        "address": "1 Main Street",
                        "rooms": [
                            {"title": "King Suite", "price_total": 500.00},
                        ],
                    }
                ]
            }
        }
    )

    response = trips_module._snapshot_to_response(snapshot)

    assert len(response.flight_offers) == 1
    flight = response.flight_offers[0]
    assert flight.airline_code == "UA"
    assert flight.flight_number == "UA1234"
    assert flight.airline_name == "United Airlines"
    assert flight.price == Decimal("350.00")
    assert flight.departure_time == "2026-06-15T21:30:00"
    assert flight.arrival_time == "2026-06-15T22:36:00"
    assert flight.duration_minutes == 66
    assert flight.stops == 0
    assert flight.return_flight is not None
    assert flight.return_flight["flight_number"] == "UA5678"
    # Itineraries should include both outbound and return
    assert len(flight.itineraries) == 2
    assert flight.itineraries[0].direction == "outbound"
    assert flight.itineraries[0].segments[0].flight_number == "UA1234"
    assert flight.itineraries[1].direction == "return"
    assert flight.itineraries[1].segments[0].flight_number == "UA5678"

    assert len(response.hotel_offers) == 1
    hotel = response.hotel_offers[0]
    assert hotel.id == "hotel_123"
    assert hotel.name == "Grand Hotel"
    assert hotel.price == Decimal("500.00")
    assert hotel.rating == 4


def test_snapshot_to_response_handles_empty_raw_data():
    """Test _snapshot_to_response handles missing/empty raw_data."""
    snapshot = PriceSnapshot(
        id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        flight_price=Decimal("100.00"),
        hotel_price=Decimal("200.00"),
        total_price=Decimal("300.00"),
        created_at=datetime.now(UTC),
        raw_data=None,
    )

    response = trips_module._snapshot_to_response(snapshot)

    assert len(response.flight_offers) == 0
    assert len(response.hotel_offers) == 0


def test_parse_flight_offer_non_dict_returns_none():
    assert trips_module._parse_flight_offer("not a dict", 0, {}) is None


def test_parse_flight_offer_no_price_returns_none():
    assert trips_module._parse_flight_offer({"id": "test", "name": "no-price"}, 0, {}) is None


def test_parse_hotel_offer_non_dict_returns_none():
    assert trips_module._parse_hotel_offer("not a dict", 0) is None


def test_parse_hotel_offer_no_price_returns_none():
    assert trips_module._parse_hotel_offer({"id": "test", "name": "no-price"}, 0) is None


def test_parse_hotel_offer_coerces_raw_rating_dict():
    """Skiplagged-raw rating ({"stars": 5, "text": ...}) coerces to the int."""
    offer = trips_module._parse_hotel_offer(
        {"id": "h1", "name": "Inn", "price": 120, "rating": {"stars": 5, "text": "5 stars"}}, 0
    )
    assert offer is not None
    assert offer.rating == 5


def test_parse_hotel_offer_drops_unusable_rating_shapes():
    """A rating that is neither an int nor a stars dict becomes None."""
    for rating in ({"text": "no stars key"}, "five", 4.5, True, {"stars": True}):
        offer = trips_module._parse_hotel_offer(
            {"id": "h1", "name": "Inn", "price": 120, "rating": rating}, 0
        )
        assert offer is not None
        assert offer.rating is None


def test_parse_flight_offer_return_flight_non_dict():
    """return_flight that is not a dict should be replaced with empty dict."""
    item = {
        "id": "SFO-CDG-2026-06-15-2026-06-22-trip=AF81,AF82",
        "price": "500.00",
        "departure_airport": "SFO",
        "arrival_airport": "CDG",
        "departure_time": "2026-06-15T10:00:00",
        "arrival_time": "2026-06-15T20:00:00",
        "return_flight": "invalid",
    }
    offer = trips_module._parse_flight_offer(item, 0, {})
    assert offer is not None
    assert offer.return_flight["flight_number"] == "AF82"


def test_snapshot_to_response_with_return_nested_datetime():
    """Return flight with departure/arrival sub-dicts extracts dateTime correctly."""
    snapshot = PriceSnapshot(
        id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        flight_price=Decimal("300.00"),
        hotel_price=None,
        total_price=Decimal("300.00"),
        created_at=datetime.now(UTC),
        raw_data={
            "flights": {
                "data": [
                    {
                        "id": "SFO-CDG-2026-06-15-2026-06-22-trip=AF81,AF82",
                        "price": "300.00",
                        "departure_airport": "SFO",
                        "arrival_airport": "CDG",
                        "departure_time": "2026-06-15T10:00:00",
                        "arrival_time": "2026-06-15T20:00:00",
                        "returnFlight": {
                            "departure": {"airport": "CDG", "dateTime": "2026-06-22T08:00:00"},
                            "arrival": {"airport": "SFO", "dateTime": "2026-06-22T18:00:00"},
                            "duration_minutes": 600,
                        },
                    }
                ]
            },
            "hotels": {"data": []},
        },
    )
    response = trips_module._snapshot_to_response(snapshot)
    flight = response.flight_offers[0]
    assert flight.return_flight["departure_time"] == "2026-06-22T08:00:00"
    assert flight.return_flight["arrival_time"] == "2026-06-22T18:00:00"


@pytest.mark.asyncio
async def test_trip_routes_direct_calls(test_session, monkeypatch):
    user = await _create_user(test_session, email="direct@example.com")
    user_response = trips_module.UserResponse(id=str(user.id), email=user.email)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = TripCreate(**_build_trip_payload(name="Direct Trip"))
    create_response = await trips_module.create_trip(
        payload,
        db=test_session,
        current_user=user_response,
    )

    trip_id = create_response.data.id
    list_response = await trips_module.list_trips(
        page=1,
        limit=10,
        status_filter=None,
        db=test_session,
        current_user=user_response,
    )
    assert list_response.meta["total"] == 1

    snapshot = PriceSnapshot(
        trip_id=trip_id,
        flight_price=Decimal("99.00"),
        hotel_price=Decimal("199.00"),
        total_price=Decimal("298.00"),
        created_at=datetime.now(UTC),
    )
    test_session.add(snapshot)
    await test_session.commit()

    details_response = await trips_module.get_trip_details(
        trip_id=trip_id,
        page=1,
        limit=10,
        db=test_session,
        current_user=user_response,
    )
    assert details_response.data.trip.id == trip_id

    update_response = await trips_module.update_trip_status(
        trip_id=trip_id,
        payload=TripStatusUpdate(status=TripStatus.PAUSED),
        db=test_session,
        current_user=user_response,
    )
    assert update_response.data.status == TripStatus.PAUSED

    delete_response = await trips_module.delete_trip(
        trip_id=trip_id,
        db=test_session,
        current_user=user_response,
    )
    assert delete_response.status_code == 204


@pytest.mark.asyncio
async def test_refresh_all_trips_starts_workflow(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh@example.com")
    _authorize_client(client_with_csrf, user)

    mock_redis.set = AsyncMock(return_value=True)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    start_mock = AsyncMock()
    monkeypatch.setattr(trips_module, "start_refresh_all_workflow", start_mock)

    response = client_with_csrf.post("/v1/trips/refresh-all")

    assert response.status_code == 200
    refresh_group_id = response.json()["data"]["refresh_group_id"]
    assert refresh_group_id.startswith("refresh-")
    start_mock.assert_called_once()
    called_user_id, called_refresh_id = start_mock.call_args.args
    assert called_user_id == user.id
    assert called_refresh_id == refresh_group_id


@pytest.mark.asyncio
async def test_refresh_all_trips_rejects_when_locked(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-locked@example.com")
    _authorize_client(client_with_csrf, user)

    mock_redis.set = AsyncMock(return_value=None)
    mock_redis.get = AsyncMock(return_value="refresh-existing")
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "start_refresh_all_workflow", AsyncMock())

    response = client_with_csrf.post("/v1/trips/refresh-all")

    assert response.status_code == 409
    assert "refresh-existing" in response.json()["detail"]


@pytest.mark.asyncio
async def test_refresh_all_trips_rejects_when_locked_bytes(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-bytes@example.com")
    _authorize_client(client_with_csrf, user)

    mock_redis.set = AsyncMock(return_value=None)
    mock_redis.get = AsyncMock(return_value=b"refresh-bytes")
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "start_refresh_all_workflow", AsyncMock())

    response = client_with_csrf.post("/v1/trips/refresh-all")

    assert response.status_code == 409
    assert "refresh-bytes" in response.json()["detail"]


@pytest.mark.asyncio
async def test_refresh_all_trips_reports_workflow_already_started(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-already@example.com")
    _authorize_client(client_with_csrf, user)

    mock_redis.set = AsyncMock(return_value=True)
    mock_redis.delete = AsyncMock(return_value=1)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(
        trips_module,
        "start_refresh_all_workflow",
        AsyncMock(
            side_effect=temporal_exceptions.WorkflowAlreadyStartedError(
                "refresh-id", "RefreshAllTripsWorkflow"
            )
        ),
    )

    response = client_with_csrf.post("/v1/trips/refresh-all")

    assert response.status_code == 409
    assert response.json()["detail"] == "Refresh workflow already started."
    mock_redis.delete.assert_awaited_once()


@pytest.mark.asyncio
async def test_refresh_all_trips_reports_start_failure(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-fail@example.com")
    _authorize_client(client_with_csrf, user)

    mock_redis.set = AsyncMock(return_value=True)
    mock_redis.delete = AsyncMock(return_value=1)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(
        trips_module,
        "start_refresh_all_workflow",
        AsyncMock(side_effect=RuntimeError("boom")),
    )

    response = client_with_csrf.post("/v1/trips/refresh-all")

    assert response.status_code == 502
    assert response.json()["detail"] == "Failed to start refresh workflow."
    mock_redis.delete.assert_awaited_once()


@pytest.mark.asyncio
async def test_refresh_status_returns_progress(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-status@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    progress = {
        "status": "running",
        "total": 3,
        "completed": 1,
        "failed": 0,
        "in_progress": 2,
    }
    monkeypatch.setattr(trips_module, "get_refresh_progress", AsyncMock(return_value=progress))

    response = client_with_csrf.get("/v1/trips/refresh-status?refresh_group_id=refresh-123")

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["refresh_group_id"] == "refresh-123"
    assert data["status"] == "running"
    assert data["total"] == 3
    assert data["completed"] == 1
    assert data["in_progress"] == 2


@pytest.mark.asyncio
async def test_refresh_status_not_found_returns_404(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-not-found@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    rpc_error = temporal_client.RPCError(
        "not found", temporal_client.RPCStatusCode.NOT_FOUND, b""
    )
    monkeypatch.setattr(trips_module, "get_refresh_progress", AsyncMock(side_effect=rpc_error))

    response = client_with_csrf.get("/v1/trips/refresh-status?refresh_group_id=refresh-missing")

    assert response.status_code == 404
    assert response.json()["detail"] == "Refresh group not found."


@pytest.mark.asyncio
async def test_refresh_status_reports_temporal_error(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-error@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    rpc_error = temporal_client.RPCError(
        "unknown", temporal_client.RPCStatusCode.INTERNAL, b""
    )
    monkeypatch.setattr(trips_module, "get_refresh_progress", AsyncMock(side_effect=rpc_error))

    response = client_with_csrf.get("/v1/trips/refresh-status?refresh_group_id=refresh-error")

    assert response.status_code == 502
    assert response.json()["detail"] == "Failed to fetch refresh status."


@pytest.mark.asyncio
async def test_refresh_status_clears_lock_on_completion(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-complete@example.com")
    _authorize_client(client_with_csrf, user)

    mock_redis.delete = AsyncMock(return_value=1)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    progress = {
        "status": "completed",
        "total": 2,
        "completed": 2,
        "failed": 0,
        "in_progress": 0,
    }
    monkeypatch.setattr(trips_module, "get_refresh_progress", AsyncMock(return_value=progress))

    response = client_with_csrf.get("/v1/trips/refresh-status?refresh_group_id=refresh-done")

    assert response.status_code == 200
    # The lock is cleared by a compare-and-delete on the finished run's own id,
    # never by a bare DEL.
    mock_redis.delete.assert_not_awaited()
    release = [call for call in mock_redis.eval.await_args_list if "DEL" in call.args[0]]
    assert len(release) == 1
    assert release[0].args[1:] == (1, f"refresh:lock:{user.id}", "refresh-done")


@pytest.mark.asyncio
async def test_refresh_trip_starts_workflow(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-single@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    trigger_mock = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger_mock)

    payload = _build_trip_payload(name="Refresh Single Trip")
    create_response = _create_trip(client_with_csrf, payload, "trip-refresh-single-1")
    trip_id = create_response.json()["data"]["id"]

    response = client_with_csrf.post(f"/v1/trips/{trip_id}/refresh")

    assert response.status_code == 200
    data = response.json()["data"]
    # The refresh_group_id mirrors the Temporal workflow id so the UI can poll
    # /v1/trips/refresh-status and see whether the run succeeded or failed.
    assert data["refresh_group_id"] == f"price-check-{trip_id}"
    trigger_mock.assert_called()
    called_trip_id = trigger_mock.call_args.args[0]
    assert str(called_trip_id) == trip_id


@pytest.mark.asyncio
async def test_refresh_trip_not_found(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-single-missing@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)

    response = client_with_csrf.post(f"/v1/trips/{uuid.uuid4()}/refresh")

    assert response.status_code == 404
    assert response.json()["detail"] == "Trip not found."


@pytest.mark.asyncio
async def test_refresh_trip_workflow_failure(client_with_csrf, test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-single-fail@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)

    # First create a trip successfully
    trigger_mock = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger_mock)

    payload = _build_trip_payload(name="Refresh Fail Trip")
    create_response = _create_trip(client_with_csrf, payload, "trip-refresh-fail-1")
    trip_id = create_response.json()["data"]["id"]

    # Now make the trigger fail for the refresh call
    async def trigger_error(trip_id):
        raise PriceCheckWorkflowStartFailed(extra={"trip_id": str(trip_id)})

    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger_error)

    response = client_with_csrf.post(f"/v1/trips/{trip_id}/refresh")

    assert response.status_code == 502
    assert response.json()["detail"] == "Trip created, but initial price check failed to start."


@pytest.mark.asyncio
async def test_refresh_trip_direct_call(test_session, mock_redis, monkeypatch):
    user = await _create_user(test_session, email="refresh-direct@example.com")
    user_response = trips_module.UserResponse(id=str(user.id), email=user.email)
    trigger_mock = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger_mock)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)

    payload = TripCreate(**_build_trip_payload(name="Direct Refresh Trip"))
    create_response = await trips_module.create_trip(
        payload,
        db=test_session,
        current_user=user_response,
    )
    trip_id = create_response.data.id

    refresh_response = await trips_module.refresh_trip(
        trip_id=trip_id,
        db=test_session,
        current_user=user_response,
    )

    assert refresh_response.data.refresh_group_id == f"price-check-{trip_id}"
    # trigger was called twice: once for create, once for refresh
    assert trigger_mock.call_count == 2


@pytest.mark.asyncio
async def test_create_trip_track_flags_default_to_true(
    client_with_csrf, test_session, mock_redis, monkeypatch
):
    user = await _create_user(test_session, email="track-default@example.com")
    _authorize_client(client_with_csrf, user)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Track default trip")
    payload.pop("track_flights")
    payload.pop("track_hotels")
    response = _create_trip(client_with_csrf, payload, "trip-track-default-1")

    assert response.status_code == 201
    data = response.json()["data"]
    assert data["track_flights"] is True
    assert data["track_hotels"] is True
    assert data["hotel_prefs"]["city"] == "Honolulu"


@pytest.mark.asyncio
async def test_create_trip_flights_only(
    client_with_csrf, test_session, mock_redis, monkeypatch
):
    user = await _create_user(test_session, email="flights-only@example.com")
    _authorize_client(client_with_csrf, user)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Flights only trip")
    payload["track_flights"] = True
    payload["track_hotels"] = False
    payload["hotel_prefs"] = None
    response = _create_trip(client_with_csrf, payload, "trip-flights-only-1")

    assert response.status_code == 201
    data = response.json()["data"]
    assert data["track_flights"] is True
    assert data["track_hotels"] is False
    assert data["hotel_prefs"] is None


@pytest.mark.asyncio
async def test_create_trip_hotels_only_requires_city(
    client_with_csrf, test_session, mock_redis, monkeypatch
):
    user = await _create_user(test_session, email="hotels-only@example.com")
    _authorize_client(client_with_csrf, user)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Hotels only trip")
    payload["track_flights"] = False
    payload["track_hotels"] = True
    payload["hotel_prefs"] = None
    response = _create_trip(client_with_csrf, payload, "trip-hotels-only-1")
    assert response.status_code == 422

    payload["hotel_prefs"] = {"city": "Waikiki"}
    response = _create_trip(client_with_csrf, payload, "trip-hotels-only-2")
    assert response.status_code == 201
    data = response.json()["data"]
    assert data["track_flights"] is False
    assert data["track_hotels"] is True
    assert data["hotel_prefs"]["city"] == "Waikiki"


@pytest.mark.asyncio
async def test_create_trip_neither_flag_rejected(
    client_with_csrf, test_session, mock_redis, monkeypatch
):
    user = await _create_user(test_session, email="neither@example.com")
    _authorize_client(client_with_csrf, user)
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="No tracking trip")
    payload["track_flights"] = False
    payload["track_hotels"] = False
    response = _create_trip(client_with_csrf, payload, "trip-neither-1")

    assert response.status_code == 422


# ---------------------------------------------------------------------------
# Kiwi-shaped flight offers (structured outbound/inbound legs)
# ---------------------------------------------------------------------------


def _kiwi_offer(**overrides):
    offer = {
        "provider": "kiwi",
        "id": "0f9c218f_0|0f9c218f_1",
        "price": 187,
        "priceFormatted": "187 USD",
        "bookingUrl": "https://kiwi.com/u/test",
        "outbound": {
            "from": "SFO",
            "to": "RDM",
            "departureTime": "2026-08-22T16:28:00",
            "arrivalTime": "2026-08-22T18:07:00",
            "durationSeconds": 5940,
            "stops": 0,
            "segments": [
                {
                    "from": "SFO",
                    "to": "RDM",
                    "departureTime": "2026-08-22T16:28:00",
                    "arrivalTime": "2026-08-22T18:07:00",
                    "durationSeconds": 5940,
                    "carrier": "AS",
                    "flightNumber": "AS3361",
                }
            ],
        },
        "inbound": {
            "from": "RDM",
            "to": "SFO",
            "departureTime": "2026-08-29T07:07:00",
            "arrivalTime": "2026-08-29T13:00:00",
            "durationSeconds": 21180,
            "stops": 1,
            "segments": [
                {
                    "from": "RDM",
                    "to": "SAN",
                    "departureTime": "2026-08-29T07:07:00",
                    "arrivalTime": "2026-08-29T09:32:00",
                    "durationSeconds": 8700,
                    "carrier": "AS",
                    "flightNumber": "AS2128",
                },
                {
                    "from": "SAN",
                    "to": "SFO",
                    "departureTime": "2026-08-29T11:11:00",
                    "arrivalTime": "2026-08-29T13:00:00",
                    "durationSeconds": 6540,
                    "carrier": "AS",
                    "flightNumber": "AS3347",
                },
            ],
        },
    }
    offer.update(overrides)
    return offer


def test_parse_kiwi_flight_offer_round_trip():
    offer = trips_module._parse_flight_offer(_kiwi_offer(), 0, {})
    assert offer is not None
    assert offer.id == "0f9c218f_0|0f9c218f_1"
    assert offer.airline_code == "AS"
    assert offer.flight_number == "AS3361"
    assert offer.airline_name == "Alaska Airlines"
    assert str(offer.price) == "187"
    assert offer.departure_time == "2026-08-22T16:28:00"
    assert offer.duration_minutes == 99
    # Nonstop out, one stop back: the offer is not nonstop. ``stops`` is the
    # most stops on any leg, so ``stops == 0`` means nonstop both ways.
    assert offer.stops == 1

    assert [it.direction for it in offer.itineraries] == ["outbound", "return"]
    outbound = offer.itineraries[0]
    assert outbound.stops == 0
    assert outbound.total_duration_minutes == 99
    seg = outbound.segments[0]
    assert seg.carrier_code == "AS"
    assert seg.flight_number == "AS3361"
    assert seg.departure_airport == "SFO"
    assert seg.departure_time == "2026-08-22T16:28:00"
    assert seg.duration_minutes == 99

    ret = offer.itineraries[1]
    assert ret.stops == 1
    assert len(ret.segments) == 2
    # Every Kiwi segment carries real timestamps (unlike Skiplagged middles)
    assert ret.segments[1].departure_time == "2026-08-29T11:11:00"

    assert offer.return_flight == {
        "flight_number": "AS2128",
        "departure_time": "2026-08-29T07:07:00",
        "arrival_time": "2026-08-29T13:00:00",
        "duration_minutes": 353,
        "stops": 1,
    }


def test_parse_kiwi_flight_offer_one_way():
    offer_dict = _kiwi_offer()
    del offer_dict["inbound"]
    offer = trips_module._parse_flight_offer(offer_dict, 0, {})
    assert offer is not None
    assert offer.return_flight is None
    assert [it.direction for it in offer.itineraries] == ["outbound"]


def test_parse_kiwi_flight_offer_unpriced_returns_none():
    assert trips_module._parse_flight_offer(_kiwi_offer(price=0), 0, {}) is None
    assert trips_module._parse_flight_offer(_kiwi_offer(price=None), 0, {}) is None


def test_parse_kiwi_flight_offer_detected_without_provider_key():
    offer_dict = _kiwi_offer()
    del offer_dict["provider"]
    offer = trips_module._parse_flight_offer(offer_dict, 0, {})
    assert offer is not None
    assert offer.itineraries[0].segments[0].flight_number == "AS3361"


def test_parse_kiwi_flight_offer_degenerate_shapes():
    # No outbound at all: parses (price present) with empty itineraries
    offer = trips_module._parse_flight_offer(
        {"provider": "kiwi", "id": "x", "price": 50}, 3, {}
    )
    assert offer is not None
    assert offer.itineraries == []
    assert offer.airline_code is None
    # Malformed segments list entries are skipped
    bad = _kiwi_offer()
    bad["outbound"]["segments"] = ["junk"]
    bad["outbound"]["stops"] = None
    del bad["inbound"]
    offer = trips_module._parse_flight_offer(bad, 0, {})
    assert offer is not None
    assert offer.itineraries[0].segments == []
    assert offer.itineraries[0].stops == 0


def test_parse_kiwi_flight_offer_coerces_non_string_fields():
    """Provider-native numeric fields must not fail str-typed validation."""
    offer_dict = _kiwi_offer()
    offer_dict["outbound"]["segments"][0]["flightNumber"] = 3361
    offer_dict["outbound"]["segments"][0]["carrier"] = 33
    del offer_dict["inbound"]
    offer = trips_module._parse_flight_offer(offer_dict, 0, {})
    assert offer is not None
    # Carrier "33" is not a plausible IATA designator, so the bare number stays bare.
    assert offer.itineraries[0].segments[0].flight_number == "3361"
    assert offer.itineraries[0].segments[0].carrier_code == "33"
    assert offer.flight_number == "3361"


def test_parse_kiwi_flight_offer_normalizes_bare_flight_numbers():
    """A bare Kiwi flight number is prefixed into the full designator at the source."""
    offer_dict = _kiwi_offer()
    offer_dict["outbound"]["segments"][0]["flightNumber"] = 3361
    offer_dict["inbound"]["segments"][0]["flightNumber"] = "2128"
    offer = trips_module._parse_flight_offer(offer_dict, 0, {})
    assert offer is not None
    assert offer.itineraries[0].segments[0].flight_number == "AS3361"
    assert offer.flight_number == "AS3361"
    assert offer.itineraries[1].segments[0].flight_number == "AS2128"
    assert offer.return_flight["flight_number"] == "AS2128"
    # An already-prefixed designator is never double-prefixed.
    assert offer.itineraries[1].segments[1].flight_number == "AS3347"


def test_parse_kiwi_flight_offer_unparseable_is_dropped_not_raised():
    """A poisoned stored offer drops that offer instead of 500ing the response."""
    poisoned = _kiwi_offer()
    poisoned["outbound"]["segments"] = 42  # truthy non-iterable → TypeError inside
    assert trips_module._parse_flight_offer(poisoned, 0, {}) is None


# ---------------------------------------------------------------------------
# fast-flights-shaped offers (flat structured segments, no flight numbers)
# ---------------------------------------------------------------------------


def _fast_flights_offer(**overrides):
    offer = {
        "provider": "fast_flights",
        "id": None,
        "airlines": "Alaska Airlines",
        "carrier_code": "AS",
        "carrier_codes": ["AS"],
        "airline_names": ["Alaska Airlines"],
        "departure_airport": "SFO",
        "arrival_airport": "JFK",
        "departure_time": "2026-09-15T08:00:00",
        "arrival_time": "2026-09-15T18:45:00",
        "duration_minutes": 645,
        "stops": 1,
        "price": 187,
        "price_currency": "USD",
        "type": "best",
        "round_trip_total": True,
        "segments": [
            {
                "carrier": "AS",
                "flightNumber": "3361",
                "from": "SFO",
                "to": "DEN",
                "departureTime": "2026-09-15T08:00:00",
                "arrivalTime": "2026-09-15T11:30:00",
                "durationMinutes": 210,
                "planeType": "Boeing 737",
            },
            {
                "carrier": "AS",
                "flightNumber": "877",
                "from": "DEN",
                "to": "JFK",
                "departureTime": "2026-09-15T13:00:00",
                "arrivalTime": "2026-09-15T18:45:00",
                "durationMinutes": 345,
                "planeType": "Airbus A321",
            },
        ],
    }
    offer.update(overrides)
    return offer


def test_parse_fast_flights_offer_builds_itinerary():
    offer = trips_module._parse_flight_offer(_fast_flights_offer(), 2, {})
    assert offer is not None
    assert offer.id == "2"  # provider has no offer ids; index stands in
    assert offer.airline_code == "AS"
    assert offer.airline_name == "Alaska Airlines"
    # Segments carry the full carrier-prefixed designator (extended parser).
    assert offer.flight_number == "AS3361"
    assert str(offer.price) == "187"
    assert offer.departure_time == "2026-09-15T08:00:00"
    assert offer.arrival_time == "2026-09-15T18:45:00"
    assert offer.duration_minutes == 645
    assert offer.stops == 1
    assert offer.return_flight is None
    # Price covers the round trip; Google doesn't itemize the return leg.
    assert offer.round_trip_total is True

    assert [it.direction for it in offer.itineraries] == ["outbound"]
    itinerary = offer.itineraries[0]
    assert itinerary.stops == 1
    assert len(itinerary.segments) == 2
    first, second = itinerary.segments
    assert first.carrier_code == "AS"
    assert first.flight_number == "AS3361"
    assert first.departure_airport == "SFO"
    assert first.arrival_airport == "DEN"
    assert first.departure_time == "2026-09-15T08:00:00"
    assert first.duration_minutes == 210
    assert second.departure_airport == "DEN"
    assert second.arrival_airport == "JFK"
    assert second.arrival_time == "2026-09-15T18:45:00"
    assert second.flight_number == "AS877"


def test_parse_fast_flights_offer_mixed_airlines():
    offer_dict = _fast_flights_offer(
        carrier_codes=["AS", "UA"],
        airline_names=["Alaska Airlines", "United"],
    )
    for seg in offer_dict["segments"]:
        seg["carrier"] = None
    offer = trips_module._parse_flight_offer(offer_dict, 0, {})
    assert offer is not None
    assert offer.airline_code == "AS"
    assert offer.airline_name == "Alaska Airlines, United"
    assert offer.itineraries[0].segments[0].carrier_code is None


def test_parse_fast_flights_offer_unpriced_returns_none():
    assert trips_module._parse_flight_offer(_fast_flights_offer(price=0), 0, {}) is None
    assert trips_module._parse_flight_offer(_fast_flights_offer(price=None), 0, {}) is None


def test_parse_fast_flights_offer_one_way_is_not_round_trip_total():
    offer = trips_module._parse_flight_offer(
        _fast_flights_offer(round_trip_total=False), 0, {}
    )
    assert offer is not None
    assert offer.round_trip_total is False


def test_parse_fast_flights_offer_with_return_segments():
    """A tracked round-trip offer renders its same-airline return option."""
    offer_dict = _fast_flights_offer(
        return_segments=[
            {
                "carrier": "AS",
                "flightNumber": "942",
                "from": "JFK",
                "to": "SFO",
                "departureTime": "2026-09-22T11:54:00",
                "arrivalTime": "2026-09-22T15:05:00",
                "durationMinutes": 371,
            }
        ],
        return_duration_minutes=371,
        return_stops=0,
    )
    offer = trips_module._parse_flight_offer(offer_dict, 0, {})
    assert offer is not None
    assert offer.round_trip_total is True

    assert [it.direction for it in offer.itineraries] == ["outbound", "return"]
    ret = offer.itineraries[1]
    assert ret.stops == 0
    seg = ret.segments[0]
    assert seg.flight_number == "AS942"
    assert seg.departure_airport == "JFK"
    assert seg.arrival_airport == "SFO"
    assert seg.departure_time == "2026-09-22T11:54:00"

    assert offer.return_flight == {
        "flight_number": "AS942",
        "departure_time": "2026-09-22T11:54:00",
        "arrival_time": "2026-09-22T15:05:00",
        "duration_minutes": 371,
        "stops": 0,
    }


def test_parse_fast_flights_offer_malformed_return_segments_ignored():
    offer = trips_module._parse_flight_offer(
        _fast_flights_offer(return_segments=["junk"]), 0, {}
    )
    assert offer is not None
    assert [it.direction for it in offer.itineraries] == ["outbound"]
    assert offer.return_flight is None


def test_parse_fast_flights_offer_degenerate_shapes():
    # No segments at all: parses (price present) with empty itineraries.
    offer = trips_module._parse_flight_offer(
        {"provider": "fast_flights", "price": 50}, 3, {}
    )
    assert offer is not None
    assert offer.itineraries == []
    assert offer.airline_code is None
    assert offer.stops == 0
    # Legacy stored offers without the marker default to False.
    assert offer.round_trip_total is False
    # Malformed segment entries are skipped; totals fall back gracefully.
    bad = _fast_flights_offer(duration_minutes=None, stops=None)
    bad["segments"] = ["junk", {"carrier": "AS", "from": "SFO", "to": "JFK"}]
    offer = trips_module._parse_flight_offer(bad, 0, {})
    assert offer is not None
    assert len(offer.itineraries[0].segments) == 1
    # A segment without durationMinutes leaves the itinerary total unknown.
    assert offer.duration_minutes is None
    assert offer.stops == 0


def test_parse_fast_flights_offer_wrong_types_still_parse():
    """Non-list values where lists are expected degrade gracefully, not crash."""
    poisoned = _fast_flights_offer(carrier_codes=42, airline_names=42)
    poisoned["segments"] = 42
    offer = trips_module._parse_flight_offer(poisoned, 0, {})
    assert offer is not None
    assert offer.itineraries == []
    assert offer.airline_name == "Alaska Airlines"  # falls back to the flat field


def test_parse_fast_flights_offer_unparseable_is_dropped_not_raised():
    """A poisoned stored offer drops that offer instead of 500ing the response."""

    class Hostile(dict):
        def get(self, *args, **kwargs):  # noqa: D102
            if args and args[0] == "segments":
                raise RuntimeError("poisoned")
            return super().get(*args, **kwargs)

    hostile = Hostile(_fast_flights_offer())
    assert trips_module._parse_flight_offer(hostile, 0, {}) is None


def test_snapshot_to_response_provider_column_wins():
    snapshot = PriceSnapshot(
        id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        flight_price=Decimal("187.00"),
        hotel_price=None,
        total_price=Decimal("187.00"),
        created_at=datetime.now(UTC),
        provider="fast_flights",
        raw_data={"flights": {"provider": "fast_flights", "data": [_fast_flights_offer()]}},
    )
    response = trips_module._snapshot_to_response(snapshot)
    assert response.provider == "fast_flights"
    assert len(response.flight_offers) == 1
    assert response.flight_offers[0].flight_number == "AS3361"


def test_snapshot_to_response_provider_falls_back_to_raw_data():
    """Rows predating the provider column derive it from raw flights metadata."""
    snapshot = PriceSnapshot(
        id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        flight_price=None,
        hotel_price=None,
        total_price=None,
        created_at=datetime.now(UTC),
        provider=None,
        raw_data={"flights": {"provider": "kiwi", "data": []}},
    )
    assert trips_module._snapshot_to_response(snapshot).provider == "kiwi"


def test_snapshot_to_response_provider_absent_is_none():
    snapshot = PriceSnapshot(
        id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        flight_price=None,
        hotel_price=None,
        total_price=None,
        created_at=datetime.now(UTC),
        provider=None,
        raw_data={"flights": {"provider": 42, "data": []}},
    )
    assert trips_module._snapshot_to_response(snapshot).provider is None


@pytest.mark.asyncio
async def test_create_trip_ignores_legacy_sms_enabled(client_with_csrf, test_session, mock_redis, monkeypatch):
    """Older mobile builds send ``sms_enabled`` on create; the API must accept it."""
    user = await _create_user(test_session, email="legacy-sms@example.com")
    _authorize_client(client_with_csrf, user)

    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())

    payload = _build_trip_payload(name="Legacy SMS Trip")
    payload["notification_prefs"] = {"threshold_value": "2000.00", "sms_enabled": False}
    response = _create_trip(client_with_csrf, payload, "trip-legacy-sms-1")

    assert response.status_code == 201
    assert "sms_enabled" not in response.json()["data"]["notification_prefs"]


def test_offer_stops_counts_the_return_leg_on_every_provider():
    """A nonstop outbound with a connecting return is not a nonstop offer."""
    # Kiwi: the provider's top-level/outbound stops is 0, the inbound leg has 1.
    kiwi = trips_module._parse_flight_offer(_kiwi_offer(stops=0), 0, {})
    assert kiwi.stops == 1

    # Skiplagged: outbound AS693 nonstop, return AS1037-AS1063-AS520 (2 stops).
    skiplagged = trips_module._parse_flight_offer(
        {
            "id": "SFO-KOA-2026-12-20-2026-12-26-trip=AS693,AS1037-AS1063-AS520",
            "price": 4895,
            "stops": 0,
            "departure_airport": "SFO",
            "arrival_airport": "KOA",
        },
        0,
        {},
    )
    assert [it.stops for it in skiplagged.itineraries] == [0, 2]
    assert skiplagged.stops == 2

    # Nonstop both ways stays 0.
    nonstop = trips_module._parse_flight_offer(
        {"id": "SFO-KOA-2026-12-20-2026-12-26-trip=AS693,AS694", "price": 500, "stops": 0},
        0,
        {},
    )
    assert nonstop.stops == 0

    # fast-flights: a direct outbound with an attached one-stop return option.
    direct_out = _fast_flights_offer(stops=0)
    direct_out["segments"] = direct_out["segments"][:1]
    direct_out["return_segments"] = [
        {"carrier": "AS", "flightNumber": "10", "from": "JFK", "to": "ORD"},
        {"carrier": "AS", "flightNumber": "11", "from": "ORD", "to": "SFO"},
    ]
    assert trips_module._parse_flight_offer(direct_out, 0, {}).stops == 1
    # ...and with no return attached, only the outbound is known.
    del direct_out["return_segments"]
    unknown_return = trips_module._parse_flight_offer(direct_out, 0, {})
    assert unknown_return.stops == 0
    assert unknown_return.round_trip_total is True
    assert [it.direction for it in unknown_return.itineraries] == ["outbound"]

    # A return payload without an itinerary still counts.
    assert trips_module._round_trip_stops(0, [], {"stops": 1}) == 1
    assert trips_module._round_trip_stops(0, [], {"stops": None}) == 0
    # A JSON boolean is not a stop count.
    assert trips_module._round_trip_stops(0, [], {"stops": True}) == 0


@pytest.mark.asyncio
async def test_the_same_key_works_again_once_the_session_is_renewed(
    client_with_csrf, test_session, mock_redis, idempotency_store, monkeypatch
):
    """The clients renew an expired session and resend. The retry used to get the 401 back for a day."""
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())
    payload = _build_trip_payload()
    assert _create_trip(client_with_csrf, payload, "renewed").status_code == 401
    assert idempotency_store == {}

    _authorize_client(client_with_csrf, await _create_user(test_session, email="renewed@example.com"))
    created = _create_trip(client_with_csrf, payload, "renewed")
    assert created.status_code == 201
    # A success is still repeated, not done twice.
    repeated = _create_trip(client_with_csrf, payload, "renewed")
    assert (repeated.status_code, repeated.json()) == (201, created.json())
    assert repeated.headers["content-type"] == "application/json"
    assert await _trip_count(test_session) == 1


async def _trip_count(session) -> int:
    return (await session.execute(select(func.count()).select_from(Trip))).scalar_one()


@pytest.mark.asyncio
async def test_a_crash_after_saving_frees_the_key_and_makes_no_second_trip(
    client_with_csrf, test_session, idempotency_store, monkeypatch
):
    _authorize_client(client_with_csrf, await _create_user(test_session, email="crash@example.com"))
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock(side_effect=RuntimeError))
    with pytest.raises(RuntimeError):
        _create_trip(client_with_csrf, _build_trip_payload(), "crash")
    assert idempotency_store == {}
    again = _create_trip(client_with_csrf, _build_trip_payload(), "crash")
    assert (again.status_code, again.json()["type"].rsplit("/")[-1]) == (409, "duplicate-trip-name")
    assert await _trip_count(test_session) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("signed_in", [False, True])
async def test_redis_failing_afterwards_does_not_change_the_answer(
    client_with_csrf, test_session, mock_redis, idempotency_store, monkeypatch, signed_in
):
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", AsyncMock())
    if signed_in:
        _authorize_client(client_with_csrf, await _create_user(test_session, email="redis@example.com"))
    claim = mock_redis.set.side_effect

    async def only_claim(key, value, ex=None, nx=False):
        if not nx:
            raise RedisError("down")
        return await claim(key, value, ex=ex, nx=nx)

    mock_redis.set.side_effect = only_claim
    mock_redis.delete.side_effect = RedisError("down")
    response = _create_trip(client_with_csrf, _build_trip_payload(), "redis")
    assert response.status_code == (201 if signed_in else 401)
