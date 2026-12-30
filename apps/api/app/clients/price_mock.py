"""Made-up flights and hotels for development, used when MOCK_PRICES=true.

The randomness in this module is purely cosmetic — it drives variation in
fake review counts, prices, coordinates, etc., served only when
MOCK_PRICES=true (a non-production setting). Nothing here gates
authentication, authorization, tokens, secrets, or pricing decisions in
production code paths. We use ``random.SystemRandom`` (os.urandom-backed)
so SonarQube S2245 doesn't flag the file; functionally it is a drop-in
replacement for the module-level ``random`` API.
"""

from __future__ import annotations

import logging
import random
import re
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any

from app.core.constants import MOCK_SOURCE
from app.schemas.flight_search import FlightSearchFlight, FlightSearchResult, leg_stops
from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult

logger = logging.getLogger(__name__)

# Cryptographically-strong RNG; same API as the `random` module.
_rng = random.SystemRandom()


# ---------------------------------------------------------------------------
# Mock flight data
# ---------------------------------------------------------------------------

_MOCK_FLIGHTS: list[dict[str, Any]] = [
    {
        "airlines": "Air France",
        "carrier": "AF",
        "flight_num": "81",
        "departure_time": "20:10",
        "arrival_time": "15:50+1",
        "duration": "10h 40m",
        "layovers": 0,
        "base_price": 1200.0,
    },
    {
        "airlines": "United Airlines",
        "carrier": "UA",
        "flight_num": "200",
        "departure_time": "09:15",
        "arrival_time": "22:00",
        "duration": "11h 45m",
        "layovers": 0,
        "base_price": 980.0,
    },
    {
        "airlines": "Delta Air Lines",
        "carrier": "DL",
        "flight_num": "410",
        "departure_time": "07:30",
        "arrival_time": "08:15+1",
        "duration": "14h 45m",
        "layovers": 1,
        "base_price": 750.0,
    },
    {
        "airlines": "Ryanair",
        "carrier": "FR",
        "flight_num": "1234",
        "departure_time": "06:00",
        "arrival_time": "09:50",
        "duration": "2h 50m",
        "layovers": 0,
        "base_price": 200.0,
    },
    {
        "airlines": "Lufthansa",
        "carrier": "LH",
        "flight_num": "453",
        "departure_time": "11:30",
        "arrival_time": "06:20+1",
        "duration": "12h 50m",
        "layovers": 1,
        "base_price": 890.0,
    },
    {
        "airlines": "British Airways",
        "carrier": "BA",
        "flight_num": "174",
        "departure_time": "14:45",
        "arrival_time": "09:10+1",
        "duration": "11h 25m",
        "layovers": 0,
        "base_price": 1100.0,
    },
    {
        "airlines": "Air Canada",
        "carrier": "AC",
        "flight_num": "744",
        "departure_time": "17:00",
        "arrival_time": "11:30+1",
        "duration": "13h 30m",
        "layovers": 1,
        "base_price": 850.0,
    },
    {
        "airlines": "Swiss International",
        "carrier": "LX",
        "flight_num": "38",
        "departure_time": "10:20",
        "arrival_time": "08:05+1",
        "duration": "12h 45m",
        "layovers": 1,
        "base_price": 950.0,
    },
    {
        "airlines": "KLM Royal Dutch Airlines",
        "carrier": "KL",
        "flight_num": "605",
        "departure_time": "13:10",
        "arrival_time": "09:55+1",
        "duration": "11h 45m",
        "layovers": 1,
        "base_price": 820.0,
    },
    {
        "airlines": "Iberia",
        "carrier": "IB",
        "flight_num": "6253",
        "departure_time": "08:00",
        "arrival_time": "05:45+1",
        "duration": "14h 45m",
        "layovers": 2,
        "base_price": 650.0,
    },
]


