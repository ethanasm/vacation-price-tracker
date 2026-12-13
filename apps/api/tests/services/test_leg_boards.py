"""Edge cases of the trip detail ticket view."""

import uuid
from datetime import UTC, date, datetime

import pytest
from app.models.trip import Trip
from app.models.trip_leg import TripTicket
from app.models.user import User
from app.schemas.trip import TripTicketOut
from app.services import leg_boards
from app.services.trip_legs import TripShape


def test_parse_board_and_assumed_key_tolerate_junk():
    assert leg_boards.parse_board(None) == []
    assert leg_boards._assumed_key({"x": 1}, 0) is None
    mixed = [{"assumes": {"0": "a"}}, {"assumes": {"0": "b"}}, {"assumes": "junk"}]
    assert leg_boards._assumed_key(mixed, 0) is None
    assert leg_boards.label_from_key("2027-05-04:UA1,UA2") == "UA1 + UA2"
    assert leg_boards.label_from_key("nokey") == "nokey"


def test_legacy_offers_of_a_trip_without_legs():
    assert leg_boards.legacy_flight_offers(TripShape(legs=[], tickets=[]), {}) == []


@pytest.mark.asyncio
async def test_a_trip_without_legs_or_a_retired_ticket(test_session):
    user = User(google_sub=str(uuid.uuid4()), email="view@example.com")
    test_session.add(user)
    await test_session.flush()
    trip = Trip(user_id=user.id, name="T", origin_airport="SFO", destination_code="NRT", depart_date=date(2027, 5, 4))
    test_session.add(trip)
    await test_session.commit()

    view = await leg_boards.load_ticket_view(
        test_session, trip, TripShape(legs=[], tickets=[]), flag_on=True, now=datetime.now(UTC)
    )
    assert (view.legs, view.tickets, view.legacy_offers) == ([], [], [])

    tickets = [TripTicket(trip_id=trip.id, position=i, kind="one_way") for i in range(2)]
    priced = [TripTicketOut(id=t.id, position=t.position, kind=t.kind, status="ok") for t in tickets]
    shape = TripShape(legs=[], tickets=tickets)
    assert await leg_boards._separated_from_price(test_session, trip, shape, priced) is None
