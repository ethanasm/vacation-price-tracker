"""Sending the hotel cancellation reminders that are due."""

import logging
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import httpx
import pytest
from app.clients.email import EmailConfigError, EmailSendError
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models import CancellationReminder, DeviceToken, HotelCancellation, Trip, TripPurchase, User
from sqlmodel import select
from temporalio.testing import ActivityEnvironment
from worker import schedule_bootstrap
from worker.activities import cancellation_reminders as reminders
from worker.activities import notifications
from worker.clients.expo_push import ExpoPushError, ExpoPushUnanswered
from worker.workflows import cancellation_reminders as workflow_module

CUTOFF = datetime(2027, 9, 18, 16, tzinfo=UTC)


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    class Clock:
        now = CUTOFF - timedelta(hours=72)

    class _Datetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return Clock.now

    monkeypatch.setattr(reminders, "datetime", _Datetime)
    return Clock


@pytest.fixture
def email(monkeypatch):
    send = AsyncMock(return_value={"id": "x"})
    monkeypatch.setattr(reminders.ResendClient, "send", send)
    return send


@pytest.fixture
def push(monkeypatch):
    send = AsyncMock(side_effect=lambda messages: [{"status": "ok"} for _ in messages])
    monkeypatch.setattr(reminders.ExpoPushClient, "send", send)
    return send


@pytest.fixture
async def booked(worker_db, monkeypatch, email, push):
    """One booked hotel with both reminders waiting, a phone, and email and push on."""
    monkeypatch.setattr(reminders, "AsyncSessionLocal", worker_db)
    monkeypatch.setattr(notifications, "AsyncSessionLocal", worker_db)
    stamp = {"created_at": CUTOFF, "updated_at": CUTOFF}
    async with worker_db() as session:
        await set_feature_flag(session, FeatureFlags.EMAIL_NOTIFICATIONS, True)
        await set_feature_flag(session, FeatureFlags.PUSH_NOTIFICATIONS, True)
        user = User(email="ann@gmail.com", google_sub="g", **stamp)
        trip = Trip(
            user_id=user.id, name="Munich", origin_airport="SFO", destination_code="MUC",
            depart_date=date(2027, 9, 20), return_date=date(2027, 9, 27), **stamp,
        )  # fmt: skip
        purchase = TripPurchase(
            trip_id=trip.id, kind="hotel", price=Decimal(900), purchased_on=date(2027, 7, 1),
            label="Hotel <Torbräu>", created_at=CUTOFF,
        )  # fmt: skip
        deadline = HotelCancellation(
            trip_id=trip.id, purchase_id=purchase.id, cutoff_local=datetime(2027, 9, 18, 18),
            time_zone="Europe/Berlin", cutoff_at=CUTOFF, remind=True, **stamp,
        )  # fmt: skip
        session.add_all([user, trip, purchase, deadline])
        session.add(DeviceToken(user_id=user.id, expo_push_token="ExponentPushToken[a]", platform="android", **stamp))
        for hours in (72, 24):
            session.add(
                CancellationReminder(
                    trip_id=trip.id, cancellation_id=deadline.id, hours_before=hours,
                    due_at=CUTOFF - timedelta(hours=hours), created_at=CUTOFF,
                )
            )
        await session.commit()
    return user.id, trip.id


async def _run() -> dict[str, int]:
    return await ActivityEnvironment().run(reminders.send_cancellation_reminders_activity)


async def _rows(worker_db) -> dict[int, CancellationReminder]:
    async with worker_db() as session:
        rows = (await session.execute(select(CancellationReminder))).scalars()
        return {row.hours_before: row for row in rows}


async def _states(worker_db) -> dict[int, tuple[str, str | None]]:
    return {hours: (row.status.value, row.reason) for hours, row in (await _rows(worker_db)).items()}


async def _change(worker_db, model, **values) -> None:
    async with worker_db() as session:
        row = (await session.execute(select(model))).scalars().first()
        for name, value in values.items():
            setattr(row, name, value)
        session.add(row)
        await session.commit()