def mock_flight_search(
    origin: str,
    destination: str,
    departure_date: str,
    return_date: str | None = None,
    adults: int = 1,
    max_stops: str | None = None,
    sort: str = "value",
    limit: int = 75,
    offset: int = 0,
) -> dict[str, Any]:
    """Return mock flight search results.

    Args:
        origin: Origin airport IATA code.
        destination: Destination airport IATA code.
        departure_date: Departure date (YYYY-MM-DD).
        return_date: Return date for round trips (YYYY-MM-DD).
        adults: Number of adult passengers.
        max_stops: Stop filter ("none", "one", "many").
        sort: Sort order ("price", "duration", "value").
        limit: Max results to return.
        offset: Pagination offset.

    Returns:
        A flight search response dict.
    """
    source = _MOCK_FLIGHTS[:]

    # Apply stop filter
    if max_stops == "none":
        source = [f for f in source if f["layovers"] == 0]
    elif max_stops == "one":
        source = [f for f in source if f["layovers"] <= 1]

    # Apply sort
    if sort == "price":
        source = sorted(source, key=lambda f: f["base_price"])
    elif sort == "duration":
        pass  # Mock data already loosely ordered

    # Apply pagination
    page_source = source[offset: offset + limit]

    flights = []
    for flight in page_source:
        base_price = flight["base_price"]
        # Add ±15% random variation
        variation = base_price * _rng.uniform(-0.15, 0.15)
        price = round(base_price + variation, 2)
        # Multiply by adults
        total_price = round(price * adults, 2)

        flight_id = (
            f"{origin.upper()}-{destination.upper()}-{departure_date}"
            f"-trip={flight['carrier']}{flight['flight_num']}"
        )

        flight_entry: dict[str, Any] = {
            "type": "FlightCard",
            "id": flight_id,
            "airlines": flight["airlines"],
            "departure": {
                "airport": origin.upper(),
                "dateTime": f"{departure_date}T{flight['departure_time']}:00-07:00",
            },
            "arrival": {
                "airport": destination.upper(),
                "dateTime": f"{departure_date}T{flight['arrival_time']}:00+02:00",
            },
            "duration": flight["duration"],
            "layovers": flight["layovers"],
            "price": {"amount": total_price, "currency": "USD"},
            "attributes": ["nonstop" if flight["layovers"] == 0 else "connecting"],
        }

        if return_date:
            return_flight = {
                "airlines": flight["airlines"],
                "departure": {
                    "airport": destination.upper(),
                    "dateTime": f"{return_date}T{flight['departure_time']}:00+02:00",
                },
                "arrival": {
                    "airport": origin.upper(),
                    "dateTime": f"{return_date}T{flight['arrival_time']}:00-07:00",
                },
                "duration": flight["duration"],
                "layovers": flight["layovers"],
                "attributes": ["nonstop" if flight["layovers"] == 0 else "connecting"],
            }
            flight_entry["returnFlight"] = return_flight

        flights.append(flight_entry)

    total_available = len(source)
    has_more = (offset + limit) < total_available

    logger.info(
        "Mock Flights: Returning %d flights for %s -> %s (%s, %d adults)",
        len(flights),
        origin,
        destination,
        departure_date,
        adults,
        extra={
            "event": "price_mock.flights",
            "count": len(flights),
            "origin": origin,
            "destination": destination,
            "departure_date": departure_date,
            "adults": adults,
        },
    )

    return {
        "flights": flights,
        "pagination": {
            "totalAvailable": total_available,
            "currentlyShowing": len(flights),
            "offset": offset,
            "limit": limit,
            "hasMoreResults": has_more,
        },
    }


# ---------------------------------------------------------------------------
# Mock hotel data
# ---------------------------------------------------------------------------

