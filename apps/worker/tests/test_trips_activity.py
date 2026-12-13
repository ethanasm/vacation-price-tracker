from __future__ import annotations

import uuid
from datetime import date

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

    async def commit(self) -> None:
        self.commits += 1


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
    assert session.commits == 1


@pytest.mark.asyncio
async def test_get_active_trips(monkeypatch):
    trip_ids = [uuid.uuid4(), uuid.uuid4()]
    session = DummySession(trip_ids)
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await trips_activity.get_active_trips(str(uuid.uuid4()))

    assert result == [str(trip_id) for trip_id in trip_ids]


@pytest.mark.asyncio
async def test_get_all_user_ids_with_active_trips(monkeypatch):
    user_ids = [uuid.uuid4(), uuid.uuid4(), uuid.uuid4()]
    session = DummySession([(user_id, f"user{n}@example.com", True) for n, user_id in enumerate(user_ids)])
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await trips_activity.get_all_user_ids_with_active_trips()

    assert result == [str(user_id) for user_id in user_ids]


@pytest.mark.asyncio
async def test_get_all_user_ids_skips_users_who_can_no_longer_sign_in(monkeypatch, caplog):
    """Turned off by an admin, removed from the allowlist, or blocked: their trips stop being refreshed."""
    kept, removed, blocked, unapproved = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    rows = [
        (kept, "kept@example.com", True),
        (removed, "removed@example.com", True),
        (blocked, "blocked@example.com", True),
        (unapproved, "kept@example.com", False),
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


@pytest.mark.asyncio
async def test_get_all_user_ids_tags_langfuse_trace(monkeypatch):
    user_ids = [uuid.uuid4()]
    session = DummySession([(user_id, "someone@example.com", True) for user_id in user_ids])
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", lambda: DummySessionManager(session))

    trace_updates: list[dict] = []
    observation_updates: list[dict] = []
    monkeypatch.setattr(
        trips_activity.langfuse_context,
        "update_current_trace",
        lambda **kwargs: trace_updates.append(kwargs),
    )
    monkeypatch.setattr(
        trips_activity.langfuse_context,
        "update_current_observation",
        lambda **kwargs: observation_updates.append(kwargs),
    )

    await trips_activity.get_all_user_ids_with_active_trips()

    assert trace_updates, "expected update_current_trace to be called"
    assert trace_updates[0]["name"] == "scheduled_refresh_all_users"
    assert "worker" in trace_updates[0]["tags"]
    assert "scheduled_refresh" in trace_updates[0]["tags"]
    assert observation_updates, "expected update_current_observation to be called"
    assert observation_updates[-1]["output"] == {"user_count": 1}


# ── Trips with nothing left to track (real SQLite) ───────────────────────

from decimal import Decimal  # noqa: E402

import pytest_asyncio  # noqa: E402
from app.models.trip import Trip  # noqa: E402
from app.models.trip_purchase import TripPurchase  # noqa: E402
from app.models.user import User  # noqa: E402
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
