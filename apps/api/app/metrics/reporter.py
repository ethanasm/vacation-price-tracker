"""The timer behind the metrics: every 5 minutes, and once an hour for the slower ones.

An asyncio task in each process and not a Temporal workflow, so it keeps
reporting while Temporal or the database is down.
"""

from __future__ import annotations

import asyncio

from app.core.config import settings
from app.metrics import usage
from app.metrics.database import DatabaseSampler
from app.metrics.log import Readings, Warnings
from app.metrics.system import SystemSampler

SAMPLE_SECONDS = 300
SAMPLES_PER_HOUR = 12


class MetricsReporter:
    def __init__(self, process: str, *, database: bool) -> None:
        self._readings = Readings()
        warnings = Warnings()
        self._system = SystemSampler(process, self._readings, warnings)
        self._database = DatabaseSampler(self._readings, warnings) if database else None

    async def _sample(self, *, hourly: bool) -> None:
        self._system.sample()
        if self._database is None:
            return
        await self._database.sample()
        if hourly:
            await self._database.sample_slow_queries()
            await usage.sample(self._readings)

    async def run(self) -> None:
        """Sample until cancelled."""
        count = 0
        while True:
            try:
                await self._sample(hourly=count % SAMPLES_PER_HOUR == 0)
            except Exception as exc:
                self._readings.failed("sample", exc)
            count += 1
            await asyncio.sleep(SAMPLE_SECONDS)


def start_metrics(process: str, *, database: bool = False) -> asyncio.Task[None] | None:
    """Start reporting for this process, in production only.

    ``database`` adds the database and user numbers; one process per deployment
    sets it, so they are logged once.
    """
    if not settings.is_production:
        return None
    return asyncio.create_task(MetricsReporter(process, database=database).run())


async def stop_metrics(task: asyncio.Task[None] | None) -> None:
    if task is None:
        return
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
