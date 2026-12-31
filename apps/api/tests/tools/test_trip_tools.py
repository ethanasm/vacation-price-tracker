"""Tests for trip management MCP tools."""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.core.config import settings
from app.core.constants import CabinClass, StopsMode, ThresholdType, TripStatus
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.models.user import User
from app.tools import (
    BaseTool,
    CreateTripTool,
    DeleteTripTool,
    GetTripDetailsTool,
    ListTripsTool,
    PauseTripTool,
    RefreshAllTripPricesTool,
    RefreshTripPricesTool,
    ResumeTripTool,
    SetNotificationTool,
    get_all_trip_tools,
    get_trip_tool,
)
from sqlalchemy import select

from tests.test_models import set_test_timestamps

# =============================================================================
# Test Fixtures
# =============================================================================


async def create_test_user(test_session, email: str = "test@example.com") -> User:
    """Create a test user."""
    user = User(google_sub=str(uuid.uuid4()), email=email)
    set_test_timestamps(user)
    test_session.add(user)
    await test_session.commit()
    await test_session.refresh(user)
    return user


async def create_test_trip(
    test_session,
    user_id: uuid.UUID,
    name: str = "Test Trip",
    status: TripStatus = TripStatus.ACTIVE,
) -> Trip:
    """Create a test trip."""
    trip = Trip(
        user_id=user_id,
        name=name,
        origin_airport="SFO",
        destination_code="HNL",
        depart_date=date.today() + timedelta(days=30),
        return_date=date.today() + timedelta(days=37),
        adults=2,
        status=status,
    )
    set_test_timestamps(trip)
    test_session.add(trip)
    await test_session.commit()
    await test_session.refresh(trip)
    return trip


def valid_trip_args() -> dict:
    """Return valid arguments for creating a trip.

    Note: these args contain no hotel keys, so CreateTripTool will infer
    track_hotels=False and track_flights=True. Tests that need hotel tracking
    must add hotel_city (and any hotel_rooms/room_types/views) explicitly.
    """
    return {
        "name": "Hawaii Vacation",
        "origin_airport": "SFO",
        "destination_code": "HNL",
        "depart_date": (date.today() + timedelta(days=30)).isoformat(),
        "return_date": (date.today() + timedelta(days=37)).isoformat(),
        "adults": 2,
        "notification_threshold": 2000.00,
    }


# =============================================================================
# Module-Level Tests
# =============================================================================


def test_get_trip_tool_returns_tool():
    """Test get_trip_tool returns correct tool class."""
    assert get_trip_tool("create_trip") is CreateTripTool
    assert get_trip_tool("delete_trip") is DeleteTripTool
    assert get_trip_tool("list_trips") is ListTripsTool
    assert get_trip_tool("get_trip_details") is GetTripDetailsTool
    assert get_trip_tool("set_notification") is SetNotificationTool
    assert get_trip_tool("pause_trip") is PauseTripTool
    assert get_trip_tool("resume_trip") is ResumeTripTool
    assert get_trip_tool("refresh_all_trip_prices") is RefreshAllTripPricesTool
    assert get_trip_tool("refresh_trip_prices") is RefreshTripPricesTool


def test_get_trip_tool_returns_none_for_unknown():
    """Test get_trip_tool returns None for unknown tool."""
    assert get_trip_tool("unknown_tool") is None


def test_get_all_trip_tools():
    """Test get_all_trip_tools returns all tools."""
    tools = get_all_trip_tools()
    assert len(tools) == 11
    assert "create_trip" in tools
    assert "delete_trip" in tools
    assert "list_trips" in tools
    assert "refresh_trip_prices" in tools


# =============================================================================
# BaseTool Tests
# =============================================================================


def test_base_tool_success_helper():
    """Test BaseTool success helper method."""

    class TestTool(BaseTool):
        name = "test"
        description = "Test tool"

        async def execute(self, args, user_id, db):
            return self.success({"key": "value"})

    tool = TestTool()
    result = tool.success({"key": "value"})
    assert result.success is True
    assert result.data == {"key": "value"}
    assert result.error is None


def test_base_tool_error_helper():
    """Test BaseTool error helper method."""

    class TestTool(BaseTool):
        name = "test"
        description = "Test tool"

        async def execute(self, args, user_id, db):
            return self.error("Something went wrong")

    tool = TestTool()
    result = tool.error("Something went wrong")
    assert result.success is False
    assert result.error == "Something went wrong"
    assert result.data is None


# =============================================================================
# CreateTripTool Tests
# =============================================================================


@pytest.fixture(autouse=True)
def _resume_cooldown_redis(monkeypatch, mock_redis):
    """Resuming a trip claims the per-trip refresh cooldown; give it a free one."""
    monkeypatch.setattr("app.tools.pause_resume.redis_client", mock_redis)
    return mock_redis


