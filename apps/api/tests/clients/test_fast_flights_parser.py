"""Tests for the extended Google Flights page parser."""

from __future__ import annotations

from datetime import date

import pytest
from app.clients.fast_flights_parser import parse_flights_page, price_insights_to_json
from fast_flights import FlightsNotFound

from tests.clients.ff_fixtures import (
    error_page_html,
    insights_array,
    itin_array,
    page_html,
    seg_array,
)


def test_parses_both_sections_best_first():
    best = [itin_array(524, [seg_array(carrier="AA", number="2211", airline="American")], ["American"])]
    other = [itin_array(505, [seg_array(carrier="UA", number="1749", airline="United")], ["United"])]
    page = parse_flights_page(page_html(best=best, other=other))

    assert len(page.itineraries) == 2
    assert page.itineraries[0].is_best is True
    assert page.itineraries[0].price == 524
    assert page.itineraries[0].segments[0].designator == "AA2211"
    assert page.itineraries[1].is_best is False
    assert page.itineraries[1].price == 505
    assert page.itineraries[1].segments[0].designator == "UA1749"


def test_segment_fields_and_local_datetimes():
    seg = seg_array(
        frm="SFO", to="OGG",
        dep=((2026, 12, 11), (8, 23)), arr=((2026, 12, 11), (11, 48)),
        duration=325, carrier="AS", number="943", airline="Alaska Airlines",
        plane="Airbus A321neo",
    )
    page = parse_flights_page(page_html(best=[itin_array(1585, [seg], ["Alaska"])]))
    parsed = page.itineraries[0].segments[0]
    assert parsed.from_code == "SFO"
    assert parsed.to_code == "OGG"
    assert parsed.departure.isoformat() == "2026-12-11T08:23:00"
    assert parsed.arrival.isoformat() == "2026-12-11T11:48:00"
    assert parsed.duration_minutes == 325
    assert parsed.carrier == "AS"
    assert parsed.flight_number == "943"
    assert parsed.designator == "AS943"
    assert parsed.airline_name == "Alaska Airlines"
    assert parsed.plane_type == "Airbus A321neo"


def test_hour_only_time_arrays():
    # Google omits trailing zero components: 2:00 PM arrives as [14].
    seg = seg_array(dep=((2026, 12, 11), (14,)), arr=((2026, 12, 11), (19, 5)))
    page = parse_flights_page(page_html(best=[itin_array(505, [seg])]))
    assert page.itineraries[0].segments[0].departure.isoformat() == "2026-12-11T14:00:00"


def test_airline_metadata_map():
    page = parse_flights_page(page_html(best=[itin_array(100, [seg_array()])],
                                        airlines=[("AS", "Alaska Airlines"), ("HA", "Hawaiian")]))
    assert page.airline_code_to_name == {"AS": "Alaska Airlines", "HA": "Hawaiian"}


def test_short_or_malformed_segments_are_skipped():
    best = [
        itin_array(200, [["junk"], seg_array()]),  # first entry not a segment array
        itin_array(300, [[None] * 5]),             # too short -> itinerary dropped
        itin_array(None, [seg_array()]),           # unpriced kept (price None; client filters)
    ]
    page = parse_flights_page(page_html(best=best))
    assert len(page.itineraries) == 2
    assert len(page.itineraries[0].segments) == 1
    assert page.itineraries[1].price is None


def test_missing_identity_degrades_to_none():
    seg = seg_array()
    seg[22] = None
    page = parse_flights_page(page_html(best=[itin_array(100, [seg])]))
    parsed = page.itineraries[0].segments[0]
    assert parsed.carrier is None
    assert parsed.flight_number is None
    assert parsed.designator is None


def test_empty_page_yields_no_itineraries():
    page = parse_flights_page(page_html())
    assert page.itineraries == []


def test_error_page_raises_flights_not_found():
    html = error_page_html()
    with pytest.raises(FlightsNotFound):
        parse_flights_page(html)


def test_missing_script_raises_value_error():
    with pytest.raises(ValueError, match="payload script"):
        parse_flights_page("<html><body>blocked</body></html>")


# --- price insights (payload[5]) ------------------------------------------------


def test_price_insights_fields():
    # Live SFO-JFK page, 2026-12-09: Google's panel read "$159 is typical",
    # "usually cost between $90-210".
    page = parse_flights_page(page_html(insights=insights_array()))
    insights = page.price_insights
    assert insights is not None
    assert insights.price_level == "typical"
    assert insights.lowest_price == 159
    assert insights.typical_low == 90
    assert insights.typical_high == 210


def test_price_history_points_become_local_dates():
    history = [
        [1791615600000, 189],  # 2026-10-10 00:00 at UTC-7 (07:00Z)
        [1791583200000, 175],  # 2026-10-10 00:00 at UTC+2 (22:00Z on the 9th)
        [1791702000000, 159],  # 2026-10-11 00:00 at UTC-7
    ]
    page = parse_flights_page(page_html(insights=insights_array(history=history)))
    assert page.price_insights.history == [
        (date(2026, 10, 10), 189),
        (date(2026, 10, 10), 175),
        (date(2026, 10, 11), 159),
    ]


