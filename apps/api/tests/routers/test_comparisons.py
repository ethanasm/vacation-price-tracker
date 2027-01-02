"""Comparing dates through the API: started once, opened anywhere, and a week of it saved as one trip."""

import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.clients.searchapi import SearchApiTransientError
from app.core import spend
from app.core.constants import JWTClaims
from app.core.errors import TemporalServiceError
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.core.security import create_access_token
from app.db import deps
from app.models.subscription import Subscription
from app.models.trip import Trip
from app.models.trip_leg import TripLeg
from app.models.trip_prefs import TripHotelPrefs
from app.models.user import User
from app.models.week_comparison import WeekComparison
from app.routers import comparisons as routes
from app.routers import trips as trips_module
from app.schemas import trip as trip_schemas
from app.services import comparisons
from app.services.compare_weeks import compare
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from tests.services.test_compare_weeks import Google
from tests.test_trips import _authorize_client, _create_user

NOW = datetime.now(UTC)
FIRST = (NOW + timedelta(days=60)).date()
URL = "/v1/comparisons"


@pytest.fixture
async def api(client_with_csrf, mock_redis, monkeypatch, test_session):
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    checks, runs = AsyncMock(), AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", checks)
    monkeypatch.setattr(routes, "start_comparison_workflow", runs)
    client_with_csrf.checks, client_with_csrf.runs = checks, runs
    await set_feature_flag(test_session, FeatureFlags.COMPARE_WEEKS, True)
    await test_session.commit()
    user = await _create_user(test_session, email="weeks@example.com")
    _authorize_client(client_with_csrf, user)
    client_with_csrf.user_id = user.id
    return client_with_csrf


def _ask(**more) -> dict:
    return {
        "origin": "SFO", "destination": "MUC", "first_day": str(FIRST), "last_day": str(FIRST + timedelta(days=20)),
        "nights": 7, "adults": 2, "hotel": {"city": "Munich", "rooms": 1}, **more,
    }  # fmt: skip


def _start(api, **more) -> dict:
    response = api.post(URL, json=_ask(**more))
    assert response.status_code == 202, response.text
    return response.json()["data"]


async def _run(session, started: dict, google: Google | None = None) -> None:
    """What the worker does."""
    comparison_id = uuid.UUID(started["id"])
    wanted, *_ = await comparisons.load_running(session, comparison_id)
    found = await compare(
        wanted.week_search(), (google or Google()).source, on_change=lambda f: comparisons.keep(session, comparison_id, f)
    )
    await comparisons.finish(session, comparison_id, found)


async def _ran(api, session, google=None, **more) -> dict:
    started = _start(api, **more)
    await _run(session, started, google)
    session.expire_all()
    return _get(api, started)


