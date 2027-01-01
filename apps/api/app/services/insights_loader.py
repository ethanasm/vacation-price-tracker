"""Load the home page's insight cards: one per active, upcoming trip.

Two Redis caches keep a page load cheap:

- **The price memo** (``insights:memo:{trip_id}:{removed_digest}``): each
  snapshot's flight and hotel price, with removed offers applied and bought
  sides kept, and the search signature it answered. A snapshot's ``raw_data``
  is parsed once, when it is first seen; later loads read the memo. Bought
  sides are nulled when reading, so mark-bought and undo never invalidate it;
  removing an offer changes the key.
- **The card cache** (``insights:card:{trip_id}:{fingerprint}``): a built
  card, keyed by everything it depends on (see :func:`card_fingerprint`), so a
  change to one trip rebuilds that trip's card alone.

Both fail open: a Redis error is logged once per request and the cards are
built uncached.
"""

import dataclasses
import functools
import hashlib
import json
import logging
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from pydantic import ValidationError
from redis.exceptions import RedisError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.cache_keys import CacheKeys
from app.core.constants import TripStatus
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.db.redis import redis_client
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripHotelPrefs
from app.schemas.insights import InsightsResponse, SideInsight, SparkPoint, TripInsight
from app.services.excluded_offers import EMPTY_EXCLUSIONS, Exclusions, load_exclusions
from app.services.hotel_search import hotel_search_key
from app.services.insights import (
    CARD_TTL,
    HISTORY_SNAPSHOTS,
    INSIGHTS_VERSION,
    MEMO_TTL,
    STALE,
    RouteBandValue,
    SidePoint,
    SideRead,
    Signature,
    as_utc,
    current_run,
    latest_route_band,
    side_read,
    snapshot_signature,
    trip_signature,
)
from app.services.offers import parse_snapshot_offers
from app.services.purchases import format_money, has_side_to_track
from app.services.snapshot_prices import snapshot_prices
from app.services.ticket_fares import CurrentFares, current_fares, current_searches
from app.services.trip_legs import TripShape, flight_basis_key, is_plain, load_live, stay_dates

logger = logging.getLogger(__name__)

# (created_at, flight, hotel, signature, route_insights), bought sides not nulled.
HistoryRow = tuple[datetime, Decimal | None, Decimal | None, Signature, dict | None]


@dataclasses.dataclass(frozen=True)
class CurrentFlights:
    """A trip's current picks: their basis key, and what the earlier checks found for them."""

    basis_key: str
    checks: CurrentFares


class _Cache:
    """Redis for one request: the first error is logged and the rest are skipped."""

    def __init__(self) -> None:
        self.available = True
        self.memo_misses = 0

    async def call(self, command: str, *args: Any, **kwargs: Any) -> Any:
        if not self.available:
            return None
        try:
            return await getattr(redis_client, command)(*args, **kwargs)
        except (RedisError, OSError) as exc:
            self.available = False
            logger.warning(
                "Insights cache unavailable; building uncached",
                extra={"event": "insights.cache.unavailable", "error": type(exc).__name__},
            )
            return None


def _digest(payload: object) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def removed_digest(exclusions: Exclusions) -> str:
    """A hash of a trip's removed offers and picked hotel (not its purchases), naming its price memo."""
    parts: dict[str, object] = {"flights": sorted(exclusions.flights), "hotels": sorted(exclusions.hotels)}
    if exclusions.picked_hotel is not None:
        # Until 2027-01-01 a namesake could be the price under the same key.
        parts["picked_hotel"] = [exclusions.picked_hotel.key, "by property"]
    return _digest(parts)


# --- The price memo ------------------------------------------------------------


def _part(value: Decimal | date | str | None) -> str:
    if value is None:
        return ""
    return value.isoformat() if isinstance(value, date) else str(value)


