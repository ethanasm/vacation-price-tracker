"""A booked hotel's free cancellation deadline, and when to remind about it.

The user types what the booking says: a day, a time and the hotel's time zone. The
reminders are 72 and 24 hours of elapsed time before that moment, so a clock change
in between moves the hour on the wall and not the notice given.
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import ReminderStatus
from app.core.errors import (
    CancellationChanged,
    CancellationRemindersOff,
    CutoffPassed,
    LocalTimeRepeated,
    LocalTimeSkipped,
    PurchaseNotFound,
)
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.models.hotel_cancellation import CancellationReminder, HotelCancellation
from app.models.trip_purchase import TripPurchase
from app.schemas.hotel_cancellation import CancellationUpdate, HotelCancellationOut, ReminderOut
from app.services.accounts import as_utc

REMIND_HOURS = (72, 24)


def cutoff_moment(local: datetime, time_zone: str, repeated_time: str | None) -> tuple[datetime, str | None]:
    """The moment ``local`` means in ``time_zone``, in UTC, and ``repeated_time`` if it was needed to tell.

    The night the clocks go forward skips an hour, and the night they go back has
    one twice. Neither is guessed: the first is refused, the second has to be told apart.
    """
    zone = ZoneInfo(time_zone)
    first = local.replace(tzinfo=zone, fold=0)
    second = local.replace(tzinfo=zone, fold=1)
    if first.utcoffset() == second.utcoffset():
        return first.astimezone(UTC), None
    if first.astimezone(UTC).astimezone(zone).replace(tzinfo=None) != local:
        raise LocalTimeSkipped()
    if repeated_time is None:
        raise LocalTimeRepeated()
    return (second if repeated_time == "second" else first).astimezone(UTC), repeated_time


def cutoff_words(row: HotelCancellation) -> str:
    """``Sat, Sep 18 at 6:00 PM, Berlin time``: the deadline as the booking states it."""
    local = row.cutoff_local
    place = row.time_zone.rsplit("/", 1)[-1].replace("_", " ")
    clock = f"{local.hour % 12 or 12}:{local:%M %p}"
    if row.repeated_time:
        clock += f" ({as_utc(row.cutoff_at).astimezone(ZoneInfo(row.time_zone)):%Z})"
    return f"{local:%a, %b} {local.day} at {clock}, {place if place == 'UTC' else place + ' time'}"


def reminder_times(cutoff_at: datetime, now: datetime) -> list[tuple[int, datetime]]:
    """The reminders still ahead, as hours before the cutoff and when each is due."""
    due = [(hours, cutoff_at - timedelta(hours=hours)) for hours in REMIND_HOURS]
    return [(hours, at) for hours, at in due if at > now]


async def _hotel_purchase(db: AsyncSession, trip_id: uuid.UUID, purchase_id: uuid.UUID) -> TripPurchase:
    # Locked, so that of two saves at once the second sees what the first wrote.
    row = (
        await db.execute(
            select(TripPurchase)
            .where(TripPurchase.id == purchase_id, TripPurchase.trip_id == trip_id, TripPurchase.kind == "hotel")
            .with_for_update()
        )
    ).scalar_one_or_none()
    if row is None:
        raise PurchaseNotFound()
    return row


async def _of_purchase(db: AsyncSession, purchase_id: uuid.UUID) -> HotelCancellation | None:
    return (
        await db.execute(select(HotelCancellation).where(HotelCancellation.purchase_id == purchase_id))
    ).scalar_one_or_none()


async def _drop_pending(db: AsyncSession, cancellation_id: uuid.UUID) -> None:
    await db.execute(
        delete(CancellationReminder).where(
            CancellationReminder.cancellation_id == cancellation_id,
            CancellationReminder.status == ReminderStatus.PENDING,
        )
    )


async def save_cancellation(
    db: AsyncSession, trip_id: uuid.UUID, purchase_id: uuid.UUID, wanted: CancellationUpdate, now: datetime
) -> HotelCancellation:
    """Save the deadline the user confirmed and write its reminders. Commits.

    Sending the same thing twice changes nothing, so a client that lost the answer may
    repeat itself. Anything else needs the ``revision`` the client last read, also after a
    removal: a first save that arrives again must not bring back what was removed. With the
    flag off no deadline can be added, and one saved before can still be changed.
    """
    purchase = await _hotel_purchase(db, trip_id, purchase_id)
    try:
        row = await write_cancellation(db, purchase, wanted, now)
        await db.commit()
    except IntegrityError as exc:
        # The purchase was undone, or another save came first.
        await db.rollback()
        raise CancellationChanged() from exc
    return row


async def write_cancellation(
    db: AsyncSession, purchase: TripPurchase, wanted: CancellationUpdate, now: datetime
) -> HotelCancellation:
    """``save_cancellation`` without the commit, for a purchase and its deadline saved as one."""
    row = await _of_purchase(db, purchase.id)
    if row is None and not await is_feature_enabled(db, FeatureFlags.HOTEL_CANCELLATION_REMINDERS):
        raise CancellationRemindersOff()

    local = datetime.combine(wanted.date, wanted.time)
    cutoff_at, repeated_time = cutoff_moment(local, wanted.time_zone, wanted.repeated_time)
    moved = row is None or as_utc(row.cutoff_at) != cutoff_at
    saved = (row.cutoff_local, row.time_zone, row.repeated_time, row.remind) if row else None
    if row is not None and saved == (local, wanted.time_zone, repeated_time, wanted.remind):
        return row
    if wanted.revision != (row.revision if row else purchase.cancellation_revision):
        raise CancellationChanged()
    if moved and cutoff_at <= now:
        raise CutoffPassed()

    reschedule = moved or row is None or row.remind != wanted.remind
    if row is None:
        row = HotelCancellation(trip_id=purchase.trip_id, purchase_id=purchase.id)
    row.cutoff_local = local
    row.time_zone = wanted.time_zone
    row.repeated_time = repeated_time
    row.cutoff_at = cutoff_at
    row.remind = wanted.remind
    row.revision = purchase.cancellation_revision = uuid.uuid4()
    db.add(row)
    await db.flush()
    if reschedule:
        await _drop_pending(db, row.id)
        if row.remind:
            for hours, due_at in reminder_times(cutoff_at, now):
                db.add(
                    CancellationReminder(
                        trip_id=purchase.trip_id, cancellation_id=row.id, hours_before=hours, due_at=due_at
                    )
                )
    return row


async def remove_cancellation(
    db: AsyncSession, trip_id: uuid.UUID, purchase_id: uuid.UUID, revision: uuid.UUID
) -> bool:
    """Forget the deadline that ``revision`` names and every reminder. Commits. Whether there was one.

    A removal that arrives again finds nothing, or a deadline saved since, which stays.
    """
    purchase = await _hotel_purchase(db, trip_id, purchase_id)
    row = await _of_purchase(db, purchase_id)
    if row is None:
        return False
    if row.revision != revision:
        raise CancellationChanged()
    # A new one, so that an edit or opt-in still on its way from the deadline just removed is refused.
    purchase.cancellation_revision = uuid.uuid4()
    # By hand as well as by the foreign key, which the tests' SQLite does not enforce.
    await db.execute(delete(CancellationReminder).where(CancellationReminder.cancellation_id == row.id))
    await db.delete(row)
    await db.commit()
    return True


async def cancellation_out(db: AsyncSession, row: HotelCancellation) -> HotelCancellationOut:
    reminders = (
        (
            await db.execute(
                select(CancellationReminder)
                .where(CancellationReminder.cancellation_id == row.id)
                .order_by(CancellationReminder.due_at)
            )
        )
        .scalars()
        .all()
    )
    return HotelCancellationOut(
        purchase_id=row.purchase_id,
        date=row.cutoff_local.date(),
        time=row.cutoff_local.time(),
        time_zone=row.time_zone,
        repeated_time=row.repeated_time,  # type: ignore[arg-type]
        cutoff_at=as_utc(row.cutoff_at),
        remind=row.remind,
        revision=row.revision,
        reminders=[
            ReminderOut(hours_before=each.hours_before, due_at=as_utc(each.due_at), status=each.status)
            for each in reminders
        ],
    )


async def trip_cancellation(db: AsyncSession, purchases: Sequence[TripPurchase]) -> HotelCancellationOut | None:
    """The deadline of the trip's booked hotel, when the user saved one."""
    hotel = next((purchase for purchase in purchases if purchase.kind == "hotel"), None)
    row = await _of_purchase(db, hotel.id) if hotel else None
    return await cancellation_out(db, row) if row else None
