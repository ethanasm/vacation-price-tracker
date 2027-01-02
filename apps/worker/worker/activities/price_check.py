import asyncio
import functools
import hashlib
import json
import logging
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from app.clients.price_mock import mock_hotel_search
from app.clients.searchapi import (
    FlightQuery,
    SearchApiClient,
    SearchApiError,
    TicketKind,
    insights_json,
    ticket_query,
)
from app.core import spend
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.config import settings
from app.core.constants import MOCK_SOURCE, SEARCHAPI
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.core.spend import BUDGET_STOP_ERRORS
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_draft import TripDraft
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_leg import TripLeg, TripTicket
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.models.user import User
from app.schemas.hotel_search import HotelRoom, HotelSearchHotel
from app.services.accounts import allowance_of, load_account, uncovered_trips
from app.services.checks_due import kept_for_checks
from app.services.compared_trips import check_priced
from app.services.hotel_identity import property_key, readable
from app.services.hotel_search import hotel_search_key
from app.services.insights import one_ticket_insights, recorded_hotel_search
from app.services.ticket_fares import FARE_SETTINGS
from app.services.trip_legs import ensure_trip_legs, flight_basis_key, is_plain, load_live, stay_dates
from sqlalchemy import delete, func, tuple_
from sqlalchemy.exc import IntegrityError
from sqlmodel import select
from temporalio import activity
from temporalio.exceptions import ApplicationError

from worker.activities.daily_checks import note_skipped
from worker.activities.search_plan import trip_plan
from worker.types import (
    NEEDS_TICKETS,
    FetchResult,
    FilterInput,
    FilterOutput,
    HotelPrefsData,
    PriceCheckAdmission,
    PriceTicketResult,
    SaveSnapshotInput,
    TripDetails,
)

logger = logging.getLogger(__name__)

VIEW_KEYWORDS = {
    "ocean": ["ocean", "sea", "water", "beach"],
    "city": ["city", "skyline", "urban"],
    "garden": ["garden", "courtyard", "pool"],
}

PRICE_FIELDS = ("price", "total_price", "amount")
NESTED_PRICE_FIELDS = ("total", "total_price", "amount", "grandTotal", "base")

SEARCHAPI_MAX_HOTELS = 40

#: The type of the error that says a check's trip was deleted. ``PriceCheckWorkflow`` ends quietly on it.
TRIP_GONE = "TripGone"


def _budget_application_error(exc: Exception) -> ApplicationError:
    """Wrap a spend stop as a Temporal error.

    Covers the three reasons a provider call is refused before it is made: a
    tripped global breaker, the trip owner's daily call budget, and a meter
    that cannot be read. The first two reset at UTC midnight, so they are
    non-retryable. An unreadable meter is usually a Redis blip, so it stays
    retryable: nothing is sent until the meter answers. With the workflow's
    `return_exceptions=True`, a one-sided stop still snapshots the other
    side's data with this error recorded.
    """
    logger.warning(
        "Provider calls stopped during fetch: %s",
        type(exc).__name__,
        extra={"event": "activity.fetch.budget_stop", "error_type": type(exc).__name__},
    )
    retryable = isinstance(exc, spend.MeterUnavailable)
    return ApplicationError(str(exc), type=type(exc).__name__, non_retryable=not retryable)


def trip_gone(trip_id: str) -> ApplicationError:
    """The trip was deleted. Not retryable: asking again can't bring it back, and whatever waits for the check would wait forever."""
    return ApplicationError(f"Trip not found for id={trip_id}", type=TRIP_GONE, non_retryable=True)


async def _forget_deleted_owner(user_id: str) -> None:
    """A search that finished after its owner's account was deleted leaves no spend under that account. Best effort."""
    try:
        async with AsyncSessionLocal() as session:
            found = await session.execute(select(User.id).where(User.id == uuid.UUID(user_id)))
            if found.first() is not None:
                return
        await spend.forget_user(user_id)
    except Exception as exc:
        logger.warning(
            "Could not check for a deleted owner's spend",
            exc_info=exc,
            extra={"event": "spend.forget_failed", "user_id": user_id},
        )


@asynccontextmanager
async def billed_to(subject: spend.Subject) -> AsyncIterator[None]:
    """Bill the block's provider calls to ``subject``."""
    with spend.bill_to(subject):
        try:
            yield
        finally:
            await _forget_deleted_owner(subject.user_id)


async def _load_owner_subject(trip_id: str) -> spend.Subject:
    """Look the trip's owner up in the database (payloads without ``user_id``)."""
    async with AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(User.id, User.email).join(Trip, Trip.user_id == User.id).where(Trip.id == uuid.UUID(trip_id))
            )
        ).first()
    if row is None:
        raise trip_gone(trip_id)
    return spend.subject_for(row[0], row[1])


async def _owner_subject(trip: TripDetails) -> spend.Subject:
    """Who pays for this trip's provider calls: the trip's owner."""
    user_id = trip.get("user_id")
    if user_id:
        allowance = trip.get("owner_allowance")
        on_demand = trip.get("on_demand", False)
        return spend.Subject(
            user_id=user_id,
            exempt=bool(trip.get("owner_exempt", False)),
            allowance=spend.Allowance(**allowance) if allowance else None,
            # A scheduled check may use the searches kept for checks. A sweep clears this.
            daily_check=not on_demand,
            plan=trip.get("owner_plan", "free"),
            kept=spend.Kept(**trip.get("kept_for_checks", {})) if on_demand else spend.Kept(),
        )
    return await _load_owner_subject(trip["trip_id"])


def _billed_to_owner[R](
    fn: Callable[[TripDetails], Awaitable[R]],
) -> Callable[[TripDetails], Awaitable[R]]:
    """Bill every provider call the activity makes to the trip's owner.

    The daily cron and a manual refresh both end up here, so both charge the
    same per-user budget. Without a bound subject the provider clients refuse
    the call.
    """

    @functools.wraps(fn)
    async def wrapper(trip: TripDetails) -> R:
        async with billed_to(await _owner_subject(trip)):
            return await fn(trip)

    return wrapper


