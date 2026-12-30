"""Tests for the pure per-side buy-now/wait reads behind the home insights."""

import dataclasses
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from app.services.excluded_offers import BoughtSide
from app.services.insights import (
    NEAR_DEPARTURE_DAYS,
    NO_RETURN,
    SPARK_DAYS,
    VERDICT_MIN_DAYS,
    RouteBandValue,
    SidePoint,
    Signature,
    Trend,
    as_utc,
    current_run,
    daily_series,
    day_word,
    latest_route_band,
    matches,
    side_read,
    snapshot_signature,
    trend,
    trip_signature,
)

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
FAR = date(2027, 3, 1)  # well over 14 days out
UNKNOWN = Signature(None, None, None, None)
D = Decimal


def at(days_ago: int, hour: int = 8) -> datetime:
    return (NOW - timedelta(days=days_ago)).replace(hour=hour)


def run_of(prices: list[int | str | None], *, sig: Signature = UNKNOWN) -> list[SidePoint]:
    """One point per day, oldest first, the last one a day ago... ending today."""
    n = len(prices)
    return [(at(n - 1 - i), None if p is None else D(str(p)), sig) for i, p in enumerate(prices)]


def read(prices, kind="flight", *, route=None, depart=FAR, newest_at=NOW, now=NOW, bought=None, points=None):
    run = points if points is not None else run_of(prices)
    return side_read(kind, run, bought=bought, route=route, depart_date=depart, newest_at=newest_at, now=now)


# --- as_utc / daily_series -------------------------------------------------


def test_as_utc_treats_naive_as_utc_and_converts_aware():
    assert as_utc(datetime(2026, 12, 1, 5)) == datetime(2026, 12, 1, 5, tzinfo=UTC)
    from datetime import timezone

    plus2 = timezone(timedelta(hours=2))
    assert as_utc(datetime(2026, 12, 1, 5, tzinfo=plus2)) == datetime(2026, 12, 1, 3, tzinfo=UTC)


def test_daily_series_takes_per_day_minimum_ascending_and_skips_none():
    points: list[SidePoint] = [
        (datetime(2026, 12, 2, 20), D("300"), UNKNOWN),
        (datetime(2026, 12, 1, 9), D("500"), UNKNOWN),
        (datetime(2026, 12, 2, 8), D("280"), UNKNOWN),
        (datetime(2026, 12, 3, 8), None, UNKNOWN),
        (datetime(2026, 12, 1, 23, 59), D("510"), UNKNOWN),
    ]
    assert daily_series(points) == [(date(2026, 12, 1), D("500")), (date(2026, 12, 2), D("280"))]


def test_daily_series_buckets_naive_datetimes_by_utc_day():
    aware_late = datetime(2026, 12, 1, 23, 30, tzinfo=UTC)
    naive_next = datetime(2026, 12, 2, 0, 10)
    series = daily_series([(aware_late, D("100"), UNKNOWN), (naive_next, D("90"), UNKNOWN)])
    assert series == [(date(2026, 12, 1), D("100")), (date(2026, 12, 2), D("90"))]


# --- signatures ------------------------------------------------------------


def _itin(direction, first_from, last_to, dep):
    return {
        "direction": direction,
        "segments": [
            {"departure_airport": first_from, "arrival_airport": "XXX", "departure_time": dep},
            {"departure_airport": "XXX", "arrival_airport": last_to, "departure_time": "2026-01-01T00:00:00"},
        ],
    }


def _offer(*itineraries, round_trip_total=False):
    from app.schemas.trip import FlightOffer

    return FlightOffer.model_validate(
        {"id": "o", "price": "100", "itineraries": list(itineraries), "round_trip_total": round_trip_total}
    )


def test_snapshot_signature_from_parsed_itineraries():
    offer = _offer(
        _itin("outbound", "sfo", "lax", "2027-03-01T08:00:00"),
        _itin("return", "lax", "sfo", "2027-03-08T17:30:00"),
    )
    assert snapshot_signature(None, [offer]) == Signature("SFO", "LAX", date(2027, 3, 1), date(2027, 3, 8))


def test_snapshot_signature_one_way_offers_are_a_known_no_return():
    offer = _offer(_itin("outbound", "SFO", "LAX", "2027-03-01T08:00:00"))
    hotels = {"hotels": {"searchUrl": "https://skiplagged.com/hotels/los-angeles/2027-03-01/2027-03-08"}}
    assert snapshot_signature(None, [offer]).return_ == NO_RETURN
    # The flights answered a one-way search; the hotel checkout doesn't override that.
    assert snapshot_signature(hotels, [offer]).return_ == NO_RETURN


