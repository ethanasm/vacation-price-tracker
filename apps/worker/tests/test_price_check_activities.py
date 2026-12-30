from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace

import pytest
from app.core.constants import CabinClass, RoomSelectionMode, StopsMode
from app.core.errors import GlobalBudgetExceeded
from app.models.price_snapshot import PriceSnapshot
from worker.activities import price_check as pc
from worker.types import TripDetails

OWNER_ID = uuid.UUID("00000000-0000-0000-0000-0000000000b1")


@dataclass
class DummyResult:
    value: object

    def scalars(self) -> DummyResult:
        return self

    def first(self) -> object:
        return self.value

    def all(self) -> object:
        return self.value


class DummySession:
    def __init__(self, trip, results) -> None:
        self._trip = trip
        self._results = iter(results)
        self.added = None

    async def get(self, _model, _id):
        if _model.__name__ == "AppSetting":
            return None
        return self._trip

    async def execute(self, *_args, **_kwargs):
        return next(self._results)

    def add(self, item) -> None:
        self.added = item

    async def commit(self) -> None:
        return None

    async def refresh(self, _item) -> None:
        return None


class DummySessionManager:
    def __init__(self, session: DummySession) -> None:
        self._session = session

    async def __aenter__(self) -> DummySession:
        return self._session

    async def __aexit__(self, *_exc) -> None:
        return None


class _FlagSession:
    """Session double for the provider-setting read in fetch_flights_activity.

    Returns a row with the given ``flight_provider`` value, or None (registry
    default: Skiplagged) when ``provider`` is None.
    """

    def __init__(self, provider: str | None = None) -> None:
        self._provider = provider

    async def get(self, _model, _name):
        if self._provider is None:
            return None
        return SimpleNamespace(value=self._provider)


@pytest.fixture(autouse=True)
def _legacy_ticket_fields(monkeypatch):
    """These tests' session doubles carry no legs; keep load_trip_details on the
    trip-level path. tests/test_ticket_pricing_activity.py covers the ticket fields
    against a real SQLite database."""

    async def legacy(_session, _trip, _track_flights):
        return {"pricing_path": "legacy"}

    monkeypatch.setattr(pc, "_ticket_fields", legacy)


def _patch_flag_session(monkeypatch, provider: str | None = None) -> None:
    """Point the activity's AsyncSessionLocal at a setting-only session double."""
    session = _FlagSession(provider)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))


def _trip_details() -> dict:
    return {
        "trip_id": str(uuid.uuid4()),
        "origin_airport": "SFO",
        "destination_code": "MCO",
        "is_round_trip": True,
        "depart_date": "2026-02-01",
        "return_date": "2026-02-08",
        "adults": 2,
        "track_flights": True,
        "track_hotels": True,
        "flight_prefs": {
            "airlines": ["UA"],
            "stops_mode": "any",
            "max_stops": None,
            "cabin": "economy",
        },
        "hotel_prefs": {
            "rooms": 1,
            "adults_per_room": 2,
            "city": None,
            "room_selection_mode": "cheapest",
            "preferred_room_types": [],
            "preferred_views": [],
        },
    }


@pytest.mark.asyncio
async def test_load_trip_details(monkeypatch):
    trip_id = uuid.uuid4()
    trip = SimpleNamespace(
        id=trip_id,
        user_id=OWNER_ID,
        origin_airport="SFO",
        destination_code="MCO",
        is_round_trip=True,
        depart_date=date(2026, 2, 1),
        return_date=date(2026, 2, 8),
        adults=2,
        track_flights=True,
        track_hotels=True,
    )
    flight_prefs = SimpleNamespace(
        airlines=["UA"],
        stops_mode=StopsMode.ANY,
        max_stops=None,
        cabin=CabinClass.ECONOMY,
        include_basic_fares=False,
        include_agency_fares=False,
    )
    hotel_prefs = SimpleNamespace(
        rooms=1,
        adults_per_room=2,
        city=None,
        room_selection_mode=RoomSelectionMode.CHEAPEST,
        preferred_room_types=["King"],
        preferred_views=["Ocean"],
        min_star_rating=None,
        check_in=None,
        check_out=None,
        picked_hotel_key="h1:kama",
    )

    session = DummySession(
        trip, [DummyResult(flight_prefs), DummyResult(hotel_prefs), DummyResult([]), DummyResult("owner@example.com")]
    )
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await pc.load_trip_details(str(trip_id))

    assert result["trip_id"] == str(trip_id)
    assert result["track_flights"] is True
    assert result["track_hotels"] is True
    assert result["flight_prefs"]["stops_mode"] == "any"
    assert result["hotel_prefs"]["room_selection_mode"] == "cheapest"
    assert result["hotel_prefs"]["preferred_views"] == ["Ocean"]
    assert result["hotel_prefs"]["city"] is None


@pytest.mark.asyncio
async def test_load_trip_details_returns_track_flags_and_city(monkeypatch):
    trip_id = uuid.uuid4()
    trip = SimpleNamespace(
        id=trip_id,
        user_id=OWNER_ID,
        origin_airport="SFO",
        destination_code="MCO",
        is_round_trip=True,
        depart_date=date(2026, 5, 1),
        return_date=date(2026, 5, 8),
        adults=2,
        track_flights=False,
        track_hotels=True,
    )
    hotel_prefs = SimpleNamespace(
        rooms=1,
        adults_per_room=2,
        city="Downtown Orlando",
        room_selection_mode=RoomSelectionMode.CHEAPEST,
        preferred_room_types=[],
        preferred_views=[],
        min_star_rating=None,
        check_in=None,
        check_out=None,
        picked_hotel_key="h1:kama",
    )

    session = DummySession(
        trip, [DummyResult(None), DummyResult(hotel_prefs), DummyResult([]), DummyResult("owner@example.com")]
    )
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await pc.load_trip_details(str(trip_id))
    assert result["trip_id"] == str(trip_id)
    assert result["track_flights"] is False
    assert result["track_hotels"] is True
    assert result["hotel_prefs"]["city"] == "Downtown Orlando"
    assert result["hotel_prefs"]["picked_hotel_key"] == "h1:kama"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("bought", "expected"),
    [
        (["flight"], (False, True)),
        (["hotel"], (True, False)),
        (["flight", "hotel"], (False, False)),
    ],
)
async def test_load_trip_details_reports_a_bought_side_as_untracked(monkeypatch, bought, expected):
    """A purchase wins over a stale-true tracking flag."""
    trip_id = uuid.uuid4()
    trip = SimpleNamespace(
        id=trip_id,
        user_id=OWNER_ID,
        origin_airport="SFO",
        destination_code="MCO",
        is_round_trip=True,
        depart_date=date(2026, 5, 1),
        return_date=date(2026, 5, 8),
        adults=2,
        track_flights=True,
        track_hotels=True,
    )
    session = DummySession(
        trip, [DummyResult(None), DummyResult(None), DummyResult(bought), DummyResult("owner@example.com")]
    )
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await pc.load_trip_details(str(trip_id))

    assert (result["track_flights"], result["track_hotels"]) == expected


@pytest.mark.asyncio
async def test_load_trip_details_one_way(monkeypatch):
    """One-way trip: return_date is None, no hotel_prefs attached."""
    trip_id = uuid.uuid4()
    trip = SimpleNamespace(
        id=trip_id,
        user_id=OWNER_ID,
        origin_airport="SFO",
        destination_code="MCO",
        is_round_trip=False,
        depart_date=date(2026, 2, 1),
        return_date=None,
        adults=1,
        track_flights=True,
        track_hotels=False,
    )
    flight_prefs = SimpleNamespace(
        airlines=[],
        stops_mode=StopsMode.ANY,
        max_stops=None,
        cabin=CabinClass.ECONOMY,
        include_basic_fares=False,
        include_agency_fares=False,
    )

    session = DummySession(
        trip, [DummyResult(flight_prefs), DummyResult(None), DummyResult([]), DummyResult("owner@example.com")]
    )
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await pc.load_trip_details(str(trip_id))

    assert result["return_date"] is None
    assert result["is_round_trip"] is False
    assert result["hotel_prefs"] is None
    assert result["track_flights"] is True
    assert result["track_hotels"] is False


@pytest.mark.asyncio
async def test_fetch_hotels_skips_for_one_way(monkeypatch):
    """fetch_hotels_activity returns empty offers when return_date is None."""
    trip = _trip_details()
    trip["is_round_trip"] = False
    trip["return_date"] = None
    trip["hotel_prefs"] = None

    result = await pc.fetch_hotels_activity(trip)

    assert result["offers"] == []
    assert result["error"] is None
    assert result["raw"]["status"] == "skipped"


@pytest.mark.asyncio
async def test_load_trip_details_not_found(monkeypatch):
    session = DummySession(None, [])
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))

    with pytest.raises(ValueError, match="Trip not found"):
        await pc.load_trip_details(str(uuid.uuid4()))


@pytest.mark.asyncio
async def test_fetch_flights_activity_mock_mode(monkeypatch):
    """Test that mock mode returns mock data without calling the Skiplagged API."""
    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", True)
    result = await pc.fetch_flights_activity(_trip_details())

    assert len(result["offers"]) > 0
    assert result["error"] is None
    assert result["raw"]["provider"] == "skiplagged_mock"


@pytest.mark.asyncio
async def test_fetch_flights_activity_success(monkeypatch):
    """Test successful flight search via Skiplagged client."""
    from decimal import Decimal
    from unittest.mock import AsyncMock, patch

    from app.schemas.flight_search import FlightSearchFlight, FlightSearchResult

    mock_flight = FlightSearchFlight(
        departure_airport="SFO",
        arrival_airport="MCO",
        price_amount=Decimal("199.99"),
        price_currency="USD",
        price_display="$199.99 USD",
        provider="skiplagged",
        raw_data={"id": "SFO-MCO-2026-02-01-trip=UA200"},
    )
    mock_result = FlightSearchResult(
        flights=[mock_flight],
        origin="SFO",
        destination="MCO",
        departure_date="2026-02-01",
        return_date="2026-02-08",
        is_round_trip=True,
        provider="skiplagged",
        total_results=1,
        currency="USD",
        success=True,
        error=None,
    )
    mock_client = AsyncMock()
    mock_client.search_flights_all = AsyncMock(return_value=mock_result)

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch)
    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        result = await pc.fetch_flights_activity(_trip_details())

    assert len(result["offers"]) == 1
    assert result["offers"][0]["price"] == "199.99"
    assert result["error"] is None


@pytest.mark.asyncio
async def test_fetch_flights_activity_error(monkeypatch):
    """Skiplagged failures propagate so Temporal can retry / fail the workflow."""

    from app.clients.skiplagged import SkiplaggedConnectionError

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch)
    # Every provider down: the sweep fails over now, so an error only
    # reaches Temporal once there is nobody left to ask.
    _all_providers_failing(monkeypatch, SkiplaggedConnectionError("API error"))
    with pytest.raises(SkiplaggedConnectionError, match="API error"):
        await pc.fetch_flights_activity(_trip_details())


@pytest.mark.asyncio
async def test_fetch_hotels_activity_success(monkeypatch):
    """Test successful hotel search via Skiplagged client."""
    from decimal import Decimal
    from unittest.mock import AsyncMock, patch

    from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult
    from app.schemas.skiplagged import SkiplaggedHotelDetail, SkiplaggedRoom

    hotels = [
        HotelSearchHotel(
            id="hotel_1",
            name="Ocean View Hotel",
            price_per_night=Decimal("499.99"),
            price_currency="USD",
            provider="skiplagged",
        )
    ]
    mock_hotel_result = HotelSearchResult(
        hotels=hotels,
        city="MCO",
        checkin="2026-02-01",
        checkout="2026-02-08",
        total_results=1,
        success=True,
    )
    mock_detail = SkiplaggedHotelDetail(
        hotelId="hotel_1",
        hotelName="Ocean View Hotel",
        totalPriceInDollars=499.99,
        checkinDate="2026-02-01",
        checkoutDate="2026-02-08",
        rooms=[
            SkiplaggedRoom(
                id="r1",
                title="Ocean View Suite",
                occupancyLimit=2,
                pricePerNightInDollars=499.99,
                totalPriceInDollars=3499.93,
                taxesAndFeesInDollars=350.0,
                currency="USD",
                refundable=True,
                freeCancellation=True,
                bookingLink="https://example.com",
            )
        ],
    )

    mock_client = AsyncMock()
    mock_client.search_hotels_all = AsyncMock(return_value=mock_hotel_result)
    mock_client.get_hotel_details = AsyncMock(return_value=mock_detail)

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        result = await pc.fetch_hotels_activity(_trip_details())

    assert len(result["offers"]) == 1
    assert result["offers"][0]["name"] == "Ocean View Hotel"
    assert result["error"] is None