_MOCK_HOTELS: list[dict[str, Any]] = [
    {
        "id": "hotel_1001",
        "name": "Grand Palais Hotel",
        "star_rating": 5,
        "chain": "Marriott",
        "location": "12 Rue de Rivoli, Paris",
        "amenities": ["Free WiFi", "Pool", "Spa", "Restaurant", "Gym", "Bar"],
        "base_price": 380.0,
    },
    {
        "id": "hotel_1002",
        "name": "Eiffel Tower View Inn",
        "star_rating": 4,
        "chain": "Hilton",
        "location": "7 Avenue de Suffren, Paris",
        "amenities": ["Free WiFi", "Restaurant", "Bar", "Room Service"],
        "base_price": 220.0,
    },
    {
        "id": "hotel_1003",
        "name": "Montmartre Boutique Hotel",
        "star_rating": 4,
        "chain": None,
        "location": "24 Rue Lepic, Montmartre, Paris",
        "amenities": ["Free WiFi", "Breakfast Included", "Concierge"],
        "base_price": 185.0,
    },
    {
        "id": "hotel_1004",
        "name": "Le Marais Budget Hotel",
        "star_rating": 3,
        "chain": None,
        "location": "45 Rue de Bretagne, Le Marais, Paris",
        "amenities": ["Free WiFi", "24hr Reception"],
        "base_price": 110.0,
    },
    {
        "id": "hotel_1005",
        "name": "Champs-Elysees Luxury Suites",
        "star_rating": 5,
        "chain": "Four Seasons",
        "location": "31 Avenue des Champs-Elysees, Paris",
        "amenities": ["Free WiFi", "Pool", "Spa", "Fine Dining", "Butler Service", "Valet"],
        "base_price": 650.0,
    },
    {
        "id": "hotel_1006",
        "name": "Republique Modern Hotel",
        "star_rating": 3,
        "chain": "Ibis",
        "location": "8 Place de la Republique, Paris",
        "amenities": ["Free WiFi", "Restaurant", "Business Center"],
        "base_price": 95.0,
    },
    {
        "id": "hotel_1007",
        "name": "Saint-Germain Charme Hotel",
        "star_rating": 4,
        "chain": None,
        "location": "3 Rue Jacob, Saint-Germain-des-Pres, Paris",
        "amenities": ["Free WiFi", "Breakfast Included", "Bike Rental", "Concierge"],
        "base_price": 200.0,
    },
    {
        "id": "hotel_1008",
        "name": "Paris Opera Budget Rooms",
        "star_rating": 2,
        "chain": None,
        "location": "58 Rue du Faubourg-Montmartre, Paris",
        "amenities": ["Free WiFi"],
        "base_price": 65.0,
    },
]


def mock_hotel_search(
    city: str,
    checkin: str,
    checkout: str,
    adults: int = 2,
    rooms: int = 1,
    sort: str = "value",
    limit: int = 75,
    offset: int = 0,
) -> dict[str, Any]:
    """Return mock hotel search results.

    Args:
        city: City name or IATA code.
        checkin: Check-in date (YYYY-MM-DD).
        checkout: Check-out date (YYYY-MM-DD).
        adults: Number of adult guests.
        rooms: Number of rooms.
        sort: Sort order ("price", "ranking", "value").
        limit: Max results to return.
        offset: Pagination offset.

    Returns:
        A hotel search response dict.
    """
    source = _MOCK_HOTELS[:]

    # Apply sort
    if sort == "price":
        source = sorted(source, key=lambda h: h["base_price"])

    # Apply pagination
    page_source = source[offset: offset + limit]

    hotels = []
    for hotel in page_source:
        base_price = hotel["base_price"]
        # Add ±15% random variation
        variation = base_price * _rng.uniform(-0.15, 0.15)
        price = round(base_price + variation, 2)
        # Multiply by rooms
        total_price = round(price * rooms, 2)

        hotel_entry: dict[str, Any] = {
            "type": "HotelCard",
            "id": hotel["id"],
            "name": hotel["name"],
            "rating": {
                "stars": hotel["star_rating"],
                "text": f"{hotel['star_rating']} stars",
            },
            "price": {
                "amount": total_price,
                "currency": "USD",
                "text": f"${total_price}/night",
            },
            "chain": hotel["chain"],
            "location": hotel["location"],
            "amenities": hotel["amenities"],
        }
        hotels.append(hotel_entry)

    total_available = len(source)
    has_more = (offset + limit) < total_available

    logger.info(
        "Mock Hotels: Returning %d hotels for %s (%s to %s, %d adults, %d rooms)",
        len(hotels),
        city,
        checkin,
        checkout,
        adults,
        rooms,
        extra={
            "event": "price_mock.hotels",
            "count": len(hotels),
            "city": city,
            "checkin": checkin,
            "checkout": checkout,
            "adults": adults,
            "rooms": rooms,
        },
    )

    return {
        "results": hotels,
        "pagination": {
            "totalAvailable": total_available,
            "currentlyShowing": len(hotels),
            "offset": offset,
            "limit": limit,
            "hasMoreResults": has_more,
        },
    }


