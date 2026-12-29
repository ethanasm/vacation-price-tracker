"""Tests for Skiplagged MCP client."""

from __future__ import annotations

import json
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from app.clients.skiplagged import (
    SkiplaggedClient,
    SkiplaggedConnectionError,
    SkiplaggedRateLimitError,
    SkiplaggedRequestError,
)
from app.schemas.flight_search import FlightSearchResult
from app.services.flight_provider import FlightSearchRequest, search_flights


def _make_sse_response(data: dict, status_code: int = 200, session_id: str = "test-session") -> httpx.Response:
    """Create a mock SSE response."""
    body = f"event: message\ndata: {json.dumps(data)}\n\n"
    headers = {
        "content-type": "text/event-stream",
        "mcp-session-id": session_id,
    }
    return httpx.Response(status_code=status_code, text=body, headers=headers)


def _init_response() -> httpx.Response:
    """Create a successful initialize response."""
    return _make_sse_response({
        "jsonrpc": "2.0",
        "id": 1,
        "result": {
            "protocolVersion": "2024-11-05",
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "@skiplagged/mcp", "version": "0.0.4"},
        },
    })


def _flights_response(num_flights: int = 3, has_more: bool = False) -> httpx.Response:
    """Create a mock flights search response."""
    flights = []
    for i in range(num_flights):
        flights.append({
            "type": "FlightCard",
            "id": f"SFO-CDG-2026-06-15-trip=AF{80 + i}",
            "airlines": "Air France",
            "departure": {"airport": "SFO", "dateTime": "2026-06-15T20:10:00-07:00"},
            "arrival": {"airport": "CDG", "dateTime": "2026-06-16T15:50:00+02:00"},
            "duration": "10h 40m",
            "layovers": 0,
            "price": {"amount": 1200 + i * 50, "currency": "USD"},
            "deepLink": f"https://skiplagged.com/flights/test#{i}",
            "attributes": ["standard", "nonstop"],
        })
    return _make_sse_response({
        "jsonrpc": "2.0",
        "id": 2,
        "result": {
            "content": [{"type": "text", "text": "flights found"}],
            "structuredContent": {
                "flights": flights,
                "pagination": {
                    "totalAvailable": 100 if has_more else num_flights,
                    "currentlyShowing": num_flights,
                    "offset": 0,
                    "limit": 75,
                    "hasMoreResults": has_more,
                },
            },
        },
    })


def _hotels_response(num_hotels: int = 2, has_more: bool = False) -> httpx.Response:
    """Create a mock hotels search response."""
    hotels = []
    for i in range(num_hotels):
        hotels.append({
            "type": "HotelCard",
            "id": f"hotel_{1000 + i}",
            "name": f"Test Hotel {i}",
            "imageUrl": f"https://example.com/hotel{i}.jpg",
            "rating": {"stars": 4, "text": "4 stars"},
            "price": {"amount": 100.0 + i * 20, "currency": "USD", "text": f"${100 + i * 20}/night"},
            "chain": "Test Chain",
            "location": f"{i} Test Street",
            "amenities": ["Free internet", "Pool"],
            "deepLink": f"https://skiplagged.com/hotel/{1000 + i}",
        })
    return _make_sse_response({
        "jsonrpc": "2.0",
        "id": 2,
        "result": {
            "content": [{"type": "text", "text": "hotels found"}],
            "structuredContent": {
                "results": hotels,
                "pagination": {
                    "totalAvailable": 50 if has_more else num_hotels,
                    "currentlyShowing": num_hotels,
                    "offset": 0,
                    "limit": 75,
                    "hasMoreResults": has_more,
                },
            },
        },
    })


class TestSkiplaggedClientInit:
    @pytest.mark.anyio
    async def test_initialize_captures_session_id(self):
        client = SkiplaggedClient()
        mock_post = AsyncMock(return_value=_init_response())
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            await client._ensure_initialized()
        assert client._session_id == "test-session"
        assert client._initialized is True

    @pytest.mark.anyio
    async def test_connection_error_on_timeout(self):
        client = SkiplaggedClient()
        mock_post = AsyncMock(side_effect=httpx.TimeoutException("timeout"))
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedConnectionError):
                await client._ensure_initialized()


