"""When the daily schedules run (settings such as ``DAILY_REFRESH_CRON``)."""

from __future__ import annotations

import math
from datetime import datetime, timedelta

from app.core.config import settings


def times(cron: str, day: datetime) -> list[datetime]:
    """When a daily schedule such as ``0 10,16 * * *`` runs that day. Empty for any other kind."""
    minute, hours, *rest = [*cron.split(), "", ""]
    if rest[:3] != ["*", "*", "*"] or not minute.isdigit() or not all(hour.isdigit() for hour in hours.split(",")):
        return []
    at = day.replace(minute=int(minute), second=0, microsecond=0)
    return sorted(at.replace(hour=int(hour)) for hour in hours.split(","))


def daily_runs_before(end: datetime, now: datetime) -> int:
    """How many daily price checks run after ``now`` and before ``end``."""
    run = (times(settings.daily_refresh_cron, now) or [now.replace(hour=0, minute=0, second=0, microsecond=0)])[0]
    if run <= now:
        run += timedelta(days=1)
    return max(0, math.ceil((end - run) / timedelta(days=1)))
