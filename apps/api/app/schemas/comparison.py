"""What a client sends and gets for a comparison of dates."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, ValidationError, model_validator

from app.core.constants import StopsMode
from app.schemas.trip import SAME_AIRPORT, FlightPrefs, NotificationPrefs
from app.services.compare_weeks import Comparison, HotelWish, WeekSearch

AIRPORT = r"^[A-Z]{3}$"


class ComparisonCreate(BaseModel):
    """A round trip of ``nights`` nights, leaving on any day from ``first_day`` to ``last_day``."""

    origin: str = Field(pattern=AIRPORT)
    destination: str = Field(pattern=AIRPORT)
    first_day: date
    last_day: date
    nights: int
    adults: Annotated[int, Field(ge=1, le=9)] = 1
    flight_prefs: FlightPrefs = Field(default_factory=FlightPrefs)
    hotel: HotelWish | None = None

    @model_validator(mode="after")
    def enough_beds(self) -> ComparisonCreate:
        if self.origin == self.destination:
            raise ValueError(SAME_AIRPORT)
        try:
            self.week_search()
        except ValidationError as exc:
            raise ValueError(exc.errors()[0]["msg"].removeprefix("Value error, ")) from exc
        return self

    def week_search(self) -> WeekSearch:
        prefs = self.flight_prefs
        return WeekSearch(
            origin=self.origin,
            destination=self.destination,
            first_day=self.first_day,
            last_day=self.last_day,
            nights=self.nights,
            adults=self.adults,
            cabin=prefs.cabin.value,
            # As a trip's own checks read the setting.
            max_stops="none" if prefs.stops_mode == StopsMode.NONSTOP else None,
            airlines=sorted(set(prefs.airlines)),
            include_basic=prefs.include_basic_fares,
            include_agencies=prefs.include_agency_fares,
            hotel=self.hotel,
        )


class ComparisonsLeft(BaseModel):
    """How many the account used of its plan's period, and how many more fit now. No number without a plan."""

    used: int
    left: int | None


class ComparisonOut(BaseModel):
    id: uuid.UUID
    status: Literal["running", "done"]
    search: ComparisonCreate
    result: Comparison | None
    #: Trips made from it, by departure day.
    trips: dict[date, uuid.UUID]
    created_at: datetime
    #: It can be opened, and a week of it tracked, until then.
    expires_at: datetime
    comparisons: ComparisonsLeft


class TrackWeek(BaseModel):
    """Save one of the verified weeks as a trip."""

    depart: date
    name: Annotated[str, Field(min_length=1, max_length=100)]
    notification_prefs: NotificationPrefs


class TrackedWeek(BaseModel):
    trip_id: uuid.UUID
    #: False when this week was already saved: a second tap, or another device.
    created: bool