class TestSkiplaggedFlightSearch:
    @pytest.mark.anyio
    async def test_search_flights_success(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_flights_response(3))
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_flights("SFO", "CDG", "2026-06-15")
        assert result.success is True
        assert len(result.flights) == 3
        assert result.provider == "skiplagged"
        assert result.flights[0].airline_name == "Air France"
        assert result.flights[0].price_amount == Decimal("1200")

    @pytest.mark.anyio
    async def test_search_flights_parses_flight_numbers(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_flights_response(1))
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_flights("SFO", "CDG", "2026-06-15")
        flight = result.flights[0]
        assert flight.carrier_code == "AF"
        # Flight number parsed from id "SFO-CDG-2026-06-15-trip=AF80"

    @pytest.mark.anyio
    async def test_search_flights_empty_results(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_flights_response(0))
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_flights("SFO", "CDG", "2026-06-15")
        assert result.success is True
        assert result.flights == []
        assert result.total_results == 0

    @pytest.mark.anyio
    async def test_search_flights_always_excludes_hidden_city(self):
        """includeHiddenCity must be False on every flight search call."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        with patch.object(client, "_call_mcp", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = {
                "flights": [],
                "pagination": {
                    "totalAvailable": 0,
                    "currentlyShowing": 0,
                    "offset": 0,
                    "limit": 75,
                    "hasMoreResults": False,
                },
            }
            await client.search_flights("SFO", "ORD", "2026-06-20")
        _tool, params = mock_call.call_args.args
        assert params.get("includeHiddenCity") is False

    @staticmethod
    def _empty_page() -> dict:
        return {
            "flights": [],
            "pagination": {
                "totalAvailable": 0,
                "currentlyShowing": 0,
                "offset": 0,
                "limit": 75,
                "hasMoreResults": False,
            },
        }

    @pytest.mark.anyio
    @pytest.mark.parametrize(
        ("cabin", "expected"),
        [
            ("economy", "economy"),
            ("premium_economy", "premium"),
            ("business", "business"),
            ("first", "first"),
        ],
    )
    async def test_cabin_maps_onto_skiplagged_fare_class(self, cabin, expected):
        """Skiplagged filters by cabin via `fareClass` — only premium economy is respelled.

        This client sent no cabin at all until 2026-08-06, so every search
        silently took the API's `economy` default; a first-class trip was
        tracked at economy prices with nothing to show for it.
        """
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        with patch.object(client, "_call_mcp", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = self._empty_page()
            await client.search_flights("SFO", "JFK", "2026-09-15", cabin=cabin)
        _tool, params = mock_call.call_args.args
        assert params["fareClass"] == expected

    @pytest.mark.anyio
    async def test_no_cabin_sends_no_fare_class(self):
        """Absent a preference, let the API pick its own default rather than guessing."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        with patch.object(client, "_call_mcp", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = self._empty_page()
            await client.search_flights("SFO", "JFK", "2026-09-15")
        _tool, params = mock_call.call_args.args
        assert "fareClass" not in params

    @pytest.mark.anyio
    async def test_unknown_cabin_is_dropped_not_forwarded(self):
        """The tool rejects values outside its enum, so never pass one through."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        with patch.object(client, "_call_mcp", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = self._empty_page()
            await client.search_flights("SFO", "JFK", "2026-09-15", cabin="sleeper-pod")
        _tool, params = mock_call.call_args.args
        assert "fareClass" not in params

    @pytest.mark.anyio
    async def test_tracking_path_forwards_cabin(self):
        """The worker's sweep must not lose the cabin."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        with patch.object(client, "_call_mcp", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = self._empty_page()
            await client.search_flights_all(
                "SFO", "JFK", "2026-09-15", cabin="business"
            )
        mock_call.assert_awaited_once()
        assert mock_call.call_args.args[1]["fareClass"] == "business"

    @pytest.mark.anyio
    async def test_search_flights_all_always_excludes_hidden_city(self):
        """includeHiddenCity must be False on every paginated call too."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        with patch.object(client, "_call_mcp", new_callable=AsyncMock) as mock_call:
            mock_call.return_value = {
                "flights": [],
                "pagination": {
                    "totalAvailable": 0,
                    "currentlyShowing": 0,
                    "offset": 0,
                    "limit": 75,
                    "hasMoreResults": False,
                },
            }
            await client.search_flights_all("SFO", "ORD", "2026-06-20")
        for call in mock_call.call_args_list:
            _tool, params = call.args
            assert params.get("includeHiddenCity") is False

    @pytest.mark.anyio
    async def test_search_flights_unexpected_exception_returns_error_result(self):
        """Non-MCP exceptions in _search_flights_page produce a failed result."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        with patch.object(
            client, "_call_mcp", side_effect=RuntimeError("network gone")
        ):
            result = await client.search_flights(
                "SFO", "CDG", "2026-06-15", return_date="2026-06-22"
            )
        assert result.success is False
        assert result.flights == []
        assert result.origin == "SFO"
        assert result.destination == "CDG"
        assert result.departure_date == "2026-06-15"
        assert result.return_date == "2026-06-22"
        assert result.is_round_trip is True
        assert result.provider == "skiplagged"
        assert result.total_results == 0
        assert "network gone" in (result.error or "")


