"""Which users used the app on which UTC day, one row each, for the active-user counts.

Written in the background: a request never waits for it or fails with it.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from datetime import UTC, date, datetime

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.config import settings
from app.db.session import AsyncSessionLocal
from app.metrics.log import Readings

#: After a failed write, leave the table alone this long.
RETRY_SECONDS = 300

INSERT_SQL = text("INSERT INTO user_activity_days (user_id, day) VALUES (:user_id, :day) ON CONFLICT DO NOTHING")


class ActivityLog:
    def __init__(self) -> None:
        self._day: date | None = None
        #: Users written, or being written, for ``_day``.
        self._seen: set[uuid.UUID] = set()
        self._paused_until = 0.0
        self._readings = Readings()
        self._tasks: set[asyncio.Task[None]] = set()

    def record(self, user_id: uuid.UUID) -> None:
        """Note that the user is active today. Returns at once and never raises."""
        if not settings.is_production or time.monotonic() < self._paused_until:
            return
        today = datetime.now(UTC).date()
        if today != self._day:
            self._day = today
            self._seen = set()
        if user_id in self._seen:
            return
        self._seen.add(user_id)
        task = asyncio.create_task(self._write(user_id, today))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _write(self, user_id: uuid.UUID, day: date) -> None:
        try:
            async with AsyncSessionLocal() as session:
                await session.execute(INSERT_SQL, {"user_id": user_id, "day": day})
                await session.commit()
        except IntegrityError:
            # The account was deleted in the meantime. Not logged: Postgres names the user id.
            return
        except Exception as exc:
            if day == self._day:
                self._seen.discard(user_id)
            self._paused_until = time.monotonic() + RETRY_SECONDS
            self._readings.failed("activity", exc)


activity_log = ActivityLog()
