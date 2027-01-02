from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from app.clients.searchapi import ticket_query
from app.core import spend
from app.core.constants import SEARCHAPI, CabinClass, RoomSelectionMode, StopsMode
from app.core.errors import GlobalBudgetExceeded
from app.models.price_snapshot import PriceSnapshot
from sqlalchemy.exc import IntegrityError
from temporalio.exceptions import ApplicationError
from worker.activities import price_check as pc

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
        if _model.__name__ == "FeatureFlag":
            return None
        if _model.__name__ == "User":
            return SimpleNamespace(id=_id, email="owner@example.com")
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


@pytest.fixture(autouse=True)
def _nothing_kept(monkeypatch):
    monkeypatch.setattr(pc, "kept_for_checks", AsyncMock(return_value=spend.Kept(app=5, own=2)))


@pytest.fixture(autouse=True)
def _legacy_ticket_fields(monkeypatch):
    """These tests' session doubles carry no legs; keep load_trip_details on the
    trip-level path. tests/test_ticket_pricing_activity.py covers the ticket fields
    against a real SQLite database."""

    async def legacy(_session, _trip, _track_flights):
        return {"pricing_path": "legacy"}

    monkeypatch.setattr(pc, "_ticket_fields", legacy)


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
        trip, [DummyResult(flight_prefs), DummyResult(hotel_prefs), DummyResult([])]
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
        trip, [DummyResult(None), DummyResult(hotel_prefs), DummyResult([])]
    )
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await pc.load_trip_details(str(trip_id))
    assert result["trip_id"] == str(trip_id)
    assert result["track_flights"] is False
    assert result["track_hotels"] is True
    assert result["hotel_prefs"]["city"] == "Downtown Orlando"
    assert result["hotel_prefs"]["picked_hotel_key"] == "h1:kama"
    assert result["hotel_search"]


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
        trip, [DummyResult(None), DummyResult(None), DummyResult(bought)]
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
        trip, [DummyResult(flight_prefs), DummyResult(None), DummyResult([])]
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

    with pytest.raises(ApplicationError, match="Trip not found") as gone:
        await pc.load_trip_details(str(uuid.uuid4()))
    # Retried, a check of a deleted trip would run forever, and the daily run with it.
    assert gone.value.non_retryable and gone.value.type == pc.TRIP_GONE


@pytest.mark.asyncio
async def test_fetch_hotels_activity_mock_mode(monkeypatch):
    """Test that mock mode returns mock data without calling SearchApi."""
    monkeypatch.setattr(pc.settings, "mock_prices", True)
    result = await pc.fetch_hotels_activity(_trip_details())

    assert len(result["offers"]) > 0
    assert result["error"] is None
    assert result["raw"]["provider"] == "mock"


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
async def test_each_saved_check_is_held_against_the_comparison_the_trip_came_from(worker_db, monkeypatch):
    """Here so that the check can't be dropped unseen: services/compared_trips tests what it does."""
    compared = []

    async def check_priced(_session, snapshot_id):
        compared.append(str(snapshot_id))

    monkeypatch.setattr(pc, "check_priced", check_priced)
    payload = {"trip_id": str(uuid.uuid4()), "flights": [], "hotels": [], "raw_data": {}}
    assert compared == [await pc.save_snapshot_activity(payload)]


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
    for provider in ("skiplagged", "kiwi", "searchapi"):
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
    # Filtering by room titles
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
    hotel_prefs = {"preferred_room_types": ["Suite"], "preferred_views": ["Ocean"]}

    filtered_hotels = pc._filter_hotels(hotels, hotel_prefs)

    assert len(filtered_hotels) == 1
    assert pc._extract_min_price([]) is None
    assert pc._extract_min_price(flights) == Decimal("120")
    assert pc._extract_price_value({"price": None}) is None
    assert pc._extract_price_value({"note": "no price"}) is None
    assert pc._extract_price_value({"price": {"total": "55.50"}}) == Decimal("55.50")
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


# ---------------------------------------------------------------------------
# Task 10: fetch_hotels_activity uses SkiplaggedClient with details cap at 20
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# Task 11: Updated filter functions for Skiplagged format
# ---------------------------------------------------------------------------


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


def test_a_picked_hotel_passes_the_star_filter():
    hotels = [{"id": "Pick", "name": "Pick"}, {"id": "Other", "name": "Other"}, {"id": "Low", "name": "Low", "star_rating": 3}]
    prefs = {"min_star_rating": 4, "picked_hotel_key": "h2:Pick"}
    assert [hotel["name"] for hotel in pc._filter_hotels(hotels, prefs)] == ["Pick"]
    assert pc._filter_hotels(hotels, {**prefs, "picked_hotel_key": "h2:Low"}) == [hotels[2]]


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


