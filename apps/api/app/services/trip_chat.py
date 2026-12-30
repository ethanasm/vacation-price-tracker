"""What the assistant knows about the trip a chat message was sent from.

The verdict is the one the trip page and the trips list show, so the assistant
can't advise something else, and the week's change is worked out here rather
than by the model.
"""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.trip import Trip
from app.models.trip_prefs import TripHotelPrefs
from app.schemas.insights import SideInsight, SparkPoint
from app.services.insights_loader import insight_cards
from app.services.purchases import format_money

WEEK = timedelta(days=7)

_NAMES = {"trip": "Total", "flight": "Flights", "hotel": "Hotel"}

_HOW_TO_ANSWER = """How to answer about this trip:
- "Should I book now?": lead with the verdict's advice in your own words, then the prices behind it. \
Don't contradict it. With too few days tracked, say it is too early to tell. \
When the verdict says tracking is paused, the departure date has passed or a price is missing, say that and give no advice.
- "What changed this week?": use the week lines below. Name which side moved and by how much.
- Never predict where a price will go, and never invent a price that is not here or in a tool result.
- Nothing is booked in this app: the user books with the airline or hotel, then marks it as booked here."""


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
    was = f"{format_money(Decimal(str(before.price)))} on {before.day:%B} {before.day.day}"
    is_now = f"{format_money(price)} on {now.day:%B} {now.day.day}"
    if abs(change) < 1:
        return f"{name}: no change, {is_now}"
    return f"{name}: {was}, {is_now} ({format_money(abs(change))} {'less' if change < 0 else 'more'})"


def _read_line(side: SideInsight) -> str:
    chip = f"{side.chip}. " if side.chip else ""
    detail = f". {side.detail}" if side.detail else ""
    return f"- {_NAMES[side.kind]}: {chip}{side.line}{detail}"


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
    parts += ["\nVerdict shown on the page:", _read_line(card.verdict)]
    if len(sides) > 1:
        parts += [_read_line(side) for side in sides]
    parts.append("\nPrices over the last week of checks:")
    shown = [card.verdict, *(side for side in sides if len(sides) > 1 and side.action != "booked")]
    parts += [f"- {week_line(_NAMES[side.kind], side.points, side.current)}" for side in shown]
    return "\n".join(parts)
