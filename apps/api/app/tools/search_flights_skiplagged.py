"""MCP tool for searching flights (SearchApi, Skiplagged, Kiwi, or fast-flights, selected at runtime).

The active provider is the ``flight_provider`` app setting (DB ``app_settings``
table): "searchapi" -> SearchApi, "skiplagged" -> Skiplagged MCP,
"kiwi" -> Kiwi.com MCP, "fast_flights" -> Google Flights via the fast-flights scraper. The module
keeps its historical name because the tool registry and tests import it from
here; the LLM-facing tool name stays ``search_flights`` either way.
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.fast_flights import FastFlightsClient, FastFlightsError, fast_flights_client
from app.clients.kiwi import KiwiClient, KiwiMCPError, kiwi_client
from app.clients.searchapi import SearchApiClient, SearchApiError
from app.clients.skiplagged import (
    SkiplaggedClient,
    SkiplaggedMCPError,
    skiplagged_client,
)
from app.schemas.flight_search import FlightSearchFlight, FlightSearchResult
from app.schemas.mcp import ToolResult
from app.services.flight_provider import (
    PROVIDER_FAST_FLIGHTS,
    PROVIDER_KIWI,
    PROVIDER_SEARCHAPI,
    PROVIDER_SKIPLAGGED,
    FlightSearchRequest,
    get_flight_client,
    get_flight_provider_name,
)
from app.services.flight_provider import search_flights as run_flight_search
from app.tools.base import BaseTool

logger = logging.getLogger(__name__)

LOWEST_PRICE_NOTE = (
    "Prices are the lowest from any seller for all travelers, and may be a travel agency's or a basic fare "
    "without seat selection. A tracked trip is priced at a fare its settings allow, which can cost more."
)


class SearchFlightsSkiplaggedTool(BaseTool):
    """Search for flights using the active flight-provider backend.

    Returns airline names, flight numbers, prices, durations, stops, and
    booking links.
    """

    name = "search_flights"
    description = (
        "Search for flights between airports. Returns airline names, flight numbers, "
        "prices, durations, stops, and booking links."
    )

    def __init__(
        self,
        client: SkiplaggedClient | None = None,
        kiwi: KiwiClient | None = None,
        fast_flights: FastFlightsClient | None = None,
    ) -> None:
        self._client = client or skiplagged_client
        self._kiwi = kiwi or kiwi_client
        self._fast_flights = fast_flights or fast_flights_client

    def _client_for(self, provider: str) -> SkiplaggedClient | KiwiClient | FastFlightsClient | SearchApiClient:
        """Resolve the injected double for ``provider``, else the shared instance.

        Constructor injection exists for tests; the provider→client mapping
        itself lives in `flight_provider.get_flight_client`, not here.
        """
        injected = {
            PROVIDER_KIWI: self._kiwi,
            PROVIDER_FAST_FLIGHTS: self._fast_flights,
            PROVIDER_SKIPLAGGED: self._client,
        }.get(provider)
        return injected or get_flight_client(provider)

    async def execute(
        self,
        args: dict[str, Any],
        user_id: str,
        db: AsyncSession,
    ) -> ToolResult:
        """Execute flight search via the active provider."""
        origin = args.get("origin")
        destination = args.get("destination")
        departure_date = args.get("departure_date")

        if not origin or not destination or not departure_date:
            missing = [
                p
                for p in ("origin", "destination", "departure_date")
                if not args.get(p)
            ]
            return self.error(f"Missing required parameters: {', '.join(missing)}")

        return_date = args.get("return_date")
        adults = args.get("adults", 1)
        max_stops = args.get("max_stops")
        sort = args.get("sort", "value")
        limit = args.get("limit", 75)
        offset = args.get("offset", 0)

        provider = await get_flight_provider_name(db)
        make_client = self._client_for

        try:
            result = await run_flight_search(
                provider,
                FlightSearchRequest(
                    origin=origin,
                    destination=destination,
                    departure_date=departure_date,
                    return_date=return_date,
                    adults=adults,
                    max_stops=max_stops,
                    sort=sort,
                    limit=limit,
                    offset=offset,
                    cabin=args.get("cabin"),
                ),
                client_factory=make_client,
            )

            if not result.success:
                return self.error(f"Flight search failed: {result.error}")

            formatted = self._format_results(result)
            return self.success(formatted)
        except (SkiplaggedMCPError, KiwiMCPError, FastFlightsError, SearchApiError) as e:
            logger.warning(
                "Flight search failed via %s: %s",
                provider,
                e,
                extra={
                    "event": "tool.search_flights.failed",
                    "tool_name": self.name,
                    "provider": provider,
                },
            )
            return self.error(f"Flight search failed: {e}")
        except Exception as e:
            logger.exception(
                "Unexpected error in flight search",
                exc_info=e,
                extra={
                    "event": "tool.search_flights.error",
                    "tool_name": self.name,
                    "provider": provider,
                },
            )
            return self.error(f"An unexpected error occurred: {e}")

    @staticmethod
    def _format_results(result: FlightSearchResult) -> dict[str, Any]:
        """Format FlightSearchResult for LLM consumption.

        Stops follow the clients' per-leg fields: ``stops`` is the most stops
        on any leg, so an offer reads as direct only when every leg is. A
        round trip whose return the provider did not itemize (fast-flights'
        single-query chat search) gets ``stops: None`` and a ``stops_text``
        that says the return is unknown, never a nonstop it can't vouch for.
        """
        flights = []
        for f in result.flights:
            return_unknown = result.is_round_trip and f.return_stops is None
            flights.append({
                "departure_airport": f.departure_airport,
                "arrival_airport": f.arrival_airport,
                "departure_time": f.departure_time.isoformat() if f.departure_time else None,
                "arrival_time": f.arrival_time.isoformat() if f.arrival_time else None,
                "airline_name": f.airline_name,
                "carrier_code": f.carrier_code,
                "duration_minutes": f.duration_minutes,
                "stops": None if return_unknown else f.stops,
                "outbound_stops": f.stops if f.outbound_stops is None else f.outbound_stops,
                "return_stops": f.return_stops,
                "stops_text": f.stops_text,
                "price": str(f.price_amount),
                "price_display": f.price_display,
                "price_note": _price_note(f),
                "currency": f.price_currency,
                "booking_link": f.booking_link,
            })

        return {
            "flights": flights,
            "count": len(flights),
            "origin": result.origin,
            "destination": result.destination,
            "departure_date": result.departure_date,
            "return_date": result.return_date,
            "is_round_trip": result.is_round_trip,
            "provider": result.provider,
            "currency": result.currency,
            **({"note": LOWEST_PRICE_NOTE} if result.provider == PROVIDER_SEARCHAPI else {}),
        }


def _price_note(flight: FlightSearchFlight) -> str | None:
    """What the user must know before reading ``price`` as one ticket's fare."""
    notes = []
    if flight.return_unnamed:
        notes.append("Starting price only: no return flight is named, so the round trip can cost much more")
    if flight.separate_tickets:
        notes.append("Separate tickets added together, not one ticket")
    return ". ".join(notes) or None