@activity.defn
async def admit_price_check_activity(trip: TripDetails) -> PriceCheckAdmission:
    """Decide whether the trip's owner can afford a price check today.

    An owner with fewer searches left than the check usually makes skips it, so
    the cron stops spending on a user who is out of budget. The meter each
    search is charged to is still the hard limit; this is the early exit. An unreadable meter raises, and Temporal retries the activity.
    """
    if not trip.get("owner_may_check", True):
        logger.info(
            "Skipping price check: the owner's plan does not cover the trip",
            extra={"event": "price_check.skipped_plan", "trip_id": trip["trip_id"], "user_id": trip.get("user_id")},
        )
        return {"admitted": False, "reason": "not_covered"}
    if settings.mock_prices:
        return {"admitted": True, "reason": None}
    subject = await _owner_subject(trip)
    remaining, needed = await spend.searches_remaining(subject), trip_plan(trip).searches
    if remaining < needed:
        logger.info(
            "Skipping price check: owner is out of searches for today",
            extra={
                "event": "price_check.skipped_budget",
                "trip_id": trip["trip_id"],
                "user_id": subject.user_id,
                "remaining": remaining,
                "needed": needed,
            },
        )
        if not trip.get("on_demand"):
            await note_skipped(trip["trip_id"])
        return {"admitted": False, "reason": "provider_budget"}
    return {"admitted": True, "reason": None}


@activity.defn
async def load_trip_details(trip_id: str) -> TripDetails:
    logger.info(
        "Loading trip details for trip_id=%s",
        trip_id,
        extra={"event": "activity.load_trip.start", "trip_id": trip_id},
    )
    async with AsyncSessionLocal() as session:
        trip = await session.get(Trip, uuid.UUID(trip_id))
        if not trip:
            logger.info(
                "Trip not found for trip_id=%s",
                trip_id,
                extra={"event": "activity.load_trip.not_found", "trip_id": trip_id},
            )
            raise trip_gone(trip_id)

        flight_prefs = (
            (await session.execute(select(TripFlightPrefs).where(TripFlightPrefs.trip_id == trip.id))).scalars().first()
        )
        hotel_prefs = (
            (await session.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip.id))).scalars().first()
        )

        # A bought side is untracked whatever its stored flag says (the same
        # rule as HAS_SIDE_TO_TRACK and has_side_to_track), so a stale-true
        # flag never makes the sweep fetch a side the user already bought.
        bought_kinds = set(
            (await session.execute(select(TripPurchase.kind).where(TripPurchase.trip_id == trip.id))).scalars().all()
        )

        track_flights = trip.track_flights and "flight" not in bought_kinds
        ticket_fields = await _ticket_fields(session, trip, track_flights)
        if ticket_fields["pricing_path"] == "paused":
            track_flights = False
        account = await load_account(session, trip.user_id)
        allowance = await allowance_of(session, account)
        covered = trip.id not in await uncovered_trips(session, [account])
        kept = await kept_for_checks(session, trip.user_id)

        logger.info(
            "Loaded trip details for trip_id=%s",
            trip_id,
            extra={"event": "activity.load_trip.ok", "trip_id": trip_id},
        )
        return {
            "trip_id": str(trip.id),
            "user_id": str(trip.user_id),
            "owner_exempt": account.exempt,
            "owner_may_check": account.may_check and covered,
            "owner_allowance": asdict(allowance) if allowance else None,
            "owner_plan": account.pays,
            "kept_for_checks": asdict(kept),
            "origin_airport": trip.origin_airport,
            "destination_code": trip.destination_code,
            "is_round_trip": trip.is_round_trip,
            "depart_date": trip.depart_date.isoformat(),
            "return_date": trip.return_date.isoformat() if trip.return_date else None,
            "adults": trip.adults,
            "track_flights": track_flights,
            "track_hotels": trip.track_hotels and "hotel" not in bought_kinds,
            "flight_prefs": {
                "airlines": flight_prefs.airlines if flight_prefs else [],
                "stops_mode": (flight_prefs.stops_mode.value if flight_prefs else "any"),
                "max_stops": flight_prefs.max_stops if flight_prefs else None,
                "cabin": flight_prefs.cabin.value if flight_prefs else "economy",
                **{name: bool(flight_prefs and getattr(flight_prefs, name)) for name in FARE_SETTINGS},
            },
            "hotel_prefs": {
                "rooms": hotel_prefs.rooms,
                "adults_per_room": hotel_prefs.adults_per_room,
                "city": hotel_prefs.city,
                "room_selection_mode": hotel_prefs.room_selection_mode.value,
                "preferred_room_types": hotel_prefs.preferred_room_types,
                "preferred_views": hotel_prefs.preferred_views,
                "min_star_rating": hotel_prefs.min_star_rating,
                "picked_hotel_key": hotel_prefs.picked_hotel_key,
                **_stay(trip, hotel_prefs),
            }
            if hotel_prefs
            else None,
            "hotel_search": hotel_search_key(trip, hotel_prefs)
            if trip.track_hotels and "hotel" not in bought_kinds
            else None,
            **ticket_fields,
        }


