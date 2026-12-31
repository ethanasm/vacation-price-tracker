"""What the assistant is told about the trip a message was sent from."""

import json
from datetime import date
from decimal import Decimal

import pytest
from app.core.config import settings
from app.core.constants import TripStatus
from app.models.trip_prefs import TripHotelPrefs
from app.schemas.insights import SparkPoint
from app.services import insights_loader
from app.services.chat import trim_tool_result
from app.services.insights_loader import insight_cards
from app.services.trip_chat import daily_prices, price_facts, trip_focus, week_line
from app.tools import ListTripsTool

from tests.services.test_insights_loader import (  # noqa: F401  (redis is a fixture)
    NOW,
    ROUTE_LOW,
    build,
    buy,
    card,
    daily,
    make_trip,
    make_user,
    redis,
)


def points(*pairs):
    return [SparkPoint(day=date(2027, 1, day), price=price) for day, price in pairs]


@pytest.mark.parametrize(
    ("series", "expected"),
    [
        (points((1, 500), (4, 480), (5, 470), (11, 420)), "Total: $480 on January 4, 2027, $420 on January 11, 2027 ($60 less)"),
        # Tracked for less than a week: against the first day.
        (points((9, 400), (11, 450)), "Total: $400 on January 9, 2027, $450 on January 11, 2027 ($50 more)"),
        (points((4, 400), (11, 400.4)), "Total: no change, $400.40 on January 11, 2027"),
        (points((11, 400)), "Total: no earlier price to compare"),
        ([], "Total: no earlier price to compare"),
    ],
)
def test_week_line(series, expected):
    assert week_line("Total", series) == expected


def test_week_line_ends_at_the_newest_check_not_the_days_lowest():
    line = week_line("Total", points((4, 480), (11, 500)), Decimal(600))
    assert line == "Total: $480 on January 4, 2027, $600 on January 11, 2027 ($120 more)"


async def test_a_paused_trip_is_told_as_paused(test_session, redis):  # noqa: F811
    me = await make_user(test_session)
    trip = await make_trip(test_session, me, status=TripStatus.PAUSED)
    await daily(test_session, trip, [400] * 13 + [300], [200] * 14, route=ROUTE_LOW)

    text = await trip_focus(test_session, trip, now=NOW)
    assert "- Total: Tracking is paused. Last total $500" in text
    assert "Buy now" not in text


async def test_the_assistant_gets_the_verdict_the_page_shows(test_session, redis):  # noqa: F811
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400] * 13 + [300], [200] * 14, route=ROUTE_LOW)

    text = await trip_focus(test_session, trip, now=NOW)
    verdict = card(await build(test_session, me), trip).verdict
    assert f"- Total: {verdict.chip}. {verdict.line}" in text
    assert str(trip.id) in text
    assert "- Flights: $400 on" in text
    assert "($100 less)" in text
    assert "- Hotel: no change, $200" in text


async def test_a_bought_side_is_told_as_booked_and_has_no_week(test_session, redis):  # noqa: F811
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    test_session.add(TripHotelPrefs(trip_id=trip.id, picked_hotel_key="h1:ritz", picked_hotel_name="Ritz"))
    await test_session.commit()
    await daily(test_session, trip, [400, 390, 380], [250, 240, 230])
    await buy(test_session, trip, "flight")
    await test_session.refresh(trip)

    text = await trip_focus(test_session, trip, now=NOW)
    assert "Picked hotel: Ritz" in text
    week = text.split("Prices over the last week of checks:")[1]
    assert "Flights" not in week

    await buy(test_session, trip, "hotel")
    await test_session.refresh(trip)
    assert "Nothing is left to track." in await trip_focus(test_session, trip, now=NOW)


