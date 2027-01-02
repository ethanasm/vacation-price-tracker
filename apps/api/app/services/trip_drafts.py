"""Trips whose prices are being reviewed before they are tracked.

A draft is a paused trip with a :class:`TripDraft` row beside it. So it is priced,
picked and read like any other, its picks live on the server, and it takes no place
in a plan. Everything that lists trips leaves it out with :data:`NOT_A_DRAFT`.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import TripStatus
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_draft import TripDraft
from app.models.trip_leg import TripLeg
from app.models.trip_prefs import TripHotelPrefs
from app.services.temporal import price_check_running
from app.services.trip_legs import load_live

logger = logging.getLogger(__name__)

NOT_A_DRAFT = Trip.id.notin_(select(TripDraft.trip_id))  # type: ignore[attr-defined]

LASTS = timedelta(hours=24)
#: From its arrival. Both apps promise this.
PINPOINTS_LASTS = timedelta(minutes=30)
#: Prices this new are the trip's first ones, so tracking it asks for none.
FRESH = timedelta(hours=6)
#: A check says it runs within seconds of being started.
_STARTING = timedelta(seconds=10)
#: With Temporal not answering, a check older than this has most likely failed.
_LONGEST_CHECK = timedelta(minutes=3)

CheckState = Literal["running", "done", "failed", "not_started"]


def aware(value: datetime) -> datetime:
    """SQLite, used in tests, drops the time zone."""
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def placeholder_name() -> str:
    """The trip's own name while it is a draft: names are unique per user, and the wanted one may be taken."""
    return f"draft:{uuid.uuid4()}"


def ends_at(source: str, now: datetime, asked: datetime | None) -> datetime:
    """When a new draft ends. Pinpoints' half hour began when its link was opened."""
    limit = now + (LASTS if source == "vpt" else PINPOINTS_LASTS)
    return min(limit, asked) if asked is not None else limit


async def newest_check(session: AsyncSession, trip_id: uuid.UUID) -> datetime | None:
    newest = select(func.max(PriceSnapshot.created_at)).where(PriceSnapshot.trip_id == trip_id)
    found = (await session.execute(newest)).scalar_one()
    return aware(found) if found is not None else None


async def answered_at(session: AsyncSession, draft: TripDraft) -> datetime | None:
    """When the draft as it is now was priced. None while its newest prices are for what it was before."""
    if draft.searched_at is None or draft.start_failed:
        return None
    checked = await newest_check(session, draft.trip_id)
    return checked if checked is not None and checked > aware(draft.searched_at) else None


async def check_state(session: AsyncSession, draft: TripDraft, now: datetime) -> CheckState:
    """Where the check of the draft as it is now stands, a new pick's included."""
    if draft.searched_at is None:
        return "not_started"
    if draft.start_failed:
        return "failed"
    # Asked before the snapshots are read: a check that has ended by now has saved its own.
    running = await price_check_running(draft.trip_id)
    if running:
        return "running"
    if await answered_at(session, draft) is not None:
        return "done"
    patience = _STARTING if running is False else _LONGEST_CHECK
    return "running" if now - aware(draft.searched_at) <= patience else "failed"


@dataclass(frozen=True)
class Picks:
    """What is picked for a trip now."""

    legs: list[TripLeg]
    #: Key and name.
    hotel: tuple[str, str] | None
    #: ``(position, key, label)`` of each picked flight.
    flights: list[tuple[int, str, str]]


async def picks_of(session: AsyncSession, trip: Trip) -> Picks:
    shape = (await load_live(session, [trip.id])).get(trip.id) if trip.track_flights else None
    legs = shape.legs if shape is not None else []
    prefs = select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip.id)
    stay = (await session.execute(prefs)).scalars().first() if trip.track_hotels else None
    hotel = (stay.picked_hotel_key, stay.picked_hotel_name or "Your hotel") if stay and stay.picked_hotel_key else None
    flights = [(leg.position, leg.picked_key, leg.picked_label or leg.picked_key) for leg in legs if leg.picked_key]
    return Picks(legs, hotel, flights)


def note_dropped(draft: TripDraft, before: Picks, after: Picks) -> None:
    """Remember the picks that an edit let go, beside the earlier ones nobody answered for."""
    kept = [key for _, key, _ in after.flights]
    lost: list[dict[str, Any]] = []
    for position, key, label in before.flights:
        if key in kept:
            kept.remove(key)
        else:
            lost.append({"position": position, "label": label})
    if before.hotel and not after.hotel:
        lost.append({"position": None, "label": before.hotel[1]})
    again = {each["position"] for each in lost}
    draft.dropped_picks = [each for each in draft.dropped_picks or [] if each["position"] not in again] + lost


def undecided(draft: TripDraft, trip: Trip, now: Picks) -> list[tuple[TripLeg | None, str]]:
    """The dropped picks that nothing was chosen in place of: the flight (None for the hotel) and the label."""
    legs = {leg.position: leg for leg in now.legs}
    found: list[tuple[TripLeg | None, str]] = []
    for each in draft.dropped_picks or []:
        leg = legs.get(each["position"])
        if each["position"] is None:
            if trip.track_hotels and now.hotel is None:
                found.append((None, each["label"]))
        elif leg is not None and leg.picked_key is None:
            found.append((leg, each["label"]))
    return found


async def answer(session: AsyncSession, trip_id: uuid.UUID, *positions: int | None) -> None:
    """The traveler chose for these flights (None for the hotel), the cheapest included. No commit."""
    draft = await session.get(TripDraft, trip_id)
    if draft is not None and draft.dropped_picks:
        draft.dropped_picks = [each for each in draft.dropped_picks if each["position"] not in positions]


async def drop_prices(session: AsyncSession, trip_id: uuid.UUID) -> None:
    """Forget what was found for other travelers, another cabin or other airlines."""
    await session.execute(delete(PriceSnapshot).where(PriceSnapshot.trip_id == trip_id))


async def purge_expired(session: AsyncSession) -> int:
    """Delete the drafts nobody can track any more. Commits."""
    now = datetime.now(UTC)
    ended = list((await session.execute(select(TripDraft.trip_id).where(TripDraft.expires_at <= now))).scalars())
    if not ended:
        return 0
    await session.execute(delete(TripDraft).where(TripDraft.trip_id.in_(ended)))  # type: ignore[attr-defined]
    # An app from before drafts lists them as paused trips and can resume one. Then it is the user's trip.
    unused = Trip.status.in_((TripStatus.PAUSED, TripStatus.EXPIRED))  # type: ignore[attr-defined]
    await session.execute(delete(Trip).where(Trip.id.in_(ended), unused))  # type: ignore[attr-defined]
    await session.commit()
    logger.info("Deleted expired drafts", extra={"event": "trip_draft.purged", "count": len(ended)})
    return len(ended)
