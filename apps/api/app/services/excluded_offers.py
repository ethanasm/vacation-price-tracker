"""Load the flights and hotels a user removed from a trip's tracking."""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.trip_excluded_offer import TripExcludedOffer

MAX_EXCLUSIONS_PER_TRIP = 200


@dataclass(frozen=True)
class Exclusions:
    """Stable offer keys removed from a trip, by kind."""

    flights: frozenset[str] = frozenset()
    hotels: frozenset[str] = frozenset()

    def __bool__(self) -> bool:
        return bool(self.flights or self.hotels)


EMPTY_EXCLUSIONS = Exclusions()


async def load_exclusions(session: AsyncSession, trip_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, Exclusions]:
    """Exclusions for many trips in one query; trips with none are absent."""
    if not trip_ids:
        return {}
    result = await session.execute(
        select(TripExcludedOffer.trip_id, TripExcludedOffer.kind, TripExcludedOffer.offer_key).where(
            TripExcludedOffer.trip_id.in_(trip_ids)  # type: ignore[attr-defined]
        )
    )
    flights: dict[uuid.UUID, set[str]] = {}
    hotels: dict[uuid.UUID, set[str]] = {}
    for trip_id, kind, offer_key in result.all():
        target = flights if kind == "flight" else hotels if kind == "hotel" else None
        if target is not None:
            target.setdefault(trip_id, set()).add(offer_key)
    return {
        trip_id: Exclusions(
            flights=frozenset(flights.get(trip_id, ())),
            hotels=frozenset(hotels.get(trip_id, ())),
        )
        for trip_id in flights.keys() | hotels.keys()
    }


async def load_trip_exclusions(session: AsyncSession, trip_id: uuid.UUID) -> Exclusions:
    """Exclusions for one trip (``EMPTY_EXCLUSIONS`` when none)."""
    return (await load_exclusions(session, [trip_id])).get(trip_id, EMPTY_EXCLUSIONS)
