from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
import pytest_asyncio
from app.core.constants import NotificationStatus, ThresholdType
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.device_token import DeviceToken
from app.models.feature_flag import FeatureFlag
from app.models.notification_outbox import NotificationOutbox
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_prefs import TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.models.user import User
from app.services.excluded_offers import Exclusions, PickedHotel
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool
from sqlmodel import SQLModel, select
from worker.activities import notifications as wn

BASE_TIME = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)


async def _set_email_flag(factory, enabled: bool) -> None:
    async with factory() as session:
        await set_feature_flag(session, FeatureFlags.EMAIL_NOTIFICATIONS, enabled)


@pytest_asyncio.fixture
async def session_factory(monkeypatch):
    import app.models  # noqa: F401 - register all tables

    engine = create_async_engine(
        "sqlite+aiosqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.create_all)

    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(wn, "AsyncSessionLocal", factory)
    monkeypatch.setattr(wn.settings, "frontend_url", "https://app.test")
    monkeypatch.setattr(wn.settings, "backend_url", "https://api.test")
    monkeypatch.setattr(wn.settings, "email_physical_address", "1 Test St")

    # The email-notifications feature flag gates the activities; default it on.
    async with factory() as session:
        session.add(
            FeatureFlag(
                name=FeatureFlags.EMAIL_NOTIFICATIONS,
                description="Send daily price-drop email digests to users.",
                enabled=True,
            )
        )
        await session.commit()

    yield factory
    await engine.dispose()


async def _seed_trip(factory, *, email_enabled=True, threshold=Decimal("2000"), **rule_kwargs):
    user = User(email="traveler@example.com", google_sub=f"sub-{uuid.uuid4()}")
    async with factory() as session:
        session.add(user)
        await session.flush()
        trip = Trip(
            user_id=user.id,
            name="Maui Getaway",
            origin_airport="SFO",
            destination_code="OGG",
            depart_date=datetime(2026, 12, 1).date(),
        )
        session.add(trip)
        await session.flush()
        rule = NotificationRule(
            trip_id=trip.id,
            threshold_type=ThresholdType.TRIP_TOTAL,
            threshold_value=threshold,
            email_enabled=email_enabled,
            **rule_kwargs,
        )
        session.add(rule)
        await session.commit()
        return user.id, trip.id


async def _add_snapshot(factory, trip_id, *, total, created_at, flight=None, hotel=None, provider=None, raw_data=None):
    async with factory() as session:
        snap = PriceSnapshot(
            trip_id=trip_id,
            total_price=Decimal(str(total)) if total is not None else None,
            flight_price=Decimal(str(flight)) if flight is not None else None,
            hotel_price=Decimal(str(hotel)) if hotel is not None else None,
            created_at=created_at,
            provider=provider,
            raw_data=raw_data,
        )
        session.add(snap)
        await session.commit()
        return snap.id


async def _outbox_rows(factory, trip_id=None):
    async with factory() as session:
        stmt = select(NotificationOutbox)
        if trip_id is not None:
            stmt = stmt.where(NotificationOutbox.trip_id == trip_id)
        return (await session.execute(stmt)).scalars().all()


# --------------------------------------------------------------------------- #
# evaluate_notifications_activity
# --------------------------------------------------------------------------- #


@pytest.mark.asyncio
async def test_evaluate_enqueues_when_threshold_crossed(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    await _add_snapshot(session_factory, trip_id, total=2500, created_at=BASE_TIME)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1900, created_at=BASE_TIME + timedelta(hours=1))

    enqueued = await wn.evaluate_notifications_activity(str(snap_id))

    assert enqueued is True
    rows = await _outbox_rows(session_factory, trip_id)
    assert len(rows) == 1
    assert rows[0].new_price == Decimal("1900.00")
    assert rows[0].old_price == Decimal("2500.00")
    assert rows[0].status == NotificationStatus.PENDING


@pytest.mark.asyncio
async def test_evaluate_enqueues_with_no_previous_snapshot(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    snap_id = await _add_snapshot(session_factory, trip_id, total=1500, created_at=BASE_TIME)

    enqueued = await wn.evaluate_notifications_activity(str(snap_id))

    assert enqueued is True
    rows = await _outbox_rows(session_factory, trip_id)
    assert len(rows) == 1
    assert rows[0].old_price is None


@pytest.mark.asyncio
async def test_evaluate_no_alert_above_threshold(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    snap_id = await _add_snapshot(session_factory, trip_id, total=2500, created_at=BASE_TIME)

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_evaluate_dedup_suppresses_repeat(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    s1 = await _add_snapshot(session_factory, trip_id, total=1900, created_at=BASE_TIME)
    await wn.evaluate_notifications_activity(str(s1))

    # Same price again on a new snapshot → not lower than last_notified_price.
    s2 = await _add_snapshot(session_factory, trip_id, total=1900, created_at=BASE_TIME + timedelta(hours=2))
    assert await wn.evaluate_notifications_activity(str(s2)) is False
    assert len(await _outbox_rows(session_factory, trip_id)) == 1


@pytest.mark.asyncio
async def test_evaluate_rearm_after_price_rises_above_threshold(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    s1 = await _add_snapshot(session_factory, trip_id, total=1900, created_at=BASE_TIME)
    await wn.evaluate_notifications_activity(str(s1))

    # Price climbs above threshold → re-arm (clears last_notified_price).
    s2 = await _add_snapshot(session_factory, trip_id, total=2200, created_at=BASE_TIME + timedelta(hours=1))
    assert await wn.evaluate_notifications_activity(str(s2)) is False

    # A later drop alerts again, even though it's not below the prior alert price.
    s3 = await _add_snapshot(session_factory, trip_id, total=1950, created_at=BASE_TIME + timedelta(hours=2))
    assert await wn.evaluate_notifications_activity(str(s3)) is True
    assert len(await _outbox_rows(session_factory, trip_id)) == 2


@pytest.mark.asyncio
async def test_evaluate_notify_without_threshold_on_drop(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(session_factory, trip_id, total=3000, created_at=BASE_TIME)
    snap_id = await _add_snapshot(session_factory, trip_id, total=2800, created_at=BASE_TIME + timedelta(hours=1))

    # Above the $100 threshold, but dropped vs previous → notify_without_threshold fires.
    assert await wn.evaluate_notifications_activity(str(snap_id)) is True
    assert len(await _outbox_rows(session_factory, trip_id)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(("threshold", "any_drop"), [("0", False), ("0", True), ("3000", True)])
async def test_an_any_drop_alert_names_no_target(session_factory, threshold, any_drop):
    # A price of 0 is an alert with none set, so it fires on any drop too.
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal(threshold), notify_without_threshold=any_drop)
    await _add_snapshot(session_factory, trip_id, total=3000, created_at=BASE_TIME)
    snap_id = await _add_snapshot(session_factory, trip_id, total=2800, created_at=BASE_TIME + timedelta(hours=1))

    assert await wn.evaluate_notifications_activity(str(snap_id)) is True
    rows = await _outbox_rows(session_factory, trip_id)
    assert [row.threshold_value for row in rows] == [None]


@pytest.mark.asyncio
async def test_notify_without_threshold_alerts_on_every_drop(session_factory):
    # Regression: the re-arm logic must not swallow consecutive drops for
    # "notify on any drop" rules (threshold is just a low floor).
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(session_factory, trip_id, total=3000, created_at=BASE_TIME)
    s2 = await _add_snapshot(session_factory, trip_id, total=2800, created_at=BASE_TIME + timedelta(hours=1))
    s3 = await _add_snapshot(session_factory, trip_id, total=2600, created_at=BASE_TIME + timedelta(hours=2))

    assert await wn.evaluate_notifications_activity(str(s2)) is True
    assert await wn.evaluate_notifications_activity(str(s3)) is True
    assert len(await _outbox_rows(session_factory, trip_id)) == 2


@pytest.mark.asyncio
async def test_notify_without_threshold_skips_when_not_dropped(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(session_factory, trip_id, total=2600, created_at=BASE_TIME)
    # Price rises → no drop → no alert.
    s2 = await _add_snapshot(session_factory, trip_id, total=2700, created_at=BASE_TIME + timedelta(hours=1))
    assert await wn.evaluate_notifications_activity(str(s2)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_evaluate_idempotent_on_snapshot(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    snap_id = await _add_snapshot(session_factory, trip_id, total=1900, created_at=BASE_TIME)

    assert await wn.evaluate_notifications_activity(str(snap_id)) is True
    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert len(await _outbox_rows(session_factory, trip_id)) == 1


@pytest.mark.asyncio
async def test_evaluate_skips_when_email_disabled_on_rule(session_factory):
    _, trip_id = await _seed_trip(session_factory, email_enabled=False)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1000, created_at=BASE_TIME)
    assert await wn.evaluate_notifications_activity(str(snap_id)) is False


@pytest.mark.asyncio
async def test_evaluate_feature_flag_off(session_factory):
    await _set_email_flag(session_factory, False)
    _, trip_id = await _seed_trip(session_factory)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1000, created_at=BASE_TIME)
    assert await wn.evaluate_notifications_activity(str(snap_id)) is False


@pytest.mark.asyncio
async def test_evaluate_missing_snapshot(session_factory):
    assert await wn.evaluate_notifications_activity(str(uuid.uuid4())) is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("threshold_type", "kwargs"),
    [
        (ThresholdType.FLIGHT_TOTAL, {"flight": 400, "total": 2000}),
        (ThresholdType.HOTEL_TOTAL, {"hotel": 300, "total": 2000}),
    ],
)
async def test_evaluate_uses_threshold_type_price(session_factory, threshold_type, kwargs):
    user = User(email="t2@example.com", google_sub=f"sub-{uuid.uuid4()}")
    async with session_factory() as session:
        session.add(user)
        await session.flush()
        trip = Trip(
            user_id=user.id,
            name="Trip",
            origin_airport="SFO",
            destination_code="OGG",
            depart_date=datetime(2026, 12, 1).date(),
        )
        session.add(trip)
        await session.flush()
        session.add(
            NotificationRule(
                trip_id=trip.id,
                threshold_type=threshold_type,
                threshold_value=Decimal("500"),
            )
        )
        await session.commit()
        trip_id = trip.id

    snap_id = await _add_snapshot(session_factory, trip_id, created_at=BASE_TIME, **kwargs)

    # Flight/hotel component is below the $500 threshold even though the trip total is high.
    assert await wn.evaluate_notifications_activity(str(snap_id)) is True
    rows = await _outbox_rows(session_factory, trip_id)
    assert rows[0].threshold_type == threshold_type


@pytest.mark.asyncio
async def test_evaluate_no_price_in_snapshot(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    snap_id = await _add_snapshot(session_factory, trip_id, total=None, created_at=BASE_TIME)
    assert await wn.evaluate_notifications_activity(str(snap_id)) is False


# --------------------------------------------------------------------------- #
# get_pending_digest_user_ids + send_user_digest_activity
# --------------------------------------------------------------------------- #


class _FakeResend:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def send(self, **kwargs):
        self.calls.append(kwargs)
        return {"id": "email-1"}


class _BoomResend:
    async def send(self, **_kwargs):
        from app.clients.email import EmailSendError

        raise EmailSendError("resend down")


@pytest.mark.asyncio
async def test_get_pending_digest_user_ids(session_factory):
    user_id, trip_id = await _seed_trip(session_factory)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1900, created_at=BASE_TIME)
    await wn.evaluate_notifications_activity(str(snap_id))

    ids = await wn.get_pending_digest_user_ids()
    assert ids == [str(user_id)]


@pytest.mark.asyncio
async def test_get_pending_digest_user_ids_flag_off(session_factory):
    await _set_email_flag(session_factory, False)
    assert await wn.get_pending_digest_user_ids() == []


@pytest.mark.asyncio
async def test_send_user_digest_sends_and_marks_sent(session_factory, monkeypatch):
    fake = _FakeResend()
    monkeypatch.setattr(wn, "ResendClient", lambda: fake)

    user_id, trip_id = await _seed_trip(session_factory)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1900, created_at=BASE_TIME)
    await wn.evaluate_notifications_activity(str(snap_id))

    result = await wn.send_user_digest_activity(str(user_id))

    assert result == {"sent": True, "count": 1}
    assert len(fake.calls) == 1
    call = fake.calls[0]
    assert call["to"] == "traveler@example.com"
    assert "List-Unsubscribe" in call["headers"]
    assert call["idempotency_key"]
    rows = await _outbox_rows(session_factory, trip_id)
    assert rows[0].status == NotificationStatus.SENT
    assert rows[0].sent_at is not None


@pytest.mark.asyncio
async def test_send_user_digest_dedups_rows_per_trip(session_factory, monkeypatch):
    fake = _FakeResend()
    monkeypatch.setattr(wn, "ResendClient", lambda: fake)

    # Two drops on the same trip in one day → two outbox rows, one digest line.
    user_id, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(session_factory, trip_id, total=3000, created_at=BASE_TIME)
    s2 = await _add_snapshot(session_factory, trip_id, total=2800, created_at=BASE_TIME + timedelta(hours=1))
    s3 = await _add_snapshot(session_factory, trip_id, total=2600, created_at=BASE_TIME + timedelta(hours=2))
    await wn.evaluate_notifications_activity(str(s2))
    await wn.evaluate_notifications_activity(str(s3))
    assert len(await _outbox_rows(session_factory, trip_id)) == 2

    result = await wn.send_user_digest_activity(str(user_id))

    assert result == {"sent": True, "count": 1}  # one trip, not two rows
    html = fake.calls[0]["html"]
    assert html.count("Maui Getaway") == 1  # collapsed to a single line
    # Both rows are still drained.
    rows = await _outbox_rows(session_factory, trip_id)
    assert all(r.status == NotificationStatus.SENT for r in rows)


@pytest.mark.asyncio
async def test_send_user_digest_no_pending(session_factory):
    user_id, _ = await _seed_trip(session_factory)
    assert await wn.send_user_digest_activity(str(user_id)) == {"sent": False, "count": 0}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change", [{"email_notifications_enabled": False}, {"email": "examples@review.invalid"}], ids=["off", "app-review"]
)
async def test_send_user_digest_unreachable_drains_rows(session_factory, monkeypatch, change):
    fake = _FakeResend()
    monkeypatch.setattr(wn, "ResendClient", lambda: fake)

    user_id, trip_id = await _seed_trip(session_factory)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1900, created_at=BASE_TIME)
    await wn.evaluate_notifications_activity(str(snap_id))

    # Unsubscribed, or an account with no mailbox.
    async with session_factory() as session:
        user = await session.get(User, user_id)
        for name, value in change.items():
            setattr(user, name, value)
        session.add(user)
        await session.commit()

    result = await wn.send_user_digest_activity(str(user_id))

    assert result == {"sent": False, "count": 0}
    assert fake.calls == []  # nothing sent
    rows = await _outbox_rows(session_factory, trip_id)
    assert rows[0].status == NotificationStatus.SENT  # drained, not left pending


@pytest.mark.asyncio
async def test_send_user_digest_records_failure(session_factory, monkeypatch):
    monkeypatch.setattr(wn, "ResendClient", lambda: _BoomResend())

    user_id, trip_id = await _seed_trip(session_factory)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1900, created_at=BASE_TIME)
    await wn.evaluate_notifications_activity(str(snap_id))

    result = await wn.send_user_digest_activity(str(user_id))

    assert result == {"sent": False, "count": 0}
    rows = await _outbox_rows(session_factory, trip_id)
    assert rows[0].status == NotificationStatus.PENDING  # left for retry
    assert rows[0].attempts == 1
    assert "resend down" in (rows[0].error or "")


@pytest.mark.asyncio
async def test_send_user_digest_flag_off(session_factory):
    await _set_email_flag(session_factory, False)
    assert await wn.send_user_digest_activity(str(uuid.uuid4())) == {"sent": False, "count": 0}


# ── Hotel price basis and partial totals ─────────────────────────────────


@pytest.mark.asyncio
async def test_flight_only_total_is_not_a_drop(session_factory):
    """Every hotel detail call failed, so the total is the flight alone.

    The trip tracks hotels too, so that number is not a trip total, and a
    "notify on any drop" rule must not report the missing hotel as a drop.
    """
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(session_factory, trip_id, total=505, flight=317, hotel=188, created_at=BASE_TIME)
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=317,
        flight=317,
        hotel=None,
        created_at=BASE_TIME + timedelta(hours=1),
    )

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_flight_only_total_under_threshold_is_not_an_alert(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("400"))
    snap_id = await _add_snapshot(session_factory, trip_id, total=317, flight=317, hotel=None, created_at=BASE_TIME)

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_drop_is_judged_against_the_previous_stay_total(session_factory):
    """The previous snapshot's stored total ($359) counted one night of one room.

    Read as a stay ($432.39 hotel, $749.39 total), today's $700 is a real drop.
    """
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    nightly_basis = {
        "hotels": {
            "data": [
                {"id": "kama", "price": 432.39, "total_price": 432.39, "provider": "skiplagged"},
                {"id": "pod", "price": 41.74, "rooms": [], "provider": "skiplagged"},
            ]
        }
    }
    await _add_snapshot(
        session_factory,
        trip_id,
        total=359,
        flight=317,
        hotel=42,
        created_at=BASE_TIME,
        raw_data=nightly_basis,
    )
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=700,
        flight=317,
        hotel=383,
        created_at=BASE_TIME + timedelta(hours=1),
    )

    assert await wn.evaluate_notifications_activity(str(snap_id)) is True


