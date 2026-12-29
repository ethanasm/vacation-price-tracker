"""Fares for the flight combinations a price check did not reach.

A check prices the current picks. What later searches find is added to the
check's ``snapshot_ticket_fares`` row, so a pick made next week has a history
to show. Two activities do those searches once a day per ticket, after
the check, from ``FareSweepWorkflow``:

- ``price_more_returns_activity``: a Google round trip lists returns for one
  outbound at a time, so it asks for the cheapest outbounds one by one, slowly.
- ``price_open_ticket_activity``: a two-flight multi-city ticket priced with a
  pick pinned gets one Matrix search with both flights open.

Skiplagged and Kiwi list whole pairs, and a one-way list is complete, so the
check itself saves all of theirs.

With SearchApi as the source, ``price_more_combinations_activity`` replaces
both, for every kind of ticket.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from app.clients.fast_flights import FastFlightsClient, FastFlightsError, selected_from_option
from app.clients.searchapi import SearchApiClient
from app.core import spend
from app.core.app_settings import SEARCHAPI
from app.core.config import settings
from app.core.constants import TripStatus
from app.core.spend import BUDGET_STOP_ERRORS
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_leg import TripTicket
from app.services.searchapi_sweep import Sweep
from app.services.ticket_fares import OPEN, SEARCH, removed_returns, return_fares, solution_fares
from app.services.ticket_pricing import LegOption, option_from_itinerary
from redis.exceptions import RedisError
from sqlalchemy import func, or_, select
from temporalio import activity

from worker.activities.fare_store import save_fares
from worker.activities.matrix_pricing import _search
from worker.activities.price_check import _owner_subject, _trip_max_stops, load_trip_details
from worker.activities.ticket_pricing import (
    _airline_filter,
    _is_return,
    fare_rule,
    searchapi_ticket_query,
    trip_search,
)
from worker.types import FareSweepInput, LegData, TripDetails

logger = logging.getLogger(__name__)

# One Google sweep call every this many seconds, across every trip.
SWEEP_SPACING_MS = 5000
SWEEP_SLOT_KEY = "fare-sweep:google-slot"
# Google answers a client it is turning away with an empty page, not an error.
SWEEP_MAX_MISSES = 2
# Google calls a sweep leaves the owner: one check of each active trip (two
# pages and the route's insights), and three new picks.
GOOGLE_CALLS_PER_CHECK = 3
SWEEP_SPARE_CHECKS = 3
PICKED_LOOKBACK = timedelta(days=30)
# A SearchApi sweep: its most searches, and the share of what checks leave that sweeps may use.
SEARCHAPI_SWEEP_MAX = 60
SEARCHAPI_SWEEP_SHARE = 0.9


def _ticket_legs(trip: TripDetails, ticket_id: str, kind: str) -> list[LegData] | None:
    """The ticket's two legs in order, or None when it is gone or no longer that kind."""
    for ticket in trip.get("tickets") or []:
        if ticket["ticket_id"] == ticket_id and ticket["kind"] == kind and len(ticket["legs"]) == 2:
            return sorted(ticket["legs"], key=lambda leg: leg["position"])
    return None


def _midnight() -> datetime:
    return datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)


async def _outbounds_to_price(
    snapshot_id: uuid.UUID, ticket_id: uuid.UUID, out_leg_id: str, search: str
) -> list[LegOption]:
    """The check's outbounds still without their returns today: ones picked before, then the cheapest.

    ``pair_sweep_outbounds`` bounds the day, not the run: a second check today
    only fills in what the first left. None when the trip was edited since the
    check: its fares answer another ``search``, and the new check sweeps again.
    """
    async with AsyncSessionLocal() as session:
        board = await session.get(SnapshotLegOffers, (snapshot_id, uuid.UUID(out_leg_id)))
        today = await session.execute(
            select(SnapshotTicketFares.snapshot_id, SnapshotTicketFares.fares).where(
                SnapshotTicketFares.ticket_id == ticket_id,
                # The check itself too, when its sweep runs past midnight.
                or_(SnapshotTicketFares.created_at >= _midnight(), SnapshotTicketFares.snapshot_id == snapshot_id),
            )
        )
        picked = await session.execute(
            select(SnapshotTicketPrice.picks_key)
            .where(
                SnapshotTicketPrice.ticket_id == ticket_id,
                SnapshotTicketPrice.created_at >= datetime.now(UTC) - PICKED_LOOKBACK,
            )
            .distinct()
        )
        same = {row.snapshot_id: row.fares for row in today.all() if row.fares.get(SEARCH) == search}
        pairs = [key.partition("|") for fares in same.values() for key in fares if key != SEARCH]
        before = {key.partition("|")[0] for key in picked.scalars().all()}
        options: list[LegOption] = list(board.offers) if board is not None else []  # type: ignore[arg-type]
    if snapshot_id not in same or settings.pair_sweep_outbounds <= 0:
        return []
    done = {out for out, _, ret in pairs if out not in ("", OPEN) and ret != OPEN}
    # The board is cheapest first and the sort is stable.
    ranked = sorted(options, key=lambda option: option["key"] not in before)
    limit = settings.pair_sweep_outbounds + sum(1 for option in options if option["key"] in before)
    return [o for o in ranked[:limit] if o["key"] not in done]


