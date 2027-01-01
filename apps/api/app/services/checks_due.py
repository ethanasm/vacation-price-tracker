"""Today's scheduled checks that have yet to run, and the searches they need.

Scheduled checks come first. Anything else (a refresh, a new pick, the Book
step, a search in the chat, a sweep of other combinations) uses only what they
leave over.
"""

from __future__ import annotations

import math
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy import func, select

from app.core import plans, spend
from app.core.admission import may_use_app
from app.core.config import settings
from app.core.constants import NEEDS_TICKETS, TripStatus
from app.core.schedules import FAR_EVERY_DAYS, due_on, times
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_leg import TripLeg
from app.models.user import User
from app.services.accounts import as_utc, load_account, load_accounts, uncovered_trips
from app.services.check_plan import HAS_SIDE_TO_TRACK, check_shapes, most_searches, plan_check

# Statuses that should no longer be refreshed by scheduled/manual runs.
INACTIVE_STATUSES = (TripStatus.PAUSED, TripStatus.EXPIRED)
# The longest the daily run and a retry run are given before their checks stop counting as still to run.
RUN_TAKES = timedelta(hours=4)
#: Only for the time a refused traveler is told to come back at.
RUN_USUALLY_TAKES = timedelta(minutes=30)
RETRY_TAKES = timedelta(hours=1)


async def resting_trips(session: Any, spaced: Mapping[uuid.UUID, date], now: datetime) -> set[uuid.UUID]:
    """Of the ``spaced`` trips, given with their departure days, those the run of ``now``'s day leaves out.

    Today is not one of their days, and a good check has answered the trip as it is now since the last that was.
    So a failed check, an edit, a new pick or a resumed trip doesn't wait for three days.
    """
    today = now.astimezone(UTC).date()
    between = {trip_id: depart for trip_id, depart in spaced.items() if not due_on(depart, today)}
    if not between:
        return set()
    changed = await session.execute(
        select(Trip.id, Trip.updated_at, func.max(TripLeg.picked_at))
        .outerjoin(TripLeg, TripLeg.trip_id == Trip.id)
        .where(Trip.id.in_(between))
        .group_by(Trip.id, Trip.updated_at)
    )
    since = {}
    for trip_id, edited, picked in changed:
        days = (today - timedelta(days=back) for back in range(1, FAR_EVERY_DAYS + 1))
        last = next(day for day in days if due_on(between[trip_id], day))
        since[trip_id] = max(
            datetime.combine(last, time.min, UTC), as_utc(edited), *([as_utc(picked)] if picked is not None else [])
        )
    return set(between) - await failed_checks(session, between, since)


async def failed_checks(
    session: Any,
    trip_ids: Iterable[uuid.UUID],
    since: datetime | Mapping[uuid.UUID, datetime],
    until: datetime | None = None,
) -> set[uuid.UUID]:
    """The trips whose newest check since ``since`` (and before ``until``) failed on a side, or that had none.

    ``since`` is one time for all, or one for each trip.
    """
    wanted = set(trip_ids)
    if not wanted:
        return set()
    start = since if isinstance(since, datetime) else min(since.values())
    ranked = (
        select(
            PriceSnapshot.id,
            PriceSnapshot.trip_id,
            PriceSnapshot.created_at.label("created_at"),
            PriceSnapshot.raw_data["errors"].label("errors"),
            func.row_number()
            .over(partition_by=PriceSnapshot.trip_id, order_by=PriceSnapshot.created_at.desc())
            .label("rank"),
        )
        .where(
            PriceSnapshot.trip_id.in_(wanted),
            PriceSnapshot.created_at >= start,
            *([PriceSnapshot.created_at < until] if until else []),
        )
        .subquery()
    )
    newest = [
        (snapshot_id, trip_id, errors)
        for snapshot_id, trip_id, errors, when in await session.execute(
            select(ranked.c.id, ranked.c.trip_id, ranked.c.errors, ranked.c.created_at).where(ranked.c.rank == 1)
        )
        if isinstance(since, datetime) or as_utc(when) >= since[trip_id]
    ]
    failed_tickets = set(
        (
            await session.execute(
                select(SnapshotTicketPrice.snapshot_id).where(
                    SnapshotTicketPrice.snapshot_id.in_([row[0] for row in newest]),
                    SnapshotTicketPrice.status == "failed",
                )
            )
        ).scalars()
    )
    good = {
        trip_id
        for snapshot_id, trip_id, errors in newest
        if snapshot_id not in failed_tickets
        and not (isinstance(errors, dict) and any(error and error != NEEDS_TICKETS for error in errors.values()))
    }
    return wanted - good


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
    user_id: uuid.UUID | None = field(default=None, compare=False)
    #: What a check takes while no flight is picked, which the owner can go back to at any time.
    most: int = field(default=0, compare=False)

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
    owners = {trip_id: user.id for trip_id, _, user in admitted}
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
            owners[trip_id],
            most_searches(shape),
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