# ---------------------------------------------------------------------------
# Coverage: helper branches for carrier extraction and hotel matching
# ---------------------------------------------------------------------------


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
@pytest.mark.parametrize("blank_city", [None, "", "   "])
async def test_fetch_hotels_activity_falls_back_to_destination_code(monkeypatch, blank_city):
    from app.schemas.hotel_search import HotelSearchResult

    asked: list = []

    class Client:
        async def search_hotels(self, **kwargs):
            asked.append((kwargs, pc.spend.current_subject()))
            return HotelSearchResult(
                hotels=[], city="x", checkin="2027-05-05", checkout="2027-05-10", total_results=0, success=True
            )

    monkeypatch.setattr(pc, "SearchApiClient", Client)
    trip = _trip_details()
    trip["hotel_prefs"]["city"] = blank_city
    await pc.fetch_hotels_activity(trip)
    assert asked[0][0]["city"] == "MCO"


def test_budget_application_error_is_non_retryable():
    from app.core.errors import GlobalBudgetExceeded
    from temporalio.exceptions import ApplicationError

    err = pc._budget_application_error(GlobalBudgetExceeded("ceiling"))
    assert isinstance(err, ApplicationError)
    assert err.non_retryable is True
    assert err.type == "GlobalBudgetExceeded"


# ---------------------------------------------------------------------------
# fetch_route_insights_activity
# ---------------------------------------------------------------------------


def _insights_stub(monkeypatch, *, answer: dict | None = None, error: Exception | None = None) -> list:
    """Answer the insights search with ``answer`` or ``error``; returns the queries it was asked."""
    asked: list = []

    class Client:
        async def fetch_insights(self, query):
            asked.append(query)
            if error is not None:
                raise error
            return answer

    monkeypatch.setattr(pc, "SearchApiClient", Client)
    return asked


@pytest.mark.asyncio
async def test_fetch_route_insights_activity_passes_trip_query(monkeypatch):
    asked = _insights_stub(monkeypatch, answer=INSIGHTS)
    trip = _trip_details()
    trip["flight_prefs"] = {"airlines": ["DL"], "stops_mode": "nonstop", "max_stops": None, "cabin": "business"}

    result = await pc.fetch_route_insights_activity(trip)

    legs = [("SFO", "MCO", "2026-02-01"), ("MCO", "SFO", "2026-02-08")]
    assert asked == [
        ticket_query("round_trip", legs, adults=2, cabin="business", max_stops="none", airlines=["DL"], exclude_basic=True)
    ]
    assert (result["price_level"], result["lowest_price"]) == ("low", 640)
    assert (result["typical_low"], result["typical_high"]) == (700, 950)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "exc",
    [RuntimeError("boom"), GlobalBudgetExceeded("daily ceiling reached")],
    ids=["runtime_error", "global_budget_exceeded"],
)
async def test_fetch_route_insights_activity_returns_none_on_any_error(monkeypatch, caplog, exc):
    _insights_stub(monkeypatch, error=exc)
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
    asked = _insights_stub(monkeypatch)
    assert await pc.fetch_route_insights_activity(_trip_details() | {"track_flights": False}) is None
    assert await pc.fetch_route_insights_activity(_trip_details() | {"pricing_path": "legacy"}) is None
    assert asked == []


