"""Tests for SearchFlightsTool.
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from app.clients.searchapi import SearchApiTransientError
from app.schemas.flight_search import FlightSearchFlight, FlightSearchResult
from app.tools.search_flights import SearchFlightsTool

# =============================================================================
# Fixtures
# =============================================================================


@pytest.fixture
def client():
    """Create a mock SearchApiClient."""
    return MagicMock()


@pytest.fixture
def mock_db():
    return AsyncMock()


def _make_flight(
    carrier_code: str = "AF",
    airline_name: str = "Air France",
    price: str = "1200.00",
    stops: int = 0,
    booking_link: str = "https://example.com/flights/test",
) -> FlightSearchFlight:
    return FlightSearchFlight(
        departure_airport="SFO",
        arrival_airport="CDG",
        departure_time=datetime(2026, 6, 15, 20, 10),
        arrival_time=datetime(2026, 6, 16, 15, 50),
        airline_name=airline_name,
        carrier_code=carrier_code,
        duration_minutes=640,
        stops=stops,
        stops_text="Direct" if stops == 0 else f"{stops} stop",
        layovers=[],
        price_amount=Decimal(price),
        price_currency="USD",
        price_display=f"${price} USD",
        booking_link=booking_link,
        provider="searchapi",
    )


def _make_result(flights=None, success=True, error=None, provider="searchapi") -> FlightSearchResult:
    return FlightSearchResult(
        flights=flights or [],
        origin="SFO",
        destination="CDG",
        departure_date="2026-06-15",
        return_date=None,
        is_round_trip=False,
        provider=provider,
        total_results=len(flights) if flights else 0,
        currency="USD",
        success=success,
        error=error,
    )


# =============================================================================
# SearchFlightsTool Tests
# =============================================================================


class TestSearchFlightsTool:
    """Tests for SearchFlightsTool."""

    def test_tool_attributes(self):
        """Test tool has correct name and description."""
        tool = SearchFlightsTool()
        assert tool.name == "search_flights"
        assert len(tool.description) > 0

    @pytest.mark.asyncio
    async def test_execute_success(self, client, mock_db):
        """Test successful flight search with formatted output."""
        flight = _make_flight(
            carrier_code="AF",
            airline_name="Air France",
            price="1200.00",
            booking_link="https://example.com/flights/af81",
        )
        client.search_flights = AsyncMock(
            return_value=_make_result(flights=[flight])
        )

        tool = SearchFlightsTool(client=client)
        result = await tool.execute(
            args={
                "origin": "SFO",
                "destination": "CDG",
                "departure_date": "2026-06-15",
            },
            user_id="test-user-123",
            db=mock_db,
        )

        assert result.success is True
        assert result.data is not None
        assert result.data["count"] == 1
        assert result.data["provider"] == "searchapi"
        assert result.data["origin"] == "SFO"
        assert result.data["destination"] == "CDG"

        f = result.data["flights"][0]
        assert f["departure_airport"] == "SFO"
        assert f["arrival_airport"] == "CDG"
        assert f["price"] == "1200.00"
        assert f["booking_link"] == "https://example.com/flights/af81"
        assert f["stops"] == 0
        assert f["airline_name"] == "Air France"
        assert f["carrier_code"] == "AF"

    @pytest.mark.asyncio
    async def test_execute_missing_required_params(self, client, mock_db):
        """Test error when required parameters are missing."""
        tool = SearchFlightsTool(client=client)

        # Missing origin
        result = await tool.execute(
            args={"destination": "CDG", "departure_date": "2026-06-15"},
            user_id="test-user",
            db=mock_db,
        )
        assert result.success is False
        assert "origin" in result.error

        # Missing destination
        result = await tool.execute(
            args={"origin": "SFO", "departure_date": "2026-06-15"},
            user_id="test-user",
            db=mock_db,
        )
        assert result.success is False
        assert "destination" in result.error

        # Missing departure_date
        result = await tool.execute(
            args={"origin": "SFO", "destination": "CDG"},
            user_id="test-user",
            db=mock_db,
        )
        assert result.success is False
        assert "departure_date" in result.error

    @pytest.mark.asyncio
    async def test_execute_client_error(self, client, mock_db):
        """Test handling of SearchApiTransientError."""
        client.search_flights = AsyncMock(
            side_effect=SearchApiTransientError("Server unavailable")
        )

        tool = SearchFlightsTool(client=client)
        result = await tool.execute(
            args={
                "origin": "SFO",
                "destination": "CDG",
                "departure_date": "2026-06-15",
            },
            user_id="test-user",
            db=mock_db,
        )

        assert result.success is False
        assert "Flight search failed" in result.error

    @pytest.mark.asyncio
    async def test_execute_empty_results(self, client, mock_db):
        """Test handling of zero results returns success with empty list."""
        client.search_flights = AsyncMock(
            return_value=_make_result(flights=[])
        )

        tool = SearchFlightsTool(client=client)
        result = await tool.execute(
            args={
                "origin": "SFO",
                "destination": "XYZ",
                "departure_date": "2026-06-15",
            },
            user_id="test-user",
            db=mock_db,
        )

        assert result.success is True
        assert result.data["count"] == 0
        assert result.data["flights"] == []

    @pytest.mark.asyncio
    async def test_execute_with_optional_params(self, client, mock_db):
        """Test optional params are forwarded to the client."""
        client.search_flights = AsyncMock(
            return_value=_make_result()
        )

        tool = SearchFlightsTool(client=client)
        await tool.execute(
            args={
                "origin": "SFO",
                "destination": "CDG",
                "departure_date": "2026-06-15",
                "return_date": "2026-06-22",
                "adults": 2,
                "max_stops": "one",
                "sort": "price",
                "limit": 50,
                "offset": 75,
            },
            user_id="test-user",
            db=mock_db,
        )

        client.search_flights.assert_called_once_with(
            origin="SFO",
            destination="CDG",
            departure_date="2026-06-15",
            return_date="2026-06-22",
            adults=2,
            max_stops="one",
            sort="price",
            limit=50,
            offset=75,
            cabin=None,
        )

    @pytest.mark.asyncio
    async def test_execute_forwards_cabin(
        self, client, mock_db
    ):
        client.search_flights = AsyncMock(return_value=_make_result())

        tool = SearchFlightsTool(client=client)
        await tool.execute(
            args={
                "origin": "SFO",
                "destination": "CDG",
                "departure_date": "2026-06-15",
                "cabin": "business",
            },
            user_id="test-user",
            db=mock_db,
        )

        assert client.search_flights.call_args.kwargs["cabin"] == "business"

    @pytest.mark.asyncio
    async def test_execute_client_returns_failure(self, client, mock_db):
        """Test handling when client returns a failed FlightSearchResult."""
        client.search_flights = AsyncMock(
            return_value=_make_result(success=False, error="Route not found")
        )

        tool = SearchFlightsTool(client=client)
        result = await tool.execute(
            args={
                "origin": "SFO",
                "destination": "CDG",
                "departure_date": "2026-06-15",
            },
            user_id="test-user",
            db=mock_db,
        )

        assert result.success is False
        assert "Route not found" in result.error

    @pytest.mark.asyncio
    async def test_execute_unexpected_error(self, client, mock_db):
        """Test handling of unexpected exceptions."""
        client.search_flights = AsyncMock(
            side_effect=RuntimeError("Unexpected failure")
        )

        tool = SearchFlightsTool(client=client)
        result = await tool.execute(
            args={
                "origin": "SFO",
                "destination": "CDG",
                "departure_date": "2026-06-15",
            },
            user_id="test-user",
            db=mock_db,
        )

        assert result.success is False
        assert "unexpected error" in result.error.lower()

    def test_format_includes_flight_numbers(self, client):
        """Test _format_results includes airline names and carrier codes."""
        tool = SearchFlightsTool(client=client)

        result = tool._format_results(
            _make_result(
                flights=[
                    _make_flight(carrier_code="AF", airline_name="Air France"),
                    _make_flight(carrier_code="UA", airline_name="United Airlines"),
                ]
            )
        )

        assert result["count"] == 2
        assert result["flights"][0]["airline_name"] == "Air France"
        assert result["flights"][0]["carrier_code"] == "AF"
        assert result["flights"][1]["airline_name"] == "United Airlines"
        assert result["flights"][1]["carrier_code"] == "UA"

    def test_format_handles_none_times(self, client):
        """Test _format_results handles None departure/arrival times."""
        tool = SearchFlightsTool(client=client)

        flight = FlightSearchFlight(
            departure_airport="SFO",
            arrival_airport="CDG",
            departure_time=None,
            arrival_time=None,
            duration_minutes=640,
            stops=0,
            price_amount=Decimal("900.00"),
            price_currency="USD",
            provider="searchapi",
        )
        result = tool._format_results(_make_result(flights=[flight]))

        assert result["flights"][0]["departure_time"] is None
        assert result["flights"][0]["arrival_time"] is None


    @pytest.mark.asyncio
    async def test_execute_budget_exceeded_is_a_search_failure(self, client, mock_db, caplog):
        """A spent budget reads as a failed search, not an unexpected error."""
        from app.core.errors import GlobalBudgetExceeded

        client.search_flights = AsyncMock(side_effect=GlobalBudgetExceeded("daily ceiling reached"))
        with caplog.at_level("WARNING"):
            result = await SearchFlightsTool(client=client).execute(
                args={"origin": "SFO", "destination": "CDG", "departure_date": "2026-06-15"},
                user_id="test-user",
                db=mock_db,
            )
        assert result.success is False
        assert result.error.startswith("Flight search failed:") and "daily ceiling reached" in result.error
        assert not any(r.exc_info for r in caplog.records)