def _encode(flight: Decimal | None, hotel: Decimal | None, sig: Signature) -> str:
    """``{flight}|{hotel}|{origin},{destination},{depart},{return},{check_in},{check_out},{hotel source},{hotel search}|{basis}``.

    Empty is None or unknown. Memos written before stay dates have four fields, before hotel sources six,
    before hotel searches seven.
    """
    parts = (
        sig.origin,
        sig.destination,
        sig.depart,
        sig.return_,
        sig.check_in,
        sig.check_out,
        sig.hotel_source,
        sig.hotel_search,
    )
    fields = ",".join(_part(v) for v in parts)
    return f"{_part(flight)}|{_part(hotel)}|{fields}|{_part(sig.basis_key)}"


def _decode(value: object) -> tuple[Decimal | None, Decimal | None, Signature] | None:
    """A memo value, or None when absent or not in the expected shape (a miss)."""
    if not isinstance(value, str):
        return None
    try:
        flight, hotel, fields, basis = value.split("|")
        dates = fields.split(",")
        if len(dates) in (4, 6, 7):
            dates += [""] * (8 - len(dates))
        origin, destination, depart, return_, check_in, check_out, source, hotel_search = dates
        return (
            Decimal(flight) if flight else None,
            Decimal(hotel) if hotel else None,
            Signature(
                origin or None,
                destination or None,
                date.fromisoformat(depart) if depart else None,
                date.fromisoformat(return_) if return_ else None,
                basis or None,
                date.fromisoformat(check_in) if check_in else None,
                date.fromisoformat(check_out) if check_out else None,
                hotel_source=source or None,
                hotel_search=hotel_search or None,
            ),
        )
    except (ValueError, InvalidOperation):
        return None


def _removed_only(exclusions: Exclusions) -> Exclusions:
    return dataclasses.replace(exclusions, bought=())


async def side_points(
    session: AsyncSession,
    trips: Sequence[Trip],
    exclusions: Mapping[uuid.UUID, Exclusions],
    *,
    cache: _Cache | None = None,
    current: Mapping[uuid.UUID, CurrentFlights] | None = None,
) -> dict[uuid.UUID, list[HistoryRow]]:
    """Each trip's newest ``HISTORY_SNAPSHOTS`` snapshots as side prices, newest first.

    Prices have removed offers applied; bought sides are **not** nulled (the
    caller does that). A trip with no snapshots is absent. ``raw_data`` is
    loaded, in one query, only for snapshots the memo doesn't hold. ``current``
    prices each check for its trip's current picks (see ``_for_current_picks``).
    """
    cache = cache if cache is not None else _Cache()
    if not trips:
        return {}

    ranked = (
        select(
            PriceSnapshot.id,
            PriceSnapshot.trip_id,
            PriceSnapshot.created_at,
            PriceSnapshot.route_insights,
            func.row_number()
            .over(partition_by=PriceSnapshot.trip_id, order_by=PriceSnapshot.created_at.desc())
            .label("rank"),
        )
        .where(PriceSnapshot.trip_id.in_([trip.id for trip in trips]))  # type: ignore[attr-defined]
        .subquery()
    )
    history = await session.execute(
        select(ranked.c.id, ranked.c.trip_id, ranked.c.created_at, ranked.c.route_insights)
        .where(ranked.c.rank <= HISTORY_SNAPSHOTS)
        .order_by(ranked.c.created_at.desc())
    )
    by_trip: dict[uuid.UUID, list[Any]] = {}
    for row in history.all():
        by_trip.setdefault(row.trip_id, []).append(row)

    removed = {trip.id: _removed_only(exclusions.get(trip.id, EMPTY_EXCLUSIONS)) for trip in trips}
    keys = {trip.id: CacheKeys.insights_memo(str(trip.id), removed_digest(removed[trip.id])) for trip in trips}

    memo: dict[uuid.UUID, tuple[Decimal | None, Decimal | None, Signature]] = {}
    for trip_id, rows in by_trip.items():
        values = await cache.call("hmget", keys[trip_id], *(str(row.id) for row in rows)) or []
        for row, value in zip(rows, values, strict=False):
            if (decoded := _decode(value)) is not None:
                memo[row.id] = decoded

    misses = [row.id for rows in by_trip.values() for row in rows if row.id not in memo]
    cache.memo_misses += len(misses)
    if misses:
        loaded = await session.execute(
            select(PriceSnapshot).where(PriceSnapshot.id.in_(misses))  # type: ignore[attr-defined]
        )
        fresh: dict[uuid.UUID, dict[str, str]] = {}
        for snapshot in loaded.scalars().all():
            parsed = parse_snapshot_offers(snapshot.raw_data)
            flight, hotel, _ = snapshot_prices(snapshot, removed[snapshot.trip_id], parsed=parsed)
            sig = snapshot_signature(snapshot.raw_data, parsed[0], basis_key=snapshot.flight_basis_key)
            memo[snapshot.id] = (flight, hotel, sig)
            fresh.setdefault(snapshot.trip_id, {})[str(snapshot.id)] = _encode(flight, hotel, sig)
        for trip_id, mapping in fresh.items():
            await cache.call("hset", keys[trip_id], mapping=mapping)
            await cache.call("expire", keys[trip_id], int(MEMO_TTL.total_seconds()))

    current = current or {}
    return {
        trip_id: [
            (
                row.created_at,
                *_for_current_picks(row.id, memo[row.id], current.get(trip_id), newest=index == 0),
                row.route_insights,
            )
            for index, row in enumerate(rows)
            if row.id in memo
        ]
        for trip_id, rows in by_trip.items()
    }