async def test_each_price_reaches_the_model_finished(test_session, redis):  # noqa: F811
    """The three mistakes seen in real replies: an old price as today's, a false low, a sum to work out."""
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [4000, 4100, 4090, 4080, 4070, 4060, 4055, 4050, 4060, 4065], [622] * 7 + [605, 610, 622])

    facts = price_facts(found := card(await build(test_session, me), trip))
    assert facts["advice"].startswith("Still learning. $65 above its low so far, only 10 days tracked")
    assert facts["prices"]["total"] == {
        "now": "$4,687",
        "last_priced_on": "January 5, 2027",
        "lowest_seen": "$4,622 on December 27, 2026",
        "now_against_lowest": "$65 above the lowest seen",
        "highest_seen": "$4,722",
        "days_with_a_price": 10,
        "past_week": "$4,712 on December 29, 2026, $4,687 on January 5, 2027 ($25 less)",
    }
    assert facts["prices"]["hotel"]["lowest_seen"] == "$605 on January 3, 2027"
    assert list(facts["prices"]) == ["total", "flights", "hotel"]
    lines = daily_prices(found)
    assert lines[0] == "January 5, 2027: total $4,687, flights $4,065, hotel $622"
    assert lines[-1] == "December 27, 2026: total $4,622, flights $4,000, hotel $622"
    assert len(lines) == 10


async def test_the_lowest_price_says_so(test_session, redis):  # noqa: F811
    me = await make_user(test_session)
    trip = await make_trip(test_session, me, track_hotels=False)
    await daily(test_session, trip, [400, 390], [None, None])
    facts = price_facts(card(await build(test_session, me), trip))
    assert list(facts["prices"]) == ["flights"]
    assert facts["prices"]["flights"]["now_against_lowest"] == "this is the lowest seen"


async def test_a_paused_trips_last_price_is_not_todays(test_session, redis):  # noqa: F811
    me = await make_user(test_session)
    trip = await make_trip(test_session, me, status=TripStatus.PAUSED)
    await daily(test_session, trip, [400, 390], [200, 200])
    [paused] = await insight_cards(test_session, [trip], now=NOW)
    facts = price_facts(paused)
    assert facts["advice"].startswith("Tracking is paused. Last total $590")
    assert facts["prices"]["total"]["now"] is None
    assert "past_week" not in facts["prices"]["total"]


async def test_a_trip_never_checked_has_no_prices(test_session, redis):  # noqa: F811
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    [new] = await insight_cards(test_session, [trip], now=NOW)
    assert price_facts(new)["prices"]["total"] == {"now": None}
    assert daily_prices(new) == []


async def test_one_day_of_prices_is_still_listed(test_session, redis):  # noqa: F811
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400], [200])
    [first] = await insight_cards(test_session, [trip], now=NOW)
    assert daily_prices(first) == ["January 5, 2027: total $600, flights $400, hotel $200"]


async def test_days_without_a_price_are_not_counted(test_session, redis):  # noqa: F811
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400, None, None, 390], [200] * 4)
    [gaps] = await insight_cards(test_session, [trip], now=NOW)
    facts = price_facts(gaps)
    assert facts["prices"]["total"]["days_with_a_price"] == 2
    assert "only 2 days tracked" in facts["advice"]


async def test_a_total_without_the_flights_is_not_called_the_total(test_session, redis, monkeypatch):  # noqa: F811
    """With multi-city pricing off, such a trip's flights aren't checked and its verdict is the hotel's."""
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [None, None], [200, 190])

    async def paused(_session, trips):
        return {}, frozenset(trip.id for trip in trips)

    monkeypatch.setattr(insights_loader, "_current_shapes", paused)
    [found] = await insight_cards(test_session, [trip], now=NOW)
    for facts in (price_facts(found), price_facts(found, brief=True)):
        assert list(facts["prices"]) == ["flights", "hotel"]
        assert facts["prices"]["flights"]["now"] is None
        assert facts["prices"]["hotel"]["now"] == "$190"