# ── Provider-aware drop comparison ───────────────────────────────────────


@pytest.mark.asyncio
async def test_drop_across_a_provider_change_is_not_an_alert(session_factory):
    """The price fell, but so did the question it answers.

    Skiplagged, Kiwi and fast-flights see different inventory, so a cheaper
    number from a different source measures the switch, not the market — and
    this rule emails the user on any drop.
    """
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(session_factory, trip_id, total=3000, created_at=BASE_TIME, provider="skiplagged")
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=1200,
        created_at=BASE_TIME + timedelta(hours=1),
        provider="kiwi",
    )

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_drop_within_one_provider_still_alerts(session_factory):
    """The suppression must be narrow — same source, real movement, real alert."""
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(session_factory, trip_id, total=3000, created_at=BASE_TIME, provider="kiwi")
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=2800,
        created_at=BASE_TIME + timedelta(hours=1),
        provider="kiwi",
    )

    assert await wn.evaluate_notifications_activity(str(snap_id)) is True
    assert len(await _outbox_rows(session_factory, trip_id)) == 1


@pytest.mark.asyncio
async def test_an_unknown_provider_does_not_silence_alerts(session_factory):
    """Rows predating the provider column must not suppress everything.

    Only a *known* mismatch suppresses; one unknown side falls back to
    comparing, which is what happened before this check existed.
    """
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(session_factory, trip_id, total=3000, created_at=BASE_TIME, provider=None)
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=2800,
        created_at=BASE_TIME + timedelta(hours=1),
        provider="kiwi",
    )

    assert await wn.evaluate_notifications_activity(str(snap_id)) is True