def test_snapshot_signature_return_is_unknown_for_a_round_trip_total_or_mixed_offers():
    outbound = _itin("outbound", "SFO", "LAX", "2027-03-01T08:00:00")
    total = _offer(outbound, round_trip_total=True)
    assert snapshot_signature(None, [total]).return_ is None
    round_trip = _offer(outbound, _itin("return", "LAX", "SFO", "2027-03-08T17:30:00"))
    assert snapshot_signature(None, [_offer(outbound), round_trip]).return_ == date(2027, 3, 8)


def test_snapshot_signature_offers_without_itineraries_are_no_one_way_evidence():
    unparsed = _offer()
    assert snapshot_signature(None, [unparsed, unparsed]).return_ is None
    outbound_only = _offer(_itin("outbound", "SFO", "LAX", "2027-03-01T08:00:00"))
    assert snapshot_signature(None, [unparsed, outbound_only]).return_ == NO_RETURN


def test_a_round_trip_snapshot_with_unparsed_itineraries_does_not_cut_the_run():
    round_trip = trip_signature(_Trip())
    raw = {"flights": {"searchUrl": "https://skiplagged.com/flights/SFO/LAX/2027-03-01"}}
    unparsed = snapshot_signature(raw, [_offer(), _offer()])
    same = Signature("SFO", "LAX", date(2027, 3, 1), date(2027, 3, 8))
    points = [(at(1), D(1), same), (at(0), D(2), unparsed)]
    assert [p[1] for p in current_run(points, round_trip, "flight")] == [D(1), D(2)]


def test_snapshot_signature_with_no_flights_reads_dates_from_the_hotel_url():
    raw = {"flights": {"data": []}, "hotels": {"searchUrl": "https://skiplagged.com/hotels/la/2027-03-01/2027-03-08"}}
    assert snapshot_signature(raw, []) == Signature(
        None, None, date(2027, 3, 1), date(2027, 3, 8), check_in=date(2027, 3, 1), check_out=date(2027, 3, 8)
    )


def test_snapshot_signature_falls_back_to_search_urls():
    raw = {
        "flights": {"searchUrl": "https://skiplagged.com/flights/sfo/lax/2027-03-01"},
        "hotels": {"searchUrl": "https://skiplagged.com/hotels/los-angeles/2027-03-01/2027-03-08"},
    }
    assert snapshot_signature(raw, []) == Signature(
        "SFO", "LAX", date(2027, 3, 1), date(2027, 3, 8), check_in=date(2027, 3, 1), check_out=date(2027, 3, 8)
    )


def test_snapshot_signature_itineraries_win_over_urls_per_field():
    raw = {"flights": {"searchUrl": "https://skiplagged.com/flights/jfk/bos/2027-04-01"}}
    offer = _offer({"direction": "outbound", "segments": [{"departure_airport": "SFO"}]})
    sig = snapshot_signature(raw, [offer])
    assert sig.origin == "SFO"
    assert sig.destination == "BOS"
    assert sig.depart == date(2027, 4, 1)


@pytest.mark.parametrize(
    "raw",
    [
        None,
        {},
        {"flights": "nope", "hotels": 3},
        {"flights": {"searchUrl": "https://example.com/other/shape"}},
        {"flights": {"searchUrl": "https://skiplagged.com/flights/sfo/lax/not-a-date"}},
        {"flights": {"searchUrl": "https://skiplagged.com/flights/sf/lax/2027-03-01"}},
        {"flights": {"searchUrl": 42}, "hotels": {"searchUrl": "https://x.com/hotels/la/2027-13-01/2027-13-09"}},
    ],
)
def test_snapshot_signature_unrecognised_shapes_are_unknown(raw):
    assert snapshot_signature(raw, []) == UNKNOWN


def test_snapshot_signature_ignores_unparseable_itinerary_fields():
    offer = _offer(
        {"direction": "outbound", "segments": []},
        {"direction": "return", "segments": [{"departure_time": "garbage"}]},
    )
    assert snapshot_signature(None, [offer]) == UNKNOWN


@dataclass
class _Trip:
    origin_airport: str = "sfo"
    destination_code: str = "lax"
    depart_date: date = date(2027, 3, 1)
    return_date: date | None = date(2027, 3, 8)
    is_round_trip: bool = True


