"""Price a ticket through SearchApi: one walk for a one-way, a round trip or a multi-city ticket.

The walk lists the first flight, follows the pick (or the cheapest), lists the
next, and so on; then it asks who sells the whole ticket and prices it at the
fare the trip's settings allow (``app.services.fare_rules``). The lists show
Google's lowest price for each flight, from any seller.

With the last flight open the ticket is the cheapest allowed fare: its options
are looked up from the lowest listed price until none left can beat the best
fare found, or ``OPEN_LOOKUPS`` have been asked.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Protocol

from app.clients.searchapi import PROVIDER_NAME, FlightList, FlightQuery, Itinerary, SearchApiError, SellerList
from app.schemas.trip import FlightItinerary, FlightSegment
from app.services.fare_rules import Fare, FareChoice, FareRule, choose_fare
from app.services.ticket_fares import OPEN, Fares, join_picks
from app.services.ticket_pricing import (
    LegOption,
    PriceKind,
    Status,
    TicketPrice,
    _option,
    build_board,
    choose_outbound,
    excluded_leg_keys,
    failed_price,
)

logger = logging.getLogger(__name__)

# Sellers asked about for a ticket whose last flight is open.
OPEN_LOOKUPS = 3
# A next list whose lowest total is this far above the chosen flight's price contradicts it.
CONTRADICTION_RATIO = Decimal("1.25")
# Two answers this close agree.
AGREE_RATIO = Decimal("1.05")
WALK_ATTEMPTS = 3


class FlightSource(Protocol):
    async def list_flights(self, query: FlightQuery, token: str | None = None) -> FlightList: ...

    async def list_sellers(self, query: FlightQuery, token: str) -> SellerList: ...


class Contradiction(Exception):
    """The next flights cost far more than the price the chosen flight was listed at."""

    def __init__(self, lowest: Decimal) -> None:
        super().__init__("the next flights cost far more than the listed price")
        self.lowest = lowest


@dataclass(frozen=True)
class Step:
    """One leg's list: its options, each option's token, and the airlines Google names on the page."""

    options: list[LegOption]
    tokens: dict[str, str]
    lowest: Decimal | None
    airline_names: frozenset[str]


@dataclass(frozen=True)
class PricedTicket:
    price: TicketPrice
    boards: list[list[LegOption]]
    fares: Fares = field(default_factory=dict)
    fare: Fare | None = None
    left_out_price: Decimal | None = None
    # The flights the price is for, in order; empty without a price.
    priced_keys: tuple[str, ...] = ()


def _leg(itinerary: Itinerary) -> FlightItinerary:
    return FlightItinerary(
        direction="outbound",
        segments=[
            FlightSegment(
                carrier_code=s.carrier,
                flight_number=s.designator,
                departure_airport=s.origin,
                arrival_airport=s.destination,
                departure_time=s.departure,
                arrival_time=s.arrival,
                duration_minutes=s.duration_minutes,
            )
            for s in itinerary.segments
        ],
        total_duration_minutes=itinerary.duration_minutes,
        stops=len(itinerary.segments) - 1,
    )


def _price_kind(query: FlightQuery, index: int) -> PriceKind:
    if query.kind == "one_way":
        return "one_way"
    return "total" if index == len(query.slices) - 1 else "from"


async def list_leg(client: FlightSource, query: FlightQuery, chosen: Sequence[str], token: str | None) -> Step:
    """The flights of the leg after ``chosen``, as board rows at the ticket's lowest listed total."""
    index = len(chosen)
    found = await client.list_flights(query, token)
    assumes = {str(i): key for i, key in enumerate(chosen)}
    options: dict[str, LegOption] = {}
    tokens: dict[str, str] = {}
    for itinerary in found.itineraries:
        option = _option(_leg(itinerary), itinerary.price, _price_kind(query, index), assumes)
        # A list that ignored the chosen flights would show the earlier leg's date.
        if option is None or itinerary.token is None or not option["key"].startswith(query.slices[index].depart_date):
            continue
        known = options.get(option["key"])
        if known is None or Decimal(option["price"]) < Decimal(known["price"]):
            options[option["key"]] = option
            tokens[option["key"]] = itinerary.token
    return Step(list(options.values()), tokens, found.lowest, found.airline_names)


async def fare_for(
    client: FlightSource, query: FlightQuery, step: Step, option: LegOption, rule: FareRule, names: frozenset[str]
) -> FareChoice:
    """The allowed fare for the whole ticket ending with ``option``."""
    sellers = await client.list_sellers(query, step.tokens[option["key"]])
    return choose_fare(
        sellers, rule, cabin=query.cabin, listed=Decimal(option["price"]), airline_names=names | step.airline_names
    )


def _priced(price: Decimal | None, picks: Sequence[str | None], status: Status) -> TicketPrice:
    basis = "picked" if all(picks) else "cheapest"
    cheapest = price if not any(picks) else None
    return TicketPrice(price, basis, join_picks(picks), cheapest, PROVIDER_NAME, status)  # type: ignore[arg-type]