@pytest.mark.asyncio
async def test_a_threshold_rule_still_fires_across_a_provider_change(session_factory):
    """Threshold mode is an absolute rule the user set, not a comparison.

    "Alert me below $500" means below $500 whoever answered, so a provider
    change must not suppress it — only the drop-vs-previous path is affected.
    """
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("500"), notify_without_threshold=False)
    await _add_snapshot(session_factory, trip_id, total=3000, created_at=BASE_TIME, provider="skiplagged")
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=400,
        created_at=BASE_TIME + timedelta(hours=1),
        provider="kiwi",
    )

    assert await wn.evaluate_notifications_activity(str(snap_id)) is True


# ── Offers removed from tracking ─────────────────────────────────────────


def _flight(price, number):
    departure = "2026-12-01T07:00:00"
    return {
        "provider": "kiwi",
        "id": f"kiwi-{number}",
        "price": price,
        "outbound": {
            "from": "SFO",
            "to": "OGG",
            "departureTime": departure,
            "segments": [{"carrier": "UA", "flightNumber": number, "departureTime": departure}],
        },
    }


RITZ = {"id": "ritz", "name": "Ritz", "price": 200, "total_price": 200, "rooms": [], "provider": "skiplagged"}


def _flights_raw(*flights):
    """Offers for a trip that also tracks hotels, so a flight-only total is partial."""
    return {"flights": {"data": list(flights)}, "hotels": {"data": [RITZ]}}


async def _remove_flight(factory, trip_id, offer_key):
    async with factory() as session:
        session.add(TripExcludedOffer(trip_id=trip_id, kind="flight", offer_key=offer_key, label=offer_key))
        await session.commit()


