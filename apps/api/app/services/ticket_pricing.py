"""Price a ticket from its legs' boards (pure: no I/O).

A board is one leg's list of options, each a flight the user can pick, keyed
by the pick key (``_leg_key``: ``<local departure date>:<flights>``). A
ticket's last leg is priced ``total`` (the ticket with the flights it
``assume``s before it) and its earlier legs ``from`` (the cheapest ticket with
that flight). A one-way ticket's option is priced ``one_way``.

Every price here is a fare a provider listed for exactly those flights. A
pick that is not on today's board is ``pick_not_found``: never a nearby
substitute.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Literal, NotRequired, TypedDict

from app.schemas.trip import FlightItinerary
from app.services.offers import _keyed_flight_offer, _leg_key

BOARD_MAX_OPTIONS = 40
PriceKind = Literal["one_way", "from", "total"]
Basis = Literal["picked", "cheapest"]
Status = Literal["ok", "pick_not_found", "no_fare", "failed"]


class LegOption(TypedDict):
    key: str
    label: str
    price: str
    price_kind: PriceKind
    assumes: dict[str, str]  # another leg's position (as a string) -> that leg's key
    departure_time: str
    arrival_time: str
    duration_minutes: int | None
    stops: int
    stop_airports: list[str]
    carriers: list[str]
    segments: list[dict]  # FlightSegment fields
    priced: NotRequired[bool]  # the ticket price is for this flight


@dataclass(frozen=True)
class TicketPrice:
    price: Decimal | None
    basis: Basis
    picks_key: str
    cheapest_price: Decimal | None
    provider: str | None
    status: Status


def _price(option: LegOption) -> Decimal:
    return Decimal(option["price"])


def option_label(segments: Sequence[Any]) -> str:
    """``UA837`` or ``NH96 + UA876``: the flights of one leg."""
    return " + ".join(seg.flight_number for seg in segments if seg.flight_number)


def _positive(value: Any) -> Decimal | None:
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        return None
    return amount if amount.is_finite() and amount > 0 else None


def _option(itinerary: FlightItinerary, price: Any, price_kind: PriceKind, assumes: dict[str, str]) -> LegOption | None:
    amount = _positive(price)
    key = _leg_key(itinerary)
    if amount is None or key is None:
        return None
    segments = itinerary.segments
    carriers: list[str] = []
    for seg in segments:
        if seg.carrier_code and seg.carrier_code not in carriers:
            carriers.append(seg.carrier_code)
    return LegOption(
        key=key,
        label=option_label(segments),
        price=str(amount),
        price_kind=price_kind,
        assumes=dict(assumes),
        departure_time=segments[0].departure_time or "",
        arrival_time=segments[-1].arrival_time or "",
        duration_minutes=itinerary.total_duration_minutes,
        stops=len(segments) - 1,
        stop_airports=[seg.arrival_airport for seg in segments[:-1] if seg.arrival_airport],
        carriers=carriers,
        segments=[seg.model_dump() for seg in segments],
    )


def option_from_flight(flight: Any, *, price_kind: PriceKind) -> LegOption | None:
    """A board row from one stored worker offer dict (its outbound leg)."""
    if not isinstance(flight, dict):
        return None
    offer = _keyed_flight_offer(flight, 0, {})
    if offer is None:
        return None
    outbound = next((it for it in offer.itineraries if it.direction == "outbound"), None)
    if outbound is None:
        return None
    return _option(outbound, offer.price, price_kind, {})


def build_board(options: Iterable[LegOption], *, keep: str | None, excluded: frozenset[str]) -> list[LegOption]:
    """The cheapest option per key, cheapest first, at most ``BOARD_MAX_OPTIONS``.

    Removed keys are dropped, except the pick (``keep``), which also stays on
    the board however far down the price order it ranks.
    """
    best: dict[str, LegOption] = {}
    for option in options:
        key = option["key"]
        if key in excluded and key != keep:
            continue
        if key not in best or _price(option) < _price(best[key]):
            best[key] = option
    ranked = sorted(best.values(), key=_price)
    board = ranked[:BOARD_MAX_OPTIONS]
    if keep in best and best[keep] not in board:
        board = sorted([*board[: BOARD_MAX_OPTIONS - 1], best[keep]], key=_price)
    return board


def choose_outbound(board: Sequence[LegOption], pick: str | None) -> LegOption | None:
    """The picked option, the cheapest without a pick, ``None`` when the pick is absent."""
    if pick is not None:
        return next((option for option in board if option["key"] == pick), None)
    return min(board, key=_price, default=None)


def failed_price(picks_key: str) -> TicketPrice:
    """No price: every source failed for this ticket."""
    fully_picked = bool(picks_key) and "-" not in picks_key.split("|")
    return TicketPrice(None, "picked" if fully_picked else "cheapest", picks_key, None, None, "failed")


def excluded_leg_keys(exclusions: frozenset[str], position: int, assumed_outbound: str | None) -> frozenset[str]:
    """The pick keys a trip's removed flights take off one leg's board.

    ``f1:<out>|rt`` removes an outbound (leg 0); ``f1:<out>`` a one-way flight
    from every leg; ``f1:<out>|<ret>`` a return, from leg 1 only while its
    board assumes that outbound.
    """
    keys: set[str] = set()
    for exclusion in exclusions:
        if not exclusion.startswith("f1:"):
            continue
        first, sep, second = exclusion[3:].partition("|")
        if not sep:
            keys.add(first)
        elif second == "rt":
            if position == 0:
                keys.add(first)
        elif position == 1 and assumed_outbound == first:
            keys.add(second)
    return frozenset(keys)
