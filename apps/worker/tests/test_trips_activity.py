from __future__ import annotations

import uuid
from datetime import date
from types import SimpleNamespace

import pytest
from worker.activities import trips as trips_activity


class DummyResult:
    def __init__(self, values: list[uuid.UUID], rowcount: int = 0) -> None:
        self._values = values
        self.rowcount = rowcount

    def scalars(self) -> DummyResult:
        return self

    def all(self) -> list[uuid.UUID]:
        return self._values


class DummySession:
    def __init__(self, values: list[uuid.UUID], rowcount: int = 0) -> None:
        self._values = values
        self._rowcount = rowcount
        self.commits = 0

    async def execute(self, *_args, **_kwargs):
        return DummyResult(self._values, self._rowcount)

    async def get(self, _model, _id):
        return None

    async def commit(self) -> None:
        self.commits += 1


def _user(user_id: uuid.UUID, email: str, *, approved: bool = True) -> SimpleNamespace:
    return SimpleNamespace(id=user_id, email=email, approved=approved)


class DummySessionManager:
    def __init__(self, session: DummySession) -> None:
        self._session = session

    async def __aenter__(self) -> DummySession:
        return self._session

    async def __aexit__(self, *_exc) -> None:
        return None


@pytest.mark.parametrize(
    ("depart", "return_", "today", "expected"),
    [
        # Round trip, return in the past -> expired
        (date(2026, 6, 10), date(2026, 6, 15), date(2026, 6, 17), True),
        # Round trip, return today -> not yet past
        (date(2026, 6, 10), date(2026, 6, 17), date(2026, 6, 17), False),
        # Round trip, return in the future -> active
        (date(2026, 6, 10), date(2026, 6, 30), date(2026, 6, 17), False),
        # One-way (no return), depart in the past -> expired
        (date(2026, 6, 15), None, date(2026, 6, 17), True),
        # One-way, depart in the future -> active
        (date(2026, 6, 20), None, date(2026, 6, 17), False),
    ],
)
def test_is_trip_past(depart, return_, today, expected):
    assert trips_activity.is_trip_past(depart, return_, today) is expected


@pytest.mark.asyncio
async def test_expire_past_trips_returns_rowcount_and_commits(monkeypatch):
    session = DummySession([], rowcount=3)
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", lambda: DummySessionManager(session))

    count = await trips_activity.expire_past_trips()

    assert count == 3
    assert session.commits == 2  # The trips, then the old comparisons.

    async def down(_session):
        raise OSError("db down")

    monkeypatch.setattr(trips_activity, "forget_old", down)
    assert await trips_activity.expire_past_trips() == 3


@pytest.mark.asyncio
async def test_expired_drafts_that_cannot_be_deleted_ask_for_a_look_but_stop_nothing(monkeypatch, caplog):
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", lambda: DummySessionManager(DummySession([], rowcount=3)))

    async def down(_session):
        raise OSError("db down")

    monkeypatch.setattr(trips_activity, "purge_expired", down)
    with caplog.at_level("WARNING"):
        assert await trips_activity.expire_past_trips() == 3
    [line] = [record for record in caplog.records if getattr(record, "event", "") == "trip_draft.purge_failed"]
    assert line.alert == "action"


@pytest.mark.asyncio
async def test_get_active_trips(monkeypatch):
    trip_ids = [uuid.uuid4(), uuid.uuid4()]
    session = DummySession([(trip_id, date(2027, 12, 1)) for trip_id in trip_ids])
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await trips_activity.get_active_trips(str(uuid.uuid4()))

    assert result == [str(trip_id) for trip_id in trip_ids]


@pytest.mark.asyncio
async def test_get_all_user_ids_with_active_trips(monkeypatch):
    user_ids = [uuid.uuid4(), uuid.uuid4(), uuid.uuid4()]
    session = DummySession([_user(user_id, f"user{n}@example.com") for n, user_id in enumerate(user_ids)])
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await trips_activity.get_all_user_ids_with_active_trips()

    assert result == [str(user_id) for user_id in user_ids]