async def _ticket_fields(session: Any, trip: Trip, track_flights: bool) -> dict[str, Any]:
    """Which way the trip's flights are priced, and the tickets to price.

    ``legs`` (one activity per ticket) when the ``multi_city_trips`` flag is on
    and flights are still tracked; ``legacy`` otherwise, whose flights are not
    priced (``fetch_flights_activity`` says why). With the flag off, a trip
    with a multi-city ticket is ``paused``: its flights are not asked about at
    all.
    Creates the trip's legs on first touch, like the API's readers.
    """
    if not track_flights:
        return {"pricing_path": "legacy"}
    if not await is_feature_enabled(session, FeatureFlags.MULTI_CITY_TRIPS):
        # The legs decide, not the tickets: multi-city legs split onto one-way
        # tickets still cannot be priced from the summary route.
        live = (await load_live(session, [trip.id])).get(trip.id)
        return {"pricing_path": "legacy" if live is None or not live.legs or is_plain(live.legs) else "paused"}
    shape = await ensure_trip_legs(session, trip)
    await session.commit()
    excluded = (
        (
            await session.execute(
                select(TripExcludedOffer.offer_key).where(
                    TripExcludedOffer.trip_id == trip.id, TripExcludedOffer.kind == "flight"
                )
            )
        )
        .scalars()
        .all()
    )
    tickets = [
        {
            "ticket_id": str(ticket.id),
            "kind": ticket.kind,
            "legs": [
                {
                    "leg_id": str(leg.id),
                    "position": leg.position,
                    "origin": leg.origin,
                    "destination": leg.destination,
                    "depart_date": leg.depart_date.isoformat(),
                    "picked_key": leg.picked_key,
                }
                for leg in shape.legs_of(ticket.id)
            ],
        }
        for ticket in shape.tickets
    ]
    return {
        "pricing_path": "legs",
        "plain": not shape.legs or is_plain(shape.legs),
        "tickets": tickets,
        "flight_basis_key": flight_basis_key(shape),
        "excluded_flight_keys": sorted(excluded),
    }


@activity.defn
async def fetch_flights_activity(trip: TripDetails) -> FetchResult:
    """The flights of a trip that is not priced by ticket: none, and why.

    A trip-level search lists each flight's lowest price from any seller, which
    can be a fare the trip leaves out, so only tickets are priced.
    """
    logger.warning(
        "Flights are not priced: only tickets are",
        extra={"event": "activity.fetch_flights.needs_tickets", "trip_id": trip["trip_id"]},
    )
    return {"offers": [], "raw": {"provider": SEARCHAPI, "data": []}, "error": NEEDS_TICKETS}


def _trip_max_stops(trip: TripDetails) -> str | None:
    """The trip's stops preference as a provider ``max_stops`` filter value."""
    return "none" if trip["flight_prefs"]["stops_mode"] == "nonstop" else None


def _route_insights_cache_key(trip: TripDetails) -> str:
    """Cache key for the trip's route insights query.

    Everything that changes the answer is in the digest: route, dates,
    party size, stops, cabin and airlines. Two trips asking the same question
    share one entry, whoever owns them.
    """
    prefs = trip["flight_prefs"]
    query = {
        "origin": trip["origin_airport"],
        "destination": trip["destination_code"],
        "depart": trip["depart_date"],
        "return": trip["return_date"] if trip["is_round_trip"] else None,
        "adults": trip["adults"],
        "max_stops": _trip_max_stops(trip),
        "cabin": prefs.get("cabin"),
        "airlines": sorted(prefs.get("airlines") or []),
        "source": SEARCHAPI,
    }
    digest = hashlib.sha256(json.dumps(query, sort_keys=True).encode()).hexdigest()[:32]
    return CacheKeys.route_insights(digest)


async def _cached_route_insights(key: str) -> dict[str, Any] | None:
    """The cached insights for ``key``, or ``None`` on a miss or a Redis error."""
    try:
        cached = await redis_client.get(key)
        return json.loads(cached) if cached else None
    except Exception as exc:  # noqa: BLE001 - the cache is an optimization
        logger.warning(
            "Route insights cache read failed",
            exc_info=exc,
            extra={"event": "activity.route_insights.cache_failed", "op": "read"},
        )
        return None


async def _store_route_insights(key: str, payload: dict[str, Any]) -> None:
    try:
        await redis_client.set(key, json.dumps(payload), ex=CacheTTL.ROUTE_INSIGHTS)
    except Exception as exc:  # noqa: BLE001 - the cache is an optimization
        logger.warning(
            "Route insights cache write failed",
            exc_info=exc,
            extra={"event": "activity.route_insights.cache_failed", "op": "write"},
        )


@activity.defn
@_billed_to_owner
async def fetch_route_insights_activity(trip: TripDetails) -> dict[str, Any] | None:
    """Google's route price insights for the trip's flight query, as JSON.

    One SearchApi search. The answer is cached for 24 hours per query (route,
    dates, party, filters), since a repeat check inside a day would get the
    same one.

    Best-effort and never raises: insights are context on a snapshot, so any
    failure (including a used-up budget) yields ``None`` and the price check
    carries on.
    """
    if not trip["track_flights"] or settings.mock_prices or trip.get("pricing_path") == "legacy":
        # A trip that is not priced by ticket gets no flight price to put insights beside.
        return None
    cache_key = _route_insights_cache_key(trip)
    cached = await _cached_route_insights(cache_key)
    if cached is not None:
        logger.info(
            "Route insights served from cache for trip_id=%s",
            trip["trip_id"],
            extra={"event": "activity.route_insights.cached", "trip_id": trip["trip_id"]},
        )
        return cached
    if not trip_plan(trip).insights:
        return None
    payload = await _searchapi_insights(trip)
    if payload is not None:
        await _store_route_insights(cache_key, payload)
    return payload


async def _searchapi_insights(trip: TripDetails) -> dict[str, Any] | None:
    """Google's price level and usual range through SearchApi, or None. It gives no price history."""
    legs = [(trip["origin_airport"], trip["destination_code"], trip["depart_date"])]
    if trip["is_round_trip"] and trip["return_date"]:
        legs.append((trip["destination_code"], trip["origin_airport"], trip["return_date"]))
    query = searchapi_query(trip, "round_trip" if len(legs) == 2 else "one_way", legs)
    try:
        return insights_json(await SearchApiClient().fetch_insights(query))
    except Exception as exc:  # noqa: BLE001 - best-effort; never fail the price check
        logger.warning(
            "Route insights fetch failed",
            exc_info=exc,
            extra={"event": "activity.route_insights.failed", "trip_id": trip["trip_id"]},
        )
        return None


