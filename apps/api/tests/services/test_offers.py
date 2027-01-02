"""Tests for shared snapshot offer parsing, stable keys and labels."""

import copy
from decimal import Decimal

import pytest
from app.schemas.trip import FlightItinerary, FlightOffer, FlightSegment, HotelOffer
from app.services import offers as offers_module
from app.services.offers import (
    flight_offer_key,
    flight_offer_label,
    hotel_offer_key,
    hotel_offer_label,
    parse_snapshot_offers,
)


def _seg(number, departure_time=None):
    return FlightSegment(flight_number=number, departure_time=departure_time)


def _leg(direction, *segments):
    return FlightItinerary(direction=direction, segments=list(segments))


def _offer(*itineraries, round_trip_total=False):
    return FlightOffer(
        id="0",
        price=Decimal("100"),
        itineraries=list(itineraries),
        round_trip_total=round_trip_total,
    )


def _outbound():
    return _leg(
        "outbound",
        _seg("UA670", "2026-08-22T07:00:00"),
        _seg("UA1234", "2026-08-22T12:30:00"),
    )


def _return():
    return _leg("return", _seg("UA555", "2026-08-29T10:00:00"))


def _skiplagged_item(**overrides):
    item = {
        "id": "SFO-HNL-2026-08-22-2026-08-29-trip=UA670-UA1234,UA555",
        "price": 412,
        "airlines": "United Airlines",
        "carrier_code": "UA",
        "departure_airport": "SFO",
        "arrival_airport": "HNL",
        "departure_time": "2026-08-22T07:00:00",
        "arrival_time": "2026-08-22T17:10:00",
        "duration_minutes": 670,
        "stops": 1,
        "returnFlight": {
            "departure": {"airport": "HNL", "dateTime": "2026-08-29T10:00:00"},
            "arrival": {"airport": "SFO", "dateTime": "2026-08-29T18:20:00"},
            "duration_minutes": 320,
        },
    }
    item.update(overrides)
    return item


def _kiwi_item():
    return {
        "provider": "kiwi",
        "id": "0f9c218f_0|0f9c218f_1",
        "price": 412,
        "outbound": {
            "from": "SFO",
            "to": "HNL",
            "departureTime": "2026-08-22T07:00:00",
            "arrivalTime": "2026-08-22T17:10:00",
            "durationSeconds": 40200,
            "stops": 1,
            "segments": [
                {
                    "from": "SFO",
                    "to": "DEN",
                    "departureTime": "2026-08-22T07:00:00",
                    "arrivalTime": "2026-08-22T10:30:00",
                    "carrier": "UA",
                    "flightNumber": "670",  # bare number: normalized to UA670
                },
                {
                    "from": "DEN",
                    "to": "HNL",
                    "departureTime": "2026-08-22T12:30:00",
                    "arrivalTime": "2026-08-22T17:10:00",
                    "carrier": "UA",
                    "flightNumber": "UA1234",
                },
            ],
        },
        "inbound": {
            "from": "HNL",
            "to": "SFO",
            "departureTime": "2026-08-29T10:00:00",
            "arrivalTime": "2026-08-29T18:20:00",
            "durationSeconds": 19200,
            "stops": 0,
            "segments": [
                {
                    "from": "HNL",
                    "to": "SFO",
                    "departureTime": "2026-08-29T10:00:00",
                    "arrivalTime": "2026-08-29T18:20:00",
                    "carrier": "UA",
                    "flightNumber": "UA555",
                }
            ],
        },
    }


def _fast_flights_item(**overrides):
    item = {
        "provider": "fast_flights",
        "id": None,
        "price": 187,
        "round_trip_total": True,
        "segments": [
            {
                "from": "SFO",
                "to": "HNL",
                "departureTime": "2026-08-22T07:00:00",
                "arrivalTime": "2026-08-22T12:00:00",
                "carrier": "UA",
                "flightNumber": "670",
            }
        ],
    }
    item.update(overrides)
    return item


# ---------------------------------------------------------------------------
# flight_offer_key
# ---------------------------------------------------------------------------


def test_flight_key_round_trip_kiwi():
    offer = _offer(_outbound(), _return())
    assert flight_offer_key(offer) == "f1:2026-08-22:UA670,UA1234|2026-08-29:UA555"


def test_flight_key_one_way():
    offer = _offer(_leg("outbound", _seg("UA670", "2026-08-22T07:00:00")))
    assert flight_offer_key(offer) == "f1:2026-08-22:UA670"