@pytest.mark.asyncio
async def test_create_trip_success(test_session):
    """Test successful trip creation."""
    user = await create_test_user(test_session, "create@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert "trip_id" in result.data
    assert result.data["name"] == "Hawaii Vacation"
    assert "Created trip" in result.data["message"]
    assert "refresh_trip_prices" in result.data["message"]


@pytest.mark.asyncio
async def test_create_trip_with_flight_prefs(test_session):
    """Test trip creation with flight preferences."""
    user = await create_test_user(test_session, "flight-prefs@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    args["airlines"] = ["UA", "AA"]
    args["cabin"] = "business"
    args["stops_mode"] = "nonstop"

    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True


@pytest.mark.asyncio
async def test_create_trip_with_hotel_prefs(test_session):
    """Test trip creation with hotel preferences."""
    user = await create_test_user(test_session, "hotel-prefs@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    args["hotel_rooms"] = 2
    args["hotel_city"] = "Honolulu"
    args["room_types"] = ["King", "Suite"]
    args["views"] = ["Ocean"]

    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True


@pytest.mark.asyncio
async def test_create_trip_with_invalid_cabin(test_session):
    """Test trip creation with invalid cabin class defaults to economy."""
    user = await create_test_user(test_session, "invalid-cabin@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    args["cabin"] = "super_deluxe"  # Invalid

    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True


@pytest.mark.asyncio
async def test_create_trip_with_invalid_stops_mode(test_session):
    """Test trip creation with invalid stops mode defaults to any."""
    user = await create_test_user(test_session, "invalid-stops@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    args["stops_mode"] = "invalid"

    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True


@pytest.mark.asyncio
async def test_create_trip_with_invalid_threshold_type(test_session):
    """Test trip creation with invalid threshold type defaults to trip_total."""
    user = await create_test_user(test_session, "invalid-threshold@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    args["threshold_type"] = "invalid_type"

    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True


@pytest.mark.asyncio
async def test_create_trip_limit_exceeded(test_session, monkeypatch):
    """Test trip creation fails when limit exceeded."""
    user = await create_test_user(test_session, "limit@example.com")
    tool = CreateTripTool()

    monkeypatch.setattr(settings, "max_trips_per_user", 1)

    # Create first trip
    args = valid_trip_args()
    await tool.execute(args, str(user.id), test_session)

    # Try to create second trip
    args["name"] = "Second Trip"
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is False
    assert "Trip limit reached" in result.error


@pytest.mark.asyncio
async def test_create_trip_duplicate_name(test_session):
    """Test trip creation fails with duplicate name."""
    user = await create_test_user(test_session, "duplicate@example.com")
    tool = CreateTripTool()

    # Create first trip
    args = valid_trip_args()
    await tool.execute(args, str(user.id), test_session)

    # Try to create duplicate
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is False
    assert "already exists" in result.error


@pytest.mark.asyncio
async def test_create_trip_invalid_date(test_session):
    """Test trip creation fails with invalid date format."""
    user = await create_test_user(test_session, "invalid-date@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    args["depart_date"] = "not-a-date"

    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is False
    assert "Invalid date format" in result.error


@pytest.mark.asyncio
async def test_create_trip_missing_date(test_session):
    """Test trip creation returns elicitation request with missing date.

    With elicitation support, missing required fields trigger an elicitation
    request instead of failing directly.
    """
    user = await create_test_user(test_session, "missing-date@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    del args["depart_date"]

    result = await tool.execute(args, str(user.id), test_session)

    # Now returns elicitation request instead of error
    assert result.success is True
    assert result.data.get("needs_elicitation") is True
    assert "depart_date" in result.data.get("missing_fields", [])


@pytest.mark.asyncio
async def test_create_trip_validation_error(test_session):
    """Test trip creation fails with validation error."""
    user = await create_test_user(test_session, "validation@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    args["origin_airport"] = "INVALID"  # Must be 3 chars

    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is False


@pytest.mark.asyncio
async def test_create_trip_date_object(test_session):
    """Test trip creation with date objects instead of strings."""
    user = await create_test_user(test_session, "date-object@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    args["depart_date"] = date.today() + timedelta(days=30)
    args["return_date"] = date.today() + timedelta(days=37)

    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True


@pytest.mark.asyncio
async def test_create_trip_no_notification_threshold(test_session):
    """Test trip creation with default notification threshold."""
    user = await create_test_user(test_session, "no-threshold@example.com")
    tool = CreateTripTool()

    args = valid_trip_args()
    del args["notification_threshold"]

    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    rule = (await test_session.execute(select(NotificationRule))).scalars().one()
    assert rule.email_enabled is True
    assert rule.notify_without_threshold is True


# =============================================================================
# ListTripsTool Tests
# =============================================================================


@pytest.mark.asyncio
async def test_list_trips_success(test_session):
    """Test listing trips successfully."""
    user = await create_test_user(test_session, "list@example.com")
    await create_test_trip(test_session, user.id, "Trip 1")
    await create_test_trip(test_session, user.id, "Trip 2")

    tool = ListTripsTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is True
    assert result.data["count"] == 2
    assert len(result.data["trips"]) == 2


@pytest.mark.asyncio
async def test_list_trips_empty(test_session):
    """Test listing trips when none exist."""
    user = await create_test_user(test_session, "empty-list@example.com")

    tool = ListTripsTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is True
    assert result.data["count"] == 0
    assert result.data["trips"] == []


@pytest.mark.asyncio
async def test_list_trips_with_price(test_session):
    """Test listing trips includes current price from snapshot."""
    user = await create_test_user(test_session, "list-price@example.com")
    trip = await create_test_trip(test_session, user.id, "Priced Trip")

    # Add snapshot
    snapshot = PriceSnapshot(
        trip_id=trip.id,
        flight_price=Decimal("500.00"),
        hotel_price=Decimal("800.00"),
        total_price=Decimal("1300.00"),
        created_at=datetime.now(UTC),
    )
    test_session.add(snapshot)
    await test_session.commit()

    tool = ListTripsTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is True
    assert result.data["trips"][0]["prices"]["total"]["now"] == "$1,300"


@pytest.mark.asyncio
async def test_list_trips_filter_by_status(test_session):
    """Test listing trips filtered by status."""
    user = await create_test_user(test_session, "filter-status@example.com")
    await create_test_trip(test_session, user.id, "Active Trip", TripStatus.ACTIVE)
    await create_test_trip(test_session, user.id, "Paused Trip", TripStatus.PAUSED)

    tool = ListTripsTool()

    # Filter for active
    result = await tool.execute({"status": TripStatus.ACTIVE}, str(user.id), test_session)
    assert result.data["count"] == 1
    assert result.data["trips"][0]["status"] == "active"

    # Filter for paused
    result = await tool.execute({"status": TripStatus.PAUSED}, str(user.id), test_session)
    assert result.data["count"] == 1
    assert result.data["trips"][0]["status"] == "paused"


# =============================================================================
# GetTripDetailsTool Tests
# =============================================================================


@pytest.mark.asyncio
async def test_get_trip_details_success(test_session):
    """Test getting trip details successfully."""
    user = await create_test_user(test_session, "details@example.com")
    trip = await create_test_trip(test_session, user.id, "Detail Trip")

    tool = GetTripDetailsTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert result.data["name"] == "Detail Trip"
    assert result.data["origin"] == "SFO"
    assert result.data["destination"] == "HNL"


@pytest.mark.asyncio
async def test_get_trip_details_with_prefs(test_session):
    """Test getting trip details includes preferences."""
    user = await create_test_user(test_session, "prefs-details@example.com")
    trip = await create_test_trip(test_session, user.id, "Prefs Trip")

    # Add flight prefs
    flight_prefs = TripFlightPrefs(
        trip_id=trip.id,
        airlines=["UA", "AA"],
        cabin=CabinClass.BUSINESS,
        stops_mode=StopsMode.NONSTOP,
    )
    test_session.add(flight_prefs)

    # Add hotel prefs
    hotel_prefs = TripHotelPrefs(
        trip_id=trip.id,
        rooms=2,
        preferred_room_types=["King"],
        preferred_views=["Ocean"],
    )
    test_session.add(hotel_prefs)

    # Add notification rule
    notification_rule = NotificationRule(
        trip_id=trip.id,
        threshold_type=ThresholdType.TRIP_TOTAL,
        threshold_value=Decimal("2000.00"),
    )
    test_session.add(notification_rule)
    await test_session.commit()

    tool = GetTripDetailsTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert result.data["flight_prefs"]["airlines"] == ["UA", "AA"]
    assert result.data["hotel_prefs"]["rooms"] == 2
    assert result.data["notification"]["threshold_value"] == 2000.00


@pytest.mark.asyncio
async def test_get_trip_details_gives_finished_prices_not_raw_history(test_session):
    """Handed raw past prices, the model gave the oldest one as today's."""
    user = await create_test_user(test_session, "history@example.com")
    trip = await create_test_trip(test_session, user.id, "History Trip")
    for days_ago, flight in enumerate([110, 100, 120]):
        test_session.add(
            PriceSnapshot(
                trip_id=trip.id,
                flight_price=Decimal(flight),
                hotel_price=Decimal(200),
                total_price=Decimal(flight + 200),
                created_at=datetime.now(UTC) - timedelta(days=days_ago),
            )
        )
    await test_session.commit()

    tool = GetTripDetailsTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.data["prices"]["total"]["now"] == "$310"
    assert result.data["prices"]["total"]["lowest_seen"].startswith("$300 on ")
    assert result.data["prices"]["total"]["now_against_lowest"] == "$10 above the lowest seen"
    assert "price_history" not in result.data
    assert "daily_prices" not in result.data

    result = await tool.execute(
        {"trip_id": str(trip.id), "include_daily_prices": True}, str(user.id), test_session
    )
    assert [line.split(": ")[1] for line in result.data["daily_prices"]] == [
        "total $310, flights $110, hotel $200",
        "total $300, flights $100, hotel $200",
        "total $320, flights $120, hotel $200",
    ]


@pytest.mark.asyncio
async def test_get_trip_details_not_found(test_session):
    """Test getting trip details for non-existent trip."""
    user = await create_test_user(test_session, "not-found@example.com")

    tool = GetTripDetailsTool()
    result = await tool.execute({"trip_id": str(uuid.uuid4())}, str(user.id), test_session)

    assert result.success is False
    assert "not found" in result.error.lower()


@pytest.mark.asyncio
async def test_get_trip_details_missing_trip_id(test_session):
    """Test getting trip details without trip_id."""
    user = await create_test_user(test_session, "missing-id@example.com")

    tool = GetTripDetailsTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is False
    assert "trip_id is required" in result.error


@pytest.mark.asyncio
async def test_get_trip_details_invalid_trip_id(test_session):
    """Test getting trip details with invalid trip_id format."""
    user = await create_test_user(test_session, "invalid-id@example.com")

    tool = GetTripDetailsTool()
    result = await tool.execute({"trip_id": "not-a-uuid"}, str(user.id), test_session)

    assert result.success is False
    assert "Invalid trip_id format" in result.error


@pytest.mark.asyncio
async def test_get_trip_details_wrong_user(test_session):
    """Test getting trip details for another user's trip."""
    user1 = await create_test_user(test_session, "user1@example.com")
    user2 = await create_test_user(test_session, "user2@example.com")
    trip = await create_test_trip(test_session, user1.id, "User1 Trip")

    tool = GetTripDetailsTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user2.id), test_session)

    assert result.success is False
    assert "not found" in result.error.lower()


# =============================================================================
# SetNotificationTool Tests
# =============================================================================


@pytest.mark.asyncio
async def test_set_notification_success(test_session):
    """Test setting notification threshold successfully."""
    user = await create_test_user(test_session, "set-notif@example.com")
    trip = await create_test_trip(test_session, user.id, "Notif Trip")

    tool = SetNotificationTool()
    result = await tool.execute(
        {"trip_id": str(trip.id), "threshold_value": 1500},
        str(user.id),
        test_session,
    )

    assert result.success is True
    assert result.data["threshold_value"] == 1500.0
    assert "Alert set" in result.data["message"]


@pytest.mark.asyncio
async def test_set_notification_update_existing(test_session):
    """Test updating existing notification threshold."""
    user = await create_test_user(test_session, "update-notif@example.com")
    trip = await create_test_trip(test_session, user.id, "Update Notif Trip")

    # Create initial notification rule
    rule = NotificationRule(
        trip_id=trip.id,
        threshold_type=ThresholdType.TRIP_TOTAL,
        threshold_value=Decimal("1000.00"),
    )
    test_session.add(rule)
    await test_session.commit()

    tool = SetNotificationTool()
    result = await tool.execute(
        {"trip_id": str(trip.id), "threshold_value": 2000, "threshold_type": "flight_total"},
        str(user.id),
        test_session,
    )

    assert result.success is True
    assert result.data["threshold_value"] == 2000.0
    assert result.data["threshold_type"] == "flight_total"


@pytest.mark.asyncio
@pytest.mark.parametrize(("price", "kept"), [(1000, True), (3000, False), (0, False)])
async def test_set_notification_forgets_the_last_alert_when_it_changes(test_session, price, kept):
    """A new price must not wait for the old alert's last price to be beaten."""
    user = await create_test_user(test_session, "rearm-notif@example.com")
    trip = await create_test_trip(test_session, user.id, "Rearm Trip")
    rule = NotificationRule(
        trip_id=trip.id,
        threshold_type=ThresholdType.TRIP_TOTAL,
        threshold_value=Decimal("1000"),
        last_notified_price=Decimal("900"),
    )
    test_session.add(rule)
    await test_session.commit()

    await SetNotificationTool().execute(
        {"trip_id": str(trip.id), "threshold_value": price}, str(user.id), test_session
    )

    await test_session.refresh(rule)
    assert rule.last_notified_price == (Decimal("900") if kept else None)


@pytest.mark.asyncio
async def test_trip_details_read_an_alert_without_a_price_as_any_drop(test_session):
    user = await create_test_user(test_session, "zero-alert@example.com")
    trip = await create_test_trip(test_session, user.id, "Zero Alert Trip")
    test_session.add(
        NotificationRule(trip_id=trip.id, threshold_type=ThresholdType.TRIP_TOTAL, threshold_value=Decimal("0"))
    )
    await test_session.commit()

    result = await GetTripDetailsTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.data["notification"]["notify_without_threshold"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize(("price", "any_drop"), [(900, False), (0, True)])
async def test_set_notification_turns_the_alert_on(test_session, price, any_drop):
    """A price replaces an any-drop alert that was off; 0 means any drop."""
    user = await create_test_user(test_session, "alert-on@example.com")
    trip = await create_test_trip(test_session, user.id, "Alert On Trip")
    rule = NotificationRule(
        trip_id=trip.id,
        threshold_type=ThresholdType.TRIP_TOTAL,
        threshold_value=Decimal("0"),
        notify_without_threshold=not any_drop,
        email_enabled=False,
    )
    test_session.add(rule)
    await test_session.commit()

    result = await SetNotificationTool().execute(
        {"trip_id": str(trip.id), "threshold_value": price}, str(user.id), test_session
    )

    await test_session.refresh(rule)
    assert rule.email_enabled is True
    assert rule.notify_without_threshold is any_drop
    assert ("drops at all" in result.data["message"]) is any_drop


@pytest.mark.asyncio
async def test_set_notification_invalid_threshold_type(test_session):
    """Test setting notification with invalid threshold type defaults to trip_total."""
    user = await create_test_user(test_session, "invalid-type@example.com")
    trip = await create_test_trip(test_session, user.id, "Invalid Type Trip")

    tool = SetNotificationTool()
    result = await tool.execute(
        {"trip_id": str(trip.id), "threshold_value": 1500, "threshold_type": "invalid"},
        str(user.id),
        test_session,
    )

    assert result.success is True
    assert result.data["threshold_type"] == "trip_total"


@pytest.mark.asyncio
async def test_set_notification_missing_trip_id(test_session):
    """Test setting notification without trip_id."""
    user = await create_test_user(test_session, "missing-trip-id@example.com")

    tool = SetNotificationTool()
    result = await tool.execute({"threshold_value": 1500}, str(user.id), test_session)

    assert result.success is False
    assert "trip_id is required" in result.error


@pytest.mark.asyncio
async def test_set_notification_missing_threshold(test_session):
    """Test setting notification without threshold_value."""
    user = await create_test_user(test_session, "missing-threshold@example.com")
    trip = await create_test_trip(test_session, user.id, "Missing Threshold Trip")

    tool = SetNotificationTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is False
    assert "threshold_value is required" in result.error


@pytest.mark.asyncio
async def test_set_notification_invalid_trip_id(test_session):
    """Test setting notification with invalid trip_id."""
    user = await create_test_user(test_session, "invalid-trip@example.com")

    tool = SetNotificationTool()
    result = await tool.execute(
        {"trip_id": "invalid", "threshold_value": 1500},
        str(user.id),
        test_session,
    )

    assert result.success is False
    assert "Invalid trip_id format" in result.error


@pytest.mark.asyncio
async def test_set_notification_invalid_threshold_value(test_session):
    """Test setting notification with invalid threshold value."""
    user = await create_test_user(test_session, "invalid-value@example.com")
    trip = await create_test_trip(test_session, user.id, "Invalid Value Trip")

    tool = SetNotificationTool()
    result = await tool.execute(
        {"trip_id": str(trip.id), "threshold_value": "not-a-number"},
        str(user.id),
        test_session,
    )

    assert result.success is False
    assert "Invalid threshold_value" in result.error


@pytest.mark.asyncio
async def test_set_notification_negative_threshold(test_session):
    """Test setting notification with negative threshold value."""
    user = await create_test_user(test_session, "negative@example.com")
    trip = await create_test_trip(test_session, user.id, "Negative Trip")

    tool = SetNotificationTool()
    result = await tool.execute(
        {"trip_id": str(trip.id), "threshold_value": -100},
        str(user.id),
        test_session,
    )

    assert result.success is False
    assert "non-negative" in result.error


@pytest.mark.asyncio
async def test_set_notification_trip_not_found(test_session):
    """Test setting notification for non-existent trip."""
    user = await create_test_user(test_session, "notif-not-found@example.com")

    tool = SetNotificationTool()
    result = await tool.execute(
        {"trip_id": str(uuid.uuid4()), "threshold_value": 1500},
        str(user.id),
        test_session,
    )

    assert result.success is False
    assert "not found" in result.error.lower()


# =============================================================================
# PauseTripTool Tests
# =============================================================================


@pytest.mark.asyncio
async def test_pause_trip_success(test_session):
    """Test pausing a trip successfully."""
    user = await create_test_user(test_session, "pause@example.com")
    trip = await create_test_trip(test_session, user.id, "Pause Trip", TripStatus.ACTIVE)

    tool = PauseTripTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert result.data["status"] == "paused"
    assert "Paused tracking" in result.data["message"]


@pytest.mark.asyncio
async def test_pause_trip_already_paused(test_session):
    """Test pausing an already paused trip."""
    user = await create_test_user(test_session, "already-paused@example.com")
    trip = await create_test_trip(test_session, user.id, "Already Paused", TripStatus.PAUSED)

    tool = PauseTripTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert "already paused" in result.data["message"]


@pytest.mark.asyncio
async def test_pause_trip_not_found(test_session):
    """Test pausing a non-existent trip."""
    user = await create_test_user(test_session, "pause-not-found@example.com")

    tool = PauseTripTool()
    result = await tool.execute({"trip_id": str(uuid.uuid4())}, str(user.id), test_session)

    assert result.success is False
    assert "not found" in result.error.lower()


@pytest.mark.asyncio
async def test_pause_trip_missing_trip_id(test_session):
    """Test pausing without trip_id."""
    user = await create_test_user(test_session, "pause-missing@example.com")

    tool = PauseTripTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is False
    assert "trip_id is required" in result.error


@pytest.mark.asyncio
async def test_pause_trip_invalid_trip_id(test_session):
    """Test pausing with invalid trip_id."""
    user = await create_test_user(test_session, "pause-invalid@example.com")

    tool = PauseTripTool()
    result = await tool.execute({"trip_id": "invalid"}, str(user.id), test_session)

    assert result.success is False
    assert "Invalid trip_id format" in result.error


# =============================================================================
# ResumeTripTool Tests
# =============================================================================


@pytest.mark.asyncio
async def test_resume_trip_success(test_session, monkeypatch):
    """Test resuming a trip successfully."""
    user = await create_test_user(test_session, "resume@example.com")
    trip = await create_test_trip(test_session, user.id, "Resume Trip", TripStatus.PAUSED)

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.pause_resume.trigger_price_check_workflow", mock_trigger)

    tool = ResumeTripTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert result.data["status"] == "active"
    assert "Fetching latest prices" in result.data["message"]
    mock_trigger.assert_called_once()


@pytest.mark.asyncio
async def test_resume_trip_already_active(test_session, monkeypatch):
    """Test resuming an already active trip."""
    user = await create_test_user(test_session, "already-active@example.com")
    trip = await create_test_trip(test_session, user.id, "Already Active", TripStatus.ACTIVE)

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.pause_resume.trigger_price_check_workflow", mock_trigger)

    tool = ResumeTripTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert "already active" in result.data["message"]
    mock_trigger.assert_not_called()


@pytest.mark.asyncio
async def test_resume_trip_workflow_failure(test_session, monkeypatch):
    """Test resuming trip when workflow fails to start."""
    user = await create_test_user(test_session, "resume-fail@example.com")
    trip = await create_test_trip(test_session, user.id, "Resume Fail", TripStatus.PAUSED)

    mock_trigger = AsyncMock(side_effect=Exception("Workflow error"))
    monkeypatch.setattr("app.tools.pause_resume.trigger_price_check_workflow", mock_trigger)

    tool = ResumeTripTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert "failed to start" in result.data["message"]


@pytest.mark.asyncio
async def test_resume_trip_not_found(test_session, monkeypatch):
    """Test resuming a non-existent trip."""
    user = await create_test_user(test_session, "resume-not-found@example.com")

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.pause_resume.trigger_price_check_workflow", mock_trigger)

    tool = ResumeTripTool()
    result = await tool.execute({"trip_id": str(uuid.uuid4())}, str(user.id), test_session)

    assert result.success is False
    assert "not found" in result.error.lower()


@pytest.mark.asyncio
async def test_resume_trip_missing_trip_id(test_session, monkeypatch):
    """Test resuming without trip_id."""
    user = await create_test_user(test_session, "resume-missing@example.com")

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.pause_resume.trigger_price_check_workflow", mock_trigger)

    tool = ResumeTripTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is False
    assert "trip_id is required" in result.error


@pytest.mark.asyncio
async def test_resume_trip_invalid_trip_id(test_session, monkeypatch):
    """Test resuming with invalid trip_id."""
    user = await create_test_user(test_session, "resume-invalid@example.com")

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.pause_resume.trigger_price_check_workflow", mock_trigger)

    tool = ResumeTripTool()
    result = await tool.execute({"trip_id": "invalid"}, str(user.id), test_session)

    assert result.success is False
    assert "Invalid trip_id format" in result.error


# =============================================================================
# RefreshAllTripPricesTool Tests
# =============================================================================


@pytest.mark.asyncio
async def test_refresh_all_trip_prices_success(test_session, monkeypatch, mock_redis):
    """Test triggering refresh successfully."""
    user = await create_test_user(test_session, "refresh@example.com")

    mock_redis.set = AsyncMock(return_value=True)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    mock_start = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.start_refresh_all_workflow", mock_start)

    tool = RefreshAllTripPricesTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is True
    assert "workflow_id" in result.data
    assert "Refreshing prices" in result.data["message"]
    mock_start.assert_called_once()


@pytest.mark.asyncio
async def test_refresh_all_trip_prices_already_in_progress(test_session, monkeypatch, mock_redis):
    """Test triggering refresh when one is already in progress."""
    user = await create_test_user(test_session, "refresh-lock@example.com")

    mock_redis.set = AsyncMock(return_value=None)
    mock_redis.get = AsyncMock(return_value="existing-refresh-id")
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    tool = RefreshAllTripPricesTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is False
    assert "already in progress" in result.error


@pytest.mark.asyncio
async def test_refresh_all_trip_prices_already_in_progress_bytes(test_session, monkeypatch, mock_redis):
    """Test triggering refresh when lock value is bytes."""
    user = await create_test_user(test_session, "refresh-bytes@example.com")

    mock_redis.set = AsyncMock(return_value=None)
    mock_redis.get = AsyncMock(return_value=b"existing-refresh-id")
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    tool = RefreshAllTripPricesTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is False
    assert "already in progress" in result.error


@pytest.mark.asyncio
async def test_refresh_all_trip_prices_workflow_failure(test_session, monkeypatch, mock_redis):
    """Test triggering refresh when workflow fails to start."""
    user = await create_test_user(test_session, "refresh-fail@example.com")

    mock_redis.set = AsyncMock(return_value=True)
    mock_redis.delete = AsyncMock(return_value=1)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    mock_start = AsyncMock(side_effect=Exception("Workflow error"))
    monkeypatch.setattr("app.tools.trigger_refresh.start_refresh_all_workflow", mock_start)

    tool = RefreshAllTripPricesTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is False
    assert "Failed to start" in result.error
    mock_redis.delete.assert_called_once()


# =============================================================================
# RefreshTripPricesTool Tests
# =============================================================================


@pytest.mark.asyncio
async def test_refresh_trip_prices_success(test_session, monkeypatch, mock_redis):
    """Test triggering refresh for a specific trip successfully."""
    user = await create_test_user(test_session, "refresh-trip@example.com")
    trip = await create_test_trip(test_session, user.id, "Refresh Trip", TripStatus.ACTIVE)

    mock_redis.set = AsyncMock(return_value=True)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_trigger)

    tool = RefreshTripPricesTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert result.data["trip_id"] == str(trip.id)
    assert result.data["trip_name"] == "Refresh Trip"
    assert "Refreshing prices" in result.data["message"]
    mock_trigger.assert_called_once_with(trip.id)


@pytest.mark.asyncio
async def test_refresh_trip_prices_not_found(test_session, monkeypatch, mock_redis):
    """Test triggering refresh for a non-existent trip."""
    user = await create_test_user(test_session, "refresh-trip-not-found@example.com")

    mock_redis.set = AsyncMock(return_value=True)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    tool = RefreshTripPricesTool()
    result = await tool.execute({"trip_id": str(uuid.uuid4())}, str(user.id), test_session)

    assert result.success is False
    assert "Trip not found" in result.error


@pytest.mark.asyncio
async def test_refresh_trip_prices_wrong_user(test_session, monkeypatch, mock_redis):
    """Test triggering refresh for another user's trip."""
    user1 = await create_test_user(test_session, "user1-refresh-trip@example.com")
    user2 = await create_test_user(test_session, "user2-refresh-trip@example.com")
    trip = await create_test_trip(test_session, user1.id, "User1 Trip", TripStatus.ACTIVE)

    mock_redis.set = AsyncMock(return_value=True)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_trigger)

    tool = RefreshTripPricesTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user2.id), test_session)

    assert result.success is False
    assert "Trip not found" in result.error
    mock_trigger.assert_not_called()


@pytest.mark.asyncio
async def test_refresh_trip_prices_paused(test_session, monkeypatch, mock_redis):
    """Test triggering refresh for a paused trip fails."""
    user = await create_test_user(test_session, "refresh-trip-paused@example.com")
    trip = await create_test_trip(test_session, user.id, "Paused Trip", TripStatus.PAUSED)

    mock_redis.set = AsyncMock(return_value=True)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_trigger)

    tool = RefreshTripPricesTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is False
    assert "paused" in result.error.lower()
    assert "resume" in result.error.lower()
    mock_trigger.assert_not_called()


@pytest.mark.asyncio
async def test_refresh_trip_prices_already_in_progress(test_session, monkeypatch, mock_redis):
    """Test triggering refresh when one is already in progress for the trip."""
    user = await create_test_user(test_session, "refresh-trip-lock@example.com")
    trip = await create_test_trip(test_session, user.id, "Lock Trip", TripStatus.ACTIVE)

    mock_redis.set = AsyncMock(return_value=None)  # Cooldown already held
    mock_redis.ttl = AsyncMock(return_value=1260)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_trigger)

    tool = RefreshTripPricesTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is False
    assert "refreshed recently" in result.error
    assert "about 21 min" in result.error
    assert "Lock Trip" in result.error
    mock_trigger.assert_not_called()


@pytest.mark.asyncio
async def test_refresh_trip_prices_refused_when_cooldown_is_unreadable(test_session, monkeypatch, mock_redis):
    """Redis down: the refresh is refused instead of starting unguarded."""
    from redis.exceptions import ConnectionError as RedisConnectionError

    user = await create_test_user(test_session, "refresh-trip-down@example.com")
    trip = await create_test_trip(test_session, user.id, "Down Trip", TripStatus.ACTIVE)

    mock_redis.set = AsyncMock(side_effect=RedisConnectionError("down"))
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)
    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_trigger)

    result = await RefreshTripPricesTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is False
    assert "metering is unavailable" in result.error.lower()
    mock_trigger.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("tool_cls", [RefreshAllTripPricesTool, RefreshTripPricesTool])
async def test_refresh_tools_refuse_when_manual_refresh_is_switched_off(
    test_session, monkeypatch, mock_redis, tool_cls
):
    from app.core.feature_flags import FeatureFlags, set_feature_flag

    user = await create_test_user(test_session, f"refresh-off-{tool_cls.__name__}@example.com")
    trip = await create_test_trip(test_session, user.id, "Off Trip", TripStatus.ACTIVE)
    await set_feature_flag(test_session, FeatureFlags.MANUAL_REFRESH, False)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)
    mock_all = AsyncMock()
    mock_one = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.start_refresh_all_workflow", mock_all)
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_one)

    result = await tool_cls().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is False
    assert "turned off" in result.error
    mock_all.assert_not_called()
    mock_one.assert_not_called()
    mock_redis.set.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("tool_cls", [RefreshAllTripPricesTool, RefreshTripPricesTool])