def searchapi_query(trip: TripDetails, kind: TicketKind, legs: Sequence[tuple[str, str, str]]) -> FlightQuery:
    """The SearchApi search for these flights with the trip's travelers and flight settings."""
    prefs = trip["flight_prefs"]
    return ticket_query(
        kind,
        legs,
        adults=trip["adults"],
        cabin=prefs.get("cabin"),
        max_stops=_trip_max_stops(trip),
        airlines=prefs.get("airlines") or (),
        exclude_basic=not prefs.get("include_basic_fares"),
    )


def _stay(trip: Trip, hotel_prefs: TripHotelPrefs) -> dict[str, str | None]:
    """The hotel stay for the payload, as ISO dates."""
    check_in, check_out = stay_dates(trip, hotel_prefs)
    return {"check_in": check_in.isoformat(), "check_out": check_out.isoformat() if check_out else None}


def _stay_of(trip: TripDetails) -> tuple[str, str | None]:
    """Check-in and check-out for a payload; ones recorded before stay dates use the trip's."""
    prefs = trip.get("hotel_prefs") or {}
    return prefs.get("check_in") or trip["depart_date"], prefs.get("check_out", trip.get("return_date"))


@activity.defn
@_billed_to_owner
async def fetch_hotels_activity(trip: TripDetails) -> FetchResult:
    """Fetch hotel offers from SearchApi, or made-up ones with ``MOCK_PRICES``."""
    hotel_prefs = trip.get("hotel_prefs")
    checkin, checkout = _stay_of(trip)
    if not hotel_prefs or not checkout:
        logger.info(
            "Skipping hotel fetch for trip_id=%s (hotel_prefs=%s, return_date=%s)",
            trip["trip_id"],
            bool(hotel_prefs),
            trip.get("return_date"),
            extra={
                "event": "activity.fetch_hotels.skipped",
                "trip_id": trip["trip_id"],
                "has_hotel_prefs": bool(hotel_prefs),
                "return_date": str(trip.get("return_date")),
            },
        )
        return {
            "offers": [],
            "raw": {"status": "skipped", "provider": SEARCHAPI},
            "error": None,
        }

    # Saved with the snapshot: a hotel price only compares with one for the same nights.
    stay = {"check_in": checkin, "check_out": checkout}

    if settings.mock_prices:
        logger.info(
            "Using mock hotels for trip_id=%s",
            trip["trip_id"],
            extra={"event": "activity.fetch_hotels.start", "trip_id": trip["trip_id"], "mock": True},
        )
        adults = hotel_prefs["rooms"] * hotel_prefs["adults_per_room"]
        city_query = (hotel_prefs.get("city") or "").strip() or trip["destination_code"]
        response = mock_hotel_search(
            city=city_query,
            checkin=checkin,
            checkout=checkout,
            adults=adults,
            rooms=hotel_prefs["rooms"],
        )
        return {
            "offers": response["results"],
            "raw": {**response, "provider": MOCK_SOURCE, **stay},
            "error": None,
        }

    return await _searchapi_hotels(trip, hotel_prefs, checkin, checkout)


def _cheapest_and_pick[Hotel: HotelSearchHotel](
    hotels: Sequence[Hotel], limit: int, hotel_prefs: HotelPrefsData
) -> list[Hotel]:
    """The first ``limit`` hotels, and the picked one wherever it stands.

    Cut off, it would leave the trip without a total. Priced with the cheap
    ones on some days and without them on others, it would seem to move.
    """
    picked = hotel_prefs.get("picked_hotel_key")
    beyond = [hotel for hotel in hotels[limit:] if picked and property_key(hotel.id) == picked]
    return [*hotels[:limit], *beyond[:1]]


async def _searchapi_hotels(
    trip: TripDetails, hotel_prefs: HotelPrefsData, checkin: str, checkout: str
) -> FetchResult:
    """The cheapest hotels from SearchApi, priced for the whole stay with taxes and fees.

    It has no rooms setting, so a stay of two or more rooms is one room's price
    times the rooms, and says so. A hotel's rooms are looked up only when the
    trip asks for a room type or a view, which the list doesn't name.
    """
    client, plan = SearchApiClient(), trip_plan(trip)
    adults = hotel_prefs["adults_per_room"]
    # A view is often known only from the list, so with one wanted the pick is priced from there.
    picked = None if hotel_prefs.get("preferred_views") else hotel_prefs.get("picked_hotel_key")
    try:
        found = await client.search_hotels(
            city=(hotel_prefs.get("city") or "").strip() or trip["destination_code"],
            checkin=checkin,
            checkout=checkout,
            adults=adults,
            min_stars=hotel_prefs.get("min_star_rating"),
            max_pages=plan.hotel_pages,
            sort="price",
            picked=picked,
        )
    except BUDGET_STOP_ERRORS as exc:
        raise _budget_application_error(exc) from exc
    except SearchApiError as exc:
        logger.warning(
            "Hotel search failed",
            exc_info=exc,
            extra={"event": "activity.fetch_hotels.failed", "trip_id": trip["trip_id"]},
        )
        raise
    if unread := sum(not readable(hotel.id) for hotel in found.hotels):
        logger.warning(
            "SearchApi's hotel tokens changed: %d can't be read, so a picked hotel may go missing",
            unread,
            extra={"event": "hotels.token_unreadable", "count": unread, "of": len(found.hotels), "alert": "action"},
        )
    hotels = _cheapest_and_pick(found.hotels, SEARCHAPI_MAX_HOTELS, hotel_prefs)
    named_rooms: dict[str, list[HotelRoom]] = {}
    if hotel_prefs.get("preferred_room_types") or hotel_prefs.get("preferred_views"):
        looked_up = _cheapest_and_pick(hotels, plan.room_lookups, hotel_prefs)

        async def _rooms(hotel: HotelSearchHotel) -> list[HotelRoom]:
            try:
                return await client.list_rooms(hotel_id=hotel.id, checkin=checkin, checkout=checkout, adults=adults)
            except SearchApiError as exc:
                logger.warning(
                    "Hotel room lookup failed",
                    exc_info=exc,
                    extra={"event": "activity.fetch_hotels.detail_failed", "trip_id": trip["trip_id"]},
                )
                return []

        try:
            listed = await asyncio.gather(*(_rooms(hotel) for hotel in looked_up))
        except BUDGET_STOP_ERRORS as exc:
            raise _budget_application_error(exc) from exc
        named_rooms = {hotel.id: found_rooms for hotel, found_rooms in zip(looked_up, listed, strict=True)}
    offers = [_searchapi_hotel_offer(hotel, hotel_prefs, named_rooms.get(hotel.id, [])) for hotel in hotels]
    logger.info(
        "Fetched %d hotel offers for trip_id=%s",
        len(offers),
        trip["trip_id"],
        extra={"event": "activity.fetch_hotels.ok", "trip_id": trip["trip_id"], "count": len(offers)},
    )
    return {
        "offers": offers,
        "raw": {
            "provider": SEARCHAPI,
            "total_results": found.total_results,
            "check_in": checkin,
            "check_out": checkout,
            # The hotel priced from its own page. Its price isn't compared with one from the list.
            "picked": picked,
        },
        "error": found.error,
    }


