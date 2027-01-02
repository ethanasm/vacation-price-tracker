"""Tests for the Expo push-send activity. The DB and Expo HTTP are both faked."""

import asyncio
import dataclasses
import uuid
from decimal import Decimal
from unittest.mock import AsyncMock, patch

import pytest
from temporalio.exceptions import ApplicationError
from temporalio.testing import ActivityEnvironment
from worker.activities import notifications as notif


@pytest.fixture
def unclaimed(monkeypatch):
    """For tests whose rows are not in a database: every push may go out."""
    monkeypatch.setattr(notif, "_claim_push", AsyncMock(return_value=True))
    monkeypatch.setattr(notif, "_close_push", AsyncMock())


class _FakeSession:
    """Minimal async-session stand-in returning scripted rows."""

    def __init__(self, *, outbox_row, device_tokens, trip):
        self._outbox_row = outbox_row
        self._device_tokens = device_tokens
        self._trip = trip
        self.entered = False

    async def __aenter__(self):
        self.entered = True
        return self

    async def __aexit__(self, *exc):
        return False


@pytest.mark.asyncio
async def test_no_push_when_flag_disabled():
    with patch.object(notif, "is_feature_enabled", AsyncMock(return_value=False)):
        with patch.object(notif, "AsyncSessionLocal") as session_factory:
            session_factory.return_value = _FakeSession(outbox_row=None, device_tokens=[], trip=None)
            sent = await notif.send_push_notification_activity(str(uuid.uuid4()))
    assert sent == 0


@pytest.mark.usefixtures("unclaimed")
@pytest.mark.asyncio
async def test_sends_one_push_per_device_when_outbox_row_exists(monkeypatch):
    snapshot_id = uuid.uuid4()
    user_id = uuid.uuid4()
    trip_id = uuid.uuid4()

    # Build the rows the activity reads.
    outbox = notif.NotificationOutbox(
        user_id=user_id,
        trip_id=trip_id,
        snapshot_id=snapshot_id,
        new_price=Decimal("680.00"),
    )
    trip = notif.Trip(id=trip_id, user_id=user_id, name="Maui")  # name used in the push body
    devices = [
        notif.DeviceToken(user_id=user_id, expo_push_token="ExponentPushToken[a]", platform="ios"),
        notif.DeviceToken(user_id=user_id, expo_push_token="ExponentPushToken[b]", platform="android"),
    ]

    sent_messages = {}

    async def fake_send(self, messages):
        sent_messages["messages"] = messages
        return [{"status": "ok"} for _ in messages]

    # Patch the activity's data access to return our scripted rows.
    with (
        patch.object(notif, "is_feature_enabled", AsyncMock(return_value=True)),
        patch.object(notif, "_load_push_context", AsyncMock(return_value=(outbox, trip, devices))),
        patch.object(notif.ExpoPushClient, "send", fake_send),
    ):
        sent = await notif.send_push_notification_activity(str(snapshot_id))

    assert sent == 2
    tokens = {m["to"] for m in sent_messages["messages"]}
    assert tokens == {"ExponentPushToken[a]", "ExponentPushToken[b]"}
    assert all("Maui" in m["body"] or "Maui" in m["title"] for m in sent_messages["messages"])


@pytest.mark.asyncio
async def test_no_push_when_no_outbox_row():
    with (
        patch.object(notif, "is_feature_enabled", AsyncMock(return_value=True)),
        patch.object(notif, "_load_push_context", AsyncMock(return_value=(None, None, []))),
    ):
        sent = await notif.send_push_notification_activity(str(uuid.uuid4()))
    assert sent == 0


@pytest.mark.asyncio
async def test_no_push_when_user_has_no_devices():
    outbox = notif.NotificationOutbox(
        user_id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        snapshot_id=uuid.uuid4(),
        new_price=Decimal("680.00"),
    )
    trip = notif.Trip(id=outbox.trip_id, user_id=outbox.user_id, name="Maui")
    with (
        patch.object(notif, "is_feature_enabled", AsyncMock(return_value=True)),
        patch.object(notif, "_load_push_context", AsyncMock(return_value=(outbox, trip, []))),
    ):
        sent = await notif.send_push_notification_activity(str(outbox.snapshot_id))
    assert sent == 0


