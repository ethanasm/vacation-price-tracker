"""Ticket pricing from leg boards (pure)."""

import json
from datetime import datetime
from decimal import Decimal
from pathlib import Path

import pytest
from app.clients.fast_flights_parser import ParsedItinerary, ParsedPage, ParsedSegment
from app.clients.ita_matrix import (
    MatrixLeg,
    MatrixRef,
    MatrixSlice,
    MatrixSolution,
    parse_booking_details,
    parse_solutions,
    split_batch,
)
from app.schemas.trip import FlightItinerary, FlightOffer, FlightSegment
from app.services.ticket_pricing import (
    BOARD_MAX_OPTIONS,
    attach_segments,
    boards_from_combinations,
    boards_from_solutions,
    build_board,
    choose_outbound,
    excluded_leg_keys,
    failed_price,
    matrix_slices,
    merge_leg_board,
    option_from_flight,
    option_from_itinerary,
    option_label,
    price_multi_city,
    price_one_way,
    price_round_trip,
    solutions_to_detail,
    with_one_way_fares,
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
RET = [
    opt("2027-05-18:UA838", "1446", "total", {"0": "2027-05-04:UA837"}),
    opt("2027-05-18:UA876", "1481", "total", {"0": "2027-05-04:UA837"}),
]


def test_no_picks_prices_the_cheapest_round_trip():
    p = price_round_trip(OUT, RET, None, None, "fast_flights")
    assert (p.price, p.basis, p.status, p.picks_key, p.cheapest_price) == (
        Decimal("1446"),
        "cheapest",
        "ok",
        "",
        Decimal("1446"),
    )
    assert p.provider == "fast_flights"


def test_both_legs_picked_prices_exactly_that_pair():
    p = price_round_trip(OUT, RET, "2027-05-04:UA837", "2027-05-18:UA876", "fast_flights")
    assert (p.price, p.basis, p.status) == (Decimal("1481"), "picked", "ok")
    assert p.picks_key == "2027-05-04:UA837|2027-05-18:UA876" and p.cheapest_price == Decimal("1446")


def test_outbound_picked_only_prices_its_cheapest_return():
    p = price_round_trip(OUT, RET, "2027-05-04:UA837", None, "fast_flights")
    assert (p.price, p.basis, p.picks_key) == (Decimal("1446"), "cheapest", "2027-05-04:UA837|-")


def test_missing_outbound_pick_is_not_found_never_a_substitute():
    p = price_round_trip(OUT, [], "2027-05-04:UA1", None, "fast_flights")
    assert p.status == "pick_not_found" and p.price is None


def test_missing_return_pick_is_not_found():
    p = price_round_trip(OUT, RET, "2027-05-04:UA837", "2027-05-18:ZZ1", "fast_flights")
    assert p.status == "pick_not_found" and p.price is None
    assert p.cheapest_price == Decimal("1446")


def test_a_return_priced_with_another_outbound_is_never_used():
    stray = [opt("2027-05-18:NH8", "900", "total", {"0": "2027-05-04:NH7"})]
    p = price_round_trip(OUT, stray + RET, "2027-05-04:UA837", None, "fast_flights")
    assert p.price == Decimal("1446")
    assert price_round_trip(OUT, stray, "2027-05-04:UA837", "2027-05-18:NH8", "x").status == "pick_not_found"


def test_no_returns_listed_uses_the_outbounds_own_round_trip_price():
    p = price_round_trip(OUT, [], "2027-05-04:NH7", None, "fast_flights")
    assert (p.price, p.status) == (Decimal("1512"), "ok")


def test_empty_boards_fail():
    assert price_round_trip([], [], None, None, "x").status == "failed"
    assert price_one_way([], None, "x").status == "failed"


def test_one_way_pick_and_no_pick():
    board = [opt("2027-05-04:UA837", "700", "one_way"), opt("2027-05-04:NH7", "650", "one_way")]
    picked = price_one_way(board, "2027-05-04:UA837", "kiwi")
    assert (picked.price, picked.basis, picked.picks_key, picked.cheapest_price) == (
        Decimal("700"),
        "picked",
        "2027-05-04:UA837",
        Decimal("650"),
    )
    cheapest = price_one_way(board, None, "kiwi")
    assert (cheapest.price, cheapest.basis, cheapest.picks_key) == (Decimal("650"), "cheapest", "")
    assert price_one_way(board, "2027-05-04:ZZ1", "kiwi").status == "pick_not_found"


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


def _combo(out_numbers, ret_numbers, price):
    return FlightOffer(
        id=f"{out_numbers}-{ret_numbers}",
        price=Decimal(price),
        itineraries=[
            FlightItinerary(direction="outbound", segments=[_seg(out_numbers, "SFO", "NRT", "2027-05-04T11:00:00")]),
            FlightItinerary(direction="return", segments=[_seg(ret_numbers, "NRT", "SFO", "2027-05-18T17:00:00")]),
        ],
    )


OFFERS = [_combo("UA837", "UA838", "3087"), _combo("UA837", "UA876", "3120"), _combo("NH7", "NH8", "2900")]


def test_combinations_price_only_the_exact_pair():
    out, ret = boards_from_combinations(OFFERS, "2027-05-04:UA837")
    assert price_round_trip(out, ret, "2027-05-04:UA837", "2027-05-18:UA838", "skiplagged").price == Decimal("3087")
    assert price_round_trip(out, ret, "2027-05-04:UA837", "2027-05-18:ZZ9", "skiplagged").status == "pick_not_found"
    assert {o["key"]: o["price"] for o in out} == {"2027-05-04:UA837": "3087", "2027-05-04:NH7": "2900"}
    assert all(o["price_kind"] == "from" for o in out)
    assert [(o["key"], o["price_kind"], o["assumes"]) for o in ret] == [
        ("2027-05-18:UA838", "total", {"0": "2027-05-04:UA837"}),
        ("2027-05-18:UA876", "total", {"0": "2027-05-04:UA837"}),
    ]


def test_combinations_with_no_picks_take_the_cheapest_combination():
    out, ret = boards_from_combinations(OFFERS, None)
    assert [o["key"] for o in ret] == ["2027-05-18:NH8"]
    assert price_round_trip(out, ret, None, None, "skiplagged").price == Decimal("2900")


def test_combinations_with_a_missing_outbound_pick_list_no_returns():
    out, ret = boards_from_combinations(OFFERS, "2027-05-04:ZZ1")
    assert ret == [] and len(out) == 2


def test_combinations_skip_one_way_and_round_trip_total_offers():
    one_way = FlightOffer(id="x", price=Decimal("10"), itineraries=[OFFERS[0].itineraries[0]])
    rt_total = OFFERS[0].model_copy(update={"round_trip_total": True})
    assert boards_from_combinations([one_way, rt_total], None) == ([], [])


def test_excluded_leg_keys():
    ex = frozenset({"f1:A|rt", "f1:A|B", "f1:C", "h1:hotel"})
    assert excluded_leg_keys(ex, 0, None) == {"A", "C"}
    assert excluded_leg_keys(ex, 1, "A") == {"B", "C"}
    assert excluded_leg_keys(ex, 1, "X") == {"C"}


def test_option_label():
    assert option_label([_seg("UA837", "SFO", "NRT", "")]) == "UA837"
    assert option_label([_seg("NH96", "SFO", "HND", ""), _seg("UA876", "HND", "NRT", "")]) == "NH96 + UA876"


def test_option_from_itinerary_builds_a_board_row():
    itinerary = ParsedItinerary(
        price=1446,
        segments=[
            ParsedSegment(
                from_code="SMF",
                to_code="SEA",
                departure=datetime(2027, 5, 4, 6, 0),
                arrival=datetime(2027, 5, 4, 8, 0),
                carrier="AS",
                flight_number="3030",
                duration_minutes=120,
            ),
            ParsedSegment(
                from_code="SEA",
                to_code="NRT",
                departure=datetime(2027, 5, 4, 12, 0),
                arrival=datetime(2027, 5, 5, 15, 0),
                carrier="JL",
                flight_number="65",
                duration_minutes=660,
            ),
        ],
    )
    option = option_from_itinerary(itinerary, ParsedPage(), price_kind="from", assumes={})
    assert option["key"] == "2027-05-04:AS3030,JL65" and option["label"] == "AS3030 + JL65"
    assert (option["price"], option["price_kind"], option["stops"], option["stop_airports"]) == (
        "1446",
        "from",
        1,
        ["SEA"],
    )
    assert option["carriers"] == ["AS", "JL"] and option["departure_time"].startswith("2027-05-04T06:00")
    assert (
        option["arrival_time"].startswith("2027-05-05T15:00") and option["duration_minutes"] == 1020
    )  # 120 + 240 layover + 660
    assert option["segments"][0]["flight_number"] == "AS3030"


def test_option_from_itinerary_drops_rows_without_price_or_number():
    seg = ParsedSegment(from_code="SFO", to_code="NRT", departure=datetime(2027, 5, 4, 11), carrier="UA")
    assert (
        option_from_itinerary(ParsedItinerary(price=900, segments=[seg]), ParsedPage(), price_kind="from", assumes={})
        is None
    )
    priced = ParsedSegment(
        from_code="SFO", to_code="NRT", departure=datetime(2027, 5, 4, 11), carrier="UA", flight_number="837"
    )
    assert (
        option_from_itinerary(
            ParsedItinerary(price=None, segments=[priced]), ParsedPage(), price_kind="from", assumes={}
        )
        is None
    )


def test_option_from_flight_reads_a_worker_offer():
    kiwi = {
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
    option = option_from_flight(kiwi, price_kind="one_way")
    assert option is not None and option["key"] == "2027-05-04:NH7" and option["price"] == "650"
    assert option_from_flight({"provider": "kiwi"}, price_kind="one_way") is None
    assert option_from_flight("junk", price_kind="one_way") is None


def test_failed_price():
    partial = failed_price("A|-")
    assert (partial.basis, partial.picks_key, partial.status) == ("cheapest", "A|-", "failed")
    assert failed_price("A|B").basis == "picked"
    p = failed_price("")
    assert (p.price, p.status, p.picks_key, p.provider) == (None, "failed", "", None)


def test_option_duration_is_unknown_without_every_segment_time():
    segs = [
        ParsedSegment(
            from_code="SMF",
            to_code="SEA",
            departure=datetime(2027, 5, 4, 6),
            arrival=None,
            carrier="AS",
            flight_number="1",
            duration_minutes=120,
        ),
        ParsedSegment(
            from_code="SEA",
            to_code="NRT",
            departure=datetime(2027, 5, 4, 12),
            carrier="JL",
            flight_number="65",
            duration_minutes=660,
        ),
    ]
    option = option_from_itinerary(
        ParsedItinerary(price=900, segments=segs), ParsedPage(), price_kind="from", assumes={}
    )
    assert option["duration_minutes"] is None
    segs[0] = ParsedSegment(
        from_code="SMF", to_code="SEA", departure=datetime(2027, 5, 4, 6), carrier="AS", flight_number="1"
    )
    option = option_from_itinerary(
        ParsedItinerary(price=900, segments=segs), ParsedPage(), price_kind="from", assumes={}
    )
    assert option["duration_minutes"] is None


def test_option_from_flight_without_an_outbound_is_dropped():
    assert (
        option_from_flight({"provider": "kiwi", "price": 10, "outbound": {"segments": []}}, price_kind="one_way")
        is None
    )


# ---------------------------------------------------------------------------
# Multi-city: priced from ITA Matrix solutions (recorded SFO-NRT, return open)
# ---------------------------------------------------------------------------

_MATRIX_FIXTURE = Path(__file__).parents[1] / "clients" / "fixtures" / "matrix_open_return.json"
SOLS = parse_solutions(json.loads(_MATRIX_FIXTURE.read_text()))
NO_EXCLUSIONS = [frozenset(), frozenset()]


def test_matrix_slices_pin_only_the_picked_legs():
    slices = matrix_slices([("SFO", "NRT", "2027-05-04", "2027-05-04:UA837"), ("NRT", "SFO", "2027-05-18", None)])
    assert slices == [
        MatrixSlice("SFO", "NRT", "2027-05-04", "UA837"),
        MatrixSlice("NRT", "SFO", "2027-05-18", None),
    ]
    assert matrix_slices([("NRT", "SFO", "2027-05-18", "2027-05-18:UA802,UA1945")])[0].route == "UA802 UA1945"


def test_cheapest_ticket_with_the_return_open():
    p = price_multi_city(SOLS, ["2027-05-04:UA837", None])
    assert (p.price, p.basis, p.status, p.provider) == (Decimal("1476.59"), "cheapest", "ok", "ita_matrix")
    assert p.picks_key == "2027-05-04:UA837|-" and p.cheapest_price is None


def test_both_legs_picked():
    p = price_multi_city(SOLS, ["2027-05-04:UA837", "2027-05-18:UA802,UA1945"])
    assert (p.price, p.basis, p.status) == (Decimal("1486.69"), "picked", "ok")


def test_nothing_picked_reports_the_cheapest_as_the_price():
    p = price_multi_city(SOLS, [None, None])
    assert (p.price, p.cheapest_price, p.basis, p.picks_key) == (
        Decimal("1476.59"),
        Decimal("1476.59"),
        "cheapest",
        "",
    )


def test_a_solution_that_ignores_the_pin_is_never_priced():
    p = price_multi_city(SOLS, ["2027-05-04:UA837", "2027-05-18:ZZ1"])
    assert (p.status, p.price, p.basis) == ("pick_not_found", None, "picked")


def test_no_solutions_is_failed():
    p = price_multi_city([], [None, None])
    assert (p.status, p.price, p.provider) == ("failed", None, None)
    assert price_multi_city([], ["2027-05-04:UA837", None]).status == "pick_not_found"


def test_boards():
    (out, out_partial), (ret, ret_partial) = boards_from_solutions(
        SOLS, ["2027-05-04:UA837", None], excluded=NO_EXCLUSIONS
    )
    assert out_partial and len(out) == 1 and not ret_partial
    assert out[0]["key"] == "2027-05-04:UA837" and out[0]["price"] == "1476.59"
    assert [(o["label"], o["price"]) for o in ret[:2]] == [("UA34", "1476.59"), ("UA802 + UA1945", "1486.69")]
    assert ret[0]["assumes"] == {"0": "2027-05-04:UA837"} and ret[1]["stop_airports"] == ["LAX"]
    # Six solutions, four planes: NH7070 is ANA's number on UA34, and AA6214 is
    # American's on JL7556. Each plane shows once, at its cheapest fare.
    assert {o["price_kind"] for o in ret} == {"total"} and len(ret) == 4
    assert "NH7070" not in [o["label"] for o in ret] and "JL60 + AA6214" not in [o["label"] for o in ret]
    first = ret[1]
    assert (first["stops"], first["carriers"]) == (1, ["UA"])
    assert [s["flight_number"] for s in first["segments"]] == ["UA802", "UA1945"]
    assert [(s["departure_airport"], s["arrival_airport"]) for s in first["segments"]] == [
        ("KIX", "LAX"),
        ("LAX", "SFO"),
    ]


def test_boards_drop_removed_flights_but_keep_the_pick():
    removed = [frozenset({"2027-05-04:UA837"}), frozenset({"2027-05-18:UA34"})]
    (out, _), (ret, _) = boards_from_solutions(SOLS, ["2027-05-04:UA837", None], excluded=removed)
    assert [o["key"] for o in out] == ["2027-05-04:UA837"]
    assert "2027-05-18:UA34" not in [o["key"] for o in ret] and ret[0]["price"] == "1486.69"


def test_boards_only_list_solutions_that_honor_the_picks():
    boards = boards_from_solutions(SOLS, ["2027-05-04:UA837", "2027-05-18:ZZ1"], excluded=NO_EXCLUSIONS)
    assert boards == [([], True), ([], True)]


# Codeshares: one plane sold under two airlines' flight numbers.


def _muc_sfo(flights: tuple[str, ...], dep="10:20", arr="14:40", stops=("CPH",)) -> MatrixLeg:
    return MatrixLeg(
        origin="MUC",
        destination="SFO",
        departure=datetime.fromisoformat(f"2027-09-03T{dep}:00"),
        arrival=datetime.fromisoformat(f"2027-09-03T{arr}:00"),
        flights=flights,
        stop_airports=stops,
        carriers=tuple(sorted({f[:2] for f in flights})),
        duration_minutes=800,
    )


SFO_BER = MatrixLeg(
    origin="SFO",
    destination="BER",
    departure=datetime.fromisoformat("2027-08-20T16:35:00"),
    arrival=datetime.fromisoformat("2027-08-21T14:00:00"),
    flights=("SK936", "SK1677"),
    stop_airports=("CPH",),
    carriers=("SK",),
    duration_minutes=745,
)
SAS = _muc_sfo(("SK662", "SK935"))
LH_CODESHARE = _muc_sfo(("LH2440", "SK935"))
LATER = _muc_sfo(("LH459", "LH1952"), dep="20:40", arr="19:05", stops=("MUC",))
CODESHARE_SOLS = [
    MatrixSolution(Decimal("1008.00"), (SFO_BER, LH_CODESHARE)),
    MatrixSolution(Decimal("860.00"), (SFO_BER, SAS)),
    MatrixSolution(Decimal("1297.00"), (SFO_BER, LATER)),
]
PICK_OUT = SFO_BER.key


def test_a_codeshare_is_listed_once_at_its_cheapest_fare():
    _, (ret, _) = boards_from_solutions(CODESHARE_SOLS, [PICK_OUT, None], excluded=NO_EXCLUSIONS)
    assert [(o["label"], o["price"]) for o in ret] == [("SK662 + SK935", "860.00"), ("LH459 + LH1952", "1297.00")]


def test_removing_a_codeshare_removes_the_plane():
    removed = [frozenset(), frozenset({SAS.key})]
    _, (ret, _) = boards_from_solutions(CODESHARE_SOLS, [PICK_OUT, None], excluded=removed)
    assert [o["label"] for o in ret] == ["LH459 + LH1952"]


def test_an_opened_leg_keeps_its_pick_over_a_cheaper_twin():
    # Opening a leg searches it open, so its pick is not a pin but must stay on the board.
    _, (ret, partial) = boards_from_solutions(
        CODESHARE_SOLS, [PICK_OUT, None], excluded=NO_EXCLUSIONS, keep=[PICK_OUT, LH_CODESHARE.key]
    )
    assert [o["label"] for o in ret] == ["LH2440 + SK935", "LH459 + LH1952"] and not partial


def test_a_kept_codeshare_survives_the_removal_of_its_twin():
    removed = [frozenset(), frozenset({SAS.key})]
    _, (ret, _) = boards_from_solutions(
        CODESHARE_SOLS, [PICK_OUT, None], excluded=removed, keep=[PICK_OUT, LH_CODESHARE.key]
    )
    assert [o["label"] for o in ret] == ["LH2440 + SK935", "LH459 + LH1952"]


def test_different_middle_flights_are_different_planes():
    a = MatrixLeg("SFO", "BOS", SAS.departure, SAS.arrival, ("UA1", "UA2", "UA3"), ("DEN", "ORD"), ("UA",), 800)
    b = MatrixLeg("SFO", "BOS", SAS.departure, SAS.arrival, ("UA1", "UA9", "UA3"), ("DEN", "ORD"), ("UA",), 800)
    sols = [MatrixSolution(Decimal("500"), (SFO_BER, a)), MatrixSolution(Decimal("520"), (SFO_BER, b))]
    _, (ret, _) = boards_from_solutions(sols, [PICK_OUT, None], excluded=NO_EXCLUSIONS)
    assert len(ret) == 2


def test_different_airports_are_different_planes():
    jfk = MatrixLeg("JFK", "LAX", SAS.departure, SAS.arrival, ("AA1",), (), ("AA",), 360)
    ewr = MatrixLeg("EWR", "LAX", SAS.departure, SAS.arrival, ("UA1",), (), ("UA",), 360)
    sols = [MatrixSolution(Decimal("300"), (SFO_BER, jfk)), MatrixSolution(Decimal("310"), (SFO_BER, ewr))]
    _, (ret, _) = boards_from_solutions(sols, [PICK_OUT, None], excluded=NO_EXCLUSIONS)
    assert len(ret) == 2


# ---------------------------------------------------------------------------
# Each flight's airports and times, from Matrix's booking details
# (recorded SFO-BER search and the details batch from its session)
# ---------------------------------------------------------------------------

_FIXTURES = Path(__file__).parents[1] / "clients" / "fixtures"
BER_SOLS = parse_solutions(json.loads((_FIXTURES / "matrix_sfo_ber_search.json").read_text()))
BER_DETAILS = dict(
    parse_booking_details(p) for p in split_batch((_FIXTURES / "matrix_sfo_ber_details.txt").read_text())
)
ONE_LEG = [frozenset()]


def test_without_details_a_middle_flight_has_no_times():
    ((board, _),) = boards_from_solutions(BER_SOLS, [None], excluded=ONE_LEG)
    lh = next(o for o in board if o["label"] == "LH459 + LH1952")
    first, second = lh["segments"]
    assert (first["departure_time"], first["arrival_time"]) == ("2027-08-20T20:40:00-07:00", None)
    assert (second["departure_time"], second["arrival_time"]) == (None, "2027-08-21T19:05:00+02:00")


def test_details_fill_every_flight_of_every_option():
    ((board, _),) = boards_from_solutions(attach_segments(BER_SOLS, BER_DETAILS), [None], excluded=ONE_LEG)
    lh = next(o for o in board if o["label"] == "LH459 + LH1952")
    assert lh["segments"] == [
        {
            "carrier_code": "LH",
            "flight_number": "LH459",
            "departure_airport": "SFO",
            "arrival_airport": "MUC",
            "departure_time": "2027-08-20T20:40:00-07:00",
            "arrival_time": "2027-08-21T16:45:00+02:00",
            "duration_minutes": 665,
        },
        {
            "carrier_code": "LH",
            "flight_number": "LH1952",
            "departure_airport": "MUC",
            "arrival_airport": "BER",
            "departure_time": "2027-08-21T18:00:00+02:00",
            "arrival_time": "2027-08-21T19:05:00+02:00",
            "duration_minutes": 65,
        },
    ]
    # The option's own times and price are the search's, unchanged.
    assert (lh["departure_time"], lh["arrival_time"], lh["price"]) == (
        "2027-08-20T20:40:00-07:00",
        "2027-08-21T19:05:00+02:00",
        "474.10",
    )
    assert all(seg["arrival_time"] and seg["departure_time"] for o in board for seg in o["segments"])


def test_one_solutions_details_fill_the_same_leg_in_every_solution():
    first = BER_SOLS[0]
    details = {first.ref.solution_id: BER_DETAILS[first.ref.solution_id]}
    twin = MatrixSolution(Decimal("999"), first.legs, MatrixRef("s", "x", "other"))
    filled = attach_segments([first, twin], details)
    assert filled[1].legs[0].segments == filled[0].legs[0].segments != ()


@pytest.mark.parametrize("change", ["flight", "time", "airport"])
def test_details_that_do_not_describe_the_leg_are_ignored(change):
    from dataclasses import replace as dc_replace

    sol = BER_SOLS[0]
    segments = list(BER_DETAILS[sol.ref.solution_id][0])
    if change == "flight":
        segments[1] = dc_replace(segments[1], flight="LH9999")
    elif change == "time":
        segments[0] = dc_replace(segments[0], departure=segments[0].arrival)
    else:
        segments[1] = dc_replace(segments[1], destination="TXL")
    filled = attach_segments([sol], {sol.ref.solution_id: (tuple(segments),)})
    assert filled[0].legs[0].segments == ()


def test_details_with_the_wrong_slice_count_or_no_ref_are_ignored():
    sol = BER_SOLS[0]
    assert attach_segments([sol], {sol.ref.solution_id: ()})[0].legs[0].segments == ()
    bare = MatrixSolution(sol.total, sol.legs)
    assert attach_segments([bare], BER_DETAILS) == [bare]


def test_solutions_to_detail_cover_every_option_once():
    boards = boards_from_solutions(BER_SOLS, [None], excluded=ONE_LEG)
    chosen = solutions_to_detail(BER_SOLS, boards, limit=40)
    on_board = {o["key"] for o in boards[0][0]}
    assert {s.legs[0].key for s in chosen} == on_board and len(chosen) == len(on_board)


def test_solutions_to_detail_stop_at_the_limit_cheapest_first():
    boards = boards_from_solutions(BER_SOLS, [None], excluded=ONE_LEG)
    chosen = solutions_to_detail(BER_SOLS, boards, limit=2)
    assert [s.total for s in chosen] == sorted(s.total for s in BER_SOLS)[:2]


def test_solutions_to_detail_skip_solutions_without_a_ref():
    bare = [MatrixSolution(s.total, s.legs) for s in BER_SOLS]
    boards = boards_from_solutions(bare, [None], excluded=ONE_LEG)
    assert solutions_to_detail(bare, boards, limit=40) == []


def test_a_picked_legs_one_solution_covers_both_legs():
    boards = boards_from_solutions(SOLS, ["2027-05-04:UA837", "2027-05-18:UA34"], excluded=NO_EXCLUSIONS)
    chosen = solutions_to_detail(SOLS, boards, limit=40)
    assert len(chosen) == 1 and [leg.key for leg in chosen[0].legs] == ["2027-05-04:UA837", "2027-05-18:UA34"]


# ---------------------------------------------------------------------------
# merge_leg_board: a multi-city leg's one-ticket rows and one-way rows
# ---------------------------------------------------------------------------

SEARCH = "s1"


def flight(key, price, kind, *, dep="2027-08-20T20:40", arr="2027-08-21T19:05", search=SEARCH):
    option = opt(key, price, kind, {"1": "2027-08-30:LH207,LH454"})
    first = key.split(":")[1].split(",")[0]
    option["departure_time"], option["arrival_time"] = dep, arr
    option["segments"] = [{"flight_number": first, "departure_airport": "SFO", "arrival_airport": "BER"}]
    if search is not None:
        option["search"] = search
    return option


LH1952 = flight("2027-08-20:LH459,LH1952", "5490.79", "total")
LH184 = flight("2027-08-20:LH455,LH184", "5510.19", "total", dep="2027-08-20T14:40", arr="2027-08-21T12:55")
LH1960 = flight("2027-08-20:LH459,LH1960", "4464", "one_way", arr="2027-08-21T21:05")
AA = flight("2027-08-20:AA6995,AA6888", "4460", "one_way", dep="2027-08-20T16:00", arr="2027-08-21T15:00")


def keys(board):
    return [option["key"] for option in board]


def test_one_way_rows_join_the_one_ticket_rows_of_the_same_search():
    board = merge_leg_board([LH1952, LH184], [LH1960, AA], kind="one_way", search=SEARCH, keep=None)
    assert keys(board) == [LH1952["key"], LH184["key"], AA["key"], LH1960["key"]]
    assert all(option["search"] == SEARCH for option in board)


def test_one_ticket_rows_join_one_way_rows_already_listed():
    board = merge_leg_board([LH1960, AA], [LH184, LH1952], kind="total", search=SEARCH, keep=None)
    assert keys(board) == [LH1952["key"], LH184["key"], AA["key"], LH1960["key"]]


def test_a_flight_on_one_ticket_is_listed_once_at_its_ticket_price():
    one_way = flight(LH1952["key"], "4485", "one_way")
    board = merge_leg_board([LH1952], [one_way], kind="one_way", search=SEARCH, keep=None)
    assert [(o["key"], o["price_kind"], o["price"]) for o in board] == [(LH1952["key"], "total", "5490.79")]


def test_a_partners_number_on_a_one_ticket_plane_is_dropped():
    # UA's number on Lufthansa's plane: same airports and times, local clocks to the minute.
    twin = flight("2027-08-20:UA8841,UA9020", "4400", "one_way", dep="2027-08-20T20:40:00", arr="2027-08-21T19:05:00")
    board = merge_leg_board([LH1952], [twin], kind="one_way", search=SEARCH, keep=None)
    assert keys(board) == [LH1952["key"]]


def test_rows_of_another_search_are_replaced():
    old_pick = {"key": LH1952["key"], "price": "1297"}  # a price check's pinned row, no search
    stale = flight(AA["key"], "4100", "one_way", search="s0")
    board = merge_leg_board([old_pick, stale], [LH1960], kind="one_way", search=SEARCH, keep=None)
    assert keys(board) == [LH1960["key"]]


def test_a_source_replaces_its_own_rows():
    board = merge_leg_board([LH1952, LH1960], [AA], kind="one_way", search=SEARCH, keep=None)
    assert keys(board) == [LH1952["key"], AA["key"]]


def test_the_pick_stays_past_the_cap():
    many = [
        flight(f"2027-08-20:XX{n}", str(4000 + n), "one_way", dep=f"2027-08-20T{n % 24:02d}:00", arr="2027-08-21T09:00")
        for n in range(BOARD_MAX_OPTIONS + 5)
    ]
    pick = many[-1]["key"]
    board = merge_leg_board([LH1952], many, kind="one_way", search=SEARCH, keep=pick)
    assert len(board) == 1 + BOARD_MAX_OPTIONS and board[0]["key"] == LH1952["key"] and pick in keys(board)


def test_a_full_list_of_one_ticket_rows_leaves_room_for_the_one_way_rows():
    # Matrix fills its own BOARD_MAX_OPTIONS on a busy route; the flights only Google lists stay.
    totals = [
        flight(f"2027-08-20:LH{n}", str(5000 + n), "total", dep=f"2027-08-20T{n % 24:02d}:10", arr="2027-08-21T08:00")
        for n in range(BOARD_MAX_OPTIONS)
    ]
    board = merge_leg_board([LH1960, AA], totals, kind="total", search=SEARCH, keep=None)
    assert len(board) == BOARD_MAX_OPTIONS + 2 and keys(board)[-2:] == [AA["key"], LH1960["key"]]


def test_an_empty_search_clears_its_own_rows():
    board = merge_leg_board([LH1952, LH1960, AA], [], kind="one_way", search=SEARCH, keep=None)
    assert keys(board) == [LH1952["key"]]
    board = merge_leg_board([LH1952, LH1960], [], kind="total", search=SEARCH, keep=None)
    assert keys(board) == [LH1960["key"]]


def test_a_picked_one_way_row_stays_beside_its_planes_one_ticket_row():
    # The pick was made under UA's number; Matrix lists the same plane under Lufthansa's.
    twin = flight("2027-08-20:UA8841,UA9020", "4400", "one_way", dep="2027-08-20T20:40:00", arr="2027-08-21T19:05:00")
    board = merge_leg_board([twin], [LH1952], kind="total", search=SEARCH, keep=twin["key"])
    assert keys(board) == [LH1952["key"], twin["key"]]
    # A picked flight Matrix prices under its own number is listed once, at its total.
    same = flight(LH1952["key"], "4485", "one_way")
    board = merge_leg_board([same], [LH1952], kind="total", search=SEARCH, keep=LH1952["key"])
    assert [(o["key"], o["price_kind"]) for o in board] == [(LH1952["key"], "total")]


def test_the_picks_row_is_held_until_a_search_of_this_load_lists_it():
    # The price check's pinned row for the pick, from before this load.
    held = flight(LH1952["key"], "5480", "total", search=None)
    board = merge_leg_board([held], [LH1960, AA], kind="one_way", search=SEARCH, keep=LH1952["key"])
    assert keys(board) == [LH1952["key"], AA["key"], LH1960["key"]]
    assert board[0]["price"] == "5480" and "search" not in board[0]
    relisted = merge_leg_board(board, [LH1952], kind="total", search=SEARCH, keep=LH1952["key"])
    assert relisted[0]["price"] == "5490.79" and relisted[0]["search"] == SEARCH


def test_a_one_ticket_row_keeps_its_flights_one_way_fare():
    # Google sells LH459 + LH1952 alone for 4485; Matrix lists it on one ticket. The row is
    # listed once, at its total, and remembers the one-way fare for the separate-ticket totals.
    one_way = {**flight(LH1952["key"], "4485", "one_way"), "searched_at": "2026-12-14T03:00:00+00:00"}
    board = merge_leg_board([LH1952], [one_way], kind="one_way", search=SEARCH, keep=None)
    assert [(o["key"], o["price_kind"], o["price"]) for o in board] == [(LH1952["key"], "total", "5490.79")]
    assert board[0]["one_way_price"] == "4485"
    assert board[0]["one_way_searched_at"] == "2026-12-14T03:00:00+00:00"
    # Whichever search lands first.
    board = merge_leg_board([one_way], [LH1952], kind="total", search=SEARCH, keep=None)
    assert board[0]["one_way_price"] == "4485"


def test_a_one_ticket_row_takes_the_fare_of_its_plane_under_a_partners_number():
    twin = flight("2027-08-20:UA8841,UA9020", "4400", "one_way", dep="2027-08-20T20:40:00", arr="2027-08-21T19:05:00")
    board = merge_leg_board([LH1952], [twin], kind="one_way", search=SEARCH, keep=None)
    assert keys(board) == [LH1952["key"]] and board[0]["one_way_price"] == "4400"


def test_a_relisted_one_ticket_row_keeps_the_one_way_fare_until_the_next_one_way_search():
    one_way = flight(LH1952["key"], "4485", "one_way")
    board = merge_leg_board([LH1952], [one_way], kind="one_way", search=SEARCH, keep=None)
    fresh = {**LH1952, "price": "5600"}
    relisted = merge_leg_board(board, [fresh], kind="total", search=SEARCH, keep=None)
    assert relisted[0]["price"] == "5600" and relisted[0]["one_way_price"] == "4485"
    # A one-way search that no longer lists it takes the fare away.
    cleared = merge_leg_board(relisted, [], kind="one_way", search=SEARCH, keep=None)
    assert "one_way_price" not in cleared[0]
    # Another search's fare never carries over.
    other = merge_leg_board(board, [fresh], kind="total", search="s9", keep=None)
    assert "one_way_price" not in other[0]


def test_flights_without_times_are_not_taken_for_the_same_plane():
    bare_total = {"key": "2027-08-20:LH459,LH1952", "price": "5490", "price_kind": "total", "assumes": {}, "search": SEARCH}
    bare_single = {"key": "2027-08-20:TP555", "price": "2107", "price_kind": "one_way", "assumes": {}}
    board = merge_leg_board([bare_total], [bare_single], kind="one_way", search=SEARCH, keep=None)
    assert keys(board) == [bare_total["key"], bare_single["key"]] and "one_way_price" not in board[0]


def test_a_new_pick_row_takes_the_one_way_fare_listed_for_its_flight_or_plane():
    one_way = flight(LH1952["key"], "4485", "one_way")
    twin = flight("2027-08-20:UA8841,UA9020", "4400", "one_way", dep="2027-08-20T20:40:00", arr="2027-08-21T19:05:00")
    fresh = {**LH1952, "price": "5600"}
    assert with_one_way_fares([fresh], [one_way])[0]["one_way_price"] == "4485"
    # Without its own flight listed, the same plane under a partner's number; its own flight comes first.
    assert with_one_way_fares([fresh], [twin])[0]["one_way_price"] == "4400"
    assert with_one_way_fares([fresh], [one_way, twin])[0]["one_way_price"] == "4485"
    # A row with its own fare keeps it; a one-way row is never given one.
    assert with_one_way_fares([{**fresh, "one_way_price": "4600"}], [one_way])[0]["one_way_price"] == "4600"
    assert "one_way_price" not in with_one_way_fares([one_way], [twin])[0]
    assert "one_way_price" not in with_one_way_fares([fresh], [])[0]
