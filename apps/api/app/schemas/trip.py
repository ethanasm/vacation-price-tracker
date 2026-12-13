"""Trip-related Pydantic schemas for request/response validation."""

import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StrictBool, StringConstraints, field_validator, model_validator

from app.core.constants import (
    CabinClass,
    RoomSelectionMode,
    StopsMode,
    ThresholdType,
    TripStatus,
)


class FlightPrefs(BaseModel):
    """Flight preferences for a trip."""

    airlines: list[str] = Field(
        default_factory=list,
        description="Preferred airline IATA codes (e.g., ['UA', 'NH'])",
    )
    stops_mode: StopsMode = Field(
        default=StopsMode.ANY,
        description="Flight stops preference",
    )
    max_stops: Annotated[int | None, Field(ge=0, le=3)] = Field(
        default=None,
        description="Maximum number of stops (only used when stops_mode is 'any')",
    )
    cabin: CabinClass = Field(
        default=CabinClass.ECONOMY,
        description="Preferred cabin class",
    )

    @field_validator("airlines")
    @classmethod
    def validate_airline_codes(cls, v: list[str]) -> list[str]:
        """Ensure airline codes are valid 2-letter IATA codes."""
        import re

        for code in v:
            if not re.match(r"^[A-Z0-9]{2}$", code):
                raise ValueError(f"Invalid airline code: {code}. Must be 2 characters.")
        return v


class HotelPrefs(BaseModel):
    """Hotel preferences for a trip."""

    rooms: Annotated[int, Field(ge=1, le=9)] = Field(
        default=1,
        description="Number of rooms needed",
    )
    adults_per_room: Annotated[int, Field(ge=1, le=4)] = Field(
        default=2,
        description="Number of adults per room",
    )
    city: Annotated[str | None, Field(max_length=200)] = Field(
        default=None,
        description="Free-text city name sent to the Skiplagged hotel search (overrides destination airport)",
    )
    room_selection_mode: RoomSelectionMode = Field(
        default=RoomSelectionMode.CHEAPEST,
        description="How to select rooms: cheapest or preferred",
    )
    preferred_room_types: list[str] = Field(
        default_factory=list,
        description="Preferred room types (e.g., ['King', 'Suite'])",
    )
    preferred_views: list[str] = Field(
        default_factory=list,
        description="Preferred views (e.g., ['Ocean', 'City'])",
    )
    min_star_rating: Annotated[int | None, Field(ge=1, le=5)] = Field(
        default=None,
        description="Minimum hotel star rating (1-5). Hotels below this rating are filtered out.",
    )


class NotificationPrefs(BaseModel):
    """Notification preferences for a trip."""

    threshold_type: ThresholdType = Field(
        default=ThresholdType.TRIP_TOTAL,
        description="What price to compare against threshold",
    )
    threshold_value: Decimal = Field(
        description="Price threshold for notifications",
        ge=0,
        decimal_places=2,
    )
    notify_without_threshold: bool = Field(
        default=False,
        description="Send notification on every refresh regardless of threshold",
    )
    email_enabled: bool = Field(
        default=True,
        description="Enable email notifications",
    )


