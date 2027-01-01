"""The Book step: who sells a trip now, and the page that leads to a seller."""

import json
import re
import uuid
from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from app.clients.searchapi import (
    BookingLink,
    HotelSeller,
    SearchApiTransientError,
    SellerFare,
    SellerList,
)
from app.core.errors import FeatureDisabled
from app.models.trip_leg import TripTicket
from app.services import booking
from app.services.fare_rules import FareRule, fare_options
from app.services.trip_legs import stay_dates
from redis.exceptions import RedisError

from tests.routers.test_excluded_offers import RITZ, _exclusion, _snapshot, _trip
from tests.routers.test_excluded_offers import api as api
from tests.routers.test_hotel_pick import KAMA, _prefs
from tests.routers.test_hotel_pick import _pick as _pick_hotel
from tests.routers.test_trip_detail_legs import _shape
from tests.routers.test_trip_detail_searchapi import B, _check
from tests.routers.test_trip_legs import _pick
from tests.routers.test_trip_legs import _trip as _legs_trip
from tests.test_snapshot_prices import _stay_hotel

GOOGLE = BookingLink("https://www.google.com/travel/clk/f", "u=EgA%3D&x=%22%3E%3Cb%3E")
SEATED = SellerFare(
    "ANA",
    Decimal(1410),
    "Value",
    ("Free seat selection", "Carry-on bag included"),
    bags=("1 free carry-on",),
    link=GOOGLE,
)
BASIC = SellerFare("ANA", Decimal(1200), "Basic", ("No seat selection",), link=GOOGLE)
AGENCY = SellerFare("Cheapo", Decimal(1100))


@pytest.fixture
def store(monkeypatch):
    """Redis as a dict."""
    saved: dict[str, str] = {}
    fake = MagicMock()
    fake.get = AsyncMock(side_effect=saved.get)

    async def put(key, value, ex, nx=False):
        if nx and key in saved:
            return None
        saved[key] = value
        return True

    fake.set = AsyncMock(side_effect=put)

    async def release(script, count, key, mine):
        assert (script, count) == (booking.RELEASE_IF_OWNER_LUA, 1)
        if saved.get(key) == mine:
            del saved[key]

    fake.eval = AsyncMock(side_effect=release)
    fake.saved = saved
    monkeypatch.setattr(booking, "redis_client", fake)
    return fake


@pytest.fixture
def fares(monkeypatch):
    """What the flights are sold at now."""
    options = fare_options(SellerList((), (BASIC, AGENCY, SEATED)), FareRule(), airline_names={"ANA"})
    asked = AsyncMock(return_value=options)
    monkeypatch.setattr(booking, "ticket_fares", asked)
    return asked


@pytest.fixture
def hotels(monkeypatch):
    asked = AsyncMock(
        return_value=[
            HotelSeller("Direct", Decimal(205), BookingLink("https://direct.example/x"), "Jun 15", 2),
            HotelSeller("Tiny", Decimal(150), BookingLink("https://tiny.example/x"), None, 1),
        ]
    )
    monkeypatch.setattr(booking.SearchApiClient, "list_hotel_sellers", asked)
    return asked


def _ask(client, trip_id, kind="flight"):
    return client.post(f"/v1/trips/{trip_id}/booking-options", json={"kind": kind})


