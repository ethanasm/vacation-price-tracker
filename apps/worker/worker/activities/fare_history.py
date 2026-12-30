"""Fares for the flight combinations a price check did not reach.

A check prices the current picks. What a sweep finds after it, once a day per
ticket from ``FareSweepWorkflow``, is added to the check's
``snapshot_ticket_fares`` row, so a pick made next week has a history to show.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime, timedelta

from app.clients.searchapi import SearchApiClient
from app.core import spend
from app.core.config import settings
from app.core.constants import SEARCHAPI, TripStatus
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.trip import Trip
from app.models.trip_leg import TripTicket
from app.services.flight_memory import RECENT, FlightMemory
from app.services.searchapi_sweep import Sweep
from sqlalchemy import func, select
from temporalio import activity

from worker.activities.fare_store import save_fares
from worker.activities.price_check import _owner_subject, load_trip_details
from worker.activities.ticket_pricing import (
    fare_rule,
    searchapi_ticket_query,
    trip_search,
)
from worker.types import FareSweepInput

logger = logging.getLogger(__name__)

# A SearchApi sweep: its most searches, and the share of what checks leave that sweeps may use.
SEARCHAPI_SWEEP_MAX = 60
SEARCHAPI_SWEEP_SHARE = 0.9


def _midnight() -> datetime:
    return datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)


def _heartbeat() -> None:
    if activity.in_activity():
        activity.heartbeat()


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
    if ticket is None or settings.mock_prices:
        return
    legs = sorted(ticket["legs"], key=lambda leg: leg["position"])
    search = trip_search(trip)
    once = f"fare-sweep:searchapi:{payload['ticket_id']}:{search}:{_midnight().date().isoformat()}"
    subject = await _owner_subject(trip)
    if await redis_client.get(once):
        return
    reserve = _searchapi_reserve(subject)

    async def _may_search() -> bool:
        _heartbeat()
        return await spend.searches_remaining(subject) > reserve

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
            "reused": memory.reused,
            "priced": sweep.priced,
            "failed": sweep.failed,
            "stopped": sweep.stopped,
        },
    )
