"""``users.stats`` and ``feature.usage``: counts from the database, never who.

``_1d``, ``_7d`` and ``_30d`` are UTC calendar days with today included, not a
rolling 24 hours: activity is stored by day, and Showbook counts the same way.
``total`` counts what is stored now, so deleted trips and trimmed chats are not in it.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from app.core.config import settings
from app.metrics import query
from app.metrics.log import Readings, emit

USERS_SQL = """
SELECT count(*) AS total,
       count(*) FILTER (WHERE created_at >= :since_1d) AS new_1d,
       count(*) FILTER (WHERE created_at >= :since_7d) AS new_7d
FROM users
"""
# Real purchases only. Someone who pays in one store and tries the other counts as paying.
PLANS_SQL = """
SELECT count(*) FILTER (WHERE pays) AS paying,
       count(*) FILTER (WHERE NOT pays) AS trialing
FROM (
    SELECT user_id, bool_or(NOT is_trial) AS pays
    FROM subscriptions
    WHERE NOT sandbox AND expires_at > now()
    GROUP BY user_id
) AS running
"""
ACTIVE_SQL = """
SELECT count(DISTINCT user_id) FILTER (WHERE day >= :day_1d) AS active_1d,
       count(DISTINCT user_id) FILTER (WHERE day >= :day_7d) AS active_7d,
       count(DISTINCT user_id) AS active_30d
FROM user_activity_days
WHERE day >= :day_30d
"""

FEATURES_SQL = {
    "trips_created": """
SELECT count(*) FILTER (WHERE created_at >= :since_1d) AS count_1d,
       count(DISTINCT user_id) FILTER (WHERE created_at >= :since_1d) AS users_1d,
       count(*) AS total
FROM trips
WHERE id NOT IN (SELECT trip_id FROM trip_drafts)
""",
    "assistant_messages": """
SELECT count(*) FILTER (WHERE m.created_at >= :since_1d) AS count_1d,
       count(DISTINCT c.user_id) FILTER (WHERE m.created_at >= :since_1d) AS users_1d,
       count(*) AS total
FROM messages m JOIN conversations c ON c.id = m.conversation_id
WHERE m.role = 'user'
""",
    # Every trip has a rule; one that is on can alert, on a price or on any drop. Rules carry no date, so
    # there is no count for the last day.
    "alerts_set": """
SELECT count(*) AS total FROM notification_rules WHERE email_enabled
""",
}


def _first_day(days: int) -> date:
    return datetime.now(UTC).date() - timedelta(days=days - 1)


def _since(days: int) -> datetime:
    return datetime.combine(_first_day(days), time(), UTC)


async def _users() -> dict[str, Any]:
    return dict(await query.fetch_one(USERS_SQL, {"since_1d": _since(1), "since_7d": _since(7)}))


async def _plans() -> dict[str, Any]:
    return dict(await query.fetch_one(PLANS_SQL))


async def _active() -> dict[str, Any]:
    return dict(await query.fetch_one(ACTIVE_SQL, {f"day_{days}d": _first_day(days) for days in (1, 7, 30)}))


async def sample(readings: Readings) -> None:
    """Log one ``users.stats`` line and one ``feature.usage`` line per feature."""
    fields = await readings.aread("users", _users) | await readings.aread("active_users", _active)
    fields |= await readings.aread("plans", _plans)
    if fields:
        emit("users.stats", {**fields, "revision": settings.revision[:7]})
    for feature, sql in FEATURES_SQL.items():

        async def _feature(sql: str = sql) -> dict[str, Any]:
            return dict(await query.fetch_one(sql, {"since_1d": _since(1)} if ":since_1d" in sql else None))

        if counts := await readings.aread(f"feature_{feature}", _feature):
            emit("feature.usage", {"feature": feature, **counts})