@pytest.mark.asyncio
async def test_fetch_route_insights_activity_skips_in_mock_mode(monkeypatch):
    asked = _insights_stub(monkeypatch)
    monkeypatch.setattr(pc.settings, "mock_prices", True)
    assert await pc.fetch_route_insights_activity(_trip_details()) is None
    assert asked == []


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
            "flights": {"provider": "searchapi", "total_results": 2},
            "hotels": {"provider": "searchapi"},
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
                "provider": "searchapi" if status == "ok" else None,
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
    assert snapshot.provider == "searchapi"
    assert "data" not in snapshot.raw_data["flights"]
    assert snapshot.raw_data["flights"] == {"provider": "searchapi", "total_results": 2}
    ticket_rows = await _rows(worker_db, SnapshotTicketPrice, snapshot_id=snapshot.id)
    board_rows = await _rows(worker_db, SnapshotLegOffers, snapshot_id=snapshot.id)
    assert len(ticket_rows) == 1 and len(board_rows) == 2
    assert (ticket_rows[0].price, ticket_rows[0].status, ticket_rows[0].provider) == (
        Decimal("1446.00"),
        "ok",
        "searchapi",
    )
    assert {row.leg_id for row in board_rows} == {uuid.UUID(leg_id) for leg_id in leg_ids}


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
async def test_a_different_hotel_stay_within_60s_is_not_a_duplicate(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)

    def payload_for_stay(check_in: str, check_out: str) -> dict:
        payload = _ticket_payload(trip_id, ticket_id, leg_ids, key="k1")
        payload["hotel_search"] = f"{check_in} to {check_out}"
        payload["raw_data"] = {
            **payload["raw_data"],
            "hotels": {
                "provider": "searchapi",
                "check_in": check_in,
                "check_out": check_out,
                "data": payload["hotels"],
            },
        }
        return payload

    first = await pc.save_snapshot_activity(payload_for_stay("2027-07-09", "2027-07-13"))
    same = await pc.save_snapshot_activity(payload_for_stay("2027-07-09", "2027-07-13"))
    shortened = await pc.save_snapshot_activity(payload_for_stay("2027-07-10", "2027-07-13"))
    assert same == first and shortened != first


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
        trip, [DummyResult(None), DummyResult(None), DummyResult([])]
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

    assert await pc._owner_subject(trip) == pc.spend.Subject(user_id="owner-1", exempt=True, daily_check=True)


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

    with pytest.raises(ApplicationError, match="Trip not found"):
        await lookup(str(uuid.uuid4()))


@pytest.mark.asyncio
async def test_a_checks_searches_are_billed_to_the_trip_owner(monkeypatch):
    """Cron or manual, the check's searches are charged to the trip's owner."""
    from app.schemas.hotel_search import HotelSearchResult

    asked: list = []

    class Client:
        async def search_hotels(self, **kwargs):
            asked.append((kwargs, pc.spend.current_subject()))
            return HotelSearchResult(
                hotels=[], city="x", checkin="2027-05-05", checkout="2027-05-10", total_results=0, success=True
            )

    monkeypatch.setattr(pc, "SearchApiClient", Client)
    trip = _trip_details()

    await pc.fetch_hotels_activity(trip | {"user_id": "owner-7", "owner_exempt": False})
    [(_, subject)] = asked
    assert subject == pc.spend.Subject(user_id="owner-7", daily_check=True)


@pytest.mark.asyncio
async def test_an_owner_out_of_budget_stops_the_fetch_without_a_retry(monkeypatch):
    """The real client refuses the search before it is sent."""
    from app.clients.searchapi import SearchApiClient
    from temporalio.exceptions import ApplicationError

    monkeypatch.setattr(pc.settings, "user_daily_usd_cap", 0)
    monkeypatch.setattr(pc, "SearchApiClient", lambda: SearchApiClient(api_key="test"))
    trip = _trip_details() | {"user_id": "owner-broke", "owner_exempt": False}

    with pytest.raises(ApplicationError) as refused:
        await pc.fetch_hotels_activity(trip)

    assert refused.value.non_retryable is True
    assert refused.value.type == "DailyLimitReached"


@pytest.mark.asyncio
async def test_admit_price_check_skips_an_owner_who_cannot_pay_for_it(monkeypatch, caplog):
    """This check takes one insights search and three hotel pages: with 3 left it is skipped, with 4 it runs."""
    async def left(subject):
        return {"heavy": 3, "light": 4}.get(subject.user_id, 0)

    monkeypatch.setattr(pc.spend, "searches_remaining", left)
    with caplog.at_level("INFO", logger=pc.logger.name):
        heavy = await pc.admit_price_check_activity(_trip_details() | {"user_id": "heavy"})
    light = await pc.admit_price_check_activity(_trip_details() | {"user_id": "light"})

    assert heavy == {"admitted": False, "reason": "provider_budget"}
    assert light == {"admitted": True, "reason": None}
    [record] = [r for r in caplog.records if getattr(r, "event", "") == "price_check.skipped_budget"]
    assert (record.user_id, record.remaining, record.needed) == ("heavy", 3, 4)


@pytest.mark.asyncio
async def test_admit_price_check_admits_in_mock_mode_without_reading_the_meter(monkeypatch):
    monkeypatch.setattr(pc.settings, "mock_prices", True)
    monkeypatch.setattr(pc.settings, "searchapi_daily_searches", 0)

    assert (await pc.admit_price_check_activity(_trip_details()))["admitted"] is True