@pytest.mark.asyncio
async def test_fetch_hotels_activity_error(monkeypatch):
    """Skiplagged hotel failures propagate to the workflow rather than being swallowed."""
    from unittest.mock import AsyncMock, patch

    from app.clients.skiplagged import SkiplaggedConnectionError

    mock_client = AsyncMock()
    mock_client.search_hotels_all = AsyncMock(side_effect=SkiplaggedConnectionError("API error"))

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        with pytest.raises(SkiplaggedConnectionError, match="API error"):
            await pc.fetch_hotels_activity(_trip_details())


@pytest.mark.asyncio
async def test_fetch_hotels_activity_mock_mode(monkeypatch):
    """Test that mock mode returns mock data without calling the Skiplagged API."""
    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", True)
    result = await pc.fetch_hotels_activity(_trip_details())

    assert len(result["offers"]) > 0
    assert result["error"] is None
    assert result["raw"]["provider"] == "skiplagged_mock"


@pytest.mark.asyncio
async def test_filter_results_activity_builds_summary():
    payload = {
        "flight_result": {"offers": [{"price": "100"}], "raw": {"ok": True}, "error": None},
        "hotel_result": {"offers": [{"price": "200"}], "raw": {"ok": True}, "error": "fail"},
        "flight_prefs": {"airlines": []},
        "hotel_prefs": {"preferred_room_types": [], "preferred_views": []},
    }

    result = await pc.filter_results_activity(payload)

    assert result["raw_data"]["errors"]["hotels"] == "fail"
    assert result["raw_data"]["filtered_counts"] == {"flights": 1, "hotels": 1}


class DummySessionWithDedup:
    """Session mock that supports deduplication queries."""

    def __init__(self, trip, results, recent_snapshot=None) -> None:
        self._trip = trip
        self._results = iter(results)
        self._recent_snapshot = recent_snapshot
        self.added = None
        self._execute_count = 0

    async def get(self, _model, _id):
        return self._trip

    async def execute(self, *_args, **_kwargs):
        # First execute call is for dedup check
        self._execute_count += 1
        if self._execute_count == 1 and self._recent_snapshot is not None:
            return DummyResult(self._recent_snapshot)
        if self._execute_count == 1:
            return DummyResult(None)  # No recent snapshot
        return next(self._results)

    def add(self, item) -> None:
        self.added = item

    async def commit(self) -> None:
        return None

    async def refresh(self, _item) -> None:
        return None


class DummySessionManagerWithDedup:
    def __init__(self, session: DummySessionWithDedup) -> None:
        self._session = session

    async def __aenter__(self) -> DummySessionWithDedup:
        return self._session

    async def __aexit__(self, *_exc) -> None:
        return None


@pytest.mark.asyncio
async def test_save_snapshot_activity(monkeypatch):
    trip_id = str(uuid.uuid4())
    session = DummySessionWithDedup(None, [], recent_snapshot=None)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": trip_id,
        "flights": [{"price": "100.00"}],
        "hotels": [{"price": {"total": "200.00"}}],
        "raw_data": {"ok": True},
    }

    snapshot_id = await pc.save_snapshot_activity(payload)

    assert snapshot_id
    assert session.added.total_price == Decimal("300.00")
    # No provider marker in raw flights metadata → stored as NULL, not faked.
    assert session.added.provider is None


@pytest.mark.asyncio
async def test_save_snapshot_activity_saves_nothing_when_both_sides_were_skipped(monkeypatch):
    """A trip with nothing left to track: no snapshot, so no blank prices either."""
    session = DummySessionWithDedup(None, [], recent_snapshot=None)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": str(uuid.uuid4()),
        "flights": [],
        "hotels": [],
        "raw_data": {
            "flights": {"status": "skipped", "label": "flights"},
            "hotels": {"status": "skipped", "label": "hotels"},
            "errors": {"flights": None, "hotels": None},
        },
    }

    assert await pc.save_snapshot_activity(payload) is None
    assert session.added is None


@pytest.mark.asyncio
async def test_save_snapshot_activity_saves_when_one_side_was_skipped(monkeypatch):
    session = DummySessionWithDedup(None, [], recent_snapshot=None)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": str(uuid.uuid4()),
        "flights": [],
        "hotels": [{"price": "200.00"}],
        "raw_data": {"flights": {"status": "skipped", "label": "flights"}, "hotels": {"ok": True}},
    }

    assert await pc.save_snapshot_activity(payload)
    assert session.added.total_price == Decimal("200.00")


@pytest.mark.asyncio
async def test_save_snapshot_activity_stamps_provider(monkeypatch):
    """Every snapshot carries the provider marker the fetch stamped into raw data."""
    for provider in ("skiplagged", "kiwi", "fast_flights"):
        session = DummySessionWithDedup(None, [], recent_snapshot=None)
        monkeypatch.setattr(pc, "AsyncSessionLocal", lambda s=session: DummySessionManagerWithDedup(s))

        payload = {
            "trip_id": str(uuid.uuid4()),
            "flights": [{"price": "100.00"}],
            "hotels": [],
            "raw_data": {"flights": {"provider": provider}},
        }
        assert await pc.save_snapshot_activity(payload)
        assert session.added.provider == provider


@pytest.mark.asyncio
async def test_save_snapshot_activity_non_string_provider_stored_as_none(monkeypatch):
    session = DummySessionWithDedup(None, [], recent_snapshot=None)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": str(uuid.uuid4()),
        "flights": [{"price": "100.00"}],
        "hotels": [],
        "raw_data": {"flights": {"provider": 42}},
    }
    assert await pc.save_snapshot_activity(payload)
    assert session.added.provider is None


@pytest.mark.asyncio
async def test_save_snapshot_activity_dedup_skips_recent(monkeypatch):
    """Test that duplicate snapshots within window are skipped."""
    trip_id = str(uuid.uuid4())
    existing_snapshot_id = uuid.uuid4()
    recent_snapshot = SimpleNamespace(
        id=existing_snapshot_id,
        created_at=datetime.now(UTC) - timedelta(seconds=30),  # 30 seconds ago
        flight_basis_key=None,
        # Healthy snapshot: offers present, error values null → dedup skips.
        raw_data={
            "flights": {"data": [{"price": "100.00"}]},
            "hotels": {"data": []},
            "errors": {"flights": None, "hotels": None},
        },
    )
    session = DummySessionWithDedup(None, [], recent_snapshot=recent_snapshot)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": trip_id,
        "flights": [{"price": "100.00"}],
        "hotels": [{"price": {"total": "200.00"}}],
        "raw_data": {"ok": True},
    }

    snapshot_id = await pc.save_snapshot_activity(payload)

    # Should return existing snapshot ID without creating new one
    assert snapshot_id == str(existing_snapshot_id)
    assert session.added is None  # No new snapshot was added


@pytest.mark.asyncio
async def test_save_snapshot_activity_dedup_allows_after_window(monkeypatch):
    """Test that snapshots are allowed after dedup window expires."""
    trip_id = str(uuid.uuid4())
    # This simulates a query that finds nothing (the snapshot is outside the 60 second window)
    session = DummySessionWithDedup(None, [], recent_snapshot=None)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": trip_id,
        "flights": [{"price": "150.00"}],
        "hotels": [{"price": {"total": "250.00"}}],
        "raw_data": {"ok": True},
    }

    snapshot_id = await pc.save_snapshot_activity(payload)

    # Should create a new snapshot
    assert snapshot_id
    assert session.added is not None
    assert session.added.total_price == Decimal("400.00")


@pytest.mark.asyncio
async def test_save_snapshot_activity_allows_retry_after_error(monkeypatch):
    """Test that a new snapshot is allowed when recent snapshot had errors."""
    trip_id = str(uuid.uuid4())
    existing_snapshot_id = uuid.uuid4()
    # Recent snapshot that had errors (flight fetch failed)
    recent_snapshot = SimpleNamespace(
        id=existing_snapshot_id,
        created_at=datetime.now(UTC) - timedelta(seconds=30),  # 30 seconds ago
        flight_basis_key=None,
        raw_data={"errors": {"flights": "Failed to fetch flights: No flights found"}},
    )
    session = DummySessionWithDedup(None, [], recent_snapshot=recent_snapshot)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": trip_id,
        "flights": [{"price": "100.00"}],
        "hotels": [{"price": {"total": "200.00"}}],
        "raw_data": {"ok": True},  # This attempt has good data
    }

    snapshot_id = await pc.save_snapshot_activity(payload)

    # Should create a NEW snapshot (not return the error snapshot)
    assert snapshot_id != str(existing_snapshot_id)
    assert session.added is not None
    assert session.added.total_price == Decimal("300.00")


@pytest.mark.asyncio
async def test_save_snapshot_activity_handles_legacy_raw_data_shapes(monkeypatch):
    """Old snapshots may carry non-dict errors/flights shapes — the dedup
    check must classify them without crashing (truthy errors → degraded)."""
    trip_id = str(uuid.uuid4())
    existing_snapshot_id = uuid.uuid4()
    recent_snapshot = SimpleNamespace(
        id=existing_snapshot_id,
        created_at=datetime.now(UTC) - timedelta(seconds=10),
        flight_basis_key=None,
        raw_data={"errors": "upstream exploded", "flights": ["legacy-list-shape"]},
    )
    session = DummySessionWithDedup(None, [], recent_snapshot=recent_snapshot)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": trip_id,
        "flights": [{"price": "120.00"}],
        "hotels": [],
        "raw_data": {"ok": True},
    }

    snapshot_id = await pc.save_snapshot_activity(payload)

    assert snapshot_id != str(existing_snapshot_id)
    assert session.added is not None


@pytest.mark.asyncio
async def test_save_snapshot_activity_allows_retry_after_empty_snapshot(monkeypatch):
    """A recent snapshot with zero offers and null errors (empty provider blip,
    prod 2026-07-06) must not block an immediate retry with real data."""
    trip_id = str(uuid.uuid4())
    existing_snapshot_id = uuid.uuid4()
    recent_snapshot = SimpleNamespace(
        id=existing_snapshot_id,
        created_at=datetime.now(UTC) - timedelta(seconds=15),
        flight_basis_key=None,
        raw_data={
            "flights": {"data": [], "provider": "kiwi", "priced_count": 0},
            "hotels": {"data": []},
            "errors": {"flights": None, "hotels": None},
        },
    )
    session = DummySessionWithDedup(None, [], recent_snapshot=recent_snapshot)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": trip_id,
        "flights": [{"price": "185.00"}],
        "hotels": [],
        "raw_data": {"ok": True},
    }

    snapshot_id = await pc.save_snapshot_activity(payload)

    assert snapshot_id != str(existing_snapshot_id)
    assert session.added is not None
    assert session.added.flight_price == Decimal("185.00")


def test_filter_helpers_and_price_extraction():
    flights = [
        {"operating_carrier": "UA", "price": "120"},
        {"carrier": ["AA", "DL"], "price": "140"},
        {"price": "160"},
    ]
    # Skiplagged hotel format: filtering by room titles
    hotels = [
        {
            "rooms": [{"title": "Ocean View Suite"}, {"title": "Standard Room"}],
            "amenities": ["Pool"],
            "price": {"total": "300"},
        },
        {
            "rooms": [{"title": "Garden Room"}],
            "amenities": ["Gym"],
            "price": {"total": "200"},
        },
    ]
    flight_prefs = {"airlines": ["UA"]}
    hotel_prefs = {"preferred_room_types": ["Suite"], "preferred_views": ["Ocean"]}

    filtered_flights = pc._filter_flights(flights, flight_prefs)
    filtered_hotels = pc._filter_hotels(hotels, hotel_prefs)

    assert len(filtered_flights) == 1
    assert len(filtered_hotels) == 1
    assert pc._filter_flights(flights, {"airlines": []}) == flights
    assert pc._extract_min_price([]) is None
    assert pc._extract_min_price(flights) == Decimal("120")
    assert pc._extract_price_value({"price": None}) is None
    assert pc._extract_price_value({"note": "no price"}) is None
    assert pc._extract_price_value({"price": {"total": "55.50"}}) == Decimal("55.50")
    assert pc._extract_offers({"data": [{"price": "100"}]})[0]["price"] == "100"
    assert pc._extract_offers([{"price": "90"}, "bad"]) == [{"price": "90"}]
    assert pc._extract_offers({"data": {"offers": [{"price": "75"}]}})[0]["price"] == "75"
    assert pc._extract_offers({"data": {"note": "none"}}) == []
    assert pc._extract_offers("bad") == []
    assert pc._normalize_raw([{"ok": True}], "skiplagged")["provider"] == "skiplagged"
    assert pc._normalize_raw("raw", "skiplagged")["response"] == "raw"
    assert pc._matches_keywords(None, ["suite"]) is False
    assert pc._matches_view("standard room", ["ocean"]) is False
    assert pc._matches_view(None, ["ocean"]) is False
    assert pc._to_decimal(None) is None
    assert pc._to_decimal("nope") is None
    # Nested price extraction (offers array)
    nested_hotel = {"hotel": {"name": "Test"}, "offers": [{"price": {"total": "289.00"}}]}
    assert pc._extract_price_value(nested_hotel) == Decimal("289.00")
    assert pc._extract_min_price([nested_hotel]) == Decimal("289.00")
    # No offers array
    assert pc._extract_price_value({"hotel": {"name": "Test"}}) is None
    # Zero / non-positive prices are unpriced offers, not a real $0 fare: they
    # are excluded from both the min-price and the priced count.
    zero_priced = [
        {"price": {"amount": 0, "currency": "USD"}},
        {"price": {"amount": 0, "currency": "USD"}},
    ]
    assert pc._extract_min_price(zero_priced) is None
    assert pc._priced_values(zero_priced) == []
    mixed = [{"price": "0"}, {"price": "175"}, {"price": "210"}]
    assert pc._extract_min_price(mixed) == Decimal("175")
    assert pc._priced_values(mixed) == [Decimal("175"), Decimal("210")]