def test_flight_key_fast_flights_round_trip_ignores_return():
    outbound = _leg("outbound", _seg("UA670", "2026-08-22T07:00:00"))
    with_return = _offer(outbound, _return(), round_trip_total=True)
    other_return = _offer(
        outbound,
        _leg("return", _seg("UA999", "2026-08-30T06:00:00")),
        round_trip_total=True,
    )
    assert flight_offer_key(with_return) == "f1:2026-08-22:UA670|rt"
    assert flight_offer_key(other_return) == "f1:2026-08-22:UA670|rt"


def test_flight_key_fast_flights_round_trip_parsed():
    flights, _ = parse_snapshot_offers({"flights": {"data": [_fast_flights_item()]}})
    assert [f.stable_key for f in flights] == ["f1:2026-08-22:UA670|rt"]


def test_flight_key_skiplagged_matches_kiwi():
    raw = {"flights": {"data": [_skiplagged_item(), _kiwi_item()]}}
    flights, _ = parse_snapshot_offers(raw)
    assert len(flights) == 2
    expected = "f1:2026-08-22:UA670,UA1234|2026-08-29:UA555"
    assert flights[0].stable_key == expected
    assert flights[1].stable_key == expected


def test_flight_key_none_without_flight_number():
    missing_return_number = _offer(
        _outbound(), _leg("return", _seg(None, "2026-08-29T10:00:00"))
    )
    blank_number = _offer(_leg("outbound", _seg("  ", "2026-08-22T07:00:00")))
    assert flight_offer_key(missing_return_number) is None
    assert flight_offer_key(blank_number) is None

    # A provider offer with no flight number never falls back to its id
    # (fast-flights / Kiwi ids fall back to the row index, not an identity).
    no_number = _fast_flights_item(
        segments=[{"carrier": "UA", "departureTime": "2026-08-22T07:00:00"}]
    )
    flights, _ = parse_snapshot_offers({"flights": {"data": [no_number]}})
    assert len(flights) == 1
    assert flights[0].stable_key is None


def test_flight_key_none_when_return_has_no_time():
    item = _skiplagged_item()
    del item["returnFlight"]
    flights, _ = parse_snapshot_offers({"flights": {"data": [item]}})
    assert len(flights) == 1
    assert flights[0].stable_key is None


def test_flight_key_none_without_usable_legs():
    assert flight_offer_key(_offer()) is None
    assert flight_offer_key(_offer(_leg("outbound"))) is None
    assert flight_offer_key(_offer(_return())) is None
    no_date = _offer(_leg("outbound", _seg("UA670", None)))
    bad_date = _offer(_leg("outbound", _seg("UA670", "soon")))
    assert flight_offer_key(no_date) is None
    assert flight_offer_key(bad_date) is None


def test_flight_key_normalizes_designators():
    offer = _offer(_leg("outbound", _seg("ua 670", "2026-08-22T07:00:00")))
    assert flight_offer_key(offer) == "f1:2026-08-22:UA670"


# ---------------------------------------------------------------------------
# hotel_offer_key
# ---------------------------------------------------------------------------


def test_hotel_key_normalizes_name():
    hotel = HotelOffer(id="1", name="  Royal  Kona Resort ", price=Decimal("900"))
    assert hotel_offer_key(hotel) == "h1:royal kona resort"


def test_hotel_key_none_for_empty_name():
    hotel = HotelOffer(id="1", name="   ", price=Decimal("900"))
    assert hotel_offer_key(hotel) is None


# ---------------------------------------------------------------------------
# labels
# ---------------------------------------------------------------------------


def test_flight_label():
    offer = _offer(
        _leg("outbound", _seg("UA2318"), _seg("AS1118")),
        _leg("return", _seg("UA1719"), _seg("UA2831")),
    )
    assert flight_offer_label(offer) == "UA2318 + AS1118 / UA1719 + UA2831"

    round_trip = _offer(
        _leg("outbound", _seg("UA2318"), _seg("AS1118")),
        _leg("return", _seg("UA1719")),
        round_trip_total=True,
    )
    assert flight_offer_label(round_trip) == "UA2318 + AS1118 · return included"


def test_flight_label_falls_back_without_designators():
    offer = FlightOffer(id="7", price=Decimal("1"), airline_name="United Airlines")
    assert flight_offer_label(offer) == "United Airlines"
    assert flight_offer_label(FlightOffer(id="7", price=Decimal("1"))) == "Flight"


def test_hotel_label():
    hotel = HotelOffer(id="1", name="Royal Kona Resort", price=Decimal("900"))
    assert hotel_offer_label(hotel) == "Royal Kona Resort"


# ---------------------------------------------------------------------------
# parse_snapshot_offers
# ---------------------------------------------------------------------------


