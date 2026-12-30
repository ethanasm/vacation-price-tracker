"""Tests for SearchHotelsTool.
"""

from __future__ import annotations

from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from app.clients.searchapi import SearchApiTransientError
from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult
from app.tools.search_hotels import SearchHotelsTool

# =============================================================================
# Fixtures
# =============================================================================


@pytest.fixture
def client():
    """Create a mock SearchApiClient."""
    return MagicMock()


@pytest.fixture
def mock_db():
    """Create a mock database session."""
    return AsyncMock()


def _make_hotel(
    hotel_id: str = "hotel_1001",
    name: str = "Test Hotel",
    star_rating: int = 4,
    review_rating: float = 8.5,
    price_per_night: str = "150.00",
    amenities: list[str] | None = None,
    booking_link: str = "https://example.com/hotel/1001",
) -> HotelSearchHotel:
    return HotelSearchHotel(
        id=hotel_id,
        name=name,
        image_url=None,
        star_rating=star_rating,
        review_rating=review_rating,
        review_count=200,
        price_per_night=Decimal(price_per_night),
        price_total=None,
        price_currency="USD",
        chain="Test Chain",
        address="1 Test Street, Paris",
        amenities=amenities or ["Free WiFi", "Pool"],
        booking_link=booking_link,
        rooms=[],
        provider="searchapi",
        raw_data=None,
    )


def _make_hotel_result(hotels=None, success=True, error=None) -> HotelSearchResult:
    return HotelSearchResult(
        hotels=hotels or [],
        city="Paris",
        checkin="2026-06-15",
        checkout="2026-06-18",
        provider="searchapi",
        total_results=len(hotels) if hotels else 0,
        currency="USD",
        success=success,
        error=error,
    )


# =============================================================================
# SearchHotelsTool Tests
# =============================================================================