async def test_refresh_tools_refuse_when_the_user_is_out_of_searches(
    test_session, monkeypatch, mock_redis, tool_cls
):
    """Fewer searches left today than a check needs: no workflow, no lock taken."""
    from app.core.config import settings

    user = await create_test_user(test_session, f"refresh-broke-{tool_cls.__name__}@example.com")
    trip = await create_test_trip(test_session, user.id, "Broke Trip", TripStatus.ACTIVE)
    monkeypatch.setattr(settings, "searchapi_daily_searches", 11)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)
    mock_all = AsyncMock()
    mock_one = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.start_refresh_all_workflow", mock_all)
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_one)

    result = await tool_cls().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is False
    assert "price check limit" in result.error
    mock_all.assert_not_called()
    mock_one.assert_not_called()
    mock_redis.set.assert_not_called()


@pytest.mark.asyncio
async def test_resume_trip_inside_the_cooldown_starts_no_check(test_session, monkeypatch, mock_redis):
    """Pause, resume, pause, resume must not start a check each time."""
    user = await create_test_user(test_session, "resume-cooldown@example.com")
    trip = await create_test_trip(test_session, user.id, "Cool Trip", TripStatus.PAUSED)
    mock_redis.set = AsyncMock(return_value=None)  # Cooldown already held
    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.pause_resume.trigger_price_check_workflow", mock_trigger)

    result = await ResumeTripTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert result.data["status"] == "active"
    assert "checked recently" in result.data["message"]
    mock_trigger.assert_not_called()