def test_trip_signature_round_trip_and_one_way():
    assert trip_signature(_Trip()) == Signature(
        "SFO", "LAX", date(2027, 3, 1), date(2027, 3, 8), last_date=date(2027, 3, 8)
    )
    assert trip_signature(_Trip(is_round_trip=False)).return_ == NO_RETURN
    assert trip_signature(_Trip(return_date=None)).return_ == NO_RETURN


def test_matches_compares_known_fields_and_unknown_matches_anything():
    trip = trip_signature(_Trip())
    full = Signature("SFO", "LAX", date(2027, 3, 1), date(2027, 3, 8))
    assert matches(full, trip, "flight")
    assert matches(UNKNOWN, trip, "flight")
    assert not matches(Signature("SFO", "LAX", date(2027, 3, 2), None), trip, "flight")
    assert not matches(Signature("SFO", "LAX", None, date(2027, 3, 9)), trip, "flight")
    assert not matches(Signature("SFO", "BOS", None, None), trip, "flight")
    assert not matches(Signature("JFK", None, None, None), trip, "flight")


def test_matches_hotels_ignore_origin():
    trip = trip_signature(_Trip())
    assert matches(Signature("JFK", "LAX", date(2027, 3, 1), date(2027, 3, 8)), trip, "hotel")
    assert not matches(Signature("JFK", "LAX", date(2027, 3, 2), date(2027, 3, 8)), trip, "hotel")
    assert not matches(Signature("SFO", "BOS", None, None), trip, "hotel")


def test_current_run_cuts_at_changed_depart_date_and_returns_time_order():
    trip = trip_signature(_Trip())
    old = Signature("SFO", "LAX", date(2027, 2, 1), date(2027, 3, 8))
    new = Signature("SFO", "LAX", date(2027, 3, 1), date(2027, 3, 8))
    points = [(at(4), D(1), old), (at(3), D(2), old), (at(2), D(3), new), (at(1), D(4), UNKNOWN), (at(0), D(5), new)]
    run = current_run(points, trip, "flight")
    assert [p[1] for p in run] == [D(3), D(4), D(5)]


def test_current_run_unordered_input_and_unknown_fields_do_not_cut():
    trip = trip_signature(_Trip())
    points = [(at(0), D(3), UNKNOWN), (at(2), D(1), UNKNOWN), (at(1), D(2), Signature(None, "LAX", None, None))]
    assert [p[1] for p in current_run(points, trip, "flight")] == [D(1), D(2), D(3)]


def test_hotel_run_survives_an_origin_change_but_flight_run_does_not():
    trip = trip_signature(_Trip())
    other_origin = Signature("JFK", "LAX", date(2027, 3, 1), date(2027, 3, 8))
    same = Signature("SFO", "LAX", date(2027, 3, 1), date(2027, 3, 8))
    points = [(at(1), D(1), other_origin), (at(0), D(2), same)]
    assert len(current_run(points, trip, "hotel")) == 2
    assert len(current_run(points, trip, "flight")) == 1


def test_switching_round_trip_to_one_way_cuts_the_flight_run():
    one_way = trip_signature(_Trip(is_round_trip=False, return_date=None))
    round_trip = Signature("SFO", "LAX", date(2027, 3, 1), date(2027, 3, 8))
    new = Signature("SFO", "LAX", date(2027, 3, 1), NO_RETURN)
    points = [(at(2), D(1), round_trip), (at(1), D(2), new), (at(0), D(3), new)]
    assert [p[1] for p in current_run(points, one_way, "flight")] == [D(2), D(3)]
    assert not matches(round_trip, one_way, "flight")


def test_switching_one_way_to_round_trip_cuts_the_flight_run():
    round_trip = trip_signature(_Trip())
    old = Signature("SFO", "LAX", date(2027, 3, 1), NO_RETURN)
    new = Signature("SFO", "LAX", date(2027, 3, 1), date(2027, 3, 8))
    points = [(at(2), D(1), old), (at(1), D(2), new), (at(0), D(3), UNKNOWN)]
    assert [p[1] for p in current_run(points, round_trip, "flight")] == [D(2), D(3)]


