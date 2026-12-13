from typing import Any, NotRequired, TypedDict


class FlightPrefsData(TypedDict):
    airlines: list[str]
    stops_mode: str
    max_stops: int | None
    cabin: str


class HotelPrefsData(TypedDict):
    rooms: int
    adults_per_room: int
    city: str | None
    room_selection_mode: str
    preferred_room_types: list[str]
    preferred_views: list[str]
    min_star_rating: int | None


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
    # The trip's owner, who is billed for the check's provider calls. Absent on
    # payloads loaded before these existed; the activities look the owner up then.
    user_id: NotRequired[str]
    owner_exempt: NotRequired[bool]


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


class PriceCheckAdmission(TypedDict):
    admitted: bool
    # Why the check was skipped: "provider_budget" when the owner has too few
    # provider calls left today.
    reason: str | None


class PriceCheckResult(TypedDict):
    success: bool
    snapshot_id: str | None
    flight_error: str | None
    hotel_error: str | None
    # Set when the check never ran (see PriceCheckAdmission.reason).
    skipped: NotRequired[str | None]