@pytest.mark.asyncio
async def test_refresh_trip_prices_workflow_failure(test_session, monkeypatch, mock_redis):
    """Test triggering refresh when workflow fails to start."""
    user = await create_test_user(test_session, "refresh-trip-fail@example.com")
    trip = await create_test_trip(test_session, user.id, "Fail Trip", TripStatus.ACTIVE)

    mock_redis.set = AsyncMock(return_value=True)
    mock_redis.delete = AsyncMock(return_value=1)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    mock_trigger = AsyncMock(side_effect=Exception("Workflow error"))
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_trigger)

    tool = RefreshTripPricesTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is False
    assert "Failed to start" in result.error
    mock_redis.delete.assert_called_once()


@pytest.mark.asyncio
async def test_refresh_trip_prices_missing_trip_id(test_session, monkeypatch, mock_redis):
    """Test triggering refresh without trip_id."""
    user = await create_test_user(test_session, "refresh-trip-missing@example.com")

    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    tool = RefreshTripPricesTool()
    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is False
    assert "trip_id is required" in result.error


@pytest.mark.asyncio
async def test_refresh_trip_prices_invalid_trip_id(test_session, monkeypatch, mock_redis):
    """Test triggering refresh with invalid trip_id format."""
    user = await create_test_user(test_session, "refresh-trip-invalid@example.com")

    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    tool = RefreshTripPricesTool()
    result = await tool.execute({"trip_id": "invalid-uuid"}, str(user.id), test_session)

    assert result.success is False
    assert "Invalid trip_id format" in result.error


