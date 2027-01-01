"""The daily health check's lines about the day's price checks and SearchApi's own count."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from app.clients.searchapi import AccountUse
from app.core import limits
from app.core.config import settings
from app.models.feature_flag import FeatureFlag
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.user import User
from worker.activities import daily_checks as dc

RUN = datetime(2027, 1, 5, 13, tzinfo=UTC)  # 5 AM Pacific
NOW = RUN + timedelta(minutes=5)
DAY = timedelta(days=1)
MINUTE = timedelta(minutes=1)


@pytest_asyncio.fixture
async def db(worker_db, monkeypatch):
    monkeypatch.setattr(dc, "AsyncSessionLocal", worker_db)
    monkeypatch.setattr(settings, "price_check_timezone", "America/Los_Angeles")
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 5 * * *")
    async with worker_db() as session:
        user = User(email="t@example.com", google_sub="t", approved=True)
        session.add(user)
        await session.commit()
        return worker_db, user.id


async def _trip(db, checks: list[tuple[datetime, str]], *, created: datetime = RUN - 10 * DAY, **fields) -> uuid.UUID:
    """A trip with one saved check for each time: "priced", "empty" or "failed"."""
    factory, user_id = db
    async with factory() as session:
        trip = Trip(
            user_id=user_id,
            name=uuid.uuid4().hex,
            origin_airport="SFO",
            destination_code="OGG",
            **{"depart_date": date(2027, 6, 1)} | fields,
            created_at=created,
            updated_at=created,
        )
        session.add(trip)
        await session.flush()
        for when, outcome in checks:
            session.add(
                PriceSnapshot(
                    trip_id=trip.id,
                    created_at=when,
                    flight_price=300 if outcome == "priced" else None,
                    raw_data={"errors": {"flights": "down"}} if outcome == "failed" else {},
                )
            )
        await session.commit()
        return trip.id


@pytest.fixture(autouse=True)
def skips(monkeypatch):
    """The trips a search limit left out, by day."""
    saved: dict[str, set[str]] = {}

    class Redis:
        async def smembers(self, key):
            return saved.get(key, set())

        async def sadd(self, key, value):
            saved.setdefault(key, set()).add(value)

        async def expire(self, key, seconds):
            assert key in saved

    monkeypatch.setattr(dc, "redis_client", Redis())
    return saved


def _lines(caplog, event):
    return [record for record in caplog.records if getattr(record, "event", "") == event]


@pytest.mark.asyncio
async def test_a_good_day_is_one_line_of_counts(db, caplog):
    caplog.set_level(logging.INFO)
    await limits.count(limits.SEARCHES, 12, 320, now=datetime.now(UTC))
    await _trip(db, [(RUN - DAY, "priced"), (RUN + MINUTE, "priced")])
    await _trip(db, [(RUN + MINUTE, "empty")])  # Checked, and nobody sells the flights.
    await _trip(db, [], created=RUN + MINUTE)  # Made after the run, so not due yet.

    result = await dc.check_price_checks(True, NOW)
    await dc.check_price_checks(False, NOW + MINUTE)

    assert (result["status"], "alert" in result) == ("ok", False)
    [line] = _lines(caplog, "checks.daily")
    counts = (line.due, line.checked, line.failed, line.late, line.skipped, line.missed_twice, line.priced_26h)
    assert counts == (2, 2, 0, 0, 0, 0, 1)
    assert line.searches_used == 12
    assert line.searches_planned > 0


@pytest.mark.asyncio
async def test_one_bad_morning_is_counted_by_cause(db, skips):
    await _trip(db, [(RUN + MINUTE, "priced")])
    await _trip(db, [(RUN - DAY, "priced"), (RUN + MINUTE, "failed")])
    await _trip(db, [(RUN - DAY, "priced")])
    skipped = await _trip(db, [(RUN - DAY, "priced")])
    skips["checks:skipped:2027-01-05"] = {str(skipped)}

    result = await dc.check_price_checks(True, NOW)

    assert result["status"] == "ok"
    counts = result["detail"]
    assert {key: counts[key] for key in ("due", "checked", "failed", "late", "skipped", "missed_twice")} == {
        "due": 4,
        "checked": 1,
        "failed": 1,
        "late": 1,
        "skipped": 1,
        "missed_twice": 0,
    }


@pytest.mark.asyncio
async def test_a_trip_missed_two_days_in_a_row_needs_a_look(db):
    await _trip(db, [(RUN + MINUTE, "priced")])
    await _trip(db, [(RUN - 2 * DAY, "priced"), (RUN - DAY, "failed"), (RUN + MINUTE, "failed")])
    await _trip(db, [(RUN - 2 * DAY, "priced")])
    await _trip(db, [], created=RUN - MINUTE)  # Due once, so missed once.

    result = await dc.check_price_checks(True, NOW)

    assert (result["status"], result["alert"], result["detail"]["missed_twice"]) == ("warn", "action", 2)


@pytest.mark.asyncio
async def test_no_price_for_a_day_is_urgent(db):
    await _trip(db, [(RUN - 2 * DAY, "priced"), (RUN + MINUTE, "failed")])
    result = await dc.check_price_checks(True, NOW)
    assert (result["status"], result["alert"]) == ("fail", "urgent")


@pytest.mark.asyncio
async def test_trips_a_search_limit_left_out_raise_no_alert(db, skips):
    await _trip(db, [(RUN + MINUTE, "priced")])
    for days_checked in ([(RUN - 2 * DAY, "priced")], [(RUN - 2 * DAY, "priced"), (RUN + MINUTE, "failed")]):
        trip = str(await _trip(db, days_checked))
        skips.setdefault("checks:skipped:2027-01-04", set()).add(trip)
        skips.setdefault("checks:skipped:2027-01-05", set()).add(trip)
    result = await dc.check_price_checks(True, NOW)
    assert (result["status"], result["detail"]["skipped"], result["detail"]["missed_twice"]) == ("ok", 1, 0)


@pytest.mark.asyncio
async def test_a_skipped_check_is_noted_and_redis_being_down_stops_nothing(db, skips, monkeypatch):
    trip = await _trip(db, [(RUN - 2 * DAY, "priced")])
    await dc.note_skipped(str(trip))
    assert list(skips.values()) == [{str(trip)}]

    monkeypatch.setattr(
        dc, "redis_client", AsyncMock(smembers=AsyncMock(side_effect=OSError), sadd=AsyncMock(side_effect=OSError))
    )
    monkeypatch.setattr(limits._store, "first", AsyncMock(side_effect=OSError))
    await dc.note_skipped(str(trip))
    assert (await dc.check_price_checks(True, NOW))["alert"] == "urgent"


@pytest.mark.asyncio
async def test_an_edit_after_the_run_hides_neither_its_price_nor_counts_as_missed(db):
    await _trip(db, [(RUN + MINUTE, "priced")], created=RUN + 2 * MINUTE)
    await _trip(db, [(RUN - DAY, "priced"), (RUN + MINUTE, "empty")])
    result = await dc.check_price_checks(False, NOW)
    assert (result["status"], result["detail"]["due"]) == ("ok", 1)


@pytest.mark.asyncio
async def test_a_hotel_with_no_check_out_day_is_never_due(db):
    await _trip(db, [], track_flights=False)
    await _trip(db, [], track_flights=False, return_date=date(2027, 6, 8))
    assert (await dc.check_price_checks(True, NOW))["detail"]["due"] == 1


@pytest.mark.asyncio
async def test_a_run_that_outlasts_the_fallback_gets_a_second_line(db, caplog):
    caplog.set_level(logging.INFO)
    for finished in (False, False, True, True):
        await dc.check_price_checks(finished, NOW)
    assert [line.run_finished for line in _lines(caplog, "checks.daily")] == [False, True]


@pytest.mark.asyncio
async def test_spaced_trips_are_due_and_missed_by_their_own_days(db):
    async with db[0]() as session:
        session.add(FeatureFlag(name="spaced_checks", description="", enabled=True))
        await session.commit()
    due, between = date(2027, 1, 5) + 93 * DAY, date(2027, 1, 5) + 92 * DAY
    await _trip(db, [(RUN + MINUTE, "priced")])
    await _trip(db, [(RUN - DAY, "priced")], depart_date=between)
    await _trip(db, [(RUN - 3 * DAY, "priced")], depart_date=due)  # Missed once: nothing was due since.
    counts = (await dc.check_price_checks(True, NOW))["detail"]
    assert (counts["due"], counts["late"], counts["missed_twice"]) == (2, 1, 0)
    await _trip(db, [(RUN - 4 * DAY, "priced")], depart_date=due)
    # Missed on its day, so due again the next, and missed again.
    await _trip(db, [(RUN - 2 * DAY, "priced")], depart_date=between)
    result = await dc.check_price_checks(True, NOW)
    assert (result["alert"], result["detail"]["missed_twice"], result["detail"]["due"]) == ("action", 2, 4)


@pytest.mark.asyncio
async def test_nothing_due_is_fine(db):
    result = await dc.check_price_checks(True, NOW)
    assert (result["status"], result["detail"]["due"]) == ("ok", 0)


# --- SearchApi's own count ------------------------------------------------------------


@pytest.fixture
def account(monkeypatch):
    """SearchApi's count and ours, day by day."""
    saved: dict[str, str] = {}

    class Redis:
        async def get(self, key):
            return saved.get(key)

        async def set(self, key, value, ex):
            saved[key] = value

    monkeypatch.setattr(dc, "redis_client", Redis())

    async def look(theirs: int, ours_today: int, day: int, starts: datetime = datetime(2026, 12, 29, 22, tzinfo=UTC)):
        now = datetime(2027, 1, day, 13, tzinfo=UTC)
        await limits.observe(limits.SEARCHES, ours_today, 320, now=now)
        use = AccountUse(theirs, 10_000, starts, starts + timedelta(days=31))
        monkeypatch.setattr(dc, "account_use", AsyncMock(return_value=use))
        return await dc.check_searchapi_account(now)

    return look