def open_fares(chosen: Sequence[str], picks: Sequence[str | None], price: Decimal) -> Fares:
    """The price under every picks key it answers: the picks, and each chosen start with the rest open."""
    keys = {join_picks(picks)}
    for start in range(len(picks) + 1):
        if any(picks[start:]):
            continue
        if start == 0:
            keys.add("")
        else:
            keys.add("|".join([*chosen[:start], *([OPEN] * (len(picks) - start))]))
    return {key: str(price) for key in keys}


async def _choose_ticket(
    client: FlightSource,
    query: FlightQuery,
    step: Step,
    candidates: Sequence[LegOption],
    chosen: Sequence[str],
    picks: Sequence[str | None],
    rule: FareRule,
    names: frozenset[str],
) -> tuple[FareChoice, LegOption | None, Fares]:
    """The best allowed fare among the candidates (cheapest listed first), and every fare looked up."""
    best: FareChoice | None = None
    best_option: LegOption | None = None
    nothing = FareChoice(None, None)
    fares: Fares = {}
    error: SearchApiError | None = None
    for option in candidates:
        if best is not None and best.price is not None and best.price <= Decimal(option["price"]):
            break  # Listed prices only rise from here, and a fare is hardly ever under its listed price.
        try:
            choice = await fare_for(client, query, step, option, rule, names)
        except SearchApiError as exc:
            error = exc
            continue
        if choice.price is None:
            if nothing.left_out_price is None or (
                choice.left_out_price is not None and choice.left_out_price < nothing.left_out_price
            ):
                nothing = choice
            continue
        fares["|".join([*chosen, option["key"]])] = str(choice.price)
        if best is None or best.price is None or choice.price < best.price:
            best, best_option = choice, option
    if best is None and error is not None:
        raise error
    if best is None or best_option is None:
        return nothing, None, fares
    if best.price is not None:
        fares.update(open_fares([*chosen, best_option["key"]], picks, best.price))
    return best, best_option, fares


async def _walk(
    client: FlightSource,
    query: FlightQuery,
    picks: Sequence[str | None],
    positions: Sequence[int],
    excluded: frozenset[str],
    rule: FareRule,
    seen: list[Decimal],
) -> PricedTicket:
    boards: list[list[LegOption]] = []
    chosen: list[str] = []
    names: frozenset[str] = frozenset()
    token: str | None = None
    listed: Decimal | None = None
    last = len(picks) - 1
    for index, pick in enumerate(picks):
        step = await list_leg(client, query, chosen, token)
        if listed is not None and step.lowest is not None and step.lowest > listed * CONTRADICTION_RATIO:
            agreed = any(max(step.lowest, s) <= min(step.lowest, s) * AGREE_RATIO for s in seen)
            if not agreed:
                raise Contradiction(step.lowest)
        names |= step.airline_names
        gone = excluded_leg_keys(excluded, positions[index], chosen[0] if len(chosen) == 1 else None)
        board = build_board(step.options, keep=pick, excluded=gone)
        boards.append(board)
        if not board:
            return PricedTicket(failed_price(join_picks(picks)), [])
        # The user removed these; a removed pick stays on the board but nothing else falls back to it.
        open_options = [o for o in board if o["key"] not in gone]
        option = choose_outbound(board if pick else open_options, pick)
        if option is None:
            rest: list[list[LegOption]] = [[] for _ in range(last - index)]
            return PricedTicket(_priced(None, picks, "pick_not_found"), boards + rest)
        if index < last:
            chosen.append(option["key"])
            token, listed = step.tokens[option["key"]], Decimal(option["price"])
            continue
        candidates = [option] if pick else open_options[:OPEN_LOOKUPS]
        best, ending, fares = await _choose_ticket(client, query, step, candidates, chosen, picks, rule, names)
        if ending is None:
            return PricedTicket(
                _priced(None, picks, "no_fare"),
                boards,
                fares,
                best.left_out,
                best.left_out_price,
            )
        priced_keys = (*chosen, ending["key"])
        for listed_options, priced_key in zip(boards, priced_keys, strict=True):
            next(o for o in listed_options if o["key"] == priced_key)["priced"] = True
        return PricedTicket(_priced(best.price, picks, "ok"), boards, fares, best.fare, best.left_out_price, priced_keys)
    raise AssertionError("a ticket has at least one flight")  # pragma: no cover


async def price_ticket(
    client: FlightSource,
    query: FlightQuery,
    picks: Sequence[str | None],
    *,
    positions: Sequence[int],
    excluded: frozenset[str] = frozenset(),
    rule: FareRule | None = None,
) -> PricedTicket:
    """Walk the ticket, starting over when Google's lists contradict each other.

    Seen once in testing: the next flights began at $7,428 after a $1,057
    first price, and at $1,057 on every later try. A high list is believed
    only when two walks agree on it.
    """
    seen: list[Decimal] = []
    for _ in range(WALK_ATTEMPTS):
        try:
            return await _walk(client, query, picks, positions, excluded, rule or FareRule(), seen)
        except Contradiction as exc:
            seen.append(exc.lowest)
            logger.warning(
                "Flight lists contradict each other; starting the ticket over",
                extra={"event": "searchapi.contradiction", "attempt": len(seen), "lowest": str(exc.lowest)},
            )
    return PricedTicket(failed_price(join_picks(picks)), [])
