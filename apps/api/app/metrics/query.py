"""One short, separate query per metrics reading, on the app's own pool."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from typing import Any

from sqlalchemy import text

from app.db.session import async_engine

#: In every metrics statement, so the query statistics can leave them out. In a
#: quiet hour they would otherwise be most of what the averages are made of.
TAG = "/* metrics */"

STATEMENT_TIMEOUT_MS = 5000
#: Covers the wait for a connection as well.
TOTAL_TIMEOUT_SECONDS = 10


async def fetch(sql: str, params: Mapping[str, Any] | None = None) -> Sequence[Mapping[str, Any]]:
    """Run one read. A connection each, so a failed one cannot spoil the next."""
    async with asyncio.timeout(TOTAL_TIMEOUT_SECONDS), async_engine.connect() as connection:
        await connection.execute(text(f"SET LOCAL statement_timeout = {STATEMENT_TIMEOUT_MS}"))
        return (await connection.execute(text(f"{sql} {TAG}"), params or {})).mappings().all()


async def fetch_one(sql: str, params: Mapping[str, Any] | None = None) -> Mapping[str, Any]:
    return (await fetch(sql, params))[0]


async def ping() -> None:
    """The shortest round trip an app request could make, waiting for a connection included."""
    async with asyncio.timeout(TOTAL_TIMEOUT_SECONDS), async_engine.connect() as connection:
        # Not ``SELECT 1``: Postgres ignores comments when it groups statements, so
        # that would share an entry with the readiness probe's.
        await connection.execute(text(f"SELECT true {TAG}"))