@pytest.mark.asyncio
async def test_get_all_user_ids_skips_users_who_can_no_longer_sign_in(monkeypatch, caplog):
    """Turned off by an admin, removed from the allowlist, or blocked: their trips stop being refreshed."""
    kept, removed, blocked, unapproved = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    rows = [
        _user(kept, "kept@example.com"),
        _user(removed, "removed@example.com"),
        _user(blocked, "blocked@example.com"),
        _user(unapproved, "kept@example.com", approved=False),
    ]
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", lambda: DummySessionManager(DummySession(rows)))
    from app.core.config import settings

    monkeypatch.setattr(settings, "auth_allowed_emails", "kept@example.com,blocked@example.com")
    monkeypatch.setattr(settings, "auth_blocked_emails", "Blocked@example.com")

    with caplog.at_level("INFO", logger=trips_activity.logger.name):
        result = await trips_activity.get_all_user_ids_with_active_trips()

    assert result == [str(kept)]
    [record] = [r for r in caplog.records if getattr(r, "event", "") == "trips.users.not_admitted"]
    assert record.count == 3


# ── Trips with nothing left to track (real SQLite) ───────────────────────

from decimal import Decimal  # noqa: E402

import pytest_asyncio  # noqa: E402
from app.models.trip import Trip  # noqa: E402
from app.models.trip_purchase import TripPurchase  # noqa: E402
from app.models.user import User  # noqa: E402
from sqlalchemy import select  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402
from sqlmodel import SQLModel  # noqa: E402


@pytest_asyncio.fixture
async def db_factory(monkeypatch):
    import app.models  # noqa: F401 - register all tables

    engine = create_async_engine("sqlite+aiosqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.create_all)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", factory)
    yield factory
    await engine.dispose()


async def _seed(factory, trips: list[tuple[bool, bool, tuple[str, ...]]]):
    """One user, one trip per (track_flights, track_hotels, bought kinds)."""
    async with factory() as session:
        user = User(email="sweep@example.com", google_sub=f"sub-{uuid.uuid4()}")
        session.add(user)
        await session.flush()
        ids = []
        for index, (flights, hotels, bought) in enumerate(trips):
            trip = Trip(
                user_id=user.id,
                name=f"Trip {index}",
                origin_airport="SFO",
                destination_code="OGG",
                depart_date=date(2026, 12, 1),
                track_flights=flights,
                track_hotels=hotels,
            )
            session.add(trip)
            await session.flush()
            for kind in bought:
                session.add(
                    TripPurchase(
                        trip_id=trip.id,
                        kind=kind,
                        price=Decimal("500"),
                        purchased_on=date(2026, 6, 1),
                        label=kind,
                    )
                )
            ids.append(str(trip.id))
        await session.commit()
        return str(user.id), ids


@pytest.mark.asyncio
async def test_get_active_trips_skips_trips_with_nothing_left_to_track(db_factory):
    user_id, (both, flights_left, fully_booked, stale_flags_booked, hotel_only_booked) = await _seed(
        db_factory,
        [
            (True, True, ()),
            (True, False, ("hotel",)),
            (False, False, ("flight", "hotel")),
            # Flags left on, but both sides bought: a bought side is untracked.
            (True, True, ("flight", "hotel")),
            (False, True, ("hotel",)),
        ],
    )

    result = await trips_activity.get_active_trips(user_id)

    assert sorted(result) == sorted([both, flights_left])


@pytest.mark.asyncio
async def test_users_with_only_fully_booked_trips_are_not_swept(db_factory):
    await _seed(db_factory, [(False, False, ("flight", "hotel"))])

    assert await trips_activity.get_all_user_ids_with_active_trips() == []


# --- The refresh-all lock -----------------------------------------------------


class _LockRedis:
    """The two Redis calls the lock activities make, over a dict."""

    def __init__(self, store: dict[str, str]) -> None:
        self.store = store

    async def eval(self, _script, _numkeys, key, owner):
        if self.store.get(key) == owner:
            del self.store[key]
            return 1
        return 0

    async def delete(self, key):
        return 1 if self.store.pop(key, None) is not None else 0