async def _google_reserve(user_trip_id: str) -> int:
    """The Google calls a sweep must leave the trip's owner today."""
    async with AsyncSessionLocal() as session:
        owner = select(Trip.user_id).where(Trip.id == uuid.UUID(user_trip_id)).scalar_subquery()
        active = (
            await session.execute(
                select(func.count())
                .select_from(Trip)
                .where(Trip.user_id == owner, Trip.status == TripStatus.ACTIVE, Trip.track_flights.is_(True))  # type: ignore[attr-defined]
            )
        ).scalar_one()
    return GOOGLE_CALLS_PER_CHECK * (active + SWEEP_SPARE_CHECKS)


async def _may_call(subject: spend.Subject, reserve: int) -> bool:
    google = await spend.google_calls_remaining(subject)
    calls = await spend.provider_calls_remaining(subject)
    return (google is None or google > reserve) and (calls is None or calls > spend.PRICE_CHECK_CALLS)


def _heartbeat() -> None:
    if activity.in_activity():
        activity.heartbeat()


async def _wait_for_slot() -> None:
    """Hold until no sweep has called Google for ``SWEEP_SPACING_MS``. Raises when Redis is down."""
    while not await redis_client.set(SWEEP_SLOT_KEY, "1", nx=True, px=SWEEP_SPACING_MS):
        _heartbeat()
        await asyncio.sleep(1)


async def _returns_for(
    client: FastFlightsClient, trip: TripDetails, legs: list[LegData], outbound: LegOption
) -> list[LegOption]:
    """Every return Google lists for one outbound; empty when it cannot be asked or answered nothing."""
    selected = selected_from_option(outbound["segments"])
    if not selected:
        return []
    out_leg, ret_leg = legs
    page = await client.fetch_return_page(
        out_leg["origin"],
        out_leg["destination"],
        out_leg["depart_date"],
        ret_leg["depart_date"],
        selected,
        adults=trip["adults"],
        max_stops=_trip_max_stops(trip),
        cabin=trip["flight_prefs"].get("cabin"),
        max_retries=0,
    )
    assumes = {"0": outbound["key"]}
    built = (option_from_itinerary(i, page, price_kind="total", assumes=assumes) for i in page.itineraries)
    return [o for o in built if o is not None and _is_return(o, outbound, ret_leg)]


async def _sweep_returns(
    trip: TripDetails, legs: list[LegData], snapshot_id: uuid.UUID, ticket_id: uuid.UUID
) -> dict[str, Any]:
    search = trip_search(trip, "round_trip")
    outbounds = await _outbounds_to_price(snapshot_id, ticket_id, legs[0]["leg_id"], search)
    if not outbounds:
        return {"wanted": 0, "priced": 0, "stopped": None}
    subject = await _owner_subject(trip)
    reserve = await _google_reserve(trip["trip_id"])
    removed = removed_returns(trip.get("excluded_flight_keys") or [])
    client = FastFlightsClient()
    priced = misses = 0
    stopped: str | None = None
    for outbound in outbounds:
        try:
            await _wait_for_slot()
            # Asked after the wait: checks and new picks may have used calls meanwhile.
            if not await _may_call(subject, reserve):
                stopped = "budget"
                break
            with spend.bill_to(subject):
                returns = await _returns_for(client, trip, legs, outbound)
        except BUDGET_STOP_ERRORS:
            stopped = "budget"
            break
        except RedisError:
            stopped = "redis"
            break
        except FastFlightsError:
            returns = []
        _heartbeat()
        if not returns:
            misses += 1
            if misses >= SWEEP_MAX_MISSES:
                stopped = "google"
                break
            continue
        misses = 0
        priced += 1
        fares = return_fares(outbound["key"], returns, removed, _airline_filter(returns, trip))
        await save_fares(snapshot_id, ticket_id, fares, search)
    return {"wanted": len(outbounds), "priced": priced, "stopped": stopped}


@activity.defn
async def price_more_returns_activity(payload: FareSweepInput) -> None:
    """Price a round trip's other outbounds with their returns, for the check just saved.

    Best effort and safe to repeat: each outbound is saved as it is priced and
    skipped for the rest of the day. It stops when the owner's calls are needed
    for checks and new picks, or when Google stops answering.
    """
    trip = await load_trip_details(payload["trip_id"])
    legs = _ticket_legs(trip, payload["ticket_id"], "round_trip")
    if legs is None or settings.mock_skiplagged_api:
        return
    outcome = await _sweep_returns(trip, legs, uuid.UUID(payload["snapshot_id"]), uuid.UUID(payload["ticket_id"]))
    logger.log(
        logging.WARNING if outcome["stopped"] in ("google", "redis") else logging.INFO,
        "Priced more round-trip pairs",
        extra={"event": "activity.price_more_returns.done", "trip_id": payload["trip_id"], **outcome},
    )