@pytest.mark.asyncio
async def test_save_snapshot_activity_all_zero_prices_stores_null(monkeypatch):
    """Degraded provider response (all flights AND hotels priced 0) must not
    become a $0 snapshot: prices stay None and the offers are marked as unpriced.

    Regression for the SFO->RDM trip whose refresh stored flight_price=0.00.
    """
    trip_id = str(uuid.uuid4())
    session = DummySessionWithDedup(None, [], recent_snapshot=None)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))

    payload = {
        "trip_id": trip_id,
        "flights": [
            {"id": "SFO-RDM-trip=AS3361,AS3360", "price": {"amount": 0, "currency": "USD"}},
            {"id": "SFO-RDM-trip=UA670,UA702", "price": {"amount": 0, "currency": "USD"}},
        ],
        "hotels": [
            {"id": "h1", "name": "Zero Inn", "price": {"amount": 0, "currency": "USD"}},
        ],
        "raw_data": {"ok": True},
    }

    snapshot_id = await pc.save_snapshot_activity(payload)

    assert snapshot_id
    assert session.added.flight_price is None
    assert session.added.hotel_price is None
    assert session.added.total_price is None
    raw_flights = session.added.raw_data["flights"]
    assert raw_flights["priced_count"] == 0
    assert raw_flights["unpriced_count"] == 2
    raw_hotels = session.added.raw_data["hotels"]
    assert raw_hotels["priced_count"] == 0
    assert raw_hotels["unpriced_count"] == 1


# ---------------------------------------------------------------------------
# Task 9: fetch_flights_activity uses SkiplaggedClient
# ---------------------------------------------------------------------------

sample_trip_details = _trip_details()


@pytest.mark.asyncio
async def test_fetch_flights_uses_skiplagged(monkeypatch):
    """Verify fetch_flights_activity calls SkiplaggedClient.search_flights_all."""
    from unittest.mock import AsyncMock, patch

    from app.schemas.flight_search import FlightSearchResult

    mock_result = FlightSearchResult(
        flights=[],
        origin="SFO",
        destination="CDG",
        departure_date="2026-06-15",
        return_date="2026-06-22",
        is_round_trip=True,
        provider="skiplagged",
        total_results=0,
        currency="USD",
        success=True,
        error=None,
    )
    mock_client = AsyncMock()
    mock_client.search_flights_all = AsyncMock(return_value=mock_result)

    _patch_flag_session(monkeypatch)
    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        await pc.fetch_flights_activity(sample_trip_details)

    mock_client.search_flights_all.assert_called_once()


@pytest.mark.asyncio
async def test_fetch_flights_skiplagged_error(monkeypatch):
    """SkiplaggedClient errors propagate so Temporal retries / fails the workflow."""

    from app.clients.skiplagged import SkiplaggedConnectionError

    _patch_flag_session(monkeypatch)
    # Every provider down: the sweep fails over now, so an error only
    # reaches Temporal once there is nobody left to ask.
    _all_providers_failing(monkeypatch, SkiplaggedConnectionError("connection refused"))
    with pytest.raises(SkiplaggedConnectionError, match="connection refused"):
        await pc.fetch_flights_activity(sample_trip_details)


@pytest.mark.asyncio
async def test_fetch_flights_mock_mode_skiplagged(monkeypatch):
    """Verify mock mode returns mock data when mock_skiplagged_api is True."""
    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", True)
    result = await pc.fetch_flights_activity(sample_trip_details)

    assert len(result["offers"]) > 0
    assert result["error"] is None
    assert result["raw"]["provider"] == "skiplagged_mock"


# ---------------------------------------------------------------------------
# Task 10: fetch_hotels_activity uses SkiplaggedClient with details cap at 20
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fetch_hotels_uses_skiplagged_with_details(monkeypatch):
    """Verify fetch_hotels_activity calls search_hotels_all then get_hotel_details for top 20."""
    from decimal import Decimal
    from unittest.mock import AsyncMock, patch

    from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult
    from app.schemas.skiplagged import SkiplaggedHotelDetail, SkiplaggedRoom

    # Create 25 mock hotels (should only detail-check top 20)
    hotels = [
        HotelSearchHotel(
            id=f"hotel_{i}",
            name=f"Hotel {i}",
            price_per_night=Decimal(str(50 + i * 10)),
            price_currency="USD",
            provider="skiplagged",
        )
        for i in range(25)
    ]
    mock_hotel_result = HotelSearchResult(
        hotels=hotels,
        city="PAR",
        checkin="2026-06-15",
        checkout="2026-06-22",
        total_results=25,
        success=True,
    )
    mock_detail = SkiplaggedHotelDetail(
        hotelId="1",
        hotelName="Test",
        totalPriceInDollars=500.0,
        checkinDate="2026-06-15",
        checkoutDate="2026-06-22",
        rooms=[
            SkiplaggedRoom(
                id="r1",
                title="Standard Room",
                occupancyLimit=2,
                pricePerNightInDollars=70.0,
                totalPriceInDollars=490.0,
                taxesAndFeesInDollars=50.0,
                currency="USD",
                refundable=False,
                freeCancellation=False,
                bookingLink="https://example.com",
            )
        ],
    )

    mock_client = AsyncMock()
    mock_client.search_hotels_all = AsyncMock(return_value=mock_hotel_result)
    mock_client.get_hotel_details = AsyncMock(return_value=mock_detail)

    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        result = await pc.fetch_hotels_activity(sample_trip_details)

    # Should call get_hotel_details exactly 20 times (capped)
    assert mock_client.get_hotel_details.call_count == 20
    assert result["error"] is None


@pytest.mark.asyncio
async def test_fetch_hotels_detail_cap_respects_fewer_than_20(monkeypatch):
    """Verify when fewer than 20 hotels returned, details called for each."""
    from decimal import Decimal
    from unittest.mock import AsyncMock, patch

    from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult
    from app.schemas.skiplagged import SkiplaggedHotelDetail, SkiplaggedRoom

    hotels = [
        HotelSearchHotel(
            id=f"hotel_{i}",
            name=f"Hotel {i}",
            price_per_night=Decimal(str(100 + i * 10)),
            price_currency="USD",
            provider="skiplagged",
        )
        for i in range(5)
    ]
    mock_hotel_result = HotelSearchResult(
        hotels=hotels, city="PAR", checkin="2026-06-15", checkout="2026-06-22", total_results=5, success=True
    )
    mock_detail = SkiplaggedHotelDetail(
        hotelId="1",
        hotelName="Test",
        totalPriceInDollars=200.0,
        checkinDate="2026-06-15",
        checkoutDate="2026-06-22",
        rooms=[
            SkiplaggedRoom(
                id="r1",
                title="Deluxe Room",
                occupancyLimit=2,
                pricePerNightInDollars=100.0,
                totalPriceInDollars=200.0,
                taxesAndFeesInDollars=20.0,
                currency="USD",
                refundable=True,
                freeCancellation=True,
                bookingLink="https://example.com",
            )
        ],
    )

    mock_client = AsyncMock()
    mock_client.search_hotels_all = AsyncMock(return_value=mock_hotel_result)
    mock_client.get_hotel_details = AsyncMock(return_value=mock_detail)

    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        result = await pc.fetch_hotels_activity(sample_trip_details)

    assert mock_client.get_hotel_details.call_count == 5
    assert result["error"] is None


# ---------------------------------------------------------------------------
# Task 11: Updated filter functions for Skiplagged format
# ---------------------------------------------------------------------------


def test_extract_carrier_codes_skiplagged_format():
    """Carrier codes extracted from Skiplagged flight ID."""
    flight = {"id": "SFO-CDG-2026-06-15-trip=AF81-LH200,TS251"}
    codes = pc._extract_carrier_codes(flight)
    assert "AF" in codes
    assert "LH" in codes


def test_extract_carrier_codes_skiplagged_single():
    """Single segment Skiplagged flight ID."""
    flight = {"id": "SFO-CDG-2026-06-15-trip=UA200"}
    codes = pc._extract_carrier_codes(flight)
    assert "UA" in codes


def test_filter_hotels_by_room_title():
    """Hotels filtered by room title matching preferred_room_types."""
    hotels = [
        {"rooms": [{"title": "Deluxe Suite"}, {"title": "Standard Room"}]},
        {"rooms": [{"title": "Standard Room"}]},
    ]
    prefs = {"preferred_room_types": ["suite"], "preferred_views": []}
    result = pc._filter_hotels(hotels, prefs)
    assert len(result) == 1  # Only the one with "Deluxe Suite"


def test_filter_hotels_by_view_in_amenities():
    """Hotels filtered by view keyword in amenities when no room title match."""
    hotels = [
        {"rooms": [{"title": "Standard Room"}], "amenities": ["Ocean View", "Pool"]},
        {"rooms": [{"title": "Standard Room"}], "amenities": ["Gym"]},
    ]
    prefs = {"preferred_room_types": [], "preferred_views": ["ocean"]}
    result = pc._filter_hotels(hotels, prefs)
    assert len(result) == 1


def test_filter_hotels_no_prefs_returns_all():
    """Hotels are all returned when no room type or view prefs."""
    hotels = [
        {"rooms": [{"title": "Standard Room"}]},
        {"rooms": [{"title": "Suite"}]},
    ]
    prefs = {"preferred_room_types": [], "preferred_views": []}
    result = pc._filter_hotels(hotels, prefs)
    assert len(result) == 2


def test_filter_hotels_by_min_star_rating():
    """Hotels below min_star_rating are dropped; missing ratings are dropped."""
    hotels = [
        {"name": "Budget Inn", "star_rating": 2},
        {"name": "Comfort Hotel", "star_rating": 3},
        {"name": "Grand Resort", "star_rating": 5},
        {"name": "Unrated Lodge"},
    ]
    prefs = {"preferred_room_types": [], "preferred_views": [], "min_star_rating": 4}
    result = pc._filter_hotels(hotels, prefs)
    assert [h["name"] for h in result] == ["Grand Resort"]


def test_filter_hotels_min_star_rating_none_skipped():
    """min_star_rating=None applies no threshold filter."""
    hotels = [
        {"name": "Budget Inn", "star_rating": 2},
        {"name": "Unrated Lodge"},
    ]
    prefs = {"preferred_room_types": [], "preferred_views": [], "min_star_rating": None}
    result = pc._filter_hotels(hotels, prefs)
    assert len(result) == 2


# ---------------------------------------------------------------------------
# Coverage: generic-Exception fallback branches in fetch_*_activity and the
# per-hotel details fallback. The SkiplaggedMCPError paths are covered
# elsewhere; these tests pin the broader `except Exception` catch-alls so
# unexpected runtime errors (TypeError, ValueError, etc.) degrade to an empty
# result with error metadata rather than crashing the workflow.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fetch_flights_generic_exception_propagates(monkeypatch):
    """Non-SkiplaggedMCPError exceptions propagate so Temporal fails the workflow."""

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch)

    # Every provider down: the sweep fails over now, so an error only
    # reaches Temporal once there is nobody left to ask.
    _all_providers_failing(monkeypatch, RuntimeError("boom"))
    with pytest.raises(RuntimeError, match="boom"):
        await pc.fetch_flights_activity(sample_trip_details)


@pytest.mark.asyncio
async def test_fetch_hotels_generic_exception_propagates(monkeypatch):
    """Non-SkiplaggedMCPError exceptions in hotel search propagate to Temporal."""
    from unittest.mock import AsyncMock, patch

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)

    mock_client = AsyncMock()
    mock_client.search_hotels_all = AsyncMock(side_effect=RuntimeError("kaboom"))

    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        with pytest.raises(RuntimeError, match="kaboom"):
            await pc.fetch_hotels_activity(sample_trip_details)


