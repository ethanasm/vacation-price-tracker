"""Price one ticket of a trip: its legs' boards and the ticket's price.

Every kind of ticket is walked one flight at a time through SearchApi
(``app.services.searchapi_pricing``), and nothing else is asked. Every price is
a fare sold for exactly those flights; a pick that is not listed is
``pick_not_found``.

Never raises for a failed search: the ticket comes back ``failed`` with no
boards, and the rest of the run (other tickets, the hotel) goes on. A spent
budget is raised, as a Temporal error.
"""

from __future__ import annotations

import itertools
import logging
import uuid
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from app.clients.price_mock import mock_flight_search
from app.clients.searchapi import FlightQuery, SearchApiClient, SearchApiError
from app.core import spend
from app.core.config import settings
from app.core.constants import MOCK_SOURCE
from app.core.spend import BUDGET_STOP_ERRORS
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.snapshot_ticket import SnapshotTicketFares, SnapshotTicketPrice
from app.services import searchapi_pricing
from app.services.fare_rules import FareRule
from app.services.flight_memory import NEVER, RECENT, FlightMemory
from app.services.ticket_fares import (
    SEARCH,
    Fares,
    join_picks,
    merge_fares,
    search_digest,
    ticket_search,
    with_ticket_price,
)
from app.services.ticket_pricing import (
    LegOption,
    PriceKind,
    TicketPrice,
    build_board,
    choose_outbound,
    failed_price,
    option_from_flight,
)
from sqlalchemy import select
from temporalio import activity

from worker.activities.price_check import (
    _budget_application_error,
    _owner_subject,
    _trip_max_stops,
    searchapi_query,
)
from worker.activities.search_plan import trip_plan
from worker.types import LegData, PriceTicketInput, PriceTicketResult, TicketData, TripDetails

logger = logging.getLogger(__name__)

Boards = list[tuple[str, list[LegOption]]]
# A ticket's price, its legs' boards, and every fare the search listed.
Priced = tuple[TicketPrice, Boards, Fares]


def _cents(amount: Decimal | None) -> str | None:
    return str(amount.quantize(Decimal("0.01"))) if amount is not None else None


def trip_search(trip: TripDetails) -> str:
    """The search the fares of the trip's tickets answer (``ticket_search``)."""
    return ticket_search(search_digest(trip["adults"], trip["flight_prefs"]))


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
        "boards": [{"leg_id": leg_id, "offers": [dict(o) for o in offers]} for leg_id, offers in boards],
        "fares": {**with_ticket_price(fares, price), SEARCH: trip_search(trip)},
    }


def _picks_key(legs: Sequence[LegData]) -> str:
    return join_picks([leg["picked_key"] for leg in legs])


def _excluded(trip: TripDetails) -> frozenset[str]:
    return frozenset(trip.get("excluded_flight_keys") or [])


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
    return options


def _price_mock(trip: TripDetails, legs: Sequence[LegData]) -> Priced:
    """A ticket of any number of flights whose made-up price is the sum of its flights' prices."""
    listed = [_mock_options(trip, leg) for leg in legs]
    if not all(listed):
        return failed_price(_picks_key(legs)), [], {}
    boards: Boards = []
    assumes: dict[str, str] = {}
    spent, found = Decimal(0), True
    for index, (leg, options) in enumerate(zip(legs, listed, strict=True)):
        last = index == len(legs) - 1
        kind: PriceKind = "one_way" if len(legs) == 1 else "total" if last else "from"
        rest = sum((min(Decimal(o["price"]) for o in later) for later in listed[index + 1 :]), Decimal(0))
        rows: list[LegOption] = [
            {**o, "price": str(spent + Decimal(o["price"]) + rest), "price_kind": kind, "assumes": dict(assumes)}
            for o in options
        ]
        board = build_board(rows, keep=leg["picked_key"], excluded=frozenset()) if found else []
        boards.append((leg["leg_id"], board))
        chosen = choose_outbound(board, leg["picked_key"])
        found = found and chosen is not None
        if chosen is not None:
            assumes[str(index)] = chosen["key"]
            spent = Decimal(chosen["price"]) - rest
    cheapest = sum((min(Decimal(o["price"]) for o in options) for options in listed), Decimal(0))
    picks = [leg["picked_key"] for leg in legs]
    price = TicketPrice(
        spent if found else None,
        "picked" if all(picks) else "cheapest",
        _picks_key(legs),
        cheapest,
        MOCK_SOURCE,
        "ok" if found else "pick_not_found",
    )
    # The mock's fares add up, so every combination is known.
    fares = merge_fares(
        *(
            {join_picks([o["key"] for o in combination]): str(sum(Decimal(o["price"]) for o in combination))}
            for combination in itertools.product(*listed)
        )
    )
    return price, boards, fares


