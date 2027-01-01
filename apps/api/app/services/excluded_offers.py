"""Load what a user changed about a trip's tracking: removed offers, bought sides, the picked hotel.

A removed offer drops one flight combination or hotel from a side; a purchase
drops the whole side; a picked hotel is the only one its side is priced by. All
are applied at read time by ``snapshot_prices``, so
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

from app.models.trip import Trip
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_prefs import TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.services.hotel_identity import hotel_name_key, same_hotel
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
    cancellation_revision: uuid.UUID | None = None


@dataclass(frozen=True)
class PickedHotel:
    """The hotel the user picked: the trip is priced by it, not by the cheapest."""

    key: str
    name: str

    def matches(self, stable_key: str | None) -> bool:
        return same_hotel(stable_key, self.key, self.name)


@dataclass(frozen=True)
class Exclusions:
    """Stable offer keys removed from a trip, by kind, the sides bought and the hotel picked."""

    flights: frozenset[str] = frozenset()
    hotels: frozenset[str] = frozenset()
    # The names of the removed hotels, for checks from sources that know a hotel by its name alone.
    hotel_names: frozenset[str] = frozenset()
    # A tuple, not a list, so the dataclass stays hashable. Ordered by kind.
    bought: tuple[BoughtSide, ...] = ()
    picked_hotel: PickedHotel | None = None

    def __bool__(self) -> bool:
        return bool(self.flights or self.hotels or self.bought or self.picked_hotel)

    def removes_hotel(self, stable_key: str | None, name: str) -> bool:
        """Whether the user removed this hotel. One removed by name, before properties were told apart, goes by name."""
        if stable_key is None:
            return False
        return stable_key in self.hotels or stable_key in self.hotel_names or hotel_name_key(name) in self.hotels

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
        cancellation_revision=row.cancellation_revision,
    )


def _bought_sides(rows: Iterable[TripPurchase]) -> tuple[BoughtSide, ...]:
    """Known-kind purchases as records, flights before hotels."""
    known = (row for row in rows if row.kind in _KINDS)
    return tuple(bought_side(row) for row in sorted(known, key=lambda row: _KINDS.index(row.kind)))


def _names(labels: Iterable[str]) -> frozenset[str]:
    return frozenset(key for label in labels if (key := hotel_name_key(label)) is not None)


def picked_hotel(prefs: TripHotelPrefs | None) -> PickedHotel | None:
    if prefs is None or not prefs.picked_hotel_key:
        return None
    return PickedHotel(key=prefs.picked_hotel_key, name=prefs.picked_hotel_name or "")


def exclusions_from_rows(
    excluded_rows: Sequence[TripExcludedOffer],
    purchase_rows: Sequence[TripPurchase] = (),
    hotel_prefs: TripHotelPrefs | None = None,
) -> Exclusions:
    """One trip's exclusions from rows the caller already loaded.

    Pass ``hotel_prefs`` only while the trip tracks hotels: a pick on a side
    that is off would leave every check without a total.
    """
    return Exclusions(
        flights=frozenset(row.offer_key for row in excluded_rows if row.kind == "flight"),
        hotels=frozenset(row.offer_key for row in excluded_rows if row.kind == "hotel"),
        hotel_names=_names(row.label for row in excluded_rows if row.kind == "hotel"),
        bought=_bought_sides(purchase_rows),
        picked_hotel=picked_hotel(hotel_prefs),
    )


async def load_exclusions(session: AsyncSession, trip_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, Exclusions]:
    """Exclusions for many trips in three queries; trips with none are absent.

    A trip is present when it has removed offers, a purchase or a picked hotel.
    """
    if not trip_ids:
        return {}
    result = await session.execute(
        select(
            TripExcludedOffer.trip_id, TripExcludedOffer.kind, TripExcludedOffer.offer_key, TripExcludedOffer.label
        ).where(TripExcludedOffer.trip_id.in_(trip_ids))  # type: ignore[attr-defined]
    )
    flights: dict[uuid.UUID, set[str]] = {}
    hotels: dict[uuid.UUID, set[str]] = {}
    labels: dict[uuid.UUID, list[str]] = {}
    for trip_id, kind, offer_key, label in result.all():
        target = flights if kind == "flight" else hotels if kind == "hotel" else None
        if target is not None:
            target.setdefault(trip_id, set()).add(offer_key)
        if kind == "hotel":
            labels.setdefault(trip_id, []).append(label)

    purchases = await session.execute(
        select(TripPurchase).where(TripPurchase.trip_id.in_(trip_ids))  # type: ignore[attr-defined]
    )
    purchase_rows: dict[uuid.UUID, list[TripPurchase]] = {}
    for row in purchases.scalars().all():
        if row.kind in _KINDS:
            purchase_rows.setdefault(row.trip_id, []).append(row)

    prefs = await session.execute(
        select(TripHotelPrefs)
        .join(Trip, Trip.id == TripHotelPrefs.trip_id)  # type: ignore[arg-type]
        .where(
            Trip.track_hotels.is_(True),  # type: ignore[attr-defined]
            TripHotelPrefs.trip_id.in_(trip_ids),  # type: ignore[attr-defined]
            TripHotelPrefs.picked_hotel_key.is_not(None),  # type: ignore[union-attr]
        )
    )
    picks = {row.trip_id: pick for row in prefs.scalars().all() if (pick := picked_hotel(row)) is not None}

    return {
        trip_id: Exclusions(
            flights=frozenset(flights.get(trip_id, ())),
            hotels=frozenset(hotels.get(trip_id, ())),
            hotel_names=_names(labels.get(trip_id, ())),
            bought=_bought_sides(purchase_rows.get(trip_id, ())),
            picked_hotel=picks.get(trip_id),
        )
        for trip_id in flights.keys() | hotels.keys() | purchase_rows.keys() | picks.keys()
    }


async def load_trip_exclusions(session: AsyncSession, trip_id: uuid.UUID) -> Exclusions:
    """Exclusions for one trip (``EMPTY_EXCLUSIONS`` when none)."""
    return (await load_exclusions(session, [trip_id])).get(trip_id, EMPTY_EXCLUSIONS)
