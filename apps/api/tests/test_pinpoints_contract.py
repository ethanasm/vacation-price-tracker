"""Offline v1 boundaries. No live link, entitlement service or price lookup is needed."""

import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from app.core.constants import CookieNames, JWTClaims
from app.core.security import create_access_token
from app.models.subscription import Subscription
from app.models.user import User
from app.routers import trips
from app.services import insights_loader
from app.services.accounts import account_of
from fastapi.testclient import TestClient

from tests.test_models import set_test_timestamps

CONTRACT = json.loads((Path(__file__).parent / "fixtures/pinpoints/contract.json").read_text())
# Independent store inputs, in the order of v1's three answers. The last renewal
# was due an hour before the check. Its extra day starts at the original end.
PERIODS = [None, (1_800_000_100, False), (1_799_996_400, True)]


def utc(seconds):
    return datetime.fromtimestamp(seconds, UTC)


@pytest.mark.parametrize(("example", "period"), list(zip(CONTRACT["access"], PERIODS, strict=True)))
def test_vpt_access_matches_pinpoints(example, period):
    user = User(email="account@example.invalid", free_access=False)
    sub = None
    if period:
        expires, renewing = period
        sub = Subscription(
            user_id=user.id,
            store="app_store",
            product_id="monthly",
            is_trial=False,
            period_started_at=utc(expires) - timedelta(days=30),
            expires_at=utc(expires),
            updated_at=utc(expires - 1),
            will_renew=renewing,
        )
    answer = example["answer"]
    checked = utc(answer["checked_at"])
    account = account_of(user, sub, on=True, now=checked)
    assert account.may_check is answer["active"]
    assert (account.until.timestamp() if account.until else None) == answer["access_until"]
    assert bool(sub and account.until > sub.expires_at) is answer["in_renewal_buffer"]
    for at, expected in example["open"]:
        assert account_of(user, sub, on=True, now=utc(at)).may_check is expected
    if answer["in_renewal_buffer"]:
        sub.payment_failed_at = checked
        assert not account_of(user, sub, on=True, now=checked).may_check


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("example", "origin", "round_trip", "airlines"),
    [
        pytest.param(0, "SFO", True, [], id="web"),
        pytest.param(1, "SFO", True, ["UA"], id="ios"),
        pytest.param(2, "BOS", True, [], id="alternate-origin"),
        pytest.param(6, "SFO", False, [], id="one-way"),
    ],
)
async def test_confirmed_route_replay_and_other_client_read(
    example, origin, round_trip, airlines, client_with_csrf, test_session, idempotency_store, mock_redis, monkeypatch
):
    """Start AFTER confirmation. A lost response must not create a second trip or schedule two checks."""
    user = User(google_sub="traveler", email="traveler@example.invalid")
    set_test_timestamps(user)
    test_session.add(user)
    await test_session.commit()
    token = create_access_token(data={JWTClaims.SUBJECT: str(user.id)})
    web = client_with_csrf
    mobile = TestClient(web.app, headers={"Authorization": f"Bearer {token}"})
    draft = CONTRACT["links"][example]["draft"]
    writer, reader = (web, mobile) if draft["source"] == "pinpoints" else (mobile, web)
    start = AsyncMock()
    monkeypatch.setattr(trips, "trigger_price_check_workflow", start)
    monkeypatch.setattr(trips, "redis_client", mock_redis)

    # An empty insights cache forces a fresh read without any external Redis.
    cache = AsyncMock()
    cache.mget.return_value = []
    monkeypatch.setattr(insights_loader, "redis_client", cache)

    # The traveler supplies exact dates and occupancy. No alliance, month or
    # hotel preference becomes an applied filter without confirmation.
    depart = date.today() + timedelta(days=30)
    back = depart + timedelta(days=7)
    payload = {
        "name": "Confirmed Denver stay",
        "origin_airport": draft["origin"],
        "destination_code": draft["dest"],
        "depart_date": depart.isoformat(),
        "is_round_trip": draft["type"] == "roundtrip",
        "return_date": back.isoformat() if draft["type"] == "roundtrip" else None,
        "adults": 2,
        "flight_prefs": {
            "stops_mode": "nonstop" if draft["nonstop"] else "any",
            "airlines": [draft["airline"]] if "airline" in draft else [],
        },
        "hotel_prefs": {
            "city": "Denver",
            "rooms": 1,
            "adults_per_room": 2,
            "check_in": depart.isoformat(),
            "check_out": back.isoformat(),
        },
        "notification_prefs": {"threshold_value": "2000.00"},
    }
    headers = {"X-Idempotency-Key": "confirmed-denver"}
    # A session interruption must leave the confirmation available to retry.
    assert web.post("/v1/trips", json=payload, headers=headers).status_code == 401
    assert not idempotency_store
    start.assert_not_awaited()
    web.cookies.set(CookieNames.ACCESS_TOKEN, token)
    first = writer.post("/v1/trips", json=payload, headers=headers)
    replay = writer.post("/v1/trips", json=payload, headers=headers)
    assert first.status_code == replay.status_code == 201, first.text
    trip_id = first.json()["data"]["id"]
    assert replay.json()["data"]["id"] == trip_id
    changed = writer.post("/v1/trips", json=payload | {"adults": 3}, headers=headers)
    assert changed.status_code == 409
    assert changed.json()["detail"] == "Idempotency key conflict"
    start.assert_awaited_once()
    test_session.expire_all()
    response = reader.get(f"/v1/trips/{trip_id}")
    assert response.status_code == 200, response.text
    saved = response.json()["data"]["trip"]
    assert (saved["origin_airport"], saved["destination_code"], saved["adults"]) == (origin, "DEN", 2)
    assert saved["is_round_trip"] is round_trip
    assert saved["depart_date"] == depart.isoformat()
    assert saved["return_date"] == (back.isoformat() if round_trip else None)
    assert saved["flight_prefs"]["airlines"] == airlines
    assert saved["flight_prefs"]["stops_mode"] == "nonstop"
    for key in ("flight_prefs", "hotel_prefs"):
        assert {field: saved[key][field] for field in payload[key]} == payload[key]