@pytest.mark.asyncio
async def test_fetch_hotels_details_failure_falls_back_to_search_data(monkeypatch):
    """When get_hotel_details raises, the offer is built from search-level data."""
    from decimal import Decimal
    from unittest.mock import AsyncMock, patch

    from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)

    hotel = HotelSearchHotel(
        id="hotel-1",
        name="Fallback Hotel",
        star_rating=3,
        price_per_night=Decimal("120"),
        price_currency="USD",
        amenities=["WiFi"],
    )
    mock_client = AsyncMock()
    mock_client.search_hotels_all = AsyncMock(
        return_value=HotelSearchResult(
            hotels=[hotel],
            city="YYZ",
            checkin="2026-09-10",
            checkout="2026-09-15",
            total_results=1,
        )
    )
    mock_client.get_hotel_details = AsyncMock(side_effect=RuntimeError("details blew up"))

    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        result = await pc.fetch_hotels_activity(sample_trip_details)

    assert result["error"] is None
    assert len(result["offers"]) == 1
    offer = result["offers"][0]
    assert offer["id"] == "hotel-1"
    assert offer["name"] == "Fallback Hotel"
    # Fallback offer is built from search data (no rooms list populated)
    assert offer["rooms"] == []
    # Search data carries only a nightly room rate, without taxes, nights or
    # rooms, while detail offers are priced as the stay total. The nightly rate
    # is kept for reference but the offer is not priced, so it can't undercut
    # real stay totals.
    assert offer["price"] is None
    assert offer["price_per_night"] == 120.0
    assert pc._extract_min_price([offer]) is None


@pytest.mark.asyncio
async def test_fetch_hotels_partial_search_is_recorded_as_an_error(monkeypatch):
    """A search that kept earlier pages after a later page failed still returns
    its offers, but carries the error so the snapshot counts as degraded."""
    from decimal import Decimal
    from unittest.mock import AsyncMock, patch

    from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)

    hotel = HotelSearchHotel(
        id="hotel-1",
        name="Page One Hotel",
        star_rating=3,
        price_per_night=Decimal("120"),
        price_currency="USD",
    )
    mock_client = AsyncMock()
    mock_client.search_hotels_all = AsyncMock(
        return_value=HotelSearchResult(
            hotels=[hotel],
            city="YYZ",
            checkin="2026-09-10",
            checkout="2026-09-15",
            total_results=1,
            success=True,
            error="page 2 refused",
        )
    )
    mock_client.get_hotel_details = AsyncMock(side_effect=RuntimeError("no details"))

    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        result = await pc.fetch_hotels_activity(sample_trip_details)

    assert [o["id"] for o in result["offers"]] == ["hotel-1"]
    assert result["error"] == "page 2 refused"


# ---------------------------------------------------------------------------
# Coverage: helper branches for carrier extraction and hotel matching
# ---------------------------------------------------------------------------


def test_extract_carrier_codes_legacy_flat_field():
    """A legacy offer dict with a `carrier_code` string returns that code upper-cased."""
    flight = {"carrier_code": "dl"}
    assert pc._extract_carrier_codes(flight) == ["DL"]


def test_hotel_matches_room_types_empty_rooms_returns_false():
    """Hotels without any rooms never match room-type filters."""
    assert pc._hotel_matches_room_types({"rooms": []}, ["king"]) is False


def test_hotel_matches_views_via_description():
    """View keywords present only in the description field still match."""
    hotel = {
        "rooms": [{"title": "Standard Room"}],
        "amenities": ["Pool"],
        "description": "Stunning ocean view from the balcony.",
    }
    assert pc._hotel_matches_views(hotel, ["ocean"]) is True


# ---------------------------------------------------------------------------
# Task 6: fetch_hotels_activity uses hotel_prefs.city (with fallback)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fetch_hotels_activity_uses_city_field(monkeypatch):
    trip: TripDetails = {
        "trip_id": "t-city",
        "origin_airport": "SFO",
        "destination_code": "MCO",
        "is_round_trip": True,
        "depart_date": "2026-06-01",
        "return_date": "2026-06-08",
        "adults": 2,
        "track_flights": True,
        "track_hotels": True,
        "flight_prefs": {
            "airlines": [],
            "stops_mode": "any",
            "max_stops": None,
            "cabin": "economy",
        },
        "hotel_prefs": {
            "rooms": 1,
            "adults_per_room": 2,
            "city": "Downtown Orlando",
            "room_selection_mode": "cheapest",
            "preferred_room_types": [],
            "preferred_views": [],
        },
    }

    captured: dict = {}

    class FakeClient:
        async def search_hotels_all(self, *, city, checkin, checkout, adults, rooms, max_pages):
            captured["city"] = city
            return SimpleNamespace(hotels=[], total_results=0, error=None)

        async def get_hotel_details(self, **kwargs):
            raise AssertionError("Should not be called when no hotels are returned")

    monkeypatch.setattr(pc, "SkiplaggedClient", lambda: FakeClient())
    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)

    await pc.fetch_hotels_activity(trip)

    assert captured["city"] == "Downtown Orlando"


@pytest.mark.asyncio
@pytest.mark.parametrize("blank_city", [None, "", "   "])
async def test_fetch_hotels_activity_falls_back_to_destination_code(monkeypatch, blank_city):
    trip: TripDetails = {
        "trip_id": "t-fallback",
        "origin_airport": "SFO",
        "destination_code": "MCO",
        "is_round_trip": True,
        "depart_date": "2026-06-01",
        "return_date": "2026-06-08",
        "adults": 2,
        "track_flights": True,
        "track_hotels": True,
        "flight_prefs": {
            "airlines": [],
            "stops_mode": "any",
            "max_stops": None,
            "cabin": "economy",
        },
        "hotel_prefs": {
            "rooms": 1,
            "adults_per_room": 2,
            "city": blank_city,
            "room_selection_mode": "cheapest",
            "preferred_room_types": [],
            "preferred_views": [],
        },
    }

    captured: dict = {}

    class FakeClient:
        async def search_hotels_all(self, *, city, checkin, checkout, adults, rooms, max_pages):
            captured["city"] = city
            return SimpleNamespace(hotels=[], total_results=0, error=None)

    monkeypatch.setattr(pc, "SkiplaggedClient", lambda: FakeClient())
    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)

    await pc.fetch_hotels_activity(trip)

    assert captured["city"] == "MCO"


@pytest.mark.asyncio
async def test_fetch_flights_budget_exceeded_is_non_retryable(monkeypatch):
    """A tripped global budget surfaces as a non-retryable Temporal error."""
    from unittest.mock import AsyncMock, patch

    from app.core.errors import GlobalBudgetExceeded
    from temporalio.exceptions import ApplicationError

    mock_client = AsyncMock()
    mock_client.search_flights_all = AsyncMock(side_effect=GlobalBudgetExceeded("daily ceiling reached"))

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch)
    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        with pytest.raises(ApplicationError) as exc_info:
            await pc.fetch_flights_activity(_trip_details())

    assert exc_info.value.non_retryable is True
    assert exc_info.value.type == "GlobalBudgetExceeded"


@pytest.mark.asyncio
@pytest.mark.parametrize("error_name", ["DailyLimitReached", "MeterUnavailable"])
async def test_fetch_flights_user_budget_stops_and_an_unreadable_meter_retries(monkeypatch, error_name):
    """The owner's daily budget ends the fetch; an unreadable meter is retried."""
    from unittest.mock import AsyncMock, patch

    from app.core import errors
    from temporalio.exceptions import ApplicationError

    error = (
        errors.DailyLimitReached("price_checks", 3600)
        if error_name == "DailyLimitReached"
        else errors.MeterUnavailable()
    )
    mock_client = AsyncMock()
    mock_client.search_flights_all = AsyncMock(side_effect=error)
    _patch_flag_session(monkeypatch)
    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):  # noqa: SIM117
        with pytest.raises(ApplicationError) as exc_info:
            await pc.fetch_flights_activity(_trip_details())

    assert exc_info.value.non_retryable is (error_name == "DailyLimitReached")
    assert exc_info.value.type == error_name


@pytest.mark.asyncio
async def test_fetch_hotels_budget_exceeded_is_non_retryable(monkeypatch):
    """Hotel fetch also marks a tripped budget non-retryable."""
    from unittest.mock import AsyncMock, patch

    from app.core.errors import GlobalBudgetExceeded
    from temporalio.exceptions import ApplicationError

    mock_client = AsyncMock()
    mock_client.search_hotels_all = AsyncMock(side_effect=GlobalBudgetExceeded("daily ceiling reached"))

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        with pytest.raises(ApplicationError) as exc_info:
            await pc.fetch_hotels_activity(_trip_details())

    assert exc_info.value.non_retryable is True
    assert exc_info.value.type == "GlobalBudgetExceeded"


def test_budget_application_error_is_non_retryable():
    from app.core.errors import GlobalBudgetExceeded
    from temporalio.exceptions import ApplicationError

    err = pc._budget_application_error(GlobalBudgetExceeded("ceiling"))
    assert isinstance(err, ApplicationError)
    assert err.non_retryable is True
    assert err.type == "GlobalBudgetExceeded"


@pytest.mark.asyncio
async def test_fetch_hotels_budget_trip_during_details_is_non_retryable(monkeypatch):
    """A budget trip mid get_hotel_details must surface, not be swallowed by the
    per-hotel fallback."""
    from decimal import Decimal
    from unittest.mock import AsyncMock, patch

    from app.core.errors import GlobalBudgetExceeded
    from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult
    from temporalio.exceptions import ApplicationError

    hotels = [
        HotelSearchHotel(
            id=f"hotel_{i}",
            name=f"Hotel {i}",
            price_per_night=Decimal(str(50 + i * 10)),
            price_currency="USD",
            provider="skiplagged",
        )
        for i in range(3)
    ]
    mock_hotel_result = HotelSearchResult(
        hotels=hotels,
        city="PAR",
        checkin="2026-06-15",
        checkout="2026-06-22",
        total_results=3,
        success=True,
    )

    mock_client = AsyncMock()
    mock_client.search_hotels_all = AsyncMock(return_value=mock_hotel_result)
    # search_hotels_all passed the gate; the breaker trips during details.
    mock_client.get_hotel_details = AsyncMock(side_effect=GlobalBudgetExceeded("daily ceiling reached"))

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    with patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_client):
        with pytest.raises(ApplicationError) as exc_info:
            await pc.fetch_hotels_activity(sample_trip_details)

    assert exc_info.value.non_retryable is True
    assert exc_info.value.type == "GlobalBudgetExceeded"


# ---------------------------------------------------------------------------
# Provider selection (flight_provider app setting)
# ---------------------------------------------------------------------------


def _kiwi_search_result():
    from decimal import Decimal

    from app.schemas.flight_search import FlightSearchFlight, FlightSearchResult

    flight = FlightSearchFlight(
        departure_airport="SFO",
        arrival_airport="MCO",
        airline_name="United",
        carrier_code="UA",
        duration_minutes=99,
        stops=0,
        price_amount=Decimal("187"),
        price_currency="USD",
        provider="kiwi",
        raw_data={
            "id": "kiwi-itin-1",
            "provider": "kiwi",
            "price": 187,
            "outbound": {"segments": [{"carrier": "UA", "flightNumber": "UA200"}]},
            "inbound": {"segments": [{"carrier": "DL", "flightNumber": "DL42"}]},
        },
    )
    return FlightSearchResult(
        flights=[flight],
        origin="SFO",
        destination="MCO",
        departure_date="2026-02-01",
        return_date="2026-02-08",
        is_round_trip=True,
        provider="kiwi",
        total_results=1,
        currency="USD",
        success=True,
        error=None,
    )


@pytest.mark.asyncio
async def test_fetch_flights_flag_on_uses_kiwi(monkeypatch):
    """kiwi_flights enabled routes the fetch to KiwiClient with the trip cabin."""
    from unittest.mock import AsyncMock, patch

    mock_kiwi = AsyncMock()
    mock_kiwi.search_flights_all = AsyncMock(return_value=_kiwi_search_result())

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch, provider="kiwi")
    with (
        patch("worker.activities.price_check.KiwiClient", return_value=mock_kiwi),
        patch("worker.activities.price_check.SkiplaggedClient") as mock_sk,
    ):
        result = await pc.fetch_flights_activity(_trip_details())

    mock_kiwi.search_flights_all.assert_awaited_once()
    mock_sk.assert_not_called()
    assert mock_kiwi.search_flights_all.call_args.kwargs["cabin"] == "economy"
    assert result["raw"]["provider"] == "kiwi"
    offer = result["offers"][0]
    assert offer["provider"] == "kiwi"
    assert offer["id"] == "kiwi-itin-1"
    # Structured legs ride along for downstream filtering/rendering
    assert offer["outbound"]["segments"][0]["flightNumber"] == "UA200"


@pytest.mark.asyncio
async def test_fetch_flights_flag_off_uses_skiplagged(monkeypatch):
    """kiwi_flights disabled (explicit row) keeps the Skiplagged path."""
    from unittest.mock import AsyncMock, patch

    from app.schemas.flight_search import FlightSearchResult

    mock_result = FlightSearchResult(
        flights=[],
        origin="SFO",
        destination="MCO",
        departure_date="2026-02-01",
        return_date="2026-02-08",
        is_round_trip=True,
        provider="skiplagged",
        total_results=0,
        currency="USD",
        success=True,
        error=None,
    )
    mock_sk = AsyncMock()
    mock_sk.search_flights_all = AsyncMock(return_value=mock_result)

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch, provider="skiplagged")
    with (
        patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_sk),
        patch("worker.activities.price_check.KiwiClient") as mock_kiwi,
    ):
        result = await pc.fetch_flights_activity(_trip_details())

    mock_sk.search_flights_all.assert_awaited_once()
    mock_kiwi.assert_not_called()
    assert result["raw"]["provider"] == "skiplagged"