@pytest.mark.asyncio
async def test_alert_ignores_excluded_cheapest_flight(session_factory):
    """The drop exists only because of a flight the user removed from tracking."""
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(
        session_factory,
        trip_id,
        total=600,
        flight=400,
        hotel=200,
        created_at=BASE_TIME,
        raw_data=_flights_raw(_flight(400, "UA672")),
    )
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=500,
        flight=300,
        hotel=200,
        created_at=BASE_TIME + timedelta(hours=1),
        raw_data=_flights_raw(_flight(300, "UA670"), _flight(400, "UA672")),
    )
    await _remove_flight(session_factory, trip_id, "f1:2026-12-01:UA670")

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_alert_uses_exclusions_for_the_previous_snapshot_too(session_factory):
    """A removed fare in the previous snapshot is not the price to beat."""
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("100"), notify_without_threshold=True)
    await _add_snapshot(
        session_factory,
        trip_id,
        total=500,
        flight=300,
        hotel=200,
        created_at=BASE_TIME,
        raw_data=_flights_raw(_flight(300, "UA670"), _flight(500, "UA672")),
    )
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=600,
        flight=400,
        hotel=200,
        created_at=BASE_TIME + timedelta(hours=1),
        raw_data=_flights_raw(_flight(400, "UA674"), _flight(500, "UA672")),
    )
    await _remove_flight(session_factory, trip_id, "f1:2026-12-01:UA670")

    # 600 vs the previous 700 (UA670 removed) is a real drop.
    assert await wn.evaluate_notifications_activity(str(snap_id)) is True
    [row] = await _outbox_rows(session_factory, trip_id)
    assert row.old_price == Decimal("700")
    assert row.new_price == Decimal("600")


@pytest.mark.asyncio
async def test_alert_partial_when_all_flights_excluded(session_factory):
    """With every flight removed only the hotel is priced: not a trip total."""
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("1000"), notify_without_threshold=True)
    raw = _flights_raw(_flight(300, "UA670"))
    await _add_snapshot(session_factory, trip_id, total=900, flight=400, hotel=500, created_at=BASE_TIME)
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=500,
        flight=300,
        hotel=200,
        created_at=BASE_TIME + timedelta(hours=1),
        raw_data=raw,
    )
    await _remove_flight(session_factory, trip_id, "f1:2026-12-01:UA670")

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


# ── Alerts judged against what's left to buy ─────────────────────────────

CONVERTED_NOTE = "Watching hotels under $1,400: your $2,000 trip budget minus the $600 you paid for flights."


async def _buy(factory, trip_id, kind, price):
    """Mark a side bought the way the API does: a purchase row, tracking off."""
    async with factory() as session:
        session.add(
            TripPurchase(
                trip_id=trip_id,
                kind=kind,
                price=Decimal(str(price)),
                purchased_on=date(2026, 6, 1),
                label=f"{kind} pick",
            )
        )
        trip = await session.get(Trip, trip_id)
        setattr(trip, "track_flights" if kind == "flight" else "track_hotels", False)
        rule = (await session.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))).scalar_one()
        rule.last_notified_price = None
        rule.last_notified_at = None
        await session.commit()


async def _undo(factory, trip_id, kind):
    """Undo a purchase the way the API does: delete it, track again, clear the marker."""
    async with factory() as session:
        row = (
            await session.execute(
                select(TripPurchase).where(TripPurchase.trip_id == trip_id, TripPurchase.kind == kind)
            )
        ).scalar_one()
        await session.delete(row)
        trip = await session.get(Trip, trip_id)
        setattr(trip, "track_flights" if kind == "flight" else "track_hotels", True)
        rule = (await session.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))).scalar_one()
        rule.last_notified_price = None
        rule.last_notified_at = None
        await session.commit()


async def _rule(factory, trip_id):
    async with factory() as session:
        return (await session.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))).scalar_one()


@pytest.mark.asyncio
@pytest.mark.parametrize("hotel", [1400, 1300])
async def test_converted_alert_fires_at_or_under_budget_minus_paid(session_factory, hotel):
    """$2,000 trip budget, $600 paid for flights: hotels at or under $1,400 alert."""
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    await _buy(session_factory, trip_id, "flight", 600)
    snap_id = await _add_snapshot(
        session_factory, trip_id, total=500 + hotel, flight=500, hotel=hotel, created_at=BASE_TIME
    )

    assert await wn.evaluate_notifications_activity(str(snap_id)) is True
    [row] = await _outbox_rows(session_factory, trip_id)
    assert row.threshold_type == ThresholdType.HOTEL_TOTAL
    assert row.threshold_value == Decimal("1400")
    assert row.new_price == Decimal(hotel)
    assert row.threshold_note == CONVERTED_NOTE
    assert (await _rule(session_factory, trip_id)).last_notified_price == Decimal(hotel)


@pytest.mark.asyncio
async def test_converted_alert_silent_above_budget_minus_paid(session_factory):
    """$1,450 is under the $2,000 budget but over the $1,400 left after flights."""
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    await _buy(session_factory, trip_id, "flight", 600)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1950, flight=500, hotel=1450, created_at=BASE_TIME)

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_converted_alert_rearms_against_budget_minus_paid(session_factory):
    """Above $1,400 re-arms the converted alert, though it is under the stored $2,000."""
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    await _buy(session_factory, trip_id, "flight", 600)
    s1 = await _add_snapshot(session_factory, trip_id, total=1300, hotel=1300, created_at=BASE_TIME)
    assert await wn.evaluate_notifications_activity(str(s1)) is True

    s2 = await _add_snapshot(
        session_factory, trip_id, total=1450, hotel=1450, created_at=BASE_TIME + timedelta(hours=1)
    )
    assert await wn.evaluate_notifications_activity(str(s2)) is False
    assert (await _rule(session_factory, trip_id)).last_notified_price is None

    s3 = await _add_snapshot(
        session_factory, trip_id, total=1350, hotel=1350, created_at=BASE_TIME + timedelta(hours=2)
    )
    assert await wn.evaluate_notifications_activity(str(s3)) is True


