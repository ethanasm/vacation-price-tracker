"""Price one ticket of a trip: its legs' boards and the ticket's price.

A one-way ticket asks the ``flight_provider`` setting (with failover), as the
trip-level fetch does. A round trip asks Google first: the round-trip page
lists outbounds priced ``from``, and the return list for the chosen outbound
prices each return as the round-trip ``total``. When Google fails (a block, a
timeout, an empty page, the owner's daily Google share used up) the ticket
falls back to Kiwi, whose priced pairs are grouped into the same boards. A
round trip is priced as one ticket: Google is asked to hide fares made of two
one-way tickets, and Kiwi to leave out self-transfers. Beside it,
both legs are searched one-way (Skiplagged, then Kiwi, never Google, whose
daily calls are few) for what the flights cost on two tickets. Every price is a fare listed for exactly those flights; a pick
that is not listed is ``pick_not_found``.

With SearchApi as the source, every kind of ticket is walked one flight at a
time through it (``app.services.searchapi_pricing``) and nothing else is asked.

Never raises for a provider failure: the ticket comes back ``failed`` with no
boards, and the rest of the run (other tickets, the hotel) goes on. A tripped
global budget is raised, as ``fetch_flights_activity`` raises it.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from app.clients.fast_flights import FastFlightsClient, FastFlightsError, selected_from_segments
from app.clients.fast_flights_parser import ParsedItinerary
from app.clients.kiwi import KiwiMCPError
from app.clients.searchapi import FlightQuery, SearchApiClient, SearchApiError
from app.clients.skiplagged import SkiplaggedMCPError
from app.clients.skiplagged_mock import mock_flight_search
from app.core import spend
from app.core.app_settings import SEARCHAPI
from app.core.config import settings
from app.core.spend import BUDGET_STOP_ERRORS
from app.db.session import AsyncSessionLocal
from app.services import searchapi_pricing
from app.services.fare_rules import FareRule
from app.services.flight_provider import (
    PROVIDER_KIWI,
    PROVIDER_SKIPLAGGED,
    FlightSearchRequest,
    get_flight_provider_name,
)
from app.services.flight_provider import search_flights as run_flight_search
from app.services.offers import _keyed_flight_offer
from app.services.ticket_fares import (
    SEARCH,
    Fares,
    cheapest_open_fare,
    combination_fares,
    merge_fares,
    one_way_fares,
    outbound_fares,
    removed_returns,
    return_fares,
    search_digest,
    ticket_search,
    with_ticket_price,
)
from app.services.ticket_pricing import (
    LegOption,
    TicketPrice,
    boards_from_combinations,
    build_board,
    choose_outbound,
    excluded_leg_keys,
    failed_price,
    option_from_flight,
    option_from_itinerary,
    price_one_way,
    price_round_trip,
)
from app.services.two_tickets import one_way_list
from temporalio import activity

from worker.activities.price_check import (
    _budget_application_error,
    _client_for,
    _filter_flights,
    _flight_to_offer_dict,
    _owner_subject,
    _trip_max_stops,
    searchapi_query,
)
from worker.types import LegData, PriceTicketInput, PriceTicketResult, TicketData, TripDetails

logger = logging.getLogger(__name__)

# The Google phase of a round trip: two page fetches, the return with one retry.
GOOGLE_PHASE_TIMEOUT_SECONDS = 45
# The two one-way searches run beside it and must not hold up a price: each source gets this long.
TWO_TICKETS_TIMEOUT_SECONDS = 10
TWO_TICKETS_PROVIDERS = (PROVIDER_SKIPLAGGED, PROVIDER_KIWI)
MOCK_PROVIDER = "skiplagged_mock"
_PROVIDER_ERRORS = (SkiplaggedMCPError, KiwiMCPError, FastFlightsError)

Boards = list[tuple[str, list[LegOption]]]
# A ticket's price, its legs' boards, and every fare the search listed.
Priced = tuple[TicketPrice, Boards, Fares]


class _GoogleUnavailable(Exception):
    """Google gave nothing usable for this ticket; try the fallback providers."""


def _cents(amount: Decimal | None) -> str | None:
    return str(amount.quantize(Decimal("0.01"))) if amount is not None else None


def trip_search(trip: TripDetails, kind: str) -> str:
    """The search the fares of the trip's ticket of this ``kind`` answer (``ticket_search``)."""
    return ticket_search(search_digest(trip["adults"], trip["flight_prefs"]), kind, trip.get("price_source"))


