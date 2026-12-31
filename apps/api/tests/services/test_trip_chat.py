"""What the assistant is told about the trip a message was sent from."""

from datetime import date
from decimal import Decimal

import pytest
from app.core.constants import TripStatus
from app.models.trip_prefs import TripHotelPrefs
from app.schemas.insights import SparkPoint
from app.services.insights_loader import insight_cards
from app.services.trip_chat import daily_prices, price_facts, trip_focus, week_line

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
        (points((1, 500), (4, 480), (5, 470), (11, 420)), "Total: $480 on January 4, $420 on January 11 ($60 less)"),
        # Tracked for less than a week: against the first day.
        (points((9, 400), (11, 450)), "Total: $400 on January 9, $450 on January 11 ($50 more)"),
        (points((4, 400), (11, 400.4)), "Total: no change, $400.40 on January 11"),
        (points((11, 400)), "Total: no earlier price to compare"),
        ([], "Total: no earlier price to compare"),
    ],
)
def test_week_line(series, expected):
    assert week_line("Total", series) == expected


def test_week_line_ends_at_the_newest_check_not_the_days_lowest():
    line = week_line("Total", points((4, 480), (11, 500)), Decimal(600))
    assert line == "Total: $480 on January 4, $600 on January 11 ($120 more)"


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
        "last_priced_on": "January 5",
        "lowest_seen": "$4,622 on December 27",
        "now_against_lowest": "$65 above the lowest seen",
        "highest_seen": "$4,722",
        "days_tracked": 10,
        "past_week": "$4,712 on December 29, $4,687 on January 5 ($25 less)",
    }
    assert facts["prices"]["hotel"]["lowest_seen"] == "$605 on January 3"
    assert list(facts["prices"]) == ["total", "flights", "hotel"]
    lines = daily_prices(found)
    assert lines[0] == "January 5: total $4,687, flights $4,065, hotel $622"
    assert lines[-1] == "December 27: total $4,622, flights $4,000, hotel $622"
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