class TestSkiplaggedHotelSearch:
    @pytest.mark.anyio
    async def test_search_hotels_success(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_hotels_response(2))
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_hotels("Paris", "2026-06-15", "2026-06-18")
        assert result.success is True
        assert len(result.hotels) == 2
        assert result.hotels[0].name == "Test Hotel 0"
        assert result.hotels[0].price_per_night == Decimal("100.0")

    @pytest.mark.anyio
    async def test_search_hotels_unexpected_exception_returns_error_result(self):
        """Non-MCP exceptions in _search_hotels_page produce a failed result."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        with patch.object(
            client, "_call_mcp", side_effect=RuntimeError("boom")
        ):
            result = await client.search_hotels("Paris", "2026-06-15", "2026-06-18")
        assert result.success is False
        assert result.hotels == []
        assert result.city == "Paris"
        assert result.checkin == "2026-06-15"
        assert result.checkout == "2026-06-18"
        assert result.provider == "skiplagged"
        assert result.total_results == 0
        assert "boom" in (result.error or "")


class TestSkiplaggedPagination:
    @pytest.mark.anyio
    @pytest.mark.parametrize(
        ("asked", "sent"),
        [((75, 0), (75, 0)), ((75, 75), (25, 75)), ((300, 0), (100, 0)), ((0, -5), (1, 0)), ((75, 100), None)],
    )
    async def test_a_flight_page_never_reaches_past_the_first_100_results(self, asked, sent):
        """Skiplagged refuses the whole search when limit + offset is over 100."""
        client = SkiplaggedClient()
        with patch.object(client, "_call_mcp", new_callable=AsyncMock, return_value={"flights": []}) as call:
            result = await client.search_flights("SFO", "CDG", "2026-06-15", limit=asked[0], offset=asked[1])
        assert result.success is True and result.flights == []
        assert [(c.args[1]["limit"], c.args[1]["offset"]) for c in call.call_args_list] == ([sent] if sent else [])

    @pytest.mark.anyio
    async def test_search_flights_all_is_one_page_of_100(self):
        client = SkiplaggedClient()
        page = {"flights": [], "pagination": {"totalAvailable": 300, "hasMoreResults": True}}
        with patch.object(client, "_call_mcp", new_callable=AsyncMock, return_value=page) as call:
            await client.search_flights_all("SFO", "CDG", "2026-06-15")
        assert [(c.args[1]["limit"], c.args[1]["offset"]) for c in call.call_args_list] == [(100, 0)]


    @pytest.mark.anyio
    async def test_only_tracking_leaves_out_round_trips_that_name_no_return(self):
        client = SkiplaggedClient()
        fare = {"id": "SFO-CDG-2026-06-15-2026-06-22-trip=AF80", "priceBasis": "from", "price": {"amount": 852}}
        pair = {**fare, "id": f"{fare['id']},AF81", "priceBasis": "separate_tickets"}
        search = ("SFO", "CDG", "2026-06-15", "2026-06-22")
        with patch.object(client, "_call_mcp", new_callable=AsyncMock, return_value={"flights": [fare, pair]}):
            tracked = await client.search_flights_all(*search)
            chat = await client.search_flights(*search)
        assert [f.return_unnamed for f in tracked.flights] == [False]
        assert [f.return_unnamed for f in chat.flights] == [True, False]

    @pytest.mark.anyio
    async def test_no_exact_fare_moves_on_to_kiwi_but_no_flights_is_an_answer(self):
        fare = {"id": "SFO-CDG-2026-06-15-2026-06-22-trip=AF80", "priceBasis": "from", "price": {"amount": 852}}
        skiplagged, kiwi = SkiplaggedClient(), AsyncMock()
        kiwi.search_flights_all.return_value = FlightSearchResult(
            origin="SFO", destination="CDG", departure_date="2026-06-15", provider="kiwi"
        )
        request = FlightSearchRequest("SFO", "CDG", "2026-06-15", return_date="2026-06-22")
        answered = []
        for flights in ([fare], []):
            with patch.object(skiplagged, "_call_mcp", new_callable=AsyncMock, return_value={"flights": flights}):
                result = await search_flights(
                    "skiplagged",
                    request,
                    client_factory=lambda name: skiplagged if name == "skiplagged" else kiwi,
                    all_pages=True,
                    failover=True,
                )
            answered.append(result.provider)
        assert answered == ["kiwi", "skiplagged"]


class TestSkiplaggedErrorHandling:
    @pytest.mark.anyio
    async def test_session_reset_on_400(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "old-session"
        error_response = httpx.Response(400, text="Bad Request", headers={"content-type": "text/plain"})
        mock_post = AsyncMock(return_value=error_response)
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedRequestError):
                await client.search_flights("SFO", "CDG", "2026-06-15")
        assert client._initialized is False
        assert client._session_id is None

    @pytest.mark.anyio
    async def test_connection_error_on_network_failure(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(side_effect=httpx.ConnectError("connection refused"))
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedConnectionError):
                await client.search_flights("SFO", "CDG", "2026-06-15")


def _http_429(retry_after: str | None = None) -> httpx.Response:
    """Create an HTTP 429 response, optionally with a Retry-After header."""
    headers = {"content-type": "text/plain"}
    if retry_after is not None:
        headers["retry-after"] = retry_after
    return httpx.Response(status_code=429, text="Too Many Requests", headers=headers)


def _payload_rate_limit_error() -> httpx.Response:
    """A 200 response whose JSON-RPC error message encodes an upstream 429.

    This mirrors how the hosted Skiplagged MCP surfaces a throttled fare backend:
    "Failed to fetch from search: Request failed with status code 429".
    """
    return _make_sse_response({
        "jsonrpc": "2.0",
        "id": 2,
        "error": {
            "code": -32603,
            "message": "Failed to fetch from search: Request failed with status code 429",
        },
    })


def _tool_rate_limit_error() -> httpx.Response:
    """A 200 tools/call result flagged isError with a 429 message in its content."""
    return _make_sse_response({
        "jsonrpc": "2.0",
        "id": 2,
        "result": {
            "isError": True,
            "content": [
                {"type": "text", "text": "Failed to fetch from search: Request failed with status code 429"},
            ],
        },
    })


class TestSkiplaggedRateLimit:
    @pytest.mark.anyio
    async def test_http_429_raises_rate_limit_after_retries(self):
        """A persistent HTTP 429 retries the bounded number of times, then raises."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_http_429())
        with (
            patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient,
            patch("app.clients.skiplagged.asyncio.sleep", new_callable=AsyncMock) as mock_sleep,
        ):
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedRateLimitError):
                await client.search_flights("SFO", "CDG", "2026-06-15")
        # 1 initial attempt + MAX_TRANSIENT_RETRIES (2) = 3 posts, 2 backoff sleeps.
        assert mock_post.await_count == 3
        assert mock_sleep.await_count == 2

    @pytest.mark.anyio
    async def test_in_payload_429_message_classified_as_rate_limit(self):
        """An upstream 429 surfaced inside the JSON-RPC error message is a rate limit."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_payload_rate_limit_error())
        with (
            patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient,
            patch("app.clients.skiplagged.asyncio.sleep", new_callable=AsyncMock),
        ):
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedRateLimitError):
                await client.search_flights("SFO", "CDG", "2026-06-15")

    @pytest.mark.anyio
    async def test_tool_iserror_429_classified_as_rate_limit(self):
        """An upstream 429 surfaced as an isError tool result is a rate limit."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_tool_rate_limit_error())
        with (
            patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient,
            patch("app.clients.skiplagged.asyncio.sleep", new_callable=AsyncMock),
        ):
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedRateLimitError):
                await client.search_flights("SFO", "CDG", "2026-06-15")

    @pytest.mark.anyio
    async def test_recovers_after_transient_429(self):
        """A 429 followed by a good response should retry and succeed."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(side_effect=[_http_429(), _flights_response(2)])
        with (
            patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient,
            patch("app.clients.skiplagged.asyncio.sleep", new_callable=AsyncMock),
        ):
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_flights("SFO", "CDG", "2026-06-15")
        assert result.success is True
        assert len(result.flights) == 2
        assert mock_post.await_count == 2

    @pytest.mark.anyio
    async def test_long_retry_after_fails_fast_without_retrying(self):
        """A Retry-After longer than the local cap should not block; fail immediately."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_http_429(retry_after="60"))
        with (
            patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient,
            patch("app.clients.skiplagged.asyncio.sleep", new_callable=AsyncMock) as mock_sleep,
        ):
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedRateLimitError) as exc_info:
                await client.search_flights("SFO", "CDG", "2026-06-15")
        assert exc_info.value.retry_after == 60.0
        assert mock_post.await_count == 1  # no retry
        assert mock_sleep.await_count == 0


