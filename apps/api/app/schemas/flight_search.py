"""Normalized flight search schemas for external MCP providers."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any

from pydantic import BaseModel, Field


class FlightLayover(BaseModel):
    """Layover information between flight segments."""

    airport: str = Field(description="Layover airport IATA code")
    city: str | None = Field(default=None, description="Layover city name")
    arrival_time: datetime | None = Field(default=None, description="Arrival time at layover")
    departure_time: datetime | None = Field(default=None, description="Departure time from layover")
    duration_minutes: int | None = Field(default=None, description="Layover duration in minutes")


class FlightSearchFlight(BaseModel):
    """A single flight in search results (normalized across providers)."""

    # Core routing info
    departure_airport: str = Field(description="Departure airport IATA code")
    arrival_airport: str = Field(description="Arrival airport IATA code")
    departure_time: datetime | None = Field(default=None, description="Departure datetime (local)")
    arrival_time: datetime | None = Field(default=None, description="Arrival datetime (local)")

    # Airline info
    airline_name: str | None = Field(default=None, description="Airline name (e.g., 'Ryanair')")
    carrier_code: str | None = Field(default=None, description="Airline IATA code (e.g., 'FR')")

    # Duration and stops. Routing, times and duration describe the outbound
    # leg; ``stops`` covers every known leg, because an offer is nonstop only
    # when every leg is (see ``leg_stops``).
    duration_minutes: int | None = Field(default=None, description="Total flight duration in minutes")
    stops: int = Field(default=0, description="Most stops on any known leg (0 = every known leg direct)")
    outbound_stops: int | None = Field(default=None, description="Stops on the outbound leg")
    return_stops: int | None = Field(
        default=None,
        description="Stops on the return leg; None for one-way or when the provider did not itemize the return",
    )
    stops_text: str | None = Field(
        default=None,
        description="Human-readable stops (e.g., 'Direct', '1 stop', 'Direct out, 1 stop back')",
    )

    # Layover details
    layovers: list[FlightLayover] = Field(default_factory=list, description="Detailed layover information")

    # Pricing
    price_amount: Decimal = Field(description="Price amount")
    price_currency: str = Field(default="USD", description="Price currency code")
    price_display: str | None = Field(default=None, description="Formatted price for display (e.g., '35.85 $')")

    # Booking
    booking_link: str | None = Field(default=None, description="Deep link for booking")

    separate_tickets: bool = Field(
        default=False,
        description="The provider says this price is several tickets added up (a round trip as two one-ways, say)",
    )

    return_unnamed: bool = Field(
        default=False,
        description="A round-trip price that starts 'from' this and names no return flight, so no exact fare",
    )

    # Provider metadata
    provider: str = Field(description="Data source provider (e.g., 'skiplagged')")
    raw_data: dict | None = Field(default=None, description="Original response data for debugging")


def stops_label(count: int) -> str:
    """'Direct' / '1 stop' / '2 stops' for one leg."""
    return "Direct" if count == 0 else f"{count} stop{'s' if count > 1 else ''}"


def describe_stops(outbound: int, return_stops: int | None, *, round_trip: bool) -> str:
    """Human-readable stops for an offer, naming each leg on a round trip.

    A round trip whose return the provider did not itemize says so rather
    than reading as direct.
    """
    out = stops_label(outbound)
    if not round_trip:
        return out
    if return_stops is None:
        return f"{out} out, return stops unknown"
    if return_stops == outbound:
        return out if outbound == 0 else f"{out} each way"
    return f"{out} out, {stops_label(return_stops)} back"


def _stop_count(value: Any) -> int | None:
    """A provider's stop count as a non-negative int, or None if it isn't one."""
    if isinstance(value, int) and not isinstance(value, bool):
        return max(0, value)
    return None


def leg_stops(outbound: Any, return_stops: Any, *, round_trip: bool) -> dict[str, Any]:
    """The ``FlightSearchFlight`` stop fields for an offer's legs.

    Every provider client builds its stop fields here, so ``stops`` means the
    same thing whichever provider answered: the most stops on any known leg.
    An offer is nonstop only when every leg is. ``round_trip`` is true when
    the search was a round trip or the offer carries a return leg. Counts
    that aren't non-negative ints are cleaned here, once for every provider:
    a bad outbound count reads as 0, a bad return count as unknown.
    """
    outbound = _stop_count(outbound) or 0
    return_stops = _stop_count(return_stops)
    return {
        "stops": max(outbound, return_stops or 0),
        "outbound_stops": outbound,
        "return_stops": return_stops,
        "stops_text": describe_stops(
            outbound, return_stops, round_trip=round_trip or return_stops is not None
        ),
    }


class FlightSearchResult(BaseModel):
    """Normalized flight search result from external MCP providers."""

    # Flight results
    flights: list[FlightSearchFlight] = Field(default_factory=list, description="List of flight offers")

    # Search metadata
    origin: str = Field(description="Search origin IATA code")
    destination: str = Field(description="Search destination IATA code")
    departure_date: str = Field(description="Search departure date (YYYY-MM-DD)")
    return_date: str | None = Field(default=None, description="Search return date for round trips")
    is_round_trip: bool = Field(default=False, description="Whether this is a round trip search")

    # Provider info
    provider: str = Field(description="Data source provider")
    total_results: int = Field(default=0, description="Total number of results found")
    currency: str = Field(default="USD", description="Currency used for prices")

    # Error handling
    error: str | None = Field(default=None, description="Error message if search failed")
    success: bool = Field(default=True, description="Whether the search completed successfully")

    model_config = {"from_attributes": True}