def _for_current_picks(
    snapshot_id: uuid.UUID,
    memo: tuple[Decimal | None, Decimal | None, Signature],
    current: CurrentFlights | None,
    *,
    newest: bool,
) -> tuple[Decimal | None, Decimal | None, Signature]:
    """A check made for other picks, at the fare it found for the current ones.

    One that found none keeps its place in the history with no flight price: a
    day not priced, not the end of the series. The newest is left as it is, so
    a pick no check has priced yet has no history and the card no hotel-only total.
    So is one that priced other tickets or another search (dates, travelers).
    """
    flight, hotel, sig = memo
    if current is None or sig.basis_key is None:
        return flight, hotel, sig
    sig = dataclasses.replace(sig, basis_key=current.checks.key_of(snapshot_id, sig.basis_key))
    if sig.basis_key == current.basis_key:
        return flight, hotel, sig
    fares = current.checks.fares
    fare = fares.get(snapshot_id)
    if snapshot_id not in fares or (newest and fare is None):
        return flight, hotel, sig
    return fare, hotel, dataclasses.replace(sig, basis_key=current.basis_key)


# --- Cards -----------------------------------------------------------------------


def card_fingerprint(
    trip: Trip,
    latest: tuple[uuid.UUID, datetime] | None,
    exclusions: Exclusions,
    *,
    now: datetime,
    basis_key: str | None = None,
    search: str | None = None,
    stay: tuple[date, date | None] | None = None,
    hotel_search: str | None = None,
    flights_paused: bool = False,
) -> str:
    """A hash of everything a trip's card depends on, today."""
    latest_id, latest_at = latest if latest is not None else (None, None)
    stale = latest_at is not None and now - as_utc(latest_at) > STALE
    return _digest(
        {
            "version": INSIGHTS_VERSION,
            "today": now.date().isoformat(),
            "trip": {
                "id": str(trip.id),
                "name": trip.name,
                "updated_at": as_utc(trip.updated_at).isoformat() if trip.updated_at else None,
                "status": str(trip.status),
                "track_flights": trip.track_flights,
                "track_hotels": trip.track_hotels,
                "origin_airport": trip.origin_airport,
                "destination_code": trip.destination_code,
                "depart_date": trip.depart_date.isoformat(),
                "return_date": trip.return_date.isoformat() if trip.return_date else None,
                "is_round_trip": trip.is_round_trip,
                "stay": [_part(day) for day in stay] if stay else None,
                "hotel_search": hotel_search,
            },
            "latest": {
                "id": str(latest_id) if latest_id else None,
                "created_at": as_utc(latest_at).isoformat() if latest_at else None,
                "stale": stale,
            },
            "removed": removed_digest(exclusions),
            "basis_key": basis_key,
            "search": search,
            "flights_paused": flights_paused,
            "purchases": sorted([str(side.id), str(side.price)] for side in exclusions.bought),
        }
    )


