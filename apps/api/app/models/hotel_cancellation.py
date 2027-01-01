import uuid
from datetime import datetime

from sqlalchemy import Column, DateTime, ForeignKey, Index, SmallInteger, String, Text, UniqueConstraint
from sqlalchemy.sql import func
from sqlmodel import Field, SQLModel

from app.core.constants import ReminderStatus
from app.models.enum_column import varchar_enum


class HotelCancellation(SQLModel, table=True):
    """Until when a booked hotel can be cancelled for free, as the user confirmed it.

    Kept the way the booking states it (``cutoff_local`` in ``time_zone``) and as the
    moment it means (``cutoff_at``). A seller's listing never fills this in: listings
    give a day without a time. One per purchase; undoing the purchase removes it.
    """

    __tablename__ = "hotel_cancellations"

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), nullable=False, index=True)
    )
    purchase_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("trip_purchases.id", ondelete="CASCADE"), nullable=False, unique=True)
    )
    cutoff_local: datetime = Field(sa_column=Column(DateTime(timezone=False), nullable=False))
    time_zone: str = Field(sa_column=Column(String(64), nullable=False))
    #: "first" or "second", only for a time the clocks pass twice that night.
    repeated_time: str | None = Field(default=None, sa_column=Column(String(6), nullable=True))
    cutoff_at: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False))
    remind: bool = Field(nullable=False)
    #: New on every save. A client sends back the one it read, so an old screen can't undo a newer edit.
    revision: uuid.UUID = Field(default_factory=uuid.uuid4, nullable=False)
    created_at: datetime = Field(
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    )
    updated_at: datetime = Field(
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)
    )


class CancellationReminder(SQLModel, table=True):
    """One reminder before a hotel's cutoff: what is due, and what became of it.

    Only times still ahead are written. An edit deletes the pending ones and writes
    new ones; the ones already sent stay as the record. The worker claims a row
    before it sends, so two runs can't both send it.
    """

    __tablename__ = "cancellation_reminders"
    __table_args__ = (
        UniqueConstraint("cancellation_id", "due_at", name="uq_cancellation_reminders_due"),
        Index("ix_cancellation_reminders_status_due", "status", "due_at"),
    )

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), nullable=False, index=True)
    )
    cancellation_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("hotel_cancellations.id", ondelete="CASCADE"), nullable=False)
    )
    hours_before: int = Field(sa_column=Column(SmallInteger, nullable=False))
    due_at: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False))
    status: ReminderStatus = Field(
        default=ReminderStatus.PENDING, sa_column=varchar_enum(ReminderStatus, server_default="pending")
    )
    #: Why it is not sent: the last failed try while pending, or what closed it.
    reason: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    #: Runs that got through on one channel only, or may have. After a few of them it is closed as sent.
    partial_tries: int = Field(default=0, sa_column=Column(SmallInteger, server_default="0", nullable=False))
    claimed_by: uuid.UUID | None = Field(default=None, nullable=True)
    claimed_at: datetime | None = Field(default=None, sa_column=Column(DateTime(timezone=True), nullable=True))
    email_sent_at: datetime | None = Field(default=None, sa_column=Column(DateTime(timezone=True), nullable=True))
    push_sent_at: datetime | None = Field(default=None, sa_column=Column(DateTime(timezone=True), nullable=True))
    created_at: datetime = Field(
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    )