def test_hotels_on_a_one_way_trip_ignore_the_checkout():
    one_way = trip_signature(_Trip(is_round_trip=False, return_date=None))
    hotel_only = Signature(None, None, date(2027, 3, 1), date(2027, 3, 4))
    flights_one_way = Signature("SFO", "LAX", date(2027, 3, 1), NO_RETURN)
    points = [(at(1), D(1), hotel_only), (at(0), D(2), flights_one_way)]
    assert len(current_run(points, one_way, "hotel")) == 2
    assert not matches(Signature(None, None, date(2027, 3, 2), None), one_way, "hotel")


def test_current_run_empty():
    assert current_run([], trip_signature(_Trip()), "flight") == []


# --- verdict states ---------------------------------------------------------


def test_no_priced_day_says_the_last_check_found_none():
    r = read([None, None])
    assert (r.action, r.chip, r.line) == ("learning", None, "No price in the last check")
    assert r.current is None and r.low is None and r.counted_days == 0 and r.points == []
    assert read([], newest_at=None).line == "Waiting for the first check"


def aged(prices, days=VERDICT_MIN_DAYS):
    """``prices`` as the newest days of a history long enough to judge, flat at its high before them."""
    known = [D(str(p)) for p in prices]
    return [max(known)] * (days - len(known)) + known


def test_little_history_says_how_little_and_makes_no_call():
    five = read([500, 480, 470, 460, 450])
    assert (five.action, five.line, five.counted_days) == ("learning", "Lowest so far, only 5 days tracked", 5)
    assert read([500]).line == "Lowest so far, only 1 day tracked"
    up = read([450, 500])
    assert (up.action, up.line) == ("learning", "$50 above its low so far, only 2 days tracked")
    assert read(aged([500, 450], VERDICT_MIN_DAYS - 1)).action == "learning"
    assert read(aged([500, 450])).action == "buy_now"


def test_current_at_low_is_lowest_with_days_tracked():
    r = read(aged([500, 480, 470, 460, 450]))
    assert (r.action, r.chip, r.line) == ("buy_now", "Buy now", "Lowest in 14 days")
    assert (r.current, r.low, r.high, r.low_on, r.days_tracked) == (D(450), D(450), D(500), NOW.date(), 14)
    assert r.since == at(13)


def test_days_tracked_spans_gaps_inclusive():
    points = [(at(d), D(p), UNKNOWN) for d, p in [(9, 500), (7, 490), (5, 480), (3, 470), (0, 400)]]
    r = read(None, points=points)
    assert r.counted_days == 5
    assert r.days_tracked == 10
    # The sparkline's window is in calendar days too.
    assert r.spark_label == "Cheapest flights, last 10 days: low $400, high $500, now $400"


def test_learning_line_counts_priced_days_not_the_span():
    points = [(at(d), D(p), UNKNOWN) for d, p in [(9, 500), (5, 480), (0, 470)]]
    r = read(None, points=points)
    assert (r.counted_days, r.days_tracked) == (3, 10)
    assert r.line == "Lowest so far, only 3 days tracked"


def test_near_low_exactly_at_three_percent_and_a_cent_over():
    # low 1000: threshold max(30, 25) = 30
    at_edge = read(aged([1000, 1100, 1100, 1100, 1030]))
    assert (at_edge.action, at_edge.chip) == ("good_price", "Good price")
    assert at_edge.line == "$30 above its low of $1,000"
    over = read(aged([1000, 1100, 1100, 1100, "1030.01"]))
    assert over.action == "wait"


def test_near_low_uses_the_25_dollar_floor_on_a_cheap_side():
    # low 200: 3% = 6, floor 25
    ok = read(aged([200, 300, 300, 300, 225]))
    assert ok.action == "good_price"
    over = read(aged([200, 300, 300, 300, "225.01"]))
    assert over.action == "wait"


def test_above_names_the_low_day_and_says_wait():
    r = read(aged([500, 800, 800, 800, 800]))
    assert (r.action, r.chip) == ("wait", "Wait")
    assert r.line == f"$300 above the {at(4):%b} {at(4).day} low of $500"
    assert r.low_on == at(4).date()


def test_low_on_is_the_newest_day_at_the_low():
    r = read(aged([500, 600, 500, 800, 800]))
    assert r.low_on == at(2).date()


def test_wait_becomes_above_low_within_14_days_of_departure():
    prices = aged([500, 800, 800, 800, 800])
    far = read(prices, depart=NOW.date() + timedelta(days=NEAR_DEPARTURE_DAYS + 1))
    near = read(prices, depart=NOW.date() + timedelta(days=NEAR_DEPARTURE_DAYS))
    assert far.action == "wait" and far.chip == "Wait"
    assert near.action == "above_low" and near.chip == "Above its low"
    assert near.line == far.line