def _hotel_details_response() -> httpx.Response:
    """Create a mock hotel details response."""
    return _make_sse_response({
        "jsonrpc": "2.0",
        "id": 3,
        "result": {
            "content": [{"type": "text", "text": "hotel details"}],
            "structuredContent": {
                "hotelId": "1001",
                "hotelName": "Test Hotel",
                "starRating": 4,
                "reviewRating": 8.5,
                "reviewCount": 250,
                "totalPriceInDollars": 500.0,
                "chainName": "Test Chain",
                "amenityNames": ["Pool", "Gym"],
                "address": "123 Main St",
                "cityName": "Paris",
                "countryName": "France",
                "description": "A lovely hotel",
                "checkinDate": "2026-06-15",
                "checkoutDate": "2026-06-18",
                "location": {"lat": 48.85, "lng": 2.35},
                "rooms": [
                    {
                        "id": "room-1",
                        "title": "Deluxe King",
                        "occupancyLimit": 2,
                        "pricePerNightInDollars": 150.0,
                        "totalPriceInDollars": 450.0,
                        "taxesAndFeesInDollars": 50.0,
                        "currency": "USD",
                        "refundable": True,
                        "freeCancellation": True,
                        "bedTypes": ["King"],
                        "bookingLink": "https://skiplagged.com/book",
                        "source": "test",
                    }
                ],
            },
        },
    })


