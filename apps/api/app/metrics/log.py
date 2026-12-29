"""How the metrics are logged: plain events, and at most one failure line an hour."""

from __future__ import annotations

import logging
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime
from typing import Any

logger = logging.getLogger(__name__)

FAILURE_LOG_SECONDS = 3600


def emit(event: str, fields: dict[str, Any], *, level: int = logging.INFO) -> None:
    """Log one metrics event.

    The fields go through ``event_fields`` because ``system.stats`` has one named
    ``process``, which ``logging`` refuses as a plain ``extra`` key.
    """
    logger.log(level, event, extra={"event": event, "event_fields": fields})


class Readings:
    """Runs single readings so that one failing never costs the others."""

    def __init__(self) -> None:
        self._last_logged: float | None = None

    def failed(self, reading: str, exc: Exception) -> None:
        now = time.monotonic()
        if self._last_logged is not None and now - self._last_logged < FAILURE_LOG_SECONDS:
            logger.debug("Metrics reading failed: %s", reading, exc_info=exc)
            return
        self._last_logged = now
        logger.warning(
            "Metrics reading failed: %s", reading, exc_info=exc, extra={"event": "metrics.failed", "reason": reading}
        )

    def read(self, reading: str, func: Callable[[], dict[str, Any]]) -> dict[str, Any]:
        """The reading's fields, or none if it failed."""
        try:
            return func()
        except Exception as exc:
            self.failed(reading, exc)
            return {}

    async def aread(self, reading: str, func: Callable[[], Awaitable[dict[str, Any]]]) -> dict[str, Any]:
        """:meth:`read` for an async reading."""
        try:
            return await func()
        except Exception as exc:
            self.failed(reading, exc)
            return {}


class Warnings:
    """``system.warning``: at most once per kind and UTC day in this process."""

    def __init__(self) -> None:
        self._streak: dict[str, int] = {}
        self._logged: dict[str, date] = {}

    def check(self, kind: str, used_pct: float, limit: int, *, samples: int = 1) -> None:
        """Warn once ``used_pct`` was over ``limit`` percent for ``samples`` readings in a row."""
        if used_pct <= limit:
            self._streak[kind] = 0
            return
        self._streak[kind] = self._streak.get(kind, 0) + 1
        today = datetime.now(UTC).date()
        if self._streak[kind] < samples or self._logged.get(kind) == today:
            return
        self._logged[kind] = today
        emit(
            "system.warning",
            {"kind": kind, "used_pct": round(used_pct, 1), "limit": limit},
            level=logging.WARNING,
        )
