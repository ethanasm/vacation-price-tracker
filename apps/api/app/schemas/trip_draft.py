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
    continues: uuid.UUID | None = Field(
        default=None,
        description="A draft of VPT's own that ended. It is opened again with this form, and its picks are kept or named.",
    )


class DroppedPick(BaseModel):
    """A flight or hotel that was picked and that an edit let go."""

    leg_id: uuid.UUID | None = Field(description="The flight it was picked for. None for the hotel.")
    label: str
    filled_with: str | None = Field(
        default=None, description="What came in its place with a flight picked since. Still to be agreed to."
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
    dropped_picks: list[DroppedPick] = Field(
        default_factory=list,
        description="Picks an edit let go. Name them: the trip can't be tracked until each has an answer.",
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