class TestSkiplaggedHotelPagination:
    @pytest.mark.anyio
    async def test_search_hotels_all_follows_pages(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        responses = [_hotels_response(2, has_more=True), _hotels_response(1, has_more=False)]
        mock_post = AsyncMock(side_effect=responses)
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_hotels_all(
                "Paris", "2026-06-15", "2026-06-18", max_pages=4,
            )
        assert result.success is True
        assert len(result.hotels) == 3

    @pytest.mark.anyio
    async def test_search_hotels_all_respects_max_pages(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        responses = [_hotels_response(2, has_more=True), _hotels_response(2, has_more=True)]
        mock_post = AsyncMock(side_effect=responses)
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_hotels_all(
                "Paris", "2026-06-15", "2026-06-18", max_pages=2,
            )
        assert len(result.hotels) == 4


def _hotels_page(start: int, count: int, has_more: bool) -> dict:
    """An `sk_hotels_search` structuredContent payload, as `_call_mcp` returns it."""
    return {
        "results": [
            {
                "id": f"hotel_{start + i}",
                "name": f"Test Hotel {start + i}",
                "rating": {"stars": 4},
                "price": {"amount": 100.0 + i, "currency": "USD"},
            }
            for i in range(count)
        ],
        "pagination": {"totalAvailable": 500, "currentlyShowing": count, "hasMoreResults": has_more},
    }


class TestSkiplaggedHotelPageWindow:
    """`sk_hotels_search` refuses limit + offset > 100 (tools/list: limit <= 100,
    offset <= 99, "limit + offset must not exceed 100")."""

    @pytest.mark.anyio
    async def test_search_hotels_all_never_requests_past_the_cap(self):
        client = SkiplaggedClient()
        calls: list[dict] = []

        async def fake_call(tool, params):
            calls.append(dict(params))
            return _hotels_page(params["offset"], params["limit"], has_more=True)

        with patch.object(client, "_call_mcp", side_effect=fake_call):
            result = await client.search_hotels_all(
                "Paris", "2026-06-15", "2026-06-18", limit=75, max_pages=4,
            )

        assert [(c["limit"], c["offset"]) for c in calls] == [(75, 0), (25, 75)]
        assert all(c["limit"] + c["offset"] <= 100 for c in calls)
        assert len(result.hotels) == 100
        assert result.success is True

    @pytest.mark.anyio
    @pytest.mark.parametrize(
        ("limit", "offset", "expected"),
        [
            (80, 50, (50, 50)),
            (150, 0, (100, 0)),
            (0, 0, (1, 0)),
            (75, -5, (75, 0)),
        ],
    )
    async def test_single_page_window_is_clamped(self, limit, offset, expected):
        client = SkiplaggedClient()
        mock_call = AsyncMock(return_value=_hotels_page(0, 1, has_more=False))

        with patch.object(client, "_call_mcp", mock_call):
            await client.search_hotels("Paris", "2026-06-15", "2026-06-18", limit=limit, offset=offset)

        params = mock_call.call_args.args[1]
        assert (params["limit"], params["offset"]) == expected


    @pytest.mark.anyio
    async def test_offset_past_the_cap_returns_empty_without_a_call(self):
        client = SkiplaggedClient()
        mock_call = AsyncMock()

        with patch.object(client, "_call_mcp", mock_call):
            result = await client.search_hotels("Paris", "2026-06-15", "2026-06-18", offset=100)

        mock_call.assert_not_awaited()
        assert result.success is True
        assert result.hotels == []

    @pytest.mark.anyio
    @pytest.mark.parametrize("limit", [0, -10])
    async def test_non_positive_limit_still_advances(self, limit):
        client = SkiplaggedClient()
        calls: list[tuple[int, int]] = []

        async def fake_call(tool, params):
            calls.append((params["limit"], params["offset"]))
            return _hotels_page(params["offset"], params["limit"], has_more=True)

        with patch.object(client, "_call_mcp", side_effect=fake_call):
            result = await client.search_hotels_all(
                "Paris", "2026-06-15", "2026-06-18", limit=limit, max_pages=3,
            )

        assert calls == [(1, 0), (1, 1), (1, 2)]
        assert [h.id for h in result.hotels] == ["hotel_0", "hotel_1", "hotel_2"]


class TestSkiplaggedHotelPartialPages:
    @pytest.mark.anyio
    @pytest.mark.parametrize(
        "page_two_error",
        [
            SkiplaggedRequestError("sk_hotels_search refused the request"),
            RuntimeError("parser refused the request"),
        ],
        ids=["mcp_error", "unexpected_error"],
    )
    async def test_later_page_failure_keeps_earlier_pages(self, caplog, page_two_error):
        client = SkiplaggedClient()
        mock_call = AsyncMock(side_effect=[_hotels_page(0, 50, has_more=True), page_two_error])

        with patch.object(client, "_call_mcp", mock_call), caplog.at_level("WARNING"):
            result = await client.search_hotels_all(
                "Paris", "2026-06-15", "2026-06-18", limit=50, max_pages=4,
            )

        assert mock_call.await_count == 2
        assert [h.id for h in result.hotels] == [f"hotel_{i}" for i in range(50)]
        assert result.success is True
        assert "refused" in (result.error or "")
        partial = [r for r in caplog.records if getattr(r, "event", None) == "skiplagged.hotels.partial_pages"]
        assert len(partial) == 1
        assert partial[0].levelname == "WARNING"
        assert partial[0].pages_fetched == 1
        assert partial[0].hotels_kept == 50

    @pytest.mark.anyio
    async def test_first_page_unexpected_error_returns_failed_result(self):
        client = SkiplaggedClient()
        with patch.object(client, "_call_mcp", side_effect=RuntimeError("boom")):
            result = await client.search_hotels_all("Paris", "2026-06-15", "2026-06-18")
        assert result.success is False
        assert result.hotels == []
        assert "boom" in (result.error or "")

    @pytest.mark.anyio
    async def test_first_page_failure_still_raises(self):
        client = SkiplaggedClient()
        with (
            patch.object(client, "_call_mcp", side_effect=SkiplaggedRequestError("down")),
            pytest.raises(SkiplaggedRequestError),
        ):
            await client.search_hotels_all("Paris", "2026-06-15", "2026-06-18")

    @pytest.mark.anyio
    @pytest.mark.parametrize("trip_on_call", [1, 2])
    async def test_spent_budget_raises_on_any_page(self, monkeypatch, trip_on_call):
        import app.clients.skiplagged as sk_module
        from app.core.errors import GlobalBudgetExceeded

        seen = {"n": 0}

        async def budget(metric, amount, limit, **kwargs):
            seen["n"] += 1
            return seen["n"] < trip_on_call, seen["n"]

        monkeypatch.setattr(sk_module, "incr_and_check_global_budget", budget)

        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        send = AsyncMock(side_effect=[_hotels_response(2, has_more=True), _hotels_response(2, has_more=True)])
        monkeypatch.setattr(client, "_send_request", send)

        with pytest.raises(GlobalBudgetExceeded):
            await client.search_hotels_all("Paris", "2026-06-15", "2026-06-18", limit=50, max_pages=4)

        assert send.await_count == trip_on_call - 1


class TestSkiplaggedHotelDetails:
    @pytest.mark.anyio
    async def test_get_hotel_details_success(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_hotel_details_response())
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            detail = await client.get_hotel_details(
                "hotel_1001", "2026-06-15", "2026-06-18",
            )
        assert detail.hotelId == "1001"
        assert detail.hotelName == "Test Hotel"
        assert len(detail.rooms) == 1
        assert detail.rooms[0].title == "Deluxe King"

    @pytest.mark.anyio
    async def test_get_hotel_details_handles_string_id(self):
        """Hotel IDs from search results may be 'hotel_123' format."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_hotel_details_response())
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            # Pass with prefix
            detail = await client.get_hotel_details(
                "hotel_1001", "2026-06-15", "2026-06-18",
            )
        assert detail.hotelId == "1001"


class TestSkiplaggedSseParsing:
    @pytest.mark.anyio
    async def test_sse_with_json_rpc_error_raises(self):
        """JSON-RPC errors in SSE response should raise SkiplaggedRequestError."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        error_response = _make_sse_response({
            "jsonrpc": "2.0",
            "id": 2,
            "error": {"code": -32603, "message": "Internal error"},
        })
        mock_post = AsyncMock(return_value=error_response)
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedRequestError, match="Internal error"):
                await client.search_flights("SFO", "CDG", "2026-06-15")

    @pytest.mark.anyio
    async def test_plain_json_response_is_parsed(self):
        """Non-SSE JSON responses should be parsed directly."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        data = {
            "jsonrpc": "2.0",
            "id": 2,
            "result": {
                "content": [{"type": "text", "text": "ok"}],
                "structuredContent": {"flights": [], "pagination": {
                    "totalAvailable": 0, "currentlyShowing": 0,
                    "offset": 0, "limit": 75, "hasMoreResults": False,
                }},
            },
        }
        json_response = httpx.Response(
            status_code=200,
            text=json.dumps(data),
            headers={"content-type": "application/json", "mcp-session-id": "test-session"},
        )
        mock_post = AsyncMock(return_value=json_response)
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_flights("SFO", "CDG", "2026-06-15")
        assert result.success is True
        assert result.flights == []

    @pytest.mark.anyio
    async def test_invalid_json_response_raises(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        bad_response = httpx.Response(
            status_code=200,
            text="not json at all",
            headers={"content-type": "application/json", "mcp-session-id": "test-session"},
        )
        mock_post = AsyncMock(return_value=bad_response)
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedRequestError):
                await client.search_flights("SFO", "CDG", "2026-06-15")

    @pytest.mark.anyio
    async def test_http_error_raises_connection_error(self):
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(side_effect=httpx.HTTPError("generic http error"))
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            with pytest.raises(SkiplaggedConnectionError):
                await client.search_flights("SFO", "CDG", "2026-06-15")

    @pytest.mark.anyio
    async def test_sse_skips_invalid_json_lines(self):
        """Malformed `data:` lines in SSE are skipped; later valid ones win."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        valid_payload = {
            "jsonrpc": "2.0",
            "id": 2,
            "result": {
                "structuredContent": {
                    "flights": [],
                    "pagination": {
                        "totalAvailable": 0,
                        "currentlyShowing": 0,
                        "offset": 0,
                        "limit": 75,
                        "hasMoreResults": False,
                    },
                },
            },
        }
        sse_text = (
            "data: {not valid json\n\n"
            f"data: {json.dumps(valid_payload)}\n\n"
        )
        sse_response = httpx.Response(
            status_code=200,
            text=sse_text,
            headers={"content-type": "text/event-stream", "mcp-session-id": "test-session"},
        )
        mock_post = AsyncMock(return_value=sse_response)
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_flights("SFO", "CDG", "2026-06-15")
        assert result.success is True
        assert result.flights == []

    @pytest.mark.anyio
    async def test_extract_result_falls_back_to_text_content(self):
        """When `structuredContent` is absent, parse JSON from `content[].text`."""
        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        embedded = {
            "flights": [],
            "pagination": {
                "totalAvailable": 0,
                "currentlyShowing": 0,
                "offset": 0,
                "limit": 75,
                "hasMoreResults": False,
            },
        }
        payload = {
            "jsonrpc": "2.0",
            "id": 2,
            "result": {
                # No structuredContent — forces the content[] text fallback.
                "content": [
                    {"type": "image", "data": "ignored"},
                    {"type": "text", "text": "{ not valid json"},
                    {"type": "text", "text": json.dumps(embedded)},
                ],
            },
        }
        json_response = httpx.Response(
            status_code=200,
            text=json.dumps(payload),
            headers={"content-type": "application/json", "mcp-session-id": "test-session"},
        )
        mock_post = AsyncMock(return_value=json_response)
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_flights("SFO", "CDG", "2026-06-15")
        # The valid JSON in content[1].text was returned, so we get an empty (but successful) result
        assert result.success is True
        assert result.flights == []


