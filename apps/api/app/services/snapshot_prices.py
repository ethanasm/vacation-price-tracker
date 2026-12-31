"""A price snapshot's flight, hotel and total prices, with hotels priced as stays.

Every reader of a snapshot's prices goes through :func:`snapshot_prices`, not the
stored ``hotel_price`` / ``total_price`` columns: the trip list and detail, the
SSE stream, the chat tools, the chat context and the worker's alert
evaluation. Snapshots written before 2026-12-09 can hold a hotel offer priced
at a nightly rate, and the stored columns then undercount the stay. Stored rows
are not rewritten; they are corrected here, at read time.

The same goes for offers a user removed from a trip's tracking: pass the
trip's :class:`Exclusions` and a side whose removed offer is in the snapshot is
priced from the offers that remain. A picked hotel prices the hotel side by
itself. A side the user bought is absent: no price,
and the total is what remains.
"""

from collections.abc import Iterable
from decimal import ROUND_HALF_UP, Decimal
from typing import Protocol

from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripHotelPrefs
from app.schemas.trip import FlightOffer, HotelOffer
from app.services.excluded_offers import Exclusions
from app.services.insights import priced_nights
from app.services.offer_prices import (
    coerce_positive_price,
    extract_price,
    hotel_stay_price,
    is_nightly_only_hotel,
)
from app.services.offers import parse_snapshot_offers
from app.services.trip_legs import stay_dates

# The per-item helpers live in offer_prices; they stay importable from here.
__all__ = [
    "coerce_positive_price",
    "current_snapshot_prices",
    "extract_price",
    "filter_offers",
    "hotel_stay_is_stale",
    "hotel_stay_price",
    "is_nightly_only_hotel",
    "snapshot_hotel_items",
    "snapshot_prices",
]

_CENTS = Decimal("0.01")


class _KeyedOffer(Protocol):
    @property
    def stable_key(self) -> str | None: ...


def filter_offers[T: _KeyedOffer](offers: list[T], excluded: frozenset[str]) -> list[T]:
    """The offers not removed from tracking; an offer with no key is always kept."""
    if not excluded:
        return list(offers)
    return [offer for offer in offers if offer.stable_key is None or offer.stable_key not in excluded]


def snapshot_hotel_items(snapshot: PriceSnapshot) -> list:
    hotels = (snapshot.raw_data or {}).get("hotels")
    if not isinstance(hotels, dict):
        return []
    items = hotels.get("data") or hotels.get("offers") or []
    return items if isinstance(items, list) else []


def _stored_prices(snapshot: PriceSnapshot) -> tuple[Decimal | None, Decimal | None, Decimal | None]:
    """The stored columns, with the nightly-hotel correction.

    If a nightly-only offer carries a price, it may have become the stored hotel
    minimum and dragged the total down by most of the stay: recompute hotel and
    total from the offers that do carry a stay total, rounded to cents like the
    stored columns. Any other snapshot keeps its stored columns.
    """
    items = snapshot_hotel_items(snapshot)
    if not any(is_nightly_only_hotel(item) and item.get("price") is not None for item in items):
        return snapshot.flight_price, snapshot.hotel_price, snapshot.total_price
    priced = [p for item in items if (p := hotel_stay_price(item)) is not None]
    hotel = _min_to_cents(priced)
    return snapshot.flight_price, hotel, _total(snapshot.flight_price, hotel)


def _min_to_cents(prices: Iterable[Decimal]) -> Decimal | None:
    lowest = min(prices, default=None)
    return None if lowest is None else lowest.quantize(_CENTS, rounding=ROUND_HALF_UP)


def _total(flight: Decimal | None, hotel: Decimal | None) -> Decimal | None:
    if flight is None and hotel is None:
        return None
    return (flight or Decimal(0)) + (hotel or Decimal(0))


def _touches(offers: Iterable[_KeyedOffer], excluded: frozenset[str]) -> bool:
    return any(offer.stable_key is not None and offer.stable_key in excluded for offer in offers)