@pytest.mark.asyncio
async def test_refresh_trip_prices_error_status(test_session, monkeypatch, mock_redis):
    """Test triggering refresh for a trip in error status still works."""
    user = await create_test_user(test_session, "refresh-trip-error@example.com")
    trip = await create_test_trip(test_session, user.id, "Error Trip", TripStatus.ERROR)

    mock_redis.set = AsyncMock(return_value=True)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_trigger)

    tool = RefreshTripPricesTool()
    result = await tool.execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    # Trips in error status can still be refreshed (they're not paused)
    assert result.success is True
    assert result.data["trip_name"] == "Error Trip"
    mock_trigger.assert_called_once_with(trip.id)


# =============================================================================
# Tool Properties Tests
# =============================================================================


def test_tool_names_and_descriptions():
    """Test that all tools have name and description."""
    tools = [
        CreateTripTool(),
        DeleteTripTool(),
        ListTripsTool(),
        GetTripDetailsTool(),
        SetNotificationTool(),
        PauseTripTool(),
        ResumeTripTool(),
        RefreshAllTripPricesTool(),
        RefreshTripPricesTool(),
    ]

    for tool in tools:
        assert tool.name, f"{type(tool).__name__} has no name"
        assert tool.description, f"{type(tool).__name__} has no description"
        assert len(tool.name) > 0
        assert len(tool.description) > 0