async def test_every_trip_a_user_can_have_reaches_the_model(test_session, redis, monkeypatch):  # noqa: F811
    """A list too long for the model is cut, and the advice would then skip those trips."""
    me = await make_user(test_session)
    for number in range(settings.max_trips_per_user):
        trip = await make_trip(test_session, me, f"A fairly long trip name, number {number}")
        await daily(test_session, trip, [4000 + 10 * day for day in range(16)], [1622] * 16, route=ROUTE_LOW)
        if number % 2:
            await buy(test_session, trip, "hotel")
    long_route = "SFO → NRT → KIX → HKG → SIN → BKK → SFO"
    monkeypatch.setattr("app.tools.list_trips.route_text", lambda trip, shape: long_route)
    result = await ListTripsTool().execute({}, str(me.id), test_session)
    seen = json.loads(trim_tool_result(result.data, settings.chat_tool_result_max_chars))
    assert [trip["id"] for trip in seen["trips"]] == [trip["id"] for trip in result.data["trips"]]
    assert len(seen["trips"]) == settings.max_trips_per_user


async def test_a_trip_checked_once_then_paused_still_lists_that_day(test_session, redis):  # noqa: F811
    me = await make_user(test_session)
    trip = await make_trip(test_session, me, status=TripStatus.PAUSED)
    await daily(test_session, trip, [400], [200])
    [paused] = await insight_cards(test_session, [trip], now=NOW)
    assert daily_prices(paused) == ["January 5, 2027: total $600, flights $400, hotel $200"]


async def test_trip_focus_and_price_facts_scope_usual_range_to_flights_only(test_session, redis):  # noqa: F811
    """Combined flight+hotel trips expose individual current prices and scope Google's usual range to flights."""
    from app.core.prompts import TRAVEL_ASSISTANT_PROMPT

    me = await make_user(test_session)
    trip = await make_trip(test_session, me, "San Diego · May 10–14")
    typical_route = {"price_level": "typical", "typical_low": 410, "typical_high": 770}
    await daily(test_session, trip, [414], [345], route=typical_route)

    text = await trip_focus(test_session, trip, now=NOW)
    assert "- Total (flights + hotel): $759" in text
    assert "- Flights: $414" in text
    assert "- Hotel: $345" in text
    assert "Google's usual range applies to flights only ($414), not the combined flights + hotel total ($759)." in text

    [found] = await insight_cards(test_session, [trip], now=NOW)
    facts = price_facts(found)
    assert facts["usual_range_scope"] == "Google's usual range applies to flights only, not the combined flights + hotel total."
    assert "Flight-only usual range from Google" in facts["advice"]
    brief_facts = price_facts(found, brief=True)
    assert brief_facts["usual_range_scope"] == "flights_only"
    assert "Flight-only usual range from Google" in brief_facts["advice"]

    # Flights-only trips omit the combined-total note.
    flights_only = await make_trip(test_session, me, "Flights only", track_hotels=False)
    await daily(test_session, flights_only, [414], [None], route=typical_route)
    flights_only_text = await trip_focus(test_session, flights_only, now=NOW)
    assert "- Flights: $414" in flights_only_text
    assert "not the combined flights + hotel total" not in flights_only_text
    [flights_card] = await insight_cards(test_session, [flights_only], now=NOW)
    assert "usual_range_scope" not in price_facts(flights_card)

    assert "Google's usual price range applies to flights only" in TRAVEL_ASSISTANT_PROMPT


async def test_trip_focus_omits_combined_total_when_flights_paused(test_session, redis, monkeypatch):  # noqa: F811
    """A hotel-only verdict when flights are paused must not be labelled Total (flights + hotel)."""
    me = await make_user(test_session)
    trip = await make_trip(test_session, me, "Multi-city paused")
    await daily(test_session, trip, [None, None], [345, 345])

    async def paused(_session, trips):
        return {}, frozenset(t.id for t in trips)

    monkeypatch.setattr(insights_loader, "_current_shapes", paused)
    text = await trip_focus(test_session, trip, now=NOW)
    assert "- Hotel: $345" in text
    assert "Total (flights + hotel)" not in text