def _result(
    trip: TripDetails, ticket: TicketData, price: TicketPrice, boards: Boards, fares: Fares
) -> PriceTicketResult:
    return {
        "ticket_id": ticket["ticket_id"],
        "price": _cents(price.price),
        "basis": price.basis,
        "picks_key": price.picks_key,
        "cheapest_price": _cents(price.cheapest_price),
        "provider": price.provider,
        "status": price.status,
        "boards": [
            {"leg_id": leg_id, "offers": [dict(o) for o in offers], "partial": False} for leg_id, offers in boards
        ],
        "fares": {**with_ticket_price(fares, price), SEARCH: trip_search(trip, ticket["kind"])},
    }


def _picks_key(legs: Sequence[LegData]) -> str:
    if not any(leg["picked_key"] for leg in legs):
        return ""
    return "|".join(leg["picked_key"] or "-" for leg in legs)


def _airline_filter(options: list[LegOption], trip: TripDetails) -> list[LegOption]:
    """The trip's airline preference, as ``_filter_flights`` applies it to offers."""
    airlines = {code.upper() for code in trip["flight_prefs"].get("airlines") or [] if isinstance(code, str)}
    if not airlines:
        return options
    return [o for o in options if airlines.intersection(c.upper() for c in o["carriers"])]


def _request(
    trip: TripDetails, origin: str, destination: str, depart: str, ret: str | None, *, one_ticket: bool = False
) -> FlightSearchRequest:
    return FlightSearchRequest(
        origin=origin,
        destination=destination,
        departure_date=depart,
        return_date=ret,
        adults=trip["adults"],
        max_stops=_trip_max_stops(trip),
        cabin=trip["flight_prefs"].get("cabin"),
        one_ticket=one_ticket,
    )


async def _provider_setting() -> str:
    async with AsyncSessionLocal() as session:
        return await get_flight_provider_name(session)


def _excluded(trip: TripDetails) -> frozenset[str]:
    return frozenset(trip.get("excluded_flight_keys") or [])


# --------------------------------------------------------------------------
# One-way
# --------------------------------------------------------------------------


async def one_way_options(trip: TripDetails, leg: LegData, provider: str) -> tuple[list[LegOption], str | None]:
    """One leg's one-way fares from ``provider`` (the ``flight_provider`` setting, with failover), and who answered.

    Filtered by the trip's preferences; raises the provider's error.
    """
    request = _request(trip, leg["origin"], leg["destination"], leg["depart_date"], None)
    result = await run_flight_search(provider, request, client_factory=_client_for, all_pages=True, failover=True)
    offers = _filter_flights([_flight_to_offer_dict(f) for f in result.flights], trip["flight_prefs"])
    options = [o for o in (option_from_flight(offer, price_kind="one_way") for offer in offers) if o is not None]
    return options, result.provider


async def _price_one_way(trip: TripDetails, leg: LegData) -> Priced:
    setting = await _provider_setting()
    try:
        options, provider = await one_way_options(trip, leg, setting)
    except _PROVIDER_ERRORS as exc:
        logger.warning(
            "One-way ticket search failed",
            exc_info=exc,
            extra={"event": "activity.price_ticket.one_way_failed", "trip_id": trip["trip_id"], "provider": setting},
        )
        return failed_price(_picks_key([leg])), [], {}
    gone = excluded_leg_keys(_excluded(trip), leg["position"], None)
    board = build_board(options, keep=leg["picked_key"], excluded=gone)
    return price_one_way(board, leg["picked_key"], provider), [(leg["leg_id"], board)], one_way_fares(options, gone)


# --------------------------------------------------------------------------
# Round trip
# --------------------------------------------------------------------------