class TripCreate(BaseModel):
    """Schema for creating a new trip."""

    name: Annotated[str, Field(min_length=1, max_length=100)] = Field(
        description="Trip name (must be unique per user)",
    )
    origin_airport: str = Field(
        pattern=r"^[A-Z]{3}$",
        description="Origin airport IATA code (e.g., 'SFO')",
    )
    destination_code: str = Field(
        pattern=r"^[A-Z]{3}$",
        description="Destination airport IATA code (e.g., 'MCO')",
    )
    is_round_trip: bool = Field(
        default=True,
        description="Whether this is a round trip",
    )
    depart_date: date = Field(
        description="Departure date",
    )
    return_date: date | None = Field(
        default=None,
        description="Return date (omit or null for one-way trips)",
    )
    adults: Annotated[int, Field(ge=1, le=9)] = Field(
        default=1,
        description="Number of adult travelers",
    )
    track_flights: bool = Field(
        default=True,
        description="Track flight prices for this trip",
    )
    track_hotels: bool = Field(
        default=True,
        description="Track hotel prices for this trip",
    )
    flight_prefs: FlightPrefs | None = Field(
        default=None,
        description="Flight preferences (optional)",
    )
    hotel_prefs: HotelPrefs | None = Field(
        default=None,
        description="Hotel preferences (required when track_hotels is True)",
    )
    notification_prefs: NotificationPrefs = Field(
        description="Notification settings (required)",
    )

    @field_validator("depart_date", "return_date")
    @classmethod
    def validate_date_within_range(cls, v: date | None) -> date | None:
        """Ensure dates are not in the past and within a 359-day booking window."""
        if v is not None:
            max_date = date.today() + timedelta(days=359)
            if v > max_date:
                raise ValueError(f"Date cannot be more than 359 days out. Maximum: {max_date}")
            if v < date.today():
                raise ValueError("Date cannot be in the past")
        return v

    @model_validator(mode="after")
    def validate_return_after_depart(self) -> "TripCreate":
        """Ensure return date is after departure date, and matches is_round_trip."""
        if self.is_round_trip and self.return_date is None:
            raise ValueError("return_date is required for round trips")
        if not self.is_round_trip and self.return_date is not None:
            raise ValueError("return_date must be omitted for one-way trips")
        if self.return_date is not None and self.return_date <= self.depart_date:
            raise ValueError("return_date must be after depart_date")
        return self

    @model_validator(mode="after")
    def validate_tracking_selection(self) -> "TripCreate":
        """Enforce tracking flag rules: at least one on, hotel city required when tracking hotels."""
        if not self.track_flights and not self.track_hotels:
            raise ValueError("At least one of track_flights or track_hotels must be True")
        if self.track_hotels:
            if self.hotel_prefs is None:
                raise ValueError("hotel_prefs is required when track_hotels is True")
            if not self.hotel_prefs.city or not self.hotel_prefs.city.strip():
                raise ValueError("hotel_prefs.city is required when track_hotels is True")
        return self


class TripUpdate(BaseModel):
    """Schema for updating an existing trip. All fields optional."""

    name: Annotated[str | None, Field(min_length=1, max_length=100)] = None
    origin_airport: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    destination_code: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    is_round_trip: bool | None = None
    depart_date: date | None = None
    return_date: date | None = None
    adults: Annotated[int | None, Field(ge=1, le=9)] = None
    track_flights: bool | None = None
    track_hotels: bool | None = None
    flight_prefs: FlightPrefs | None = None
    hotel_prefs: HotelPrefs | None = None
    notification_prefs: NotificationPrefs | None = None

    @field_validator("depart_date", "return_date")
    @classmethod
    def validate_date_within_range(cls, v: date | None) -> date | None:
        if v is not None:
            max_date = date.today() + timedelta(days=359)
            if v > max_date:
                raise ValueError(f"Date cannot be more than 359 days out. Maximum: {max_date}")
            if v < date.today():
                raise ValueError("Date cannot be in the past")
        return v


_EARLIEST_PURCHASE = date(2020, 1, 1)


class PurchaseCreate(BaseModel):
    """Mark a trip's flights or hotel as bought."""

    kind: Literal["flight", "hotel"]
    price: Decimal = Field(
        gt=0,
        le=100000,
        decimal_places=2,
        description="What was paid, for the whole party, in USD",
    )
    purchased_on: date = Field(description="When it was bought (2020-01-01 to tomorrow)")
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)] = Field(
        description="What was bought: the flights or the hotel's name",
    )
    offer_key: str | None = Field(
        default=None,
        min_length=1,
        max_length=512,
        description="The stable_key of the offer it was bought from, when there was one",
    )

    @field_validator("purchased_on")
    @classmethod
    def validate_purchased_on(cls, v: date) -> date:
        # A day of slack past today for a client ahead of the server's zone.
        latest = date.today() + timedelta(days=1)
        if not _EARLIEST_PURCHASE <= v <= latest:
            raise ValueError(f"purchased_on must be from {_EARLIEST_PURCHASE} to {latest}")
        return v


class Purchase(BaseModel):
    """A side of a trip the user bought: no longer tracked, kept as a record."""

    id: uuid.UUID
    kind: Literal["flight", "hotel"]
    price: Decimal
    purchased_on: date
    label: str
    offer_key: str | None = None
    created_at: datetime

    model_config = {"from_attributes": True}


class AlertAdjustment(BaseModel):
    """How the trip's alert applies now that a side is bought.

    Derived at read time; the stored ``notification_prefs`` are unchanged. A
    ``threshold_type`` of None means the alert is off. ``reason`` is display
    copy, rendered verbatim.
    """

    threshold_type: ThresholdType | None = None
    threshold_value: Decimal | None = None
    notify_without_threshold: bool = False
    reason: str


