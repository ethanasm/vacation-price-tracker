"""The daily health check's two lines about searches: how the day's price checks went, and SearchApi's own count."""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from app.clients.searchapi import account_use
from app.core import limits
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.config import settings
from app.core.schedules import last_daily_run
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.services.accounts import as_utc
from app.services.check_plan import check_shapes, plan_check
from app.services.email_render import CheckResult
from sqlalchemy import or_
from sqlmodel import select

from worker.activities.trips import failed_checks, trips_to_check

logger = logging.getLogger(__name__)

#: No trip priced for this long, while some were due, means the daily check is not working.
PRICED_WITHIN = timedelta(hours=26)
#: SearchApi may count this many searches more or fewer than we did since the last comparison, or this share.
COUNT_TOLERANCE = 10
COUNT_TOLERANCE_SHARE = 0.05


async def _with_check(session: Any, trips: list[Trip], since: datetime, *, priced: bool) -> set:
    """Those of ``trips`` with a check since ``since``; with ``priced``, one that found a price."""
    found = or_(PriceSnapshot.flight_price.is_not(None), PriceSnapshot.hotel_price.is_not(None))
    rows = await session.execute(
        select(PriceSnapshot.trip_id)
        .where(
            PriceSnapshot.trip_id.in_([trip.id for trip in trips]),
            PriceSnapshot.created_at >= since,
            *([found] if priced else []),
        )
        .group_by(PriceSnapshot.trip_id)
    )
    return set(rows.scalars())


def _settled_by(trips: list[Trip], run: datetime) -> list[Trip]:
    """The trips that were there, as they are now, when the daily check of ``run`` started."""
    return [trip for trip in trips if max(as_utc(trip.created_at), as_utc(trip.updated_at)) <= run]


async def check_price_checks(refresh_summary: Mapping[str, Any] | None, now: datetime) -> CheckResult:
    """Log ``checks.daily``: of the trips due today, how many were checked, failed, skipped or never reached."""
    zone = ZoneInfo(settings.price_check_timezone)
    today = last_daily_run(now)
    yesterday = (today.astimezone(zone) - timedelta(days=1)).astimezone(UTC)
    async with AsyncSessionLocal() as session:
        trips = await trips_to_check(session)
        due = _settled_by(trips, today)
        ids = {trip.id for trip in due}
        reached = await _with_check(session, due, today, priced=False)
        priced = await _with_check(session, due, now - PRICED_WITHIN, priced=True)
        bad = await failed_checks(session, ids, today) if ids else set()
        before = {trip.id for trip in _settled_by(due, yesterday)} & bad
        twice = await failed_checks(session, before, yesterday, today) if before else set()
        plans = [plan_check(shape).searches for shape in (await check_shapes(session, ids)).values()]
    # Trips the owner's or the app's daily limit left out are planned for, so they are not failures.
    skipped = min(len(ids - reached), int((refresh_summary or {}).get("trips_skipped", 0)))
    counts = {
        "due": len(ids),
        "checked": len(ids - bad),
        "failed": len(bad & reached),
        "late": len(ids - reached) - skipped,
        "skipped": skipped,
        "missed_twice": len(twice),
        "priced_26h": len(priced),
        "searches_planned": sum(plans),
        "searches_used": await limits.used_today(limits.SEARCHES),
    }
    if await limits.first_today("checks:daily", now):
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
    if ids and not priced:
        return {**result, "status": "fail", "summary": f"No trip was priced in 26 hours. {summary}", "alert": "urgent"}
    if twice:
        return {
            **result,
            "status": "warn",
            "summary": f"{len(twice)} trip(s) missed two days in a row. {summary}",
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
    """Log SearchApi's own count of the month beside ours, and warn when they grew apart since the last look."""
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
    apart = 0
    # The first look of a month has nothing to compare with.
    if last.get("period") == period:
        theirs_since, ours_since = use.used - last["theirs"], ours - last["ours"]
        apart = theirs_since - ours_since
        detail |= {"used_since": theirs_since, "counted_since": ours_since}
        if abs(apart) > max(COUNT_TOLERANCE, COUNT_TOLERANCE_SHARE * ours_since):
            summary += f". Since the last look: {theirs_since} by SearchApi, {ours_since} by us"
        else:
            apart = 0
    logger.info("SearchApi's count beside ours", extra={"event": "searchapi.account.counted", **detail})
    result: CheckResult = {"name": name, "status": "ok", "summary": summary, "detail": detail}
    if apart or use.used * 100 >= use.allowed * limits.WARN_PCT:
        return {**result, "status": "warn", "alert": "action"}
    return result
