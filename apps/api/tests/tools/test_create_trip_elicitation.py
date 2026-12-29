"""Tests for create_trip tool elicitation detection.

Tests the MCP-based elicitation feature where the create_trip tool
detects missing required fields and returns an elicitation request
instead of failing. This enables conversational trip creation.
"""

import uuid
from datetime import date, timedelta

import pytest
from app.models.notification_rule import NotificationRule
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.services.mcp_router import MCPRouter
from app.tools import CreateTripTool
from sqlmodel import select

from tests.tools.test_trip_tools import create_test_user

# =============================================================================
# Elicitation Constants Tests
# =============================================================================


def test_create_trip_required_fields_constant():
    """Test that CreateTripTool has required fields constant."""
    assert hasattr(CreateTripTool, "REQUIRED_FIELDS")
    required = CreateTripTool.REQUIRED_FIELDS
    assert "name" in required
    assert "origin_airport" in required
    assert "destination_code" in required
    assert "depart_date" in required
    assert "return_date" in required


def test_create_trip_elicitation_component_constant():
    """Test that CreateTripTool has elicitation component constant."""
    assert hasattr(CreateTripTool, "ELICITATION_COMPONENT")
    assert CreateTripTool.ELICITATION_COMPONENT == "create-trip-form"


# =============================================================================
# Elicitation Detection Tests
# =============================================================================


@pytest.mark.asyncio
async def test_elicitation_missing_all_required_fields(test_session):
    """Test elicitation when all required fields are missing."""
    user = await create_test_user(test_session, "elicit-all@example.com")
    tool = CreateTripTool()

    result = await tool.execute({}, str(user.id), test_session)

    assert result.success is True
    assert result.data is not None
    assert result.data.get("needs_elicitation") is True
    assert result.data.get("component") == "create-trip-form"
    assert result.data.get("prefilled") == {}
    assert set(result.data.get("missing_fields", [])) == {
        "name",
        "origin_airport",
        "destination_code",
        "depart_date",
        "return_date",
    }


@pytest.mark.asyncio
async def test_elicitation_missing_name(test_session):
    """Test elicitation when only name is missing."""
    user = await create_test_user(test_session, "elicit-name@example.com")
    tool = CreateTripTool()

    args = {
        "origin_airport": "SFO",
        "destination_code": "SEA",
        "depart_date": (date.today() + timedelta(days=30)).isoformat(),
        "return_date": (date.today() + timedelta(days=37)).isoformat(),
    }
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is True
    assert result.data.get("missing_fields") == ["name"]
    # Prefilled should contain provided values
    prefilled = result.data.get("prefilled", {})
    assert prefilled.get("origin_airport") == "SFO"
    assert prefilled.get("destination_code") == "SEA"


@pytest.mark.asyncio
async def test_elicitation_missing_dates(test_session):
    """Test elicitation when dates are missing."""
    user = await create_test_user(test_session, "elicit-dates@example.com")
    tool = CreateTripTool()

    args = {
        "name": "Seattle Trip",
        "origin_airport": "SFO",
        "destination_code": "SEA",
    }
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is True
    assert "depart_date" in result.data.get("missing_fields", [])
    assert "return_date" in result.data.get("missing_fields", [])


@pytest.mark.asyncio
async def test_elicitation_with_destination_only(test_session):
    """Test elicitation when only destination is provided (typical chat scenario)."""
    user = await create_test_user(test_session, "elicit-dest@example.com")
    tool = CreateTripTool()

    # User says "create a trip to Seattle"
    args = {"destination_code": "SEA"}
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is True
    assert result.data.get("component") == "create-trip-form"

    prefilled = result.data.get("prefilled", {})
    assert prefilled.get("destination_code") == "SEA"

    missing = result.data.get("missing_fields", [])
    assert "name" in missing
    assert "origin_airport" in missing
    assert "depart_date" in missing
    assert "return_date" in missing
    assert "destination_code" not in missing


@pytest.mark.asyncio
async def test_elicitation_preserves_optional_prefs(test_session):
    """Test that elicitation preserves optional preferences in prefilled data."""
    user = await create_test_user(test_session, "elicit-prefs@example.com")
    tool = CreateTripTool()

    args = {
        "destination_code": "HNL",
        "adults": 2,
        "airlines": ["UA", "AA"],
        "cabin": "business",
    }
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is True

    prefilled = result.data.get("prefilled", {})
    assert prefilled.get("destination_code") == "HNL"
    assert prefilled.get("adults") == 2
    assert prefilled.get("airlines") == ["UA", "AA"]
    assert prefilled.get("cabin") == "business"


