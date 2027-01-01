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

import asyncio
import logging
from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Protocol

from app.clients.searchapi import (
    PROVIDER_NAME,
    FlightList,
    FlightQuery,
    Itinerary,
    SearchApiError,
    SellerList,
    Slice,
    flies,
)
from app.schemas.trip import FlightItinerary, FlightSegment
from app.services.fare_rules import Fare, FareChoice, FareOption, FareRule, choose_fare, fare_options
from app.services.offers import _leg_key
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
# First flights tried when the cheapest is sold only at fares the settings leave out.
OPEN_STARTS = 3
# A next list whose lowest total is this far above the chosen flight's price contradicts it.
CONTRADICTION_RATIO = Decimal("1.25")
# Two answers this close agree.
AGREE_RATIO = Decimal("1.05")
WALK_ATTEMPTS = 3


class FlightSource(Protocol):
    async def list_flights(self, query: FlightQuery, token: str | None = None) -> FlightList: ...

    async def list_sellers(self, query: FlightQuery, token: str) -> SellerList: ...


class SearchApiMismatch(SearchApiError):
    """The sellers' answer is about other flights than the ones asked for."""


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
    # The cheaper fare the settings leave out, beside a price; without one, ``fare`` is it.
    left_out: Fare | None = None
    # The flights the price is for, in order; empty without a price.
    priced_keys: tuple[str, ...] = ()
    # The flights followed before the last one.
    followed: tuple[str, ...] = ()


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


def itinerary_key(itinerary: Itinerary) -> str | None:
    """The pick key of a listed flight."""
    return _leg_key(_leg(itinerary))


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
    elsewhere = 0
    for itinerary in found.itineraries:
        option = _option(_leg(itinerary), itinerary.price, _price_kind(query, index), assumes)
        # A list that ignored the chosen flights would show the earlier leg's date.
        if option is None or itinerary.token is None or not option["key"].startswith(query.slices[index].depart_date):
            continue
        if not flies(itinerary, query.slices[index]):
            elsewhere += 1
            continue
        known = options.get(option["key"])
        if known is None or Decimal(option["price"]) < Decimal(known["price"]):
            options[option["key"]] = option
            tokens[option["key"]] = itinerary.token
    if elsewhere:
        logger.warning(
            "Left out flights between other airports than the ones asked about",
            extra={"event": "searchapi.airports_mismatch", "left_out": elsewhere, "kept": len(options)},
        )
    return Step(list(options.values()), tokens, found.lowest, found.airline_names)


def names_flights(sellers: SellerList, keys: Sequence[str], legs: Sequence[Slice]) -> bool:
    """Whether a sellers' answer is about exactly the flights in ``keys``, between the airports of ``legs``.

    It may name no flights, or leave out their days or airports.
    """
    named = [segment.designator for segment in sellers.segments]
    flights = [key.partition(":")[2].split(",") for key in keys]
    days = {segment.departure[:10] for segment in sellers.segments if segment.departure}
    if not named:
        return True
    if named != [flight for leg in flights for flight in leg] or (days and not {key.partition(":")[0] for key in keys} <= days):
        return False
    start = 0
    for leg, numbers in zip(legs, flights, strict=False):
        first, last = sellers.segments[start], sellers.segments[start + len(numbers) - 1]
        if first.origin not in (None, leg.origin) or last.destination not in (None, leg.destination):
            return False
        start += len(numbers)
    return True


def _check_flights(sellers: SellerList, keys: Sequence[str], legs: Sequence[Slice]) -> None:
    if not names_flights(sellers, keys, legs):
        logger.warning(
            "Sellers were listed for other flights than the ones asked about",
            extra={
                "event": "searchapi.sellers_mismatch",
                "asked": list(keys),
                "named": [segment.designator for segment in sellers.segments],
            },
        )
        raise SearchApiMismatch("SearchApi listed sellers for other flights")