def test_current_is_the_newest_snapshot_not_the_day_minimum():
    # Same day: earlier 400, newest 450. Day min feeds low, newest feeds current.
    points = [(at(13 - i), D(600), UNKNOWN) for i in range(13)]
    points += [(at(0, 6), D(400), UNKNOWN), (at(0, 10), D(420), UNKNOWN)]
    r = read(None, points=points)
    assert (r.current, r.low) == (D(420), D(400))
    assert r.action == "good_price"


def test_newer_cheaper_snapshot_lowers_the_day_low():
    points = [(at(13 - i), D(600), UNKNOWN) for i in range(13)]
    points += [(at(0, 6), D(500), UNKNOWN), (at(0, 10), D(400), UNKNOWN)]
    r = read(None, points=points)
    assert (r.current, r.low, r.action) == (D(400), D(400), "buy_now")


def test_newest_snapshot_missing_the_side_leaves_the_last_price_as_history():
    points = run_of([600, 600, 600, 600, 500])
    points.append((at(0, 11), None, UNKNOWN))
    r = read(None, points=points)
    assert (r.current, r.chip, r.line) == (None, None, "No price in the last check")
    assert (r.last_priced_at, r.low) == (at(0), D(500))
    assert r.detail == f"Last price $500, {at(0):%b} {at(0).day}"


# --- Google's band ----------------------------------------------------------

BAND = RouteBandValue("typical", 460, 600)


@pytest.mark.parametrize(
    ("price", "action", "line"),
    [
        (450, "good_price", "Below the usual $460 to $600"),
        (460, "typical", "Within the usual $460 to $600"),
        (601, "wait", "Above the usual $460 to $600"),
    ],
)
def test_from_day_one_the_price_is_judged_against_the_usual_range(price, action, line):
    r = read([price], route=BAND)
    assert (r.action, r.line) == (action, line)
    assert r.detail == "Usual range from Google"


def test_the_range_is_compared_with_this_trips_price_not_googles_level():
    # Google's level is for its cheapest fare, which may be a basic one this trip doesn't track.
    r = read([700], route=RouteBandValue("low", 460, 600))
    assert (r.action, r.line) == ("wait", "Above the usual $460 to $600")


def test_the_level_alone_is_used_when_there_is_no_range():
    low = read([500], route=RouteBandValue("low", None, 400))
    assert (low.action, low.line, low.detail) == ("good_price", "Below the usual fares", "Route level from Google")
    assert read([500], route=RouteBandValue("mystery", None, None)).line == "Lowest so far, only 1 day tracked"


def test_a_high_fare_close_to_departure_is_no_reason_to_wait():
    soon = NOW.date() + timedelta(days=NEAR_DEPARTURE_DAYS)
    assert read([700], route=BAND, depart=soon).action == "learning"
    assert read(aged([800, 700]), route=BAND, depart=soon).action == "good_price"


@pytest.mark.parametrize(
    ("prices", "action", "line"),
    [
        ([500, 450], "buy_now", "Lowest in 14 days, and below the usual $460 to $600"),
        ([700, 500], "buy_now", "Lowest in 14 days, and within the usual $460 to $600"),
        ([800, 700], "wait", "Lowest in 14 days, but above the usual $460 to $600"),
        ([700, 800, 710], "wait", "$10 above its low of $700, but above the usual $460 to $600"),
        ([500, 800, 510], "good_price", "$10 above its low of $500, and within the usual $460 to $600"),
        ([300, 500, 455], "good_price", "$155 above the LOW low of $300, but below the usual $460 to $600"),
        ([400, 800, 700], "wait", "$300 above the LOW low of $400, and above the usual $460 to $600"),
    ],
)
def test_own_history_and_the_usual_range_are_weighed_together(prices, action, line):
    r = read(aged(prices), route=BAND)
    assert (r.action, r.line) == (action, line.replace("LOW", f"{at(2):%b} {at(2).day}"))


def test_hotels_and_a_missing_price_have_no_range():
    hotel = read(aged([800, 700]), kind="hotel", route=BAND)
    assert (hotel.route, hotel.line) == (None, "Lowest in 14 days")
    assert hotel.detail is not None and "Google" not in hotel.detail
    assert read([None], route=BAND).line == "No price in the last check"