@pytest.mark.asyncio
async def test_fetch_flights_kiwi_error_propagates(monkeypatch):
    """KiwiMCPError propagates so Temporal can retry the activity."""

    from app.clients.kiwi import KiwiConnectionError

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch, provider="kiwi")
    # Every provider down: the sweep fails over, so the error only reaches
    # Temporal once there is nobody left to ask.
    _all_providers_failing(monkeypatch, KiwiConnectionError("kiwi down"))
    with pytest.raises(KiwiConnectionError, match="kiwi down"):
        await pc.fetch_flights_activity(_trip_details())


def _fast_flights_search_result():
    from decimal import Decimal

    from app.schemas.flight_search import FlightSearchFlight, FlightSearchResult

    flight = FlightSearchFlight(
        departure_airport="SFO",
        arrival_airport="MCO",
        airline_name="United",
        carrier_code="UA",
        duration_minutes=320,
        stops=0,
        price_amount=Decimal("187"),
        price_currency="USD",
        provider="fast_flights",
        raw_data={
            "provider": "fast_flights",
            "price": 187,
            "carrier_codes": ["UA"],
            "airline_names": ["United"],
            "segments": [{"carrier": "UA", "from": "SFO", "to": "MCO"}],
        },
    )
    return FlightSearchResult(
        flights=[flight],
        origin="SFO",
        destination="MCO",
        departure_date="2026-02-01",
        return_date="2026-02-08",
        is_round_trip=True,
        provider="fast_flights",
        total_results=1,
        currency="USD",
        success=True,
        error=None,
    )


@pytest.mark.asyncio
async def test_fetch_flights_setting_routes_to_fast_flights(monkeypatch):
    """flight_provider=fast_flights routes the fetch to FastFlightsClient."""
    from unittest.mock import AsyncMock, patch

    mock_fast = AsyncMock()
    mock_fast.search_flights_all = AsyncMock(return_value=_fast_flights_search_result())

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch, provider="fast_flights")
    with (
        patch("worker.activities.price_check.FastFlightsClient", return_value=mock_fast),
        patch("worker.activities.price_check.SkiplaggedClient") as mock_sk,
        patch("worker.activities.price_check.KiwiClient") as mock_kiwi,
    ):
        result = await pc.fetch_flights_activity(_trip_details())

    mock_fast.search_flights_all.assert_awaited_once()
    mock_sk.assert_not_called()
    mock_kiwi.assert_not_called()
    assert mock_fast.search_flights_all.call_args.kwargs["cabin"] == "economy"
    assert result["raw"]["provider"] == "fast_flights"
    offer = result["offers"][0]
    assert offer["provider"] == "fast_flights"
    # Structured segments and carrier codes ride along for filtering/rendering
    assert offer["carrier_codes"] == ["UA"]
    assert offer["segments"][0]["carrier"] == "UA"


@pytest.mark.asyncio
async def test_fetch_flights_fast_flights_error_propagates(monkeypatch):
    """FastFlightsError propagates so Temporal can retry the activity."""

    from app.clients.fast_flights import FastFlightsTransientError

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch, provider="fast_flights")
    # Every provider down: the sweep fails over now, so an error only
    # reaches Temporal once there is nobody left to ask.
    _all_providers_failing(monkeypatch, FastFlightsTransientError("google blocked"))
    with pytest.raises(FastFlightsTransientError, match="google blocked"):
        await pc.fetch_flights_activity(_trip_details())


@pytest.mark.asyncio
async def test_fetch_flights_stale_provider_value_uses_skiplagged(monkeypatch):
    """A stored provider the registry no longer allows falls back to Skiplagged."""
    from unittest.mock import AsyncMock, patch

    from app.schemas.flight_search import FlightSearchResult

    mock_sk = AsyncMock()
    mock_sk.search_flights_all = AsyncMock(
        return_value=FlightSearchResult(
            flights=[],
            origin="SFO",
            destination="MCO",
            departure_date="2026-02-01",
            provider="skiplagged",
            success=True,
        )
    )

    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)
    _patch_flag_session(monkeypatch, provider="retired_provider")
    with (
        patch("worker.activities.price_check.SkiplaggedClient", return_value=mock_sk),
        patch("worker.activities.price_check.FastFlightsClient") as mock_fast,
    ):
        result = await pc.fetch_flights_activity(_trip_details())

    mock_sk.search_flights_all.assert_awaited_once()
    mock_fast.assert_not_called()
    assert result["raw"]["provider"] == "skiplagged"


def test_extract_carrier_codes_fast_flights_list():
    offer = {
        "provider": "fast_flights",
        "carrier_codes": ["ua", "AS", "UA"],
        "segments": [{"carrier": "UA"}],
    }
    assert pc._extract_carrier_codes(offer) == ["UA", "AS"]


def test_extract_carrier_codes_fast_flights_malformed_list_falls_through():
    offer = {"provider": "fast_flights", "carrier_codes": "UA", "carrier_code": "AS"}
    assert pc._extract_carrier_codes(offer) == ["AS"]


def test_filter_flights_matches_fast_flights_offers():
    offers = [
        {"provider": "fast_flights", "carrier_codes": ["AS"]},
        {"provider": "fast_flights", "carrier_codes": ["UA"]},
    ]
    assert pc._filter_flights(offers, {"airlines": ["ua"]}) == [offers[1]]


def test_extract_carrier_codes_kiwi_structured_legs():
    offer = {
        "id": "kiwi-itin-1",  # no "trip=" — must not fall into Skiplagged parsing
        "outbound": {"segments": [{"carrier": "AS"}, {"carrier": "as"}]},
        "inbound": {"segments": [{"carrier": "DL"}, "junk", {"noCarrier": True}]},
    }
    assert pc._extract_carrier_codes(offer) == ["AS", "DL"]


def test_extract_carrier_codes_kiwi_ignores_malformed_legs():
    offer = {"outbound": "junk", "inbound": {"segments": None}, "carrier_code": "UA"}
    assert pc._extract_carrier_codes(offer) == ["UA"]


def test_filter_flights_matches_kiwi_offers():
    offers = [
        {"outbound": {"segments": [{"carrier": "AS"}]}},
        {"outbound": {"segments": [{"carrier": "UA"}]}},
    ]
    assert pc._filter_flights(offers, {"airlines": ["ua"]}) == [offers[1]]


def _all_providers_failing(monkeypatch, exc):
    """Make every flight client raise ``exc``.

    The tracking sweep fails over now, so an error only reaches Temporal once
    all three providers have refused. Stubbing one leaves the others reachable
    — and, in a test, reachable means a real network call.
    """
    from unittest.mock import AsyncMock

    for attr in ("SkiplaggedClient", "KiwiClient", "FastFlightsClient"):
        stub = AsyncMock()
        stub.search_flights_all = AsyncMock(side_effect=exc)
        monkeypatch.setattr(pc, attr, lambda *_a, _s=stub, **_k: _s)


# ---------------------------------------------------------------------------
# fetch_route_insights_activity
# ---------------------------------------------------------------------------


def _route_insights_stub(monkeypatch, **method_kwargs):
    """Point the activity's FastFlightsClient at a stub; returns (stub, ctor)."""
    from unittest.mock import AsyncMock, MagicMock

    stub = MagicMock()
    stub.fetch_route_insights = AsyncMock(**method_kwargs)
    ctor = MagicMock(return_value=stub)
    monkeypatch.setattr(pc, "FastFlightsClient", ctor)
    return stub, ctor


@pytest.mark.asyncio
async def test_fetch_route_insights_activity_passes_trip_query(monkeypatch):
    from app.clients.fast_flights_parser import ParsedPriceInsights

    insights = ParsedPriceInsights(
        price_level="low",
        price_level_code=1,
        lowest_price=640,
        typical_low=700,
        typical_high=950,
        history=[(date(2026, 1, 10), 720), (date(2026, 1, 11), 640)],
    )
    stub, _ = _route_insights_stub(monkeypatch, return_value=insights)
    trip = _trip_details()
    trip["flight_prefs"] = {
        "airlines": ["DL"],
        "stops_mode": "nonstop",
        "max_stops": None,
        "cabin": "business",
    }

    result = await pc.fetch_route_insights_activity(trip)

    stub.fetch_route_insights.assert_awaited_once_with(
        origin="SFO",
        destination="MCO",
        departure_date="2026-02-01",
        return_date="2026-02-08",
        adults=2,
        max_stops="none",
        cabin="business",
        airlines=["DL"],
    )
    assert result == {
        "price_level": "low",
        "price_level_code": 1,
        "lowest_price": 640,
        "typical_low": 700,
        "typical_high": 950,
        "history": [["2026-01-10", 720], ["2026-01-11", 640]],
    }


@pytest.mark.asyncio
async def test_fetch_route_insights_activity_logs_history_length(monkeypatch, caplog):
    from app.clients.fast_flights_parser import ParsedPriceInsights

    insights = ParsedPriceInsights(
        price_level="high",
        price_level_code=3,
        lowest_price=640,
        typical_low=700,
        typical_high=950,
        history=[(date(2026, 1, 10), 720), (date(2026, 1, 11), 640), (date(2026, 1, 12), 650)],
    )
    _route_insights_stub(monkeypatch, return_value=insights)

    with caplog.at_level("INFO", logger=pc.logger.name):
        await pc.fetch_route_insights_activity(_trip_details())

    record = next(r for r in caplog.records if getattr(r, "event", "") == "activity.route_insights.ok")
    assert record.history_points == 3
    assert record.price_level == "high"


@pytest.mark.asyncio
async def test_fetch_route_insights_activity_one_way_any_stops(monkeypatch):
    """One-way trips send no return date; 'any' stops sends no stop ceiling."""
    stub, _ = _route_insights_stub(monkeypatch, return_value=None)
    trip = _trip_details()
    trip["is_round_trip"] = False
    trip["flight_prefs"]["airlines"] = []

    assert await pc.fetch_route_insights_activity(trip) is None

    kwargs = stub.fetch_route_insights.call_args.kwargs
    assert kwargs["return_date"] is None
    assert kwargs["max_stops"] is None
    assert kwargs["airlines"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "exc",
    [RuntimeError("scraper exploded"), GlobalBudgetExceeded("daily ceiling reached")],
    ids=["runtime_error", "global_budget_exceeded"],
)
async def test_fetch_route_insights_activity_returns_none_on_any_error(monkeypatch, caplog, exc):
    _route_insights_stub(monkeypatch, side_effect=exc)
    trip = _trip_details()

    with caplog.at_level("WARNING", logger=pc.logger.name):
        result = await pc.fetch_route_insights_activity(trip)

    assert result is None
    records = [r for r in caplog.records if getattr(r, "event", None) == "activity.route_insights.failed"]
    assert len(records) == 1
    assert records[0].levelname == "WARNING"
    assert records[0].trip_id == trip["trip_id"]


@pytest.mark.asyncio
async def test_fetch_route_insights_activity_skips_hotel_only_trip(monkeypatch):
    _, ctor = _route_insights_stub(monkeypatch, return_value=None)
    trip = _trip_details()
    trip["track_flights"] = False

    assert await pc.fetch_route_insights_activity(trip) is None
    ctor.assert_not_called()


@pytest.mark.asyncio
async def test_fetch_route_insights_activity_skips_in_mock_mode(monkeypatch):
    """Mock mode makes no real provider calls, so no Google scrape either."""
    _, ctor = _route_insights_stub(monkeypatch, return_value=None)
    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", True)

    assert await pc.fetch_route_insights_activity(_trip_details()) is None
    ctor.assert_not_called()


@pytest.mark.asyncio
async def test_save_snapshot_stores_route_insights(monkeypatch):
    insights = {"price_level": "typical", "typical_low": 700, "typical_high": 950, "history": []}
    base = {"flights": [{"price": "100.00"}], "hotels": [], "raw_data": {}}

    session = DummySessionWithDedup(None, [], recent_snapshot=None)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))
    assert await pc.save_snapshot_activity({**base, "trip_id": str(uuid.uuid4()), "route_insights": insights})
    assert session.added.route_insights == insights

    # Payloads scheduled before the field existed carry no key at all.
    session = DummySessionWithDedup(None, [], recent_snapshot=None)
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManagerWithDedup(session))
    assert await pc.save_snapshot_activity({**base, "trip_id": str(uuid.uuid4())})
    assert session.added.route_insights is None


def test_offer_dict_stores_the_clients_worst_leg_stops():
    """fast-flights' raw data carries an outbound-only `stops`; the stored
    offer must keep the client's worst-leg count, not that raw value."""
    from app.schemas.flight_search import FlightSearchFlight, leg_stops

    flight = FlightSearchFlight(
        departure_airport="SFO",
        arrival_airport="OGG",
        price_amount=Decimal("1585"),
        provider="fast_flights",
        raw_data={"provider": "fast_flights", "stops": 0, "return_stops": 1},
        **leg_stops(0, 1, round_trip=True),
    )
    offer = pc._flight_to_offer_dict(flight)
    assert offer["stops"] == 1
    assert offer["outbound_stops"] == 0
    assert offer["return_stops"] == 1


