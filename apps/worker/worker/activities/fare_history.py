"""Fares for the flight combinations a price check did not reach.

A check prices the current picks. What a sweep finds after it, once a day per
ticket from ``FareSweepWorkflow``, is added to the check's
``snapshot_ticket_fares`` row, so a pick made next week has a history to show.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from app.clients.searchapi import SearchApiClient
from app.core import plans, spend
from app.core.config import settings
from app.core.constants import SEARCHAPI
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.snapshot_ticket import SnapshotTicketFares
from app.models.trip import Trip
from app.services.checks_due import searches_due, tracked_trips
from app.services.compared_flights import compared_rows, picks_of
from app.services.flight_memory import RECENT, FlightMemory
from app.services.searchapi_sweep import Sweep
from app.services.ticket_fares import SEARCH
from sqlalchemy import select
from temporalio import activity

from worker.activities.fare_store import save_fares
from worker.activities.price_check import _owner_subject, billed_to, load_trip_details
from worker.activities.ticket_pricing import (
    fare_rule,
    searchapi_ticket_query,
    trip_search,
)
from worker.types import FareSweepInput, TripDetails

logger = logging.getLogger(__name__)

# A SearchApi sweep: its most searches, and the share of what checks leave that sweeps may use.
SEARCHAPI_SWEEP_MAX = 60
SEARCHAPI_SWEEP_SHARE = 0.9
# Searches that sweeps running together may send between two looks at what is left.
SWEEPS_AT_ONCE = 20


def _midnight() -> datetime:
    return datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)


def _heartbeat() -> None:
    if activity.in_activity():
        activity.heartbeat()


async def _searchapi_share(subject: spend.Subject) -> int:
    """How many searches one ticket's sweep may make today.

    What the day's checks leave goes to exempt owners' tickets first, evenly;
    the others share what is left after them, up to their plan's few.
    """
    async with AsyncSessionLocal() as session:
        trips = await tracked_trips(session)
    exempt = sum(trip.tickets for trip in trips if trip.exempt)
    others = sum(trip.tickets for trip in trips if not trip.exempt)
    checks = max(settings.searchapi_check_reserve, sum(trip.searches for trip in trips if not trip.resting))
    pool = max(0, int((settings.searchapi_daily_searches - checks) * SEARCHAPI_SWEEP_SHARE))
    first = min(SEARCHAPI_SWEEP_MAX, pool // max(1, exempt))
    if subject.exempt:
        return first
    return min(plans.STANDARD.extra_searches, (pool - first * exempt) // max(1, others))


async def _sweep_subject(trip: TripDetails) -> spend.Subject:
    """Who pays for a sweep. It never uses what the plan keeps for daily checks, now or if a trip needs more later."""
    subject = replace(await _owner_subject(trip), daily_check=False)
    if subject.allowance is None:
        return subject
    kept = max(subject.allowance.checks_micros, subject.allowance.kept_from_sweeps_micros)
    return replace(subject, allowance=replace(subject.allowance, checks_micros=kept))


async def _due() -> int:
    async with AsyncSessionLocal() as session:
        return await searches_due(session, await tracked_trips(session))


async def _may_sweep(subject: spend.Subject, due: int) -> bool:
    """Whether a search now leaves enough for today's checks and new picks, the app's and the owner's own."""
    app_left = await spend.searches_remaining(spend.Subject(subject.user_id, exempt=True))
    if app_left <= max(settings.searchapi_check_reserve, due + SWEEPS_AT_ONCE if due else 0):
        return False
    if subject.exempt:
        return True
    # A capped owner's sweep leaves half of what they may spend.
    own = settings.user_daily_usd_cap_micros // spend.usd(spend.FLAT_CALL_PRICES[SEARCHAPI])
    left = await spend.searches_remaining(replace(subject, allowance=None))
    if left <= min(settings.searchapi_check_reserve, own // 2):
        return False
    # Nor does it use what refreshes and new picks may need for the rest of the period.
    return subject.allowance is None or await spend.searches_remaining(subject) > plans.EXTRAS_LEAVE


@activity.defn
async def sweep_should_wait_activity(payload: FareSweepInput) -> bool:
    """Whether checks still to run today need the searches this sweep would use."""
    if settings.mock_prices:
        return False
    due = await _due()
    return due > 0 and not await _may_sweep(await _sweep_subject(await load_trip_details(payload["trip_id"])), due)


async def _trip_exists(trip_id: str) -> bool:
    async with AsyncSessionLocal() as session:
        return (await session.execute(select(Trip.id).where(Trip.id == uuid.UUID(trip_id)))).first() is not None


async def _newest_check(ticket_id: str, search: str) -> uuid.UUID | None:
    """The ticket's newest check, when it ran today and for the trip's present search.

    A sweep may have waited: its fares belong to the check that is newest now.
    """
    async with AsyncSessionLocal() as session:
        newest = (
            await session.execute(
                select(SnapshotTicketFares.snapshot_id, SnapshotTicketFares.fares)  # type: ignore[call-overload]
                .where(SnapshotTicketFares.ticket_id == uuid.UUID(ticket_id), SnapshotTicketFares.created_at >= _midnight())
                .order_by(SnapshotTicketFares.created_at.desc())
                .limit(1)
            )
        ).first()
    return newest[0] if newest is not None and newest[1].get(SEARCH) == search else None


async def _compared(trip: TripDetails, leg_ids: list[str]) -> list[tuple[str, ...]]:
    """The flights the trip's chart compares, as picks of one ticket's legs."""
    async with AsyncSessionLocal() as session:
        rows = await compared_rows(session, uuid.UUID(trip["trip_id"]))
    every_leg = {leg["leg_id"] for ticket in trip.get("tickets") or [] for leg in ticket["legs"]}
    return [tuple(picks[leg_id] for leg_id in leg_ids) for picks in map(picks_of, rows) if picks.keys() == every_leg]


@activity.defn
async def price_more_combinations_activity(payload: FareSweepInput) -> None:
    """Look up what other flight combinations of a ticket cost, for the check just saved.

    Once a day per ticket and search, the flights on the trip's chart first and then the
    cheapest combinations, within a
    share of the day's searches. Best effort: each round is saved as it is found.
    """
    trip = await load_trip_details(payload["trip_id"])
    ticket = next((t for t in trip.get("tickets") or [] if t["ticket_id"] == payload["ticket_id"]), None)
    if ticket is None or settings.mock_prices:
        return
    legs = sorted(ticket["legs"], key=lambda leg: leg["position"])
    search = trip_search(trip)
    once = f"fare-sweep:searchapi:{payload['ticket_id']}:{search}:{_midnight().date().isoformat()}"
    subject = await _sweep_subject(trip)
    if await redis_client.get(once):
        return
    snapshot_id = await _newest_check(payload["ticket_id"], search)
    if snapshot_id is None:
        return
    started = gone = False

    async def _may_search() -> bool:
        nonlocal started, gone
        _heartbeat()
        # Deleting a trip also cancels its sweep, but that can fail, and every search is paid.
        gone = not await _trip_exists(payload["trip_id"])
        if gone:
            return False
        allowed = await _may_sweep(subject, await _due())
        if allowed and not started:
            # Before the first search, so a sweep cut short by a deploy does not spend its searches again.
            await redis_client.set(once, "1", ex=int(timedelta(days=1).total_seconds()))
            started = True
        return allowed

    query = searchapi_ticket_query(trip, ticket["kind"], legs)
    # The check just before it asked for some of the same lists and fares.
    memory = FlightMemory(SearchApiClient(), redis_client, query, lists=RECENT, sellers=RECENT)
    sweep = Sweep(
        client=memory,
        query=query,
        picks=[leg["picked_key"] for leg in legs],
        positions=[leg["position"] for leg in legs],
        excluded=frozenset(trip.get("excluded_flight_keys") or []),
        rule=fare_rule(trip),
        limit=await _searchapi_share(subject),
        may_search=_may_search,
        reused=lambda: memory.reused,
        compared=await _compared(trip, [leg["leg_id"] for leg in legs]),
    )
    async with billed_to(subject):
        async for fares in sweep.run():
            named = {key for combination in fares for key in combination.split("|")} & sweep.flights.keys()
            facts = {key: sweep.flights[key] for key in named}
            await save_fares(snapshot_id, uuid.UUID(payload["ticket_id"]), fares, search, facts)
    logger.log(
        logging.WARNING if sweep.stopped == "failures" else logging.INFO,
        "Looked up more flight combinations",
        extra={
            "event": "activity.price_more_combinations.done",
            "trip_id": payload["trip_id"],
            "searches": sweep.searches,
            "reused": memory.reused,
            "priced": sweep.priced,
            "failed": sweep.failed,
            "stopped": "trip_deleted" if gone else sweep.stopped,
        },
    )
