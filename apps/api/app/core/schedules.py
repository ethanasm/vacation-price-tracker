"""When the daily schedules run (settings such as ``DAILY_REFRESH_CRON``)."""

from __future__ import annotations

import math
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from app.core.config import settings

#: With the ``spaced_checks`` flag on, a trip further away than this is checked every ``FAR_EVERY_DAYS`` days.
DAILY_WITHIN_DAYS = 90
FAR_EVERY_DAYS = 3


def due_on(depart: date, day: date) -> bool:
    """Whether ``day`` is one of a spaced trip's days. Without a good check since the last one it is due anyway.

    Counted back from departure, so nothing is stored and the last of the spaced checks is never
    more than three days before the first daily one.
    """
    ahead = (depart - day).days - DAILY_WITHIN_DAYS
    return ahead <= 0 or ahead % FAR_EVERY_DAYS == 0


def times(cron: str, day: datetime) -> list[datetime]:
    """When a daily schedule such as ``0 9,15 * * *`` runs on the UTC day of ``day``. Empty for any other kind.

    The schedule's hours are in ``PRICE_CHECK_TIMEZONE``; the times come back in UTC.
    """
    minute, hours, *rest = [*cron.split(), "", ""]
    if rest[:3] != ["*", "*", "*"] or not minute.isdigit() or not all(hour.isdigit() for hour in hours.split(",")):
        return []
    day = day.astimezone(UTC)
    zone = ZoneInfo(settings.price_check_timezone)
    # A UTC day holds parts of two days in any other zone, before it or after it.
    runs = (
        datetime(near.year, near.month, near.day, int(hour), int(minute), tzinfo=zone).astimezone(UTC)
        for near in (day - timedelta(days=1), day, day + timedelta(days=1))
        for hour in hours.split(",")
    )
    return sorted(run for run in runs if run.date() == day.date())


def check_to_come(now: datetime) -> bool:
    """Whether this UTC day's price check has yet to start. False when the schedule is not a daily one."""
    return any(now < run for run in times(settings.daily_refresh_cron, now))


def last_daily_run(now: datetime) -> datetime:
    """When the newest daily price check was due to start. A day ago when the schedule is not a daily one."""
    days = (times(settings.daily_refresh_cron, now - timedelta(days=back)) for back in (0, 1))
    return max((run for runs in days for run in runs if run <= now), default=now - timedelta(days=1))


def daily_runs_before(end: datetime, now: datetime, spaced_from: date | None = None) -> int:
    """How many daily price checks run after ``now`` and before ``end``.

    ``spaced_from`` is the departure day of a trip on spaced checks: only the runs it is due on count.
    """
    run = (times(settings.daily_refresh_cron, now) or [now.replace(hour=0, minute=0, second=0, microsecond=0)])[0]
    # In the schedule's own zone, where every day is one run apart, clock changes included.
    zone = ZoneInfo(settings.price_check_timezone)
    run = run.astimezone(zone)
    if run <= now:
        run += timedelta(days=1)
    runs = max(0, math.ceil((end.astimezone(zone) - run) / timedelta(days=1)))
    if spaced_from is None:
        return runs
    return sum(due_on(spaced_from, (run + timedelta(days=day)).astimezone(UTC).date()) for day in range(runs))
