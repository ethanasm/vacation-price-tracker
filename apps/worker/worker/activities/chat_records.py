"""Delete chat records from Langfuse: those of deleted accounts, and every one past its keeping time."""

import logging
from collections.abc import AsyncIterator, Sequence
from datetime import UTC, datetime, timedelta

import httpx
from app.core.config import settings
from app.db.session import AsyncSessionLocal
from app.models.user import User
from langfuse.api import AsyncLangfuseAPI, ObservationV2
from sqlmodel import select
from temporalio import activity

logger = logging.getLogger(__name__)

# Langfuse's free plan lists only the last 30 days but stores older records for good, so one that
# gets that old can no longer be found and deleted. The gap between these two is how long this job
# can be down before that happens.
KEEP_DAYS = 21
LOOK_BACK_DAYS = 29

_PAGE = 1000  # the most Langfuse returns at once
_DELETE_BATCH = 1000  # the most it deletes at once; the free plan allows 50 requests a day, shared with Showbook


async def _records(client: AsyncLangfuseAPI, now: datetime) -> AsyncIterator[ObservationV2]:
    """Every step of every trace this environment sent that Langfuse still lists, without its content."""
    cursor: str | None = None
    while True:
        page = await client.observations.get_many(
            fields="basic",
            environment=settings.langfuse_environment_name,
            from_start_time=now - timedelta(days=LOOK_BACK_DAYS),
            to_start_time=now,
            limit=_PAGE,
            cursor=cursor,
        )
        activity.heartbeat()
        for record in page.data:
            yield record
        # A page can be empty and still have a next one.
        cursor = page.meta.cursor
        if not cursor:
            return


async def _delete(client: AsyncLangfuseAPI, trace_ids: Sequence[str]) -> None:
    for start in range(0, len(trace_ids), _DELETE_BATCH):
        await client.trace.delete_multiple(trace_ids=trace_ids[start : start + _DELETE_BATCH])
        activity.heartbeat()


@activity.defn
async def delete_chat_records_activity() -> dict[str, int]:
    """Delete the traces of accounts that no longer exist, and the ones older than ``KEEP_DAYS``.

    Works from what Langfuse holds, not from a list of deletions, so a failed run or a
    trace that arrived after its account was deleted is picked up by the next one.
    """
    if not settings.langfuse_enabled:
        return {"deleted_account": 0, "expired": 0}
    try:
        return await _clean_up()
    except Exception as exc:
        # Temporal's own line about a failed activity never reaches Axiom, and a job that stays
        # broken for a week loses records for good.
        logger.error("Chat record cleanup failed", exc_info=exc, extra={"event": "langfuse.cleanup.failed"})
        raise


async def _clean_up() -> dict[str, int]:
    now = datetime.now(UTC)
    owners: dict[str, str] = {}
    expired: set[str] = set()
    async with httpx.AsyncClient(timeout=60) as http:
        client = AsyncLangfuseAPI(
            base_url=settings.langfuse_host or "https://cloud.langfuse.com",
            username=settings.langfuse_public_key,
            password=settings.langfuse_secret_key,
            httpx_client=http,
        )
        async for record in _records(client, now):
            if not record.trace_id:
                continue
            if record.start_time < now - timedelta(days=KEEP_DAYS):
                expired.add(record.trace_id)
            if record.user_id:
                owners[record.trace_id] = record.user_id

        # Read after the traces, so an account made meanwhile is never taken for a deleted one.
        async with AsyncSessionLocal() as session:
            accounts = {str(user_id) for user_id in (await session.execute(select(User.id))).scalars()}
        if owners and not accounts:
            logger.error(
                "No accounts in the database, so no chat record was taken for a deleted account's",
                extra={"event": "langfuse.cleanup.no_accounts", "count": len(owners)},
            )
            owners = {}
        orphaned = {trace_id for trace_id, owner in owners.items() if owner not in accounts}
        await _delete(client, sorted(orphaned | expired))

    result = {"deleted_account": len(orphaned), "expired": len(expired - orphaned)}
    logger.info("Chat records cleaned up", extra={"event": "langfuse.cleanup.ok", **result})
    return result