def test_half_a_range_is_not_called_the_usual_range():
    r = read([450], route=RouteBandValue("low", 460, None))
    assert (r.line, r.detail) == ("Below the usual fares", "Route level from Google")


def test_a_trip_no_longer_tracked_gets_no_advice():
    r = side_read(
        "trip", run_of(aged([500, 450])), bought=None, route=BAND, depart_date=FAR, newest_at=NOW, now=NOW,
        flight_price=D(450), closed="Tracking is paused",
    )
    assert (r.action, r.chip, r.line, r.current) == ("learning", None, "Tracking is paused", None)
    assert (r.low, r.detail) == (D(450), f"Last total $450, {at(0):%b} {at(0).day}")


def test_a_total_names_the_flights_the_range_is_for():
    def total(prices, flight_price):
        return side_read(
            "trip", run_of(prices), bought=None, route=BAND, depart_date=FAR, newest_at=NOW, now=NOW,
            flight_price=D(flight_price),
        )

    r = total(aged([1500, 1400]), 450)
    assert (r.action, r.line) == ("buy_now", "Lowest in 14 days, and flights are below the usual $460 to $600")
    assert r.spark_label == "Trip total, last 14 days: low $1,400, high $1,500, now $1,400"
    assert total([1400], 700).line == "Flights are above the usual $460 to $600"
    # Flights alone are the whole price, so they need no name.
    assert total([450], 450).line == "Below the usual $460 to $600"


# --- trend ------------------------------------------------------------------


def series(prices, start=date(2026, 12, 1)):
    return [(start + timedelta(days=i), D(str(p))) for i, p in enumerate(prices)]


def test_trend_rising_run_since_the_day_before_the_first_move():
    assert trend(series([500, 400, 410, 430, 460])) == Trend("up", date(2026, 12, 2))


def test_trend_falling_run():
    assert trend(series([300, 500, 480, 450, 400])) == Trend("down", date(2026, 12, 2))


def test_trend_steady_under_both_thresholds_since_the_first_day():
    # 1% of 1000 = 10, $5 floor: moves of 4 and 9 are both under max(1%, 5)
    assert trend(series([1000, 1004, 1000, 1009])) == Trend("flat", date(2026, 12, 1))


def test_trend_threshold_boundary_counts_at_exactly_the_limit():
    assert trend(series([1000, 1010])) == Trend("up", date(2026, 12, 1))
    assert trend(series([1000, "1009.99"])) == Trend("flat", date(2026, 12, 1))
    # $5 floor on a cheap side
    assert trend(series([100, 105])) == Trend("up", date(2026, 12, 1))
    assert trend(series([100, "104.99"])) == Trend("flat", date(2026, 12, 1))


def test_trend_newest_steady_after_a_rise_reports_steady_since_the_rise_ended():
    assert trend(series([100, 200, 201])) == Trend("flat", date(2026, 12, 2))


def test_trend_needs_two_days():
    assert trend([]) is None
    assert trend(series([500])) is None


def test_detail_leads_with_trend_and_since_day_word():
    r = read([500, 400, 410, 430, 460])
    assert r.trend == "up"
    assert r.trend_since == at(3).date()
    assert r.detail == f"Rising since {day_word(at(3).date(), NOW.date())}"
    assert read([500, 400]).detail is not None and read([500, 400]).detail.startswith("Falling since")
    assert read([500, 500, 500]).detail is not None and read([500, 500, 500]).detail.startswith("Steady since")
    assert read([500]).trend is None and read([500]).detail is None


# --- day_word / stale -------------------------------------------------------


def test_day_word_uses_weekday_within_six_days_then_month_day():
    today = date(2026, 12, 10)  # Thursday
    assert day_word(today - timedelta(days=6), today) == "Fri"
    assert day_word(today - timedelta(days=7), today) == "Dec 3"
    assert day_word(today, today) == "Thu"
    assert day_word(date(2026, 11, 28), today) == "Nov 28"


def test_stale_at_36h_boundary_and_last_checked_detail():
    fresh = read([500, 800, 800, 800, 800], newest_at=NOW - timedelta(hours=35))
    stale = read([500, 800, 800, 800, 800], newest_at=NOW - timedelta(hours=37))
    exactly = read([500, 800, 800, 800, 800], newest_at=NOW - timedelta(hours=36))
    assert not fresh.stale and not exactly.stale and stale.stale
    stamp = NOW - timedelta(hours=37)
    assert stale.detail is not None and stale.detail.endswith(f"Last checked {stamp:%b} {stamp.day}")
    assert fresh.detail is None or "Last checked" not in fresh.detail