@pytest.mark.asyncio
async def test_release_refresh_lock_clears_only_the_run_that_holds_it(monkeypatch):
    from app.core.cache_keys import CacheKeys

    key = CacheKeys.refresh_lock("user-1")
    store = {key: "refresh-manual"}
    monkeypatch.setattr(trips_activity, "redis_client", _LockRedis(store))

    # The daily cron's run for the same user does not hold the lock.
    assert await trips_activity.release_refresh_lock("user-1", "scheduled-refresh-user-1-run") is False
    assert store == {key: "refresh-manual"}

    assert await trips_activity.release_refresh_lock("user-1", "refresh-manual") is True
    assert store == {}


@pytest.mark.asyncio
async def test_clear_refresh_lock_still_serves_runs_started_before_the_change(monkeypatch):
    from app.core.cache_keys import CacheKeys

    store = {CacheKeys.refresh_lock("user-1"): "refresh-old"}
    monkeypatch.setattr(trips_activity, "redis_client", _LockRedis(store))

    assert await trips_activity.clear_refresh_lock("user-1") is True
    assert await trips_activity.clear_refresh_lock("user-1") is False


# ── Plans ─────────────────────────────────────────────────────────────────


@pytest_asyncio.fixture
async def one_of_each(db_factory):
    """A lapsed account, one from before subscriptions and a subscriber, each with one trip."""
    from datetime import UTC, datetime, timedelta

    from app.models.feature_flag import FeatureFlag
    from app.models.subscription import Subscription

    now = datetime.now(UTC)
    trips = {}
    async with db_factory() as session:
        session.add(FeatureFlag(name="subscriptions", description="", enabled=True))
        for name in ("lapsed", "free", "paying"):
            user = User(email=f"{name}@example.com", google_sub=name, free_access=name == "free")
            session.add(user)
            await session.flush()
            trip = Trip(
                user_id=user.id, name="Trip", origin_airport="SFO", destination_code="OGG", depart_date=date(2027, 12, 1)
            )
            session.add(trip)
            await session.flush()
            trips[name] = (str(user.id), str(trip.id))
            if name != "free":
                left = timedelta(days=25 if name == "paying" else -10)
                session.add(
                    Subscription(
                        user_id=user.id,
                        store="stripe",
                        product_id="monthly",
                        is_trial=False,
                        period_started_at=now + left - timedelta(days=30),
                        expires_at=now + left,
                        last_event_at=now,
                    )
                )
        await session.commit()
    return trips


@pytest.mark.asyncio
async def test_a_lapsed_account_is_not_checked_and_paying_ones_go_first(one_of_each):
    users = await trips_activity.get_all_user_ids_with_active_trips()
    assert users == [one_of_each["paying"][0], one_of_each["free"][0]]


@pytest.mark.asyncio
async def test_a_lapsed_accounts_trips_are_not_waited_for_or_retried(one_of_each, db_factory):
    from app.services.checks_due import tracked_trips

    async with db_factory() as session:
        waited_for = {str(need.trip_id) for need in await tracked_trips(session)}
    assert waited_for == {one_of_each["paying"][1], one_of_each["free"][1]}


@pytest.mark.asyncio
async def test_trips_past_the_plan_are_not_checked(one_of_each, db_factory, monkeypatch):
    from datetime import UTC, datetime, timedelta

    from app.services.checks_due import tracked_trips
    from worker.activities import price_check

    monkeypatch.setattr(trips_activity, "check_to_come", lambda now: False)
    monkeypatch.setattr(price_check, "AsyncSessionLocal", db_factory)
    user_id, first = one_of_each["free"]
    async with db_factory() as session:
        for number in range(3):
            session.add(
                Trip(
                    user_id=uuid.UUID(user_id),
                    name=f"More {number}",
                    origin_airport="SFO",
                    destination_code="OGG",
                    depart_date=date(2027, 12, 1),
                    created_at=datetime.now(UTC) + timedelta(days=1 + number),
                )
            )
        await session.commit()
        last = str((await session.execute(select(Trip.id).where(Trip.name == "More 2"))).scalar_one())
        waited_for = {str(need.trip_id) for need in await tracked_trips(session)}
    assert first in waited_for and last not in waited_for and len(waited_for) == 4
    assert last not in await trips_activity.get_trips_to_retry()
    admission = await price_check.admit_price_check_activity(await price_check.load_trip_details(last))
    assert admission == {"admitted": False, "reason": "not_covered"}