# --------------------------------------------------------------------------
# The activity
# --------------------------------------------------------------------------


async def _price_through_searchapi(
    trip: TripDetails, ticket: TicketData, legs: list[LegData]
) -> tuple[Priced, dict[str, Any] | None]:
    """The ticket, its boards and fares, and who sells it at that price."""
    query = searchapi_ticket_query(trip, ticket["kind"], legs)
    picks = [leg["picked_key"] for leg in legs]
    # A new pick changes no list, so recent ones will do; its sellers are always asked now.
    lists = RECENT if await _only_picks_changed(trip, ticket["ticket_id"], join_picks(picks)) else NEVER
    memory = FlightMemory(SearchApiClient(), redis_client, query, lists=lists)
    try:
        await memory.look_ahead(picks)
        priced = await searchapi_pricing.price_ticket(
            memory,
            query,
            picks,
            positions=[leg["position"] for leg in legs],
            excluded=_excluded(trip),
            rule=fare_rule(trip),
            open_lookups=trip_plan(trip).open_lookups,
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
    finally:
        await memory.close()
    fare: dict[str, Any] | None = dict(priced.fare) if priced.fare is not None else None
    if fare is not None and priced.left_out_price is not None:
        fare["left_out_price"] = _cents(priced.left_out_price)
        if priced.left_out is not None:
            fare["left_out"] = dict(priced.left_out)
    boards = [(leg["leg_id"], board) for leg, board in zip(legs, priced.boards, strict=False)]
    return (priced.price, boards, priced.fares), fare


async def _only_picks_changed(trip: TripDetails, ticket_id: str, picks_key: str) -> bool:
    """Whether the ticket's last check answered the same search for other picks.

    That is how a check started by a new pick looks. The daily check, a refresh
    and an edit of the search ask for everything again, unless the pick's own
    check was never saved: then the next one follows the pick.
    """
    try:
        async with AsyncSessionLocal() as session:
            last = (
                await session.execute(
                    select(SnapshotTicketPrice.picks_key, SnapshotTicketFares.fares)  # type: ignore[call-overload]
                    .join(
                        SnapshotTicketFares,
                        (SnapshotTicketFares.snapshot_id == SnapshotTicketPrice.snapshot_id)
                        & (SnapshotTicketFares.ticket_id == SnapshotTicketPrice.ticket_id),
                    )
                    .where(SnapshotTicketPrice.ticket_id == uuid.UUID(ticket_id))
                    .order_by(SnapshotTicketPrice.created_at.desc())
                    .limit(1)
                )
            ).first()
    except Exception as exc:  # noqa: BLE001 - asking again is always right, only slower
        logger.warning(
            "Could not read the ticket's last check",
            exc_info=exc,
            extra={"event": "activity.price_ticket.last_check_failed", "trip_id": trip["trip_id"]},
        )
        return False
    return last is not None and last[0] != picks_key and last[1].get(SEARCH) == trip_search(trip)


def searchapi_ticket_query(trip: TripDetails, kind: str, legs: Sequence[LegData]) -> FlightQuery:
    return searchapi_query(trip, kind, [(leg["origin"], leg["destination"], leg["depart_date"]) for leg in legs])  # type: ignore[arg-type]


def fare_rule(trip: TripDetails) -> FareRule:
    prefs = trip["flight_prefs"]
    return FareRule(bool(prefs.get("include_basic_fares")), bool(prefs.get("include_agency_fares")))


@activity.defn
async def price_ticket_activity(payload: PriceTicketInput) -> PriceTicketResult:
    """Price one ticket; ``failed`` (never an exception) when SearchApi cannot.

    Every search is billed to the trip's owner. A refused one (the owner's
    budget or a global backstop) stops the ticket with a Temporal error rather
    than marking it failed.
    """
    trip, ticket = payload["trip"], payload["ticket"]
    legs = sorted(ticket["legs"], key=lambda leg: leg["position"])
    fare: dict[str, Any] | None = None
    try:
        with spend.bill_to(await _owner_subject(trip)):
            if settings.mock_prices:
                price, boards, fares = _price_mock(trip, legs)
            else:
                (price, boards, fares), fare = await _price_through_searchapi(trip, ticket, legs)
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
    if fare is not None:
        result["fare"] = fare
    return result