@pytest.mark.asyncio
@pytest.mark.parametrize("paid", [2000, 2400])
async def test_budget_used_up_by_the_purchase_is_off(session_factory, paid):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    await _buy(session_factory, trip_id, "flight", paid)
    snap_id = await _add_snapshot(session_factory, trip_id, total=100, hotel=100, created_at=BASE_TIME)

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("threshold_type", "kind"),
    [(ThresholdType.FLIGHT_TOTAL, "flight"), (ThresholdType.HOTEL_TOTAL, "hotel")],
)
async def test_side_only_alert_is_off_once_that_side_is_bought(session_factory, threshold_type, kind):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("5000"))
    async with session_factory() as session:
        rule = (await session.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))).scalar_one()
        rule.threshold_type = threshold_type
        await session.commit()
    await _buy(session_factory, trip_id, kind, 300)
    # A stale snapshot still holds both sides' prices.
    snap_id = await _add_snapshot(session_factory, trip_id, total=700, flight=400, hotel=300, created_at=BASE_TIME)

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_nothing_left_to_track_is_off(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("5000"))
    await _buy(session_factory, trip_id, "flight", 300)
    await _buy(session_factory, trip_id, "hotel", 300)
    snap_id = await _add_snapshot(session_factory, trip_id, total=700, flight=400, hotel=300, created_at=BASE_TIME)

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_any_drop_alert_converts_to_the_remaining_side(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("3000"), notify_without_threshold=True)
    await _buy(session_factory, trip_id, "flight", 600)
    await _add_snapshot(session_factory, trip_id, total=1000, hotel=1000, created_at=BASE_TIME)
    snap_id = await _add_snapshot(
        session_factory, trip_id, total=950, hotel=950, created_at=BASE_TIME + timedelta(hours=1)
    )

    assert await wn.evaluate_notifications_activity(str(snap_id)) is True
    [row] = await _outbox_rows(session_factory, trip_id)
    assert row.threshold_type == ThresholdType.HOTEL_TOTAL
    assert row.old_price == Decimal("1000")
    assert row.new_price == Decimal("950")
    # The stored value is a trip budget, not a hotel target: the email shows
    # the reason instead of a number.
    assert row.threshold_value is None
    assert row.threshold_note == "Watching hotel prices for any drop, since flights are bought."


@pytest.mark.asyncio
async def test_any_drop_across_a_purchase_is_not_a_drop(session_factory):
    """Review Focus 2: the previous snapshot is read without the bought flights too.

    Before the purchase the trip cost $1,500 ($500 flights + $1,000 hotel).
    After it only the hotel is tracked, still $1,000, and the flights got
    cheaper: neither is a drop in what's left to buy.
    """
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("3000"), notify_without_threshold=True)
    await _add_snapshot(session_factory, trip_id, total=1500, flight=500, hotel=1000, created_at=BASE_TIME)
    await _buy(session_factory, trip_id, "flight", 500)
    snap_id = await _add_snapshot(
        session_factory,
        trip_id,
        total=1400,
        flight=400,
        hotel=1000,
        created_at=BASE_TIME + timedelta(hours=1),
    )

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_undo_after_a_converted_alert_fires_again_at_budget(session_factory):
    """Review Focus 4: the converted alert fired at a hotel-only price; undo re-arms.

    The marker set at $1,300 (hotel only) must not silence the next trip total
    at or under the $2,000 budget once flights are tracked again.
    """
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    await _buy(session_factory, trip_id, "flight", 600)
    s1 = await _add_snapshot(session_factory, trip_id, total=1800, flight=500, hotel=1300, created_at=BASE_TIME)
    assert await wn.evaluate_notifications_activity(str(s1)) is True
    assert (await _rule(session_factory, trip_id)).last_notified_price == Decimal("1300")

    await _undo(session_factory, trip_id, "flight")
    s2 = await _add_snapshot(
        session_factory,
        trip_id,
        total=1950,
        flight=550,
        hotel=1400,
        created_at=BASE_TIME + timedelta(hours=1),
    )

    assert await wn.evaluate_notifications_activity(str(s2)) is True
    rows = sorted(await _outbox_rows(session_factory, trip_id), key=lambda r: r.created_at)
    latest = next(r for r in rows if r.snapshot_id == s2)
    assert latest.threshold_type == ThresholdType.TRIP_TOTAL
    assert latest.threshold_value == Decimal("2000")
    assert latest.new_price == Decimal("1950")
    assert latest.threshold_note == "Flights up $50, cheapest hotel up $100."


@pytest.mark.asyncio
async def test_digest_renders_the_threshold_note(session_factory, monkeypatch):
    fake = _FakeResend()
    monkeypatch.setattr(wn, "ResendClient", lambda: fake)
    user_id, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    await _buy(session_factory, trip_id, "flight", 600)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1300, hotel=1300, created_at=BASE_TIME)
    await wn.evaluate_notifications_activity(str(snap_id))

    assert await wn.send_user_digest_activity(str(user_id)) == {"sent": True, "count": 1}

    html = fake.calls[0]["html"]
    assert CONVERTED_NOTE in html
    assert "Hotel alert: below $1,400.00" in html


@pytest.mark.asyncio
async def test_digest_any_drop_conversion_shows_the_reason_not_the_budget(session_factory, monkeypatch):
    fake = _FakeResend()
    monkeypatch.setattr(wn, "ResendClient", lambda: fake)
    user_id, trip_id = await _seed_trip(session_factory, threshold=Decimal("3000"), notify_without_threshold=True)
    await _buy(session_factory, trip_id, "flight", 600)
    await _add_snapshot(session_factory, trip_id, total=1000, hotel=1000, created_at=BASE_TIME)
    snap_id = await _add_snapshot(
        session_factory, trip_id, total=950, hotel=950, created_at=BASE_TIME + timedelta(hours=1)
    )
    await wn.evaluate_notifications_activity(str(snap_id))

    await wn.send_user_digest_activity(str(user_id))

    html = fake.calls[0]["html"]
    assert "Watching hotel prices for any drop, since flights are bought." in html
    assert "$3,000" not in html


# ---------------------------------------------------------------------------
# Flight basis key: compare only snapshots that priced the same flights
# ---------------------------------------------------------------------------


def _keyed_snapshot(key: str | None, flight: str, hotel: str = "800") -> PriceSnapshot:
    return PriceSnapshot(
        trip_id=uuid.uuid4(),
        flight_price=Decimal(flight),
        hotel_price=Decimal(hotel),
        total_price=Decimal(flight) + Decimal(hotel),
        flight_basis_key=key,
        provider="fast_flights",
    )


def test_no_drop_comparison_across_a_basis_key_change():
    from app.services.excluded_offers import EMPTY_EXCLUSIONS

    snap_k1, snap_k2 = _keyed_snapshot("k1", "1446"), _keyed_snapshot("k2", "1200")
    for threshold in (ThresholdType.TRIP_TOTAL, ThresholdType.FLIGHT_TOTAL):
        assert wn._comparable_previous_price(snap_k2, snap_k1, threshold, EMPTY_EXCLUSIONS) is None
    # Same key, or neither keyed: compared as before.
    assert wn._comparable_previous_price(
        _keyed_snapshot("k1", "1200"), snap_k1, ThresholdType.FLIGHT_TOTAL, EMPTY_EXCLUSIONS
    ) == Decimal("1446")
    assert wn._comparable_previous_price(
        _keyed_snapshot(None, "1200"), _keyed_snapshot(None, "1446"), ThresholdType.FLIGHT_TOTAL, EMPTY_EXCLUSIONS
    ) == Decimal("1446")


def test_hotel_threshold_still_compares_across_a_basis_key_change():
    from app.services.excluded_offers import EMPTY_EXCLUSIONS

    previous = _keyed_snapshot("k1", "1446", hotel="900")
    assert wn._comparable_previous_price(
        _keyed_snapshot("k2", "1200"), previous, ThresholdType.HOTEL_TOTAL, EMPTY_EXCLUSIONS
    ) == Decimal("900")