def _searchapi_hotel_offer(
    hotel: HotelSearchHotel, hotel_prefs: HotelPrefsData, named: list[HotelRoom]
) -> dict[str, Any]:
    """A hotel at its cheapest price, or at its cheapest room of the kind the trip asks for."""
    rooms = max(1, hotel_prefs["rooms"])
    types = [kind.lower() for kind in hotel_prefs.get("preferred_room_types") or []]
    views = [view.lower() for view in hotel_prefs.get("preferred_views") or []]
    # A view the hotel lists for itself goes with any of its rooms.
    any_view = not views or any(_matches_view(amenity, views) for amenity in hotel.amenities)
    wanted = [
        room.price_total
        for room in named
        if (not types or _matches_keywords(room.title, types)) and (any_view or _matches_view(room.title, views))
    ]
    # Rooms are named and none is of the kind asked for: no price, not another room's.
    listed = None if named else hotel.price_total or hotel.price_per_night
    one_room = min(wanted) if wanted else listed
    offer: dict[str, Any] = {
        "id": hotel.id,
        "name": hotel.name,
        "star_rating": hotel.star_rating,
        "review_rating": hotel.review_rating,
        "review_count": hotel.review_count,
        "price": None if one_room is None else str(one_room * rooms),
        "price_per_night": str(hotel.price_per_night),
        "amenities": hotel.amenities,
        "address": hotel.address,
        "rooms": [{"title": room.title, "price_total": str(room.price_total * rooms)} for room in named],
        "provider": SEARCHAPI,
    }
    if rooms > 1 and one_room is not None:
        offer["description"] = f"{rooms} rooms at ${one_room:,.0f} each"
    return offer


@activity.defn
async def filter_results_activity(payload: FilterInput) -> FilterOutput:
    flights = payload["flight_result"]["offers"]
    hotels = _filter_hotels(payload["hotel_result"]["offers"], payload.get("hotel_prefs") or {})
    logger.info(
        "Filtered results flights=%d hotels=%d",
        len(flights),
        len(hotels),
        extra={
            "event": "activity.filter_results.ok",
            "flight_count": len(flights),
            "hotel_count": len(hotels),
        },
    )
    if payload["flight_result"]["error"] or payload["hotel_result"]["error"]:
        logger.debug(
            "Filter input errors flight_error=%s hotel_error=%s",
            payload["flight_result"]["error"],
            payload["hotel_result"]["error"],
            extra={
                "event": "activity.filter_results.input_errors",
                "flight_error": str(payload["flight_result"]["error"]),
                "hotel_error": str(payload["hotel_result"]["error"]),
            },
        )
    raw_data = {
        "flights": payload["flight_result"]["raw"],
        "hotels": payload["hotel_result"]["raw"],
        "errors": {
            "flights": payload["flight_result"]["error"],
            "hotels": payload["hotel_result"]["error"],
        },
        "filtered_counts": {"flights": len(flights), "hotels": len(hotels)},
    }
    return {"flights": flights, "hotels": hotels, "raw_data": raw_data}


# Deduplication window to prevent duplicate snapshots when workflows run in quick succession
SNAPSHOT_DEDUP_WINDOW_SECONDS = 60
# Leg boards are kept this long; each live leg's newest board is kept regardless.
BOARD_RETENTION_DAYS = 30


def _both_sides_skipped(raw_data: dict[str, Any] | None) -> bool:
    """True when both sides report the 'skipped' marker (neither side was fetched, for any reason)."""
    raw = raw_data or {}
    return all(
        isinstance(raw.get(side), dict) and raw[side].get("status") == "skipped" for side in ("flights", "hotels")
    )


