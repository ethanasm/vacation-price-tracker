"""What a trip asks hotels for, and which checks answered it (``services/hotel_search``)."""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripHotelPrefs
from app.services.excluded_offers import EMPTY_EXCLUSIONS, BoughtSide, Exclusions
from app.services.hotel_search import (
    answers_hotel_search,
    asked_other_hotels,
    awaits_hotel_check,
    current_prices,
    hotel_check_state,
    hotel_prefs_by_trip,
    hotel_search_key,
)


def _trip(**changes) -> Trip:
    fields = {
        "id": uuid.uuid4(),
        "user_id": uuid.uuid4(),
        "name": "San Diego",
        "origin_airport": "SFO",
        "destination_code": "SAN",
        "depart_date": date(2027, 7, 6),
        "return_date": date(2027, 7, 13),
        "is_round_trip": True,
        "track_flights": True,
        "track_hotels": True,
    }
    return Trip(**{**fields, **changes})


def _prefs(**changes) -> TripHotelPrefs:
    return TripHotelPrefs(**{"trip_id": uuid.uuid4(), "city": "San Diego", "rooms": 1, "adults_per_room": 1, **changes})


def _check(hotels: dict, hotel: str | None = "205") -> PriceSnapshot:
    price = Decimal(hotel) if hotel else None
    return PriceSnapshot(
        trip_id=uuid.uuid4(),
        flight_price=Decimal(615),
        hotel_price=price,
        total_price=Decimal(615) + (price or 0),
        raw_data={"flights": {}, "hotels": hotels},
    )


@pytest.mark.parametrize(
    "change",
    [
        {"check_in": date(2027, 7, 10)},
        {"check_out": date(2027, 7, 12)},
        {"city": "La Jolla"},
        {"rooms": 2},
        {"adults_per_room": 2},
        {"min_star_rating": 4},
        {"preferred_room_types": ["King"]},
        {"preferred_views": ["Ocean"]},
    ],
)
def test_every_hotel_setting_asks_another_question(change):
    trip = _trip()
    asked = {"provider": "searchapi", "search": hotel_search_key(trip, _prefs())}
    assert answers_hotel_search({"hotels": asked}, trip, _prefs())
    assert not answers_hotel_search({"hotels": asked}, trip, _prefs(**change))


def test_the_same_question_written_another_way_is_the_same():
    trip = _trip()
    one = _prefs(preferred_views=["Ocean", "City"], preferred_room_types=["King", "Suite"])
    other = _prefs(
        city=" san diego ",
        preferred_views=["city", "ocean"],
        preferred_room_types=["Suite", "King"],
        check_in=trip.depart_date,
        check_out=trip.return_date,
        picked_hotel_key="h1:kama",
    )
    assert hotel_search_key(trip, one) == hotel_search_key(trip, other)
    assert hotel_search_key(trip, None) is None


def test_a_check_with_no_saved_question_is_judged_by_its_nights():
    trip = _trip()
    nights = {"check_in": "2027-07-06", "check_out": "2027-07-13"}
    assert answers_hotel_search({"hotels": nights}, trip, _prefs(rooms=3))
    assert not answers_hotel_search({"hotels": nights}, trip, _prefs(check_in=date(2027, 7, 9)))
    # No nights recorded either: it was priced for the flight dates.
    assert answers_hotel_search({"hotels": {}}, trip, _prefs())
    assert not answers_hotel_search({"hotels": {}}, trip, _prefs(check_in=date(2027, 7, 9)))
    # A one-way trip whose hotel has dates of its own.
    one_way = _trip(return_date=None, is_round_trip=False)
    stay = _prefs(check_in=date(2027, 7, 6), check_out=date(2027, 7, 7))
    assert answers_hotel_search({"hotels": {"check_in": "2027-07-06", "check_out": "2027-07-07"}}, one_way, stay)
    assert not answers_hotel_search({"hotels": nights}, one_way, stay)


def test_a_check_with_hotels_off_answers_nothing_once_they_are_on():
    trip = _trip()
    skipped = {"hotels": {"status": "skipped"}}
    assert not answers_hotel_search(skipped, trip, _prefs())
    assert answers_hotel_search(skipped, trip, None)  # Nothing to ask with.
    assert answers_hotel_search(skipped, _trip(return_date=None), _prefs())  # No checkout: never priced.