@pytest.mark.usefixtures("unclaimed")
@pytest.mark.asyncio
async def test_expo_error_is_swallowed_returns_zero():
    outbox = notif.NotificationOutbox(
        user_id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        snapshot_id=uuid.uuid4(),
        new_price=Decimal("680.00"),
    )
    trip = notif.Trip(id=outbox.trip_id, user_id=outbox.user_id, name="Maui")
    devices = [notif.DeviceToken(user_id=outbox.user_id, expo_push_token="ExponentPushToken[a]", platform="ios")]

    async def boom(self, messages):
        raise notif.ExpoPushError("network down")

    with (
        patch.object(notif, "is_feature_enabled", AsyncMock(return_value=True)),
        patch.object(notif, "_load_push_context", AsyncMock(return_value=(outbox, trip, devices))),
        patch.object(notif.ExpoPushClient, "send", boom),
    ):
        sent = await notif.send_push_notification_activity(str(outbox.snapshot_id))
    assert sent == 0  # delivery failure never fails the workflow


def test_push_for_a_trip_total_names_the_trip():
    title, body = notif._format_push("Maui", Decimal("1900"), notif.ThresholdType.TRIP_TOTAL)
    assert title == "Price drop"
    assert body == "Maui is now $1,900. Tap to see the latest prices."


@pytest.mark.parametrize(
    ("threshold_type", "expected"),
    [
        (notif.ThresholdType.HOTEL_TOTAL, "Hotels for Maui are now $1,420. Tap to see the latest prices."),
        (notif.ThresholdType.FLIGHT_TOTAL, "Flights for Maui are now $1,420. Tap to see the latest prices."),
    ],
)
def test_push_for_one_side_names_the_side(threshold_type, expected):
    _, body = notif._format_push("Maui", Decimal("1420.00"), threshold_type)
    assert body == expected


def test_push_says_how_far_below_the_alert_and_what_moved():
    _, body = notif._format_push(
        "Europe", Decimal("14758"), notif.ThresholdType.TRIP_TOTAL, Decimal("15000"), "Flights down $240, hotel unchanged."
    )
    assert body == "Europe is now $14,758, $242 below your $15,000 alert. Flights down $240, hotel unchanged."


@pytest.mark.parametrize(
    ("price", "says"),
    [
        ("180.40", "$180, $5 below your $185.75 alert"),
        ("184.75", "$185, $1 below your $185.75 alert"),
        ("184.76", "$184.76, below your $185.75 alert"),
        ("185.74", "$185.74, below your $185.75 alert"),
        ("185.75", "$185.75, at your $185.75 alert"),
        ("185.76", "$186"),
    ],
)
@pytest.mark.parametrize(
    ("kind", "what"),
    [("TRIP_TOTAL", "Maui is"), ("FLIGHT_TOTAL", "Flights for Maui are"), ("HOTEL_TOTAL", "Hotels for Maui are")],
)
def test_push_never_shows_a_price_above_the_alert_it_met(price, says, kind, what):
    _, body = notif._format_push("Maui", Decimal(price), notif.ThresholdType[kind], Decimal("185.75"))
    assert body == f"{what} now {says}. Tap to see the latest prices."


@pytest.mark.usefixtures("unclaimed")
@pytest.mark.asyncio
async def test_push_body_names_the_side_of_the_outbox_row():
    outbox = notif.NotificationOutbox(
        user_id=uuid.uuid4(),
        trip_id=uuid.uuid4(),
        snapshot_id=uuid.uuid4(),
        new_price=Decimal("1420.00"),
        threshold_type=notif.ThresholdType.HOTEL_TOTAL,
    )
    trip = notif.Trip(id=outbox.trip_id, user_id=outbox.user_id, name="Maui")
    devices = [notif.DeviceToken(user_id=outbox.user_id, expo_push_token="ExponentPushToken[a]", platform="ios")]
    sent_messages = {}

    async def fake_send(self, messages):
        sent_messages["messages"] = messages
        return [{"status": "ok"}]

    with (
        patch.object(notif, "is_feature_enabled", AsyncMock(return_value=True)),
        patch.object(notif, "_load_push_context", AsyncMock(return_value=(outbox, trip, devices))),
        patch.object(notif.ExpoPushClient, "send", fake_send),
    ):
        assert await notif.send_push_notification_activity(str(outbox.snapshot_id)) == 1

    assert sent_messages["messages"][0]["body"].startswith("Hotels for Maui are now $1,420.")


