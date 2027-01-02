"""What a comparison costs before it starts, and a tracked trip as the start of one."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from app.core import spend
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.models.week_comparison import WeekComparison
from app.services import comparisons, nearby_dates
from app.services.hotel_identity import property_key, property_token
from app.services.trip_legs import flight_basis_key, load_live

from tests.routers.test_comparisons import (  # noqa: F401 - the fixture
    FIRST,
    URL,
    _ask,
    _authorize_client,
    _count,
    _create_user,
    _ran,
    _run,
    _start,
    _subscribe,
    api,
)
from tests.test_models import set_test_timestamps

HOTEL = property_key("ChkIqtPN1ZzA0v9kGgwvZy8xdGZjbDQ3NhAB")


def _cost(api, **more) -> dict:  # noqa: F811
    response = api.post(f"{URL}/cost", json=_ask(**more))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def test_the_cost_is_known_before_anything_starts(api, test_session):  # noqa: F811
    await _subscribe(test_session, api.user_id)
    cost = _cost(api)
    assert (cost["days"], cost["repeat"], cost["blocked"]) == (21, None, None)
    assert (cost["comparisons"]["used"], cost["comparisons"]["left"]) == (0, 3)
    assert cost["comparisons"]["resets_at"] is not None
    assert await _count(test_session, WeekComparison) == 0
    api.runs.assert_not_awaited()

    started = _start(api)
    assert _cost(api)["repeat"] == started["id"]
    assert (_cost(api, nights=8)["repeat"], _cost(api, nights=8)["blocked"]) == (None, comparisons.ALREADY)
    await _run(test_session, started)
    test_session.expire_all()
    assert (_cost(api)["repeat"], _cost(api)["comparisons"]["left"]) == (started["id"], 2)


async def test_a_used_up_plan_still_opens_what_it_has(api, test_session, monkeypatch):  # noqa: F811
    await _subscribe(test_session, api.user_id, trial=True)
    for nights in (7, 8):
        last = await _ran(api, test_session, nights=nights)
    assert "all the date comparisons" in _cost(api, nights=9)["blocked"]
    assert (_cost(api, nights=8)["repeat"], _cost(api, nights=8)["blocked"]) == (last["id"], None)
    monkeypatch.setattr(spend.settings, "searchapi_daily_searches", 1)
    assert _cost(api, nights=8)["blocked"] is None


async def test_an_account_without_a_plan_is_told_no_number(api):  # noqa: F811
    assert _cost(api)["comparisons"] == {"used": 0, "left": None, "resets_at": None}


async def test_days_that_cannot_be_searched_have_no_cost(api):  # noqa: F811
    assert api.post(f"{URL}/cost", json=_ask(last_day=str(FIRST + timedelta(days=60)))).status_code == 422


async def _trip(session, user_id, *, days=8, depart=FIRST, flights=None, **hotel) -> Trip:
    trip = Trip(
        user_id=user_id, name=f"Munich {days}", origin_airport="SFO", destination_code="MUC",
        depart_date=depart, return_date=depart + timedelta(days=days), adults=2, track_hotels=hotel.pop("track", True),
    )  # fmt: skip
    set_test_timestamps(trip)
    session.add(trip)
    await session.flush()
    session.add(TripFlightPrefs(trip_id=trip.id, **(flights or {})))
    if trip.track_hotels:
        session.add(TripHotelPrefs(trip_id=trip.id, **{"city": "Munich", **hotel}))
    await session.commit()
    return trip


def _nearby(api, trip):  # noqa: F811
    return api.get(f"{URL}/nearby/{trip.id}")


async def test_a_trip_brings_its_whole_search(api, test_session):  # noqa: F811
    trip = await _trip(
        test_session, api.user_id, flights={"cabin": "business", "stops_mode": "nonstop", "include_agency_fares": True},
        picked_hotel_key=HOTEL, picked_hotel_name="Hotel Bayerischer Hof", min_star_rating=4,
    )  # fmt: skip
    start = _nearby(api, trip).json()["data"]
    search = start["search"]
    assert (start["depart"], start["back"], start["tracked"]) == (str(FIRST), str(FIRST + timedelta(days=8)), None)
    assert (search["first_day"], search["last_day"], search["nights"]) == (
        str(FIRST - timedelta(days=7)), str(FIRST + timedelta(days=7)), 8,
    )  # fmt: skip
    assert (search["origin"], search["destination"], search["adults"]) == ("SFO", "MUC", 2)
    prefs = search["flight_prefs"]
    assert (prefs["cabin"], prefs["stops_mode"], prefs["include_agency_fares"]) == ("business", "nonstop", True)
    hotel = search["hotel"]
    assert (hotel["token"], hotel["name"], hotel["min_stars"]) == (property_token(HOTEL), "Hotel Bayerischer Hof", 4)
    # It can be sent as it came.
    assert api.post(URL, json=search).status_code == 202


@pytest.mark.parametrize(
    ("hotel", "nights"),
    [
        ({}, 8),
        ({"check_in": FIRST + timedelta(days=1)}, 7),
        ({"picked_hotel_key": "h1:hof", "picked_hotel_name": "Hof"}, None),
        ({"preferred_room_types": ["King"]}, None),
        ({"adults_per_room": 1}, None),
        ({"track": False}, 0),
    ],
    ids=["whole trip", "a day later", "hotel known by name only", "a kind of room", "too few beds", "flights only"],
)
async def test_the_tracked_price_says_what_it_covers(api, test_session, monkeypatch, hotel, nights):  # noqa: F811
    trip = await _trip(test_session, api.user_id, **hotel)
    sides = [nearby_dates.ReceiptSide(kind="flight", state="tracked", amount=Decimal(1820))]
    if trip.track_hotels:
        sides.append(nearby_dates.ReceiptSide(kind="hotel", state="tracked", amount=Decimal(1850)))

    async def priced(_, shown):
        return {shown[0][0].id: sides}

    monkeypatch.setattr(nearby_dates, "trip_sides", priced)
    assert _nearby(api, trip).json()["data"]["tracked"] is None  # Never checked.
    test_session.add(PriceSnapshot(trip_id=trip.id, raw_data={}))
    await test_session.commit()
    tracked = _nearby(api, trip).json()["data"]["tracked"]
    assert (Decimal(tracked["total"]), tracked["nights"]) == (3670 if trip.track_hotels else 1820, nights)


async def test_a_check_gives_the_tracked_price(api, test_session):  # noqa: F811
    trip = await _trip(test_session, api.user_id, track=False)
    _nearby(api, trip)  # The trip's legs are made on its first read.
    basis = flight_basis_key((await load_live(test_session, [trip.id]))[trip.id])
    price = Decimal("1820.50")
    snapshot = PriceSnapshot(
        trip_id=trip.id, flight_price=price, total_price=price, raw_data={}, flight_basis_key=basis
    )
    test_session.add(snapshot)
    await test_session.commit()
    start = _nearby(api, trip).json()["data"]
    assert start["search"]["hotel"] is None
    assert (Decimal(start["tracked"]["total"]), start["tracked"]["nights"]) == (Decimal("1820.50"), 0)
    checked = datetime.fromisoformat(start["tracked"]["checked_at"])
    assert checked.tzinfo is not None and datetime.now(UTC) - checked < timedelta(minutes=1)


async def test_the_window_stays_inside_what_can_be_searched(api, test_session):  # noqa: F811
    soon = date.today() + timedelta(days=2)
    search = _nearby(api, await _trip(test_session, api.user_id, depart=soon)).json()["data"]["search"]
    assert search["first_day"] >= str(date.today())
    assert search["last_day"] == str(soon + timedelta(days=7))


@pytest.mark.parametrize(
    ("trip", "why"),
    [
        ({"days": 2}, "3 to 14 nights"),
        ({"days": 15}, "3 to 14 nights"),
        ({"depart": date.today() - timedelta(days=3)}, "any more"),
        ({"depart": date.today() + timedelta(days=345)}, "don't reach"),
    ],
    ids=["short", "long", "left", "far"],
)
async def test_dates_outside_a_comparison_are_refused(api, test_session, trip, why):  # noqa: F811
    refused = _nearby(api, await _trip(test_session, api.user_id, **trip))
    assert (refused.status_code, why in refused.json()["detail"]) == (422, True)


async def test_a_paused_trip_has_no_price_to_compare_with(api, test_session):  # noqa: F811
    trip = await _trip(test_session, api.user_id)
    trip.status = "paused"
    await test_session.commit()
    refused = _nearby(api, trip)
    assert (refused.status_code, "Resume it" in refused.json()["detail"]) == (409, True)


async def test_only_an_unbooked_round_trip_of_ones_own(api, test_session):  # noqa: F811
    one_way = await _trip(test_session, api.user_id)
    one_way.return_date, one_way.is_round_trip = None, False
    bought = await _trip(test_session, api.user_id, days=7)
    test_session.add(TripPurchase(trip_id=bought.id, kind="flight", price=Decimal(1), label="UA1", purchased_on=date.today()))
    await test_session.commit()
    for trip in (one_way, bought):
        assert _nearby(api, trip).status_code == 422
    _authorize_client(api, await _create_user(test_session, email="other@example.com"))
    assert _nearby(api, bought).status_code == 404
