"""Which seller's fare prices a ticket.

Google lists every seller of a set of flights: the airlines, usually with
several fares each, and travel sites. By default the tracked price is the
cheapest fare an airline sells that includes seat selection. A trip can also
allow basic fares (seat selection costs extra or is not offered) and fares
sold by travel sites.

Many sellers give a price and nothing else. Such a fare is never taken for one
that includes a seat, nor for a basic one: it is used only when no fare is
known to include a seat, and it says ``seat: "unknown"``.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal, TypedDict

from app.clients.searchapi import Segment, SellerFare, SellerList

Seat = Literal["free", "fee", "none", "unknown"]

_SEAT_PERKS: dict[str, Seat] = {
    "free seat selection": "free",
    "seat selection for a fee": "fee",
    "no seat selection": "none",
}
# Sellers can be a little under the listed price; a lower cabin is far under it.
SAME_CABIN_RATIO = Decimal("0.9")
_CABIN_RANK = {"economy": 0, "premium_economy": 1, "business": 2, "first": 3}
# In order: "Premium Economy" names both of the first two.
_CABIN_WORDS = (
    ("premium", "premium_economy"),
    ("business", "business"),
    ("polaris", "business"),
    ("delta one", "business"),
    ("upper class", "business"),
    ("first", "first"),
    ("economy", "economy"),
    ("main", "economy"),
)


@dataclass(frozen=True)
class FareRule:
    include_basic: bool = False
    include_agencies: bool = False


class Fare(TypedDict):
    """The fare a ticket is priced at, as saved and as the clients read it."""

    seller: str
    name: str | None
    seat: Seat
    basic: bool
    sold_by_airline: bool
    changes: str | None
    refunds: str | None


@dataclass(frozen=True)
class FareChoice:
    price: Decimal | None
    fare: Fare | None
    # The cheapest fare the trip's settings leave out, when it costs less than ``price`` or nothing else is sold.
    left_out_price: Decimal | None = None
    # That fare.
    left_out: Fare | None = None


def seat_of(fare: SellerFare) -> Seat:
    for perk in fare.perks:
        seat = _SEAT_PERKS.get(perk.strip().lower())
        if seat is not None:
            return seat
    return "unknown"


def is_basic(fare: SellerFare) -> bool:
    """A fare without a seat included, or one its airline calls basic."""
    return seat_of(fare) in ("fee", "none") or "basic" in (fare.name or "").lower().split()


def cabin_of(fare: SellerFare) -> str | None:
    """The cabin a fare's name states, or None when it states none."""
    name = (fare.name or "").lower()
    return next((cabin for word, cabin in _CABIN_WORDS if word in name), None)


def _names(segments: Iterable[Segment], known: Collection[str]) -> frozenset[str]:
    own = [name for s in segments for name in (s.airline, *s.sold_by)]
    return frozenset(name.strip().lower() for name in (*own, *known) if name)


def _perk(fare: SellerFare, *words: str) -> str | None:
    return next((p for p in fare.perks if any(word in p.lower() for word in words)), None)


def _describe(fare: SellerFare, sold_by_airline: bool) -> Fare:
    return Fare(
        seller=fare.seller,
        name=fare.name,
        seat=seat_of(fare),
        basic=is_basic(fare),
        sold_by_airline=sold_by_airline,
        changes=_perk(fare, "change"),
        refunds=_perk(fare, "refund"),
    )


def _in_cabin(fare: SellerFare, cabin: str, listed: Decimal | None) -> bool:
    """Not a lower cabin's fare: a business search's sellers can include a cheaper premium economy one.

    A fare whose name states no cabin is a lower one when it is well under the
    price Google lists for the flights in the cabin asked for.
    """
    wanted = _CABIN_RANK.get(cabin, 0)
    if wanted == 0:
        return True
    stated = cabin_of(fare)
    if stated is not None:
        return _CABIN_RANK[stated] >= wanted
    return listed is None or fare.price >= listed * SAME_CABIN_RATIO


def _sort_fares(
    sellers: SellerList, rule: FareRule, cabin: str, listed: Decimal | None, airline_names: Collection[str]
) -> tuple[list[tuple[SellerFare, bool]], list[tuple[SellerFare, bool]]]:
    """One-ticket fares in the cabin asked for, each with whether an airline sells it: allowed, then left out."""
    airlines = _names(sellers.segments, airline_names)
    allowed: list[tuple[SellerFare, bool]] = []
    left_out: list[tuple[SellerFare, bool]] = []
    for fare in sellers.fares:
        if fare.split or not _in_cabin(fare, cabin, listed):
            continue
        by_airline = fare.seller.strip().lower() in airlines
        fits = (by_airline or rule.include_agencies) and (rule.include_basic or not is_basic(fare))
        (allowed if fits else left_out).append((fare, by_airline))
    return allowed, left_out


def _tracked(allowed: Sequence[tuple[SellerFare, bool]], rule: FareRule) -> tuple[SellerFare, bool]:
    with_seat = [] if rule.include_basic else [item for item in allowed if seat_of(item[0]) == "free"]
    return _cheapest(with_seat or allowed)


@dataclass(frozen=True)
class FareOption:
    """One fare to book. ``tracked`` is the one the trip's price is; ``fits`` is what the trip's settings allow."""

    offer: SellerFare
    fare: Fare
    fits: bool
    tracked: bool


def fare_options(
    sellers: SellerList,
    rule: FareRule,
    *,
    cabin: str = "economy",
    listed: Decimal | None = None,
    airline_names: Collection[str] = (),
) -> list[FareOption]:
    """Every fare for the ticket: the tracked one, the others the settings allow, then the rest, each by price."""
    allowed, left_out = _sort_fares(sellers, rule, cabin, listed, airline_names)
    tracked = _tracked(allowed, rule)[0] if allowed else None
    options = [
        FareOption(offer, _describe(offer, by_airline), fits, offer is tracked)
        for fits, items in ((True, allowed), (False, left_out))
        for offer, by_airline in items
    ]
    return sorted(options, key=lambda o: (not o.tracked, not o.fits, o.offer.price, not o.fare["sold_by_airline"]))


def choose_fare(
    sellers: SellerList,
    rule: FareRule,
    *,
    cabin: str = "economy",
    listed: Decimal | None = None,
    airline_names: Collection[str] = (),
) -> FareChoice:
    """The cheapest fare the rule allows, preferring one known to include a seat."""
    allowed, left_out = _sort_fares(sellers, rule, cabin, listed, airline_names)
    if allowed:
        fare, by_airline = _tracked(allowed, rule)
        cheaper = [item for item in left_out if item[0].price < fare.price]
        if not cheaper:
            return FareChoice(fare.price, _describe(fare, by_airline))
        other, other_by_airline = _cheapest(cheaper)
        return FareChoice(fare.price, _describe(fare, by_airline), other.price, _describe(other, other_by_airline))
    if left_out:
        fare, by_airline = _cheapest(left_out)
        return FareChoice(None, None, fare.price, _describe(fare, by_airline))
    return FareChoice(None, None)


def _cheapest(items: Sequence[tuple[SellerFare, bool]]) -> tuple[SellerFare, bool]:
    """Lowest price; at a tie an airline's, then one that says what it includes."""
    return min(items, key=lambda item: (item[0].price, not item[1], seat_of(item[0]) == "unknown"))
