"""``GET /v1/insights``: the home page's per-trip insight cards."""

from datetime import UTC, date, datetime, timedelta

import pytest
from app.services import insights_loader

from tests.services.test_insights_loader import DownRedis, FakeRedis, buy, make_trip, make_user, snap
from tests.test_trips import _authorize_client

TODAY = datetime.now(UTC).date()


@pytest.fixture
def redis(monkeypatch) -> FakeRedis:
    fake = FakeRedis()
    monkeypatch.setattr(insights_loader, "redis_client", fake)
    return fake


async def _trip(test_session, user, name="Maui", **kwargs):
    return await make_trip(
        test_session, user, name, depart=TODAY + timedelta(days=60), ret=TODAY + timedelta(days=67), **kwargs
    )


def test_insights_requires_sign_in(client, redis):
    response = client.get("/v1/insights")
    assert response.status_code == 401


async def test_insights_lists_only_the_callers_cards(client, test_session, redis):
    me = await make_user(test_session)
    other = await make_user(test_session, "other@example.com")
    mine = await _trip(test_session, me)
    theirs = await _trip(test_session, other, "Theirs")
    now = datetime.now(UTC)
    await snap(test_session, mine, now - timedelta(days=1), flight=420, hotel=210)
    await snap(test_session, mine, now - timedelta(minutes=5), flight=400, hotel=200)
    await snap(test_session, theirs, now - timedelta(minutes=5))
    _authorize_client(client, me)

    response = client.get("/v1/insights")

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert [c["trip_id"] for c in data["trips"]] == [str(mine.id)]
    [c] = data["trips"]
    assert c["headline"] == "Cheapest now $600"
    assert c["cheapest_now"] == "600.00"
    assert c["return_date"] == (TODAY + timedelta(days=67)).isoformat()
    flights = c["flights"]
    assert flights["kind"] == "flight"
    assert flights["chip"] == "Still learning"
    assert flights["line"] == "Tracking for 2 days"
    assert [p["price"] for p in flights["points"]] == [420.0, 400.0]
    assert flights["points"][0]["day"] == (now - timedelta(days=1)).date().isoformat()
    assert flights["spark_label"].startswith("Cheapest flights, last 2 days")
    assert flights["route"] is None
    assert c["hotels"]["current"] == "200.00"
    assert "generated_at" in data


async def test_insights_booked_trip(client, test_session, redis):
    me = await make_user(test_session)
    trip = await _trip(test_session, me)
    await snap(test_session, trip, datetime.now(UTC) - timedelta(hours=1))
    await buy(test_session, trip, "flight", "512.00")
    await buy(test_session, trip, "hotel", "800.00")
    _authorize_client(client, me)

    [c] = client.get("/v1/insights").json()["data"]["trips"]

    assert c["all_booked"] is True
    assert c["headline"] == "Everything's booked · $1,312 paid"
    assert c["flights"] is None and c["hotels"] is None


async def test_insights_with_redis_down_is_still_200(client, test_session, monkeypatch):
    monkeypatch.setattr(insights_loader, "redis_client", DownRedis())
    me = await make_user(test_session)
    trip = await _trip(test_session, me)
    await snap(test_session, trip, datetime.now(UTC) - timedelta(hours=1), flight=410)
    _authorize_client(client, me)

    response = client.get("/v1/insights")

    assert response.status_code == 200, response.text
    [c] = response.json()["data"]["trips"]
    assert c["flights"]["current"] == "410.00"
    assert date.fromisoformat(c["depart_date"]) == TODAY + timedelta(days=60)