def snapshot_prices(
    snapshot: PriceSnapshot,
    exclusions: Exclusions | None = None,
    *,
    parsed: tuple[list[FlightOffer], list[HotelOffer]] | None = None,
) -> tuple[Decimal | None, Decimal | None, Decimal | None]:
    """The snapshot's (flight, hotel, total) prices with hotels priced as stays.

    With removed offers in ``exclusions``, a side is recomputed only when one
    of its removed keys is among this snapshot's offers: the cheapest remaining
    offer, rounded to cents, or None when none remain. Every other side keeps
    the stored price (see ``_stored_prices``), because the worker's stored
    minimum and the parsed minimum can differ (an offer the parser rejects,
    ``amount`` vs ``total`` precedence, rounding), and a day the removal
    doesn't touch must not shift. ``raw_data`` is parsed at most once, and only
    with removed offers; a caller that already holds
    ``parse_snapshot_offers(snapshot.raw_data)`` passes it as ``parsed`` so it
    isn't parsed again.

    A picked hotel is the hotel side's price in every snapshot. One that does not
    list it has no hotel price and no total: the cheapest hotel, or the flights
    alone, would read as a move in the price of what the user picked.

    A side the user bought is absent: its price is None, whatever the snapshot
    holds, and the total is the sum of the sides that remain (None when none
    do). A purchase alone needs no parse.
    """
    flight, hotel, total = _stored_prices(snapshot)
    if not exclusions:
        return flight, hotel, total
    recomputed = False
    unlisted = False
    if exclusions.flights or exclusions.hotels or exclusions.picked_hotel:
        flight_offers, hotel_offers = parsed if parsed is not None else parse_snapshot_offers(snapshot.raw_data)
        if _touches(flight_offers, exclusions.flights):
            flight = _min_to_cents(o.price for o in filter_offers(flight_offers, exclusions.flights))
            recomputed = True
        if _touches(hotel_offers, exclusions.hotels):
            hotel = _min_to_cents(o.price for o in filter_offers(hotel_offers, exclusions.hotels))
            recomputed = True
        if exclusions.picked_hotel is not None and exclusions.bought_kind("hotel") is None:
            key = exclusions.picked_hotel.key
            hotel = _min_to_cents(o.price for o in hotel_offers if o.stable_key == key)
            unlisted = hotel is None
            recomputed = True
    if exclusions.bought_kind("flight") is not None:
        flight = None
        recomputed = True
    if exclusions.bought_kind("hotel") is not None:
        hotel = None
        recomputed = True
    if not recomputed:
        return flight, hotel, total
    if unlisted:
        return flight, None, None
    return flight, hotel, _total(flight, hotel)


def hotel_stay_is_stale(
    trip: Trip,
    snapshot: PriceSnapshot | None,
    exclusions: Exclusions,
    hotel_prefs: TripHotelPrefs | None,
) -> bool:
    """Whether ``snapshot``'s hotel side does not match the stay ``trip`` tracks now."""
    return (
        snapshot is not None
        and trip.track_hotels
        and exclusions.bought_kind("hotel") is None
        and priced_nights(snapshot.raw_data, trip) != stay_dates(trip, hotel_prefs)
    )


def current_snapshot_prices(
    trip: Trip,
    snapshot: PriceSnapshot | None,
    exclusions: Exclusions,
    hotel_prefs: TripHotelPrefs | None,
) -> tuple[Decimal | None, Decimal | None, Decimal | None]:
    """Current (flight, hotel, total) prices for ``trip``, clearing stale hotel and combined totals."""
    if snapshot is None:
        return None, None, None
    flight_price, hotel_price, total_price = snapshot_prices(snapshot, exclusions)
    if hotel_stay_is_stale(trip, snapshot, exclusions, hotel_prefs):
        return flight_price, None, None
    return flight_price, hotel_price, total_price