class TestSkiplaggedGlobalBudget:
    @pytest.mark.anyio
    async def test_call_mcp_increments_budget_and_proceeds(self, monkeypatch):
        import app.clients.skiplagged as sk_module

        recorded = {}

        async def fake_incr(metric, amount, limit, **kwargs):
            recorded["metric"] = metric
            recorded["amount"] = amount
            return True, amount

        monkeypatch.setattr(sk_module, "incr_and_check_global_budget", fake_incr)

        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"
        mock_post = AsyncMock(return_value=_flights_response(1))
        with patch("app.clients.skiplagged.httpx.AsyncClient") as MockClient:
            MockClient.return_value.__aenter__ = AsyncMock(return_value=MagicMock(post=mock_post))
            MockClient.return_value.__aexit__ = AsyncMock(return_value=False)
            result = await client.search_flights("SFO", "CDG", "2026-06-15")

        assert result.success is True
        assert recorded == {"metric": "skiplagged_calls", "amount": 1}

    @pytest.mark.anyio
    async def test_call_mcp_raises_when_over_budget_before_sending(self, monkeypatch):
        import app.clients.skiplagged as sk_module
        from app.core.errors import GlobalBudgetExceeded

        async def over_budget(metric, amount, limit, **kwargs):
            return False, limit + amount

        monkeypatch.setattr(sk_module, "incr_and_check_global_budget", over_budget)

        client = SkiplaggedClient()
        client._initialized = True
        client._session_id = "test-session"

        send = AsyncMock()
        monkeypatch.setattr(client, "_send_request", send)

        with pytest.raises(GlobalBudgetExceeded):
            await client._call_mcp("sk_flights_search", {"origin": "SFO"})

        send.assert_not_called()