async def _push_only(factory, *, push_enabled: bool = True, device: bool = True) -> uuid.UUID:
    """Email off, push on, and a trip whose owner may or may not be reachable by push."""
    await _set_email_flag(factory, False)
    user_id, trip_id = await _seed_trip(factory, threshold=Decimal("2000"))
    async with factory() as session:
        await set_feature_flag(session, FeatureFlags.PUSH_NOTIFICATIONS, True)
        user = await session.get(User, user_id)
        user.push_notifications_enabled = push_enabled
        session.add(user)
        if device:
            session.add(DeviceToken(user_id=user_id, expo_push_token="ExponentPushToken[a]", platform="ios"))
        await session.commit()
    return trip_id


@pytest.mark.asyncio
async def test_evaluate_runs_for_push_alone_without_queueing_an_email(session_factory):
    trip_id = await _push_only(session_factory)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1500, created_at=BASE_TIME)

    assert await wn.evaluate_notifications_activity(str(snap_id)) is True
    [row] = await _outbox_rows(session_factory, trip_id)
    assert row.status == NotificationStatus.SENT
    assert row.sent_at is not None

    # Turning email on later must not send this drop as a stale digest.
    await _set_email_flag(session_factory, True)
    assert await wn.get_pending_digest_user_ids() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("reach", [{"push_enabled": False}, {"device": False}])
async def test_a_drop_nobody_can_receive_does_not_use_up_the_alert(session_factory, reach):
    trip_id = await _push_only(session_factory, **reach)
    snap_id = await _add_snapshot(session_factory, trip_id, total=1500, created_at=BASE_TIME)

    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []
    async with session_factory() as session:
        rule = (await session.execute(select(NotificationRule))).scalar_one()
    assert rule.last_notified_price is None


@pytest.mark.asyncio
async def test_evaluate_skips_when_both_channels_are_off(session_factory):
    await _set_email_flag(session_factory, False)
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("2000"))
    snap_id = await _add_snapshot(session_factory, trip_id, total=1500, created_at=BASE_TIME)
    assert await wn.evaluate_notifications_activity(str(snap_id)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


def test_a_new_pick_compares_with_what_the_last_check_found_for_it():
    from app.services.excluded_offers import EMPTY_EXCLUSIONS

    now, before = _keyed_snapshot("new", "1400"), _keyed_snapshot("old", "1200", hotel="900")
    fare = Decimal("1500")
    prices = {
        threshold: wn._comparable_previous_price(now, before, threshold, EMPTY_EXCLUSIONS, fare)
        for threshold in (ThresholdType.TRIP_TOTAL, ThresholdType.FLIGHT_TOTAL, ThresholdType.HOTEL_TOTAL)
    }
    assert list(prices.values()) == [Decimal("2400"), Decimal("1500"), Decimal("900")]
    before.hotel_price = None
    assert wn._comparable_previous_price(now, before, ThresholdType.TRIP_TOTAL, EMPTY_EXCLUSIONS, fare) == fare


@pytest.mark.asyncio
@pytest.mark.parametrize("changed", [None, "picks", "travelers"])
async def test_any_drop_reads_the_last_check_at_the_new_picks_fare(session_factory, changed):
    from app.models.snapshot_ticket import SnapshotTicketFares
    from app.services.ticket_fares import search_digest, ticket_search
    from app.services.trip_legs import ensure_trip_legs, flight_basis_key, load_live

    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("1"), notify_without_threshold=True)
    first = await _add_snapshot(session_factory, trip_id, total=1700, flight=1200, hotel=500, created_at=BASE_TIME)
    second = await _add_snapshot(
        session_factory, trip_id, total=1900, flight=1400, hotel=500, created_at=BASE_TIME + timedelta(hours=1)
    )
    async with session_factory() as session:
        trip = await session.get(Trip, trip_id)
        shape = await ensure_trip_legs(session, trip)
        # The first check priced one traveler.
        trip.adults = 2 if changed == "travelers" else 1
        session.add(
            SnapshotTicketFares(
                snapshot_id=first, ticket_id=shape.tickets[0].id, trip_id=trip_id, fares={"search": ticket_search(search_digest(1, {})), "": "1200", "A": "1500"}
            )
        )
        shape.legs[0].picked_key = "A"
        await session.commit()
        key = flight_basis_key((await load_live(session, [trip_id]))[trip_id])
        (await session.get(PriceSnapshot, first)).flight_basis_key = "cheapest"
        (await session.get(PriceSnapshot, second)).flight_basis_key = "older" if changed == "picks" else key
        await session.commit()
    # $1,400 is under the $1,500 the first check found for the new pick, and over the $1,200 it was made for.
    assert await wn.evaluate_notifications_activity(str(second)) is (changed is None)


@pytest.mark.asyncio
@pytest.mark.parametrize("edited", [False, True])
async def test_no_drop_alert_when_fewer_travelers_made_it_cheaper(session_factory, edited):
    from app.models.snapshot_ticket import SnapshotTicketFares
    from app.services.trip_legs import ensure_trip_legs

    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("1"), notify_without_threshold=True)
    ids = [
        await _add_snapshot(
            session_factory, trip_id, total=t, flight=t - 500, hotel=500, created_at=BASE_TIME + timedelta(hours=h)
        )
        for h, t in enumerate((3500, 2000))
    ]
    async with session_factory() as session:
        shape = await ensure_trip_legs(session, await session.get(Trip, trip_id))
        for sid, search in zip(ids, ("two" if edited else "one", "one"), strict=True):
            session.add(
                SnapshotTicketFares(
                    snapshot_id=sid, ticket_id=shape.tickets[0].id, trip_id=trip_id, fares={"search": search}
                )
            )
        await session.commit()
    assert await wn.evaluate_notifications_activity(str(ids[1])) is (not edited)


def _nights(check_in: str, check_out: str) -> dict:
    return {"hotels": {"provider": "skiplagged", "check_in": check_in, "check_out": check_out}}


@pytest.mark.asyncio
@pytest.mark.parametrize("threshold_type", [ThresholdType.TRIP_TOTAL, ThresholdType.HOTEL_TOTAL])
@pytest.mark.parametrize(
    ("before", "alerts"),
    [
        (_nights("2026-12-02", "2026-12-05"), True),
        (_nights("2026-12-01", "2026-12-08"), False),
        (None, False),  # Recorded no stay: priced for the flight dates.
    ],
)
async def test_any_drop_only_compares_hotels_for_the_same_nights(session_factory, before, alerts, threshold_type):
    _, trip_id = await _seed_trip(session_factory, notify_without_threshold=True)
    async with session_factory() as session:
        rule = (
            await session.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))
        ).scalar_one()
        rule.threshold_type = threshold_type
        await session.commit()
    await _add_snapshot(
        session_factory, trip_id, total=1800, flight=1000, hotel=800, created_at=BASE_TIME, raw_data=before
    )
    now = await _add_snapshot(
        session_factory,
        trip_id,
        total=1400,
        flight=1000,
        hotel=400,
        created_at=BASE_TIME + timedelta(hours=1),
        raw_data=_nights("2026-12-02", "2026-12-05"),
    )

    assert await wn.evaluate_notifications_activity(str(now)) is alerts