def test_stale_with_naive_newest_at_and_none_newest_at():
    naive = (NOW - timedelta(hours=40)).replace(tzinfo=None)
    assert read([500], newest_at=naive).stale
    r = read([500], newest_at=None)
    assert not r.stale


def test_stale_alone_makes_the_detail_line():
    r = read([None], newest_at=NOW - timedelta(days=3))
    stamp = NOW - timedelta(days=3)
    assert r.detail == f"Last checked {stamp:%b} {stamp.day}"


# --- bought -----------------------------------------------------------------


def _bought(kind="flight", price="1488.50"):
    return BoughtSide(
        id=uuid.uuid4(),
        kind=kind,
        price=D(price),
        purchased_on=date(2026, 12, 1),
        label="secret label",
        offer_key=None,
        created_at=NOW,
    )


def test_bought_side_is_booked_with_no_chip_and_no_points_even_with_history():
    r = read([500, 480, 470, 460, 450], bought=_bought(), route=BAND)
    assert (r.action, r.chip, r.line) == ("booked", None, "Booked · $1,488.50")
    assert r.paid == D("1488.50")
    assert r.points == [] and r.spark_label is None and r.detail is None
    assert r.current is None and r.low is None and r.route is None and not r.stale
    assert r.kind == "flight"


# --- sparkline ----------------------------------------------------------------


def test_sparkline_is_capped_at_thirty_days_and_prices_are_floats():
    r = read(list(range(1000, 1000 - 40, -1)))
    assert len(r.points) == SPARK_DAYS == 30
    assert all(isinstance(price, float) for _, price in r.points)
    assert r.points[-1] == (NOW.date(), 961.0)
    assert r.points[0][0] == (NOW - timedelta(days=29)).date()
    assert r.counted_days == 40


def test_spark_label_describes_the_window():
    r = read([500, 480, 470, 460, 450])
    assert r.spark_label == "Cheapest flights, last 5 days: low $450, high $500, now $450"
    h = read([500, 480], kind="hotel")
    assert h.spark_label == "Cheapest hotel, last 2 days: low $480, high $500, now $480"


def test_fewer_than_two_points_gives_no_sparkline_or_label():
    r = read([500])
    assert r.points == [] and r.spark_label is None
    assert r.current == D(500)


# --- latest_route_band ----------------------------------------------------------


def _blob(level="low"):
    return {"price_level": level, "typical_low": 300, "typical_high": 400, "history": []}


def test_latest_route_band_picks_newest_with_insights():
    snaps = [(at(2), _blob("typical")), (at(1), _blob("low")), (at(0), None)]
    assert latest_route_band(snaps, at(0)) == RouteBandValue("low", 300, 400)


def test_latest_route_band_48h_boundary():
    newest = NOW
    assert latest_route_band([(newest - timedelta(hours=48), _blob())], newest) is not None
    assert latest_route_band([(newest - timedelta(hours=48, seconds=1), _blob())], newest) is None


def test_latest_route_band_skips_malformed_blob_and_handles_naive_and_empty():
    snaps = [(at(1), _blob("typical")), (at(0), {"typical_low": "not-a-number"})]
    assert latest_route_band(snaps, at(0)) == RouteBandValue("typical", 300, 400)
    naive = [(at(1).replace(tzinfo=None), _blob())]
    assert latest_route_band(naive, at(0)) is not None
    assert latest_route_band([], NOW) is None
    assert latest_route_band([(at(0), {"price_level": 5})], NOW) is None


def test_current_run_stops_at_a_different_basis_key():
    trip = trip_signature(_Trip(), basis_key="k2")
    sig = trip_signature(_Trip())
    k1 = Signature(sig.origin, sig.destination, sig.depart, sig.return_, basis_key="k1")
    k2 = Signature(sig.origin, sig.destination, sig.depart, sig.return_, basis_key="k2")
    legacy = Signature(sig.origin, sig.destination, sig.depart, sig.return_)
    points = [(at(3), D(1), legacy), (at(2), D(2), k1), (at(1), D(3), k2), (at(0), D(4), k2)]
    assert [p[1] for p in current_run(points, trip, "flight")] == [D(3), D(4)]
    # Hotels ignore the flight basis.
    assert [p[1] for p in current_run(points, trip, "hotel")] == [D(1), D(2), D(3), D(4)]