async def _google_round_trip(trip: TripDetails, out_leg: LegData, ret_leg: LegData) -> Priced:
    client = FastFlightsClient()
    kwargs: dict[str, Any] = {
        "adults": trip["adults"],
        "max_stops": _trip_max_stops(trip),
        "cabin": trip["flight_prefs"].get("cabin"),
    }
    args = (out_leg["origin"], out_leg["destination"], out_leg["depart_date"], ret_leg["depart_date"])
    page = await client.fetch_outbound_page(*args, **kwargs)
    itineraries: dict[str, ParsedItinerary] = {}
    outbound_options: list[LegOption] = []
    for itinerary in page.itineraries:
        option = option_from_itinerary(itinerary, page, price_kind="from", assumes={})
        if option is None:
            continue
        outbound_options.append(option)
        known = itineraries.get(option["key"])
        if known is None or (itinerary.price or 0) < (known.price or 0):
            itineraries[option["key"]] = itinerary
    excluded = _excluded(trip)
    removed = removed_returns(excluded)
    # With an airline preference the "from" price may be another airline's return.
    fares = {} if trip["flight_prefs"].get("airlines") else outbound_fares(outbound_options, removed)
    gone = excluded_leg_keys(excluded, out_leg["position"], None)
    out_board = build_board(_airline_filter(outbound_options, trip), keep=out_leg["picked_key"], excluded=gone)
    if not out_board:
        raise _GoogleUnavailable("no outbound options")
    chosen = choose_outbound(out_board, out_leg["picked_key"])
    if chosen is None:
        price = price_round_trip(out_board, [], out_leg["picked_key"], ret_leg["picked_key"], "fast_flights")
        fares.update(cheapest_open_fare(out_board, fares, gone))
        return price, [(out_leg["leg_id"], out_board), (ret_leg["leg_id"], [])], fares
    selected = selected_from_segments(itineraries[chosen["key"]].segments)
    if not selected:
        raise _GoogleUnavailable("outbound lacks flight identity")
    return_page = await client.fetch_return_page(*args, selected, **kwargs)
    assumes = {"0": chosen["key"]}
    built = (
        option_from_itinerary(i, return_page, price_kind="total", assumes=assumes) for i in return_page.itineraries
    )
    return_options = [o for o in built if o is not None and _is_return(o, chosen, ret_leg)]
    if return_page.itineraries and not return_options:
        # Google ignored the selected outbound (it served outbound flights again).
        raise _GoogleUnavailable("return page listed no return flights")
    preferred = _airline_filter(return_options, trip)
    ret_board = build_board(
        preferred,
        keep=ret_leg["picked_key"],
        excluded=excluded_leg_keys(excluded, ret_leg["position"], chosen["key"]),
    )
    price = price_round_trip(out_board, ret_board, out_leg["picked_key"], ret_leg["picked_key"], "fast_flights")
    fares = merge_fares(fares, return_fares(chosen["key"], return_options, removed, preferred))
    fares.update(cheapest_open_fare(out_board, fares, gone))
    return price, [(out_leg["leg_id"], out_board), (ret_leg["leg_id"], ret_board)], fares


def _is_return(option: LegOption, outbound: LegOption, ret_leg: LegData) -> bool:
    """An option leaves on the return date, and not from where the outbound left.

    Airports, not codes on the leg, are compared: a leg may carry a city code
    (TYO) that matches none of its airports.
    """
    if not option["key"].startswith(f"{ret_leg['depart_date']}:"):
        return False
    first = (option["segments"] or [{}])[0].get("departure_airport")
    out_first = (outbound["segments"] or [{}])[0].get("departure_airport")
    return first is None or first != out_first