@pytest.mark.parametrize(
    ("code", "level"),
    [(1, "low"), (3, "typical"), (4, "typical"), (2, None), (None, None), ("high", None), (True, None)],
)
def test_price_level_codes(code, level):
    # 1, 3 and 4 were matched to the page's own wording; anything else is unknown.
    page = parse_flights_page(page_html(insights=insights_array(level=code)))
    assert page.price_insights.price_level == level


def test_malformed_insight_fields_degrade_individually():
    block = insights_array(
        history=[[1791615600000, 189], ["junk", 1], [1791702000000], None, [1791702000000, 159]]
    )
    block[1] = "junk"          # lowest price
    block[5] = [None, "210"]   # typical high not an int
    page = parse_flights_page(page_html(insights=block))
    insights = page.price_insights
    assert insights.lowest_price is None
    assert insights.typical_low == 90
    assert insights.typical_high is None
    assert insights.history == [(date(2026, 10, 10), 189), (date(2026, 10, 11), 159)]


@pytest.mark.parametrize("block", [None, [], "junk", [None] * 14])
def test_absent_or_empty_insights_are_none(block):
    page = parse_flights_page(page_html(insights=block))
    assert page.price_insights is None


@pytest.mark.parametrize(
    ("stamp", "expected"),
    [
        (1796727600000, date(2026, 12, 9)),  # AKL local midnight, UTC+13 (11:00Z on the 8th, seen live)
        (1796810400000, date(2026, 12, 9)),  # HNL local midnight, UTC-10 (10:00Z)
    ],
)
def test_history_dates_cover_origin_offsets_from_hawaii_to_new_zealand(stamp, expected):
    # Google stamps each point at midnight in the *origin airport's* zone.
    page = parse_flights_page(page_html(insights=insights_array(history=[[stamp, 500]])))
    assert page.price_insights.history == [(expected, 500)]


def test_broken_insights_never_cost_the_itineraries():
    block = insights_array()
    block[10] = [42]  # truthy non-list where the history series should be
    page = parse_flights_page(
        page_html(best=[itin_array(524, [seg_array(carrier="AA", number="2211")])], insights=block)
    )
    assert [i.price for i in page.itineraries] == [524]
    assert page.price_insights.lowest_price == 159
    assert page.price_insights.history == []


def test_unexpected_insights_failure_degrades_to_none(monkeypatch):
    import app.clients.fast_flights_parser as parser_module

    def explode(_block):
        raise RuntimeError("payload drift")

    monkeypatch.setattr(parser_module, "_parse_price_insights", explode)
    page = parse_flights_page(
        page_html(best=[itin_array(524, [seg_array()])], insights=insights_array())
    )
    assert [i.price for i in page.itineraries] == [524]
    assert page.price_insights is None


def test_history_timestamps_outside_plausible_range_are_skipped():
    history = [
        [1796875527427300, 111],  # microseconds (the unit block[11] uses)
        [1791615600, 222],        # seconds: would read as 1970-01-21
        [10**20, 333],
        [-(10**15), 444],
        [1791615600000, 189],     # the one real point
    ]
    page = parse_flights_page(page_html(insights=insights_array(history=history)))
    assert page.price_insights.history == [(date(2026, 10, 10), 189)]


def test_history_is_sorted_oldest_first():
    history = [[1791702000000, 159], [1791615600000, 189]]
    page = parse_flights_page(page_html(insights=insights_array(history=history)))
    assert page.price_insights.history == [(date(2026, 10, 10), 189), (date(2026, 10, 11), 159)]


def test_inverted_typical_range_is_dropped():
    page = parse_flights_page(page_html(insights=insights_array(typical_low=210, typical_high=90)))
    assert page.price_insights.typical_low is None
    assert page.price_insights.typical_high is None
    assert page.price_insights.lowest_price == 159


@pytest.mark.parametrize("bad_price", [0, -5])
def test_non_positive_prices_are_rejected(bad_price):
    block = insights_array(lowest=bad_price, history=[[1791615600000, bad_price], [1791702000000, 159]])
    page = parse_flights_page(page_html(insights=block))
    assert page.price_insights.lowest_price is None
    assert page.price_insights.history == [(date(2026, 10, 11), 159)]


def test_unknown_level_code_is_kept_raw():
    # Lets the "high" code be read off stored data once it shows up.
    page = parse_flights_page(page_html(insights=insights_array(level=2)))
    assert page.price_insights.price_level is None
    assert page.price_insights.price_level_code == 2


def test_price_insights_to_json_round_trips_fields():
    page = parse_flights_page(page_html(insights=insights_array()))
    assert price_insights_to_json(page.price_insights) == {
        "price_level": "typical",
        "price_level_code": 3,
        "lowest_price": 159,
        "typical_low": 90,
        "typical_high": 210,
        "history": [["2026-10-10", 189], ["2026-10-11", 159]],
    }
