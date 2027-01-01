import datetime as dt
import uuid
from functools import cache
from typing import Literal
from zoneinfo import available_timezones

from pydantic import BaseModel, Field, field_validator

from app.core.constants import ReminderStatus

#: No booking is this far off, and a date near the end of the calendar can't be moved between time zones.
_FURTHEST = dt.timedelta(days=3 * 365)


@cache
def _zones() -> frozenset[str]:
    # A place, because the reminder names it: no "localtime", no "EST", and no "Etc/GMT+5", which is UTC-5.
    return frozenset(name for name in available_timezones() if "/" in name and not name.startswith("Etc/")) | {"UTC"}


class CancellationUpdate(BaseModel):
    """Until when the booked hotel can be cancelled for free, as the user read it on the booking."""

    date: dt.date = Field(description="The last day, where the hotel is")
    time: dt.time = Field(description="The time that day, where the hotel is, as HH:MM")
    time_zone: str = Field(max_length=64, description="The hotel's IANA time zone, such as Europe/Berlin")
    repeated_time: Literal["first", "second"] | None = Field(
        default=None, description="Which one is meant, for a time that comes twice the night the clocks go back"
    )
    remind: bool = Field(description="Whether to remind the user 72 and 24 hours before")
    revision: uuid.UUID | None = Field(
        default=None, description="The revision this edit was made from, or the purchase's `cancellation_revision` after a removal. "
        "None only when none was ever saved",
    )

    @field_validator("date")
    @classmethod
    def validate_date(cls, v: dt.date) -> dt.date:
        today = dt.datetime.now(dt.UTC).date()
        if not dt.date(2020, 1, 1) <= v <= today + _FURTHEST:
            raise ValueError("date must be within three years")
        return v

    @field_validator("time")
    @classmethod
    def validate_time(cls, v: dt.time) -> dt.time:
        if v.tzinfo is not None or v.second or v.microsecond:
            raise ValueError("time must be hours and minutes alone; the zone goes in time_zone")
        return v

    @field_validator("time_zone")
    @classmethod
    def validate_time_zone(cls, v: str) -> str:
        if v not in _zones():
            raise ValueError("time_zone must be an IANA name such as Europe/Berlin")
        return v


class ReminderOut(BaseModel):
    hours_before: int
    due_at: dt.datetime
    status: ReminderStatus


class HotelCancellationOut(BaseModel):
    purchase_id: uuid.UUID
    date: dt.date
    time: dt.time
    time_zone: str
    repeated_time: Literal["first", "second"] | None = None
    cutoff_at: dt.datetime = Field(description="The same moment in UTC")
    remind: bool
    revision: uuid.UUID
    reminders: list[ReminderOut] = Field(description="The ones still to come, and what became of the others")