@pytest.mark.asyncio
async def test_the_two_counts_are_compared_since_the_last_look(account, caplog):
    caplog.set_level(logging.INFO)
    # An old difference is shown and not warned about again every day.
    first = await account(495, 100, 1)
    assert (first["status"], first["detail"]["used"], first["detail"]["counted"]) == ("ok", 495, 100)
    same = await account(590, 90, 2)
    assert (same["status"], same["detail"]["used_since"], same["detail"]["counted_since"]) == ("ok", 95, 90)

    apart = await account(720, 90, 3)
    assert (apart["status"], apart["alert"]) == ("warn", "action")
    assert "130 by SearchApi, 90 by us" in apart["summary"]

    renewed = await account(3, 90, 4, starts=datetime(2027, 1, 4, tzinfo=UTC))
    assert (renewed["status"], renewed["detail"]["counted"]) == ("ok", 90)
    assert [line.used for line in _lines(caplog, "searchapi.account.counted")] == [495, 590, 720, 3]
    assert len(_lines(caplog, "limit.usage")) > 0


@pytest.mark.asyncio
async def test_searches_refused_at_the_cap_are_not_counted_as_sent(account):
    assert (await account(320, 400, 1))["detail"]["counted"] == 320


@pytest.mark.asyncio
async def test_most_of_the_month_used_needs_a_look(account):
    result = await account(8_000, 1, 1)
    assert (result["status"], "alert" in result) == ("warn", False)


@pytest.mark.asyncio
async def test_our_count_growing_faster_is_shown_and_not_an_alert(account):
    await account(100, 10, 1)
    result = await account(110, 90, 2)
    assert (result["status"], result["detail"]["used_since"], result["detail"]["counted_since"]) == ("ok", 10, 90)


@pytest.mark.asyncio
async def test_no_account_no_line(monkeypatch):
    monkeypatch.setattr(dc, "account_use", AsyncMock(return_value=None))
    assert (await dc.check_searchapi_account(NOW))["status"] == "ok"
