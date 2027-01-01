"""When a trip's next scheduled check is due, as its receipt says."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from app.core.config import settings
from app.core.constants import TripStatus
from app.models.feature_flag import FeatureFlag
from app.models.price_snapshot import PriceSnapshot
from app.models.subscription import Subscription
from app.models.trip import Trip
from app.models.user import User
from app.services.checks_due import next_checks
from sqlmodel import select

from tests.services.test_usage_month import NINE, _traveler

# 5 AM in California is 13:00 UTC in winter; the retries are at 17:00 and 23:00.
DAY = datetime(2027, 1, 4, tzinfo=UTC)
RUN = DAY.replace(hour=13)


@pytest.fixture(autouse=True)
def schedule(monkeypatch):
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", "")
    monkeypatch.setattr(settings, "price_check_timezone", "America/Los_Angeles")
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 5 * * *")
    monkeypatch.setattr(settings, "retry_failed_cron", "0 9,15 * * *")


async def _trip(session, departs: date, trips: int = 1) -> Trip:
    await _traveler(session, [NINE] * trips, datetime.combine(departs, datetime.min.time(), UTC))
    return (await session.execute(select(Trip).order_by(Trip.created_at))).scalars().first()


async def _checked(session, trip: Trip, at: datetime, *, failed: bool = False) -> None:
    errors = {"flights": "no answer"} if failed else {}
    session.add(
        PriceSnapshot(trip_id=trip.id, total_price=Decimal("500"), created_at=at, raw_data={"errors": errors})
    )
    await session.commit()


async def _next(session, trip: Trip, now: datetime) -> datetime | None:
    return (await next_checks(session, trip.user_id, [trip], now)).get(trip.id)


async def test_a_trip_checked_today_is_checked_tomorrow(test_session):
    trip = await _trip(test_session, date(2027, 2, 20))
    assert await _next(test_session, trip, RUN - timedelta(hours=1)) == RUN
    await _checked(test_session, trip, RUN)
    assert await _next(test_session, trip, RUN + timedelta(hours=1)) == RUN + timedelta(days=1)


async def test_a_failed_check_is_repeated_the_same_day(test_session):
    trip = await _trip(test_session, date(2027, 2, 20))
    await _checked(test_session, trip, RUN, failed=True)
    assert await _next(test_session, trip, RUN + timedelta(hours=1)) == DAY.replace(hour=17)
    assert await _next(test_session, trip, DAY.replace(hour=18)) == DAY.replace(hour=23)
    assert await _next(test_session, trip, DAY.replace(hour=23, minute=30)) == RUN + timedelta(days=1)


async def test_the_clock_change_keeps_five_in_the_morning(test_session):
    trip = await _trip(test_session, date(2027, 5, 1))
    saturday = datetime(2027, 3, 13, 13, tzinfo=UTC)
    await _checked(test_session, trip, saturday)
    assert await _next(test_session, trip, saturday + timedelta(hours=1)) == datetime(2027, 3, 14, 12, tzinfo=UTC)


@pytest.mark.parametrize(("away", "days"), [(99, 3), (92, 2), (91, 1), (90, 1)])
async def test_a_far_trip_is_checked_every_third_day(test_session, away, days):
    test_session.add(FeatureFlag(name="spaced_checks", description="", enabled=True))
    trip = await _trip(test_session, DAY.date() + timedelta(days=away))
    # The last good check was on the newest of its days.
    await _checked(test_session, trip, RUN if away in (99, 90) else RUN - timedelta(days=3 - days))
    assert await _next(test_session, trip, RUN + timedelta(hours=1)) == RUN + timedelta(days=days)


async def test_a_far_trip_that_failed_does_not_wait_three_days(test_session):
    test_session.add(FeatureFlag(name="spaced_checks", description="", enabled=True))
    trip = await _trip(test_session, DAY.date() + timedelta(days=99))
    await _checked(test_session, trip, RUN, failed=True)
    assert await _next(test_session, trip, DAY.replace(hour=23, minute=30)) == RUN + timedelta(days=1)


@pytest.mark.parametrize("status", [TripStatus.PAUSED, TripStatus.EXPIRED])
async def test_a_trip_nobody_checks_has_no_next_check(test_session, status):
    trip = await _trip(test_session, date(2027, 2, 20))
    trip.status = status
    await test_session.commit()
    assert await _next(test_session, trip, RUN) is None


async def test_nothing_is_checked_after_the_last_day(test_session):
    trip = await _trip(test_session, DAY.date() - timedelta(days=7))  # Back on DAY.
    await _checked(test_session, trip, RUN)
    assert await _next(test_session, trip, RUN - timedelta(hours=1)) == RUN
    assert await _next(test_session, trip, RUN + timedelta(hours=1)) is None


@pytest.mark.parametrize(
    ("renews", "unpaid", "left", "free", "found"),
    [
        (True, False, 1, False, True),
        (False, False, 1, False, False),
        (False, False, 72, False, True),
        (True, True, 1, False, False),
        (False, False, 1, True, True),  # An account that never has to pay stays open.
    ],
)
async def test_a_plan_that_ends_first_means_no_check(test_session, renews, unpaid, left, free, found):
    now = datetime.now(UTC)
    trip = await _trip(test_session, now.date() + timedelta(days=40))
    (await test_session.get(User, trip.user_id)).free_access = free
    test_session.add(FeatureFlag(name="subscriptions", description="", enabled=True))
    test_session.add(
        Subscription(
            user_id=trip.user_id, store="stripe", product_id="m", is_trial=False, last_event_at=now, will_renew=renews,
            payment_failed_at=now if unpaid else None,
            period_started_at=now - timedelta(days=20), expires_at=now + timedelta(hours=left),
        )
    )  # fmt: skip
    await test_session.commit()
    # Just after the day's last retry, so the next run is at least ten hours away.
    late = now.replace(hour=23, minute=30)
    assert (await _next(test_session, trip, late) is not None) is found


async def test_a_locked_account_and_a_trip_past_the_plan_have_none(test_session):
    now = datetime.now(UTC)
    first = await _trip(test_session, now.date() + timedelta(days=40), trips=2)
    test_session.add(FeatureFlag(name="subscriptions", description="", enabled=True))
    await test_session.commit()
    trips = list((await test_session.execute(select(Trip).order_by(Trip.created_at))).scalars())
    assert await next_checks(test_session, first.user_id, trips, now) == {}
    test_session.add(
        Subscription(
            user_id=first.user_id, store="stripe", product_id="m", is_trial=True, last_event_at=now,
            period_started_at=now, expires_at=now + timedelta(days=14),
        )
    )  # fmt: skip
    await test_session.commit()
    assert list(await next_checks(test_session, first.user_id, trips, now)) == [first.id]