async def test_each_reminder_goes_out_once_by_email_and_push(worker_db, booked, clock, email, push):
    _, trip_id = booked
    clock.now = CUTOFF - timedelta(hours=72, seconds=1)
    assert await _run() == {"due": 0}
    clock.now = CUTOFF - timedelta(hours=72)
    assert await _run() == {"due": 1, "sent": 1}
    assert await _run() == {"due": 0}
    assert (email.await_count, push.await_count) == (1, 1)

    sent = email.await_args.kwargs
    assert sent["to"] == "ann@gmail.com"
    assert sent["subject"] == "Free cancellation ends Sat, Sep 18 at 6:00 PM, Berlin time"
    assert "Hotel &lt;Torbräu&gt;" in sent["html"]
    assert f"/trips/{trip_id}" in sent["html"]
    [message] = push.await_args.args[0]
    assert message["data"] == {"trip_id": str(trip_id)}
    assert message["body"] == "Hotel <Torbräu>: cancel by Sat, Sep 18 at 6:00 PM, Berlin time if your plans changed."
    assert message["channelId"] == "price-drops"
    assert "categoryId" not in message

    clock.now = CUTOFF - timedelta(hours=24)
    assert await _run() == {"due": 1, "sent": 1}
    assert (email.await_count, push.await_count) == (2, 2)
    keys = {call.kwargs["idempotency_key"] for call in email.await_args_list}
    assert len(keys) == 2
    assert await _states(worker_db) == {72: ("sent", None), 24: ("sent", None)}


async def test_a_late_one_still_goes_out_and_counts_as_late(booked, clock):
    clock.now = CUTOFF - timedelta(hours=70)
    assert await _run() == {"due": 1, "late": 1}


async def test_only_the_later_one_goes_out_when_both_are_due(worker_db, booked, clock, email):
    clock.now = CUTOFF - timedelta(hours=20)
    assert await _run() == {"due": 2, "skipped": 1, "late": 1}
    assert email.await_count == 1
    assert await _states(worker_db) == {72: ("skipped", "later_one_due"), 24: ("sent", None)}


async def test_nothing_goes_out_after_the_deadline(worker_db, booked, clock, email, push, caplog):
    clock.now = CUTOFF
    assert await _run() == {"due": 2, "skipped": 1, "missed": 1}
    assert not email.await_count and not push.await_count
    assert await _states(worker_db) == {72: ("skipped", "later_one_due"), 24: ("missed", "unknown")}
    [missed] = [record for record in caplog.records if getattr(record, "event", "") == "reminders.cancellation.missed"]
    assert (missed.levelno, missed.alert, missed.reason) == (logging.ERROR, "urgent", "unknown")


async def test_a_failed_channel_is_tried_again_alone(worker_db, booked, email, push):
    email.side_effect = [EmailSendError("down", 500), {"id": "x"}]
    assert await _run() == {"due": 1, "partial": 1}
    assert (await _states(worker_db))[72] == ("pending", "email_failed")
    assert await _run() == {"due": 1, "sent": 1}
    assert (email.await_count, push.await_count) == (2, 1)
    assert len({call.kwargs["idempotency_key"] for call in email.await_args_list}) == 1
    row = (await _rows(worker_db))[72]
    assert row.email_sent_at and row.push_sent_at


async def test_one_channel_is_enough_when_the_other_keeps_failing(worker_db, booked, email, push):
    push.side_effect = ExpoPushError("down")
    assert [await _run() for _ in range(4)] == [
        {"due": 1, "partial": 1},
        {"due": 1, "partial": 1},
        {"due": 1, "sent": 1},
        {"due": 0},
    ]
    assert (email.await_count, push.await_count) == (1, 3)
    assert (await _states(worker_db))[72] == ("sent", "push_refused")