@pytest.mark.anyio
async def test_a_busy_search_waits_as_long_as_skiplagged_asks_and_tries_again():
    """Two searches at once can get this (live, 2026-12-29); it is not a failure."""

    def answer(result: dict) -> httpx.Response:
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": 1, "result": result})

    busy = {"isError": True, "content": [{"type": "text", "text": "Flight search is busy right now. Try again in 1 seconds."}]}
    client = SkiplaggedClient()
    client._initialized = True
    send = AsyncMock(side_effect=[answer(busy), answer({"structuredContent": {"flights": []}})])
    with (
        patch.object(client, "_send_request", send),
        patch("app.clients.skiplagged.asyncio.sleep", new_callable=AsyncMock) as sleep,
    ):
        result = await client.search_flights("SFO", "JFK", "2027-02-11")
        assert result.success is True
        sleep.assert_awaited_once()
        assert 1.0 <= sleep.call_args.args[0] <= 1.5

        send.side_effect = [answer(busy)] * 3
        with pytest.raises(SkiplaggedRateLimitError):
            await client.search_flights("SFO", "JFK", "2027-02-11")


class TestSkiplaggedStopsCountBothLegs:
    """An offer is nonstop only when every leg is (2026-12-10 decision)."""

    @staticmethod
    def _flight(flight_id: str = "SFO-CDG-2026-06-15-trip=AF80", layovers: int = 0, **extra) -> dict:
        return {
            "id": flight_id,
            "airlines": "Air France",
            "departure": {"airport": "SFO", "dateTime": "2026-06-15T20:10:00-07:00"},
            "arrival": {"airport": "CDG", "dateTime": "2026-06-16T15:50:00+02:00"},
            "duration": "10h 40m",
            "layovers": layovers,
            "price": {"amount": 1200, "currency": "USD"},
            "deepLink": "https://skiplagged.com/flights/test",
            **extra,
        }

    def test_a_price_made_of_several_tickets_is_marked(self):
        client = SkiplaggedClient()
        assert client._normalize_flight(self._flight(priceBasis="separate_tickets")).separate_tickets
        assert client._normalize_flight(self._flight(attributes=["virtual-interline"])).separate_tickets
        assert not client._normalize_flight(self._flight(priceBasis="from", attributes=["standard"])).separate_tickets

    def test_a_round_trip_without_a_return_flight_is_marked(self):
        normalize = SkiplaggedClient()._normalize_flight
        assert normalize(self._flight(priceBasis="from"), round_trip=True).return_unnamed
        assert not normalize(self._flight("SFO-CDG-2026-06-15-2026-06-22-trip=AF80,AF81"), round_trip=True).return_unnamed
        assert not normalize(self._flight()).return_unnamed
        # A return the id parser can't read is still named.
        odd = self._flight("SFO-CDG-2026-06-15-2026-06-22-trip=AF80,AF1234A", returnFlight={"layovers": 0})
        assert not normalize(odd, round_trip=True).return_unnamed

    def test_connecting_return_flight_is_not_direct(self):
        data = self._flight(
            "SFO-CDG-2026-06-15-2026-06-22-trip=AF80,AF81-AF82",
            returnFlight={"layovers": 1},
        )
        flight = SkiplaggedClient()._normalize_flight(data, round_trip=True)
        assert flight.stops == 1
        assert flight.outbound_stops == 0
        assert flight.return_stops == 1
        assert flight.stops_text == "Direct out, 1 stop back"

    def test_return_stops_fall_back_to_id_segments(self):
        data = self._flight("SFO-CDG-2026-06-15-2026-06-22-trip=AF80,AF81-AF82-AF83")
        flight = SkiplaggedClient()._normalize_flight(data, round_trip=True)
        assert flight.return_stops == 2
        assert flight.stops == 2
        assert flight.stops_text == "Direct out, 2 stops back"

    def test_nonstop_both_ways_is_direct(self):
        data = self._flight(
            "SFO-CDG-2026-06-15-2026-06-22-trip=AF80,AF81", returnFlight={"layovers": 0}
        )
        flight = SkiplaggedClient()._normalize_flight(data, round_trip=True)
        assert flight.stops == 0
        assert flight.stops_text == "Direct"

    def test_round_trip_without_return_data_says_return_unknown(self):
        flight = SkiplaggedClient()._normalize_flight(self._flight(), round_trip=True)
        assert flight.stops == 0
        assert flight.return_stops is None
        assert flight.stops_text == "Direct out, return stops unknown"

    def test_one_way_keeps_outbound_count(self):
        flight = SkiplaggedClient()._normalize_flight(self._flight(layovers=1))
        assert flight.stops == 1
        assert flight.return_stops is None
        assert flight.stops_text == "1 stop"

    def test_search_passes_round_trip_to_the_normalizer(self):
        data = self._flight(
            "SFO-CDG-2026-06-15-2026-06-22-trip=AF80,AF81-AF82",
            returnFlight={"layovers": 1},
        )
        client = SkiplaggedClient()
        result, _ = client._parse_flights_response(
            {"flights": [data], "pagination": {}}, "SFO", "CDG", "2026-06-15", "2026-06-22"
        )
        flight = result.flights[0]
        assert flight.stops == 1
        assert flight.stops_text == "Direct out, 1 stop back"

    def test_id_segments_win_when_layovers_undercount_the_return(self):
        # Trip detail counts the id's segments; a provider count of 0 must not
        # make chat call a two-segment return "Direct".
        data = self._flight(
            "SFO-CDG-2026-06-15-2026-06-22-trip=AF80,AF81-AF82",
            returnFlight={"layovers": 0},
        )
        flight = SkiplaggedClient()._normalize_flight(data, round_trip=True)
        assert flight.return_stops == 1
        assert flight.stops_text == "Direct out, 1 stop back"

    def test_id_segments_win_when_layovers_undercount_the_outbound(self):
        data = self._flight("SFO-CDG-2026-06-15-trip=AF80-AF81", layovers=0)
        flight = SkiplaggedClient()._normalize_flight(data)
        assert flight.outbound_stops == 1
        assert flight.stops_text == "1 stop"

    def test_bad_layover_counts_do_not_leak_into_the_text(self):
        for bad in (True, None, -1, "2"):
            flight = SkiplaggedClient()._normalize_flight(self._flight(layovers=bad))
            assert flight is not None
            assert flight.stops == 0
            assert flight.stops_text == "Direct"