@pytest.mark.asyncio
async def test_admit_price_check_raises_when_the_meter_is_down(monkeypatch):
    """An unreadable meter is not an admission; Temporal retries the activity."""
    from app.core.errors import MeterUnavailable

    async def down(_subject):
        raise MeterUnavailable()

    monkeypatch.setattr(pc.spend, "searches_remaining", down)

    with pytest.raises(MeterUnavailable):
        await pc.admit_price_check_activity(_trip_details() | {"user_id": "owner-x"})


INSIGHTS = {"lowest_price": 640, "price_level": "low", "typical_price_range": {"low_price": 700, "high_price": 950}}


@pytest.mark.asyncio
async def test_route_insights_are_cached_for_24h_per_query(monkeypatch, _no_route_insights_cache):
    """The second check of the same query inside a day makes no search."""
    asked = _insights_stub(monkeypatch, answer=INSIGHTS)

    first = await pc.fetch_route_insights_activity(_trip_details())
    second = await pc.fetch_route_insights_activity(_trip_details() | {"trip_id": "another-users-trip"})

    assert first == second and first is not None
    assert len(asked) == 1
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
async def test_route_insights_with_nothing_in_them_are_not_cached(monkeypatch, _no_route_insights_cache):
    asked = _insights_stub(monkeypatch, answer=None)

    assert await pc.fetch_route_insights_activity(_trip_details()) is None
    assert await pc.fetch_route_insights_activity(_trip_details()) is None

    assert len(asked) == 2
    _no_route_insights_cache.set.assert_not_awaited()


@pytest.mark.asyncio
async def test_route_insights_survive_a_cache_that_is_down(monkeypatch, _no_route_insights_cache, caplog):
    """The cache is an optimization: a Redis error is a miss, then an unsaved result."""
    from unittest.mock import AsyncMock

    _no_route_insights_cache.get = AsyncMock(side_effect=RuntimeError("redis down"))
    _no_route_insights_cache.set = AsyncMock(side_effect=RuntimeError("redis down"))
    _insights_stub(monkeypatch, answer=INSIGHTS)

    with caplog.at_level("WARNING", logger=pc.logger.name):
        result = await pc.fetch_route_insights_activity(_trip_details())

    assert result is not None and result["price_level"] == "low"
    ops = [r.op for r in caplog.records if getattr(r, "event", "") == "activity.route_insights.cache_failed"]
    assert ops == ["read", "write"]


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
        trip, [DummyResult(None), DummyResult(hotel_prefs), DummyResult([])]
    )
    monkeypatch.setattr(pc, "AsyncSessionLocal", lambda: DummySessionManager(session))

    result = await pc.load_trip_details(str(trip.id))

    # The prefs' own check-in; no check-out set, so the trip's last date.
    assert (result["hotel_prefs"]["check_in"], result["hotel_prefs"]["check_out"]) == ("2027-05-05", "2027-05-18")


@pytest.mark.asyncio
async def test_hotel_prices_are_for_the_check_in_and_check_out(monkeypatch):
    from app.schemas.hotel_search import HotelSearchResult

    asked: list = []

    class Client:
        async def search_hotels(self, **kwargs):
            asked.append((kwargs, pc.spend.current_subject()))
            return HotelSearchResult(
                hotels=[], city="x", checkin="2027-05-05", checkout="2027-05-10", total_results=0, success=True
            )

    monkeypatch.setattr(pc, "SearchApiClient", Client)
    trip = _trip_details()
    trip["hotel_prefs"] = {**trip["hotel_prefs"], "check_in": "2027-05-05", "check_out": "2027-05-10"}

    result = await pc.fetch_hotels_activity(trip)

    [(sent, _)] = asked
    assert (sent["checkin"], sent["checkout"]) == ("2027-05-05", "2027-05-10")
    assert (result["raw"]["check_in"], result["raw"]["check_out"]) == ("2027-05-05", "2027-05-10")


@pytest.mark.asyncio
@pytest.mark.parametrize(("price", "level"), [("1446.00", None), ("1200.00", "low"), (None, None)])
async def test_save_checks_googles_low_against_the_tickets_price(worker_db, price, level):
    from app.models.price_snapshot import PriceSnapshot

    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    payload = _ticket_payload(trip_id, ticket_id, leg_ids, price=price)
    payload["route_insights"] = {"price_level": "low", "price_level_code": 1, "typical_low": 1200, "typical_high": 1450}
    await pc.save_snapshot_activity(payload)
    (row,) = await _rows(worker_db, PriceSnapshot)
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