def _get(api, started) -> dict:
    response = api.get(f"{URL}/{started['id']}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _track(api, comparison, week=0, name="Munich"):
    alert = {"threshold_type": "trip_total", "threshold_value": "0", "notify_without_threshold": True}
    depart = comparison["result"]["weeks"][week]["depart"]
    body = {"depart": depart, "name": name, "notification_prefs": alert}
    return api.post(f"{URL}/{comparison['id']}/trips", json=body)


def _left(comparison) -> tuple[int, int | None]:
    return comparison["comparisons"]["used"], comparison["comparisons"]["left"]


async def _count(session, model) -> int:
    return (await session.execute(select(func.count()).select_from(model))).scalar_one()


async def _subscribe(session, user_id, *, trial=False) -> None:
    await set_feature_flag(session, FeatureFlags.SUBSCRIPTIONS, True)
    user = await session.get(User, user_id)
    user.free_access = False
    session.add(
        Subscription(
            user_id=user_id, store="app_store", product_id="m", is_trial=trial, last_event_at=NOW,
            period_started_at=NOW - timedelta(days=1), expires_at=NOW + timedelta(days=13 if trial else 29),
        )
    )  # fmt: skip
    await session.commit()


async def test_while_the_flag_is_off_nothing_is_there(api, test_session):
    await set_feature_flag(test_session, FeatureFlags.COMPARE_WEEKS, False)
    await test_session.commit()
    assert api.post(URL, json=_ask()).status_code == 404
    assert api.get(f"{URL}/newest").status_code == 404
    api.runs.assert_not_awaited()


async def test_a_comparison_starts_once_and_opens_anywhere(api, test_session):
    assert api.get(f"{URL}/newest").json()["data"] is None
    started = _start(api)
    assert (started["status"], len(started["result"]["days"]), started["result"]["weeks"]) == ("running", 21, [])
    assert started["result"]["days"][0]["total"] is None
    # A second tap, the same page on another device, and airlines typed in another order.
    assert _start(api)["id"] == started["id"]
    assert api.get(f"{URL}/newest").json()["data"]["id"] == started["id"]
    api.runs.assert_awaited_once()
    other = api.post(URL, json=_ask(nights=8))
    assert (other.status_code, other.json()["detail"]) == (409, comparisons.ALREADY)

    await _run(test_session, started)
    test_session.expire_all()
    done = _get(api, started)
    assert (done["status"], done["result"]["done"], len(done["result"]["weeks"])) == ("done", True, 3)
    assert _start(api)["id"] == started["id"]
    api.runs.assert_awaited_once()
    assert _start(api, nights=8)["id"] != started["id"]


@pytest.mark.parametrize(
    "change",
    [
        {"nights": 2}, {"nights": 15}, {"last_day": str(FIRST + timedelta(days=60))}, {"last_day": str(FIRST - timedelta(days=1))},
        {"first_day": "2026-01-01", "last_day": "2026-01-10"}, {"destination": "SFO"}, {"adults": 3}, {"hotel": {"city": " "}},
        {"hotel": {"city": "Munich", "token": "t"}}, {"hotel": {"city": "Munich", "name": "Kama"}},
        {"hotel": {"city": "Munich", "name": "Kama", "token": "  "}},
    ],
    ids=["short", "long", "61 days", "backwards", "past", "same airport", "no bed", "no city", "nameless hotel", "hotel by name only", "blank token"],
)  # fmt: skip
async def test_what_cannot_be_searched_is_refused_before_it_is_saved(api, test_session, change):
    assert api.post(URL, json=_ask(**change)).status_code == 422
    assert await _count(test_session, WeekComparison) == 0
    api.runs.assert_not_awaited()


async def test_nobody_else_can_open_it(api, test_session):
    comparison = await _ran(api, test_session)
    _authorize_client(api, await _create_user(test_session, email="other@example.com"))
    assert api.get(f"{URL}/{comparison['id']}").status_code == 404
    assert _track(api, comparison).status_code == 404
    assert api.get(f"{URL}/newest").json()["data"] is None


async def test_a_week_becomes_one_trip_with_its_flights_and_hotel_picked(api, test_session):
    comparison = await _ran(api, test_session, flight_prefs={"include_agency_fares": True, "stops_mode": "nonstop"})
    week = comparison["result"]["weeks"][0]
    response = _track(api, comparison)
    assert response.status_code == 200, response.text
    first = response.json()["data"]
    again = _track(api, comparison, name="Another name").json()["data"]
    assert (first["created"], again["created"], again["trip_id"]) == (True, False, first["trip_id"])
    assert await _count(test_session, Trip) == 1
    api.checks.assert_awaited_once()

    trip = api.get(f"/v1/trips/{first['trip_id']}").json()["data"]["trip"]
    assert (trip["depart_date"], trip["return_date"], trip["adults"]) == (week["depart"], week["back"], 2)
    assert (trip["flight_prefs"]["include_agency_fares"], trip["flight_prefs"]["stops_mode"]) == (True, "nonstop")
    legs = (await test_session.execute(select(TripLeg).order_by(TripLeg.position))).scalars().all()
    assert [leg.picked_key for leg in legs] == week["picks"]
    assert [leg.picked_label for leg in legs] == ["UA1", "UA2"]
    hotel = (await test_session.execute(select(TripHotelPrefs))).scalar_one()
    assert (hotel.picked_hotel_key, hotel.picked_hotel_name) == (week["hotel"]["key"], week["hotel"]["name"])
    # The flight lands the next day, so the stay starts a day after the trip does.
    assert (str(hotel.check_in), str(hotel.check_out)) == (week["hotel"]["check_in"], week["hotel"]["check_out"])
    assert hotel.check_in == legs[0].depart_date + timedelta(days=1)

    assert _get(api, comparison)["trips"] == {week["depart"]: first["trip_id"]}
    assert _track(api, comparison, week=1, name="Later").json()["data"]["created"] is True
    # A trip deleted since can be made again.
    assert api.delete(f"/v1/trips/{first['trip_id']}").status_code in (200, 204)
    assert _track(api, comparison).json()["data"]["created"] is True


async def test_flights_alone_make_a_trip_without_a_hotel(api, test_session):
    comparison = await _ran(api, test_session, hotel=None)
    trip_id = _track(api, comparison).json()["data"]["trip_id"]
    trip = api.get(f"/v1/trips/{trip_id}").json()["data"]["trip"]
    assert trip["track_hotels"] is False and trip["track_flights"] is True


async def test_a_refused_trip_leaves_the_comparison_to_try_again(api, test_session):
    await _subscribe(test_session, api.user_id, trial=True)
    comparison = await _ran(api, test_session)
    made = _track(api, comparison).json()["data"]["trip_id"]
    full = _track(api, comparison, week=1, name="Second")
    assert (full.status_code, "one trip" in full.json()["detail"]) == (400, True)
    assert api.patch(f"/v1/trips/{made}/status", json={"status": "paused"}).status_code == 200
    assert full.json()["pausing_helps"] is True
    # Nobody typed the name, so a taken one is no refusal.
    second = _track(api, comparison, week=1).json()["data"]
    assert second["created"] is True
    assert api.get(f"/v1/trips/{second['trip_id']}").json()["data"]["trip"]["name"] == "Munich (2)"
    api.runs.assert_awaited_once()


@pytest.mark.parametrize("limit", ["app", "rest"])
async def test_retry_a_confirmed_week_on_mobile(api, test_engine, test_session, monkeypatch, caplog, limit):
    """The traveler has confirmed the BOS–DEN draft, exact dates and occupancy."""
    await _subscribe(test_session, api.user_id)
    comparison = await _ran(
        api,
        test_session,
        Google(lands=0),
        origin="BOS",
        destination="DEN",
        hotel={"city": "Denver", "rooms": 1},
        flight_prefs={"stops_mode": "nonstop"},
    )
    week = comparison["result"]["weeks"][1]
    token = create_access_token(data={JWTClaims.SUBJECT: str(api.user_id)})
    mobile = TestClient(api.app, headers={"Authorization": f"Bearer {token}"})

    # Use a new session per request so an uncommitted save cannot leak into the retry.
    monkeypatch.setattr(deps, "AsyncSessionLocal", async_sessionmaker(test_engine, expire_on_commit=False))
    api.app.dependency_overrides.pop(deps.get_db)  # The app fixture clears overrides at teardown.

    # The comparison already ran. Only the daily checks for the new trip no longer fit.
    with monkeypatch.context() as full:
        if limit == "app":
            full.setattr(spend.settings, "searchapi_daily_searches", 1)
        else:
            full.setattr(spend, "plan_searches_left", AsyncMock(return_value=1))
        refused = _track(api, comparison, week=1, name="Denver")
        assert refused.status_code == 400, refused.text
        assert refused.json()["type"].endswith("/trip-limit-exceeded")
        assert [r.limit for r in caplog.records if getattr(r, "event", "") == "trips.capacity_refused"] == [limit]
        api.checks.assert_not_awaited()
        assert (await test_session.execute(select(WeekComparison.trips))).scalar_one() == {}
        for model in (Trip, TripLeg, TripHotelPrefs):
            assert await _count(test_session, model) == 0
        resumed = mobile.get(f"{URL}/newest").json()["data"]
        assert resumed["id"] == comparison["id"]
        assert resumed["result"] == comparison["result"]
        assert resumed["trips"] == {}

    saved = _track(mobile, resumed, week=1, name="Denver").json()["data"]
    assert saved["created"] is True
    # Lose the mobile response and repeat the original confirmation in the browser.
    replay = _track(api, comparison, week=1, name="Denver").json()["data"]
    assert replay == {"created": False, "trip_id": saved["trip_id"]}
    test_session.expire_all()
    reopened = _get(api, comparison)
    assert reopened["trips"] == {week["depart"]: saved["trip_id"]}
    assert reopened["comparisons"]["used"] == 1
    api.runs.assert_awaited_once()
    trip = (await test_session.execute(select(Trip))).scalar_one()
    api.checks.assert_awaited_once_with(trip.id)
    assert (str(trip.id), trip.adults) == (saved["trip_id"], 2)
    legs = (await test_session.execute(select(TripLeg).order_by(TripLeg.position))).scalars().all()
    assert [(leg.origin, leg.destination, str(leg.depart_date)) for leg in legs] == [
        ("BOS", "DEN", week["depart"]),
        ("DEN", "BOS", week["back"]),
    ]
    assert [leg.picked_key for leg in legs] == week["picks"]
    hotel = (await test_session.execute(select(TripHotelPrefs))).scalar_one()
    assert (hotel.city, hotel.rooms, hotel.picked_hotel_key) == ("Denver", 1, week["hotel"]["key"])
    assert (str(hotel.check_in), str(hotel.check_out)) == (week["depart"], week["back"])


async def test_only_a_week_with_a_checked_price_can_be_tracked(api, test_session):
    started = _start(api)
    body = {"result": {"weeks": [{"depart": str(FIRST)}]}, "id": started["id"]}
    assert _track(api, body).status_code == 409
    assert await _count(test_session, Trip) == 0


async def test_one_that_finds_a_week_counts_once_and_a_failed_one_does_not(api, test_session):
    await _subscribe(test_session, api.user_id)
    google = Google()
    google.fail["flight_calendar"] = SearchApiTransientError("down")
    failed = await _ran(api, test_session, google)
    assert (failed["result"]["stopped"], _left(failed)) == ("failed", (0, 3))
    # A failed one isn't kept as the answer.
    good = await _ran(api, test_session)
    assert good["id"] != failed["id"] and _left(good) == (1, 2)
    assert _left(_start(api)) == (1, 2)
    for nights in (8, 9):
        last = await _ran(api, test_session, nights=nights)
    assert _left(last) == (3, 0)
    refused = api.post(URL, json=_ask(nights=10))
    assert refused.status_code == 429 and "all the date comparisons" in refused.json()["detail"]
    assert _start(api, nights=9)["id"] == last["id"]  # The same one again is still free.


async def test_without_the_searches_nothing_starts(api, test_session, monkeypatch):
    await _subscribe(test_session, api.user_id)
    price = spend.usd(spend.FLAT_CALL_PRICES[spend.SEARCHAPI])
    used = AsyncMock(return_value=(900 - 24) * price)
    monkeypatch.setattr(spend._allowances, "used", used)
    assert api.post(URL, json=_ask()).status_code == 429
    assert await _count(test_session, WeekComparison) == 0
    used.return_value = (900 - 25) * price
    assert _left(_start(api)) == (0, 1)


async def test_the_day_must_have_all_its_searches(api, test_session, monkeypatch):
    """25, not the 9 that are enough for a check."""
    await _subscribe(test_session, api.user_id)
    monkeypatch.setattr(spend.settings, "searchapi_daily_searches", 24)
    assert api.post(URL, json=_ask()).status_code == 429


async def test_a_plan_short_of_searches_is_not_told_it_used_its_comparisons(api, test_session, monkeypatch):
    await _subscribe(test_session, api.user_id)
    monkeypatch.setattr(spend._allowances, "used", AsyncMock(return_value=10**9))
    assert "extra price checks" in api.post(URL, json=_ask()).json()["detail"]


async def test_a_day_that_has_passed_is_neither_searched_nor_tracked(api, test_session, monkeypatch):
    class Later(date):
        @classmethod
        def today(cls):
            return FIRST + timedelta(days=30)

    comparison = await _ran(api, test_session)
    monkeypatch.setattr(routes, "date", Later)
    monkeypatch.setattr(trip_schemas, "date", Later)
    refused = _track(api, comparison)
    assert (refused.status_code, "have passed" in refused.json()["detail"]) == (422, True)
    assert "haven't passed" in api.post(URL, json=_ask(nights=8)).json()["detail"]
    assert await _count(test_session, Trip) == 0


async def test_one_that_cannot_be_started_is_closed(api, test_session):
    api.runs.side_effect = TemporalServiceError()
    assert api.post(URL, json=_ask()).status_code >= 500
    api.runs.side_effect = None
    assert _start(api)["status"] == "running"


async def test_one_cut_short_keeps_what_it_had_priced(api, test_session, caplog):
    started = _start(api)
    comparison_id = uuid.UUID(started["id"])
    steps = []

    async def keep(found):
        steps.append(found)
        await comparisons.keep(test_session, comparison_id, found)
        if found.verified:
            raise asyncio.CancelledError

    wanted, *_ = await comparisons.load_running(test_session, comparison_id)
    with pytest.raises(asyncio.CancelledError):
        await compare(wanted.week_search(), Google().source, on_change=keep)
    await comparisons.close(test_session, comparison_id)
    await comparisons.close(test_session, comparison_id)
    await comparisons.keep(test_session, comparison_id, steps[0])  # Too late: it is over.
    test_session.expire_all()
    done = _get(api, started)
    weeks = [week["status"] for week in done["result"]["weeks"]]
    assert (done["status"], done["result"]["stopped"], weeks[0]) == ("done", "failed", "verified")
    assert "checking" not in weeks
    assert await comparisons.load_running(test_session, comparison_id) is None
    [ended] = [r for r in caplog.records if getattr(r, "event", "") == "comparison.ended"]
    assert (ended.outcome, ended.levelname, ended.planned) == ("abandoned", "WARNING", 25)
    assert _track(api, done).json()["data"]["created"] is True


@pytest.mark.parametrize("age", [comparisons.LOST, comparisons.OPEN], ids=["minutes", "a day"])
async def test_one_lost_by_the_worker_makes_room_for_the_next(api, test_session, age):
    started = _start(api)
    row = await test_session.get(WeekComparison, uuid.UUID(started["id"]))
    row.created_at = datetime.now(UTC) - age - timedelta(minutes=1)
    await test_session.commit()
    if age == comparisons.LOST:
        assert _get(api, started)["status"] == "done"  # A page that waits for it isn't left waiting.
    assert _start(api, nights=8)["status"] == "running"
    await test_session.refresh(row)
    assert row.status == "done" and not row.counted


async def test_after_a_day_only_the_count_is_left(api, test_session):
    await _subscribe(test_session, api.user_id)
    comparison = await _ran(api, test_session)
    row = await test_session.get(WeekComparison, uuid.UUID(comparison["id"]))
    row.created_at = datetime.now(UTC) - comparisons.FRESH - timedelta(minutes=1)
    await test_session.commit()
    assert _get(api, comparison)["result"]["weeks"]  # Too old to answer a new request, and still open.
    assert comparisons.search_key(comparisons.ComparisonCreate.model_validate(row.search)) == row.search_key

    row.created_at = datetime.now(UTC) - comparisons.OPEN - timedelta(minutes=1)
    account_start = NOW - timedelta(days=3)
    for sub in (await test_session.execute(select(Subscription))).scalars():
        sub.period_started_at = account_start
    await test_session.commit()
    assert api.get(f"{URL}/{comparison['id']}").status_code == 404
    assert await comparisons.forget_old(test_session) == 1
    await test_session.refresh(row)
    assert (row.search, row.result, row.search_key, row.counted) == (None, None, "", True)
    assert _start(api)["comparisons"]["used"] == 1

    row.created_at = datetime.now(UTC) - comparisons.COUNTED - timedelta(minutes=1)
    await test_session.commit()
    await comparisons.forget_old(test_session)
    assert await _count(test_session, WeekComparison) == 1


async def test_equal_requests_have_one_key_and_any_difference_another():
    def key(**more) -> str:
        return comparisons.search_key(comparisons.ComparisonCreate.model_validate(_ask(**more)))

    assert key(flight_prefs={"airlines": ["UA", "LH"]}) == key(flight_prefs={"airlines": ["LH", "UA"]})
    others = [
        key(), key(adults=1), key(nights=8), key(hotel=None), key(hotel={"city": "Munich", "rooms": 2}),
        key(hotel={"city": "Munich", "token": "t", "name": "Kama"}), key(hotel={"city": "Munich", "min_stars": 4}),
        key(flight_prefs={"cabin": "business"}), key(flight_prefs={"stops_mode": "nonstop"}),
        key(flight_prefs={"include_basic_fares": True}), key(flight_prefs={"include_agency_fares": True}),
    ]  # fmt: skip
    assert len(set(others)) == len(others)


def test_money_is_kept_to_the_cent():
    found = comparisons.Comparison(days=[comparisons.Day(depart=FIRST, back=FIRST, total=Decimal("1820.10"))])
    assert comparisons.Comparison.model_validate(found.model_dump(mode="json")).days[0].total == Decimal("1820.10")