def test_parse_snapshot_offers_sets_keys_and_skips_malformed():
    raw = {
        "flights": {"data": [_kiwi_item(), "not-a-dict"]},
        "hotels": {
            "data": [{"id": "h1", "name": "Royal Kona Resort", "price": 900}],
        },
    }
    flights, hotels = parse_snapshot_offers(raw)
    assert len(flights) == 1
    assert len(hotels) == 1
    assert flights[0].stable_key == "f1:2026-08-22:UA670,UA1234|2026-08-29:UA555"
    assert hotels[0].stable_key == "h1:royal kona resort"


def test_parse_snapshot_offers_leaves_the_stored_return_flight_unchanged():
    raw = {"flights": {"data": [_skiplagged_item()]}}
    before = copy.deepcopy(raw)
    flights, _ = parse_snapshot_offers(raw)
    assert flights[0].itineraries[1].segments[0].departure_airport == "HNL"
    assert raw == before


def test_parse_snapshot_offers_reads_offers_key_and_tolerates_bad_shapes():
    assert parse_snapshot_offers(None) == ([], [])
    assert parse_snapshot_offers({}) == ([], [])
    assert parse_snapshot_offers({"flights": "x", "hotels": ["x"]}) == ([], [])
    assert parse_snapshot_offers({"flights": {"data": 42}, "hotels": {"offers": {}}}) == ([], [])
    flights, _ = parse_snapshot_offers({"flights": {"offers": [_kiwi_item()]}})
    assert len(flights) == 1


def test_parse_snapshot_offers_key_failure_never_raises(monkeypatch, caplog):
    def boom(_offer):
        raise RuntimeError("bad key")

    monkeypatch.setattr(offers_module, "flight_offer_key", boom)
    monkeypatch.setattr(offers_module, "hotel_offer_key", boom)
    raw = {
        "flights": {"data": [_kiwi_item()]},
        "hotels": {"data": [{"id": "h1", "name": "Royal Kona Resort", "price": 900}]},
    }
    with caplog.at_level("WARNING"):
        flights, hotels = parse_snapshot_offers(raw)
    assert flights[0].stable_key is None
    assert hotels[0].stable_key is None
    events = {getattr(r, "event", None) for r in caplog.records}
    assert "offers.stable_key.failed" in events


def test_parse_snapshot_offers_skips_items_the_parsers_reject(caplog):
    no_stops = _skiplagged_item(stops=None)
    numeric_time = _skiplagged_item(departure_time=20260822)
    numeric_return_time = _skiplagged_item()
    numeric_return_time["returnFlight"]["departure"]["dateTime"] = 20260829
    raw = {
        "flights": {"data": [no_stops, _kiwi_item(), numeric_time, numeric_return_time]},
        "hotels": {
            "data": [
                {"name": 123, "price": 100},
                {"id": "h1", "name": "Royal Kona Resort", "price": 900},
                {"hotelName": None, "price": 100},
            ],
        },
    }
    with caplog.at_level("WARNING"):
        flights, hotels = parse_snapshot_offers(raw)
    assert [f.stable_key for f in flights] == [
        "f1:2026-08-22:UA670,UA1234|2026-08-29:UA555"
    ]
    assert [h.name for h in hotels] == ["Royal Kona Resort"]
    failures = [
        (r.kind, r.offer_index)
        for r in caplog.records
        if getattr(r, "event", None) == "offers.parse.failed"
    ]
    assert failures == [("flight", 0), ("flight", 2), ("flight", 3), ("hotel", 0), ("hotel", 2)]


def test_unnamed_hotel_has_no_key():
    raw = {
        "hotels": {
            "data": [
                {"id": "a", "price": 300},
                {"id": "b", "name": "   ", "price": 310},
                {"id": "c", "name": "", "hotelName": "Kona Inn", "price": 320},
            ],
        },
    }
    _, hotels = parse_snapshot_offers(raw)
    # The parser still names unnamed rows "Hotel <n>", but a row position is
    # not an identity, so those offers get no key.
    assert [(h.name, h.stable_key) for h in hotels] == [
        ("Hotel 1", None),
        ("   ", None),
        ("Kona Inn", "h1:kona inn"),
    ]


@pytest.mark.parametrize(
    ("raw", "score", "breakfast"),
    [
        ({"review_rating": 4.7258, "amenities": ["Pool", "Free breakfast"]}, 4.7, "included"),
        ({"review_rating": 4, "amenities": ["Breakfast ($)"]}, 4.0, "extra"),
        ({"review_rating": 4, "amenities": ["Breakfast"]}, 4.0, None),
        ({"review_rating": True, "amenities": ["Pool"]}, None, None),
        ({"review_rating": 9.1, "amenities": None}, None, None),
    ],
)
def test_hotel_offer_says_only_what_the_hotel_lists(raw, score, breakfast):
    offer = offers_module._parse_hotel_offer({"id": "h", "name": "Hof", "price": "100", **raw}, 0)
    assert (offer.review_rating, offer.breakfast) == (score, breakfast)
