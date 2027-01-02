"""Trip-related Pydantic schemas for request/response validation."""

import uuid
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StrictBool, StringConstraints, field_validator, model_validator

from app.core.constants import (
    CabinClass,
    RoomSelectionMode,
    StopsMode,
    ThresholdType,
    TripStatus,
)
from app.schemas.hotel_cancellation import CancellationUpdate, HotelCancellationOut
from app.schemas.insights import SideInsight
from app.schemas.receipt import TripReceipt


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
    include_basic_fares: bool = Field(
        default=False,
        description="Also count fares where seat selection costs extra or isn't offered, in any cabin",
    )
    include_agency_fares: bool = Field(
        default=False,
        description="Also count fares sold by travel sites instead of an airline",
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
        description="Free-text city name sent to the hotel search (overrides destination airport)",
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
    check_in: date | None = Field(
        default=None,
        description="Hotel check-in date (defaults to the trip's first flight date)",
    )
    check_out: date | None = Field(
        default=None,
        description="Hotel check-out date (defaults to the trip's last flight date)",
    )

    @model_validator(mode="after")
    def validate_stay(self) -> "HotelPrefs":
        if self.check_in is not None and self.check_out is not None and self.check_out <= self.check_in:
            raise ValueError("check_out must be after check_in")
        return self


class NotificationPrefs(BaseModel):
    """Notification preferences for a trip."""

    threshold_type: ThresholdType = Field(
        default=ThresholdType.TRIP_TOTAL,
        description="What price to compare against threshold",
    )
    threshold_value: Decimal = Field(
        description="Alert at or below this price; 0 means no price was set, so any drop alerts",
        ge=0,
        # What the column holds. More would fail in the database.
        le=Decimal("99999999.99"),
        decimal_places=2,
    )
    notify_without_threshold: bool = Field(
        default=False,
        description="Alert on any drop since the last check, ignoring threshold_value",
    )
    email_enabled: bool = Field(
        default=True,
        description="Whether the alert is on, by email and push",
    )


# One leg is a one-way: how an edit turns a multi-city trip into one.
MIN_LEGS = 1
MAX_LEGS = 6
BOOKING_WINDOW_DAYS = 359


def _check_booking_window(v: date) -> date:
    """A date not in the past and within the 359-day booking window."""
    max_date = date.today() + timedelta(days=BOOKING_WINDOW_DAYS)
    if v > max_date:
        raise ValueError(f"Date cannot be more than {BOOKING_WINDOW_DAYS} days out. Maximum: {max_date}")
    if v < date.today():
        raise ValueError("Date cannot be in the past")
    return v


class LegIn(BaseModel):
    """One flight of a trip as the user enters it."""

    origin: str = Field(pattern=r"^[A-Z]{3}$", description="Departure airport IATA code")
    destination: str = Field(pattern=r"^[A-Z]{3}$", description="Arrival airport IATA code")
    depart_date: date = Field(description="Date of this flight")


SAME_AIRPORT = "Pick two different airports"


def _check_legs(legs: list[LegIn]) -> list[LegIn]:
    """1 to 6 flights, each between two airports, in date order, inside the booking window."""
    if len(legs) < MIN_LEGS:
        raise ValueError("List at least one flight")
    if len(legs) > MAX_LEGS:
        raise ValueError(f"A trip can have at most {MAX_LEGS} flights")
    for index, leg in enumerate(legs):
        if leg.origin == leg.destination:
            raise ValueError(f"Flight {index + 1}: {SAME_AIRPORT}")
        if index and leg.depart_date < legs[index - 1].depart_date:
            raise ValueError(f"Flight {index + 1}: This flight is before the one above it")
        _check_booking_window(leg.depart_date)
    return legs


class TripCreate(BaseModel):
    """Schema for creating a new trip.

    A multi-city trip sends ``legs``; the route and date fields are then filled
    from them (first leg's origin, destination and date; last leg's date as
    ``return_date``; a round trip when the last leg lands where the first left).
    """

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
    legs: list[LegIn] | None = Field(
        default=None,
        description="The trip's flights in order, 1 to 6. Omit for a round trip or one-way given by the fields above.",
    )

    @model_validator(mode="before")
    @classmethod
    def fill_route_from_legs(cls, data: Any) -> Any:
        """With ``legs``, the route and date fields describe the first and last of them."""
        if not isinstance(data, dict) or not isinstance(data.get("legs"), list) or not data["legs"]:
            return data
        legs = data["legs"]
        first, last = legs[0], legs[-1]
        if not isinstance(first, dict) or not isinstance(last, dict):
            return data
        return {
            **data,
            "origin_airport": first.get("origin"),
            "destination_code": first.get("destination"),
            "depart_date": first.get("depart_date"),
            "return_date": last.get("depart_date") if len(legs) > 1 else None,
            "is_round_trip": len(legs) > 1 and last.get("destination") == first.get("origin"),
        }

    @field_validator("legs")
    @classmethod
    def validate_legs(cls, v: list[LegIn] | None) -> list[LegIn] | None:
        return _check_legs(v) if v is not None else None

    @field_validator("depart_date", "return_date")
    @classmethod
    def validate_date_within_range(cls, v: date | None) -> date | None:
        """Ensure dates are not in the past and within a 359-day booking window."""
        return _check_booking_window(v) if v is not None else None

    @model_validator(mode="after")
    def validate_return_after_depart(self) -> "TripCreate":
        """Ensure return date is after departure date, and matches is_round_trip.

        Skipped with ``legs``: they were checked in order, and an open-jaw
        trip has a last date without being a round trip.
        """
        if self.legs is not None:
            return self
        if self.is_round_trip and self.return_date is None:
            raise ValueError("return_date is required for round trips")
        if not self.is_round_trip and self.return_date is not None:
            raise ValueError("return_date must be omitted for one-way trips")
        if self.return_date is not None and self.return_date <= self.depart_date:
            raise ValueError("return_date must be after depart_date")
        return self

    @model_validator(mode="after")
    def validate_different_airports(self) -> "TripCreate":
        """A flight goes somewhere else. Legs were checked one by one."""
        if self.legs is None and self.origin_airport == self.destination_code:
            raise ValueError(SAME_AIRPORT)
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
    # The trip's flights in order. When sent, they replace the route and date
    # fields above, which are then ignored.
    legs: list[LegIn] | None = None

    @field_validator("legs")
    @classmethod
    def validate_legs(cls, v: list[LegIn] | None) -> list[LegIn] | None:
        return _check_legs(v) if v is not None else None

    @field_validator("depart_date", "return_date")
    @classmethod
    def validate_date_within_range(cls, v: date | None) -> date | None:
        return _check_booking_window(v) if v is not None else None

    @model_validator(mode="after")
    def validate_different_airports(self) -> "TripUpdate":
        """The same check as on create. With ``legs`` the route fields are ignored."""
        if self.legs is None and self.origin_airport is not None and self.origin_airport == self.destination_code:
            raise ValueError(SAME_AIRPORT)
        return self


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
    cancellation: CancellationUpdate | None = Field(
        default=None, description="A hotel's free cancellation deadline, saved together with the purchase or not at all"
    )

    @field_validator("purchased_on")
    @classmethod
    def validate_purchased_on(cls, v: date) -> date:
        # A day of slack past today for a client ahead of the server's zone.
        latest = date.today() + timedelta(days=1)
        if not _EARLIEST_PURCHASE <= v <= latest:
            raise ValueError(f"purchased_on must be from {_EARLIEST_PURCHASE} to {latest}")
        return v

    @model_validator(mode="after")
    def validate_cancellation(self) -> "PurchaseCreate":
        if self.cancellation is not None and self.kind != "hotel":
            raise ValueError("only a hotel has a cancellation deadline")
        return self


class Purchase(BaseModel):
    """A side of a trip the user bought: no longer tracked, kept as a record."""

    id: uuid.UUID
    kind: Literal["flight", "hotel"]
    price: Decimal
    purchased_on: date
    label: str
    offer_key: str | None = None
    cancellation_revision: uuid.UUID | None = Field(
        default=None, description="Send it as `revision` to save a cancellation deadline again after one was removed"
    )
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


class ActiveAlert(BaseModel):
    """The price alert in force, after any purchase. None in its place means the alert is off."""

    threshold_type: ThresholdType
    # The alert price; None alerts on any drop.
    threshold_value: Decimal | None = None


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


class HotelPickUpdate(BaseModel):
    """The hotel picked for a trip, by its stable_key; null tracks the cheapest again."""

    key: str | None = Field(default=None, min_length=1, max_length=300)


class PickedHotel(BaseModel):
    """The hotel the trip is priced by. A check that does not list it has no hotel price."""

    key: str
    name: str

    model_config = {"from_attributes": True}


class ComparedFlightPick(BaseModel):
    """One leg's flight, by its pick key."""

    leg_id: uuid.UUID
    key: str = Field(min_length=1, max_length=128)


class ComparedFlightsCreate(BaseModel):
    """A set of flights for the chart: one for every leg of the trip."""

    flights: list[ComparedFlightPick] = Field(min_length=1, max_length=6)


class ComparedFlight(ComparedFlightPick):
    """A flight of a compared set. Its times are null when no saved list names them."""

    label: str
    departure_time: str | None = None
    arrival_time: str | None = None
    duration_minutes: int | None = None
    stops: int | None = None
    carriers: list[str] = Field(default_factory=list)


class ComparedFlightsOut(BaseModel):
    """A set of flights the chart draws beside the tracked ones."""

    id: uuid.UUID
    # 0, 1 or 2: its letter and color.
    slot: int
    # In the trip's leg order.
    flights: list[ComparedFlight]
    # The flights' price by the id of the check that found it. A check that isn't here found none.
    prices: dict[uuid.UUID, Decimal] = Field(default_factory=dict)


class ComparedFlightsOption(BaseModel):
    """A set of flights that could be drawn, at the fare the newest check that found it has."""

    keys: list[str] = Field(description="Pick keys in the trip's leg order.")
    price: Decimal
    # The check that found the price: its hotel price goes with it.
    check_id: uuid.UUID
    priced_at: datetime
    first_priced_at: datetime


class ComparedFlightsLeg(BaseModel):
    leg_id: uuid.UUID
    flights: list[ComparedFlight]


class ComparedFlightsOptions(BaseModel):
    """What can be added to the chart, the newest prices first and the cheapest first among them."""

    legs: list[ComparedFlightsLeg]
    options: list[ComparedFlightsOption]
    # There are more than are listed here; choosing a flight narrows them.
    more: bool = False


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
    # The alert in force; None when it is off.
    alert: ActiveAlert | None = None
    # The hotel the user picked; None tracks the cheapest.
    picked_hotel: PickedHotel | None = None
    # The trip's flights in order (a round trip has two, a one-way one).
    legs: list[TripLegOut] = Field(default_factory=list)
    # What the trip costs, line by line. None with the trip_receipt flag off.
    receipt: TripReceipt | None = None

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
    # Why the alert in force can't reach the user (display copy); None when it
    # can, or when there is no alert.
    alert_blocked: str | None = None
    # Until when the booked hotel can be cancelled for free, once the user saved it.
    hotel_cancellation: HotelCancellationOut | None = None
    # How a cancellation reminder would reach the user now. Empty when nothing would, or reminders are off.
    reminder_channels: list[Literal["email", "push"]] = Field(default_factory=list)
    # The trip's flights with each one's newest option board (None with the
    # multi_city_trips flag off, or before a check lists it).
    legs: list["TripLegDetail"] = Field(default_factory=list)  # type: ignore[assignment]
    # How the flights are booked, each with today's price. Empty with the flag off.
    tickets: list["TripTicketOut"] = Field(default_factory=list)
    # The flights question checks price now; a snapshot with the same key priced it.
    flight_basis_key: str | None = None
    flight_series_since: datetime | None = Field(
        default=None,
        description=(
            "When the first check that found a fare for the current flights ran, whatever was "
            "picked then (UTC, with offset). Show it in the viewer's own time zone, not as its UTC date."
        ),
    )
    # The flights the chart draws beside the tracked ones, by slot.
    compared_flights: list[ComparedFlightsOut] = Field(default_factory=list)
    # The last price of the ticket a split replaced, once the new tickets are priced.
    separated_from_price: Decimal | None = None
    # The same verdict the trips list shows; None once everything is booked.
    verdict: SideInsight | None = None
    # A multi-city trip while the multi_city_trips flag is off: its flights are
    # not checked, and the last flight price stands with when it was found.
    flights_paused: bool = False
    last_flight_price: Decimal | None = None
    last_flight_price_at: datetime | None = None
    hotel_check: Literal["checking", "waiting"] | None = Field(
        default=None,
        description=(
            "Set while no check has priced the hotels the trip asks for now (its stay, city, rooms or "
            "filters changed): a check is running, or the next one will do it. Read again while checking."
        ),
    )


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
    # does not itemize (an app build without boards, and older stored checks). Clients render "return included"
    # instead of a return itinerary.
    round_trip_total: bool = False
    # Provider-agnostic identity of this flight combination, stable across
    # refreshes (app.services.offers.flight_offer_key). None when the offer
    # lacks a flight number or leg date to build one from.
    stable_key: str | None = None


class LegOptionOut(BaseModel):
    """One flight on a leg's board, priced the way it would be booked.

    ``price_kind`` is "from" (the cheapest ticket that includes this flight),
    "total" (the ticket with the other legs as assumed) or "one_way" (a
    one-way ticket).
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
    # The ticket's price is for this flight. With nothing picked it can differ from the
    # first row: the lowest listed price may be a fare the trip leaves out.
    priced: bool | None = None
    # The ticket's price with this flight and the other legs as they are, at a fare the
    # trip's settings allow. Only when it was looked up in the last day.
    fare_price: Decimal | None = None


class LegBoard(BaseModel):
    """A leg's options from its newest check.

    ``stale`` marks a board listed for an earlier flight other than the one
    now picked; ``assumes_label`` names the flights it was listed for.
    """

    created_at: datetime
    stale: bool = False
    assumes_label: str | None = None
    options: list[LegOptionOut] = Field(default_factory=list)


class TripLegDetail(TripLegOut):
    """A trip leg with its newest option board."""

    board: LegBoard | None = None


TicketStatus = Literal["ok", "pick_not_found", "no_fare", "failed", "paused", "pricing", "pending"]


class FareTerms(BaseModel):
    """A fare: who sells it and what it includes.

    ``seat``: "free" is a seat included, "fee" one for a fee, "none" no choice
    of seat, and "unknown" a seller that doesn't say.
    """

    seller: str
    name: str | None = None
    seat: Literal["free", "fee", "none", "unknown"] = "unknown"
    basic: bool = False
    sold_by_airline: bool = True
    changes: str | None = None
    refunds: str | None = None


class TicketFare(FareTerms):
    """The fare a ticket is priced at."""

    # What the cheapest fare the trip's settings leave out costs: this fare on a "no_fare"
    # ticket, else a cheaper one than the ticket's price.
    left_out_price: Decimal | None = None
    # That cheaper fare, beside a price. Absent from checks before 2026-12-30.
    left_out: FareTerms | None = None


class TripTicketOut(BaseModel):
    """One ticket of a trip and its price today.

    ``pricing``: a change is being priced now, and ``price`` is the fare the
    newest check already found for the current picks (absent when it found none).
    ``pending``: no check has priced
    tickets for this trip yet. Otherwise the status of the newest check that
    priced the current flights, or ``failed`` when none did. ``no_fare``: the
    flights are sold only at fares the trip's settings leave out, and ``fare``
    is the cheapest of those.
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
    fare: TicketFare | None = None


class HotelOffer(BaseModel):
    """Schema for a hotel offer."""

    id: str
    name: str
    price: Decimal
    rating: int | None = None
    review_rating: float | None = Field(default=None, description="Guests' score out of 5; `rating` is the hotel's stars")
    breakfast: Literal["included", "extra"] | None = Field(
        default=None, description="What the hotel says about breakfast; null when it says nothing"
    )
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
    # ("searchapi" / "skiplagged" / "kiwi" / "fast_flights"; None on rows predating the marker).
    provider: str | None = None
    flight_offers: list[FlightOffer] = Field(default_factory=list)
    hotel_offers: list[HotelOffer] = Field(default_factory=list)
    route_insights: RouteInsights | None = None
    # The flights question this check answers (None before per-ticket pricing). A check
    # made for other picks that also found the current ones carries the current key
    # and is priced for them.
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
    pause_trip_id: uuid.UUID | None = Field(
        default=None,
        description="With 'active': a trip to pause in the same step, to make room. Nothing changes unless both work.",
    )


TripDetail.model_rebuild()
TripDetailResponse.model_rebuild()