async def test_fares_for_the_flights_shown_tracked_one_first(api, test_session, store, fares):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    body = _ask(api, trip["id"]).json()["data"]
    [ticket] = body["tickets"]
    assert (ticket["title"], ticket["detail"], ticket["last_price"]) == ("SFO → HNL → SFO", "NH7 + UA838", "1400.00")
    assert body["travelers"] == trip["adults"] and ticket["problem"] is None
    assert [(o["seller"], o["price"], o["tracked"], o["fits"]) for o in ticket["options"]] == [
        ("ANA", "1410", True, True),
        ("Cheapo", "1100", False, False),
        ("ANA", "1200", False, False),
    ]
    assert ticket["options"][0]["includes"] == ["Free seat selection", "1 free carry-on"]
    assert ticket["options"][1]["includes"] == ["Doesn't say if you can choose seats"]
    assert ticket["options"][1]["link"] is None
    _, query, keys, rule = fares.await_args.args
    assert (query.kind, query.adults, query.exclude_basic, rule) == ("round_trip", trip["adults"], True, FareRule())
    assert keys[0] == B

    # Asked again within ten minutes: no new search, unless what is shown changed.
    assert _ask(api, trip["id"]).json()["data"] == body and fares.await_count == 1
    assert _pick(api, trip, 0, keys[0].replace("NH7", "UA837")).status_code == 200
    _ask(api, trip["id"])
    assert fares.await_count == 2


async def test_flights_no_longer_sold_say_so(api, test_session, store, fares):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    for found, problem in ((None, booking.NOT_SOLD), ([], booking.NO_SELLERS)):
        fares.return_value = found
        store.saved.clear()
        [ticket] = _ask(api, trip["id"]).json()["data"]["tickets"]
        assert (ticket["options"], ticket["problem"]) == ([], problem)
    assert fares.await_count == 2


async def test_when_searchapi_or_redis_is_down_there_is_no_price(api, test_session, store, fares):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    store.set.side_effect = RedisError("down")
    store.get.side_effect = RedisError("down")
    assert _ask(api, trip["id"]).status_code == 503
    store.get = AsyncMock(return_value=None)
    store.set = AsyncMock(return_value=True)
    fares.side_effect = SearchApiTransientError("down")
    response = _ask(api, trip["id"])
    assert response.status_code == 502 and response.json()["type"].endswith("sellers-unavailable")


async def test_a_user_out_of_searches_is_refused_before_one_is_sent(api, test_session, store, fares, monkeypatch):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    monkeypatch.setattr(
        "app.routers.booking.guards.require_manual_refresh", AsyncMock(side_effect=FeatureDisabled("off"))
    )
    refused = _ask(api, trip["id"])
    assert refused.status_code == 503 and "sellers" in refused.json()["detail"]
    fares.assert_not_awaited()


async def test_nothing_to_book_before_the_first_price(api, test_session, store, fares, hotels):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    assert _ask(api, trip["id"]).status_code == 409
    assert _ask(api, trip["id"], "hotel").status_code == 409
    fares.assert_not_awaited()
    hotels.assert_not_awaited()
    assert _ask(api, uuid.uuid4()).status_code == 404


async def test_a_bought_side_cannot_be_booked_again(api, test_session, store, fares):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    bought = api.post(
        f"/v1/trips/{trip['id']}/purchases",
        json={"kind": "flight", "price": "1410", "purchased_on": str(date.today()), "label": "ANA"},
    )
    assert bought.status_code in (200, 201), bought.text
    assert _ask(api, trip["id"]).status_code == 409


async def test_the_hotel_tracked_or_picked_with_too_small_a_price_last(api, test_session, store, hotels):
    trip_id = await _trip(api, test_session, "book-hotel@example.com")
    await _snapshot(test_session, trip_id, age=timedelta(0))
    body = _ask(api, trip_id, "hotel").json()["data"]
    [ticket] = body["tickets"]
    assert ticket["title"] == "Ritz" and Decimal(ticket["last_price"]) == 200
    assert re.search(r"to .+, \d+ nights?", ticket["detail"])
    assert [(o["seller"], o["tracked"], o["fits"]) for o in ticket["options"]] == [
        ("Direct", True, True),
        ("Tiny", False, False),
    ]
    assert ticket["options"][0]["includes"] == ["Free cancellation until Jun 15"]
    assert ticket["options"][0]["free_cancellation_until"] == "Jun 15"
    assert ticket["options"][1]["includes"] == ["Price is for 1 guest, not 2"]
    assert _pick_hotel(api, trip_id, KAMA).status_code == 200
    assert _ask(api, trip_id, "hotel").json()["data"]["tickets"][0]["title"] == "Kama"


