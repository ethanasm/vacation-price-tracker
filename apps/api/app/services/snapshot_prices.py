"""A price snapshot's flight, hotel and total prices, with hotels priced as stays.

Every reader of a snapshot's prices goes through :func:`snapshot_prices`, not the
stored ``hotel_price`` / ``total_price`` columns: the trip list and detail, the
SSE stream, the chat tools and the chat context. Snapshots written before
2026-12-09 can hold a hotel offer priced at a nightly rate, and the stored
columns then undercount the stay. Stored rows are not rewritten; they are
corrected here, at read time.
"""

from decimal import ROUND_HALF_UP, Decimal

from app.models.price_snapshot import PriceSnapshot
from app.services.offer_prices import (
    coerce_positive_price,
    extract_price,
    hotel_stay_price,
    is_nightly_only_hotel,
)

# The per-item helpers live in offer_prices; they stay importable from here.
__all__ = [
    "coerce_positive_price",
    "extract_price",
    "hotel_stay_price",
    "is_nightly_only_hotel",
    "snapshot_hotel_items",
    "snapshot_prices",
]

_CENTS = Decimal("0.01")


def snapshot_hotel_items(snapshot: PriceSnapshot) -> list:
    hotels = (snapshot.raw_data or {}).get("hotels")
    if not isinstance(hotels, dict):
        return []
    items = hotels.get("data") or hotels.get("offers") or []
    return items if isinstance(items, list) else []


def snapshot_prices(snapshot: PriceSnapshot) -> tuple[Decimal | None, Decimal | None, Decimal | None]:
    """The snapshot's (flight, hotel, total) prices with hotels priced as stays.

    If a nightly-only offer carries a price, it may have become the stored hotel
    minimum and dragged the total down by most of the stay: recompute hotel and
    total from the offers that do carry a stay total, rounded to cents like the
    stored columns. Any other snapshot keeps its stored columns.
    """
    items = snapshot_hotel_items(snapshot)
    if not any(is_nightly_only_hotel(item) and item.get("price") is not None for item in items):
        return snapshot.flight_price, snapshot.hotel_price, snapshot.total_price
    priced = [p for item in items if (p := hotel_stay_price(item)) is not None]
    hotel = min(priced).quantize(_CENTS, rounding=ROUND_HALF_UP) if priced else None
    flight = snapshot.flight_price
    if flight is None and hotel is None:
        return flight, hotel, None
    return flight, hotel, (flight or Decimal(0)) + (hotel or Decimal(0))