@pytest.mark.asyncio
async def test_the_check_carries_the_owners_allowance_and_stops_when_it_ended(one_of_each, db_factory, monkeypatch):
    from worker.activities import fare_history, price_check

    monkeypatch.setattr(price_check, "AsyncSessionLocal", db_factory)
    paying = await price_check.load_trip_details(one_of_each["paying"][1])
    subject = await price_check._owner_subject(paying)
    assert subject.daily_check
    assert subject.allowance is not None
    assert subject.allowance.checks_micros > 0
    sweep = await fare_history._sweep_subject(paying)
    # A full check a day is kept from a sweep, though this trip needs less: a hotel may be added to it.
    assert not sweep.daily_check and sweep.allowance is not None
    assert sweep.allowance.checks_micros == subject.allowance.kept_from_sweeps_micros > subject.allowance.checks_micros

    lapsed = await price_check.load_trip_details(one_of_each["lapsed"][1])
    assert await price_check.admit_price_check_activity(lapsed) == {"admitted": False, "reason": "not_covered"}


@pytest.mark.asyncio
async def test_spaced_trips_are_checked_and_retried_only_on_their_days(one_of_each, db_factory, monkeypatch):
    from datetime import UTC, datetime, timedelta

    from app.models.feature_flag import FeatureFlag
    from app.models.price_snapshot import PriceSnapshot
    from app.models.trip_leg import TripLeg, TripTicket
    from app.services.checks_due import searches_due, tracked_trips

    monkeypatch.setattr(trips_activity, "check_to_come", lambda now: False)
    user_id, trip_id = one_of_each["paying"]
    tid = uuid.UUID(trip_id)
    now = datetime.now(UTC)
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    yesterday = midnight - timedelta(hours=11)
    last_month = now - timedelta(days=30)
    async with db_factory() as session:
        session.add(PriceSnapshot(trip_id=tid, flight_price=300, created_at=yesterday))
        ticket = TripTicket(trip_id=tid, position=0, kind="one_way")
        session.add(ticket)
        await session.flush()
        leg = {"origin": "SFO", "destination": "OGG", "depart_date": date(2027, 12, 1)}
        session.add(TripLeg(trip_id=tid, ticket_id=ticket.id, position=0, **leg))
        await session.commit()

    async def due(days: int, *, edited=last_month, picked=None, errors=None) -> bool:
        """Whether the daily run, a retry and the searches still needed take the trip in. They always agree."""
        async with db_factory() as session:
            trip = await session.get(Trip, tid)
            trip.depart_date, trip.updated_at = now.date() + timedelta(days=days), edited
            (await session.execute(select(TripLeg))).scalar_one().picked_at = picked
            (await session.execute(select(PriceSnapshot))).scalar_one().raw_data = {"errors": errors} if errors else {}
            await session.commit()
            needs = [need for need in await tracked_trips(session) if need.trip_id == tid]
            # Before the day's run, when every trip it will check counts.
            needed = await searches_due(session, needs, midnight + timedelta(seconds=1))
        found = {
            trip_id in await trips_activity.get_active_trips(user_id, True),
            trip_id in await trips_activity.get_trips_to_retry(),
            needed > 0,
        }
        assert trip_id in await trips_activity.get_active_trips(user_id)  # Someone refreshing gets every trip.
        assert len(found) == 1, (days, found)
        return found.pop()

    assert await due(91)  # The flag is off.
    async with db_factory() as session:
        session.add(FeatureFlag(name="spaced_checks", description="", enabled=True))
        await session.commit()
    assert [days for days in range(97, 87, -1) if await due(days)] == [96, 93, 90, 89, 88]
    # Between its days, a trip still waiting for a good check is taken in.
    an_hour_later = yesterday + timedelta(hours=1)
    assert await due(91, edited=an_hour_later)  # Edited or resumed.
    assert await due(91, picked=an_hour_later)
    assert await due(91, errors={"flights": "down"})
    assert not await due(91, picked=yesterday - timedelta(hours=1))