async def _latest_snapshots(
    session: AsyncSession, trip_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, tuple[uuid.UUID, datetime]]:
    """Each trip's newest snapshot ``(id, created_at)``, without ``raw_data``."""
    latest_at = (
        select(PriceSnapshot.trip_id, func.max(PriceSnapshot.created_at).label("latest_at"))
        .where(PriceSnapshot.trip_id.in_(trip_ids))  # type: ignore[attr-defined]
        .group_by(PriceSnapshot.trip_id)
        .subquery()
    )
    rows = await session.execute(
        select(PriceSnapshot.id, PriceSnapshot.trip_id, PriceSnapshot.created_at)
        .join(
            latest_at,
            (latest_at.c.trip_id == PriceSnapshot.trip_id) & (latest_at.c.latest_at == PriceSnapshot.created_at),
        )
        .order_by(PriceSnapshot.id)
    )
    return {row.trip_id: (row.id, row.created_at) for row in rows.all()}


def _cached_card(value: object) -> TripInsight | None:
    if not isinstance(value, str):
        return None
    try:
        return TripInsight.model_validate_json(value)
    except ValidationError:
        return None


def _total(flight: Decimal | None, hotel: Decimal | None) -> Decimal | None:
    if flight is None and hotel is None:
        return None
    return (flight or Decimal(0)) + (hotel or Decimal(0))


def _insight(read: SideRead, *, picked: bool = False) -> SideInsight:
    fields = dataclasses.asdict(read)
    fields["picked"] = picked
    fields["points"] = [SparkPoint(day=day, price=price) for day, price in read.points]
    return SideInsight.model_validate(fields)


@dataclasses.dataclass(frozen=True)
class _Runs:
    """A trip's checks of its current search: each side's points, and Google's band for the flights."""

    flight: list[SidePoint]
    hotel: list[SidePoint]
    route: RouteBandValue | None


def _current_runs(
    rows: Sequence[HistoryRow],
    trip: Trip,
    *,
    basis_key: str | None,
    stay: tuple[date, date | None] | None,
    hotel_search: str | None = None,
) -> _Runs:
    """``rows`` (newest first), each side cut where its search changed."""
    flight = current_run([(row[0], row[1], row[3]) for row in rows], trip_signature(trip, basis_key), "flight")
    asked = trip_signature(trip, basis_key, stay, hotel_search)
    hotel = current_run([(row[0], row[2], row[3]) for row in rows], asked, "hotel")
    # The run is the newest len(run) rows: Google's band is read from those only.
    route = latest_route_band([(row[0], row[4]) for row in rows[: len(flight)]], rows[0][0]) if flight else None
    return _Runs(flight, hotel, route)


def _total_run(runs: _Runs, *, flights: bool, hotels: bool) -> tuple[list[SidePoint], Decimal | None]:
    """The tracked sides' total per check, and the flights' part of the newest total.

    A check that lacks a tracked side has no total: one side alone is never the trip's price.
    """
    if not hotels:
        run = runs.flight
        return run, next((price for _, price, _ in reversed(run) if price is not None), None)
    if not flights:
        return runs.hotel, None
    hotel_prices = {point[0]: point[1] for point in runs.hotel}
    run = []
    flight_price = None
    for at, flight, signature in runs.flight:
        if at not in hotel_prices:
            continue
        hotel = hotel_prices[at]
        total = None if flight is None or hotel is None else flight + hotel
        if total is not None:
            flight_price = flight
        run.append((at, total, signature))
    return run, flight_price


def _missing_side(row: HistoryRow, *, flights: bool, hotels: bool, picked: bool) -> str | None:
    """What a check found no price for, of the sides still tracked; None when it priced them all."""
    no_flight = flights and row[1] is None
    no_hotel = hotels and row[2] is None
    if no_flight and no_hotel:
        return "No prices in the last check"
    if no_flight:
        return "No flight price in the last check"
    if no_hotel:
        return "Your hotel wasn't in the last check" if picked else "No hotel price in the last check"
    return None


def _not_tracked(trip: Trip, now: datetime) -> str | None:
    """Why a trip gets no advice, for one the trips list has no card for (see :func:`build_insights`)."""
    if trip.depart_date < as_utc(now).date():
        return "The departure date has passed"
    if trip.status == TripStatus.ERROR:
        return "The last check couldn't start"
    return "Tracking is paused" if trip.status == TripStatus.PAUSED else None