@pytest.mark.asyncio
async def test_a_snapshot_of_a_deleted_trip_says_the_trip_is_gone(worker_db, monkeypatch):
    """Postgres refuses the row; SQLite here does not check foreign keys, so the refusal is made by hand."""
    refusal = IntegrityError("insert", {}, Exception("foreign key"))
    monkeypatch.setattr(pc, "_save_snapshot", AsyncMock(side_effect=refusal))
    with pytest.raises(ApplicationError) as gone:
        await pc.save_snapshot_activity({"trip_id": str(uuid.uuid4())})
    assert gone.value.non_retryable and gone.value.type == pc.TRIP_GONE

    trip_id, _, _ = await _trip_with_legs(worker_db)
    with pytest.raises(IntegrityError):
        await pc.save_snapshot_activity({"trip_id": trip_id})


@pytest.mark.asyncio
async def test_a_search_that_outlives_its_owner_leaves_no_spend_under_them(worker_db, caplog):
    trip_id, _, _ = await _trip_with_legs(worker_db)
    owner = (await pc.load_trip_details(trip_id))["user_id"]
    gone = str(uuid.uuid4())
    for user_id in (owner, gone):
        async with pc.billed_to(spend.Subject(user_id)), spend.paid_call(SEARCHAPI):
            pass
    assert (await spend.spend_report()).by_user == {owner: 4000, spend.DELETED_ACCOUNT: 4000}

    async with pc.billed_to(spend.Subject("not-an-id")):
        pass
    assert "spend.forget_failed" in [getattr(record, "event", None) for record in caplog.records]


@pytest.mark.asyncio
async def test_a_check_after_a_hotel_edit_within_60s_is_not_a_duplicate(worker_db):
    """Same flights, other nights or city: the paid answer must be saved, not dropped for the old one."""
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    payload = _ticket_payload(trip_id, ticket_id, leg_ids)
    first = await pc.save_snapshot_activity({**payload, "hotel_search": "four-nights"})
    same = await pc.save_snapshot_activity({**payload, "hotel_search": "four-nights"})
    edited = await pc.save_snapshot_activity({**payload, "hotel_search": "three-nights"})
    assert same == first and edited != first
    [snapshot] = await _rows(worker_db, PriceSnapshot, id=uuid.UUID(edited))
    assert snapshot.raw_data["hotels"]["search"] == "three-nights"


async def test_a_review_asked_again_within_60s_gets_its_own_answer(worker_db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    payload = _ticket_payload(trip_id, ticket_id, leg_ids)
    first = await pc.save_snapshot_activity(payload)
    now = datetime.now(UTC)
    async with pc.AsyncSessionLocal() as session:
        owner = (await session.get(pc.Trip, uuid.UUID(str(trip_id)))).user_id
        session.add(
            pc.TripDraft(
                trip_id=uuid.UUID(str(trip_id)), user_id=owner, name="Alps", notification={}, searched_at=now,
                created_at=now, expires_at=now + timedelta(days=1),
            )  # fmt: skip
        )
        await session.commit()
    again = await pc.save_snapshot_activity(payload)
    assert again != first
    assert await pc.save_snapshot_activity(payload) == again  # The same answer saved twice is still one.


async def test_a_check_someone_asked_for_leaves_the_days_scheduled_ones_alone(monkeypatch):
    """The app has 20 searches left and 15 are kept: enough for a scheduled check of 6, and not for a refresh."""
    monkeypatch.setattr(pc.settings, "mock_prices", False)
    monkeypatch.setattr(pc.settings, "searchapi_daily_searches", 20)
    monkeypatch.setattr(spend, "global_budget_used", AsyncMock(return_value=0))
    monkeypatch.setattr(pc, "trip_plan", lambda _trip: SimpleNamespace(searches=6))
    noted = AsyncMock()
    monkeypatch.setattr(pc, "note_skipped", noted)
    trip = _trip_details() | {"user_id": "u", "kept_for_checks": {"app": 15, "own": 9}}
    asked = await pc._owner_subject(trip | {"on_demand": True})
    assert (asked.daily_check, asked.kept) == (False, spend.Kept(15, 9))
    daily = await pc._owner_subject(trip)
    assert (daily.daily_check, daily.kept) == (True, spend.Kept())
    assert (await pc.admit_price_check_activity(trip))["admitted"] is True
    assert (await pc.admit_price_check_activity(trip | {"on_demand": True}))["admitted"] is False
    noted.assert_not_awaited()  # Only a scheduled check counts as skipped for the day.