async def _fallback_round_trip(trip: TripDetails, out_leg: LegData, ret_leg: LegData) -> Priced:
    """Kiwi's round trips. Skiplagged is not asked: it lists none on one ticket with both flights named."""
    request = _request(
        trip,
        out_leg["origin"],
        out_leg["destination"],
        out_leg["depart_date"],
        ret_leg["depart_date"],
        one_ticket=True,
    )
    excluded = _excluded(trip)
    try:
        result = await run_flight_search(
            PROVIDER_KIWI, request, client_factory=_client_for, all_pages=True, failover=False
        )
    except _PROVIDER_ERRORS as exc:
        logger.warning(
            "Round-trip fallback provider failed",
            exc_info=exc,
            extra={
                "event": "activity.price_ticket.fallback_failed",
                "trip_id": trip["trip_id"],
                "provider": PROVIDER_KIWI,
            },
        )
        return failed_price(_picks_key([out_leg, ret_leg])), [], {}
    dicts = _filter_flights([_flight_to_offer_dict(f) for f in result.flights], trip["flight_prefs"])
    offers = [o for i, d in enumerate(dicts) if (o := _keyed_flight_offer(d, i, {})) is not None]
    outbound, returns = boards_from_combinations(offers, out_leg["picked_key"])
    gone = excluded_leg_keys(excluded, out_leg["position"], None)
    out_board = build_board(outbound, keep=out_leg["picked_key"], excluded=gone)
    if not out_board:
        return failed_price(_picks_key([out_leg, ret_leg])), [], {}
    assumed = returns[0]["assumes"].get("0") if returns else None
    ret_board = build_board(
        returns, keep=ret_leg["picked_key"], excluded=excluded_leg_keys(excluded, ret_leg["position"], assumed)
    )
    price = price_round_trip(out_board, ret_board, out_leg["picked_key"], ret_leg["picked_key"], result.provider)
    fares = combination_fares(offers, removed_returns(excluded))
    fares.update(cheapest_open_fare(out_board, fares, gone))
    return price, [(out_leg["leg_id"], out_board), (ret_leg["leg_id"], ret_board)], fares


async def _price_round_trip(trip: TripDetails, out_leg: LegData, ret_leg: LegData) -> Priced:
    try:
        return await asyncio.wait_for(_google_round_trip(trip, out_leg, ret_leg), timeout=GOOGLE_PHASE_TIMEOUT_SECONDS)
    except (FastFlightsError, TimeoutError, _GoogleUnavailable, spend.DailyLimitReached) as exc:
        # The owner's Google share limits Google alone. Any other spent limit stops the ticket.
        if isinstance(exc, spend.DailyLimitReached) and not spend.is_google_share_error(exc):
            raise
        logger.warning(
            "Google round-trip pricing unavailable; falling back",
            extra={
                "event": "activity.price_ticket.google_fallback",
                "trip_id": trip["trip_id"],
                "error_type": type(exc).__name__,
            },
        )
    return await _fallback_round_trip(trip, out_leg, ret_leg)


async def _one_way_fares_of(trip: TripDetails, leg: LegData, provider: str) -> list[dict]:
    """One leg's one-way fares, on one ticket each, from one page of ``provider``."""
    request = _request(trip, leg["origin"], leg["destination"], leg["depart_date"], None, one_ticket=True)
    result = await run_flight_search(provider, request, client_factory=_client_for)
    offers = _filter_flights([_flight_to_offer_dict(f) for f in result.flights], trip["flight_prefs"])
    options = [o for o in (option_from_flight(offer, price_kind="one_way") for offer in offers) if o is not None]
    return one_way_list(options)


async def _both_one_ways(trip: TripDetails, legs: Sequence[LegData], provider: str) -> list[list[dict]]:
    """Both legs' lists; when one search fails the other is stopped, so it spends nothing more."""
    searches = [asyncio.create_task(_one_way_fares_of(trip, leg, provider)) for leg in legs]
    try:
        return await asyncio.gather(*searches)
    finally:
        for search in searches:
            search.cancel()


async def _two_tickets(trip: TripDetails, out_leg: LegData, ret_leg: LegData) -> dict[str, Any] | None:
    """Both legs' one-way fares from one source, or None. Best effort: the ticket is priced without it."""
    for provider in TWO_TICKETS_PROVIDERS:
        try:
            outbound, returns = await asyncio.wait_for(
                _both_one_ways(trip, (out_leg, ret_leg), provider), timeout=TWO_TICKETS_TIMEOUT_SECONDS
            )
        except (*_PROVIDER_ERRORS, TimeoutError) as exc:
            logger.warning(
                "One-way fares for two tickets failed",
                extra={
                    "event": "activity.price_ticket.two_tickets_failed",
                    "trip_id": trip["trip_id"],
                    "provider": provider,
                    "error_type": type(exc).__name__,
                },
            )
            continue
        if outbound and returns:
            search = search_digest(trip["adults"], trip["flight_prefs"])
            return {"search": search, "provider": provider, "outbound": outbound, "return": returns}
    return None