async def test_a_hotel_with_no_sellers_and_one_not_listed(api, test_session, store, hotels):
    trip_id = await _trip(api, test_session, "book-hotel-none@example.com")
    await _snapshot(test_session, trip_id)
    hotels.return_value = []
    [ticket] = _ask(api, trip_id, "hotel").json()["data"]["tickets"]
    assert (ticket["options"], ticket["problem"]) == ([], booking.NO_SELLERS)
    _pick_hotel(api, trip_id, KAMA)
    await _snapshot(test_session, trip_id, age=timedelta(seconds=-5), hotels=[_stay_hotel("Ritz", 200)])
    assert _ask(api, trip_id, "hotel").status_code == 409


async def test_development_uses_made_up_sellers(api, test_session, store, monkeypatch):
    monkeypatch.setattr(booking.settings, "mock_prices", True)
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    [ticket] = _ask(api, trip["id"]).json()["data"]["tickets"]
    assert ticket["options"][0]["price"] == "1400.00" and ticket["options"][0]["tracked"]
    trip_id = await _trip(api, test_session, "book-mock@example.com")
    await _snapshot(test_session, trip_id)
    assert len(_ask(api, trip_id, "hotel").json()["data"]["tickets"][0]["options"]) == 3


def test_a_link_opens_the_seller_through_googles_form(client, store):
    store.saved["booking:link:abc"] = json.dumps({"url": GOOGLE.url, "form": GOOGLE.form})
    page = client.get("/v1/book/abc")
    assert page.status_code == 200
    assert 'name="u" value="EgA="' in page.text and 'value="&quot;&gt;&lt;b&gt;"' in page.text
    policy = page.headers["content-security-policy"]
    nonce = re.search(r"script-src 'nonce-([^']+)'", policy)
    assert nonce and f'<script nonce="{nonce[1]}">' in page.text
    assert "form-action https:;" in policy and page.headers["cache-control"] == "no-store"


def test_a_plain_link_redirects_and_an_old_one_says_so(client, store):
    store.saved["booking:link:abc"] = json.dumps({"url": "https://hotel.example/x", "form": None})
    sent = client.get("/v1/book/abc", follow_redirects=False)
    assert (sent.status_code, sent.headers["location"]) == (302, "https://hotel.example/x")
    gone = client.get("/v1/book/other")
    assert gone.status_code == 404 and "expired" in gone.text
    store.get.side_effect = RedisError("down")
    down = client.get("/v1/book/abc")
    assert down.status_code == 503 and "expired" not in down.text


def test_an_open_jaw_names_both_parts():
    legs = [MagicMock(origin=a, destination=b) for a, b in (("SFO", "MUC"), ("VIE", "BOS"), ("BOS", "SFO"))]
    assert booking._route(legs) == "SFO → MUC, VIE → BOS → SFO"
    assert booking._stay_text(date(2027, 6, 30), date(2027, 7, 1)) == "Jun 30 to Jul 1, 1 night"
    assert stay_dates(MagicMock(depart_date=1, return_date=2), None) == (1, 2)


async def test_a_second_tap_waits_for_the_first_ones_answer(api, test_session, store, fares, monkeypatch):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    body = _ask(api, trip["id"]).json()["data"]
    [(key, answer)] = [(k, v) for k, v in store.saved.items() if k.startswith("booking:options:")]
    monkeypatch.setattr(booking, "WAIT_STEP_SECONDS", 0)
    monkeypatch.setattr(booking, "WAIT_STEPS", 3)
    store.saved.pop(key)
    store.saved[f"{key}:lock"] = "1"
    assert _ask(api, trip["id"]).status_code == 502
    reads = iter([None, None, answer])
    store.get.side_effect = lambda _: next(reads)
    assert _ask(api, trip["id"]).json()["data"] == body
    assert fares.await_count == 1