# ---------------------------------------------------------------------------
# Saving the ticket path: per-ticket rows, boards, the basis key
# ---------------------------------------------------------------------------


async def _trip_with_legs(factory):
    from app.models.trip import Trip
    from app.models.user import User
    from app.services.trip_legs import ensure_trip_legs

    async with factory() as session:
        user = User(google_sub=str(uuid.uuid4()), email="save@example.com")
        session.add(user)
        await session.flush()
        trip = Trip(
            user_id=user.id,
            name="Tokyo",
            origin_airport="SFO",
            destination_code="NRT",
            depart_date=date(2027, 5, 4),
            return_date=date(2027, 5, 18),
        )
        session.add(trip)
        await session.flush()
        shape = await ensure_trip_legs(session, trip)
        await session.commit()
        return str(trip.id), str(shape.tickets[0].id), [str(leg.id) for leg in shape.legs]


def _ticket_payload(trip_id, ticket_id, leg_ids, *, price="1446.00", status="ok", key="k1", hotels=None):
    boards = [
        {"leg_id": leg_id, "offers": [{"key": f"2027-05-04:UA{i}", "price": "1446"}]}
        for i, leg_id in enumerate(leg_ids)
    ]
    return {
        "trip_id": trip_id,
        "flights": [],
        "hotels": hotels if hotels is not None else [{"name": "Park", "price": "800"}],
        "raw_data": {
            "flights": {"provider": "fast_flights", "total_results": 2},
            "hotels": {"provider": "skiplagged"},
            "errors": {"flights": None, "hotels": None},
        },
        "route_insights": None,
        "flight_basis_key": key,
        "ticket_results": [
            {
                "ticket_id": ticket_id,
                "price": price,
                "basis": "cheapest",
                "picks_key": "",
                "cheapest_price": price,
                "provider": "fast_flights" if status == "ok" else None,
                "status": status,
                "boards": boards if status != "failed" else [],
            }
        ],
    }


async def _rows(factory, model, **where):
    from sqlmodel import select as sql_select

    async with factory() as session:
        stmt = sql_select(model)
        for name, value in where.items():
            stmt = stmt.where(getattr(model, name) == value)
        return list((await session.execute(stmt)).scalars().all())


@pytest.mark.asyncio
async def test_save_writes_ticket_rows_boards_and_the_basis_key(worker_db):
    from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketPrice

    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    snapshot_id = await pc.save_snapshot_activity(_ticket_payload(trip_id, ticket_id, leg_ids))

    [snapshot] = await _rows(worker_db, PriceSnapshot, id=uuid.UUID(snapshot_id))
    assert snapshot.flight_price == Decimal("1446.00") and snapshot.flight_basis_key == "k1"
    assert snapshot.hotel_price == Decimal("800") and snapshot.total_price == Decimal("2246.00")
    assert snapshot.provider == "fast_flights"
    assert "data" not in snapshot.raw_data["flights"]
    assert snapshot.raw_data["flights"] == {"provider": "fast_flights", "total_results": 2}
    ticket_rows = await _rows(worker_db, SnapshotTicketPrice, snapshot_id=snapshot.id)
    board_rows = await _rows(worker_db, SnapshotLegOffers, snapshot_id=snapshot.id)
    assert len(ticket_rows) == 1 and len(board_rows) == 2
    assert (ticket_rows[0].price, ticket_rows[0].status, ticket_rows[0].provider) == (
        Decimal("1446.00"),
        "ok",
        "fast_flights",
    )
    assert {row.leg_id for row in board_rows} == {uuid.UUID(leg_id) for leg_id in leg_ids}


@pytest.mark.asyncio
async def test_save_marks_a_board_that_lists_only_the_pick_as_partial(worker_db):
    from app.models.snapshot_ticket import SnapshotLegOffers

    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    payload = _ticket_payload(trip_id, ticket_id, leg_ids)
    payload["ticket_results"][0]["boards"][0]["partial"] = True
    snapshot_id = await pc.save_snapshot_activity(payload)
    rows = await _rows(worker_db, SnapshotLegOffers, snapshot_id=uuid.UUID(snapshot_id))
    partial = {str(row.leg_id): row.partial for row in rows}
    assert partial == {leg_ids[0]: True, leg_ids[1]: False}


def _full_board_payload(trip_id, ticket_id, leg_ids, *, key="k1", search="s1"):
    """Both legs listed in full (nothing picked): leg 0 has three options."""
    payload = _ticket_payload(trip_id, ticket_id, leg_ids, key=key)
    payload["ticket_results"][0]["boards"][0]["offers"] = [
        {"key": "A", "price": "860", "assumes": {}, "search": search},
        {"key": "B", "price": "1297", "assumes": {}, "search": search},
        {"key": "C", "price": "1544", "assumes": {}, "search": search},
    ]
    return payload


def _picked_payload(trip_id, ticket_id, leg_ids, *, pick="C", price="1500", assumes=None, key="k2", search="s1"):
    """Leg 0 pinned to its pick: the search lists only the pick, at today's price."""
    payload = _ticket_payload(trip_id, ticket_id, leg_ids, key=key, price=price)
    board = payload["ticket_results"][0]["boards"][0]
    board["offers"] = [{"key": pick, "price": price, "assumes": assumes or {}, "search": search}]
    board["partial"] = True
    return payload


async def _newest_board(factory, leg_id):
    from app.models.snapshot_ticket import SnapshotLegOffers

    rows = await _rows(factory, SnapshotLegOffers, leg_id=uuid.UUID(leg_id))
    return max(rows, key=lambda row: row.created_at)


async def _age_boards(factory, seconds):
    from app.models.snapshot_ticket import SnapshotLegOffers
    from sqlmodel import select as sql_select

    async with factory() as session:
        for row in (await session.execute(sql_select(SnapshotLegOffers))).scalars().all():
            row.created_at = row.created_at - timedelta(seconds=seconds)
            row.offers = [
                {
                    **o,
                    "searched_at": (datetime.fromisoformat(o["searched_at"]) - timedelta(seconds=seconds)).isoformat(),
                }
                if "searched_at" in o
                else o
                for o in row.offers
            ]
            session.add(row)
        await session.commit()


@pytest.mark.asyncio
async def test_a_pick_keeps_the_legs_list_from_the_search_just_before(worker_db):
    # Picking pins the leg, so its new search lists only the pick. The list
    # from minutes ago assumed the same other legs, so it stays, with the
    # pick at today's price.
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_full_board_payload(trip_id, ticket_id, leg_ids))
    await _age_boards(worker_db, 120)
    await pc.save_snapshot_activity(_picked_payload(trip_id, ticket_id, leg_ids))
    row = await _newest_board(worker_db, leg_ids[0])
    assert row.partial is False
    assert [(o["key"], o["price"]) for o in row.offers] == [("A", "860"), ("B", "1297"), ("C", "1500")]
    assert "searched_at" in row.offers[0] and "searched_at" not in row.offers[2]


@pytest.mark.asyncio
async def test_a_list_older_than_an_hour_is_not_kept(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_full_board_payload(trip_id, ticket_id, leg_ids))
    await _age_boards(worker_db, 3700)
    await pc.save_snapshot_activity(_picked_payload(trip_id, ticket_id, leg_ids))
    row = await _newest_board(worker_db, leg_ids[0])
    assert row.partial is True and [o["key"] for o in row.offers] == ["C"]


@pytest.mark.asyncio
async def test_a_kept_list_ages_from_its_first_search(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_full_board_payload(trip_id, ticket_id, leg_ids))
    await _age_boards(worker_db, 2000)
    await pc.save_snapshot_activity(_picked_payload(trip_id, ticket_id, leg_ids, pick="C", key="k2"))
    await _age_boards(worker_db, 2000)
    # The kept list was first searched over an hour ago now, so the next pick searches afresh.
    await pc.save_snapshot_activity(_picked_payload(trip_id, ticket_id, leg_ids, pick="B", price="1300", key="k3"))
    row = await _newest_board(worker_db, leg_ids[0])
    assert row.partial is True and [o["key"] for o in row.offers] == ["B"]


@pytest.mark.asyncio
async def test_a_list_priced_with_other_picks_is_not_kept(worker_db):
    # Leg 1 was picked since, so the old prices assumed something else.
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_full_board_payload(trip_id, ticket_id, leg_ids))
    await pc.save_snapshot_activity(_picked_payload(trip_id, ticket_id, leg_ids, assumes={"1": "X"}))
    row = await _newest_board(worker_db, leg_ids[0])
    assert row.partial is True and [o["key"] for o in row.offers] == ["C"]


@pytest.mark.asyncio
async def test_a_list_from_another_search_is_not_kept(worker_db):
    # Another ticket, party, cabin or removed flight: the old totals priced something else.
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_full_board_payload(trip_id, ticket_id, leg_ids, search="s1"))
    await pc.save_snapshot_activity(_picked_payload(trip_id, ticket_id, leg_ids, search="s2"))
    row = await _newest_board(worker_db, leg_ids[0])
    assert row.partial is True and [o["key"] for o in row.offers] == ["C"]


@pytest.mark.asyncio
async def test_a_list_without_a_search_is_not_kept(worker_db):
    # One-way and round-trip boards carry no search, and their options assume nothing.
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    full = _full_board_payload(trip_id, ticket_id, leg_ids)
    for option in full["ticket_results"][0]["boards"][0]["offers"]:
        del option["search"]
    await pc.save_snapshot_activity(full)
    picked = _picked_payload(trip_id, ticket_id, leg_ids)
    del picked["ticket_results"][0]["boards"][0]["offers"][0]["search"]
    await pc.save_snapshot_activity(picked)
    row = await _newest_board(worker_db, leg_ids[0])
    assert row.partial is True and [o["key"] for o in row.offers] == ["C"]


@pytest.mark.asyncio
async def test_a_list_that_lacks_the_pick_is_not_kept(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_full_board_payload(trip_id, ticket_id, leg_ids))
    await pc.save_snapshot_activity(_picked_payload(trip_id, ticket_id, leg_ids, pick="Z"))
    row = await _newest_board(worker_db, leg_ids[0])
    assert row.partial is True and [o["key"] for o in row.offers] == ["Z"]


@pytest.mark.asyncio
async def test_a_kept_list_ages_from_its_oldest_option(worker_db):
    # Picking the cheapest puts the fresh pick first; the rest still date from the first search.
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_full_board_payload(trip_id, ticket_id, leg_ids))
    await _age_boards(worker_db, 2000)
    await pc.save_snapshot_activity(_picked_payload(trip_id, ticket_id, leg_ids, pick="A", price="850", key="k2"))
    await _age_boards(worker_db, 2000)
    await pc.save_snapshot_activity(_picked_payload(trip_id, ticket_id, leg_ids, pick="B", price="1300", key="k3"))
    row = await _newest_board(worker_db, leg_ids[0])
    assert row.partial is True and [o["key"] for o in row.offers] == ["B"]