async def fare_for(
    client: FlightSource,
    query: FlightQuery,
    step: Step,
    option: LegOption,
    rule: FareRule,
    names: frozenset[str],
    chosen: Sequence[str],
) -> FareChoice:
    """The allowed fare for the whole ticket: the ``chosen`` flights, then ``option``."""
    sellers = await client.list_sellers(query, step.tokens[option["key"]])
    _check_flights(sellers, [*chosen, option["key"]], query.slices)
    return choose_fare(
        sellers, rule, cabin=query.cabin, listed=Decimal(option["price"]), airline_names=names | step.airline_names
    )


async def ticket_fares(
    client: FlightSource, query: FlightQuery, keys: Sequence[str], rule: FareRule
) -> list[FareOption] | None:
    """Every fare sold now for exactly the flights in ``keys``; None when one of them is no longer listed."""
    chosen: list[str] = []
    names: frozenset[str] = frozenset()
    token: str | None = None
    listed: Decimal | None = None
    for key in keys:
        step = await list_leg(client, query, chosen, token)
        names |= step.airline_names
        token = step.tokens.get(key)
        if token is None:
            return None
        listed = next(Decimal(option["price"]) for option in step.options if option["key"] == key)
        chosen.append(key)
    if token is None:
        return None
    sellers = await client.list_sellers(query, token)
    _check_flights(sellers, chosen, query.slices)
    return fare_options(sellers, rule, cabin=query.cabin, listed=listed, airline_names=names)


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


async def _look_up(
    client: FlightSource,
    query: FlightQuery,
    step: Step,
    candidates: Sequence[LegOption],
    chosen: Sequence[str],
    rule: FareRule,
    names: frozenset[str],
) -> list[tuple[LegOption, FareChoice | SearchApiError]]:
    """Each candidate's allowed fare: the cheapest listed alone, as it often settles the price, then the rest at once."""

    async def ask(option: LegOption) -> tuple[LegOption, FareChoice | SearchApiError]:
        try:
            return option, await fare_for(client, query, step, option, rule, names, chosen)
        except SearchApiError as exc:
            return option, exc

    found = [await ask(option) for option in candidates[:1]]
    first = found[0][1] if found else None
    settled = first.price if isinstance(first, FareChoice) else None
    # Listed prices only rise, and a fare is hardly ever under its listed price.
    rest = [o for o in candidates[1:] if settled is None or Decimal(o["price"]) < settled]
    answers = await asyncio.gather(*(ask(option) for option in rest), return_exceptions=True)
    for answer in answers:  # Raised only now, so no lookup is left running.
        if isinstance(answer, BaseException):
            raise answer
        found.append(answer)
    return found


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
    for option, choice in await _look_up(client, query, step, candidates, chosen, rule, names):
        if isinstance(choice, SearchApiError):
            error = choice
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


def _check_list(step: Step, listed: Decimal | None, seen: Sequence[Decimal]) -> None:
    """Raise when the next flights cost far more than ``listed``, unless an earlier walk saw the same."""
    if listed is None or step.lowest is None or step.lowest <= listed * CONTRADICTION_RATIO:
        return
    if not any(max(step.lowest, s) <= min(step.lowest, s) * AGREE_RATIO for s in seen):
        raise Contradiction(step.lowest)