# ---------------------------------------------------------------------------
# The same data in the shape the assistant's searches read
# ---------------------------------------------------------------------------


def _local(card_time: str) -> datetime:
    """``2026-06-15T15:50+1:00+02:00`` as local time: 15:50 a day later."""
    day, clock, later = re.match(r"(.{10})T(\d\d:\d\d)(?:\+(\d))?:00", card_time).groups()
    return datetime.fromisoformat(f"{day}T{clock}") + timedelta(days=int(later or 0))


def mock_flight_result(*, origin: str, destination: str, departure_date: str, **search: Any) -> FlightSearchResult:
    """``mock_flight_search`` as the search result a real answer is parsed into."""
    found = mock_flight_search(origin, destination, departure_date, **search)
    round_trip = bool(search.get("return_date"))
    flights = []
    for card in found["flights"]:
        hours, minutes = re.match(r"(\d+)h (\d+)m", card["duration"]).groups()
        amount = Decimal(str(card["price"]["amount"]))
        flights.append(
            FlightSearchFlight(
                departure_airport=card["departure"]["airport"],
                arrival_airport=card["arrival"]["airport"],
                departure_time=_local(card["departure"]["dateTime"]),
                arrival_time=_local(card["arrival"]["dateTime"]),
                airline_name=card["airlines"],
                carrier_code=card["id"].rsplit("trip=", 1)[1][:2],
                duration_minutes=int(hours) * 60 + int(minutes),
                **leg_stops(card["layovers"], None, round_trip=round_trip),
                price_amount=amount,
                price_display=f"${amount:,}",
                provider=MOCK_SOURCE,
            )
        )
    return FlightSearchResult(
        flights=flights,
        origin=origin,
        destination=destination,
        departure_date=departure_date,
        return_date=search.get("return_date"),
        is_round_trip=round_trip,
        provider=MOCK_SOURCE,
        total_results=found["pagination"]["totalAvailable"],
    )


def mock_hotel_result(
    *, city: str, checkin: str, checkout: str, adults: int, sort: str, limit: int | None, offset: int
) -> HotelSearchResult:
    """``mock_hotel_search`` as the search result a real answer is parsed into: one room's prices."""
    found = mock_hotel_search(
        city, checkin, checkout, adults, sort=sort, limit=len(_MOCK_HOTELS) if limit is None else limit, offset=offset
    )
    nights = max(1, (date.fromisoformat(checkout) - date.fromisoformat(checkin)).days)
    hotels = []
    for card in found["results"]:
        nightly = Decimal(str(card["price"]["amount"]))
        hotels.append(
            HotelSearchHotel(
                id=card["id"],
                name=card["name"],
                star_rating=card["rating"]["stars"],
                price_per_night=nightly,
                price_total=nightly * nights,
                price_currency=card["price"]["currency"],
                chain=card["chain"],
                address=card["location"],
                amenities=card["amenities"],
                provider=MOCK_SOURCE,
            )
        )
    return HotelSearchResult(
        hotels=hotels,
        city=city,
        checkin=checkin,
        checkout=checkout,
        provider=MOCK_SOURCE,
        total_results=found["pagination"]["totalAvailable"],
    )
