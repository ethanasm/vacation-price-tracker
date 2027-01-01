from typing import Any, Literal, NotRequired, TypedDict

# Saved as the flights error of a trip that is not priced by ticket.
from app.core.constants import NEEDS_TICKETS as NEEDS_TICKETS


class FlightPrefsData(TypedDict):
    airlines: list[str]
    stops_mode: str
    max_stops: int | None
    cabin: str
    # Which fares may price a ticket (services/fare_rules); absent means no.
    include_basic_fares: NotRequired[bool]
    include_agency_fares: NotRequired[bool]


class HotelPrefsData(TypedDict):
    rooms: int
    adults_per_room: int
    city: str | None
    room_selection_mode: str
    preferred_room_types: list[str]
    preferred_views: list[str]
    min_star_rating: int | None
    # The stay (ISO dates): the prefs' own, else the trip's first and last dates.
    # Absent from payloads recorded before multi-city trips.
    check_in: NotRequired[str]
    check_out: NotRequired[str | None]
    # The hotel the user picked (its stable key), which every check must price.
    picked_hotel_key: NotRequired[str | None]


class LegData(TypedDict):
    leg_id: str
    position: int
    origin: str
    destination: str
    depart_date: str
    picked_key: str | None


class TicketData(TypedDict):
    ticket_id: str
    kind: str
    legs: list[LegData]


class TripDetails(TypedDict):
    trip_id: str
    origin_airport: str
    destination_code: str
    is_round_trip: bool
    depart_date: str
    return_date: str | None
    adults: int
    track_flights: bool
    track_hotels: bool
    flight_prefs: FlightPrefsData
    hotel_prefs: HotelPrefsData | None
    # What the hotels are asked for, hashed (``hotel_search_key``); None when none are.
    # Absent on payloads loaded before it existed.
    hotel_search: NotRequired[str | None]
    # Per-ticket pricing (absent on payloads scheduled before it existed).
    # "paused": the flag is off and the trip has a multi-city ticket, so no
    # flight fetch runs at all (track_flights is false on the payload).
    pricing_path: NotRequired[Literal["legs", "legacy", "paused"]]
    # False when the legs are not a round trip or one-way (the summary route cannot describe them).
    plain: NotRequired[bool]
    tickets: NotRequired[list[TicketData]]
    flight_basis_key: NotRequired[str | None]
    excluded_flight_keys: NotRequired[list[str]]
    # The trip's owner, who is billed for the check's provider calls. Absent on
    # payloads loaded before these existed; the activities look the owner up then.
    user_id: NotRequired[str]
    owner_exempt: NotRequired[bool]
    # False when the owner has no trial or subscription, or it covers fewer trips: nothing is checked.
    owner_may_check: NotRequired[bool]
    # What the owner's plan allows this period (``spend.Allowance`` as a dict).
    owner_allowance: NotRequired[dict[str, Any] | None]
    owner_plan: NotRequired[str]
    # Searches kept for today's scheduled checks: the app's and the owner's.
    kept_for_checks: NotRequired[dict[str, int]]
    # Someone asked for this check (a refresh, an edit, a new trip), so it leaves those alone.
    on_demand: NotRequired[bool]


class PriceTicketInput(TypedDict):
    trip: TripDetails
    ticket: TicketData


class LegBoardData(TypedDict):
    leg_id: str
    offers: list[dict[str, Any]]


class PriceTicketResult(TypedDict):
    ticket_id: str
    price: str | None
    basis: str
    picks_key: str
    cheapest_price: str | None
    provider: str | None
    status: str
    boards: list[LegBoardData]
    # Every fare the ticket's search listed, by picks key (services/ticket_fares).
    # Absent on results recorded before these were saved.
    fares: NotRequired[dict[str, str]]
    # Who sells the ticket at this price and what it includes (schemas.TicketFare), from SearchApi.
    fare: NotRequired[dict[str, Any] | None]


class FareSweepInput(TypedDict):
    trip_id: str
    snapshot_id: str
    ticket_id: str


class FetchResult(TypedDict):
    offers: list[dict[str, Any]]
    raw: dict[str, Any]
    error: str | None


class FilterInput(TypedDict):
    flight_result: FetchResult
    hotel_result: FetchResult
    flight_prefs: FlightPrefsData
    hotel_prefs: HotelPrefsData | None


class FilterOutput(TypedDict):
    flights: list[dict[str, Any]]
    hotels: list[dict[str, Any]]
    raw_data: dict[str, Any]


class SaveSnapshotInput(TypedDict):
    trip_id: str
    flights: list[dict[str, Any]]
    hotels: list[dict[str, Any]]
    raw_data: dict[str, Any]
    # Absent on payloads scheduled before route insights existed.
    route_insights: NotRequired[dict[str, Any] | None]
    # Per-ticket prices and the picks they priced (the ticket pricing path).
    ticket_results: NotRequired[list[PriceTicketResult]]
    flight_basis_key: NotRequired[str | None]
    # The hotel question the run asked (``TripDetails.hotel_search``).
    hotel_search: NotRequired[str | None]


class PriceCheckAdmission(TypedDict):
    admitted: bool
    # Why the check was skipped: "provider_budget" when the owner has too few
    # searches left today, "not_covered" when their plan does not cover the trip.
    reason: str | None


class PriceCheckResult(TypedDict):
    success: bool
    snapshot_id: str | None
    flight_error: str | None
    hotel_error: str | None
    # Whether the snapshot has a price: a source can answer with no fares at all.
    priced: NotRequired[bool]
    # Set when the check never ran (see PriceCheckAdmission.reason), or its trip was deleted ("trip_deleted").
    skipped: NotRequired[str | None]