@pytest.mark.parametrize("answer", [ExpoPushUnanswered("slow"), []])
async def test_a_push_nobody_answered_about_is_repeated_a_few_times(worker_db, booked, email, push, answer):
    await _change(worker_db, User, email_notifications_enabled=False)
    push.side_effect = [answer, [{"status": "ok"}]]
    assert await _run() == {"due": 1, "partial": 1}
    assert (await _states(worker_db))[72] == ("pending", "push_unanswered")
    assert await _run() == {"due": 1, "sent": 1}
    assert await _states(worker_db) == {72: ("sent", None), 24: ("pending", None)}


async def test_a_push_never_answered_about_stops_after_three(worker_db, booked, push):
    await _change(worker_db, User, email_notifications_enabled=False)
    push.side_effect = ExpoPushUnanswered("slow")
    for _ in range(5):
        await _run()
    assert push.await_count == 3
    row = (await _rows(worker_db))[72]
    assert (row.status.value, row.reason, row.push_sent_at) == ("sent", "push_unanswered", None)


async def test_the_email_is_still_tried_after_giving_up_on_the_push(worker_db, booked, email, push):
    email.side_effect = EmailSendError("down", status_code=500)
    push.side_effect = ExpoPushUnanswered("slow")
    assert [await _run() for _ in range(5)] == [{"due": 1, "partial": 1}] * 5
    assert (email.await_count, push.await_count) == (5, 3)
    assert (await _states(worker_db))[72] == ("pending", "email_failed, push_unanswered")
    email.side_effect = None
    assert await _run() == {"due": 1, "sent": 1}
    assert await _run() == {"due": 0}
    assert (email.await_count, push.await_count) == (6, 3)


async def test_when_nothing_gets_through_it_is_tried_until_the_deadline(worker_db, booked, clock, email, push, caplog):
    clock.now = CUTOFF - timedelta(hours=24)
    email.side_effect, push.side_effect = EmailSendError("down", 500), ExpoPushError("down")
    await _run()
    for _ in range(5):
        assert await _run() == {"due": 1, "failed": 1}
    clock.now = CUTOFF
    assert await _run() == {"due": 1, "missed": 1}
    assert (await _states(worker_db))[24] == ("missed", "email_failed, push_refused")


async def test_one_that_got_through_in_part_is_not_missed(worker_db, booked, clock, email):
    clock.now = CUTOFF - timedelta(hours=24)
    email.side_effect = EmailSendError("down", 500)
    assert await _run() == {"due": 2, "skipped": 1, "partial": 1}
    clock.now = CUTOFF
    assert await _run() == {"due": 1, "sent": 1}


async def test_an_email_resend_already_took_counts(worker_db, booked, email):
    """The trip was renamed after a first try whose answer was lost, so the same key has other words."""
    email.side_effect = EmailSendError("reused", 409)
    assert await _run() == {"due": 1, "sent": 1}


@pytest.mark.parametrize(
    ("status", "codes", "person"),
    [(403, None, True), (429, None, False), (500, None, False), (None, ["MessageTooBig"], True),
     (None, ["MessageRateExceeded"], False), (None, None, False)],
)  # fmt: skip
def test_only_a_refusal_that_needs_a_person_alerts(status, codes, person):
    error = EmailSendError("no", status)
    if status:
        error.__cause__ = httpx.HTTPStatusError("no", request=None, response=httpx.Response(status))
    assert reminders._needs_a_person(error, codes) is person
    assert reminders._needs_a_person(EmailConfigError("placeholder"), None)


async def test_a_phone_that_refuses_it_has_not_got_it(worker_db, booked, email, push):
    await _change(worker_db, User, email_notifications_enabled=False)
    push.side_effect = [[{"status": "error", "details": {"error": "MessageRateExceeded"}}]]
    assert await _run() == {"due": 1, "failed": 1}
    push.side_effect = [[{"status": "error", "details": {"error": "DeviceNotRegistered"}}]]
    assert await _run() == {"due": 1, "failed": 1}
    assert await _run() == {"due": 1, "no_channel": 1}  # The dead phone was forgotten.
    assert not email.await_count