async def _is_healthy_duplicate(session: Any, recent_snapshot: PriceSnapshot, payload: SaveSnapshotInput) -> bool:
    """Whether a snapshot from the dedupe window stands in for this one.

    A degraded one (an error, or no offers at all) does not: a retry supersedes it.
    """
    seconds_ago = (datetime.now(UTC) - _aware(recent_snapshot.created_at)).total_seconds()

    # Allow a retry to supersede a recent snapshot that is degraded:
    # an upstream fetch recorded an error, or no offers came back at
    # all (a source can return an empty-but-"successful" search). Note `errors` is always
    # a dict with (possibly null) flights/hotels keys — check the
    # values, not the dict's truthiness.
    raw_data = recent_snapshot.raw_data or {}
    errors = raw_data.get("errors")
    has_errors = any(errors.values()) if isinstance(errors, dict) else bool(errors)
    raw_flights = raw_data.get("flights")
    raw_hotels = raw_data.get("hotels")
    flight_data = raw_flights.get("data") if isinstance(raw_flights, dict) else None
    hotel_data = raw_hotels.get("data") if isinstance(raw_hotels, dict) else None
    has_no_offers = not flight_data and not hotel_data
    if recent_snapshot.flight_basis_key is not None:
        statuses = (
            (
                await session.execute(
                    select(SnapshotTicketPrice.status).where(SnapshotTicketPrice.snapshot_id == recent_snapshot.id)
                )
            )
            .scalars()
            .all()
        )
        has_errors = has_errors or "failed" in statuses
        has_no_offers = "ok" not in statuses and not hotel_data

    if has_errors or has_no_offers:
        logger.info(
            "Recent snapshot %s was degraded (%s); allowing new snapshot for trip_id=%s",
            recent_snapshot.id,
            "errors" if has_errors else "no offers",
            payload["trip_id"],
            extra={
                "event": "activity.save_snapshot.retry_after_errors",
                "trip_id": payload["trip_id"],
                "snapshot_id": str(recent_snapshot.id),
                "reason": "errors" if has_errors else "no_offers",
            },
        )
    else:
        # Recent snapshot was successful - skip duplicate
        logger.warning(
            "Skipping duplicate snapshot for trip_id=%s; existing snapshot_id=%s created %.1f seconds ago",
            payload["trip_id"],
            recent_snapshot.id,
            seconds_ago,
            extra={
                "event": "activity.save_snapshot.duplicate_skipped",
                "trip_id": payload["trip_id"],
                "snapshot_id": str(recent_snapshot.id),
                "seconds_ago": seconds_ago,
            },
        )
        return True
    return False


def snapshot_side_prices(
    flights: list[dict[str, Any]], hotels: list[dict[str, Any]], ticket_results: list[Any] | None
) -> tuple[Decimal | None, Decimal | None]:
    """The flight and hotel price a snapshot of these results gets. Pure: workflow code calls it too."""
    flight_price = _ticket_flight_price(ticket_results) if ticket_results is not None else _extract_min_price(flights)
    return flight_price, _extract_min_price(hotels)


@activity.defn
async def save_snapshot_activity(payload: SaveSnapshotInput) -> str | None:
    """Save the run's snapshot and return its id.

    Returns None, saving nothing, when both sides were skipped, for any reason:
    bought or untracked, or a hotels-tracked trip with no hotel prefs or return
    date. An empty snapshot would blank the trip's numbers.
    """
    try:
        snapshot_id = await _save_snapshot(payload)
    except IntegrityError:
        # The rows the snapshot belongs to went away while the check ran.
        async with AsyncSessionLocal() as session:
            if await session.get(Trip, uuid.UUID(payload["trip_id"])) is None:
                raise trip_gone(payload["trip_id"]) from None
        raise
    if snapshot_id is not None:
        async with AsyncSessionLocal() as session:
            await check_priced(session, uuid.UUID(snapshot_id))
    return snapshot_id