class TestSearchHotelsTool:
    """Tests for SearchHotelsTool."""

    def test_tool_attributes(self):
        """Test tool has correct name and description."""
        tool = SearchHotelsTool()
        assert tool.name == "search_hotels"
        assert len(tool.description) > 0

    @pytest.mark.asyncio
    async def test_execute_success(self, client, mock_db):
        """Test successful hotel search with formatted output."""
        hotel = _make_hotel(
            name="Hotel Lumière",
            star_rating=4,
            review_rating=9.0,
            price_per_night="200.00",
            amenities=["Free WiFi", "Restaurant", "Spa"],
            booking_link="https://example.com/hotel/lumiere",
        )
        client.search_hotels = AsyncMock(
            return_value=_make_hotel_result(hotels=[hotel])
        )

        tool = SearchHotelsTool(client=client)
        result = await tool.execute(
            args={
                "city": "Paris",
                "checkin": "2026-06-15",
                "checkout": "2026-06-18",
            },
            user_id="test-user-123",
            db=mock_db,
        )

        assert result.success is True
        assert result.data is not None
        assert result.data["count"] == 1
        assert result.data["provider"] == "searchapi"
        assert result.data["city"] == "Paris"
        assert result.data["checkin"] == "2026-06-15"
        assert result.data["checkout"] == "2026-06-18"

        h = result.data["hotels"][0]
        assert h["name"] == "Hotel Lumière"
        assert h["star_rating"] == 4
        assert h["review_rating"] == 9.0
        assert h["price_per_night"] == "200.00"
        assert h["booking_link"] == "https://example.com/hotel/lumiere"
        assert "Free WiFi" in h["amenities"]

    @pytest.mark.asyncio
    async def test_prices_for_several_rooms_say_they_are_for_one(self, client, mock_db):
        """SearchApi has no rooms setting, so the assistant must not call one room's price the stay's."""
        client.search_hotels = AsyncMock(return_value=_make_hotel_result(hotels=[_make_hotel()]))
        dates = {"city": "Paris", "checkin": "2026-06-15", "checkout": "2026-06-18"}

        two = await SearchHotelsTool(client=client).execute(args={**dates, "rooms": 2}, user_id="u", db=mock_db)
        one = await SearchHotelsTool(client=client).execute(args=dates, user_id="u", db=mock_db)

        assert two.data["note"] == "Prices are for one room. 2 rooms cost about 2 times as much."
        assert "note" not in one.data

    @pytest.mark.asyncio
    async def test_execute_missing_required_params(self, client, mock_db):
        """Test error when required parameters are missing."""
        tool = SearchHotelsTool(client=client)

        # Missing city
        result = await tool.execute(
            args={"checkin": "2026-06-15", "checkout": "2026-06-18"},
            user_id="test-user",
            db=mock_db,
        )
        assert result.success is False
        assert "city" in result.error

        # Missing checkin
        result = await tool.execute(
            args={"city": "Paris", "checkout": "2026-06-18"},
            user_id="test-user",
            db=mock_db,
        )
        assert result.success is False
        assert "checkin" in result.error

        # Missing checkout
        result = await tool.execute(
            args={"city": "Paris", "checkin": "2026-06-15"},
            user_id="test-user",
            db=mock_db,
        )
        assert result.success is False
        assert "checkout" in result.error

    @pytest.mark.asyncio
    async def test_execute_client_error(self, client, mock_db):
        """Test handling of SearchApiTransientError."""
        client.search_hotels = AsyncMock(
            side_effect=SearchApiTransientError("Server unavailable")
        )

        tool = SearchHotelsTool(client=client)
        result = await tool.execute(
            args={
                "city": "Paris",
                "checkin": "2026-06-15",
                "checkout": "2026-06-18",
            },
            user_id="test-user",
            db=mock_db,
        )

        assert result.success is False
        assert "Hotel search failed" in result.error

    @pytest.mark.asyncio
    async def test_execute_empty_results(self, client, mock_db):
        """Test handling of zero results returns success with empty list."""
        client.search_hotels = AsyncMock(
            return_value=_make_hotel_result(hotels=[])
        )

        tool = SearchHotelsTool(client=client)
        result = await tool.execute(
            args={
                "city": "NowhereCity",
                "checkin": "2026-06-15",
                "checkout": "2026-06-18",
            },
            user_id="test-user",
            db=mock_db,
        )

        assert result.success is True
        assert result.data["count"] == 0
        assert result.data["hotels"] == []

    @pytest.mark.asyncio
    async def test_execute_with_optional_params(self, client, mock_db):
        """Test optional params are forwarded to the client."""
        client.search_hotels = AsyncMock(
            return_value=_make_hotel_result()
        )

        tool = SearchHotelsTool(client=client)
        await tool.execute(
            args={
                "city": "Paris",
                "checkin": "2026-06-15",
                "checkout": "2026-06-18",
                "adults": 2,
                "rooms": 2,
                "sort": "price",
                "limit": 50,
                "offset": 75,
            },
            user_id="test-user",
            db=mock_db,
        )

        client.search_hotels.assert_called_once_with(
            city="Paris",
            checkin="2026-06-15",
            checkout="2026-06-18",
            adults=2,
            rooms=2,
            sort="price",
            limit=50,
            offset=75,
        )

    @pytest.mark.asyncio
    async def test_execute_client_returns_failure(self, client, mock_db):
        """Test handling when client returns a failed HotelSearchResult."""
        client.search_hotels = AsyncMock(
            return_value=_make_hotel_result(success=False, error="City not found")
        )

        tool = SearchHotelsTool(client=client)
        result = await tool.execute(
            args={
                "city": "Paris",
                "checkin": "2026-06-15",
                "checkout": "2026-06-18",
            },
            user_id="test-user",
            db=mock_db,
        )

        assert result.success is False
        assert "City not found" in result.error

    @pytest.mark.asyncio
    async def test_execute_budget_exceeded_is_a_search_failure(self, client, mock_db, caplog):
        """A spent budget reads as a failed search, not an unexpected error."""
        from app.core.errors import GlobalBudgetExceeded

        client.search_hotels = AsyncMock(
            side_effect=GlobalBudgetExceeded("daily ceiling reached")
        )

        tool = SearchHotelsTool(client=client)
        with caplog.at_level("WARNING"):
            result = await tool.execute(
                args={"city": "Paris", "checkin": "2026-06-15", "checkout": "2026-06-18"},
                user_id="test-user",
                db=mock_db,
            )

        assert result.success is False
        assert result.error.startswith("Hotel search failed:")
        assert "daily ceiling reached" in result.error
        assert not any(r.exc_info for r in caplog.records)

    @pytest.mark.asyncio
    async def test_execute_unexpected_error(self, client, mock_db):
        """Test handling of unexpected exceptions."""
        client.search_hotels = AsyncMock(
            side_effect=RuntimeError("Unexpected failure")
        )

        tool = SearchHotelsTool(client=client)
        result = await tool.execute(
            args={
                "city": "Paris",
                "checkin": "2026-06-15",
                "checkout": "2026-06-18",
            },
            user_id="test-user",
            db=mock_db,
        )

        assert result.success is False
        assert "unexpected error" in result.error.lower()

    def test_format_includes_hotel_details(self, client):
        """Test _format_results includes stars, review score, amenities."""
        tool = SearchHotelsTool(client=client)

        result = tool._format_results(
            _make_hotel_result(
                hotels=[
                    _make_hotel(
                        name="Grand Palace",
                        star_rating=5,
                        review_rating=9.5,
                        price_per_night="450.00",
                        amenities=["Pool", "Spa", "Free WiFi"],
                    )
                ]
            )
        )

        h = result["hotels"][0]
        assert h["name"] == "Grand Palace"
        assert h["star_rating"] == 5
        assert h["review_rating"] == 9.5
        assert h["price_per_night"] == "450.00"
        assert "Pool" in h["amenities"]
        assert "Spa" in h["amenities"]