async def test_with_every_channel_off_it_waits_and_is_a_warning_at_the_end(
    worker_db, booked, clock, email, push, caplog
):
    async with worker_db() as session:
        await set_feature_flag(session, FeatureFlags.EMAIL_NOTIFICATIONS, False)
    await _change(worker_db, User, push_notifications_enabled=False)
    clock.now = CUTOFF - timedelta(hours=24)
    assert await _run() == {"due": 2, "skipped": 1, "no_channel": 1}
    clock.now = CUTOFF
    assert await _run() == {"due": 1, "missed": 1}
    assert not email.await_count and not push.await_count
    [missed] = [record for record in caplog.records if getattr(record, "event", "") == "reminders.cancellation.missed"]
    assert (missed.levelno, missed.reason) == (logging.WARNING, "no_channel")


async def test_the_reviewers_made_up_address_gets_no_email(worker_db, booked, email, push, monkeypatch):
    monkeypatch.setattr(reminders, "is_review_email", lambda _address: True)
    assert await _run() == {"due": 1, "sent": 1}
    assert (email.await_count, push.await_count) == (0, 1)


async def test_an_account_turned_off_gets_nothing(worker_db, booked, email, push):
    await _change(worker_db, User, approved=False)
    assert await _run() == {"due": 1, "skipped": 1}
    assert not email.await_count and not push.await_count


async def test_an_edit_after_the_claim_calls_it_off(worker_db, booked, email, push, monkeypatch):
    claim = reminders._claim

    async def claim_then_removed(*args):
        taken = await claim(*args)
        async with worker_db() as session:
            for row in (await session.execute(select(CancellationReminder))).scalars():
                await session.delete(row)
            await session.commit()
        return taken

    monkeypatch.setattr(reminders, "_claim", claim_then_removed)
    assert await _run() == {"due": 1, "busy": 1}
    assert not email.await_count and not push.await_count


async def test_a_claim_keeps_other_runs_away_until_it_was_cut_off(worker_db, booked, clock, email):
    await _change(worker_db, CancellationReminder, claimed_by=uuid.uuid4(), claimed_at=clock.now)
    assert await _run() == {"due": 1, "busy": 1}
    clock.now += timedelta(minutes=5)
    assert await _run() == {"due": 1, "sent": 1}
    assert email.await_count == 1


async def test_one_that_breaks_stops_none_of_the_others(worker_db, booked, clock, email, monkeypatch):
    clock.now = CUTOFF - timedelta(hours=20)
    load = reminders._load
    monkeypatch.setattr(reminders, "_load", AsyncMock(side_effect=[KeyError("odd"), "skipped"]))
    assert await _run() == {"due": 2, "failed": 1, "skipped": 1}
    monkeypatch.setattr(reminders, "_load", load)
    clock.now += timedelta(minutes=5)
    assert await _run() == {"due": 2, "skipped": 1, "late": 1}


async def test_the_workflow_runs_the_activity_once(monkeypatch):
    run = AsyncMock(return_value={"due": 0})
    monkeypatch.setattr(workflow_module.workflow, "execute_activity", run)
    assert await workflow_module.SendCancellationRemindersWorkflow().run() == {"due": 0}
    assert run.await_args.args == (reminders.send_cancellation_reminders_activity,)
    assert run.await_args.kwargs["retry_policy"].maximum_attempts == 1


async def test_the_schedule_runs_every_five_minutes():
    client = AsyncMock()
    await schedule_bootstrap.ensure_reminders_schedule(client)
    schedule_id, schedule = client.create_schedule.await_args.args
    assert schedule_id == "send-cancellation-reminders"
    assert schedule.action.workflow == "SendCancellationRemindersWorkflow"
    assert schedule.spec.cron_expressions == ["*/5 * * * *"]