async def _save_snapshot(payload: SaveSnapshotInput) -> str | None:
    if _both_sides_skipped(payload["raw_data"]):
        logger.info(
            "Both sides skipped; no snapshot saved",
            extra={"event": "activity.save_snapshot.nothing_tracked", "trip_id": payload["trip_id"]},
        )
        return None
    logger.info(
        "Saving price snapshot for trip_id=%s",
        payload["trip_id"],
        extra={"event": "activity.save_snapshot.start", "trip_id": payload["trip_id"]},
    )
    trip_uuid = uuid.UUID(payload["trip_id"])

    async with AsyncSessionLocal() as session:
        # Check for recent snapshots to prevent duplicates
        cutoff = datetime.now(UTC) - timedelta(seconds=SNAPSHOT_DEDUP_WINDOW_SECONDS)
        asked_again = select(TripDraft.searched_at).where(TripDraft.trip_id == trip_uuid).scalar_subquery()
        existing_result = await session.execute(
            select(PriceSnapshot)
            .where(PriceSnapshot.trip_id == trip_uuid)
            .where(PriceSnapshot.created_at >= cutoff)
            # A trip under review that was asked about again since then waits for its own answer.
            .where(PriceSnapshot.created_at > func.coalesce(asked_again, cutoff))
            .order_by(PriceSnapshot.created_at.desc())
            .limit(1)
        )
        recent_snapshot = existing_result.scalars().first()
        basis_key = payload.get("flight_basis_key")
        hotel_search = payload.get("hotel_search")
        if recent_snapshot is not None and (
            recent_snapshot.flight_basis_key != basis_key
            or recorded_hotel_search(recent_snapshot.raw_data) != hotel_search
        ):
            # Priced other flights (a pick changed mid-run), or was asked for another
            # stay, city or room (the hotel was edited since): not a duplicate.
            recent_snapshot = None

        if recent_snapshot is not None and await _is_healthy_duplicate(session, recent_snapshot, payload):
            return str(recent_snapshot.id)

        # Proceed with normal snapshot creation
        ticket_results = payload.get("ticket_results")
        flight_items = payload["flights"]
        hotel_items = payload["hotels"]
        flight_price, hotel_price = snapshot_side_prices(flight_items, hotel_items, ticket_results)
        flight_priced = len(_priced_values(flight_items))
        hotel_priced = len(_priced_values(hotel_items))

        # A provider can return results that all carry a 0/unpriced amount
        # (degraded response). Persist the snapshot with a null price rather than
        # a misleading $0 fare, and surface the degradation so a daily/manual
        # retry can recover it. The marker counts let the API/UI tell "no offers"
        # apart from "offers came back but none were priced".
        if flight_items and flight_price is None:
            logger.warning(
                "Provider returned %d flight result(s) for trip_id=%s but none were priced",
                len(flight_items),
                payload["trip_id"],
                extra={
                    "event": "activity.save_snapshot.no_priced_flights",
                    "trip_id": payload["trip_id"],
                    "result_count": len(flight_items),
                },
            )
        if hotel_items and hotel_price is None:
            logger.warning(
                "Provider returned %d hotel result(s) for trip_id=%s but none were priced",
                len(hotel_items),
                payload["trip_id"],
                extra={
                    "event": "activity.save_snapshot.no_priced_hotels",
                    "trip_id": payload["trip_id"],
                    "result_count": len(hotel_items),
                },
            )

        # Calculate total from whatever prices are available
        total_price = None
        if flight_price is not None or hotel_price is not None:
            total_price = (flight_price or Decimal(0)) + (hotel_price or Decimal(0))
        logger.debug(
            "Snapshot prices for trip_id=%s flight=%s hotel=%s total=%s",
            payload["trip_id"],
            flight_price,
            hotel_price,
            total_price,
            extra={
                "event": "activity.save_snapshot.prices",
                "trip_id": payload["trip_id"],
                "flight_price": str(flight_price),
                "hotel_price": str(hotel_price),
                "total_price": str(total_price),
            },
        )

        raw_data = dict(payload["raw_data"] or {})
        raw_flights = dict(raw_data.get("flights") or {})
        if ticket_results is None:
            raw_flights["data"] = flight_items
            raw_flights["priced_count"] = flight_priced
            raw_flights["unpriced_count"] = len(flight_items) - flight_priced
        else:
            # Flight options live in the leg boards on this path.
            raw_flights = {key: raw_flights.get(key) for key in ("provider", "total_results")}
        raw_data["flights"] = raw_flights
        raw_hotels = dict(raw_data.get("hotels") or {})
        raw_hotels["data"] = hotel_items
        raw_hotels["search"] = hotel_search
        raw_hotels["priced_count"] = hotel_priced
        raw_hotels["unpriced_count"] = len(hotel_items) - hotel_priced
        raw_data["hotels"] = raw_hotels

        # Every snapshot carries a marker for the flight provider it was taken
        # from — the fetch activity stamps it into raw flights metadata.
        provider = raw_flights.get("provider")

        snapshot = PriceSnapshot(
            trip_id=trip_uuid,
            created_at=datetime.now(UTC),
            flight_price=flight_price,
            hotel_price=hotel_price,
            total_price=total_price,
            raw_data=raw_data,
            route_insights=await _route_insights_for(session, payload.get("route_insights"), ticket_results),
            provider=provider if isinstance(provider, str) else None,
            flight_basis_key=basis_key,
        )
        session.add(snapshot)
        if ticket_results is not None:
            await session.flush()
            await _add_ticket_rows(session, snapshot, ticket_results)
            await _prune_boards(session, trip_uuid, snapshot.created_at)
        await session.commit()
        await session.refresh(snapshot)
        logger.info(
            "Saved price snapshot for trip_id=%s snapshot_id=%s",
            payload["trip_id"],
            snapshot.id,
            extra={
                "event": "activity.save_snapshot.ok",
                "trip_id": payload["trip_id"],
                "snapshot_id": str(snapshot.id),
            },
        )
        return str(snapshot.id)


async def _route_insights_for(
    session: Any, insights: dict[str, Any] | None, ticket_results: list[PriceTicketResult] | None
) -> dict[str, Any] | None:
    """The run's route insights, checked against the one-ticket price when the trip is one round trip."""
    if insights is None or not ticket_results or len(ticket_results) != 1:
        return insights
    ticket = await session.get(TripTicket, uuid.UUID(ticket_results[0]["ticket_id"]))
    if ticket is None or ticket.kind != "round_trip":
        return insights
    return one_ticket_insights(insights, _to_decimal(ticket_results[0].get("cheapest_price")))


def _aware(dt: datetime) -> datetime:
    """SQLite hands back naive datetimes; they were written in UTC."""
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def _ticket_flight_price(results: list[PriceTicketResult]) -> Decimal | None:
    """The trip's flight price: every ticket's price summed, or None if any has none."""
    prices = [_to_decimal(result.get("price")) for result in results]
    if not prices or any(price is None for price in prices):
        return None
    return sum(prices, Decimal(0))  # type: ignore[arg-type]


async def _add_ticket_rows(session: Any, snapshot: PriceSnapshot, results: list[PriceTicketResult]) -> None:
    """One price row per ticket and one board row per leg, stamped with the snapshot's time."""
    for result in results:
        session.add(
            SnapshotTicketPrice(
                snapshot_id=snapshot.id,
                ticket_id=uuid.UUID(result["ticket_id"]),
                trip_id=snapshot.trip_id,
                created_at=snapshot.created_at,
                price=_to_decimal(result.get("price")),
                basis=result["basis"],
                picks_key=result["picks_key"],
                cheapest_price=_to_decimal(result.get("cheapest_price")),
                provider=result.get("provider"),
                status=result["status"],
                fare=result.get("fare"),
            )
        )
        # Written even when empty: later searches add to this row.
        session.add(
            SnapshotTicketFares(
                snapshot_id=snapshot.id,
                ticket_id=uuid.UUID(result["ticket_id"]),
                trip_id=snapshot.trip_id,
                created_at=snapshot.created_at,
                fares=result.get("fares") or {},
            )
        )
        for board in result["boards"]:
            leg_id = uuid.UUID(board["leg_id"])
            session.add(
                SnapshotLegOffers(
                    snapshot_id=snapshot.id,
                    leg_id=leg_id,
                    trip_id=snapshot.trip_id,
                    created_at=snapshot.created_at,
                    offers=board["offers"],
                )
            )


