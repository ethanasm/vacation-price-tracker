import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel, Field

from app.schemas.trip import TripCreate

DraftSource = Literal["vpt", "pinpoints", "pinpoints_ios"]


class DraftCreate(TripCreate):
    """A trip to price before tracking it."""

    source: DraftSource = "vpt"
    expires_at: AwareDatetime | None = Field(
        default=None,
        description="When a draft from Pinpoints ends, counted from its arrival. Never later than the server's own limit.",
    )


class DraftOut(BaseModel):
    """The trip being reviewed. Its flights, hotels and prices are at ``/v1/trips/{trip_id}``."""

    trip_id: uuid.UUID
    name: str
    source: DraftSource
    origin_airport: str
    destination_code: str
    depart_date: date
    return_date: date | None
    track_flights: bool
    track_hotels: bool
    created_at: datetime
    expires_at: datetime
    check: Literal["running", "done", "failed", "not_started"] = Field(
        description=(
            "Where the price check for the trip as it is now stands. ``not_started``: today's searches are used up, "
            "so its first prices come with the daily check once it is tracked."
        )
    )


class DraftTrack(BaseModel):
    pause_trip_id: uuid.UUID | None = Field(
        default=None, description="A trip to pause in the same step, to make room. Nothing changes unless both work."
    )


class PausedTrip(BaseModel):
    id: uuid.UUID
    name: str


class DraftTracked(BaseModel):
    trip_id: uuid.UUID
    name: str
    #: False when it was already tracked: a second tap, or another device.
    created: bool
    paused: PausedTrip | None = None
