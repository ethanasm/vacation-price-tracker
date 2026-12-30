"""Boards and picks of a ticket (pure)."""

from decimal import Decimal

from app.schemas.trip import FlightSegment
from app.services.ticket_pricing import (
    BOARD_MAX_OPTIONS,
    build_board,
    choose_outbound,
    excluded_leg_keys,
    failed_price,
    option_from_flight,
    option_label,
)


def opt(key, price, kind, assumes=None):
    return {
        "key": key,
        "label": key.split(":")[1],
        "price": price,
        "price_kind": kind,
        "assumes": assumes or {},
        "departure_time": "",
        "arrival_time": "",
        "duration_minutes": None,
        "stops": 0,
        "stop_airports": [],
        "carriers": [],
        "segments": [],
    }


OUT = [opt("2027-05-04:UA837", "1446", "from"), opt("2027-05-04:NH7", "1512", "from")]


def test_build_board_keeps_the_pick_past_the_cap():
    options = [opt(f"2027-05-04:XX{i}", str(1000 + i), "one_way") for i in range(60)]
    board = build_board(options, keep="2027-05-04:XX55", excluded=frozenset())
    assert len(board) == BOARD_MAX_OPTIONS == 40 and "2027-05-04:XX55" in [o["key"] for o in board]
    assert [o["price"] for o in board] == sorted((o["price"] for o in board), key=Decimal)


def test_build_board_drops_excluded_but_not_the_pick():
    options = [opt("2027-05-04:A1", "100", "one_way"), opt("2027-05-04:B1", "200", "one_way")]
    board = build_board(options, keep="2027-05-04:A1", excluded=frozenset({"2027-05-04:A1", "2027-05-04:B1"}))
    assert [o["key"] for o in board] == ["2027-05-04:A1"]


def test_build_board_keeps_the_cheapest_per_key():
    options = [opt("2027-05-04:A1", "300", "one_way"), opt("2027-05-04:A1", "250", "one_way")]
    assert [o["price"] for o in build_board(options, keep=None, excluded=frozenset())] == ["250"]


def test_choose_outbound():
    assert choose_outbound(OUT, None)["key"] == "2027-05-04:UA837"
    assert choose_outbound(OUT, "2027-05-04:NH7")["key"] == "2027-05-04:NH7"
    assert choose_outbound(OUT, "2027-05-04:ZZ") is None
    assert choose_outbound([], None) is None


def _seg(number, frm, to, dep):
    return FlightSegment(
        flight_number=number, carrier_code=number[:2], departure_airport=frm, arrival_airport=to, departure_time=dep
    )


def test_excluded_leg_keys():
    ex = frozenset({"f1:A|rt", "f1:A|B", "f1:C", "h1:hotel"})
    assert excluded_leg_keys(ex, 0, None) == {"A", "C"}
    assert excluded_leg_keys(ex, 1, "A") == {"B", "C"}
    assert excluded_leg_keys(ex, 1, "X") == {"C"}


def test_option_label():
    assert option_label([_seg("UA837", "SFO", "NRT", "")]) == "UA837"
    assert option_label([_seg("NH96", "SFO", "HND", ""), _seg("UA876", "HND", "NRT", "")]) == "NH96 + UA876"


def test_option_from_flight_reads_a_worker_offer():
    flight = {
        "provider": "kiwi",
        "price": 650,
        "outbound": {
            "segments": [
                {
                    "carrier": "NH",
                    "flightNumber": "7",
                    "from": "SFO",
                    "to": "NRT",
                    "departureTime": "2027-05-04T11:00:00",
                    "arrivalTime": "2027-05-05T14:30:00",
                }
            ]
        },
    }
    option = option_from_flight(flight, price_kind="one_way")
    assert option is not None and option["key"] == "2027-05-04:NH7" and option["price"] == "650"
    assert option_from_flight({"provider": "kiwi"}, price_kind="one_way") is None
    assert option_from_flight("junk", price_kind="one_way") is None


def test_failed_price():
    partial = failed_price("A|-")
    assert (partial.basis, partial.picks_key, partial.status) == ("cheapest", "A|-", "failed")
    assert failed_price("A|B").basis == "picked"
    p = failed_price("")
    assert (p.price, p.status, p.picks_key, p.provider) == (None, "failed", "", None)


def test_option_from_flight_without_an_outbound_is_dropped():
    assert (
        option_from_flight({"provider": "kiwi", "price": 10, "outbound": {"segments": []}}, price_kind="one_way")
        is None
    )