async def _prune_boards(session: Any, trip_id: uuid.UUID, now: datetime) -> None:
    """Delete this trip's boards older than ``BOARD_RETENTION_DAYS``, except each live leg's newest."""
    await session.flush()
    cutoff = now - timedelta(days=BOARD_RETENTION_DAYS)
    newest = dict(
        (
            await session.execute(
                select(SnapshotLegOffers.leg_id, func.max(SnapshotLegOffers.created_at))
                .join(TripLeg, TripLeg.id == SnapshotLegOffers.leg_id)
                .where(SnapshotLegOffers.trip_id == trip_id, TripLeg.retired_at.is_(None))  # type: ignore[union-attr]
                .group_by(SnapshotLegOffers.leg_id)
            )
        ).all()
    )
    old = (
        await session.execute(
            select(SnapshotLegOffers.snapshot_id, SnapshotLegOffers.leg_id, SnapshotLegOffers.created_at).where(
                SnapshotLegOffers.trip_id == trip_id, SnapshotLegOffers.created_at < cutoff
            )
        )
    ).all()
    doomed = [(row.snapshot_id, row.leg_id) for row in old if newest.get(row.leg_id) != row.created_at]
    if doomed:
        await session.execute(
            delete(SnapshotLegOffers).where(
                tuple_(SnapshotLegOffers.snapshot_id, SnapshotLegOffers.leg_id).in_(doomed)  # type: ignore[arg-type]
            )
        )


def _filter_hotels(hotels: list[dict[str, Any]], prefs: dict[str, Any]) -> list[dict[str, Any]]:
    """Filter hotels by preferred room types, views, and minimum star rating.

    Matches against:
    - room 'title' field in hotel['rooms'] list for room types
    - room 'title' field and hotel 'amenities' for views
    - hotel 'star_rating' field for minimum star threshold
    """
    filtered = hotels

    preferred_room_types = [t.lower() for t in prefs.get("preferred_room_types", []) if isinstance(t, str)]
    if preferred_room_types:
        filtered = [hotel for hotel in filtered if _hotel_matches_room_types(hotel, preferred_room_types)]

    preferred_views = [v.lower() for v in prefs.get("preferred_views", []) if isinstance(v, str)]
    if preferred_views:
        filtered = [hotel for hotel in filtered if _hotel_matches_views(hotel, preferred_views)]

    min_star_rating = prefs.get("min_star_rating")
    if isinstance(min_star_rating, int) and min_star_rating > 0:
        # The traveler chose the picked hotel, so it stays whatever its stars. Its own page may not say them.
        picked = prefs.get("picked_hotel_key")
        filtered = [
            hotel
            for hotel in filtered
            if _hotel_meets_min_stars(hotel, min_star_rating)
            or (picked and property_key(str(hotel.get("id") or "")) == picked)
        ]

    return filtered


def _hotel_meets_min_stars(hotel: dict[str, Any], min_stars: int) -> bool:
    """Check if a hotel's star rating is at least min_stars. Hotels without a rating are dropped."""
    stars = hotel.get("star_rating")
    if not isinstance(stars, (int, float)):
        return False
    return stars >= min_stars


def _hotel_matches_room_types(hotel: dict[str, Any], preferred_types: list[str]) -> bool:
    """Check if any room title in the hotel matches preferred room types."""
    rooms = hotel.get("rooms", [])
    if not rooms:
        return False
    for room in rooms:
        title = room.get("title", "")
        if title and _matches_keywords(title, preferred_types):
            return True
    return False


def _hotel_matches_views(hotel: dict[str, Any], preferred_views: list[str]) -> bool:
    """Check if hotel has a matching view via room titles or amenities."""
    # Check room titles
    rooms = hotel.get("rooms", [])
    for room in rooms:
        title = room.get("title", "")
        if title and _matches_view(title, preferred_views):
            return True

    # Check amenities list
    amenities = hotel.get("amenities", [])
    for amenity in amenities:
        if _matches_view(str(amenity), preferred_views):
            return True

    # Check description field if present
    description = hotel.get("description")
    if description and _matches_view(description, preferred_views):
        return True

    return False


def _matches_keywords(description: Any, keywords: list[str]) -> bool:
    if not description or not isinstance(description, str):
        return False
    lower_desc = description.lower()
    return any(keyword in lower_desc for keyword in keywords)


def _matches_view(description: Any, views: list[str]) -> bool:
    if not description or not isinstance(description, str):
        return False
    lower_desc = description.lower()
    for view in views:
        keywords = VIEW_KEYWORDS.get(view, [view])
        if any(keyword in lower_desc for keyword in keywords):
            return True
    return False


def _extract_min_price(items: list[dict[str, Any]]) -> Decimal | None:
    prices = _priced_values(items)
    return min(prices) if prices else None


def _priced_values(items: list[dict[str, Any]]) -> list[Decimal]:
    """Return the strictly-positive prices among the given offers.

    A price of 0 (or negative) means the provider returned an unpriced/degraded
    offer. These
    must not be counted as a real $0 fare, so they are excluded from both the
    minimum-price calculation and the priced-offer count.
    """
    return [value for item in items if (value := _extract_price_value(item)) is not None and value > 0]


def _extract_from_fields(obj: dict[str, Any]) -> Decimal | None:
    """Extract a price decimal from known price fields in a dict."""
    for field in PRICE_FIELDS:
        if field in obj:
            value = obj.get(field)
            if isinstance(value, dict):
                for nested in NESTED_PRICE_FIELDS:
                    if nested in value:
                        return _to_decimal(value.get(nested))
            return _to_decimal(value)
    return None


def _extract_price_value(item: dict[str, Any]) -> Decimal | None:
    result = _extract_from_fields(item)
    if result is not None:
        return result
    # Hotel offers may nest price in offers[0].price.total (legacy shape)
    offers = item.get("offers")
    if isinstance(offers, list) and offers:
        first_offer = offers[0]
        if isinstance(first_offer, dict):
            return _extract_from_fields(first_offer)
    return None


def _to_decimal(value: Any) -> Decimal | None:
    if value is None:
        return None
    try:
        return Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        return None
