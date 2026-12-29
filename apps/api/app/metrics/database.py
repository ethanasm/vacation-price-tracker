"""``db.stats`` and ``db.slow_query``: how fast and how full Postgres is.

Postgres' counters only grow, so each sample logs the difference from the one
before. The first sample, and one where a counter went down (a restart or a
reset), only set the new starting point.
"""

from __future__ import annotations

import re
import time
from collections.abc import Mapping
from typing import Any

from app.metrics import query
from app.metrics.log import Readings, Warnings, emit
from app.metrics.system import MB, cgroup_memory

CONNECTIONS_LIMIT_PCT = 80
SLOW_QUERY_COUNT = 10
QUERY_TEXT_CHARS = 300
#: Read before literals are replaced, so that the cut never lands inside one.
QUERY_READ_CHARS = 10_000
#: The extension stores ``$1`` for a value, except when it dropped the statement
#: between planning and running it. Then the text keeps its values.
_LITERAL = re.compile(r"'(?:[^']|'')*(?:'|$)")

# Temporal shares the server, and the extension counts every database on it.
_APP_STATEMENTS = f"""
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND query NOT LIKE '%{query.TAG}%'
"""

STATEMENTS_SQL = f"""
SELECT coalesce(sum(calls), 0)::bigint AS queries, coalesce(sum(total_exec_time), 0)::float8 AS exec_ms
{_APP_STATEMENTS}
"""
STATEMENTS_BY_ID_SQL = f"""
SELECT queryid, sum(calls)::bigint AS calls, sum(total_exec_time)::float8 AS total_ms
{_APP_STATEMENTS} AND queryid IS NOT NULL
GROUP BY queryid
"""
STATEMENT_TEXT_SQL = f"""
SELECT queryid, min(left(query, {QUERY_READ_CHARS})) AS query
{_APP_STATEMENTS} AND queryid = ANY(:ids)
GROUP BY queryid
"""
SIZE_SQL = "SELECT pg_database_size(current_database()) AS size"
# Offset and length are needed because a virtual file reports size 0. The last
# argument makes a missing file (no cgroup v2) NULL instead of an error.
MEMORY_SQL = """
SELECT pg_read_file('/sys/fs/cgroup/memory.current', 0, 64, true) AS current,
       pg_read_file('/sys/fs/cgroup/memory.stat', 0, 65536, true) AS stat
"""
CONNECTIONS_SQL = """
SELECT count(*) AS connections, current_setting('max_connections')::int AS max_connections
FROM pg_stat_activity WHERE backend_type = 'client backend'
"""
CACHE_SQL = "SELECT blks_hit AS hit, blks_read AS read FROM pg_stat_database WHERE datname = current_database()"


class _Counters:
    """The last value of each growing counter, by reading."""

    def __init__(self) -> None:
        self._last: dict[str, dict[str, float]] = {}

    def since_last(self, reading: str, row: Mapping[str, Any]) -> dict[str, float] | None:
        """How much each counter grew, or ``None`` when there is nothing to compare with."""
        values = dict(row)
        last = self._last.get(reading)
        self._last[reading] = values
        if last is None or any(values[name] < last[name] for name in values):
            return None
        return {name: values[name] - last[name] for name in values}


class DatabaseSampler:
    def __init__(self, readings: Readings, warnings: Warnings) -> None:
        self._readings = readings
        self._warnings = warnings
        self._counters = _Counters()
        self._statements: dict[int, tuple[int, float]] | None = None

    async def _ping(self) -> dict[str, Any]:
        started = time.perf_counter()
        await query.ping()
        return {"ping_ms": round((time.perf_counter() - started) * 1000, 2)}

    async def _queries(self) -> dict[str, Any]:
        grown = self._counters.since_last("statements", await query.fetch_one(STATEMENTS_SQL))
        return {} if grown is None else {"queries": grown["queries"], "exec_ms": round(grown["exec_ms"], 2)}

    async def _size(self) -> dict[str, Any]:
        return {"size_mb": round((await query.fetch_one(SIZE_SQL))["size"] / MB, 1)}

    async def _memory(self) -> dict[str, Any]:
        row = await query.fetch_one(MEMORY_SQL)
        used = cgroup_memory(row["current"], row["stat"])
        return {} if used is None else {"memory_mb": round(used / MB, 1)}

    async def _connections(self) -> dict[str, Any]:
        row = await query.fetch_one(CONNECTIONS_SQL)
        used, most = row["connections"], row["max_connections"]
        self._warnings.check("db_connections", used / most * 100, CONNECTIONS_LIMIT_PCT)
        return {"connections": used, "max_connections": most}

    async def _cache(self) -> dict[str, Any]:
        grown = self._counters.since_last("cache", await query.fetch_one(CACHE_SQL))
        if grown is None or not (blocks := grown["hit"] + grown["read"]):
            return {}
        return {"cache_hit_pct": round(grown["hit"] / blocks * 100, 2)}

    async def sample(self, *, hourly: bool) -> None:
        """Log one ``db.stats`` line, unless nothing could be read, and ``db.slow_query`` hourly."""
        fields: dict[str, Any] = {}
        for name, reading in (
            ("db_ping", self._ping),
            ("db_queries", self._queries),
            ("db_size", self._size),
            ("db_memory", self._memory),
            ("db_connections", self._connections),
            ("db_cache", self._cache),
        ):
            fields |= await self._readings.aread(name, reading)
        if fields:
            emit("db.stats", fields)
        # Without a starting point, take it at the first sample that can: right
        # after a deploy the extension may not be there yet.
        if hourly or self._statements is None:
            await self._readings.aread("db_slow_queries", self._slow_queries)

    async def _slow_queries(self) -> dict[str, Any]:
        """Log the statements that used the most time since the last call."""
        rows = await query.fetch(STATEMENTS_BY_ID_SQL)
        now = {row["queryid"]: (row["calls"], row["total_ms"]) for row in rows}
        last, self._statements = self._statements, now
        if last is None:
            return {}
        grown = {}
        for queryid, (calls, total_ms) in now.items():
            calls_before, ms_before = last.get(queryid, (0, 0.0))
            if calls > calls_before and total_ms >= ms_before:
                grown[queryid] = (calls - calls_before, total_ms - ms_before)
        slowest = sorted(grown, key=lambda queryid: grown[queryid][1], reverse=True)[:SLOW_QUERY_COUNT]
        if not slowest:
            return {}
        texts = {row["queryid"]: row["query"] for row in await query.fetch(STATEMENT_TEXT_SQL, {"ids": slowest})}
        for queryid in slowest:
            if queryid not in texts:
                continue
            calls, total_ms = grown[queryid]
            emit(
                "db.slow_query",
                {
                    "query": _LITERAL.sub("'?'", texts[queryid])[:QUERY_TEXT_CHARS],
                    "calls": calls,
                    "total_ms": round(total_ms, 2),
                    "avg_ms": round(total_ms / calls, 2),
                },
            )
        return {}
