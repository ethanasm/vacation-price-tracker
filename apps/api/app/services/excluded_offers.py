"""Load what a user took out of a trip's tracking: removed offers and bought sides.

A removed offer drops one flight combination or hotel from a side; a purchase
drops the whole side. Both are applied at read time by ``snapshot_prices``, so
they travel together in one :class:`Exclusions` value.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import get_args

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_purchase import TripPurchase
from app.services.offers import OfferKind

MAX_EXCLUSIONS_PER_TRIP = 200

_KINDS: tuple[str, ...] = get_args(OfferKind)


@dataclass(frozen=True)
class BoughtSide:
    """A side of a trip the user bought: no longer tracked, kept as a record."""

    id: uuid.UUID
    kind: OfferKind
    price: Decimal
    purchased_on: date
    label: str
    offer_key: str | None
    created_at: datetime


@dataclass(frozen=True)
class Exclusions:
    """Stable offer keys removed from a trip, by kind, and the sides bought."""

    flights: frozenset[str] = frozenset()
    hotels: frozenset[str] = frozenset()
    # A tuple, not a list, so the dataclass stays hashable. Ordered by kind.
    bought: tuple[BoughtSide, ...] = ()

    def __bool__(self) -> bool:
        return bool(self.flights or self.hotels or self.bought)

    def bought_kind(self, kind: OfferKind) -> BoughtSide | None:
        """The purchase for ``kind``, or None when that side isn't bought."""
        return next((side for side in self.bought if side.kind == kind), None)


EMPTY_EXCLUSIONS = Exclusions()


def bought_side(row: TripPurchase) -> BoughtSide:
    return BoughtSide(
        id=row.id,
        kind=row.kind,  # type: ignore[arg-type]  # callers filter to known kinds
        price=row.price,
        purchased_on=row.purchased_on,
        label=row.label,
        offer_key=row.offer_key,
        created_at=row.created_at,
    )


def _bought_sides(rows: Iterable[TripPurchase]) -> tuple[BoughtSide, ...]:
    """Known-kind purchases as records, flights before hotels."""
    known = (row for row in rows if row.kind in _KINDS)
    return tuple(bought_side(row) for row in sorted(known, key=lambda row: _KINDS.index(row.kind)))


def exclusions_from_rows(
    excluded_rows: Sequence[TripExcludedOffer],
    purchase_rows: Sequence[TripPurchase] = (),
) -> Exclusions:
    """One trip's exclusions from rows the caller already loaded."""
    return Exclusions(
        flights=frozenset(row.offer_key for row in excluded_rows if row.kind == "flight"),
        hotels=frozenset(row.offer_key for row in excluded_rows if row.kind == "hotel"),
        bought=_bought_sides(purchase_rows),
    )


async def load_exclusions(session: AsyncSession, trip_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, Exclusions]:
    """Exclusions for many trips in two queries; trips with none are absent.

    A trip is present when it has removed offers or a purchase.
    """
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

    purchases = await session.execute(
        select(TripPurchase).where(TripPurchase.trip_id.in_(trip_ids))  # type: ignore[attr-defined]
    )
    purchase_rows: dict[uuid.UUID, list[TripPurchase]] = {}
    for row in purchases.scalars().all():
        if row.kind in _KINDS:
            purchase_rows.setdefault(row.trip_id, []).append(row)

    return {
        trip_id: Exclusions(
            flights=frozenset(flights.get(trip_id, ())),
            hotels=frozenset(hotels.get(trip_id, ())),
            bought=_bought_sides(purchase_rows.get(trip_id, ())),
        )
        for trip_id in flights.keys() | hotels.keys() | purchase_rows.keys()
    }


async def load_trip_exclusions(session: AsyncSession, trip_id: uuid.UUID) -> Exclusions:
    """Exclusions for one trip (``EMPTY_EXCLUSIONS`` when none)."""
    return (await load_exclusions(session, [trip_id])).get(trip_id, EMPTY_EXCLUSIONS)
