"""The daily health check's two lines about searches: how the day's price checks went, and SearchApi's own count."""

from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from app.clients.searchapi import account_use
from app.core import limits
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.config import settings
from app.core.schedules import FAR_EVERY_DAYS, last_daily_run
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripHotelPrefs
from app.services.accounts import as_utc
from app.services.check_plan import TRACKS_FLIGHTS
from app.services.email_render import CheckResult
from sqlalchemy import or_
from sqlmodel import select

from worker.activities.search_plan import tracked_trips
from worker.activities.trips import failed_checks

logger = logging.getLogger(__name__)

#: No trip priced for this long, while some were due, means the daily check is not working.
PRICED_WITHIN = timedelta(hours=26)
SKIPS_KEPT_SECONDS = 5 * 86400
#: SearchApi may count this many searches more than we did since the last comparison, or this share.
COUNT_TOLERANCE = 10
COUNT_TOLERANCE_SHARE = 0.05


async def note_skipped(trip_id: str) -> None:
    """Remember that a search limit left out this trip's check today. Never raises."""
    key = CacheKeys.checks_skipped(datetime.now(UTC).date().isoformat())
    try:
        await redis_client.sadd(key, trip_id)
        await redis_client.expire(key, SKIPS_KEPT_SECONDS)
    except Exception as exc:
        logger.warning(
            "Could not note a skipped check", exc_info=exc, extra={"event": "checks.skip_not_noted", "trip_id": trip_id}
        )


async def _skipped_on(day: date) -> set[uuid.UUID]:
    try:
        return {
            uuid.UUID(trip_id) for trip_id in await redis_client.smembers(CacheKeys.checks_skipped(day.isoformat()))
        }
    except Exception as exc:
        logger.warning("Could not read the skipped checks", exc_info=exc, extra={"event": "checks.skips_unread"})
        return set()


async def _can_be_checked(session: Any, trips: Iterable[uuid.UUID]) -> dict[uuid.UUID, datetime]:
    """When each trip was last made or edited, without those a check saves nothing for: a hotel with no check-out day."""
    rows = await session.execute(
        select(Trip.id, Trip.created_at, Trip.updated_at)
        .outerjoin(TripHotelPrefs, TripHotelPrefs.trip_id == Trip.id)
        .where(
            Trip.id.in_(trips),
            or_(TRACKS_FLIGHTS, TripHotelPrefs.check_out.is_not(None), Trip.return_date.is_not(None)),
        )
    )
    return {trip_id: max(as_utc(created), as_utc(updated)) for trip_id, created, updated in rows}


async def _with_check(session: Any, trips: Iterable[uuid.UUID], since: datetime, *found: Any) -> set[uuid.UUID]:
    """Those of ``trips`` with a saved check since ``since`` that matches ``found``."""
    rows = await session.execute(
        select(PriceSnapshot.trip_id)
        .where(PriceSnapshot.trip_id.in_(trips), PriceSnapshot.created_at >= since, *found)
        .distinct()
    )
    return set(rows.scalars())