class TripLegOut(BaseModel):
    """One flight of a trip as the user entered it, with the flight picked for it."""

    id: uuid.UUID
    position: int
    origin: str
    destination: str
    depart_date: date
    ticket_id: uuid.UUID
    picked_key: str | None = None
    picked_label: str | None = None

    model_config = {"from_attributes": True}


class LegPickUpdate(BaseModel):
    """The flight picked for a leg, by its pick key; null tracks the cheapest again."""

    key: str | None = Field(default=None, max_length=128)


class LegGroupingUpdate(BaseModel):
    """Book this leg on its own ticket (true) or with the trip's other flights (false)."""

    separate: StrictBool


class TripResponse(BaseModel):
    """Schema for trip list response."""

    id: uuid.UUID
    name: str
    origin_airport: str
    destination_code: str
    depart_date: date
    return_date: date | None = None
    status: TripStatus
    track_flights: bool = True
    track_hotels: bool = True
    current_flight_price: Decimal | None = None
    current_hotel_price: Decimal | None = None
    total_price: Decimal | None = None
    last_refreshed: datetime | None = None
    # The sides bought, flights before hotel. A bought side is untracked and
    # absent from the prices above.
    purchases: list[Purchase] = Field(default_factory=list)
    # The trip's flights in order (a round trip has two, a one-way one).
    legs: list[TripLegOut] = Field(default_factory=list)

    model_config = {"from_attributes": True}


class ExcludedOfferCreate(BaseModel):
    """Remove a flight combination or hotel from a trip's tracking."""

    kind: Literal["flight", "hotel"]
    offer_key: str = Field(
        min_length=1,
        max_length=512,
        description="The offer's stable_key, from a recent check of the trip",
    )


class ExcludedOffer(BaseModel):
    """A flight combination or hotel removed from a trip's tracking."""

    id: uuid.UUID
    kind: Literal["flight", "hotel"]
    offer_key: str
    label: str
    created_at: datetime

    model_config = {"from_attributes": True}


class TripDetail(TripResponse):
    """Schema for detailed trip response with all preferences."""

    is_round_trip: bool
    adults: int
    flight_prefs: FlightPrefs | None = None
    hotel_prefs: HotelPrefs | None = None
    notification_prefs: NotificationPrefs | None = None
    created_at: datetime
    updated_at: datetime
    # Offers removed from tracking, newest first.
    excluded_offers: list[ExcludedOffer] = Field(default_factory=list)
    # The alert in force once a side is bought, with why; None when the
    # stored notification_prefs apply as they are.
    alert_adjustment: AlertAdjustment | None = None
    # The trip's flights with each one's newest option board (None with the
    # multi_city_trips flag off, or before a check lists it).
    legs: list["TripLegDetail"] = Field(default_factory=list)  # type: ignore[assignment]
    # How the flights are booked, each with today's price. Empty with the flag off.
    tickets: list["TripTicketOut"] = Field(default_factory=list)
    # The flights question checks price now; a snapshot with the same key priced it.
    flight_basis_key: str | None = None
    # The day the unbroken run of checks for the current flights began.
    flight_series_since: date | None = None
    # The last price of the ticket a split replaced, once the new tickets are priced.
    separated_from_price: Decimal | None = None


class FlightSegment(BaseModel):
    """A single flight segment."""

    carrier_code: str | None = None
    flight_number: str | None = None  # e.g., "UA200"
    departure_airport: str | None = None
    arrival_airport: str | None = None
    departure_time: str | None = None
    arrival_time: str | None = None
    duration_minutes: int | None = None


class FlightItinerary(BaseModel):
    """Complete itinerary (outbound or return) with all segments."""

    direction: str  # "outbound" or "return"
    segments: list[FlightSegment] = Field(default_factory=list)
    total_duration_minutes: int | None = None
    stops: int = 0


class FlightOffer(BaseModel):
    """Schema for a flight offer."""

    id: str
    airline_code: str | None = None
    flight_number: str | None = None  # e.g., "UA1234"
    airline_name: str | None = None
    price: Decimal
    departure_time: str | None = None
    arrival_time: str | None = None
    duration_minutes: int | None = None
    # Most stops on any known leg (outbound or return). 0 means nonstop both
    # ways, unless round_trip_total with no return itinerary (return unknown).
    stops: int = 0
    return_flight: dict | None = None
    itineraries: list[FlightItinerary] = Field(default_factory=list)
    # True when the price covers a round trip whose return leg the provider
    # does not itemize (fast-flights: Google's ranked page lists departing
    # flights at the round-trip total, and its query protobuf cannot select an
    # outbound to fetch the paired returns). Clients render "return included"
    # instead of a return itinerary.
    round_trip_total: bool = False
    # Provider-agnostic identity of this flight combination, stable across
    # refreshes (app.services.offers.flight_offer_key). None when the offer
    # lacks a flight number or leg date to build one from.
    stable_key: str | None = None


