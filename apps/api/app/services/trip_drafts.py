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
from app.models.trip_draft import TripDraft, TripDraftConfirmation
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
#: How long after its end a draft of VPT's own can be opened again.
REOPENS = timedelta(days=7)
#: How long a confirmation is remembered. Longer than any draft it can make.
REMEMBERED = timedelta(days=7)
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
    """A trip's flights and what is picked for it, also for a part that isn't priced at the moment."""

    legs: list[TripLeg]
    #: ``id -> (key, label)`` of each picked flight, as it was when this was read.
    flights: dict[uuid.UUID, tuple[str, str]]
    #: The hotel's name.
    hotel: str | None


async def picks_of(session: AsyncSession, trip: Trip) -> Picks:
    shape = (await load_live(session, [trip.id])).get(trip.id)
    legs = list(shape.legs) if shape is not None else []
    prefs = select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip.id)
    stay = (await session.execute(prefs)).scalars().first()
    hotel = (stay.picked_hotel_name or "Your hotel") if stay is not None and stay.picked_hotel_key else None
    flights = {leg.id: (leg.picked_key, leg.picked_label or leg.picked_key) for leg in legs if leg.picked_key}
    return Picks(legs, flights, hotel)


def _lost(leg: TripLeg, label: str) -> dict[str, Any]:
    return {"leg": str(leg.id), "label": label, "route": [leg.origin, leg.destination], "position": leg.position}


def _place_for(entry: dict[str, Any], free: list[TripLeg]) -> TripLeg | None:
    """The new flight that took a changed one's place: the same route first, then the same position."""

    def rank(leg: TripLeg) -> tuple[bool, bool, int]:
        return [leg.origin, leg.destination] != entry["route"], leg.position != entry["position"], leg.position

    return min(free, key=rank, default=None)


def note_dropped(draft: TripDraft, before: Picks, after: Picks) -> None:
    """Remember the picks that an edit let go, beside the earlier ones nobody answered for.

    Each follows its flight, whose position changes when one before it is added or removed. One whose
    flight was taken out of the trip has nothing in its place, so there is nothing to ask.
    """
    earlier = list(draft.dropped_picks or [])
    asked = {each["leg"] for each in earlier}
    lost = [
        _lost(leg, before.flights[leg.id][1])
        for leg in before.legs
        if leg.id in before.flights and leg.id not in after.flights and str(leg.id) not in asked
    ]
    if before.hotel and not after.hotel and None not in asked:
        lost.append({"leg": None, "label": before.hotel})
    live = {str(leg.id): leg for leg in after.legs}
    known = {leg.id for leg in before.legs}
    free = [leg for leg in after.legs if leg.id not in known]
    kept: list[dict[str, Any]] = []
    moved: list[dict[str, Any]] = []
    for each in earlier + lost:
        if each["leg"] is None:
            kept.append(each)
        elif each["leg"] in live:
            kept.append(_lost(live[each["leg"]], each["label"]))
        else:
            moved.append(each)
    # The same route is settled first, so that no other flight takes its place.
    routes = [[leg.origin, leg.destination] for leg in free]
    for each in sorted(moved, key=lambda entry: entry["route"] not in routes):
        place = _place_for(each, free)
        if place is not None:
            free.remove(place)
            kept.append(_lost(place, each["label"]))
    draft.dropped_picks = sorted(kept, key=lambda entry: entry.get("position", len(after.legs)))


def undecided(draft: TripDraft, trip: Trip, now: Picks) -> list[tuple[TripLeg | None, str, str | None]]:
    """The dropped picks nobody answered for: the flight (None for the hotel), the label, and what came in its place.

    A flight that was filled in with another one's pick is no answer: nobody chose it.
    """
    legs = {str(leg.id): leg for leg in now.legs}
    found: list[tuple[TripLeg | None, str, str | None]] = []
    for each in draft.dropped_picks or []:
        leg = legs.get(each["leg"])
        if each["leg"] is None:
            if trip.track_hotels:
                found.append((None, each["label"], None))
        elif leg is not None and trip.track_flights:
            found.append((leg, each["label"], now.flights.get(leg.id, (None, None))[1]))
    return found


async def answer(session: AsyncSession, trip_id: uuid.UUID, leg_id: uuid.UUID | None) -> None:
    """The traveler chose for this flight (None for the hotel), the cheapest included. No commit."""
    draft = await session.get(TripDraft, trip_id)
    if draft is not None and draft.dropped_picks:
        wanted = str(leg_id) if leg_id else None
        draft.dropped_picks = [each for each in draft.dropped_picks if each["leg"] != wanted]


async def drop_prices(session: AsyncSession, trip_id: uuid.UUID) -> None:
    """Forget what was found for other travelers, another cabin or other airlines."""
    await session.execute(delete(PriceSnapshot).where(PriceSnapshot.trip_id == trip_id))


async def purge_expired(session: AsyncSession) -> int:
    """Delete the drafts nobody can use any more. Commits.

    VPT's own stay a week after their end, so one left open overnight can be priced again with its picks.
    """
    now = datetime.now(UTC)
    unused = Trip.status.in_((TripStatus.PAUSED, TripStatus.EXPIRED))  # type: ignore[attr-defined]
    reopens = (TripDraft.source == "vpt") & (Trip.status == TripStatus.PAUSED) & (TripDraft.expires_at > now - REOPENS)
    query = select(TripDraft.trip_id).join(Trip, Trip.id == TripDraft.trip_id)
    ended = list((await session.execute(query.where(TripDraft.expires_at <= now, ~reopens))).scalars())
    await session.execute(delete(TripDraftConfirmation).where(TripDraftConfirmation.created_at <= now - REMEMBERED))
    if ended:
        await session.execute(delete(TripDraft).where(TripDraft.trip_id.in_(ended)))  # type: ignore[attr-defined]
        # An app from before drafts lists them as paused trips and can resume one. Then it is the user's trip.
        await session.execute(delete(Trip).where(Trip.id.in_(ended), unused))  # type: ignore[attr-defined]
    await session.commit()
    if ended:
        logger.info("Deleted expired drafts", extra={"event": "trip_draft.purged", "count": len(ended)})
    return len(ended)