async def _searchapi_share(subject: spend.Subject) -> int:
    """How many searches one ticket's sweep may make: an even share of the day's, after a reserve for checks."""
    async with AsyncSessionLocal() as session:
        tickets = (
            await session.execute(
                select(func.count())
                .select_from(TripTicket)
                .join(Trip, Trip.id == TripTicket.trip_id)  # type: ignore[arg-type]
                .where(
                    TripTicket.retired_at.is_(None),  # type: ignore[union-attr]
                    Trip.status == TripStatus.ACTIVE,
                    Trip.track_flights.is_(True),  # type: ignore[attr-defined]
                )
            )
        ).scalar_one()
    daily = settings.searchapi_daily_searches
    share = int((daily - _searchapi_reserve(subject)) * SEARCHAPI_SWEEP_SHARE) // max(1, tickets)
    return max(0, min(SEARCHAPI_SWEEP_MAX, share))


def _searchapi_reserve(subject: spend.Subject) -> int:
    """Searches a sweep leaves for checks and new picks today; for a capped user, half of what they may spend."""
    if subject.exempt:
        return settings.searchapi_check_reserve
    own = settings.user_daily_usd_cap_micros // spend.usd(spend.FLAT_CALL_PRICES[SEARCHAPI])
    return min(settings.searchapi_check_reserve, own // 2)


@activity.defn
async def price_more_combinations_activity(payload: FareSweepInput) -> None:
    """Look up what other flight combinations of a ticket cost, for the check just saved.

    Once a day per ticket and search, cheapest combinations first, within a
    share of the day's searches. Best effort: each round is saved as it is found.
    """
    trip = await load_trip_details(payload["trip_id"])
    ticket = next((t for t in trip.get("tickets") or [] if t["ticket_id"] == payload["ticket_id"]), None)
    if ticket is None or trip.get("price_source") != SEARCHAPI or settings.mock_skiplagged_api:
        return
    legs = sorted(ticket["legs"], key=lambda leg: leg["position"])
    search = trip_search(trip, ticket["kind"])
    once = f"fare-sweep:searchapi:{payload['ticket_id']}:{search}:{_midnight().date().isoformat()}"
    subject = await _owner_subject(trip)
    if await redis_client.get(once):
        return
    reserve = _searchapi_reserve(subject)

    async def _may_search() -> bool:
        _heartbeat()
        return await spend.searches_remaining(subject) > reserve

    sweep = Sweep(
        client=SearchApiClient(),
        query=searchapi_ticket_query(trip, ticket["kind"], legs),
        picks=[leg["picked_key"] for leg in legs],
        positions=[leg["position"] for leg in legs],
        excluded=frozenset(trip.get("excluded_flight_keys") or []),
        rule=fare_rule(trip),
        limit=await _searchapi_share(subject),
        may_search=_may_search,
    )
    # Before the sweep, so one cut short by a deploy does not spend its searches again.
    await redis_client.set(once, "1", ex=int(timedelta(days=1).total_seconds()))
    with spend.bill_to(subject):
        async for fares in sweep.run():
            await save_fares(uuid.UUID(payload["snapshot_id"]), uuid.UUID(payload["ticket_id"]), fares, search)
    logger.log(
        logging.WARNING if sweep.stopped == "failures" else logging.INFO,
        "Looked up more flight combinations",
        extra={
            "event": "activity.price_more_combinations.done",
            "trip_id": payload["trip_id"],
            "searches": sweep.searches,
            "priced": sweep.priced,
            "failed": sweep.failed,
            "stopped": sweep.stopped,
        },
    )


@activity.defn
async def price_open_ticket_activity(payload: FareSweepInput) -> None:
    """Save every pair of a two-flight multi-city ticket from one Matrix search with both flights open.

    Once a day per ticket. Best effort: a failed search leaves the fares the
    check saved.
    """
    trip = await load_trip_details(payload["trip_id"])
    legs = _ticket_legs(trip, payload["ticket_id"], "multi_city")
    if legs is None or settings.mock_skiplagged_api:
        return
    extra = {"trip_id": payload["trip_id"]}
    search = trip_search(trip, "multi_city")
    once = f"fare-sweep:open:{payload['ticket_id']}:{search}:{_midnight().date().isoformat()}"
    try:
        remaining = await spend.provider_calls_remaining(await _owner_subject(trip))
        if remaining is not None and remaining <= spend.PRICE_CHECK_CALLS:
            return
        if await redis_client.get(once):
            return
        solutions = await _search(trip, legs, [None, None])
        fares = solution_fares(solutions, [None, None])
        await save_fares(uuid.UUID(payload["snapshot_id"]), uuid.UUID(payload["ticket_id"]), fares, search)
        # After the save, so a failure does not use up the day. One sweep per ticket runs at a time.
        await redis_client.set(once, "1", ex=int(timedelta(days=1).total_seconds()))
    except Exception as exc:  # noqa: BLE001 - the check's own fares stand
        logger.warning(
            "Open ticket search failed",
            exc_info=exc,
            extra={"event": "activity.price_open_ticket.failed", "error_type": type(exc).__name__, **extra},
        )
        return
    logger.info(
        "Saved a ticket's open fares",
        extra={"event": "activity.price_open_ticket.ok", "fare_count": len(fares), **extra},
    )
