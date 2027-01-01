"""How many SearchApi searches checks make, and how many of today's they still need.

Checks come first: the sweep of other flight combinations uses only what the
checks still to run today leave over.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING, Any

from app.core import spend
from app.core.admission import may_use_app
from app.core.config import settings
from app.core.schedules import due_on, times
from app.models.trip import Trip
from app.models.user import User
from app.services.accounts import load_accounts, uncovered_trips
from app.services.check_plan import HAS_SIDE_TO_TRACK, CheckPlan, CheckShape, check_shapes, plan_check
from sqlalchemy import select

from worker.activities.trips import INACTIVE_STATUSES, failed_checks, resting_trips

if TYPE_CHECKING:
    from worker.types import TripDetails

# The longest the daily run and a retry run are given before their checks stop counting as still to run.
RUN_TAKES = timedelta(hours=4)
RETRY_TAKES = timedelta(hours=1)


def trip_plan(trip: TripDetails) -> CheckPlan:
    prefs: Any = trip.get("hotel_prefs") or {}
    return plan_check(
        CheckShape(
            exempt=bool(trip.get("owner_exempt", False)),
            tickets=tuple(
                (len(ticket["legs"]), all(leg["picked_key"] for leg in ticket["legs"]))
                for ticket in trip.get("tickets") or []
            ),
            flights=trip["track_flights"],
            hotels=trip["track_hotels"],
            rooms=bool(prefs.get("preferred_room_types") or prefs.get("preferred_views")),
            picked_hotel=bool(prefs.get("picked_hotel_key")),
        )
    )


@dataclass(frozen=True)
class TripNeed:
    """One tracked trip of a user who may use the app."""

    trip_id: uuid.UUID
    exempt: bool
    #: Tickets a sweep may look up more combinations for.
    tickets: int
    searches: int
    #: The departure day of a trip on spaced checks. None when it is checked every day.
    spaced_from: date | None = None
    #: On spaced checks, and today's run and retries leave it out.
    resting: bool = False

    def scheduled_on(self, day: date) -> bool:
        """Whether ``day`` is one of the trip's days."""
        return self.spaced_from is None or due_on(self.spaced_from, day)


async def tracked_trips(session: Any, now: datetime | None = None) -> list[TripNeed]:
    """Every trip the daily checks follow, with what its check needs and whether it rests today."""
    rows = (
        await session.execute(
            select(Trip.id, Trip.depart_date, User)
            .join(User, User.id == Trip.user_id)
            .where(Trip.status.notin_(INACTIVE_STATUSES), HAS_SIDE_TO_TRACK)
        )
    ).all()
    accounts = await load_accounts(session, [user for *_, user in rows])
    uncovered = await uncovered_trips(session, accounts.values())
    admitted = [
        (trip_id, depart, user)
        for trip_id, depart, user in rows
        if may_use_app(email=user.email, approved=user.approved)
        and accounts[user.id].may_check
        and trip_id not in uncovered
    ]
    exempt = {trip_id for trip_id, _, user in admitted if spend.is_exempt_email(user.email)}
    shapes = await check_shapes(session, [trip_id for trip_id, *_ in admitted], exempt=exempt)
    spaced = {trip_id: depart for trip_id, depart, user in admitted if accounts[user.id].spaced}
    resting = await resting_trips(session, spaced, now or datetime.now(UTC))
    return [
        TripNeed(
            trip_id,
            shape.exempt,
            len(shape.tickets),
            plan_check(shape).searches,
            spaced.get(trip_id),
            trip_id in resting,
        )
        for trip_id, shape in shapes.items()
    ]


def _not_done_since(now: datetime) -> datetime | None:
    """Checks still to run today are those with no good answer since this time; None when none will run.

    The daily run checks every trip. The later retries check again those with no
    good answer since midnight UTC, and after the last of them nothing does.
    """
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    run = (times(settings.daily_refresh_cron, now) or [midnight])[0]
    retries = [at for at in times(settings.retry_failed_cron, now) if at > run]
    if now < run:
        return now  # No check is newer, so every trip counts.
    if now < (retries[0] if retries else run + RUN_TAKES):
        return run
    return midnight if retries and now < retries[-1] + RETRY_TAKES else None


async def searches_due(session: Any, trips: Iterable[TripNeed], now: datetime | None = None) -> int:
    """Searches the checks still to run today need: all of them before the daily run, then those that failed."""
    since = _not_done_since(now or datetime.now(UTC))
    if since is None:
        return 0
    needs = {trip.trip_id: trip.searches for trip in trips if not trip.resting}
    return sum(needs[trip_id] for trip_id in await failed_checks(session, needs, since))