# --- Real-DB tests for the per-user opt-out gate and dead-token pruning ---------

from datetime import UTC, datetime, timedelta  # noqa: E402

import pytest_asyncio  # noqa: E402
from app.core.feature_flags import FeatureFlags, set_feature_flag  # noqa: E402
from sqlalchemy.ext.asyncio import (  # noqa: E402
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import StaticPool  # noqa: E402
from sqlmodel import SQLModel, select  # noqa: E402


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
    monkeypatch.setattr(notif, "AsyncSessionLocal", factory)
    # Enable the push feature flag for these end-to-end runs.
    async with factory() as session:
        await set_feature_flag(session, FeatureFlags.PUSH_NOTIFICATIONS, True)

    yield factory
    await engine.dispose()


async def _seed_push_context(factory, *, push_enabled: bool, tokens: list[str]):
    """Seed a user (+ push pref), trip, outbox row and device tokens; return snapshot_id."""
    snapshot_id = uuid.uuid4()
    async with factory() as session:
        user = notif.User(
            email=f"{uuid.uuid4().hex}@example.com",
            google_sub=f"sub-{uuid.uuid4()}",
            push_notifications_enabled=push_enabled,
        )
        session.add(user)
        await session.flush()
        trip = notif.Trip(
            user_id=user.id,
            name="Maui",
            origin_airport="SFO",
            destination_code="OGG",
            depart_date=datetime(2026, 12, 1).date(),
        )
        session.add(trip)
        await session.flush()
        session.add(
            notif.NotificationOutbox(
                user_id=user.id,
                trip_id=trip.id,
                snapshot_id=snapshot_id,
                new_price=Decimal("680.00"),
            )
        )
        for token in tokens:
            session.add(notif.DeviceToken(user_id=user.id, expo_push_token=token, platform="ios"))
        await session.commit()
    return snapshot_id


@pytest.mark.asyncio
async def test_no_push_when_user_opted_out(session_factory):
    snapshot_id = await _seed_push_context(session_factory, push_enabled=False, tokens=["ExponentPushToken[a]"])
    send_mock = AsyncMock(return_value=[])
    with patch.object(notif.ExpoPushClient, "send", send_mock):
        sent = await notif.send_push_notification_activity(str(snapshot_id))
    assert sent == 0
    send_mock.assert_not_called()


@pytest.mark.asyncio
async def test_dead_tokens_are_pruned(session_factory):
    snapshot_id = await _seed_push_context(
        session_factory,
        push_enabled=True,
        tokens=["ExponentPushToken[live]", "ExponentPushToken[dead]"],
    )

    async def fake_send(self, messages):
        # First device OK, second reported as unregistered (order matches messages).
        return [
            {"status": "ok", "id": "ticket-1"},
            {"status": "error", "details": {"error": "DeviceNotRegistered"}},
        ]

    with patch.object(notif.ExpoPushClient, "send", fake_send):
        sent = await notif.send_push_notification_activity(str(snapshot_id))

    assert sent == 1  # only the live device counts
    # ...and the dead token was pruned.
    async with session_factory() as session:
        remaining = (await session.execute(select(notif.DeviceToken.expo_push_token))).scalars().all()
    assert remaining == ["ExponentPushToken[live]"]


@pytest.mark.usefixtures("unclaimed")
@pytest.mark.asyncio
async def test_push_payload_matches_what_the_app_reads():
    # The other half of this contract is apps/mobile/lib/notifications.ts: the
    # trip_id key a tap opens, and the Android channel and category it creates.
    trip_id = uuid.uuid4()
    outbox = notif.NotificationOutbox(
        user_id=uuid.uuid4(), trip_id=trip_id, snapshot_id=uuid.uuid4(), new_price=Decimal("680.00")
    )
    trip = notif.Trip(id=trip_id, user_id=outbox.user_id, name="Maui")
    devices = [
        notif.DeviceToken(user_id=outbox.user_id, expo_push_token="ExponentPushToken[i]", platform="ios"),
        notif.DeviceToken(user_id=outbox.user_id, expo_push_token="ExponentPushToken[a]", platform="android"),
    ]
    send_mock = AsyncMock(return_value=[{"status": "ok"}, {"status": "ok"}])
    with (
        patch.object(notif, "is_feature_enabled", AsyncMock(return_value=True)),
        patch.object(notif, "_load_push_context", AsyncMock(return_value=(outbox, trip, devices))),
        patch.object(notif.ExpoPushClient, "send", send_mock),
    ):
        assert await notif.send_push_notification_activity(str(outbox.snapshot_id)) == 2

    ios, android = send_mock.call_args.args[0]
    for message in (ios, android):
        assert message["data"] == {"trip_id": str(trip_id)}
        assert message["sound"] == "default"
        assert message["priority"] == "high"
    assert "channelId" not in ios and "categoryId" not in ios
    assert android["channelId"] == "price-drops"
    assert android["categoryId"] == "price-drop"


@pytest.mark.asyncio
async def test_rejected_messages_are_logged_with_expo_error_codes(session_factory, caplog):
    snapshot_id = await _seed_push_context(session_factory, push_enabled=True, tokens=["ExponentPushToken[a]"])
    send_mock = AsyncMock(return_value=[{"status": "error", "details": {"error": "InvalidCredentials"}}])
    with patch.object(notif.ExpoPushClient, "send", send_mock), caplog.at_level("ERROR"):
        await notif.send_push_notification_activity(str(snapshot_id))

    rejected = [r for r in caplog.records if getattr(r, "event", "") == "notifications.push.rejected"]
    assert [r.error_codes for r in rejected] == [["InvalidCredentials"]]
    # Bad credentials are the operator's problem: the device stays registered.
    async with session_factory() as session:
        remaining = (await session.execute(select(notif.DeviceToken.expo_push_token))).scalars().all()
    assert remaining == ["ExponentPushToken[a]"]


@pytest.mark.asyncio
async def test_a_failed_prune_does_not_fail_the_activity(session_factory, monkeypatch):
    # The pushes are out by then: an error would make Temporal send them twice.
    snapshot_id = await _seed_push_context(
        session_factory, push_enabled=True, tokens=["ExponentPushToken[live]", "ExponentPushToken[dead]"]
    )
    tickets = [{"status": "ok"}, {"status": "error", "details": {"error": "DeviceNotRegistered"}}]

    async def send_then_lose_the_database(self, messages):
        def broken():
            raise notif.SQLAlchemyError("database is gone")

        monkeypatch.setattr(notif, "AsyncSessionLocal", broken)
        return tickets

    with patch.object(notif.ExpoPushClient, "send", send_then_lose_the_database):
        assert await notif.send_push_notification_activity(str(snapshot_id)) == 1


async def _run(snapshot_id, workflow_run_id="check", attempt=notif.PUSH_ATTEMPTS):
    """One attempt of the activity. Attempts with the same run id are retries of one check."""
    env = ActivityEnvironment()
    env.info = dataclasses.replace(env.info, workflow_run_id=workflow_run_id, attempt=attempt)
    return await env.run(notif.send_push_notification_activity, str(snapshot_id))


async def _age_claim(factory, seconds):
    async with factory() as session:
        row = (await session.execute(select(notif.NotificationOutbox))).scalar_one()
        row.push_claimed_at = datetime.now(UTC) - timedelta(seconds=seconds)
        await session.commit()


@pytest.fixture
async def one_push(session_factory):
    return await _seed_push_context(session_factory, push_enabled=True, tokens=["ExponentPushToken[a]"])


OK = [{"status": "ok"}]


@pytest.mark.asyncio
@pytest.mark.parametrize("second", ["check", "another"])
async def test_a_sent_push_is_never_repeated(session_factory, one_push, second):
    """Not by a retry whose first attempt was sent but never reported, nor by another check of the snapshot."""
    send_mock = AsyncMock(return_value=OK)
    with patch.object(notif.ExpoPushClient, "send", send_mock):
        first = await _run(one_push)
        await _age_claim(session_factory, 3600)
        assert [first, await _run(one_push, second)] == [1, 0]
    send_mock.assert_awaited_once()


@pytest.mark.asyncio
async def test_checks_at_the_same_moment_push_once(session_factory, one_push):
    sending, go = asyncio.Event(), asyncio.Event()

    async def slow_send(self, messages):
        sending.set()
        await go.wait()
        return OK

    with patch.object(notif.ExpoPushClient, "send", slow_send):
        first = asyncio.create_task(_run(one_push))
        await sending.wait()
        assert await _run(one_push, "another") == 0
        # A retry while the first attempt may still be sending waits for it.
        with pytest.raises(ApplicationError) as waits:
            await _run(one_push)
        assert waits.value.next_retry_delay == notif._PUSH_ATTEMPT_TAKES
        go.set()
        assert await first == 1
        assert await _run(one_push) == 0


@pytest.mark.asyncio
async def test_a_cut_short_push_is_sent_by_its_own_retry_only(session_factory, one_push):
    send_mock = AsyncMock(side_effect=[asyncio.CancelledError(), OK])
    with patch.object(notif.ExpoPushClient, "send", send_mock):
        with pytest.raises(asyncio.CancelledError):
            await _run(one_push)
        await _age_claim(session_factory, 26)
        assert await _run(one_push, "another") == 0
        assert await _run(one_push) == 1
    assert send_mock.await_count == 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "expected"), [(notif.ExpoPushError("503"), [0, 1]), (notif.ExpoPushUnanswered("no answer"), [0, 0])]
)
async def test_only_a_push_that_surely_failed_is_sent_by_the_next_check(one_push, error, expected):
    send_mock = AsyncMock(side_effect=[error, OK])
    with patch.object(notif.ExpoPushClient, "send", send_mock):
        assert [await _run(one_push, run) for run in ("one", "two")] == expected