def _build_card(
    trip: Trip,
    rows: Sequence[HistoryRow],
    exclusions: Exclusions,
    *,
    now: datetime,
    basis_key: str | None = None,
    stay: tuple[date, date | None] | None = None,
    hotel_search: str | None = None,
    flights_paused: bool = False,
) -> TripInsight:
    rows = sorted(rows, key=lambda row: as_utc(row[0]), reverse=True)
    bought = exclusions.bought
    flight_bought = exclusions.bought_kind("flight")
    hotel_bought = exclusions.bought_kind("hotel")
    paid_total = sum((side.price for side in bought), Decimal(0)) if bought else None
    all_booked = bool(bought) and not has_side_to_track(trip, bought)

    picked = exclusions.picked_hotel is not None and trip.track_hotels and not hotel_bought
    cheapest_now = None
    watches_hotels = trip.track_hotels and hotel_bought is None
    # Paused flights are never priced, so a hotel beside them is judged alone.
    watches_flights = trip.track_flights and flight_bought is None and not (flights_paused and watches_hotels)
    # One side's price alone is not the trip's.
    missing = _missing_side(rows[0], flights=watches_flights, hotels=watches_hotels, picked=picked) if rows else None
    if rows and missing is None:
        _, flight, hotel, _, _ = rows[0]
        cheapest_now = _total(None if flight_bought else flight, None if hotel_bought else hotel)

    flights = hotels = verdict = None
    if not all_booked:
        runs = _current_runs(rows, trip, basis_key=basis_key, stay=stay, hotel_search=hotel_search)
        # When the stay or the hotel search changed since the newest check, its hotel
        # price and its missing-hotel note answer another question.
        if watches_hotels and not runs.hotel:
            cheapest_now = None
            missing = None
        read = functools.partial(
            side_read,
            depart_date=trip.depart_date,
            newest_at=rows[0][0] if rows else None,
            now=now,
            closed=_not_tracked(trip, now),
        )
        if trip.track_flights or flight_bought:
            flights = _insight(read("flight", runs.flight, bought=flight_bought, route=runs.route))
        if trip.track_hotels or hotel_bought:
            hotels = _insight(read("hotel", runs.hotel, bought=hotel_bought, route=None, picked=picked), picked=picked)
        run, flight_price = _total_run(runs, flights=watches_flights, hotels=watches_hotels)
        verdict = _insight(
            read(
                "trip",
                run,
                bought=None,
                route=runs.route if watches_flights else None,
                flight_price=flight_price,
                missing=missing,
            )
        )

    if all_booked and paid_total is not None:
        headline = f"Everything's booked · {format_money(paid_total)} paid"
    elif missing is not None:
        headline = missing
    elif cheapest_now is None:
        headline = "No prices yet"
    else:
        headline = f"{'Now' if picked else 'Cheapest now'} {format_money(cheapest_now)}"

    return TripInsight(
        trip_id=trip.id,
        name=trip.name,
        origin_airport=trip.origin_airport,
        destination_code=trip.destination_code,
        depart_date=trip.depart_date,
        return_date=trip.return_date,
        all_booked=all_booked,
        cheapest_now=cheapest_now,
        paid_total=paid_total,
        headline=headline,
        verdict=verdict,
        flights=flights,
        hotels=hotels,
    )


async def _current_shapes(
    session: AsyncSession, trips: Sequence[Trip]
) -> tuple[dict[uuid.UUID, TripShape], frozenset[uuid.UUID]]:
    """Each trip's live legs and tickets, for trips the check prices by ticket, and the trips it pauses.

    The same rule as the worker's: the flag on and flights tracked. Other trips
    have no key, so their snapshots (also unkeyed) keep matching. With the flag
    off a multi-city trip's flights are paused.
    """
    live = await load_live(session, [trip.id for trip in trips if trip.track_flights])
    if await is_feature_enabled(session, FeatureFlags.MULTI_CITY_TRIPS):
        return live, frozenset()
    return {}, frozenset(trip_id for trip_id, shape in live.items() if shape.legs and not is_plain(shape.legs))


