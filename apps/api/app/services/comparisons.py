"""Keep a comparison of dates (``services.compare_weeks``) on the server, so that leaving the page loses nothing.

One runs at a time for each user. The same request again, while it runs or for
an hour after, gets the same one and costs nothing. Only one that found a week
to track counts against the plan; the searches it sent are always paid for.
"""

from __future__ import annotations

import hashlib
import json
import logging
import uuid
from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import Select, delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.searchapi import PROVIDER_NAME
from app.core import spend
from app.core.errors import AllowanceUsedUp, AppError, ConflictError, MeterUnavailable, NotFoundError
from app.models.trip import Trip
from app.models.user import User
from app.models.week_comparison import WeekComparison
from app.schemas.comparison import ComparisonCost, ComparisonCreate, ComparisonOut, ComparisonsLeft
from app.services.accounts import Account, allowance_of, as_utc, billing_subject, load_account
from app.services.compare_dates import Stay
from app.services.compare_weeks import Comparison, Day, Week

logger = logging.getLogger(__name__)

#: The same request gets the same answer for this long.
FRESH = timedelta(hours=1)
#: It can be opened and a week of it tracked for this long. A new trip is priced again at once.
OPEN = timedelta(days=1)
#: Longer than any plan's period, and than the last one's rest.
COUNTED = timedelta(days=70)
#: The worker ends one within minutes. After this long it never will.
LOST = timedelta(minutes=20)

ALREADY = "You're already comparing dates. Wait for it to finish."


class ComparisonNotFound(NotFoundError):
    detail = "This comparison isn't here any more. Compare the dates again."


def search_key(wanted: ComparisonCreate) -> str:
    """Equal for two requests with the same answer: everything asked for, and the price source."""
    search = wanted.week_search().model_dump(mode="json")
    # Checks don't read ``max_stops`` yet, but a trip made from the comparison keeps it.
    return hashlib.sha256(json.dumps([PROVIDER_NAME, search, wanted.flight_prefs.max_stops], sort_keys=True).encode()).hexdigest()


def result_of(row: WeekComparison) -> Comparison | None:
    return None if row.result is None else Comparison.model_validate(row.result)


def _own(user_id: uuid.UUID) -> Select[tuple[WeekComparison]]:
    """The user's comparisons that can still be opened, newest first."""
    return (
        select(WeekComparison)
        .where(
            WeekComparison.user_id == user_id,
            WeekComparison.search.is_not(None),
            WeekComparison.created_at > datetime.now(UTC) - OPEN,
        )
        .order_by(WeekComparison.created_at.desc())
    )