def test_current_prices_hide_a_price_for_another_question():
    trip, prefs = _trip(), _prefs()
    check = _check({"search": hotel_search_key(trip, prefs)})
    assert current_prices(trip, check, EMPTY_EXCLUSIONS, prefs) == (Decimal(615), Decimal(205), Decimal(820))
    edited = _prefs(city="La Jolla")
    assert awaits_hotel_check(trip, check, EMPTY_EXCLUSIONS, edited)
    assert current_prices(trip, check, EMPTY_EXCLUSIONS, edited) == (Decimal(615), None, None)
    assert current_prices(trip, None, EMPTY_EXCLUSIONS, prefs) == (None, None, None)


def test_the_flights_alone_are_no_total_for_a_trip_that_tracks_a_hotel():
    trip, prefs = _trip(), _prefs()
    found_none = _check({"search": hotel_search_key(trip, prefs)}, hotel=None)
    assert not awaits_hotel_check(trip, found_none, EMPTY_EXCLUSIONS, prefs)
    assert current_prices(trip, found_none, EMPTY_EXCLUSIONS, prefs) == (Decimal(615), None, None)
    off = _trip(track_hotels=False)
    assert current_prices(off, found_none, EMPTY_EXCLUSIONS, prefs) == (Decimal(615), None, Decimal(615))


def test_the_hotel_alone_is_no_total_for_a_trip_that_tracks_flights():
    trip, prefs = _trip(), _prefs()
    check = _check({"search": hotel_search_key(trip, prefs)})
    check.flight_price, check.total_price = None, Decimal(205)
    assert current_prices(trip, check, EMPTY_EXCLUSIONS, prefs) == (None, Decimal(205), None)
    off = _trip(track_flights=False)
    assert current_prices(off, check, EMPTY_EXCLUSIONS, prefs) == (None, Decimal(205), Decimal(205))
    bought = BoughtSide(
        id=uuid.uuid4(),
        kind="flight",
        price=Decimal(600),
        purchased_on=date(2027, 1, 2),
        label="Flights",
        offer_key=None,
        created_at=datetime(2027, 1, 2, tzinfo=UTC),
    )
    assert current_prices(trip, check, Exclusions(bought=(bought,)), prefs) == (None, Decimal(205), Decimal(205))


async def test_no_trips_reads_no_settings():
    assert await hotel_prefs_by_trip(None, []) == {}  # type: ignore[arg-type]


def test_a_one_way_trip_with_no_check_out_keeps_its_flight_total():
    """No check can ever price that hotel, so its absence hides nothing."""
    trip = _trip(return_date=None, is_round_trip=False)
    check = _check({"status": "skipped"}, hotel=None)
    assert not awaits_hotel_check(trip, check, EMPTY_EXCLUSIONS, _prefs())
    assert current_prices(trip, check, EMPTY_EXCLUSIONS, _prefs()) == (Decimal(615), None, Decimal(615))


def test_a_failed_or_skipped_check_is_a_gap_not_another_question():
    trip, prefs = _trip(), _prefs()
    failed = {"hotels": {"status": "error"}}
    assert answers_hotel_search(failed, trip, prefs) and not asked_other_hotels(failed, trip, prefs)
    assert not asked_other_hotels({"hotels": {"status": "skipped"}}, trip, prefs)
    asked = {"hotels": {"status": "error", "search": hotel_search_key(trip, prefs)}}
    assert asked_other_hotels(asked, trip, _prefs(city="La Jolla"))


@pytest.mark.parametrize(
    ("minutes", "running", "state"),
    [
        (1, True, "checking"),
        (1, None, "checking"),
        (1, False, "waiting"),
        (11, True, "waiting"),
        (11, None, "waiting"),
    ],
)
def test_an_edit_reads_as_checking_for_ten_minutes_at_most(minutes, running, state):
    now = datetime(2027, 1, 1, tzinfo=UTC)
    assert hotel_check_state(_trip(updated_at=now - timedelta(minutes=minutes)), running, now) == state