async def _two_tickets_or_none(trip: TripDetails, legs: Sequence[LegData]) -> dict[str, Any] | None:
    """``_two_tickets``, but whatever goes wrong, the one ticket still gets its price."""
    try:
        return await _two_tickets(trip, legs[0], legs[1])
    except Exception as exc:  # noqa: BLE001 - a spent budget stops the ticket's own search, not this one
        logger.warning(
            "No two-ticket fares for this check",
            extra={
                "event": "activity.price_ticket.two_tickets_failed",
                "trip_id": trip["trip_id"],
                "error_type": type(exc).__name__,
            },
        )
        return None


# --------------------------------------------------------------------------
# Mock mode
# --------------------------------------------------------------------------


def _mock_options(trip: TripDetails, leg: LegData) -> list[LegOption]:
    response = mock_flight_search(
        origin=leg["origin"],
        destination=leg["destination"],
        departure_date=leg["depart_date"],
        adults=trip["adults"],
        max_stops=_trip_max_stops(trip),
    )
    options: list[LegOption] = []
    for item in response.get("flights", []):
        if not isinstance(item, dict):
            continue
        flat = {
            **item,
            "departure_time": (item.get("departure") or {}).get("dateTime"),
            "departure_airport": (item.get("departure") or {}).get("airport"),
            "arrival_airport": (item.get("arrival") or {}).get("airport"),
        }
        option = option_from_flight(flat, price_kind="one_way")
        if option is not None:
            options.append(option)
    return _airline_filter(options, trip)


def _priced(option: LegOption, price: Decimal, kind: str, assumes: dict[str, str]) -> LegOption:
    return {**option, "price": str(price), "price_kind": kind, "assumes": assumes}  # type: ignore[typeddict-item]


def _price_mock(trip: TripDetails, ticket: TicketData, legs: Sequence[LegData]) -> Priced:
    if ticket["kind"] != "round_trip":
        leg = legs[0]
        board = build_board(_mock_options(trip, leg), keep=leg["picked_key"], excluded=frozenset())
        return price_one_way(board, leg["picked_key"], MOCK_PROVIDER), [(leg["leg_id"], board)], one_way_fares(board, ())
    out_leg, ret_leg = legs
    outs, rets = _mock_options(trip, out_leg), _mock_options(trip, ret_leg)
    if not outs or not rets:
        return failed_price(_picks_key(legs)), [], {}
    cheapest_return = min(Decimal(r["price"]) for r in rets)
    out_board = build_board(
        [_priced(o, Decimal(o["price"]) + cheapest_return, "from", {}) for o in outs],
        keep=out_leg["picked_key"],
        excluded=frozenset(),
    )
    chosen = choose_outbound(out_board, out_leg["picked_key"])
    ret_board: list[LegOption] = []
    if chosen is not None:
        base = next(Decimal(o["price"]) for o in outs if o["key"] == chosen["key"])
        ret_board = build_board(
            [_priced(r, base + Decimal(r["price"]), "total", {"0": chosen["key"]}) for r in rets],
            keep=ret_leg["picked_key"],
            excluded=frozenset(),
        )
    price = price_round_trip(out_board, ret_board, out_leg["picked_key"], ret_leg["picked_key"], MOCK_PROVIDER)
    fares = {}
    for out in outs:
        # The mock's fares add up, so every pair is known.
        totals = [_priced(r, Decimal(out["price"]) + Decimal(r["price"]), "total", {"0": out["key"]}) for r in rets]
        fares.update(return_fares(out["key"], totals, {}))
    fares.update(cheapest_open_fare(out_board, fares, ()))
    return price, [(out_leg["leg_id"], out_board), (ret_leg["leg_id"], ret_board)], fares


# --------------------------------------------------------------------------
# The activity
# --------------------------------------------------------------------------


async def _price_ticket(trip: TripDetails, ticket: TicketData, legs: list[LegData]) -> Priced:
    if settings.mock_skiplagged_api:
        return _price_mock(trip, ticket, legs)
    if ticket["kind"] == "round_trip" and len(legs) == 2:
        return await _price_round_trip(trip, legs[0], legs[1])
    if ticket["kind"] == "one_way" and len(legs) == 1:
        return await _price_one_way(trip, legs[0])
    # Multi-city tickets are priced by ITA Matrix (its own queue).
    return failed_price(_picks_key(legs)), [], {}