@pytest.mark.asyncio
async def test_any_drop_still_compares_with_an_unrecorded_stay_on_the_flight_dates(session_factory):
    _, trip_id = await _seed_trip(session_factory, notify_without_threshold=True)
    async with session_factory() as session:
        trip = await session.get(Trip, trip_id)
        trip.return_date = datetime(2026, 12, 8).date()
        await session.commit()
    await _add_snapshot(session_factory, trip_id, total=1800, flight=1000, hotel=800, created_at=BASE_TIME)
    now = await _add_snapshot(
        session_factory,
        trip_id,
        total=1700,
        flight=1000,
        hotel=700,
        created_at=BASE_TIME + timedelta(hours=1),
        raw_data=_nights("2026-12-01", "2026-12-08"),
    )

    assert await wn.evaluate_notifications_activity(str(now)) is True


@pytest.mark.asyncio
@pytest.mark.parametrize(("nights_before", "alerts"), [("2026-12-05", False), ("2026-12-03", True)])
async def test_an_alert_about_other_nights_does_not_mute_a_threshold(session_factory, nights_before, alerts):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("1800"), last_notified_price=Decimal("1368"))
    await _add_snapshot(
        session_factory,
        trip_id,
        total=1368,
        flight=1000,
        hotel=368,
        created_at=BASE_TIME,
        raw_data=_nights("2026-12-02", nights_before),
    )
    now = await _add_snapshot(
        session_factory,
        trip_id,
        total=1700,
        flight=1000,
        hotel=700,
        created_at=BASE_TIME + timedelta(hours=1),
        raw_data=_nights("2026-12-02", "2026-12-05"),
    )

    assert await wn.evaluate_notifications_activity(str(now)) is alerts


@pytest.mark.asyncio
@pytest.mark.parametrize("saved", [True, False], ids=["old fares saved", "check from before fares were saved"])
@pytest.mark.parametrize("failed_first", [False, True])
@pytest.mark.parametrize("any_drop", [False, True])
async def test_the_switch_of_source_never_alerts_and_later_drops_do(session_factory, any_drop, failed_first, saved):
    """The last alert named two tickets' $1,162 (and a $100 hotel); SearchApi then says $1,353 with nothing moved."""
    from app.models.snapshot_ticket import SnapshotTicketFares
    from app.services.ticket_fares import ticket_search
    from app.services.trip_legs import _basis_key, ensure_trip_legs, flight_basis_key

    _, trip_id = await _seed_trip(
        session_factory,
        threshold=Decimal("1500"),
        notify_without_threshold=any_drop,
        last_notified_price=Decimal("1262"),
    )
    async with session_factory() as session:
        trip = await session.get(Trip, trip_id)
        trip.return_date = datetime(2026, 12, 8).date()
        trip.is_round_trip = True
        shape = await ensure_trip_legs(session, trip)
        ticket_id = shape.tickets[0].id
        rule = (await session.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))).scalar_one()
        rule.last_notified_at = BASE_TIME + timedelta(minutes=1)
        await session.commit()
        old, new = _basis_key(shape, lambda _: ""), flight_basis_key(shape)
    assert old != new
    checks = [(1162, old, "s"), (1353, new, ticket_search("s")), (1250, new, ticket_search("s"))]
    if failed_first:
        checks.insert(1, (None, new, ticket_search("s")))
    alerted = []
    for day, (fare, key, search) in enumerate(checks):
        sid = await _add_snapshot(
            session_factory,
            trip_id,
            total=None if fare is None else fare + 100,
            flight=fare,
            hotel=100,
            created_at=BASE_TIME + timedelta(days=day),
        )
        async with session_factory() as session:
            (await session.get(PriceSnapshot, sid)).flight_basis_key = key
            if day or saved:
                fares = {"search": search, **({} if fare is None else {"": str(fare)})}
                session.add(SnapshotTicketFares(snapshot_id=sid, ticket_id=ticket_id, trip_id=trip_id, fares=fares))
            await session.commit()
        if day:
            alerted.append(await wn.evaluate_notifications_activity(str(sid)))
    assert alerted == [False] * (len(alerted) - 1) + [True]


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", [ThresholdType.TRIP_TOTAL, ThresholdType.HOTEL_TOTAL])
async def test_a_new_hotel_source_never_alerts_again_and_later_drops_do(session_factory, kind):
    """An alert that fired at $700 from Skiplagged is not news at $800 from SearchApi."""
    flight = 1000 if kind == ThresholdType.TRIP_TOTAL else 0
    _, trip_id = await _seed_trip(
        session_factory, threshold=Decimal(flight + 900), last_notified_price=Decimal(flight + 700)
    )
    async with session_factory() as session:
        rule = (await session.execute(select(NotificationRule))).scalar_one()
        rule.threshold_type = kind
        await session.commit()

    async def check(hours, hotel, provider):
        raw = _nights("2026-12-02", "2026-12-05")
        raw["hotels"]["provider"] = provider
        return await _add_snapshot(
            session_factory,
            trip_id,
            total=flight + hotel,
            flight=flight or None,
            hotel=hotel,
            created_at=BASE_TIME + timedelta(hours=hours),
            raw_data=raw,
        )

    await check(0, 700, "skiplagged")
    assert await wn.evaluate_notifications_activity(str(await check(1, 800, "searchapi"))) is False
    assert await wn.evaluate_notifications_activity(str(await check(2, 790, "searchapi"))) is True


@pytest.mark.asyncio
async def test_a_hotel_just_picked_is_not_compared_with_its_price_in_the_list(session_factory):
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal(0), notify_without_threshold=True)
    await _pick_hotel(session_factory, trip_id, "h2:kama", "Kama")
    alerted = []
    for day, (price, picked) in enumerate([(900, None), (800, "h2:kama"), (790, "h2:kama")]):
        raw = _stays_raw(kama=price)
        raw["hotels"]["picked"] = picked
        made = BASE_TIME + timedelta(days=day)
        sid = await _add_snapshot(
            session_factory, trip_id, total=300 + price, flight=300, hotel=price, created_at=made, raw_data=raw
        )
        alerted.append(await wn.evaluate_notifications_activity(str(sid)))
    assert alerted == [False, False, True]


# --------------------------------------------------------------------------- #
# The picked hotel, and what an alert says moved
# --------------------------------------------------------------------------- #


def _stays_raw(**hotels):
    data = [
        {"id": name, "name": name.title(), "price": price, "total_price": price, "rooms": [], "provider": "searchapi"}
        for name, price in hotels.items()
    ]
    return {"flights": {"data": [_flight(300, "UA670")]}, "hotels": {"data": data, "provider": "searchapi"}}


async def _pick_hotel(factory, trip_id, key, name):
    async with factory() as session:
        session.add(TripHotelPrefs(trip_id=trip_id, picked_hotel_key=key, picked_hotel_name=name))
        await session.commit()