def test_basis_key_must_match_when_either_side_has_one():
    sig = trip_signature(_Trip())
    keyed = Signature(sig.origin, sig.destination, sig.depart, sig.return_, basis_key="k1")
    assert not matches(sig, trip_signature(_Trip(), basis_key="k1"), "flight")
    assert not matches(keyed, sig, "flight")
    assert matches(keyed, trip_signature(_Trip(), basis_key="k1"), "flight")
    assert matches(sig, sig, "flight")


def test_snapshot_signature_carries_the_basis_key():
    assert snapshot_signature({}, [], basis_key="k9").basis_key == "k9"
    assert snapshot_signature({}, []).basis_key is None


# --- Hotel stay dates (multi-city) -------------------------------------------

MAY4, MAY5, MAY10, MAY18 = date(2027, 5, 4), date(2027, 5, 5), date(2027, 5, 10), date(2027, 5, 18)


def test_a_snapshot_reads_its_stay_from_the_hotel_search_url():
    raw = {"hotels": {"searchUrl": "https://skiplagged.com/hotels/tokyo/2027-05-05/2027-05-10"}}

    sig = snapshot_signature(raw, [])

    assert (sig.check_in, sig.check_out) == (MAY5, MAY10)


def test_a_trip_signature_carries_the_stay_it_is_given():
    sig = trip_signature(_Trip(), stay=(MAY5, MAY10))

    assert (sig.check_in, sig.check_out) == (MAY5, MAY10)


def test_hotels_match_on_the_stay_not_the_flight_dates():
    trip = Signature("SFO", "NRT", MAY4, MAY18, check_in=MAY5, check_out=MAY10)
    same_stay = Signature("SFO", "NRT", MAY4, MAY18, check_in=MAY5, check_out=MAY10)
    other_stay = Signature("SFO", "NRT", MAY4, MAY18, check_in=MAY4, check_out=MAY18)

    assert matches(same_stay, trip, "hotel")
    assert not matches(other_stay, trip, "hotel")


def test_a_snapshot_without_a_stay_falls_back_to_its_dates():
    trip = Signature("SFO", "HNL", MAY4, MAY18, check_in=MAY4, check_out=MAY18)

    assert matches(Signature("SFO", "HNL", MAY4, MAY18), trip, "hotel")
    assert not matches(Signature("SFO", "HNL", MAY5, MAY18), trip, "hotel")


def test_a_snapshot_reads_the_stay_it_recorded():
    raw = {"hotels": {"provider": "skiplagged", "check_in": "2027-05-05", "check_out": "2027-05-10"}}

    sig = snapshot_signature(raw, [])

    assert (sig.check_in, sig.check_out) == (MAY5, MAY10)


def test_a_snapshot_that_recorded_no_stay_was_priced_for_the_flight_dates():
    unknown = Signature(None, "NRT", None, None)
    # Multi-city: ``return_`` is NO_RETURN, so only ``last_date`` knows the last flight.
    default = Signature("SFO", "NRT", MAY4, NO_RETURN, check_in=MAY4, check_out=MAY18, last_date=MAY18)
    own_check_in = dataclasses.replace(default, check_in=MAY5)
    own_check_out = dataclasses.replace(default, check_out=MAY10)

    assert matches(unknown, default, "hotel")
    assert matches(dataclasses.replace(unknown, return_=NO_RETURN), default, "hotel")
    assert not matches(unknown, own_check_in, "hotel")
    assert not matches(unknown, own_check_out, "hotel")


def test_a_check_without_hotels_is_a_gap_in_a_stay_series_not_its_end():
    trip = Signature("SFO", "NRT", MAY4, MAY18, check_in=MAY5, check_out=MAY10, last_date=MAY18)
    unrecorded = Signature("SFO", "NRT", MAY4, MAY18)
    recorded = dataclasses.replace(unrecorded, check_in=MAY5, check_out=MAY10)
    points = [
        (datetime(2027, 1, day, tzinfo=UTC), price, sig)
        for day, price, sig in (
            (1, Decimal(900), unrecorded),
            (2, Decimal(500), recorded),
            (3, None, unrecorded),
            (4, Decimal(510), recorded),
        )
    ]

    assert [p[1] for p in current_run(points, trip, "hotel")] == [Decimal(500), None, Decimal(510)]