def _until_checked(now: datetime) -> int:
    """Seconds until the next scheduled run of the day is through, as a rule."""
    runs = [at + RUN_USUALLY_TAKES for cron in (settings.daily_refresh_cron, settings.retry_failed_cron) for at in times(cron, now)]
    return int((min((at for at in runs if at > now), default=now + RUN_USUALLY_TAKES) - now).total_seconds())


async def _due(session: Any, trips: Iterable[TripNeed], now: datetime | None) -> list[TripNeed]:
    """The trips whose check is still to run today: all of them before the daily run, then those that failed."""
    since = _not_done_since(now or datetime.now(UTC))
    if since is None:
        return []
    waiting = {trip.trip_id: trip for trip in trips if not trip.resting}
    return [waiting[trip_id] for trip_id in await failed_checks(session, waiting, since)]


async def searches_due(session: Any, trips: Iterable[TripNeed], now: datetime | None = None) -> int:
    """Searches the checks still to run today need."""
    return sum(trip.searches for trip in await _due(session, trips, now))


async def due_today(session: Any, trips: Iterable[TripNeed], user_id: uuid.UUID, now: datetime) -> tuple[int, int]:
    """Searches today's remaining scheduled checks take with no flight picked: the whole app's, and this user's own."""
    due = await _due(session, trips, now)
    return sum(trip.most for trip in due), sum(trip.most for trip in due if trip.user_id == user_id)


async def kept_for_checks(session: Any, user_id: uuid.UUID | str, now: datetime | None = None) -> spend.Kept:
    """Today's searches that only scheduled checks may use: the whole app's, and of those this user's own."""
    due = await _due(session, await tracked_trips(session, now), now)

    def kept(trips: list[TripNeed]) -> int:
        return math.ceil(sum(trip.searches for trip in trips) * (1 + plans.RETRIES_KEPT))

    if not due:
        return spend.Kept()
    return spend.Kept(
        app=kept(due),
        own=kept([trip for trip in due if str(trip.user_id) == str(user_id)]),
        wait=_until_checked(now or datetime.now(UTC)),
    )


async def next_checks(
    session: Any, user_id: uuid.UUID, trips: Iterable[Trip], now: datetime
) -> dict[uuid.UUID, datetime]:
    """When the next scheduled check of each of a user's ``trips`` is due. A trip none will check is left out.

    Pass only trips with a side left to track. A check the user starts themselves is not counted.
    """
    account = await load_account(session, user_id)
    if not account.may_check:
        return {}
    uncovered = await uncovered_trips(session, [account])
    open_trips = {
        trip.id: trip for trip in trips if trip.status not in INACTIVE_STATUSES and trip.id not in uncovered
    }
    paying = account.subscription
    # A failed payment closes the account at the same moment, whatever the store still hopes for.
    plan_ends = (
        paying is not None
        and not account.stays_open
        and (not paying.will_renew or paying.payment_failed_at is not None)
    )
    found: dict[uuid.UUID, datetime] = {}

    def waiting(run: datetime) -> dict[uuid.UUID, date]:
        """The trips without a check yet that are still followed at ``run``, with their departure days."""
        if plan_ends and account.until is not None and run >= account.until:
            return {}
        return {
            trip_id: trip.depart_date
            for trip_id, trip in open_trips.items()
            if trip_id not in found and (trip.return_date or trip.depart_date) >= run.date()
        }

    async def resting(wanted: Mapping[uuid.UUID, date], moment: datetime) -> set[uuid.UUID]:
        return await resting_trips(session, wanted, moment) if account.spaced else set()

    daily = [run for run in times(settings.daily_refresh_cron, now) if run > now]
    retries = [run for run in times(settings.retry_failed_cron, now) if run > now]
    if not daily and retries:
        wanted = waiting(retries[0])
        midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
        again = await failed_checks(session, set(wanted) - await resting(wanted, now), midnight)
        found |= dict.fromkeys(again, retries[0])
    for ahead in range(FAR_EVERY_DAYS + 1):
        moment = now + timedelta(days=ahead)
        for run in [at for at in times(settings.daily_refresh_cron, moment) if at > now][:1]:
            wanted = waiting(run)
            found |= dict.fromkeys(set(wanted) - await resting(wanted, moment), run)
    return found