@pytest.mark.asyncio
async def test_a_ticket_without_a_price_leaves_the_trip_without_a_flight_price(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    snapshot_id = await pc.save_snapshot_activity(
        _ticket_payload(trip_id, ticket_id, leg_ids, price=None, status="pick_not_found")
    )
    [snapshot] = await _rows(worker_db, PriceSnapshot, id=uuid.UUID(snapshot_id))
    assert snapshot.flight_price is None and snapshot.total_price == Decimal("800")


@pytest.mark.asyncio
async def test_a_different_basis_key_within_60s_is_not_a_duplicate(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    first = await pc.save_snapshot_activity(_ticket_payload(trip_id, ticket_id, leg_ids, key="k1"))
    same = await pc.save_snapshot_activity(_ticket_payload(trip_id, ticket_id, leg_ids, key="k1"))
    other = await pc.save_snapshot_activity(_ticket_payload(trip_id, ticket_id, leg_ids, key="k2"))
    assert same == first and other != first


@pytest.mark.asyncio
async def test_a_failed_ticket_makes_the_recent_snapshot_degraded(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    first = await pc.save_snapshot_activity(_ticket_payload(trip_id, ticket_id, leg_ids, price=None, status="failed"))
    retry = await pc.save_snapshot_activity(_ticket_payload(trip_id, ticket_id, leg_ids))
    assert retry != first


@pytest.mark.asyncio
async def test_no_ok_ticket_and_no_hotels_is_degraded(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    first = await pc.save_snapshot_activity(
        _ticket_payload(trip_id, ticket_id, leg_ids, price=None, status="pick_not_found", hotels=[])
    )
    retry = await pc.save_snapshot_activity(_ticket_payload(trip_id, ticket_id, leg_ids))
    assert retry != first


@pytest.mark.asyncio
async def test_prune_drops_boards_past_30_days_but_keeps_each_legs_newest(worker_db):
    from datetime import UTC, datetime, timedelta

    from app.models.snapshot_ticket import SnapshotLegOffers
    from app.models.trip_leg import TripLeg

    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    trip_uuid = uuid.UUID(trip_id)
    old = datetime.now(UTC) - timedelta(days=40)
    async with worker_db() as session:
        # Leg 0: two old boards (only the newer survives); a retired leg's old board goes.
        retired = TripLeg(
            trip_id=trip_uuid,
            ticket_id=uuid.UUID(ticket_id),
            position=5,
            origin="X",
            destination="Y",
            depart_date=date(2027, 5, 4),
            retired_at=old,
        )
        session.add(retired)
        for days, leg in ((45, leg_ids[0]), (40, leg_ids[0]), (40, str(retired.id))):
            snap = PriceSnapshot(trip_id=trip_uuid, created_at=datetime.now(UTC) - timedelta(days=days))
            session.add(snap)
            await session.flush()
            session.add(
                SnapshotLegOffers(
                    snapshot_id=snap.id, leg_id=uuid.UUID(leg), trip_id=trip_uuid, offers=[], created_at=snap.created_at
                )
            )
        await session.commit()

    # Today's save covers leg 1 only, so leg 0's newest board is still the 40-day one.
    payload = _ticket_payload(trip_id, ticket_id, leg_ids[1:])
    await pc.save_snapshot_activity(payload)

    rows = await _rows(worker_db, SnapshotLegOffers, trip_id=trip_uuid)
    ages = sorted((str(r.leg_id), (datetime.now(UTC) - r.created_at.replace(tzinfo=UTC)).days) for r in rows)
    assert ages == sorted([(leg_ids[0], 40), (leg_ids[1], 0)])


@pytest.mark.asyncio
async def test_legacy_payloads_save_as_before(worker_db):
    trip_id, _, _ = await _trip_with_legs(worker_db)
    payload = {
        "trip_id": trip_id,
        "flights": [{"price": "900"}],
        "hotels": [],
        "raw_data": {"flights": {"provider": "kiwi"}, "hotels": {}},
    }
    snapshot_id = await pc.save_snapshot_activity(payload)
    [snapshot] = await _rows(worker_db, PriceSnapshot, id=uuid.UUID(snapshot_id))
    assert snapshot.flight_price == Decimal("900") and snapshot.flight_basis_key is None
    assert snapshot.raw_data["flights"]["data"] == [{"price": "900"}]


# --- Who pays: owner attribution, the admission gate, the insights cache ---------


@pytest.mark.asyncio
async def test_load_trip_details_names_the_owner_and_their_exemption(monkeypatch):
    trip_id = uuid.uuid4()
    trip = SimpleNamespace(
        id=trip_id,
        user_id=OWNER_ID,
        origin_airport="SFO",
        destination_code="MCO",
        is_round_trip=False,
        depart_date=date(2026, 2, 1),
        return_date=None,
        adults=1,
        track_flights=True,
        track_hotels=False,
    )
    monkeypatch.setattr(pc.settings, "cost_cap_exempt_emails", "Owner@Example.com")
    session = DummySession(
        trip, [DummyResult(None), DummyResult(None), DummyResult([]), DummyResult("owner@example.com")]
    )
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await pc.load_trip_details(str(trip_id))

    assert result["user_id"] == str(OWNER_ID)
    assert result["owner_exempt"] is True


@pytest.mark.asyncio
async def test_owner_subject_comes_from_the_payload_without_a_lookup(monkeypatch):
    async def no_lookup(_trip_id):
        raise AssertionError("the payload names the owner; no database read")

    monkeypatch.setattr(pc, "_load_owner_subject", no_lookup)
    trip = _trip_details() | {"user_id": "owner-1", "owner_exempt": True}

    assert await pc._owner_subject(trip) == pc.spend.Subject(user_id="owner-1", exempt=True)


class _RowResult:
    def __init__(self, row) -> None:
        self._row = row

    def first(self):
        return self._row


class _RowSession:
    def __init__(self, row) -> None:
        self._row = row

    async def execute(self, *_args, **_kwargs):
        return _RowResult(self._row)


@pytest.mark.asyncio
async def test_owner_subject_is_looked_up_for_a_payload_without_user_id(monkeypatch):
    """Payloads loaded before `user_id` existed fall back to the database."""
    lookup = pc._load_owner_subject.__wrapped__
    monkeypatch.setattr(pc, "_load_owner_subject", lookup)
    monkeypatch.setattr(pc.settings, "cost_cap_exempt_emails", "boss@example.com")
    monkeypatch.setattr(
        pc, "AsyncSessionLocal", lambda: DummySessionManager(_RowSession((OWNER_ID, "boss@example.com")))
    )

    subject = await pc._owner_subject(_trip_details())

    assert subject == pc.spend.Subject(user_id=str(OWNER_ID), exempt=True)


@pytest.mark.asyncio
async def test_owner_lookup_fails_when_the_trip_is_gone(monkeypatch):
    lookup = pc._load_owner_subject.__wrapped__
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(_RowSession(None)))

    with pytest.raises(ValueError, match="owner not found"):
        await lookup(str(uuid.uuid4()))


@pytest.mark.asyncio
async def test_fetch_activities_bill_provider_calls_to_the_trip_owner(monkeypatch):
    """Cron or manual, the check's calls are charged to the trip's owner."""
    from unittest.mock import AsyncMock, patch

    from app.schemas.flight_search import FlightSearchResult
    from app.schemas.hotel_search import HotelSearchResult

    billed: list = []

    async def flights(**_kwargs):
        billed.append(("flights", pc.spend.current_subject()))
        return FlightSearchResult(
            flights=[], origin="SFO", destination="MCO", departure_date="2026-02-01", total_results=0
        )

    async def hotels(**_kwargs):
        billed.append(("hotels", pc.spend.current_subject()))
        return HotelSearchResult(hotels=[], city="MCO", checkin="2026-02-01", checkout="2026-02-08", total_results=0)

    async def insights(**_kwargs):
        billed.append(("insights", pc.spend.current_subject()))
        return None

    client = AsyncMock()
    client.search_flights_all = AsyncMock(side_effect=flights)
    client.search_hotels_all = AsyncMock(side_effect=hotels)
    google = AsyncMock()
    google.fetch_route_insights = AsyncMock(side_effect=insights)
    trip = _trip_details() | {"user_id": "owner-7", "owner_exempt": False}
    _patch_flag_session(monkeypatch)

    with (
        patch("worker.activities.price_check.SkiplaggedClient", return_value=client),
        patch("worker.activities.price_check.FastFlightsClient", return_value=google),
    ):
        await pc.fetch_flights_activity(trip)
        await pc.fetch_hotels_activity(trip)
        await pc.fetch_route_insights_activity(trip)

    owner = pc.spend.Subject(user_id="owner-7")
    assert billed == [("flights", owner), ("hotels", owner), ("insights", owner)]


@pytest.mark.asyncio
async def test_owner_out_of_provider_calls_stops_the_fetch_without_a_retry(monkeypatch):
    """The real Skiplagged chokepoint refuses the call once the owner's day is used up."""
    from app.clients.skiplagged import SkiplaggedClient
    from temporalio.exceptions import ApplicationError

    monkeypatch.setattr(pc.settings, "provider_daily_calls_per_user", 0)
    client = SkiplaggedClient()

    async def must_not_send(*_args, **_kwargs):
        raise AssertionError("no request may leave once the budget is used up")

    monkeypatch.setattr(client, "_send_request", must_not_send, raising=False)
    monkeypatch.setattr(pc, "SkiplaggedClient", lambda: client)
    trip = _trip_details() | {"user_id": "owner-broke", "owner_exempt": False}

    with pytest.raises(ApplicationError) as refused:
        await pc.fetch_hotels_activity(trip)

    assert refused.value.non_retryable is True
    assert refused.value.type == "DailyLimitReached"


@pytest.mark.asyncio
async def test_admit_price_check_admits_an_owner_with_budget():
    trip = _trip_details() | {"user_id": "owner-ok", "owner_exempt": False}

    assert await pc.admit_price_check_activity(trip) == {"admitted": True, "reason": None}


@pytest.mark.asyncio
async def test_admit_price_check_skips_an_owner_who_is_out_of_calls(monkeypatch, caplog):
    """Fewer than one check's worth of calls left: skipped, with one log line."""
    monkeypatch.setattr(pc.settings, "provider_daily_calls_per_user", pc.spend.PRICE_CHECK_CALLS + 5)
    trip = _trip_details() | {"user_id": "owner-low", "owner_exempt": False}
    with pc.spend.bill_to(pc.spend.Subject(user_id="owner-low")):
        for _ in range(6):
            await pc.spend.charge_provider_call("skiplagged")

    with caplog.at_level("INFO", logger=pc.logger.name):
        result = await pc.admit_price_check_activity(trip)

    assert result == {"admitted": False, "reason": "provider_budget"}
    [record] = [r for r in caplog.records if getattr(r, "event", "") == "price_check.skipped_budget"]
    assert (record.user_id, record.remaining, record.needed) == ("owner-low", 29, 30)


@pytest.mark.asyncio
async def test_admit_price_check_one_users_spend_does_not_block_another(monkeypatch):
    """Budgets are per user: there is no pool another user can drain."""
    monkeypatch.setattr(pc.settings, "provider_daily_calls_per_user", pc.spend.PRICE_CHECK_CALLS)
    with pc.spend.bill_to(pc.spend.Subject(user_id="heavy")):
        for _ in range(pc.spend.PRICE_CHECK_CALLS):
            await pc.spend.charge_provider_call("skiplagged")

    heavy = await pc.admit_price_check_activity(_trip_details() | {"user_id": "heavy"})
    light = await pc.admit_price_check_activity(_trip_details() | {"user_id": "light"})

    assert heavy["admitted"] is False
    assert light["admitted"] is True


@pytest.mark.asyncio
async def test_admit_price_check_always_admits_an_exempt_owner(monkeypatch):
    monkeypatch.setattr(pc.settings, "provider_daily_calls_per_user", 0)
    trip = _trip_details() | {"user_id": "the-owner", "owner_exempt": True}

    assert (await pc.admit_price_check_activity(trip))["admitted"] is True


@pytest.mark.asyncio
async def test_admit_price_check_admits_in_mock_mode_without_reading_the_meter(monkeypatch):
    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", True)
    monkeypatch.setattr(pc.settings, "provider_daily_calls_per_user", 0)

    assert (await pc.admit_price_check_activity(_trip_details()))["admitted"] is True


@pytest.mark.asyncio
async def test_admit_price_check_raises_when_the_meter_is_down(monkeypatch):
    """An unreadable meter is not an admission; Temporal retries the activity."""
    from app.core.errors import MeterUnavailable

    async def down(_subject):
        raise MeterUnavailable()

    monkeypatch.setattr(pc.spend, "provider_calls_remaining", down)

    with pytest.raises(MeterUnavailable):
        await pc.admit_price_check_activity(_trip_details() | {"user_id": "owner-x"})


def _insights_fixture():
    from app.clients.fast_flights_parser import ParsedPriceInsights

    return ParsedPriceInsights(
        price_level="low",
        price_level_code=1,
        lowest_price=640,
        typical_low=700,
        typical_high=950,
        history=[(date(2026, 1, 10), 720)],
    )


@pytest.mark.asyncio
async def test_route_insights_are_cached_for_24h_per_query(monkeypatch, _no_route_insights_cache):
    """The second check of the same query inside a day sends nothing to Google."""
    stub, _ = _route_insights_stub(monkeypatch, return_value=_insights_fixture())
    trip = _trip_details()

    first = await pc.fetch_route_insights_activity(trip)
    second = await pc.fetch_route_insights_activity(_trip_details() | {"trip_id": "another-users-trip"})

    assert first == second and first is not None
    assert stub.fetch_route_insights.await_count == 1
    [(args, kwargs)] = [(c.args, c.kwargs) for c in _no_route_insights_cache.set.await_args_list]
    assert args[0].startswith("insights:route:") and kwargs == {"ex": 24 * 3600}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        {"depart_date": "2026-02-02"},
        {"return_date": "2026-02-09"},
        {"destination_code": "LAX"},
        {"adults": 3},
        {"is_round_trip": False},
        {"flight_prefs": {"airlines": ["DL"], "stops_mode": "any", "max_stops": None, "cabin": "economy"}},
        {"flight_prefs": {"airlines": ["UA"], "stops_mode": "nonstop", "max_stops": None, "cabin": "economy"}},
        {"flight_prefs": {"airlines": ["UA"], "stops_mode": "any", "max_stops": None, "cabin": "business"}},
    ],
)
async def test_route_insights_cache_key_follows_the_query(change):
    assert pc._route_insights_cache_key(_trip_details() | change) != pc._route_insights_cache_key(_trip_details())


def test_route_insights_cache_key_ignores_the_trip_and_its_owner():
    base = _trip_details()
    other = base | {"trip_id": "x", "user_id": "someone-else", "track_hotels": False}

    assert pc._route_insights_cache_key(base) == pc._route_insights_cache_key(other)


@pytest.mark.asyncio
async def test_route_insights_with_nothing_from_google_are_not_cached(monkeypatch, _no_route_insights_cache):
    stub, _ = _route_insights_stub(monkeypatch, return_value=None)

    assert await pc.fetch_route_insights_activity(_trip_details()) is None
    assert await pc.fetch_route_insights_activity(_trip_details()) is None

    assert stub.fetch_route_insights.await_count == 2
    _no_route_insights_cache.set.assert_not_awaited()


@pytest.mark.asyncio
async def test_route_insights_survive_a_cache_that_is_down(monkeypatch, _no_route_insights_cache, caplog):
    """The cache is an optimization: a Redis error is a miss, then an unsaved result."""
    from unittest.mock import AsyncMock

    _no_route_insights_cache.get = AsyncMock(side_effect=RuntimeError("redis down"))
    _no_route_insights_cache.set = AsyncMock(side_effect=RuntimeError("redis down"))
    stub, _ = _route_insights_stub(monkeypatch, return_value=_insights_fixture())

    with caplog.at_level("WARNING", logger=pc.logger.name):
        result = await pc.fetch_route_insights_activity(_trip_details())

    assert result is not None and result["price_level"] == "low"
    ops = [r.op for r in caplog.records if getattr(r, "event", "") == "activity.route_insights.cache_failed"]
    assert ops == ["read", "write"]


@pytest.mark.asyncio
async def test_route_insights_are_skipped_when_the_google_share_is_used_up(monkeypatch):
    """The real Google chokepoint refuses; the activity returns None and the check carries on."""
    from app.clients.fast_flights import FastFlightsClient

    monkeypatch.setattr(pc.settings, "google_daily_calls_per_user", 0)
    client = FastFlightsClient()

    async def must_not_fetch(*_args, **_kwargs):
        raise AssertionError("no request to Google once the share is used up")

    monkeypatch.setattr(client, "_fetch_page_html", must_not_fetch, raising=False)
    monkeypatch.setattr(pc, "FastFlightsClient", lambda: client)

    assert await pc.fetch_route_insights_activity(_trip_details() | {"user_id": "owner-g"}) is None


@pytest.mark.asyncio
async def test_load_trip_details_gives_the_stay_dates(monkeypatch):
    trip = SimpleNamespace(
        id=uuid.uuid4(),
        user_id=OWNER_ID,
        origin_airport="SFO",
        destination_code="NRT",
        is_round_trip=True,
        depart_date=date(2027, 5, 4),
        return_date=date(2027, 5, 18),
        adults=1,
        track_flights=True,
        track_hotels=True,
    )
    hotel_prefs = SimpleNamespace(
        rooms=1,
        adults_per_room=2,
        city="Tokyo",
        room_selection_mode=RoomSelectionMode.CHEAPEST,
        preferred_room_types=[],
        preferred_views=[],
        min_star_rating=None,
        check_in=date(2027, 5, 5),
        check_out=None,
        picked_hotel_key="h1:kama",
    )
    session = DummySession(
        trip, [DummyResult(None), DummyResult(hotel_prefs), DummyResult([]), DummyResult("owner@example.com")]
    )
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await pc.load_trip_details(str(trip.id))

    # The prefs' own check-in; no check-out set, so the trip's last date.
    assert (result["hotel_prefs"]["check_in"], result["hotel_prefs"]["check_out"]) == ("2027-05-05", "2027-05-18")


@pytest.mark.asyncio
async def test_hotel_prices_are_for_the_check_in_and_check_out(monkeypatch):
    from unittest.mock import AsyncMock, patch

    from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult
    from app.schemas.skiplagged import SkiplaggedHotelDetail

    client = AsyncMock()
    client.search_hotels_all = AsyncMock(
        return_value=HotelSearchResult(
            hotels=[HotelSearchHotel(id="hotel_1", name="Stay", price_per_night=100, price_currency="USD")],
            city="Tokyo",
            checkin="2027-05-05",
            checkout="2027-05-10",
            total_results=1,
            success=True,
        )
    )
    client.get_hotel_details = AsyncMock(
        return_value=SkiplaggedHotelDetail(
            hotelId="1",
            hotelName="Stay",
            totalPriceInDollars=500,
            checkinDate="2027-05-05",
            checkoutDate="2027-05-10",
        )
    )
    trip = _trip_details()
    trip["hotel_prefs"] = {**trip["hotel_prefs"], "check_in": "2027-05-05", "check_out": "2027-05-10"}
    monkeypatch.setattr(pc.settings, "mock_skiplagged_api", False)

    with patch("worker.activities.price_check.SkiplaggedClient", return_value=client):
        result = await pc.fetch_hotels_activity(trip)

    # The details call sets the saved price, so it must ask for the same nights.
    for call in (client.search_hotels_all, client.get_hotel_details):
        kwargs = call.await_args.kwargs
        assert (kwargs["checkin"], kwargs["checkout"]) == ("2027-05-05", "2027-05-10")
    assert (result["raw"]["check_in"], result["raw"]["check_out"]) == ("2027-05-05", "2027-05-10")


def _totals_payload(trip_id, ticket_id, leg_ids, *, key="k1", search="s1", prices=("5490", "5510")):
    """Leg 0 listed by Matrix: one-ticket totals of one search."""
    payload = _ticket_payload(trip_id, ticket_id, leg_ids, key=key)
    payload["ticket_results"][0]["boards"][0]["offers"] = [
        {"key": k, "price": p, "price_kind": "total", "assumes": {}, "search": search}
        for k, p in zip(("LH1952", "LH184"), prices, strict=True)
    ]
    return payload


async def _list_one_way_fares(factory, leg_id, *, search="s1", seconds_ago=60):
    """What the one-way search writes onto the newest board: one row of its own, and a remembered fare."""
    from app.models.snapshot_ticket import SnapshotLegOffers
    from sqlmodel import select as sql_select

    at = (datetime.now(UTC) - timedelta(seconds=seconds_ago)).isoformat()
    async with factory() as session:
        rows = (
            (await session.execute(sql_select(SnapshotLegOffers).where(SnapshotLegOffers.leg_id == uuid.UUID(leg_id))))
            .scalars()
            .all()
        )
        row = max(rows, key=lambda r: r.created_at)
        offers = [
            {**o, "one_way_price": "4464", "one_way_searched_at": at} if o["key"] == "LH1952" else o for o in row.offers
        ]
        offers.append(
            {
                "key": "TP555",
                "price": "2107",
                "price_kind": "one_way",
                "assumes": {},
                "search": search,
                "searched_at": at,
            }
        )
        row.offers = offers
        session.add(row)
        await session.commit()


@pytest.mark.asyncio
async def test_a_new_check_keeps_the_legs_one_way_rows_from_the_search_just_before(worker_db):
    # A pick reprices the trip; the flights the one-way search listed minutes ago stay, beside Matrix's new totals.
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_totals_payload(trip_id, ticket_id, leg_ids))
    await _list_one_way_fares(worker_db, leg_ids[0])
    await pc.save_snapshot_activity(_totals_payload(trip_id, ticket_id, leg_ids, key="k2", prices=("5600", "5700")))
    row = await _newest_board(worker_db, leg_ids[0])
    assert [(o["key"], o["price"], o["price_kind"]) for o in row.offers] == [
        ("LH1952", "5600", "total"),
        ("LH184", "5700", "total"),
        ("TP555", "2107", "one_way"),
    ]
    assert row.offers[0]["one_way_price"] == "4464" and "one_way_price" not in row.offers[1]