async def check_price_checks(run_finished: bool, now: datetime) -> CheckResult:
    """Log ``checks.daily``: of the trips due today, how many were checked, failed, skipped or never reached.

    ``run_finished`` is false for the fallback an hour after the run, which may still be going.
    A trip made or edited after the run started is not due before the next one.
    """
    zone = ZoneInfo(settings.price_check_timezone)
    today = last_daily_run(now)
    has_price = or_(PriceSnapshot.flight_price.is_not(None), PriceSnapshot.hotel_price.is_not(None))
    async with AsyncSessionLocal() as session:
        needs = {need.trip_id: need for need in await tracked_trips(session, now)}
        edited = await _can_be_checked(session, needs)
        due = {trip_id for trip_id, when in edited.items() if when <= today and not needs[trip_id].resting}
        reached = await _with_check(session, due, today)
        priced = await _with_check(session, edited, now - PRICED_WITHIN, has_price)
        bad = await failed_checks(session, due, today)
        # A search limit leaving a trip out is planned for, so it is counted apart from failures.
        skipped = (due & await _skipped_on(today.date())) - reached
        twice: set[uuid.UUID] = set()
        before = bad - skipped
        # The run each trip was last due in: yesterday's, or up to three days ago on spaced checks.
        for days in range(1, FAR_EVERY_DAYS + 1):
            run = (today.astimezone(zone) - timedelta(days=days)).astimezone(UTC)
            due_then = {trip_id for trip_id in before if needs[trip_id].scheduled_on(run.date())}
            before -= due_then
            there = {trip_id for trip_id in due_then if edited[trip_id] <= run}
            twice |= await failed_checks(session, there, run, today) - await _skipped_on(run.date())
    counts = {
        "due": len(due),
        "checked": len(due - bad),
        "failed": len(bad & reached),
        "late": len(due - reached - skipped),
        "skipped": len(skipped),
        "missed_twice": len(twice),
        "priced_26h": len(priced),
        "searches_planned": sum(needs[trip_id].searches for trip_id in due),
        "searches_used": await limits.used_today(limits.SEARCHES),
        "run_finished": run_finished,
    }
    first = await limits.first_today("checks:daily", now)
    # Once more when the line of the day was the fallback's, from before the run ended.
    if (run_finished and await limits.first_today("checks:daily:finished", now)) or first:
        logger.info(
            "Daily price checks: %d of %d trips checked",
            counts["checked"],
            counts["due"],
            extra={"event": "checks.daily", **counts},
        )
    summary = (
        f"{counts['checked']} of {counts['due']} trips checked: {counts['failed']} failed, "
        f"{counts['late']} not reached, {counts['skipped']} skipped for a search limit"
    )
    result: CheckResult = {"name": "price_checks", "status": "ok", "summary": summary, "detail": counts}
    if due - skipped and not priced:
        return {**result, "status": "fail", "summary": f"No trip was priced in 26 hours. {summary}", "alert": "urgent"}
    if twice:
        return {
            **result,
            "status": "warn",
            "summary": f"{len(twice)} trip(s) missed two checks in a row. {summary}",
            "alert": "action",
        }
    return result


async def _our_count(starts: datetime, now: datetime) -> int:
    """The searches this app sent since ``starts``, by whole UTC days."""
    total, day = 0, starts.astimezone(UTC)
    while day.date() <= now.date():
        if found := await limits.used_on(limits.SEARCHES, day):
            # A search refused at the cap is counted and never sent.
            total += min(found)
        day += timedelta(days=1)
    return total


async def check_searchapi_account(now: datetime) -> CheckResult:
    """Log SearchApi's own count of the month beside ours, and warn when it grew by more than ours since the last look.

    Ours growing by more is not warned about: it also holds searches that SearchApi failed or that never reached it.
    """
    name = "searchapi_account"
    use = await account_use()
    if use is None:
        return {"name": name, "status": "ok", "summary": "No SearchApi account in use", "detail": None}
    period = use.starts.date().isoformat()
    await limits.report_daily(limits.SEARCHES_MONTH, use.used, use.allowed, f"{period}/{use.ends.date()}", now)

    ours = await _our_count(use.starts, now)
    last = json.loads(await redis_client.get(CacheKeys.searchapi_reading()) or "{}")
    await redis_client.set(
        CacheKeys.searchapi_reading(),
        json.dumps({"period": period, "theirs": use.used, "ours": ours}),
        ex=CacheTTL.LIMIT_USAGE,
    )
    detail: dict[str, Any] = {"used": use.used, "counted": ours, "cap": use.allowed, "period": period}
    summary = f"SearchApi counts {use.used} of {use.allowed} searches since {period}; we counted {ours}"
    apart = False
    # The first look of a month has nothing to compare with.
    if last.get("period") == period:
        theirs_since, ours_since = use.used - last["theirs"], ours - last["ours"]
        detail |= {"used_since": theirs_since, "counted_since": ours_since}
        apart = theirs_since - ours_since > max(COUNT_TOLERANCE, COUNT_TOLERANCE_SHARE * ours_since)
        if apart:
            summary += f". Since the last look: {theirs_since} by SearchApi, {ours_since} by us"
    logger.info("SearchApi's count beside ours", extra={"event": "searchapi.account.counted", **detail})
    result: CheckResult = {"name": name, "status": "ok", "summary": summary, "detail": detail}
    if apart:
        return {**result, "status": "warn", "alert": "action"}
    if use.used * 100 >= use.allowed * limits.WARN_PCT:
        # ``limit.warning`` already told someone, once. This one only colors each day's email.
        return {**result, "status": "warn"}
    return result