async def _price_through_searchapi(
    trip: TripDetails, ticket: TicketData, legs: list[LegData]
) -> tuple[Priced, dict[str, Any] | None]:
    """The ticket, its boards and fares, and who sells it at that price."""
    try:
        priced = await searchapi_pricing.price_ticket(
            SearchApiClient(),
            searchapi_ticket_query(trip, ticket["kind"], legs),
            [leg["picked_key"] for leg in legs],
            positions=[leg["position"] for leg in legs],
            excluded=_excluded(trip),
            rule=fare_rule(trip),
        )
    except SearchApiError as exc:
        logger.warning(
            "SearchApi could not price the ticket",
            extra={
                "event": "activity.price_ticket.searchapi_failed",
                "trip_id": trip["trip_id"],
                "error_type": type(exc).__name__,
            },
        )
        return (failed_price(_picks_key(legs)), [], {}), None
    fare: dict[str, Any] | None = dict(priced.fare) if priced.fare is not None else None
    if fare is not None and priced.left_out_price is not None:
        fare["left_out_price"] = _cents(priced.left_out_price)
    boards = [(leg["leg_id"], board) for leg, board in zip(legs, priced.boards, strict=False)]
    return (priced.price, boards, priced.fares), fare


def searchapi_ticket_query(trip: TripDetails, kind: str, legs: Sequence[LegData]) -> FlightQuery:
    return searchapi_query(trip, kind, [(leg["origin"], leg["destination"], leg["depart_date"]) for leg in legs])  # type: ignore[arg-type]


def fare_rule(trip: TripDetails) -> FareRule:
    prefs = trip["flight_prefs"]
    return FareRule(bool(prefs.get("include_basic_fares")), bool(prefs.get("include_agency_fares")))


@activity.defn
async def price_ticket_activity(payload: PriceTicketInput) -> PriceTicketResult:
    """Price one ticket; ``failed`` (never an exception) when every source fails.

    Every provider call is billed to the trip's owner, like the trip-level
    fetch. A refused call (the owner's budget or a global backstop) stops the
    ticket with a Temporal error rather than marking it failed. The exception
    is the owner's Google share: other providers are asked instead.
    """
    trip, ticket = payload["trip"], payload["ticket"]
    legs = sorted(ticket["legs"], key=lambda leg: leg["position"])
    beside: asyncio.Task[dict[str, Any] | None] | None = None
    two_tickets: dict[str, Any] | None = None
    fare: dict[str, Any] | None = None
    through_searchapi = trip.get("price_source") == SEARCHAPI and not settings.mock_skiplagged_api
    try:
        with spend.bill_to(await _owner_subject(trip)):
            if through_searchapi:
                (price, boards, fares), fare = await _price_through_searchapi(trip, ticket, legs)
            else:
                if ticket["kind"] == "round_trip" and len(legs) == 2 and not settings.mock_skiplagged_api:
                    beside = asyncio.create_task(_two_tickets_or_none(trip, legs))
                price, boards, fares = await _price_ticket(trip, ticket, legs)
                two_tickets = await beside if beside is not None else None
    except BUDGET_STOP_ERRORS as exc:
        raise _budget_application_error(exc) from exc
    except Exception as exc:  # noqa: BLE001 - one ticket's failure must not sink the run
        logger.warning(
            "Ticket pricing failed",
            exc_info=exc,
            extra={
                "event": "activity.price_ticket.failed",
                "trip_id": trip["trip_id"],
                "error_type": type(exc).__name__,
            },
        )
        price, boards, fares = failed_price(_picks_key(legs)), [], {}
    finally:
        if beside is not None and not beside.done():
            beside.cancel()
    if price.status == "failed":
        boards, fares = [], {}
    logger.info(
        "Priced a ticket",
        extra={
            "event": "activity.price_ticket.ok",
            "trip_id": trip["trip_id"],
            "status": price.status,
            "provider": price.provider,
            "kind": ticket["kind"],
        },
    )
    result = _result(trip, ticket, price, boards, fares)
    if two_tickets is not None:
        result["two_tickets"] = two_tickets
    if fare is not None:
        result["fare"] = fare
    return result
