"""Refuse a trip whose daily checks could not all be paid for, before it is saved.

A trip that is saved is promised a check every day. So a new trip, a resumed one
and every edit that makes checks dearer are measured first: against a whole month
of the owner's plan, what is left of the current one, the owner's dollars a day, the
app's searches a day, and what is left today for the checks still to run. Flights count as not picked, because a pick can be cleared at any time.

Ask :func:`measure` before the change, and :meth:`Room.check` after it and before the commit.
Only a change that needs more than before is refused, so nobody is kept from making a trip smaller.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import plans, spend
from app.core.config import settings
from app.core.errors import PAUSING_HELPS, TripLimitExceeded
from app.core.schedules import daily_runs_before
from app.services.accounts import Account, allowance_of, checked_plans, load_account
from app.services.checks_due import due_today, tracked_trips

logger = logging.getLogger(__name__)

#: The longest stretch one allowance covers.
MONTH = timedelta(days=31)
#: Any number: it names the lock that lets one change at a time take from the app's searches.
_APP_LOCK = 7202701


@dataclass(frozen=True)
class _Need:
    """Searches that the daily checks take."""

    #: Over a whole period of the plan, as if it began now.
    period: int
    #: Until the current period ends.
    rest: int
    #: The owner's own, on one day.
    day: int
    #: The whole app's, on one day when every trip is checked.
    app: int
    #: The whole app's and the owner's own, for the checks that are still to run today.
    due_app: int
    due_own: int
    #: Each trip's last moment to check, and the searches of one check.
    checks: tuple[tuple[datetime, int], ...] = ()

    def until(self, end: datetime, now: datetime) -> int:
        """Searches that the checks between ``now`` and ``end`` take."""
        return sum(daily_runs_before(min(end, over), now) * searches for over, searches in self.checks)


def _with_repeats(searches: int) -> float:
    return searches * (1 + plans.RETRIES_KEPT)


async def _need(session: AsyncSession, account: Account, now: datetime) -> _Need:
    period = rest = 0
    checks: list[tuple[datetime, int]] = []
    if account.plan is not None and account.period is not None:
        start, end = account.period
        whole = now + (end - start if account.state == "trial" else MONTH)
        for _, last_day, searches in (await checked_plans(session, account, most=True)).values():
            over = datetime.combine(last_day + timedelta(days=1), time.min, UTC)
            # Counted daily even for a trip on spaced checks, which comes within the daily ones later.
            period += daily_runs_before(min(whole, over), now) * searches
            rest += daily_runs_before(min(end, over), now) * searches
            checks.append((over, searches))
    tracked = await tracked_trips(session, now)
    day = 0 if account.exempt else sum(trip.most for trip in tracked if trip.user_id == account.user_id)
    due_app, due_own = await due_today(session, tracked, account.user_id, now)
    return _Need(period, rest, day, sum(trip.most for trip in tracked), due_app, 0 if account.exempt else due_own, tuple(checks))


async def _left(session: AsyncSession, account: Account, now: datetime) -> int | None:
    """The searches left of the plan's current period. None without a plan."""
    subject = spend.Subject(str(account.user_id), allowance=await allowance_of(session, account, now), daily_check=True)
    return await spend.plan_searches_left(subject)


@dataclass(frozen=True)
class Room:
    session: AsyncSession
    user_id: uuid.UUID
    before: _Need

    async def check(self) -> None:
        """Measure again, with the change in the session and not yet committed.

        Raises:
            TripLimitExceeded: not every daily check would fit. The caller rolls back.
            MeterUnavailable: Redis can't say what is left, so nothing more is promised. The caller rolls back.
        """
        await self.session.flush()
        if self.session.get_bind().dialect.name == "postgresql":
            await self.session.execute(text("SELECT pg_advisory_xact_lock(:lock)"), {"lock": _APP_LOCK})
        now = datetime.now(UTC)
        account = await load_account(self.session, self.user_id)
        need = await _need(self.session, account, now)
        if account.plan is not None and need.period > self.before.period:
            if _with_repeats(need.period) > account.plan.searches:
                self._refuse("period", need)
                raise TripLimitExceeded(
                    "Your plan can't check all of this every day. "
                    "Put flights on one ticket, or pause or shorten another trip.",
                    extra=PAUSING_HELPS,
                )
        if account.period is not None and need.rest > self.before.rest:
            left = await _left(self.session, account, now)
            if left is not None and _with_repeats(need.rest) > left:
                self._refuse("rest", need)
                raise TripLimitExceeded(
                    "Your plan's price checks left this month don't cover this every day. "
                    f"Try again on {self._fits_on(need, left, account.period[1], now):%B %-d}, or pause another trip.",
                    extra=PAUSING_HELPS,
                )
        own = settings.user_daily_usd_cap_micros // spend.usd(spend.FLAT_CALL_PRICES[spend.SEARCHAPI])
        if need.day > self.before.day and _with_repeats(need.day) > own:
            self._refuse("day", need)
            raise TripLimitExceeded("We can't check all of this every day. Pause or shorten another trip.", extra=PAUSING_HELPS)
        if need.app > self.before.app and _with_repeats(need.app) > settings.searchapi_daily_searches:
            self._refuse("app", need)
            raise TripLimitExceeded("We're at the most trips we can check each day right now. Please try again later.")
        if need.due_app > self.before.due_app or need.due_own > self.before.due_own:
            await self._check_today(need, exempt=account.exempt)

    def _fits_on(self, need: _Need, left: int, ends: datetime, now: datetime) -> datetime:
        """The first day the change can be made at any hour: until then only the trips as they were are checked."""
        day = datetime.combine(now + timedelta(days=1), time.min, UTC)
        while day < ends and _with_repeats(need.until(ends, day)) > left - self.before.until(day, now):
            day += timedelta(days=1)
        return min(day, ends)

    async def _check_today(self, need: _Need, *, exempt: bool) -> None:
        """Refuse when what is left of today, after refreshes and chat, can't pay for the checks still to run."""
        app, own = await spend.searches_left_today(spend.Subject(str(self.user_id), exempt=exempt))
        for limit, left in (("due_app", app), ("due_own", own)):
            if left is not None and _with_repeats(getattr(need, limit)) > left:
                self._refuse(limit, need)
                raise TripLimitExceeded("There aren't enough price checks left today for this. Please try again tomorrow.")

    def _refuse(self, limit: str, need: _Need) -> None:
        logger.warning(
            "Refused a trip change whose daily checks would not fit",
            extra={
                "event": "trips.capacity_refused",
                "user_id": str(self.user_id),
                "limit": limit,
                "needed": getattr(need, limit),
                # The app being full is ours to fix, and can wait a day.
                **({"alert": "action"} if limit == "app" else {}),
            },
        )


async def measure(session: AsyncSession, user_id: uuid.UUID) -> Room:
    """What the daily checks need now, before a change."""
    return Room(session, user_id, await _need(session, await load_account(session, user_id), datetime.now(UTC)))