async def test_a_lock_that_cannot_be_released_expires(api, test_session, store, fares):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    store.eval.side_effect = RedisError("down")
    assert _ask(api, trip["id"]).status_code == 200


async def test_a_slow_lookup_leaves_the_next_ones_lock(api, test_session, store, fares):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    found = fares.return_value

    async def slow(*args, **kwargs):
        [lock] = [key for key in store.saved if key.endswith(":lock")]
        store.saved[lock] = "another request"
        return found

    fares.side_effect = slow
    assert _ask(api, trip["id"]).status_code == 200
    assert "another request" in store.saved.values()


async def test_another_users_trip_is_not_found(api, test_session, store, fares):
    theirs = await _trip(api, test_session, "book-owner@example.com")
    await _trip(api, test_session, "book-other@example.com")
    assert _ask(api, theirs).status_code == 404


async def test_removing_the_hotel_shown_asks_about_the_next_one(api, test_session, store, hotels):
    trip_id = await _trip(api, test_session, "book-removed@example.com")
    await _snapshot(test_session, trip_id)
    assert _ask(api, trip_id, "hotel").json()["data"]["tickets"][0]["title"] == "Ritz"
    await _exclusion(test_session, trip_id, "hotel", RITZ)
    assert _ask(api, trip_id, "hotel").json()["data"]["tickets"][0]["title"] == "Kama"


async def test_two_rooms_cost_twice_and_a_kind_of_room_is_not_compared(api, test_session, store, hotels):
    trip_id = await _trip(api, test_session, "book-rooms@example.com")
    await _snapshot(test_session, trip_id)
    prefs = await _prefs(test_session, trip_id)
    prefs.rooms = 2
    await test_session.commit()
    body = _ask(api, trip_id, "hotel").json()["data"]
    [ticket] = body["tickets"]
    assert (body["travelers"], ticket["detail"].endswith(", 2 rooms"), ticket["note"]) == (4, True, None)
    assert (ticket["options"][0]["price"], ticket["options"][0]["tracked"]) == ("410", True)
    assert ticket["options"][0]["includes"][0] == "2 rooms at $205 each. The link opens with 1 room."
    prefs = await _prefs(test_session, trip_id)
    prefs.preferred_views = ["ocean"]
    await test_session.commit()
    hotels.return_value = [HotelSeller("Direct", Decimal("205.50"), None, None, 2)]
    [ticket] = _ask(api, trip_id, "hotel").json()["data"]["tickets"]
    assert (ticket["last_price"], ticket["note"]) == (None, booking.ANY_ROOM)
    assert not any(option["tracked"] for option in ticket["options"])
    assert ticket["options"][0]["includes"][0].startswith("2 rooms at $205.50 each")
    store.saved.clear()
    hotels.return_value = []
    [ticket] = _ask(api, trip_id, "hotel").json()["data"]["tickets"]
    assert (ticket["note"], ticket["problem"]) == (None, booking.NO_SELLERS)


async def test_flights_on_two_tickets_are_asked_for_one_by_one(api, test_session, store, fares):
    trip = await _legs_trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip)
    shape = await _shape(test_session, trip)
    second = TripTicket(trip_id=uuid.UUID(trip["id"]), position=1, kind="one_way")
    shape.tickets[0].kind = "one_way"
    test_session.add(second)
    await test_session.flush()
    shape.legs[1].ticket_id = second.id
    await test_session.commit()
    tickets = _ask(api, trip["id"]).json()["data"]["tickets"]
    assert [ticket["title"] for ticket in tickets] == ["SFO → HNL", "HNL → SFO"]
    store.saved.clear()
    fares.side_effect = [SearchApiTransientError("down"), fares.return_value]
    assert _ask(api, trip["id"]).status_code == 502
