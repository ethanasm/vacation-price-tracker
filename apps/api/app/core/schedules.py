"""When the daily schedules run (settings such as ``DAILY_REFRESH_CRON``)."""

from __future__ import annotations

import math
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from app.core.config import settings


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


def daily_runs_before(end: datetime, now: datetime) -> int:
    """How many daily price checks run after ``now`` and before ``end``."""
    run = (times(settings.daily_refresh_cron, now) or [now.replace(hour=0, minute=0, second=0, microsecond=0)])[0]
    # In the schedule's own zone, where every day is one run apart, clock changes included.
    zone = ZoneInfo(settings.price_check_timezone)
    run = run.astimezone(zone)
    if run <= now:
        run += timedelta(days=1)
    return max(0, math.ceil((end.astimezone(zone) - run) / timedelta(days=1)))
