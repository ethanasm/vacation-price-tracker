"""Send the hotel cancellation reminders that are due.

A schedule runs this every five minutes, and the next run is the retry. Each reminder
is claimed in its own row before it is sent, and everything that could call it off (an
edit, an opt-out, an account turned off, a later reminder, the deadline itself) is read
after the claim. No price is looked up.

Missing one can cost the user a hotel night, so a reminder that reached nobody is tried
until the deadline. Each open channel is tracked on its own: one that failed while the other
got through, and a push Expo never answered about, get ``_PARTIAL_TRIES`` runs. Giving up on the
push doesn't give up on the email. A send cut off in the middle is sent again. Resend drops a second email by its key; Expo has no such key, so
a phone can get a reminder more than once.
"""

import asyncio
import logging
import uuid
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import StrEnum

from app.clients.email import EmailConfigError, EmailError, EmailSendError, ResendClient
from app.core.admission import may_use_app
from app.core.config import settings
from app.core.constants import ReminderStatus
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.core.review_access import is_review_email
from app.core.security import make_unsubscribe_token
from app.db.session import AsyncSessionLocal
from app.models.device_token import DeviceToken
from app.models.hotel_cancellation import CancellationReminder, HotelCancellation
from app.models.trip import Trip
from app.models.trip_purchase import TripPurchase
from app.models.user import User
from app.services.accounts import as_utc
from app.services.email_render import render_cancellation_reminder
from app.services.hotel_cancellation import cutoff_words
from sqlalchemy import or_, update
from sqlmodel import select
from temporalio import activity

from worker.activities.notifications import (
    _dead_tokens_from_tickets,
    _prune_dead_tokens,
    _push_message,
    _ticket_errors,
)
from worker.clients.expo_push import ExpoPushClient, ExpoPushError, ExpoPushMessage, ExpoPushUnanswered

logger = logging.getLogger(__name__)

#: The most one reminder may take. A claim older than ``_CLAIM_LASTS`` was cut off.
_REMINDER_TAKES = 60.0
_CLAIM_LASTS = timedelta(minutes=2)
#: Sent this long after it was due, a reminder counts as late.
_LATE = timedelta(minutes=15)

#: How many runs may end with one channel through and the other not, or with a push Expo never answered about.
_PARTIAL_TRIES = 3

_NO_CHANNEL = "no_channel"


class _Push(StrEnum):
    TAKEN = "taken"
    #: Expo may have it. Asking again could repeat it.
    UNANSWERED = "unanswered"
    REFUSED = "refused"


@dataclass(frozen=True)
class _Reminder:
    """What one claimed reminder says, and to whom."""

    id: uuid.UUID
    user_id: uuid.UUID
    trip_id: uuid.UUID
    trip_name: str
    hotel: str
    cutoff: str
    due_at: datetime
    email: str | None
    devices: list[DeviceToken]
    #: What earlier runs got through on.
    emailed_at: datetime | None
    pushed_at: datetime | None
    partial_tries: int


@activity.defn
async def send_cancellation_reminders_activity() -> dict[str, int]:
    """Send each due reminder. One that fails is due again at the next run and stops none of the others."""
    async with AsyncSessionLocal() as session:
        due = (
            (
                await session.execute(
                    select(CancellationReminder.id)
                    .where(
                        CancellationReminder.status == ReminderStatus.PENDING,
                        CancellationReminder.due_at <= datetime.now(UTC),
                    )
                    .order_by(CancellationReminder.due_at)
                )
            )
            .scalars()
            .all()
        )
    outcomes: Counter[str] = Counter()
    for reminder_id in due:
        activity.heartbeat()
        try:
            async with asyncio.timeout(_REMINDER_TAKES):
                outcomes[await _remind(reminder_id)] += 1
        except Exception as exc:  # One odd reminder must not stop the rest. Its claim runs out by the next run.
            outcomes["failed"] += 1
            logger.warning(
                "A cancellation reminder could not be sent",
                exc_info=exc,
                extra={"event": "reminders.cancellation.failed", "reminder_id": str(reminder_id)},
            )
    if due:
        logger.info(
            "Cancellation reminders handled",
            extra={"event": "reminders.cancellation.run", "due": len(due), **outcomes},
        )
    return {"due": len(due), **outcomes}