@pytest.mark.asyncio
async def test_one_way_rows_older_than_an_hour_are_not_kept(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_totals_payload(trip_id, ticket_id, leg_ids))
    await _list_one_way_fares(worker_db, leg_ids[0], seconds_ago=pc.KEEP_LIST_SECONDS + 5)
    await pc.save_snapshot_activity(_totals_payload(trip_id, ticket_id, leg_ids, key="k2"))
    row = await _newest_board(worker_db, leg_ids[0])
    assert [o["key"] for o in row.offers] == ["LH1952", "LH184"] and "one_way_price" not in row.offers[0]


@pytest.mark.asyncio
async def test_one_way_rows_of_another_search_are_not_kept(worker_db):
    # The trip changed (dates, party, cabin, removed flights): yesterday's one-way fares answer another question.
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_totals_payload(trip_id, ticket_id, leg_ids))
    await _list_one_way_fares(worker_db, leg_ids[0])
    await pc.save_snapshot_activity(_totals_payload(trip_id, ticket_id, leg_ids, key="k2", search="s2"))
    row = await _newest_board(worker_db, leg_ids[0])
    assert [o["key"] for o in row.offers] == ["LH1952", "LH184"]


def _lone_pick_payload(trip_id, ticket_id, leg_ids, *, assumes=None, price="5600"):
    """Leg 0 picked: the price check's board holds the pick alone, at today's one-ticket price."""
    payload = _ticket_payload(trip_id, ticket_id, leg_ids, key="k2")
    board = payload["ticket_results"][0]["boards"][0]
    board["offers"] = [
        {"key": "LH1952", "price": price, "price_kind": "total", "assumes": assumes or {}, "search": "s1"}
    ]
    board["partial"] = True
    return payload


@pytest.mark.asyncio
async def test_a_picked_legs_kept_list_keeps_the_picks_own_one_way_fare(worker_db):
    # The other leg's two-ticket totals add this pick's one-way fare, so the pick's new row must keep it.
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_totals_payload(trip_id, ticket_id, leg_ids))
    await _list_one_way_fares(worker_db, leg_ids[0])
    await pc.save_snapshot_activity(_lone_pick_payload(trip_id, ticket_id, leg_ids))
    row = await _newest_board(worker_db, leg_ids[0])
    by_key = {o["key"]: o for o in row.offers}
    assert row.partial is False and set(by_key) == {"LH1952", "LH184", "TP555"}
    assert (by_key["LH1952"]["price"], by_key["LH1952"]["one_way_price"]) == ("5600", "4464")


@pytest.mark.asyncio
async def test_a_picked_legs_lone_pick_keeps_its_one_way_fare_when_the_list_cannot_stand(worker_db):
    # The other leg was re-picked, so the old list assumed other picks; the pick's one-way fare still holds.
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_totals_payload(trip_id, ticket_id, leg_ids))
    await _list_one_way_fares(worker_db, leg_ids[0])
    await pc.save_snapshot_activity(_lone_pick_payload(trip_id, ticket_id, leg_ids, assumes={"1": "NH7"}))
    row = await _newest_board(worker_db, leg_ids[0])
    assert row.partial is True
    assert [(o["key"], o["price"], o.get("one_way_price")) for o in row.offers] == [("LH1952", "5600", "4464")]


@pytest.mark.asyncio
async def test_a_picks_one_way_fare_older_than_an_hour_is_not_kept(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    await pc.save_snapshot_activity(_totals_payload(trip_id, ticket_id, leg_ids))
    await _list_one_way_fares(worker_db, leg_ids[0], seconds_ago=pc.KEEP_LIST_SECONDS + 5)
    await pc.save_snapshot_activity(_lone_pick_payload(trip_id, ticket_id, leg_ids, assumes={"1": "NH7"}))
    row = await _newest_board(worker_db, leg_ids[0])
    assert "one_way_price" not in row.offers[0]


@pytest.mark.asyncio
@pytest.mark.parametrize(("price", "level"), [("1446.00", None), ("1200.00", "low"), (None, None)])
async def test_save_keeps_two_tickets_and_checks_googles_low_against_the_one_ticket(worker_db, price, level):
    from app.models.price_snapshot import PriceSnapshot

    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    payload = _ticket_payload(trip_id, ticket_id, leg_ids, price=price)
    payload["ticket_results"][0]["two_tickets"] = {"search": "s", "outbound": [], "return": []}
    payload["route_insights"] = {"price_level": "low", "price_level_code": 1, "typical_low": 1200, "typical_high": 1450}
    await pc.save_snapshot_activity(payload)
    (row,) = await _rows(worker_db, PriceSnapshot)
    assert row.raw_data["two_tickets"] == {ticket_id: {"search": "s", "outbound": [], "return": []}}
    assert row.route_insights["price_level"] == level and row.route_insights["typical_high"] == 1450


@pytest.mark.asyncio
async def test_route_insights_stand_for_a_trip_that_is_not_one_round_trip(worker_db):
    from app.models.trip_leg import TripTicket

    _, ticket_id, _ = await _trip_with_legs(worker_db)
    low = {"price_level": "low"}
    result = {"ticket_id": ticket_id, "cheapest_price": None}
    async with worker_db() as session:
        ticket = await session.get(TripTicket, uuid.UUID(ticket_id))
        assert (await pc._route_insights_for(session, low, [result]))["price_level"] is None
        ticket.kind = "one_way"
        for results in (None, [result], [result, result]):
            assert await pc._route_insights_for(session, low, results) is low