@pytest.mark.asyncio
async def test_no_elicitation_when_all_required_present(test_session):
    """Test that no elicitation is returned when all required fields are present."""
    user = await create_test_user(test_session, "no-elicit@example.com")
    tool = CreateTripTool()

    args = {
        "name": "Complete Trip",
        "origin_airport": "SFO",
        "destination_code": "SEA",
        "depart_date": (date.today() + timedelta(days=30)).isoformat(),
        "return_date": (date.today() + timedelta(days=37)).isoformat(),
    }
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is not True
    assert "trip_id" in result.data  # Actually created the trip


@pytest.mark.asyncio
async def test_elicitation_empty_string_treated_as_missing(test_session):
    """Test that empty string values are treated as missing."""
    user = await create_test_user(test_session, "elicit-empty@example.com")
    tool = CreateTripTool()

    args = {
        "name": "",  # Empty string
        "origin_airport": "SFO",
        "destination_code": "SEA",
        "depart_date": (date.today() + timedelta(days=30)).isoformat(),
        "return_date": (date.today() + timedelta(days=37)).isoformat(),
    }
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is True
    assert "name" in result.data.get("missing_fields", [])


@pytest.mark.asyncio
async def test_elicitation_whitespace_string_treated_as_missing(test_session):
    """Test that whitespace-only values are treated as missing."""
    user = await create_test_user(test_session, "elicit-whitespace@example.com")
    tool = CreateTripTool()

    args = {
        "name": "   ",  # Whitespace only
        "origin_airport": "SFO",
        "destination_code": "SEA",
        "depart_date": (date.today() + timedelta(days=30)).isoformat(),
        "return_date": (date.today() + timedelta(days=37)).isoformat(),
    }
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is True
    assert "name" in result.data.get("missing_fields", [])


@pytest.mark.asyncio
async def test_elicitation_none_value_treated_as_missing(test_session):
    """Test that None values are treated as missing."""
    user = await create_test_user(test_session, "elicit-none@example.com")
    tool = CreateTripTool()

    args = {
        "name": None,
        "origin_airport": "SFO",
        "destination_code": "SEA",
        "depart_date": (date.today() + timedelta(days=30)).isoformat(),
        "return_date": (date.today() + timedelta(days=37)).isoformat(),
    }
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is True
    assert "name" in result.data.get("missing_fields", [])


@pytest.mark.asyncio
async def test_elicitation_excludes_none_from_prefilled(test_session):
    """Test that None values are not included in prefilled data."""
    user = await create_test_user(test_session, "elicit-prefill@example.com")
    tool = CreateTripTool()

    args = {
        "destination_code": "SEA",
        "adults": None,  # Explicitly None
        "airlines": None,
    }
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is True

    prefilled = result.data.get("prefilled", {})
    assert prefilled.get("destination_code") == "SEA"
    assert "adults" not in prefilled
    assert "airlines" not in prefilled


# =============================================================================
# Edge Cases
# =============================================================================


@pytest.mark.asyncio
async def test_elicitation_does_not_check_database(test_session, monkeypatch):
    """Test that elicitation check happens before database validation."""
    user = await create_test_user(test_session, "elicit-early@example.com")
    tool = CreateTripTool()

    # Mock database validation to fail if called
    async def fail_validation(*args, **kwargs):
        raise AssertionError("Database validation should not be called during elicitation")

    monkeypatch.setattr(tool, "_validate_trip_creation", fail_validation)

    # Should return elicitation without calling _validate_trip_creation
    args = {"destination_code": "SEA"}
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    assert result.data.get("needs_elicitation") is True


@pytest.mark.asyncio
async def test_elicitation_check_method_returns_none_when_complete(test_session):
    """Test _check_elicitation_needed returns None when all fields present."""
    tool = CreateTripTool()

    args = {
        "name": "Test",
        "origin_airport": "SFO",
        "destination_code": "SEA",
        "depart_date": "2026-03-01",
        "return_date": "2026-03-08",
    }
    result = tool._check_elicitation_needed(args)

    assert result is None


def test_elicitation_check_method_returns_result_when_incomplete():
    """Test _check_elicitation_needed returns ToolResult when fields missing."""
    tool = CreateTripTool()

    args = {"destination_code": "SEA"}
    result = tool._check_elicitation_needed(args)

    assert result is not None
    assert result.success is True
    assert result.data.get("needs_elicitation") is True


# =============================================================================
# Integration with Chat Service
# =============================================================================


@pytest.mark.asyncio
async def test_elicitation_result_format_for_chat_service(test_session):
    """Test that elicitation result format is compatible with chat service expectations."""
    user = await create_test_user(test_session, "elicit-format@example.com")
    tool = CreateTripTool()

    args = {"destination_code": "SEA", "name": "Seattle Trip"}
    result = await tool.execute(args, str(user.id), test_session)

    assert result.success is True
    data = result.data

    # Required fields for chat service elicitation handling
    assert "needs_elicitation" in data
    assert data["needs_elicitation"] is True
    assert "component" in data
    assert isinstance(data["component"], str)
    assert "prefilled" in data
    assert isinstance(data["prefilled"], dict)
    assert "missing_fields" in data
    assert isinstance(data["missing_fields"], list)