async def _remind(reminder_id: uuid.UUID) -> str:
    """Handle one due reminder. Returns what became of it, for the run's count."""
    claim = uuid.uuid4()
    if not await _claim(reminder_id, claim):
        return "busy"  # Another run has it, or the user just changed it.
    reminder = await _load(reminder_id, claim)
    if not isinstance(reminder, _Reminder):
        return reminder
    if reminder.email is None and not reminder.devices:
        await _close(reminder_id, claim, reason=_NO_CHANNEL, claimed_by=None, claimed_at=None)
        return _NO_CHANNEL

    emailed_at, pushed_at = reminder.emailed_at, reminder.pushed_at
    left: list[str] = []
    push = None
    if reminder.email is not None and emailed_at is None:
        if await _send_email(reminder):
            emailed_at = datetime.now(UTC)
        else:
            left.append("email_failed")
    if reminder.devices and pushed_at is None:
        given_up = reminder.partial_tries >= _PARTIAL_TRIES
        push = _Push.UNANSWERED if given_up else await _send_push(reminder)
        if push is _Push.TAKEN:
            pushed_at = datetime.now(UTC)
        else:
            left.append(f"push_{push.value}")

    got_through = bool(emailed_at or pushed_at)
    unanswered = push is _Push.UNANSWERED
    tries = min(reminder.partial_tries + (got_through or unanswered), _PARTIAL_TRIES)
    # A push that may have arrived is enough only when there is no email to keep trying.
    enough = got_through or (unanswered and reminder.email is None)
    done = enough and (not left or tries == _PARTIAL_TRIES)
    values = {
        "email_sent_at": emailed_at,
        "push_sent_at": pushed_at,
        "partial_tries": tries,
        "reason": ", ".join(left) or None,
    }
    if not done:
        await _close(reminder_id, claim, **values, claimed_by=None, claimed_at=None)
        return "partial" if got_through or unanswered else "failed"
    await _close(reminder_id, claim, **values, status=ReminderStatus.SENT)
    now = datetime.now(UTC)
    late = now - reminder.due_at > _LATE
    logger.info(
        "Sent a cancellation reminder",
        extra={
            "event": "reminders.cancellation.sent",
            "trip_id": str(reminder.trip_id),
            "user_id": str(reminder.user_id),
            "email": emailed_at is not None,
            "push": pushed_at is not None,
            "reason": values["reason"],
            "late": late,
        },
    )
    return "late" if late else "sent"


async def _claim(reminder_id: uuid.UUID, claim: uuid.UUID) -> bool:
    now = datetime.now(UTC)
    async with AsyncSessionLocal() as session:
        claimed = await session.execute(
            update(CancellationReminder)
            .where(
                CancellationReminder.id == reminder_id,
                CancellationReminder.status == ReminderStatus.PENDING,
                or_(CancellationReminder.claimed_at.is_(None), CancellationReminder.claimed_at < now - _CLAIM_LASTS),
            )
            .values(claimed_by=claim, claimed_at=now)
        )
        await session.commit()
        return bool(claimed.rowcount)


async def _close(reminder_id: uuid.UUID, claim: uuid.UUID, **values: object) -> None:
    """Record what became of a claimed reminder. Nothing to record once an edit has deleted it."""
    async with AsyncSessionLocal() as session:
        await session.execute(
            update(CancellationReminder)
            .where(CancellationReminder.id == reminder_id, CancellationReminder.claimed_by == claim)
            .values(**values)
        )
        await session.commit()


async def _load(reminder_id: uuid.UUID, claim: uuid.UUID) -> _Reminder | str:
    """The claimed reminder as it stands now, or what became of it when it is not to be sent."""
    now = datetime.now(UTC)
    async with AsyncSessionLocal() as session:
        found = (
            await session.execute(
                select(CancellationReminder, HotelCancellation, TripPurchase, Trip, User)
                .join(HotelCancellation, HotelCancellation.id == CancellationReminder.cancellation_id)
                .join(TripPurchase, TripPurchase.id == HotelCancellation.purchase_id)
                .join(Trip, Trip.id == HotelCancellation.trip_id)
                .join(User, User.id == Trip.user_id)
                .where(CancellationReminder.id == reminder_id)
            )
        ).first()
        if found is None:
            return "busy"  # Changed or removed since the claim.
        row, cancellation, purchase, trip, user = found
        later = (
            await session.execute(
                select(CancellationReminder.id)
                .where(
                    CancellationReminder.cancellation_id == cancellation.id,
                    CancellationReminder.due_at > row.due_at,
                    CancellationReminder.due_at <= now,
                )
                .limit(1)
            )
        ).first()
        email = await _email_address(session, user)
        devices = await _devices(session, user)

    over = as_utc(cancellation.cutoff_at) <= now
    if (later is not None or over) and (row.email_sent_at or row.push_sent_at):
        await _close(row.id, claim, status=ReminderStatus.SENT)
        return "sent"  # The channel still missing has run out of time.
    if later is not None:
        return await _skip(row, claim, "later_one_due")
    if not may_use_app(email=user.email, approved=user.approved):
        return await _skip(row, claim, "account_off")
    if over:
        return await _miss(row, claim)
    return _Reminder(
        id=row.id,
        user_id=user.id,
        trip_id=trip.id,
        trip_name=trip.name,
        hotel=purchase.label,
        cutoff=cutoff_words(cancellation),
        due_at=as_utc(row.due_at),
        email=email,
        devices=devices,
        emailed_at=row.email_sent_at,
        pushed_at=row.push_sent_at,
        partial_tries=row.partial_tries,
    )