async def _two_stay_checks(factory, trip_id, first, second):
    now = datetime.now(UTC)
    ids = []
    for hours, hotels in ((24, first), (0, second)):
        cheapest = min(hotels.values())
        ids.append(
            await _add_snapshot(
                factory, trip_id, total=300 + cheapest, flight=300, hotel=cheapest,
                created_at=now - timedelta(hours=hours), raw_data=_stays_raw(**hotels),
            )
        )
    return ids


@pytest.mark.asyncio
async def test_alert_follows_the_picked_hotel_not_the_cheapest(session_factory):
    await _set_email_flag(session_factory, True)
    _, trip_id = await _seed_trip(session_factory, notify_without_threshold=True)
    await _pick_hotel(session_factory, trip_id, "h2:kama", "Kama")
    _, newest = await _two_stay_checks(
        session_factory, trip_id, {"ritz": 200, "kama": 260}, {"ritz": 150, "kama": 260}
    )

    # The Ritz fell $50; the picked Kama did not move.
    assert await wn.evaluate_notifications_activity(str(newest)) is False
    assert await _outbox_rows(session_factory, trip_id) == []


@pytest.mark.asyncio
async def test_a_drop_in_the_picked_hotel_alerts_and_says_what_moved(session_factory):
    await _set_email_flag(session_factory, True)
    _, trip_id = await _seed_trip(session_factory, notify_without_threshold=True, threshold=Decimal("0"))
    await _pick_hotel(session_factory, trip_id, "h2:kama", "Kama")
    _, newest = await _two_stay_checks(
        session_factory, trip_id, {"ritz": 200, "kama": 260}, {"ritz": 200, "kama": 240}
    )

    assert await wn.evaluate_notifications_activity(str(newest)) is True
    [row] = await _outbox_rows(session_factory, trip_id)
    assert (row.old_price, row.new_price) == (Decimal("560"), Decimal("540"))
    assert row.threshold_note == "Flights unchanged, hotel down $20."
    assert row.threshold_value is None


@pytest.mark.asyncio
async def test_a_check_without_the_picked_hotel_never_alerts(session_factory):
    await _set_email_flag(session_factory, True)
    _, trip_id = await _seed_trip(session_factory)
    await _pick_hotel(session_factory, trip_id, "h2:kama", "Kama")
    _, newest = await _two_stay_checks(session_factory, trip_id, {"ritz": 200, "kama": 260}, {"ritz": 150})

    assert await wn.evaluate_notifications_activity(str(newest)) is False


@pytest.mark.asyncio
async def test_a_price_alert_says_what_moved_when_no_hotel_is_picked(session_factory):
    await _set_email_flag(session_factory, True)
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("480"))
    _, newest = await _two_stay_checks(session_factory, trip_id, {"ritz": 200}, {"ritz": 150})

    assert await wn.evaluate_notifications_activity(str(newest)) is True
    [row] = await _outbox_rows(session_factory, trip_id)
    assert row.threshold_note == "Flights unchanged, cheapest hotel down $50."
    assert row.threshold_value == Decimal("480")


def test_moves_are_in_whole_dollars():
    assert wn._side_move("Flights", Decimal("793.22"), Decimal("1040.14")) == "Flights down $247"
    assert wn._side_move("hotel", Decimal("1500.30"), Decimal("250.10")) == "hotel up $1,250"
    assert wn._side_move("hotel", Decimal("86.72"), Decimal("86.90")) == "hotel unchanged"


@pytest.mark.asyncio
async def test_an_alert_with_nothing_moved_has_no_note(session_factory):
    await _set_email_flag(session_factory, True)
    _, trip_id = await _seed_trip(session_factory, threshold=Decimal("600"))
    _, newest = await _two_stay_checks(session_factory, trip_id, {"ritz": 200}, {"ritz": 200})

    assert await wn.evaluate_notifications_activity(str(newest)) is True
    [row] = await _outbox_rows(session_factory, trip_id)
    assert row.threshold_note is None


@pytest.mark.asyncio
@pytest.mark.parametrize(("newest_price", "alerts"), [(200, True), (260, False)])
async def test_a_drop_across_a_check_without_the_pick_is_against_the_last_that_lists_it(
    session_factory, newest_price, alerts
):
    await _set_email_flag(session_factory, True)
    _, trip_id = await _seed_trip(session_factory, notify_without_threshold=True, threshold=Decimal("0"))
    await _pick_hotel(session_factory, trip_id, "h2:kama", "Kama")
    await _two_stay_checks(session_factory, trip_id, {"kama": 260}, {"ritz": 150})
    newest = await _add_snapshot(
        session_factory, trip_id, total=300 + newest_price, flight=300, hotel=newest_price,
        created_at=datetime.now(UTC) + timedelta(hours=1), raw_data=_stays_raw(kama=newest_price),
    )

    assert await wn.evaluate_notifications_activity(str(newest)) is alerts
    rows = await _outbox_rows(session_factory, trip_id)
    assert [(row.old_price, row.new_price) for row in rows] == ([(560, 500)] if alerts else [])


@pytest.mark.asyncio
async def test_the_first_check_that_lists_the_pick_is_no_drop(session_factory):
    await _set_email_flag(session_factory, True)
    _, trip_id = await _seed_trip(session_factory, notify_without_threshold=True, threshold=Decimal("0"))
    await _pick_hotel(session_factory, trip_id, "h2:kama", "Kama")
    _, newest = await _two_stay_checks(session_factory, trip_id, {"ritz": 900}, {"kama": 200})
    assert await wn.evaluate_notifications_activity(str(newest)) is False


def test_an_earlier_fare_gives_no_total_without_the_picked_hotel():
    previous = PriceSnapshot(
        trip_id=uuid.uuid4(), total_price=Decimal("450"), flight_price=Decimal("300"), hotel_price=Decimal("150"),
        raw_data=_stays_raw(ritz=150),
    )
    picked = Exclusions(picked_hotel=PickedHotel(key="h2:kama", name="Kama"))
    fare = Decimal("280")
    assert wn._price_at_fare(previous, wn.ThresholdType.TRIP_TOTAL, picked, fare) is None
    assert wn._price_at_fare(previous, wn.ThresholdType.FLIGHT_TOTAL, picked, fare) == fare


def test_a_check_for_another_hotel_search_is_not_compared():
    """The nights are the same; the saved question tells another city or room count apart."""
    from worker.activities.notifications import _stay_changed

    def check(search):
        stay = {"check_in": "2027-07-09", "check_out": "2027-07-13"}
        return PriceSnapshot(trip_id=uuid.uuid4(), raw_data={"hotels": {**stay, "search": search}})

    trip = Trip(depart_date=date(2027, 7, 6), return_date=date(2027, 7, 13))
    assert _stay_changed(check("san diego"), check("la jolla"), trip)
    assert not _stay_changed(check("san diego"), check("san diego"), trip)
    assert not _stay_changed(check("san diego"), check(None), trip)
    # A check whose hotels failed before the question was saved says nothing about the stay.
    failed = PriceSnapshot(trip_id=uuid.uuid4(), raw_data={"hotels": {"status": "error"}})
    assert not _stay_changed(check("san diego"), failed, trip)