async def _walk(
    client: FlightSource,
    query: FlightQuery,
    picks: Sequence[str | None],
    positions: Sequence[int],
    excluded: frozenset[str],
    rule: FareRule,
    seen: list[Decimal],
    lists: dict[tuple[str, ...], Step],
    skip: frozenset[str],
    open_lookups: int,
) -> PricedTicket | None:
    """One walk. ``skip`` holds first open flights already tried; None when no other is left."""
    first_open = next((i for i, pick in enumerate(picks) if pick is None), None)
    boards: list[list[LegOption]] = []
    chosen: list[str] = []
    names: frozenset[str] = frozenset()
    token: str | None = None
    listed: Decimal | None = None
    last = len(picks) - 1
    for index, pick in enumerate(picks):
        step = lists.get(tuple(chosen)) or await list_leg(client, query, chosen, token)
        lists[tuple(chosen)] = step
        _check_list(step, listed, seen)
        names |= step.airline_names
        gone = excluded_leg_keys(excluded, positions[index], chosen[0] if len(chosen) == 1 else None)
        board = build_board(step.options, keep=pick, excluded=gone)
        boards.append(board)
        if not board:
            return PricedTicket(failed_price(join_picks(picks)), [])
        # The user removed these; a removed pick stays on the board but nothing else falls back to it.
        open_options = [o for o in board if o["key"] not in gone]
        if skip and index == first_open:
            open_options = [o for o in open_options if o["key"] not in skip]
            if not open_options:
                return None
        option = choose_outbound(board if pick else open_options, pick)
        if option is None:
            rest: list[list[LegOption]] = [[] for _ in range(last - index)]
            return PricedTicket(_priced(None, picks, "pick_not_found"), boards + rest)
        if index < last:
            chosen.append(option["key"])
            token, listed = step.tokens[option["key"]], Decimal(option["price"])
            continue
        candidates = [option] if pick else open_options[:open_lookups]
        best, ending, fares = await _choose_ticket(client, query, step, candidates, chosen, picks, rule, names)
        if ending is None:
            return PricedTicket(
                _priced(None, picks, "no_fare"),
                boards,
                fares,
                best.left_out,
                best.left_out_price,
                followed=tuple(chosen),
            )
        priced_keys = (*chosen, ending["key"])
        for listed_options, priced_key in zip(boards, priced_keys, strict=True):
            next(o for o in listed_options if o["key"] == priced_key)["priced"] = True
        return PricedTicket(
            _priced(best.price, picks, "ok"), boards, fares, best.fare, best.left_out_price, best.left_out, priced_keys
        )
    raise AssertionError("a ticket has at least one flight")  # pragma: no cover


async def price_ticket(
    client: FlightSource,
    query: FlightQuery,
    picks: Sequence[str | None],
    *,
    positions: Sequence[int],
    excluded: frozenset[str] = frozenset(),
    rule: FareRule | None = None,
    open_lookups: int = OPEN_LOOKUPS,
) -> PricedTicket:
    """Walk the ticket, starting over when Google's lists contradict each other.

    Seen once in testing: the next flights began at $7,428 after a $1,057
    first price, and at $1,057 on every later try. A high list is believed
    only when two walks agree on it.

    When an open ticket's cheapest first flight is sold only at fares the
    settings leave out, the next-cheapest are followed too (``OPEN_STARTS``).
    ``open_lookups`` is how many options of an open last flight are looked up.
    """
    seen: list[Decimal] = []
    lists: dict[tuple[str, ...], Step] = {}
    skip: frozenset[str] = frozenset()
    left_out: PricedTicket | None = None
    first_open = next((i for i, pick in enumerate(picks) if pick is None), len(picks))
    while len(seen) < WALK_ATTEMPTS:
        try:
            found = await _walk(client, query, picks, positions, excluded, rule or FareRule(), seen, lists, skip, open_lookups)
        except Contradiction as exc:
            seen.append(exc.lowest)
            lists.clear()
            logger.warning(
                "Flight lists contradict each other; starting the ticket over",
                extra={"event": "searchapi.contradiction", "attempt": len(seen), "lowest": str(exc.lowest)},
            )
            continue
        if found is None:
            break
        if found.price.status != "no_fare" and (left_out is None or found.price.status == "ok"):
            return found
        left_out = _cheaper_left_out(left_out, found)
        if first_open >= len(found.followed) or len(skip) + 1 >= OPEN_STARTS:
            break
        skip |= {found.followed[first_open]}
    return left_out or PricedTicket(failed_price(join_picks(picks)), [])


def _cheaper_left_out(known: PricedTicket | None, found: PricedTicket) -> PricedTicket:
    if known is None or (
        found.left_out_price is not None
        and (known.left_out_price is None or found.left_out_price < known.left_out_price)
    ):
        return found
    return known