async def _skip(row: CancellationReminder, claim: uuid.UUID, reason: str) -> str:
    await _close(row.id, claim, status=ReminderStatus.SKIPPED, reason=reason)
    return "skipped"


async def _miss(row: CancellationReminder, claim: uuid.UUID) -> str:
    """The deadline passed unannounced. Someone may have lost money, unless nothing of theirs was switched on."""
    reason = row.reason or "unknown"  # No run got as far as an answer.
    await _close(row.id, claim, status=ReminderStatus.MISSED, reason=reason)
    unreachable = reason == _NO_CHANNEL
    logger.log(
        logging.WARNING if unreachable else logging.ERROR,
        "A cancellation reminder was not sent before its deadline",
        extra={
            "event": "reminders.cancellation.missed",
            "trip_id": str(row.trip_id),
            "reason": reason,
            "alert": "action" if unreachable else "urgent",
        },
    )
    return "missed"


async def _email_address(session, user: User) -> str | None:
    """Where to email the user, or None when email is off for the app or for them."""
    if not await is_feature_enabled(session, FeatureFlags.EMAIL_NOTIFICATIONS):
        return None
    if not user.email_notifications_enabled or not user.email or is_review_email(user.email):
        return None
    return user.email


async def _devices(session, user: User) -> list[DeviceToken]:
    if not user.push_notifications_enabled or not await is_feature_enabled(session, FeatureFlags.PUSH_NOTIFICATIONS):
        return []
    return list((await session.execute(select(DeviceToken).where(DeviceToken.user_id == user.id))).scalars().all())


async def _send_email(reminder: _Reminder) -> bool:
    unsubscribe_url = (
        f"{settings.backend_url.rstrip('/')}/v1/notifications/unsubscribe"
        f"?token={make_unsubscribe_token(str(reminder.user_id))}"
    )
    subject, html = render_cancellation_reminder(
        hotel=reminder.hotel,
        trip=reminder.trip_name,
        cutoff=reminder.cutoff,
        trip_url=f"{settings.frontend_url.rstrip('/')}/trips/{reminder.trip_id}",
        unsubscribe_url=unsubscribe_url,
        physical_address=settings.email_physical_address,
    )
    try:
        await ResendClient().send(
            to=reminder.email or "",
            subject=subject,
            html=html,
            headers={
                "List-Unsubscribe": f"<{unsubscribe_url}>",
                "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            },
            idempotency_key=f"cancellation-reminder-{reminder.id}",
        )
    except EmailError as exc:
        if isinstance(exc, EmailSendError) and exc.status_code == 409:
            return True  # An earlier try with this key got through, and the trip was renamed since.
        _log_refused(reminder, "email", exc)
        return False
    return True


async def _send_push(reminder: _Reminder) -> _Push:
    """What Expo said. Taken once it accepted the reminder for one phone."""
    messages = [_message(device, reminder) for device in reminder.devices]
    try:
        tickets = await ExpoPushClient().send(messages)
    except ExpoPushError as exc:
        _log_refused(reminder, "push", exc)
        return _Push.UNANSWERED if isinstance(exc, ExpoPushUnanswered) else _Push.REFUSED
    await _prune_dead_tokens(_dead_tokens_from_tickets(messages, tickets))
    errors = _ticket_errors(tickets)
    refused = sorted({code for code in errors if code != "DeviceNotRegistered"})
    if refused:
        _log_refused(reminder, "push", None, refused)
    if any(isinstance(ticket, dict) and ticket.get("status") == "ok" for ticket in tickets):
        return _Push.TAKEN
    return _Push.REFUSED if len(errors) == len(messages) else _Push.UNANSWERED


def _message(device: DeviceToken, reminder: _Reminder) -> ExpoPushMessage:
    message = _push_message(
        device,
        "Free cancellation ends soon",
        f"{reminder.hotel}: cancel by {reminder.cutoff} if your plans changed.",
        reminder.trip_id,
    )
    message.pop("categoryId", None)  # Its buttons are about prices.
    return message


def _needs_a_person(exc: Exception | None, codes: list[str] | None) -> bool:
    """Whether trying again can't help: a wrong key or sender, or a message the service won't take."""
    if isinstance(exc, EmailConfigError):
        return True
    answer = getattr(exc.__cause__, "response", None) if exc else None
    if answer is not None:
        return 400 <= answer.status_code < 500 and answer.status_code not in (408, 429)
    return any(code != "MessageRateExceeded" for code in codes or [])


def _log_refused(reminder: _Reminder, channel: str, exc: Exception | None, codes: list[str] | None = None) -> None:
    logger.warning(
        "A cancellation reminder was refused",
        exc_info=exc,
        extra={
            "event": "reminders.cancellation.refused",
            "channel": channel,
            "trip_id": str(reminder.trip_id),
            "user_id": str(reminder.user_id),
            "error_codes": codes,
            "alert": "action" if _needs_a_person(exc, codes) else None,
        },
    )