# =============================================================================
# Row-Level Security Tests (user_id filtering)
# =============================================================================


@pytest.mark.asyncio
async def test_list_trips_only_returns_own_trips(test_session):
    """Test that list_trips only returns trips owned by the requesting user."""
    user1 = await create_test_user(test_session, "user1-rls@example.com")
    user2 = await create_test_user(test_session, "user2-rls@example.com")

    # Create trips for both users
    await create_test_trip(test_session, user1.id, "User1 Trip A")
    await create_test_trip(test_session, user1.id, "User1 Trip B")
    await create_test_trip(test_session, user2.id, "User2 Trip")

    tool = ListTripsTool()

    # User1 should only see their own trips
    result1 = await tool.execute({}, str(user1.id), test_session)
    assert result1.success is True
    assert result1.data["count"] == 2
    trip_names = [t["name"] for t in result1.data["trips"]]
    assert "User1 Trip A" in trip_names
    assert "User1 Trip B" in trip_names
    assert "User2 Trip" not in trip_names

    # User2 should only see their own trip
    result2 = await tool.execute({}, str(user2.id), test_session)
    assert result2.success is True
    assert result2.data["count"] == 1
    assert result2.data["trips"][0]["name"] == "User2 Trip"


@pytest.mark.asyncio
async def test_set_notification_wrong_user(test_session):
    """Test that set_notification fails for another user's trip."""
    user1 = await create_test_user(test_session, "user1-notif-rls@example.com")
    user2 = await create_test_user(test_session, "user2-notif-rls@example.com")
    trip = await create_test_trip(test_session, user1.id, "User1 Protected Trip")

    tool = SetNotificationTool()
    result = await tool.execute(
        {"trip_id": str(trip.id), "threshold_value": 1500},
        str(user2.id),  # Different user
        test_session,
    )

    assert result.success is False
    assert "not found" in result.error.lower()