async def _hotel_questions(
    session: AsyncSession, trips: Sequence[Trip]
) -> tuple[dict[uuid.UUID, tuple[date, date | None]], dict[uuid.UUID, str | None]]:
    """Each trip's hotel stay (``stay_dates``) and ``hotel_search_key``, for trips that track hotels."""
    tracked = [trip for trip in trips if trip.track_hotels]
    if not tracked:
        return {}, {}
    prefs = {
        row.trip_id: row
        for row in (
            await session.execute(
                select(TripHotelPrefs).where(TripHotelPrefs.trip_id.in_([trip.id for trip in tracked]))  # type: ignore[attr-defined]
            )
        )
        .scalars()
        .all()
    }
    stays = {trip.id: stay_dates(trip, prefs.get(trip.id)) for trip in tracked}
    return stays, {trip.id: hotel_search_key(trip, prefs.get(trip.id)) for trip in tracked}


async def build_insights(session: AsyncSession, user_id: uuid.UUID, *, now: datetime | None = None) -> InsightsResponse:
    """The user's insight cards: active trips departing today (UTC) or later, soonest first."""
    now = as_utc(now) if now is not None else datetime.now(UTC)
    trips = list(
        (
            await session.execute(
                select(Trip)
                .where(Trip.user_id == user_id, Trip.status == TripStatus.ACTIVE, Trip.depart_date >= now.date())
                .order_by(Trip.depart_date, Trip.name, Trip.id)  # type: ignore[arg-type]
            )
        )
        .scalars()
        .all()
    )
    return InsightsResponse(trips=await insight_cards(session, trips, now=now), generated_at=now)


async def insight_cards(session: AsyncSession, trips: Sequence[Trip], *, now: datetime) -> list[TripInsight]:
    """A card per trip, in order, cached. The trip page reads its verdict from here too, so it can't differ."""
    if not trips:
        return []
    cache = _Cache()
    trip_ids = [trip.id for trip in trips]
    latest = await _latest_snapshots(session, trip_ids)
    exclusions = await load_exclusions(session, trip_ids)
    shapes, paused = await _current_shapes(session, trips)
    basis = {trip_id: flight_basis_key(shape) for trip_id, shape in shapes.items()}
    searches = await current_searches(session, list(shapes))
    stays, hotel_searches = await _hotel_questions(session, trips)
    keys = {
        trip.id: CacheKeys.insights_card(
            str(trip.id),
            card_fingerprint(
                trip,
                latest.get(trip.id),
                exclusions.get(trip.id, EMPTY_EXCLUSIONS),
                now=now,
                basis_key=basis.get(trip.id),
                search=searches.get(trip.id),
                stay=stays.get(trip.id),
                hotel_search=hotel_searches.get(trip.id),
                flights_paused=trip.id in paused,
            ),
        )
        for trip in trips
    }

    cached = await cache.call("mget", [keys[trip.id] for trip in trips]) or []
    cards = {
        trip.id: card for trip, value in zip(trips, cached, strict=False) if (card := _cached_card(value)) is not None
    }
    hits = len(cards)

    misses = [trip for trip in trips if trip.id not in cards]
    if misses:
        current = {
            trip.id: CurrentFlights(basis[trip.id], await current_fares(session, shapes[trip.id]))
            for trip in misses
            if trip.id in shapes
        }
        points = await side_points(session, misses, exclusions, cache=cache, current=current)
        for trip in misses:
            card = _build_card(
                trip,
                points.get(trip.id, []),
                exclusions.get(trip.id, EMPTY_EXCLUSIONS),
                now=now,
                basis_key=basis.get(trip.id),
                stay=stays.get(trip.id),
                hotel_search=hotel_searches.get(trip.id),
                flights_paused=trip.id in paused,
            )
            cards[trip.id] = card
            await cache.call("set", keys[trip.id], card.model_dump_json(), ex=int(CARD_TTL.total_seconds()))

    logger.info(
        "Built insight cards",
        extra={
            "event": "insights.cards.built",
            "cards": len(trips),
            "cache_hits": hits,
            "memo_misses": cache.memo_misses,
        },
    )
    return [cards[trip.id] for trip in trips]