# =============================================================================
# The submitted form
# =============================================================================


def _form_payload(**overrides):
    """What the web and mobile trip form sends: preferences nested, as ``POST /v1/trips`` takes them."""
    payload = {
        "name": "Hawaii",
        "origin_airport": "SFO",
        "destination_code": "HNL",
        "is_round_trip": True,
        "depart_date": (date.today() + timedelta(days=30)).isoformat(),
        "return_date": (date.today() + timedelta(days=37)).isoformat(),
        "adults": 2,
        "track_flights": True,
        "track_hotels": True,
        "flight_prefs": {"cabin": "business", "stops_mode": "nonstop", "airlines": ["UA"]},
        "hotel_prefs": {
            "city": "Honolulu",
            "rooms": 1,
            "adults_per_room": 2,
            "preferred_room_types": [],
            "preferred_views": ["ocean"],
        },
        "notification_prefs": {
            "threshold_type": "trip_total",
            "threshold_value": 1500,
            "email_enabled": True,
        },
    }
    return {**payload, **overrides}


async def _submit(payload, user, session):
    """Run the form the way the endpoint does: through the router, which checks the arguments."""
    router = MCPRouter()
    router.register("create_trip", CreateTripTool())
    return await router.execute("create_trip", payload, str(user.id), session)


async def _created(result, session) -> Trip:
    assert result.success is True, result.error
    assert "needs_elicitation" not in result.data
    return await session.get(Trip, uuid.UUID(result.data["trip_id"]))


async def _only(model, trip: Trip, session):
    return (await session.execute(select(model).where(model.trip_id == trip.id))).scalars().one()


@pytest.mark.asyncio
async def test_submitted_form_creates_the_trip_with_its_preferences(test_session):
    user = await create_test_user(test_session, "form-full@example.com")
    trip = await _created(await _submit(_form_payload(), user, test_session), test_session)

    flight = await _only(TripFlightPrefs, trip, test_session)
    assert (flight.cabin, flight.stops_mode, flight.airlines) == ("business", "nonstop", ["UA"])
    hotel = await _only(TripHotelPrefs, trip, test_session)
    assert (hotel.city, hotel.preferred_views) == ("Honolulu", ["ocean"])
    assert (await _only(NotificationRule, trip, test_session)).threshold_value == 1500


@pytest.mark.asyncio
async def test_submitted_one_way_form_needs_no_return_date(test_session):
    user = await create_test_user(test_session, "form-oneway@example.com")
    payload = _form_payload(is_round_trip=False, return_date=None, track_hotels=False, hotel_prefs=None)
    trip = await _created(await _submit(payload, user, test_session), test_session)

    assert trip.is_round_trip is False
    assert trip.return_date is None


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["flight_prefs", "hotel_prefs", "notification_prefs"])
async def test_malformed_form_preferences_are_named_in_the_error(test_session, field):
    user = await create_test_user(test_session, f"form-bad-{field}@example.com")
    result = await _submit(_form_payload(**{field: "nonsense"}), user, test_session)

    assert result.success is False
    assert field in result.error


@pytest.mark.asyncio
async def test_created_trip_spells_out_what_was_saved(test_session):
    """The model sees every saved value, since its own call lacks what the form added."""
    user = await create_test_user(test_session, "elicit-saved@example.com")
    depart = date.today() + timedelta(days=30)
    args = {"origin_airport": "SFO", "destination_code": "SEA", "depart_date": depart.isoformat(), "adults": 2}

    round_trip = await CreateTripTool().execute(
        {
            **args,
            "name": "Back again",
            "return_date": (depart + timedelta(days=7)).isoformat(),
            "track_hotels": True,
            "hotel_prefs": {"city": "Tacoma", "rooms": 2},
            "flight_prefs": {"cabin": "business", "stops_mode": "nonstop"},
        },
        str(user.id),
        test_session,
    )
    one_way = await CreateTripTool().execute(
        {**args, "name": "Gone", "is_round_trip": False, "track_hotels": False, "hotel_prefs": {"city": "Tacoma"}},
        str(user.id),
        test_session,
    )

    saved = round_trip.data["saved"]
    assert (saved["depart_date"], saved["return_date"]) == (depart.isoformat(), (depart + timedelta(days=7)).isoformat())
    assert (saved["is_round_trip"], saved["adults"]) == (True, 2)
    assert (saved["hotel_prefs"]["city"], saved["hotel_prefs"]["rooms"]) == ("Tacoma", 2)
    assert (saved["flight_prefs"]["cabin"], saved["flight_prefs"]["stops_mode"]) == ("business", "nonstop")
    gone = one_way.data["saved"]
    assert gone["is_round_trip"] is False
    assert "return_date" not in gone
    assert "hotel_prefs" not in gone  # not tracked, so not saved