@pytest.mark.asyncio
async def test_a_push_that_surely_failed_is_tried_again_by_the_same_check(one_push):
    send_mock = AsyncMock(side_effect=[notif.ExpoPushError("503"), OK])
    with patch.object(notif.ExpoPushClient, "send", send_mock):
        with pytest.raises(ApplicationError, match="did not go out"):
            await _run(one_push, attempt=1)
        assert await _run(one_push, attempt=2) == 1


async def _hang():
    await asyncio.sleep(60)


@pytest.mark.asyncio
@pytest.mark.parametrize("trouble", [ConnectionRefusedError(), notif.SQLAlchemyError("gone"), None])
async def test_a_push_that_could_not_be_marked_sent_is_not_repeated(
    session_factory, one_push, monkeypatch, caplog, trouble
):
    """The database is unreachable, failing or stuck. The check still reports success, and no other check sends."""
    monkeypatch.setattr(notif, "_PUSH_CLOSE_TAKES", 0.05)

    class Broken:
        async def __aenter__(self):
            if trouble is not None:
                raise trouble
            await _hang()

        async def __aexit__(self, *exc):
            return False

    async def send_then_lose_the_database(self, messages):
        monkeypatch.setattr(notif, "AsyncSessionLocal", Broken)
        return OK

    with patch.object(notif.ExpoPushClient, "send", send_then_lose_the_database):
        assert await _run(one_push) == 1
        monkeypatch.setattr(notif, "AsyncSessionLocal", session_factory)
        assert await _run(one_push, "another") == 0
    assert "notifications.push.close_failed" in [getattr(record, "event", "") for record in caplog.records]


def test_an_attempt_is_over_before_the_next_may_send():
    from worker.clients.expo_push import DEFAULT_TIMEOUT_SECONDS

    takes = notif._PUSH_CLAIM_TAKES + DEFAULT_TIMEOUT_SECONDS + notif._PUSH_CLOSE_TAKES
    assert takes < notif._PUSH_ATTEMPT_TAKES.total_seconds() < notif.PUSH_ACTIVITY_SECONDS


@pytest.mark.parametrize(("price", "says"), [("1000", "$1,000, at"), ("999.80", "$999.80, below")])
def test_push_says_at_only_at_the_alert_price(price, says):
    _, body = notif._format_push("Maui", Decimal(price), notif.ThresholdType.TRIP_TOTAL, Decimal("1000"))
    assert body == f"Maui is now {says} your $1,000 alert. Tap to see the latest prices."