@pytest.mark.asyncio
async def test_pause_trip_wrong_user(test_session):
    """Test that pause_trip fails for another user's trip."""
    user1 = await create_test_user(test_session, "user1-pause-rls@example.com")
    user2 = await create_test_user(test_session, "user2-pause-rls@example.com")
    trip = await create_test_trip(test_session, user1.id, "User1 Pause Trip", TripStatus.ACTIVE)

    tool = PauseTripTool()
    result = await tool.execute(
        {"trip_id": str(trip.id)},
        str(user2.id),  # Different user
        test_session,
    )

    assert result.success is False
    assert "not found" in result.error.lower()


@pytest.mark.asyncio
async def test_resume_trip_wrong_user(test_session, monkeypatch):
    """Test that resume_trip fails for another user's trip."""
    user1 = await create_test_user(test_session, "user1-resume-rls@example.com")
    user2 = await create_test_user(test_session, "user2-resume-rls@example.com")
    trip = await create_test_trip(test_session, user1.id, "User1 Resume Trip", TripStatus.PAUSED)

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.pause_resume.trigger_price_check_workflow", mock_trigger)

    tool = ResumeTripTool()
    result = await tool.execute(
        {"trip_id": str(trip.id)},
        str(user2.id),  # Different user
        test_session,
    )

    assert result.success is False
    assert "not found" in result.error.lower()
    mock_trigger.assert_not_called()  # Workflow should never be called


@pytest.mark.asyncio
async def test_create_trip_counts_only_own_trips(test_session, monkeypatch):
    """Test that trip limit only counts user's own trips."""
    user1 = await create_test_user(test_session, "user1-limit-rls@example.com")
    user2 = await create_test_user(test_session, "user2-limit-rls@example.com")

    # Set trip limit to 2
    monkeypatch.setattr(settings, "max_trips_per_user", 2)

    tool = CreateTripTool()

    # Create 2 trips for user1 (at limit)
    args1 = valid_trip_args()
    await tool.execute(args1, str(user1.id), test_session)
    args1["name"] = "User1 Second Trip"
    await tool.execute(args1, str(user1.id), test_session)

    # User1 should not be able to create more
    args1["name"] = "User1 Third Trip"
    result1 = await tool.execute(args1, str(user1.id), test_session)
    assert result1.success is False
    assert "Trip limit reached" in result1.error

    # User2 should still be able to create trips (their count is 0)
    args2 = valid_trip_args()
    args2["name"] = "User2 First Trip"
    result2 = await tool.execute(args2, str(user2.id), test_session)
    assert result2.success is True


@pytest.mark.asyncio
async def test_create_trip_duplicate_name_per_user(test_session):
    """Test that duplicate trip names are allowed for different users."""
    user1 = await create_test_user(test_session, "user1-dup-rls@example.com")
    user2 = await create_test_user(test_session, "user2-dup-rls@example.com")

    tool = CreateTripTool()
    args = valid_trip_args()
    args["name"] = "Same Name Trip"

    # User1 creates trip
    result1 = await tool.execute(args, str(user1.id), test_session)
    assert result1.success is True

    # User2 can create trip with same name
    result2 = await tool.execute(args, str(user2.id), test_session)
    assert result2.success is True

    # User1 cannot create another with same name
    result3 = await tool.execute(args, str(user1.id), test_session)
    assert result3.success is False
    assert "already exists" in result3.error