class LegOptionOut(BaseModel):
    """One flight on a leg's board, priced the way it would be booked.

    ``price_kind`` is "from" (the cheapest ticket that includes this flight),
    "total" (the ticket with the other legs as assumed) or "one_way".
    """

    key: str
    label: str
    price: Decimal
    price_kind: str = "from"
    departure_time: str | None = None
    arrival_time: str | None = None
    duration_minutes: int | None = None
    stops: int = 0
    stop_airports: list[str] = Field(default_factory=list)
    carriers: list[str] = Field(default_factory=list)
    segments: list[FlightSegment] = Field(default_factory=list)


class LegBoard(BaseModel):
    """A leg's options from its newest check.

    ``stale`` marks a return board priced with an outbound other than the one
    now picked; ``assumes_label`` names the outbound it was priced with.
    """

    created_at: datetime
    stale: bool = False
    assumes_label: str | None = None
    options: list[LegOptionOut] = Field(default_factory=list)


class TripLegDetail(TripLegOut):
    """A trip leg with its newest option board."""

    board: LegBoard | None = None


TicketStatus = Literal["ok", "pick_not_found", "failed", "paused", "pricing", "pending"]


class TripTicketOut(BaseModel):
    """One ticket of a trip and its price today.

    ``pricing``: a change is being priced now. ``pending``: no check has priced
    tickets for this trip yet. Otherwise the status of the newest check that
    priced the current flights, or ``failed`` when none did.
    """

    id: uuid.UUID
    position: int
    kind: str
    leg_ids: list[uuid.UUID] = Field(default_factory=list)
    price: Decimal | None = None
    cheapest_price: Decimal | None = None
    basis: str | None = None
    provider: str | None = None
    priced_at: datetime | None = None
    status: TicketStatus


class HotelOffer(BaseModel):
    """Schema for a hotel offer."""

    id: str
    name: str
    price: Decimal
    rating: int | None = None
    address: str | None = None
    description: str | None = None
    # Identity of this hotel across refreshes (app.services.offers.hotel_offer_key).
    stable_key: str | None = None


class RouteInsights(BaseModel):
    """Google's price verdict for a route: level, typical band and history."""

    price_level: str | None = None
    price_level_code: int | None = None
    lowest_price: int | None = None
    typical_low: int | None = None
    typical_high: int | None = None
    history: list[tuple[date, int]] = Field(default_factory=list)


class PriceSnapshotResponse(BaseModel):
    """Schema for price snapshot in trip history."""

    id: uuid.UUID
    flight_price: Decimal | None = None
    hotel_price: Decimal | None = None
    total_price: Decimal | None = None
    created_at: datetime
    # Which flight provider the snapshot was taken from
    # ("skiplagged" / "kiwi" / "fast_flights"; None on rows predating the marker).
    provider: str | None = None
    flight_offers: list[FlightOffer] = Field(default_factory=list)
    hotel_offers: list[HotelOffer] = Field(default_factory=list)
    route_insights: RouteInsights | None = None
    # The flights question this check priced (None before per-ticket pricing).
    flight_basis_key: str | None = None

    model_config = {"from_attributes": True}


class TripDetailResponse(BaseModel):
    """Schema for trip detail response with price history."""

    trip: TripDetail
    price_history: list[PriceSnapshotResponse]


class RefreshStartResponse(BaseModel):
    """Schema for refresh start response."""

    refresh_group_id: str


class RefreshStatusResponse(BaseModel):
    """Schema for refresh status response."""

    refresh_group_id: str
    status: str
    total: int
    completed: int
    failed: int
    in_progress: int
    error: str | None = None


class BulkDeleteResponse(BaseModel):
    """Schema for bulk delete response."""

    deleted_count: int


class TripStatusUpdate(BaseModel):
    """Schema for updating trip status (pause/resume)."""

    status: Literal[TripStatus.ACTIVE, TripStatus.PAUSED] = Field(
        description="New status: 'active' or 'paused'",
    )


TripDetail.model_rebuild()
TripDetailResponse.model_rebuild()