async def _end_lost(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Close the one the worker never finished or never got, whatever its age: no other can start before."""
    lost = select(WeekComparison.id).where(
        WeekComparison.user_id == user_id,
        WeekComparison.status == "running",
        WeekComparison.created_at < datetime.now(UTC) - LOST,
    )
    for comparison_id in (await session.execute(lost)).scalars().all():
        await close(session, comparison_id)


async def find(session: AsyncSession, user_id: uuid.UUID, comparison_id: uuid.UUID, *, lock: bool = False) -> WeekComparison:
    await _end_lost(session, user_id)
    query = _own(user_id).where(WeekComparison.id == comparison_id)
    row = (await session.execute(query.with_for_update() if lock else query)).scalar_one_or_none()
    if row is None:
        raise ComparisonNotFound()
    return row


async def newest(session: AsyncSession, user_id: uuid.UUID) -> WeekComparison | None:
    await _end_lost(session, user_id)
    return (await session.execute(_own(user_id).limit(1))).scalars().first()


async def _left(session: AsyncSession, account: Account, searches: int) -> ComparisonsLeft:
    """What the plan's period holds. ``left`` is never more than its searches would pay for."""
    if account.plan is None or account.period is None:
        return ComparisonsLeft(used=0, left=None)
    used = (
        await session.execute(
            select(func.count())
            .select_from(WeekComparison)
            .where(
                WeekComparison.user_id == account.user_id,
                WeekComparison.counted,
                WeekComparison.created_at >= account.period[0],
            )
        )
    ).scalar_one()
    left = max(0, account.plan.comparisons - used)
    subject = spend.Subject(str(account.user_id), allowance=await allowance_of(session, account))
    try:
        left = min(left, (await spend.plan_searches_left(subject) or 0) // searches)
    except MeterUnavailable:
        logger.info("Could not read the plan's searches", extra={"event": "comparison.left_unread"})
    return ComparisonsLeft(used=used, left=left, resets_at=account.period[1])


async def describe(session: AsyncSession, row: WeekComparison) -> ComparisonOut:
    search = ComparisonCreate.model_validate(row.search)
    account = await load_account(session, row.user_id)
    return ComparisonOut(
        id=row.id,
        status=row.status,  # type: ignore[arg-type]
        search=search,
        result=result_of(row),
        trips=await _made(session, row),
        created_at=as_utc(row.created_at),
        expires_at=as_utc(row.created_at) + OPEN,
        comparisons=await _left(session, account, search.week_search().searches),
    )


async def _made(session: AsyncSession, row: WeekComparison) -> dict[date, uuid.UUID]:
    """The trips made from it that still exist, by departure day."""
    made = {date.fromisoformat(day): uuid.UUID(trip_id) for day, trip_id in row.trips.items()}
    kept = set((await session.execute(select(Trip.id).where(Trip.id.in_(made.values())))).scalars()) if made else set()
    return {day: trip_id for day, trip_id in made.items() if trip_id in kept}


def _same(rows: Iterable[WeekComparison], key: str) -> WeekComparison | None:
    """The one that already answers this request, or will."""
    for row in rows:
        fresh = row.counted and as_utc(row.created_at) > datetime.now(UTC) - FRESH
        if row.search_key == key and (row.status == "running" or fresh):
            return row
    return None


async def _require_searches(
    session: AsyncSession, user_id: uuid.UUID, email: str | None, rows: Iterable[WeekComparison], searches: int
) -> None:
    """Refuse a new comparison that can't be paid for, or beside one that runs."""
    if any(row.status == "running" for row in rows):
        raise ConflictError(ALREADY)
    subject = await billing_subject(session, user_id, email)
    account = await load_account(session, user_id)
    used = (await _left(session, account, searches)).used
    if account.plan is not None and account.period is not None and used >= account.plan.comparisons:
        raise AllowanceUsedUp(
            "price_checks",
            max(1, int((account.period[1] - datetime.now(UTC)).total_seconds())),
            "You've used all the date comparisons in your plan for now.",
        )
    await spend.ensure_allowance(subject, searches)
    await spend.ensure_search_budget(subject, searches, whole=True)


async def cost(session: AsyncSession, user_id: uuid.UUID, email: str | None, wanted: ComparisonCreate) -> ComparisonCost:
    """What :func:`start` would do with this request now, without starting it."""
    await _end_lost(session, user_id)
    rows = (await session.execute(_own(user_id))).scalars().all()
    search = wanted.week_search()
    same, blocked = _same(rows, search_key(wanted)), None
    if same is None:
        try:
            await _require_searches(session, user_id, email, rows, search.searches)
        except AppError as exc:
            blocked = exc.detail
    return ComparisonCost(
        days=search.window.days,
        repeat=same.id if same else None,
        blocked=blocked,
        comparisons=await _left(session, await load_account(session, user_id), search.searches),
    )


async def start(
    session: AsyncSession, user_id: uuid.UUID, email: str | None, wanted: ComparisonCreate
) -> tuple[WeekComparison, bool]:
    """The comparison for this request, and whether it is a new one that has to be run. Commits.

    Raises:
        ConflictError: another one of the user's is still running.
        AllowanceUsedUp, DailyLimitReached: its searches aren't there. Nothing was sent.
    """
    now = datetime.now(UTC)
    await _end_lost(session, user_id)
    # Holds the user's place until the commit, so the last comparison of a period goes to one request.
    await session.execute(select(User.id).where(User.id == user_id).with_for_update(key_share=True))
    key, rows = search_key(wanted), (await session.execute(_own(user_id))).scalars().all()
    if (same := _same(rows, key)) is not None:
        await session.commit()
        return same, False
    await _require_searches(session, user_id, email, rows, wanted.week_search().searches)
    row = WeekComparison(
        user_id=user_id,
        search_key=key,
        search=wanted.model_dump(mode="json"),
        created_at=now,
        # Every day of the window, with nothing known yet.
        result=Comparison(days=_blank(wanted)).model_dump(mode="json"),
    )
    session.add(row)
    try:
        await session.commit()
    except IntegrityError as exc:  # The index that allows one running a user.
        await session.rollback()
        raise ConflictError(ALREADY) from exc
    logger.info(
        "Started a comparison of dates",
        extra={
            "event": "comparison.started",
            "user_id": str(user_id),
            "comparison_id": str(row.id),
            "days": (wanted.last_day - wanted.first_day).days + 1,
            "hotel": wanted.hotel is not None,
        },
    )
    return row, True


def _blank(wanted: ComparisonCreate) -> list[Day]:
    stays: list[Stay] = list(wanted.week_search().window.stays())
    return [Day(depart=stay.depart, back=stay.back) for stay in stays]


# --- While it runs (the worker) -----------------------------------------------------


async def load_running(session: AsyncSession, comparison_id: uuid.UUID) -> tuple[ComparisonCreate, uuid.UUID, str] | None:
    """What to search, and who pays. None when it is over, or the account is gone."""
    row = (
        await session.execute(
            select(WeekComparison.search, User.id, User.email)
            .join(User, User.id == WeekComparison.user_id)
            .where(WeekComparison.id == comparison_id, WeekComparison.status == "running")
        )
    ).first()
    return None if row is None else (ComparisonCreate.model_validate(row[0]), row[1], row[2])


async def keep(session: AsyncSession, comparison_id: uuid.UUID, found: Comparison) -> None:
    """Save what is known so far. Commits. One that was closed meanwhile stays as it is."""
    await session.execute(
        update(WeekComparison)
        .where(WeekComparison.id == comparison_id, WeekComparison.status == "running")
        .values(result=found.model_dump(mode="json"))
    )
    await session.commit()


async def finish(session: AsyncSession, comparison_id: uuid.UUID, found: Comparison, *, abandoned: bool = False) -> None:
    """Save the end, once. Commits."""
    now = datetime.now(UTC)
    row = (
        await session.execute(
            select(WeekComparison)
            .where(WeekComparison.id == comparison_id, WeekComparison.status == "running")
            .with_for_update()
        )
    ).scalar_one_or_none()
    if row is None:
        return
    row.status, row.result, row.finished_at = "done", found.model_dump(mode="json"), now
    row.counted = bool(found.verified)
    await session.commit()
    wanted = ComparisonCreate.model_validate(row.search)
    planned = wanted.week_search().searches
    outcome = "abandoned" if abandoned else "partial" if found.stopped else "finished"
    logger.log(
        logging.WARNING if abandoned or found.searches > planned else logging.INFO,
        "A comparison of dates ended",
        extra={
            "event": "comparison.ended",
            "user_id": str(row.user_id),
            "comparison_id": str(row.id),
            "outcome": outcome,
            "reason": found.stopped,
            "verified": len(found.verified),
            "searches": found.searches,
            "planned": planned,
            "duration_ms": round((now - as_utc(row.created_at)).total_seconds() * 1000),
        },
    )


async def close(session: AsyncSession, comparison_id: uuid.UUID) -> None:
    """End one whose run was lost, with what it had found. Commits."""
    # Locked and read again, so that a step saved just now is not lost.
    query = select(WeekComparison).where(WeekComparison.id == comparison_id, WeekComparison.status == "running")
    row = (
        await session.execute(query.with_for_update().execution_options(populate_existing=True))
    ).scalar_one_or_none()
    if row is None:
        return
    found = result_of(row) or Comparison()
    for week in found.weeks:
        if week.status == "checking":
            week.status, week.reason = "unavailable", "failed"
    found.stopped, found.done = "failed", True
    await finish(session, comparison_id, found, abandoned=True)


async def forget_old(session: AsyncSession) -> int:
    """Empty the comparisons nobody can open any more, and drop those no plan counts. Commits."""
    now = datetime.now(UTC)
    emptied = await session.execute(
        update(WeekComparison)
        .where(WeekComparison.search.is_not(None), WeekComparison.created_at <= now - OPEN)
        # The key too: it is made from the search, so a guessed one could be checked against it.
        .values(search=None, result=None, trips={}, search_key="", status="done")
    )
    await session.execute(delete(WeekComparison).where(WeekComparison.created_at <= now - COUNTED))
    await session.commit()
    return emptied.rowcount or 0


# --- A week of it as a trip ----------------------------------------------------------


async def week_to_track(session: AsyncSession, row: WeekComparison, depart: date) -> Week | uuid.UUID:
    """The verified week that leaves on ``depart``, or the trip it already became.

    ``row`` must be locked, so that a second tap waits for the first.
    """
    if (made := (await _made(session, row)).get(depart)) is not None:
        return made
    found = result_of(row)
    week = next((week for week in found.verified if week.depart == depart), None) if found else None
    if week is None:
        raise ConflictError("Only dates with a checked price can be tracked.")
    return week
