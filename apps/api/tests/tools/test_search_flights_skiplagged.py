"""Tests for SearchFlightsSkiplaggedTool.

Tests follow the exact pattern of test_search_tools.py (TestSearchFlightsKiwiTool).
Target: 95%+ code coverage.
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from app.clients.skiplagged import SkiplaggedConnectionError, SkiplaggedMCPError
from app.schemas.flight_search import FlightSearchFlight, FlightSearchResult, leg_stops
from app.tools.search_flights_skiplagged import SearchFlightsSkiplaggedTool

# =============================================================================
# Fixtures
# =============================================================================


@pytest.fixture
def mock_skiplagged_client():
    """Create a mock SkiplaggedClient."""
    return MagicMock()


@pytest.fixture
def mock_db():
    """Create a mock database session.

    `session.get(AppSetting, name)` must return None so the provider setting
    falls back to its registry default (Skiplagged) — a bare AsyncMock would
    return a truthy mock whose value never matches a provider name.
    """
    db = AsyncMock()
    db.get = AsyncMock(return_value=None)
    return db


def _make_flight(
    carrier_code: str = "AF",
    airline_name: str = "Air France",
    price: str = "1200.00",
    stops: int = 0,
    booking_link: str = "https://skiplagged.com/flights/test",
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
        provider="skiplagged",
    )


def _make_result(flights=None, success=True, error=None, provider="skiplagged") -> FlightSearchResult:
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
# SearchFlightsSkiplaggedTool Tests
# =============================================================================


class TestSearchFlightsSkiplaggedTool:
    """Tests for SearchFlightsSkiplaggedTool."""

    def test_tool_attributes(self):
        """Test tool has correct name and description."""
        tool = SearchFlightsSkiplaggedTool()
        assert tool.name == "search_flights"
        assert len(tool.description) > 0

    @pytest.mark.asyncio
    async def test_execute_success(self, mock_skiplagged_client, mock_db):
        """Test successful flight search with formatted output."""
        flight = _make_flight(
            carrier_code="AF",
            airline_name="Air France",
            price="1200.00",
            booking_link="https://skiplagged.com/flights/af81",
        )
        mock_skiplagged_client.search_flights = AsyncMock(
            return_value=_make_result(flights=[flight])
        )

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)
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
        assert result.data["provider"] == "skiplagged"
        assert result.data["origin"] == "SFO"
        assert result.data["destination"] == "CDG"

        f = result.data["flights"][0]
        assert f["departure_airport"] == "SFO"
        assert f["arrival_airport"] == "CDG"
        assert f["price"] == "1200.00"
        assert f["booking_link"] == "https://skiplagged.com/flights/af81"
        assert f["stops"] == 0
        assert f["airline_name"] == "Air France"
        assert f["carrier_code"] == "AF"

    @pytest.mark.asyncio
    async def test_execute_missing_required_params(self, mock_skiplagged_client, mock_db):
        """Test error when required parameters are missing."""
        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)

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
    async def test_execute_client_error(self, mock_skiplagged_client, mock_db):
        """Test handling of SkiplaggedConnectionError."""
        mock_skiplagged_client.search_flights = AsyncMock(
            side_effect=SkiplaggedConnectionError("Server unavailable")
        )

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)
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
    async def test_execute_empty_results(self, mock_skiplagged_client, mock_db):
        """Test handling of zero results returns success with empty list."""
        mock_skiplagged_client.search_flights = AsyncMock(
            return_value=_make_result(flights=[])
        )

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)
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
    async def test_execute_with_optional_params(self, mock_skiplagged_client, mock_db):
        """Test optional params are forwarded to the client."""
        mock_skiplagged_client.search_flights = AsyncMock(
            return_value=_make_result()
        )

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)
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

        mock_skiplagged_client.search_flights.assert_called_once_with(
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
    async def test_execute_forwards_cabin_to_skiplagged(
        self, mock_skiplagged_client, mock_db
    ):
        """Skiplagged honors cabin via `fareClass`, so the chat tool must pass it on.

        Until 2026-08-06 the client had no cabin parameter at all and every
        search silently took the API's economy default.
        """
        mock_skiplagged_client.search_flights = AsyncMock(return_value=_make_result())

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)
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

        assert mock_skiplagged_client.search_flights.call_args.kwargs["cabin"] == "business"

    @pytest.mark.asyncio
    async def test_execute_client_returns_failure(self, mock_skiplagged_client, mock_db):
        """Test handling when client returns a failed FlightSearchResult."""
        mock_skiplagged_client.search_flights = AsyncMock(
            return_value=_make_result(success=False, error="Route not found")
        )

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)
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
    async def test_execute_unexpected_error(self, mock_skiplagged_client, mock_db):
        """Test handling of unexpected exceptions."""
        mock_skiplagged_client.search_flights = AsyncMock(
            side_effect=RuntimeError("Unexpected failure")
        )

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)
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

    def test_format_includes_flight_numbers(self, mock_skiplagged_client):
        """Test _format_results includes airline names and carrier codes."""
        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)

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

    def test_format_handles_none_times(self, mock_skiplagged_client):
        """Test _format_results handles None departure/arrival times."""
        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)

        flight = FlightSearchFlight(
            departure_airport="SFO",
            arrival_airport="CDG",
            departure_time=None,
            arrival_time=None,
            duration_minutes=640,
            stops=0,
            price_amount=Decimal("900.00"),
            price_currency="USD",
            provider="skiplagged",
        )
        result = tool._format_results(_make_result(flights=[flight]))

        assert result["flights"][0]["departure_time"] is None
        assert result["flights"][0]["arrival_time"] is None

    @pytest.mark.asyncio
    async def test_execute_mcp_base_error(self, mock_skiplagged_client, mock_db):
        """Test handling of base SkiplaggedMCPError."""
        mock_skiplagged_client.search_flights = AsyncMock(
            side_effect=SkiplaggedMCPError("Generic MCP error")
        )

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)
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


# =============================================================================
# Provider dispatch (flight_provider app setting)
# =============================================================================


def _provider_db(provider: str):
    """Mock DB session whose app-setting row selects the given provider."""
    db = AsyncMock()
    setting_row = MagicMock()
    setting_row.value = provider
    db.get = AsyncMock(return_value=setting_row)
    return db


class TestProviderDispatch:
    """The tool routes to the client selected by the flight_provider setting."""

    @pytest.fixture
    def kiwi_flag_db(self):
        """Mock DB session whose setting row selects Kiwi."""
        return _provider_db("kiwi")

    @pytest.mark.asyncio
    async def test_flag_on_routes_to_kiwi_client(self, mock_skiplagged_client, kiwi_flag_db):
        kiwi = MagicMock()
        kiwi.search_flights = AsyncMock(
            return_value=_make_result(flights=[_make_flight()], provider="kiwi")
        )
        mock_skiplagged_client.search_flights = AsyncMock()

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client, kiwi=kiwi)
        result = await tool.execute(
            args={"origin": "SFO", "destination": "RDM", "departure_date": "2026-08-22"},
            user_id="test-user",
            db=kiwi_flag_db,
        )

        assert result.success is True
        kiwi.search_flights.assert_awaited_once()
        mock_skiplagged_client.search_flights.assert_not_called()
        assert result.data["provider"] == "kiwi"

    @pytest.mark.asyncio
    async def test_fast_flights_setting_routes_to_fast_flights_client(
        self, mock_skiplagged_client
    ):
        fast = MagicMock()
        fast.search_flights = AsyncMock(
            return_value=_make_result(flights=[_make_flight()], provider="fast_flights")
        )
        mock_skiplagged_client.search_flights = AsyncMock()

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client, fast_flights=fast)
        result = await tool.execute(
            args={"origin": "SFO", "destination": "RDM", "departure_date": "2026-08-22"},
            user_id="test-user",
            db=_provider_db("fast_flights"),
        )

        assert result.success is True
        fast.search_flights.assert_awaited_once()
        mock_skiplagged_client.search_flights.assert_not_called()
        assert result.data["provider"] == "fast_flights"

    @pytest.mark.asyncio
    async def test_fast_flights_error_returns_tool_error(self, mock_skiplagged_client):
        from app.clients.fast_flights import FastFlightsTransientError

        fast = MagicMock()
        fast.search_flights = AsyncMock(
            side_effect=FastFlightsTransientError("google blocked us")
        )

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client, fast_flights=fast)
        result = await tool.execute(
            args={"origin": "SFO", "destination": "RDM", "departure_date": "2026-08-22"},
            user_id="test-user",
            db=_provider_db("fast_flights"),
        )

        assert result.success is False
        assert "google blocked us" in result.error

    @pytest.mark.asyncio
    async def test_flag_off_routes_to_skiplagged_client(self, mock_skiplagged_client, mock_db):
        kiwi = MagicMock()
        kiwi.search_flights = AsyncMock()
        mock_skiplagged_client.search_flights = AsyncMock(
            return_value=_make_result(flights=[_make_flight()])
        )

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client, kiwi=kiwi)
        result = await tool.execute(
            args={"origin": "SFO", "destination": "CDG", "departure_date": "2026-06-15"},
            user_id="test-user",
            db=mock_db,
        )

        assert result.success is True
        mock_skiplagged_client.search_flights.assert_awaited_once()
        kiwi.search_flights.assert_not_called()
        assert result.data["provider"] == "skiplagged"

    @pytest.mark.asyncio
    async def test_kiwi_mcp_error_returns_tool_error(self, mock_skiplagged_client, kiwi_flag_db):
        from app.clients.kiwi import KiwiMCPError

        kiwi = MagicMock()
        kiwi.search_flights = AsyncMock(side_effect=KiwiMCPError("kiwi down"))

        tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client, kiwi=kiwi)
        result = await tool.execute(
            args={"origin": "SFO", "destination": "RDM", "departure_date": "2026-08-22"},
            user_id="test-user",
            db=kiwi_flag_db,
        )

        assert result.success is False
        assert "kiwi down" in result.error


class TestFormatStops:
    """Chat search reports stops the way trip detail does: nonstop only when
    every leg is (2026-12-10 decision)."""

    @staticmethod
    def _round_trip(flight: FlightSearchFlight, provider: str = "skiplagged") -> FlightSearchResult:
        result = _make_result(flights=[flight], provider=provider)
        result.return_date = "2026-06-22"
        result.is_round_trip = True
        return result

    def test_connecting_return_is_not_direct(self):
        flight = _make_flight().model_copy(
            update=leg_stops(0, 1, round_trip=True)
        )
        f = SearchFlightsSkiplaggedTool._format_results(self._round_trip(flight))["flights"][0]
        assert f["stops"] == 1
        assert f["outbound_stops"] == 0
        assert f["return_stops"] == 1
        assert f["stops_text"] == "Direct out, 1 stop back"

    def test_unitemized_return_reports_unknown_not_direct(self):
        flight = _make_flight().model_copy(
            update=leg_stops(0, None, round_trip=True)
        )
        f = SearchFlightsSkiplaggedTool._format_results(
            self._round_trip(flight, provider="fast_flights")
        )["flights"][0]
        assert f["stops"] is None
        assert f["outbound_stops"] == 0
        assert f["return_stops"] is None
        assert f["stops_text"] == "Direct out, return stops unknown"

    def test_a_price_that_is_not_one_ticket_says_so(self):
        def note(**marks):
            result = self._round_trip(_make_flight().model_copy(update=marks))
            return SearchFlightsSkiplaggedTool._format_results(result)["flights"][0]["price_note"]

        assert note() is None
        assert "no return flight is named" in note(return_unnamed=True)
        assert "Separate tickets" in note(separate_tickets=True)
        both = note(return_unnamed=True, separate_tickets=True)
        assert "no return flight is named" in both and "Separate tickets" in both

    def test_one_way_keeps_its_count(self):
        flight = _make_flight(stops=1).model_copy(
            update=leg_stops(1, None, round_trip=False)
        )
        f = SearchFlightsSkiplaggedTool._format_results(_make_result(flights=[flight]))["flights"][0]
        assert f["stops"] == 1
        assert f["return_stops"] is None
        assert f["stops_text"] == "1 stop"

    def test_flight_without_per_leg_fields_falls_back_to_stops(self):
        f = SearchFlightsSkiplaggedTool._format_results(
            _make_result(flights=[_make_flight(stops=2)])
        )["flights"][0]
        assert f["outbound_stops"] == 2
        assert f["stops"] == 2


async def test_flights_come_from_searchapi_with_what_its_prices_mean(mock_skiplagged_client, mock_db, monkeypatch):
    from types import SimpleNamespace

    from app.clients.searchapi import SearchApiTransientError
    from app.services import flight_provider
    from app.tools import search_flights_skiplagged as module

    mock_db.get.return_value = SimpleNamespace(value="searchapi")
    client = MagicMock()
    client.search_flights = AsyncMock(
        return_value=FlightSearchResult(
            flights=[_make_flight()],
            origin="SFO",
            destination="CDG",
            departure_date="2026-06-15",
            is_round_trip=False,
            total_results=1,
            provider="searchapi",
        )
    )
    real = flight_provider.get_flight_client
    monkeypatch.setattr(module, "get_flight_client", lambda name: client if name == "searchapi" else real(name))
    tool = SearchFlightsSkiplaggedTool(client=mock_skiplagged_client)
    args = {"origin": "SFO", "destination": "CDG", "departure_date": "2026-06-15"}
    result = await tool.execute(args, "user", mock_db)
    assert result.success and result.data["note"] == module.LOWEST_PRICE_NOTE
    client.search_flights.side_effect = SearchApiTransientError("down")
    assert (await tool.execute(args, "user", mock_db)).success is False
