"""Who sells a trip's flights or hotel right now, and the links that lead there.

VPT books nothing and takes no payment: a link opens the seller's own page.
The sellers are asked for when the user opens the Book step, because the last
check can be a day old, and what is found is kept for ten minutes. The searches
are charged to the user like any other.

Google's flight links are forms to submit, which a link in an app can't do, so
each option gets a path on this API (``/v1/book/{id}``) that does it.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import secrets
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from redis.exceptions import RedisError

from app.clients.booking_mock import mock_hotel_sellers, mock_sellers
from app.clients.searchapi import BookingLink, HotelSeller, SearchApiClient, SearchApiError, ticket_query
from app.core.airlines import airline_display_name
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.config import settings
from app.core.constants import StopsMode
from app.core.errors import MeterUnavailable, NotPricedYet, SellersUnavailable
from app.db.redis import redis_client
from app.schemas.booking import BookingKind, BookingOption, BookingOptions, BookingTicket
from app.schemas.trip import (
    FlightPrefs,
    HotelOffer,
    HotelPrefs,
    TripDetail,
    TripDetailResponse,
    TripLegDetail,
    TripTicketOut,
)
from app.services.fare_rules import FareOption, FareRule, fare_options
from app.services.flight_memory import RECENT, FlightMemory
from app.services.guards import RELEASE_IF_OWNER_LUA
from app.services.leg_boards import label_from_key
from app.services.searchapi_pricing import ticket_fares

logger = logging.getLogger(__name__)

NOT_SOLD = "These flights aren't listed any more. Pick others, or refresh the trip."
NO_SELLERS = "No one lists a price for this right now."
ANY_ROOM = "Each price is the site's lowest for any room. Look for the kind of room you want on their site."
# How long a second tap waits for the first one's answer.
WAIT_STEP_SECONDS, WAIT_STEPS = 0.5, 90


async def _save(key: str, value: str, ttl: int) -> None:
    try:
        await redis_client.set(key, value, ex=ttl)
    except (RedisError, OSError) as exc:
        raise MeterUnavailable("Booking links are unavailable. Try again shortly.") from exc


async def _link_path(link: BookingLink | None) -> str | None:
    """A path on this API that leads to ``link``. The id is random, so it needs no sign-in and says nothing."""
    if link is None:
        return None
    link_id = secrets.token_urlsafe(18)
    await _save(
        CacheKeys.booking_link(link_id), json.dumps({"url": link.url, "form": link.form}), CacheTTL.BOOKING_LINK
    )
    return f"/v1/book/{link_id}"


async def find_link(link_id: str) -> BookingLink | None:
    """Where a Book button leads, or None once it has expired. Raises RedisError or OSError when Redis is down."""
    raw = await redis_client.get(CacheKeys.booking_link(link_id))
    if not raw:
        return None
    saved = json.loads(raw)
    return BookingLink(saved["url"], saved["form"])


def _flight_key(leg: TripLegDetail) -> str | None:
    """The flight the trip shows for a leg: the pick, or the one its price is for, else the first listed."""
    if leg.picked_key:
        return leg.picked_key
    options = leg.board.options if leg.board else []
    return next((option.key for option in options if option.priced), options[0].key if options else None)


def _route(legs: list[TripLegDetail]) -> str:
    """``SFO → LIS → SFO``; an open jaw starts again after a comma."""
    text, at = "", None
    for leg in legs:
        joined = f" → {leg.destination}"
        text += joined if leg.origin == at else f"{', ' if text else ''}{leg.origin}{joined}"
        at = leg.destination
    return text


def _includes(option: FareOption) -> list[str]:
    """What the seller says about the fare. Bags come from its bag list, which has the prices, when it has one."""
    offer = option.offer
    perks = [perk for perk in offer.perks if not offer.bags or "bag" not in perk.lower() or "conditions" in perk]
    unknown = ["Doesn't say if you can choose seats"] if option.fare["seat"] == "unknown" else []
    return [*unknown, *perks, *offer.bags]


async def _fare_option(option: FareOption) -> BookingOption:
    offer = option.offer
    return BookingOption(
        seller=offer.seller,
        name=offer.name,
        price=offer.price,
        includes=_includes(option),
        sold_by_airline=option.fare["sold_by_airline"],
        tracked=option.tracked,
        fits=option.fits,
        link=await _link_path(offer.link),
    )


async def _ticket(
    client: SearchApiClient, trip: TripDetail, ticket: TripTicketOut, legs: list[TripLegDetail], keys: list[str]
) -> BookingTicket:
    prefs = trip.flight_prefs or FlightPrefs()
    query = ticket_query(
        ticket.kind,  # type: ignore[arg-type]
        [(leg.origin, leg.destination, leg.depart_date) for leg in legs],
        adults=trip.adults,
        cabin=prefs.cabin.value,
        max_stops="none" if prefs.stops_mode == StopsMode.NONSTOP else None,
        airlines=prefs.airlines,
        exclude_basic=not prefs.include_basic_fares,
    )
    rule = FareRule(prefs.include_basic_fares, prefs.include_agency_fares)
    fares: list[FareOption] | None
    if settings.mock_prices:
        airline = airline_display_name(label_from_key(keys[0])[:2]) or "Airline"
        made_up = mock_sellers(ticket.price or Decimal(500), query.cabin, airline)
        fares = fare_options(made_up, rule, cabin=query.cabin, airline_names={airline})
    else:
        # The last check's lists and tokens save the walk; who sells the flights is always asked now.
        memory = FlightMemory(client, redis_client, query, lists=RECENT)
        await memory.look_ahead(keys)
        try:
            fares = await ticket_fares(memory, query, keys, rule)
        finally:
            await memory.close()
    problem = NOT_SOLD if fares is None else None if fares else NO_SELLERS
    return BookingTicket(
        ticket_id=ticket.id,
        title=_route(legs),
        detail=" + ".join(label_from_key(key) for key in keys),
        last_price=ticket.price,
        options=[await _fare_option(fare) for fare in fares or []],
        problem=problem,
    )


async def _flights(client: SearchApiClient, trip: TripDetail) -> list[BookingTicket]:
    legs = {leg.id: leg for leg in trip.legs}
    asked = []
    for ticket in trip.tickets:
        own = [legs[leg_id] for leg_id in ticket.leg_ids if leg_id in legs]
        keys = [key for leg in own if (key := _flight_key(leg)) is not None]
        if not own or len(keys) != len(own):
            raise NotPricedYet()
        asked.append((ticket, own, keys))
    if not asked:
        raise NotPricedYet()
    answers = await asyncio.gather(
        *(_ticket(client, trip, ticket, own, keys) for ticket, own, keys in asked), return_exceptions=True
    )
    for answer in answers:  # Raised only now, so no search is left running.
        if isinstance(answer, BaseException):
            raise answer
    return [answer for answer in answers if isinstance(answer, BookingTicket)]


def _stay_text(check_in: date, check_out: date) -> str:
    nights = (check_out - check_in).days
    return f"{check_in:%b} {check_in.day} to {check_out:%b} {check_out.day}, {nights} night{'' if nights == 1 else 's'}"


def _shown_hotel(detail: TripDetailResponse) -> HotelOffer | None:
    """The hotel the trip shows: the pick, or the cheapest."""
    offers = detail.price_history[0].hotel_offers if detail.price_history else []
    picked = detail.trip.picked_hotel
    if picked is not None:
        return next((offer for offer in offers if offer.stable_key == picked.key), None)
    return min(offers, key=lambda offer: offer.price, default=None)


def _dollars(price: Decimal) -> str:
    return f"{price:,.0f}" if price == price.to_integral_value() else f"{price:,.2f}"


async def _hotel_option(seller: HotelSeller, prefs: HotelPrefs, tracked: bool) -> BookingOption:
    includes = []
    if prefs.rooms > 1:
        includes.append(f"{prefs.rooms} rooms at ${_dollars(seller.price)} each. The link opens with 1 room.")
    if seller.free_cancellation_until:
        includes.append(f"Free cancellation until {seller.free_cancellation_until}")
    if short := seller.too_small(prefs.adults_per_room):
        guests = f"{seller.guests} guest{'' if seller.guests == 1 else 's'}"
        includes.append(f"Price is for {guests}, not {prefs.adults_per_room}")
    return BookingOption(
        seller=seller.seller,
        price=seller.price * prefs.rooms,
        includes=includes,
        free_cancellation_until=seller.free_cancellation_until,
        tracked=tracked and not short,
        fits=not short,
        link=await _link_path(seller.link),
    )


async def _hotel(
    client: SearchApiClient, trip: TripDetail, hotel: HotelOffer | None, stay: tuple[date, date | None]
) -> BookingTicket:
    check_in, check_out = stay
    if hotel is None or check_out is None:
        raise NotPricedYet()
    prefs = trip.hotel_prefs or HotelPrefs()
    if settings.mock_prices:
        sellers = mock_hotel_sellers(hotel.price / prefs.rooms)
    else:
        sellers = await client.list_hotel_sellers(
            hotel_id=hotel.id,
            checkin=check_in.isoformat(),
            checkout=check_out.isoformat(),
            adults=prefs.adults_per_room,
        )
    # The trip's price is for a kind of room; these are each site's lowest, for any room, so none is the tracked one.
    any_room = not prefs.preferred_room_types and not prefs.preferred_views
    rooms = f", {prefs.rooms} rooms" if prefs.rooms > 1 else ""
    return BookingTicket(
        title=hotel.name,
        detail=_stay_text(check_in, check_out) + rooms,
        last_price=hotel.price if any_room else None,
        options=[await _hotel_option(seller, prefs, any_room and index == 0) for index, seller in enumerate(sellers)],
        problem=None if sellers else NO_SELLERS,
        note=ANY_ROOM if sellers and not any_room else None,
    )


def _digest(detail: TripDetailResponse, stay: tuple[date, date | None]) -> str:
    """What the answer depends on: the flights or hotel shown, their search, and the fare settings."""
    trip = detail.trip
    newest = detail.price_history[0].id if detail.price_history else None
    parts: list[Any] = [
        str(newest),
        [[leg.origin, leg.destination, str(leg.depart_date), _flight_key(leg)] for leg in trip.legs],
        [[str(leg_id) for leg_id in ticket.leg_ids] for ticket in trip.tickets],
        trip.adults,
        trip.flight_prefs.model_dump(mode="json") if trip.flight_prefs else None,
        trip.hotel_prefs.model_dump(mode="json") if trip.hotel_prefs else None,
        [hotel.id, str(hotel.price)] if (hotel := _shown_hotel(detail)) is not None else None,
        [str(day) for day in stay],
    ]
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


async def _cached(key: str) -> BookingOptions | None:
    try:
        raw = await redis_client.get(key)
        return BookingOptions.model_validate_json(raw) if raw else None
    except (RedisError, OSError, ValueError):
        return None


async def booking_options(
    detail: TripDetailResponse,
    kind: BookingKind,
    *,
    stay: tuple[date, date | None],
    before_search: Callable[[], Awaitable[None]],
) -> BookingOptions:
    """Who sells the trip's flights or hotel now. ``before_search`` refuses a search the user can't pay for.

    Raises:
        NotPricedYet: no check has found flights, or the hotel, to book.
        SellersUnavailable: SearchApi could not answer.
    """
    trip = detail.trip
    key = CacheKeys.booking_options(str(trip.id), kind, _digest(detail, stay))
    if (known := await _cached(key)) is not None:
        return known
    await before_search()
    lock, mine = f"{key}:lock", secrets.token_urlsafe(8)
    for _ in range(WAIT_STEPS):
        if await _claim(lock, mine):
            break
        await asyncio.sleep(WAIT_STEP_SECONDS)
        if (known := await _cached(key)) is not None:
            return known
    else:
        raise SellersUnavailable()
    try:
        # Another tap can have finished between the last look and the claim.
        if (known := await _cached(key)) is not None:
            return known
        return await _look_up(detail, kind, stay, key)
    finally:
        await _release(lock, mine)


async def _claim(lock: str, mine: str) -> bool:
    """Whether this request is the one that searches; another tap for the same thing waits for its answer."""
    try:
        return bool(await redis_client.set(lock, mine, nx=True, ex=CacheTTL.BOOKING_LOCK))
    except (RedisError, OSError) as exc:
        raise MeterUnavailable() from exc


async def _release(lock: str, mine: str) -> None:
    """Free the lock, unless it expired and another request holds it now."""
    try:
        await redis_client.eval(RELEASE_IF_OWNER_LUA, 1, lock, mine)
    except (RedisError, OSError):
        logger.warning("A booking lookup's lock was left to expire", extra={"event": "booking.lock.kept"})


async def _look_up(
    detail: TripDetailResponse, kind: BookingKind, stay: tuple[date, date | None], key: str
) -> BookingOptions:
    trip = detail.trip
    client = SearchApiClient()
    try:
        tickets = (
            await _flights(client, trip)
            if kind == "flight"
            else [await _hotel(client, trip, _shown_hotel(detail), stay)]
        )
    except SearchApiError as exc:
        logger.warning(
            "Could not list who sells a trip",
            extra={
                "event": "booking.options.failed",
                "trip_id": str(trip.id),
                "kind": kind,
                "error_type": type(exc).__name__,
            },
        )
        raise SellersUnavailable() from exc
    prefs = trip.hotel_prefs or HotelPrefs()
    found = BookingOptions(
        kind=kind,
        checked_at=datetime.now(UTC),
        travelers=trip.adults if kind == "flight" else prefs.adults_per_room * prefs.rooms,
        tickets=tickets,
    )
    listed = all(ticket.options for ticket in tickets)
    await _save(key, found.model_dump_json(), CacheTTL.BOOKING_OPTIONS if listed else CacheTTL.BOOKING_NOTHING)
    logger.info(
        "Listed who sells a trip",
        extra={
            "event": "booking.options.found",
            "trip_id": str(trip.id),
            "kind": kind,
            "options": sum(len(ticket.options) for ticket in tickets),
            "moved": str(_moved(tickets)),
        },
    )
    return found


def _moved(tickets: list[BookingTicket]) -> Decimal:
    """How far the tracked fares are from the last check's prices."""
    return sum(
        (
            option.price - ticket.last_price
            for ticket in tickets
            for option in ticket.options
            if option.tracked and ticket.last_price is not None
        ),
        Decimal(0),
    )
