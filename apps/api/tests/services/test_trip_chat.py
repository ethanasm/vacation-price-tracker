"""What the assistant is told about the trip a message was sent from."""

from datetime import date
from decimal import Decimal

import pytest
from app.core.constants import TripStatus
from app.models.trip_prefs import TripHotelPrefs
from app.schemas.insights import SparkPoint
from app.services.trip_chat import trip_focus, week_line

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
