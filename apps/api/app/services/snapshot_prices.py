"""A price snapshot's flight, hotel and total prices, with hotels priced as stays.

Every reader of a snapshot's prices goes through :func:`snapshot_prices`, not the
stored ``hotel_price`` / ``total_price`` columns: the trip list and detail, the
SSE stream, the chat tools and the chat context. Snapshots written before
2026-12-09 can hold a hotel offer priced at a nightly rate, and the stored
columns then undercount the stay. Stored rows are not rewritten; they are
corrected here, at read time.
"""

from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from app.models.price_snapshot import PriceSnapshot

_CENTS = Decimal("0.01")


def extract_price(item: dict) -> str | None:
    """Extract price from various API response formats."""
    if "price" in item:
        price_val = item["price"]
        if isinstance(price_val, dict):
            # `amount` may legitimately be 0 — use an explicit None check so a
            # zero price isn't silently swallowed by an `or` and mistaken for a
            # missing one. `coerce_positive_price` rejects the zero downstream.
            # `amount` is authoritative: a present `amount` (even 0) intentionally
            # shadows `total`; `total` is only the fallback when `amount` is
            # absent. Don't "fix" this into an `amount or total` fallback — that
            # reintroduces the falsy-zero bug this change exists to kill.
            amount = price_val.get("amount")
            return amount if amount is not None else price_val.get("total")
        return str(price_val)
    if "total_price" in item:
        return str(item["total_price"])
    # Hotel offers may nest cheapest room pricing
    rooms = item.get("rooms")
    if isinstance(rooms, list) and rooms:
        prices = [r.get("price_total") for r in rooms if isinstance(r, dict) and r.get("price_total") is not None]
        if prices:
            return str(min(prices))
    return None


def coerce_positive_price(raw: object) -> Decimal | None:
    """Coerce an extracted price to a positive Decimal, else None.

    A missing, unparseable, zero, or negative price means the provider returned
    an unpriced/degraded offer (e.g. Skiplagged occasionally returns itineraries
    with ``amount: 0``). Such offers must not render as a real $0 fare, so they
    are dropped from the offer list.
    """
    if raw is None:
        return None
    try:
        value = Decimal(str(raw))
    except (InvalidOperation, ValueError, TypeError):
        return None
    return value if value > 0 else None


def is_nightly_only_hotel(item: object) -> bool:
    """True for a worker-written hotel offer that has no stay total.

    A hotel offer's price is the stay total from Skiplagged's detail call (every
    night, every room, taxes and fees). When a detail call failed, the worker
    built the offer from search data, which has only a nightly room rate. Until
    2026-12-09 it stored that rate as ``price``; since then it stores it as
    ``price_per_night`` and leaves ``price`` empty. Detail offers have always
    carried a ``total_price`` key and fallback offers never have (both shapes
    date from the same 2026-04-15 commit), so that key tells them apart.
    """
    return isinstance(item, dict) and item.get("provider") == "skiplagged" and "total_price" not in item


def hotel_stay_price(item: object) -> Decimal | None:
    """A hotel offer's stay total, or None if it has none (or no usable price)."""
    if not isinstance(item, dict) or is_nightly_only_hotel(item):
        return None
    return coerce_positive_price(extract_price(item))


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
