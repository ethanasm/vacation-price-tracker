"""Run a comparison of dates and save what it finds on the way."""

from __future__ import annotations

import asyncio
import uuid
from contextlib import suppress

from app.clients.searchapi import SearchApiClient
from app.db.session import AsyncSessionLocal
from app.services import comparisons
from app.services.accounts import billing_subject
from app.services.compare_weeks import Comparison, compare
from temporalio import activity

from worker.activities.price_check import billed_to

HEARTBEAT_SECONDS = 10


async def _beat() -> None:
    while True:
        if activity.in_activity():
            activity.heartbeat()
        await asyncio.sleep(HEARTBEAT_SECONDS)


@activity.defn
async def compare_weeks_activity(comparison_id: str) -> None:
    """Never retried: its searches are paid for. ``close_comparison_activity`` ends one cut short."""
    wanted_id = uuid.UUID(comparison_id)
    async with AsyncSessionLocal() as session:
        running = await comparisons.load_running(session, wanted_id)
        if running is None:
            return
        wanted, user_id, email = running
        subject = await billing_subject(session, user_id, email)

    async def keep(found: Comparison) -> None:
        async with AsyncSessionLocal() as session:
            await comparisons.keep(session, wanted_id, found)

    beat = asyncio.create_task(_beat())
    try:
        async with billed_to(subject):
            found = await compare(
                wanted.week_search(), lambda searches: SearchApiClient(searches=searches), on_change=keep
            )
    finally:
        beat.cancel()
        with suppress(asyncio.CancelledError):
            await beat
    async with AsyncSessionLocal() as session:
        await comparisons.finish(session, wanted_id, found)


@activity.defn
async def close_comparison_activity(comparison_id: str) -> None:
    """End a comparison whose run was cut short, keeping the weeks it had priced."""
    async with AsyncSessionLocal() as session:
        await comparisons.close(session, uuid.UUID(comparison_id))
