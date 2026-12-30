"""Chat tool for searching flights through SearchApi."""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.searchapi import SearchApiClient, SearchApiError, searchapi_client
from app.core.spend import BUDGET_STOP_ERRORS
from app.schemas.flight_search import FlightSearchResult
from app.schemas.mcp import ToolResult
from app.tools.base import BaseTool

logger = logging.getLogger(__name__)

LOWEST_PRICE_NOTE = (
    "Prices are the lowest from any seller for all travelers, and may be a travel agency's or a basic fare "
    "without seat selection. A tracked trip is priced at a fare its settings allow, which can cost more."
)


class SearchFlightsTool(BaseTool):
    """Search for flights.

    Returns airline names, flight numbers, prices, durations, stops, and
    booking links.
    """

    name = "search_flights"
    description = (
        "Search for flights between airports. Returns airline names, flight numbers, "
        "prices, durations, stops, and booking links."
    )

    def __init__(self, client: SearchApiClient | None = None) -> None:
        self._client = client or searchapi_client

    async def execute(
        self,
        args: dict[str, Any],
        user_id: str,
        db: AsyncSession,
    ) -> ToolResult:
        """Execute the flight search."""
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

        try:
            result = await self._client.search_flights(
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
            )

            if not result.success:
                return self.error(f"Flight search failed: {result.error}")

            formatted = self._format_results(result)
            return self.success(formatted)
        except SearchApiError as e:
            logger.warning(
                "Flight search failed: %s",
                e,
                extra={
                    "event": "tool.search_flights.failed",
                    "tool_name": self.name,
                },
            )
            return self.error(f"Flight search failed: {e}")
        except BUDGET_STOP_ERRORS as e:
            logger.warning(
                "Flight search hit the daily budget: %s",
                e,
                extra={
                    "event": "tool.search_flights.budget_exceeded",
                    "tool_name": self.name,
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
                },
            )
            return self.error(f"An unexpected error occurred: {e}")

    @staticmethod
    def _format_results(result: FlightSearchResult) -> dict[str, Any]:
        """Format FlightSearchResult for LLM consumption.

        Stops follow the clients' per-leg fields: ``stops`` is the most stops
        on any leg, so an offer reads as direct only when every leg is. A round
        trip, whose return the search does not itemize, gets ``stops: None`` and
        a ``stops_text`` that says the return is unknown, never a nonstop it
        can't vouch for.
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
            "note": LOWEST_PRICE_NOTE,
        }
