"""What the assistant knows about a trip's prices.

The verdict is the one the trip page and the trips list show, so the assistant
can't advise something else. The current price, the low and the week's change are
worked out here: given a list of past prices, the model took an old one for
today's, or another trip's.
"""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.trip import Trip
from app.models.trip_prefs import TripHotelPrefs
from app.schemas.insights import SideInsight, SparkPoint, TripInsight
from app.services.insights_loader import insight_cards
from app.services.purchases import format_money

WEEK = timedelta(days=7)

_NAMES = {"trip": "Total", "flight": "Flights", "hotel": "Hotel"}

_HOW_TO_ANSWER = """How to answer about this trip:
- "Should I book now?": lead with the verdict's advice in your own words, then the prices behind it. \
Don't contradict it. With too few days tracked, say it is too early to tell. \
When the verdict says tracking is paused, the departure date has passed or a price is missing, say that and give no advice.
- "What changed this week?": use the week lines below. Name which side moved and by how much.
- Google's usual price range applies to flights only, never to a combined flight-and-hotel total. On a trip tracking both flights and a hotel, compare only the flight price against Google's usual range and state the combined total separately without claiming the total is within or matches Google's usual range.
- Never predict where a price will go or whether waiting would help: say you can't tell. Never invent a price that is not here or in a tool result.
- Nothing is booked in this app: the user books with the airline or hotel, then marks it as booked here."""


def _day(day: date) -> str:
    # With its year: the model once made one up.
    return f"{day:%B} {day.day}, {day.year}"


def week_line(name: str, points: list[SparkPoint], current: Decimal | None = None) -> str:
    """How a price moved over the last week of checks, or that there is nothing to compare.

    ``points`` hold each day's lowest price; ``current`` is the newest check's,
    which the verdict judges, so it stands for the last day.
    """
    if len(points) < 2:
        return f"{name}: no earlier price to compare"
    now = points[-1]
    week_ago = now.day - WEEK
    before = next((point for point in reversed(points) if point.day <= week_ago), points[0])
    price = current if current is not None else Decimal(str(now.price))
    change = price - Decimal(str(before.price))
    was = f"{format_money(Decimal(str(before.price)))} on {_day(before.day)}"
    is_now = f"{format_money(price)} on {_day(now.day)}"
    if abs(change) < 1:
        return f"{name}: no change, {is_now}"
    return f"{name}: {was}, {is_now} ({format_money(abs(change))} {'less' if change < 0 else 'more'})"


def _read_line(side: SideInsight) -> str:
    return f"- {_NAMES[side.kind]}: {_advice(side)}"


def _advice(side: SideInsight, *, flight_only_range: bool = False) -> str:
    chip = f"{side.chip}. " if side.chip else ""
    detail_text = side.detail
    if flight_only_range and detail_text:
        detail_text = detail_text.replace("Usual range from Google", "Flight-only usual range from Google").replace(
            "Route level from Google", "Flight-only route level from Google"
        )
    detail = f". {detail_text}" if detail_text else ""
    return f"{chip}{side.line}{detail}"


def _side_facts(side: SideInsight) -> dict[str, Any]:
    """One price as finished text, so there is nothing left for the model to pick or subtract."""
    facts: dict[str, Any] = {"now": None if side.current is None else format_money(side.current)}
    if side.last_priced_at is not None:
        facts["last_priced_on"] = _day(side.last_priced_at)
    if side.low is None or side.low_on is None or side.high is None:
        return facts
    facts["lowest_seen"] = f"{format_money(side.low)} on {_day(side.low_on)}"
    if side.current is not None:
        above = side.current - side.low
        facts["now_against_lowest"] = (
            f"{format_money(above)} above the lowest seen" if above > 0 else "this is the lowest seen"
        )
    facts["highest_seen"] = format_money(side.high)
    facts["days_with_a_price"] = side.counted_days
    if side.current is not None:
        facts["past_week"] = week_line("", side.points, side.current).removeprefix(": ")
    return facts


def _priced_sides(card: TripInsight) -> dict[str, SideInsight]:
    """What the trip is still priced for: the total and both sides, or the one side left."""
    sides = {
        name: side
        for name, side in (("flights", card.flights), ("hotel", card.hotels))
        if side is not None and side.action != "booked"
    }
    if card.verdict is None or len(sides) < 2:
        return sides
    # The total is priced only when every side it covers is. A total beside an unpriced
    # side leaves that side out (flights not being checked), so it isn't the trip's.
    total = card.verdict
    if any(
        (total.current is not None and side.current is None) or (total.low is not None and side.low is None)
        for side in sides.values()
    ):
        return sides
    return {"total": card.verdict, **sides}