# =============================================================================
# Purchases: tools mention them and never price a bought side
# =============================================================================


async def _buy(test_session, trip: Trip, kind: str, price: str = "512", label: str = "UA 670 / UA 672") -> None:
    from app.models.trip_purchase import TripPurchase

    test_session.add(
        TripPurchase(trip_id=trip.id, kind=kind, price=Decimal(price), purchased_on=date(2026, 12, 10), label=label)
    )
    setattr(trip, "track_flights" if kind == "flight" else "track_hotels", False)
    test_session.add(trip)
    await test_session.commit()


def _priced_snapshot(trip: Trip) -> PriceSnapshot:
    snapshot = PriceSnapshot(
        trip_id=trip.id,
        flight_price=Decimal("480"),
        hotel_price=Decimal("900"),
        total_price=Decimal("1380"),
        raw_data={},
        created_at=datetime.now(UTC),
    )
    return snapshot


@pytest.mark.asyncio
async def test_list_trips_mentions_purchases_and_prices_the_remaining_side(test_session):
    user = await create_test_user(test_session, "list-bought@example.com")
    trip = await create_test_trip(test_session, user.id, "Bought List")
    test_session.add(_priced_snapshot(trip))
    await _buy(test_session, trip, "flight")

    result = await ListTripsTool().execute({}, str(user.id), test_session)

    [data] = result.data["trips"]
    assert list(data["prices"]) == ["hotel"]
    assert data["prices"]["hotel"]["now"] == "$900"
    assert data["everything_booked"] is False
    assert data["purchases"] == [
        {"kind": "flight", "price": 512.0, "purchased_on": "2026-12-10", "label": "UA 670 / UA 672"}
    ]


@pytest.mark.asyncio
async def test_list_trips_marks_a_fully_booked_trip(test_session):
    user = await create_test_user(test_session, "list-booked@example.com")
    trip = await create_test_trip(test_session, user.id, "Booked List")
    test_session.add(_priced_snapshot(trip))
    await _buy(test_session, trip, "flight")
    await _buy(test_session, trip, "hotel", "900", "The Ritz")

    result = await ListTripsTool().execute({}, str(user.id), test_session)

    [data] = result.data["trips"]
    assert "prices" not in data
    assert data["advice"] == "Everything's booked · $1,412 paid. Nothing is left to track."
    assert data["everything_booked"] is True
    assert [p["kind"] for p in data["purchases"]] == ["flight", "hotel"]


@pytest.mark.asyncio
async def test_get_trip_details_mentions_purchases_and_the_adjusted_alert(test_session):
    user = await create_test_user(test_session, "detail-bought@example.com")
    trip = await create_test_trip(test_session, user.id, "Bought Detail")
    test_session.add(_priced_snapshot(trip))
    test_session.add(
        NotificationRule(trip_id=trip.id, threshold_type=ThresholdType.TRIP_TOTAL, threshold_value=Decimal("2000"))
    )
    await _buy(test_session, trip, "flight", "600")

    result = await GetTripDetailsTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    data = result.data
    assert data["purchases"] == [
        {"kind": "flight", "price": 600.0, "purchased_on": "2026-12-10", "label": "UA 670 / UA 672"}
    ]
    assert data["everything_booked"] is False
    assert data["notification"]["adjustment"] == (
        "Watching hotels under $1,400: your $2,000 trip budget minus the $600 you paid for flights."
    )
    assert list(data["prices"]) == ["hotel"]
    assert data["prices"]["hotel"]["now"] == "$900"


@pytest.mark.asyncio
async def test_get_trip_details_without_purchases_has_no_adjustment(test_session):
    user = await create_test_user(test_session, "detail-plain@example.com")
    trip = await create_test_trip(test_session, user.id, "Plain Detail")
    test_session.add(
        NotificationRule(trip_id=trip.id, threshold_type=ThresholdType.TRIP_TOTAL, threshold_value=Decimal("2000"))
    )
    await test_session.commit()

    result = await GetTripDetailsTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.data["purchases"] == []
    assert result.data["notification"]["adjustment"] is None


@pytest.mark.asyncio
async def test_refresh_trip_prices_with_nothing_left_to_track(test_session, monkeypatch, mock_redis):
    user = await create_test_user(test_session, "refresh-booked@example.com")
    trip = await create_test_trip(test_session, user.id, "Booked Refresh")
    await _buy(test_session, trip, "flight")
    await _buy(test_session, trip, "hotel", "900", "The Ritz")

    mock_redis.set = AsyncMock(return_value=True)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)
    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_trigger)

    result = await RefreshTripPricesTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is False
    assert "Everything on 'Booked Refresh' is booked" in result.error
    mock_trigger.assert_not_called()
    mock_redis.set.assert_not_called()


@pytest.mark.asyncio
async def test_refresh_trip_prices_with_one_side_bought_still_refreshes(test_session, monkeypatch, mock_redis):
    user = await create_test_user(test_session, "refresh-half@example.com")
    trip = await create_test_trip(test_session, user.id, "Half Refresh")
    await _buy(test_session, trip, "flight")

    mock_redis.set = AsyncMock(return_value=True)
    monkeypatch.setattr("app.tools.trigger_refresh.redis_client", mock_redis)
    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.trigger_refresh.trigger_price_check_workflow", mock_trigger)

    result = await RefreshTripPricesTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    mock_trigger.assert_called_once_with(trip.id)


@pytest.mark.asyncio
async def test_resume_trip_with_nothing_left_to_track_starts_no_check(test_session, monkeypatch):
    user = await create_test_user(test_session, "resume-booked@example.com")
    trip = await create_test_trip(test_session, user.id, "Booked Resume", TripStatus.PAUSED)
    await _buy(test_session, trip, "flight")
    await _buy(test_session, trip, "hotel", "900", "The Ritz")

    mock_trigger = AsyncMock()
    monkeypatch.setattr("app.tools.pause_resume.trigger_price_check_workflow", mock_trigger)

    result = await ResumeTripTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    assert result.success is True
    assert result.data["status"] == "active"
    assert "everything on it is booked" in result.data["message"].lower()
    assert "fetching" not in result.data["message"].lower()
    mock_trigger.assert_not_called()