# What comparing trips needs. Ten trips with every fact don't fit in a tool result
# (``CHAT_TOOL_RESULT_MAX_CHARS``), and the ones cut would be left out of the advice.
_BRIEF = ("now", "lowest_seen", "past_week")


def price_facts(card: TripInsight, *, brief: bool = False) -> dict[str, Any]:
    """A trip's prices and the advice its page shows, for the assistant's tools.

    ``brief`` keeps the total alone, or each side when there is no total.
    """
    if card.verdict is None:
        return {"advice": f"{card.headline}. Nothing is left to track."}
    priced = _priced_sides(card)
    has_combined_flight_range = (
        "total" in priced and "flights" in priced and "hotel" in priced and card.verdict.route is not None
    )
    prices = {name: _side_facts(side) for name, side in priced.items()}
    if brief:
        prices = {
            name: {key: facts[key] for key in _BRIEF if key in facts}
            for name, facts in prices.items()
            if name == "total" or "total" not in prices
        }
    result: dict[str, Any] = {
        "advice": _advice(card.verdict, flight_only_range=has_combined_flight_range),
        "prices": prices,
    }
    if has_combined_flight_range:
        result["usual_range_scope"] = (
            "flights_only"
            if brief
            else "Google's usual range applies to flights only, not the combined flights + hotel total."
        )
    return result


def daily_prices(card: TripInsight) -> list[str]:
    """Each day's lowest prices, newest first, one line a day: ``December 28, 2026: total $749``."""
    by_day: dict[date, list[str]] = {}
    for name, side in _priced_sides(card).items():
        points = [(point.day, Decimal(str(point.price))) for point in side.points]
        # A card draws no line through a single day, so it holds no points for it.
        if not points and side.low is not None and side.low_on is not None:
            points = [(side.low_on, side.low)]
        for day, price in points:
            by_day.setdefault(day, []).append(f"{name} {format_money(price)}")
    return [f"{_day(day)}: {', '.join(by_day[day])}" for day in sorted(by_day, reverse=True)]


def _current_price_lines(priced: dict[str, SideInsight]) -> list[str]:
    """Current price lines for the open trip, only calling it a combined total when both sides are priced."""
    lines: list[str] = []
    if "total" in priced and priced["total"].current is not None:
        lines.append(f"- Total (flights + hotel): {format_money(priced['total'].current)}")
    for key in ("flights", "hotel"):
        side = priced.get(key)
        if side is not None and side.current is not None:
            lines.append(f"- {_NAMES[side.kind]}: {format_money(side.current)}")
    return lines


def _range_scope_note(card: TripInsight, priced: dict[str, SideInsight]) -> str | None:
    """Clarify that Google's usual range covers flights only on combined flight+hotel trips."""
    if "total" not in priced or card.verdict is None or card.verdict.route is None:
        return None
    flight_now = format_money(card.flights.current) if card.flights and card.flights.current is not None else None
    total_now = format_money(card.verdict.current) if card.verdict.current is not None else None
    if flight_now and total_now:
        return (
            f"Note: Google's usual range applies to flights only ({flight_now}), "
            f"not the combined flights + hotel total ({total_now})."
        )
    return "Note: Google's usual range applies to flights only, not the combined flights + hotel total."


async def trip_focus(session: AsyncSession, trip: Trip, *, now: datetime | None = None) -> str:
    """The system prompt's section on the trip the user has open."""
    [card] = await insight_cards(session, [trip], now=now or datetime.now(UTC))
    picked_hotel = (
        await session.execute(select(TripHotelPrefs.picked_hotel_name).where(TripHotelPrefs.trip_id == trip.id))
    ).scalar_one_or_none()

    parts = [
        "\n### The trip the user has open",
        f"A question that names no trip is about this one: **{trip.name}** (ID: `{trip.id}`).",
        _HOW_TO_ANSWER,
    ]
    if card.verdict is None:
        parts.append(f"\n{card.headline}. Nothing is left to track.")
        return "\n".join(parts)
    if trip.track_hotels and picked_hotel:
        parts.append(f"\nPicked hotel: {picked_hotel}")
    # With one side tracked, its read says the same as the total's.
    sides = [side for side in (card.flights, card.hotels) if side is not None]
    priced = _priced_sides(card)
    current_lines = _current_price_lines(priced)
    if current_lines:
        parts += ["\nCurrent prices:", *current_lines]

    parts += ["\nVerdict shown on the page:", _read_line(card.verdict)]
    if len(sides) > 1:
        parts += [_read_line(side) for side in sides]
    if scope_note := _range_scope_note(card, priced):
        parts.append(scope_note)
    parts.append("\nPrices over the last week of checks:")
    shown = [card.verdict, *(side for side in sides if len(sides) > 1 and side.action != "booked")]
    parts += [f"- {week_line(_NAMES[side.kind], side.points, side.current)}" for side in shown]
    return "\n".join(parts)
