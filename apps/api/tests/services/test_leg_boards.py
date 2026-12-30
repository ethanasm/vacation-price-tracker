"""Edge cases of the trip detail ticket view."""

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace

import pytest
from app.models.snapshot_ticket import SnapshotLegOffers
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket
from app.models.user import User
from app.schemas.trip import TripTicketOut
from app.services import leg_boards
from app.services.ticket_fares import CurrentFares
from app.services.trip_legs import TripShape


def test_parse_board_and_assumed_key_tolerate_junk():
    assert leg_boards.parse_board(None) == []
    assert leg_boards._assumed_key({"x": 1}, 0) is None
    mixed = [{"assumes": {"0": "a"}}, {"assumes": {"0": "b"}}, {"assumes": "junk"}]
    assert leg_boards._assumed_key(mixed, 0) is None
    assert leg_boards.label_from_key("2027-05-04:UA1,UA2") == "UA1 + UA2"
    assert leg_boards.label_from_key("nokey") == "nokey"


def test_a_shared_ticket_lists_no_fares_sold_on_a_ticket_of_their_own():
    """Boards saved before SearchApi can hold both kinds; a one-way price is not this ticket's."""
    now = datetime.now(UTC)
    ticket = uuid.uuid4()
    legs = [
        TripLeg(trip_id=uuid.uuid4(), ticket_id=ticket, position=i, origin=a, destination=b, depart_date=day)
        for i, (a, b, day) in enumerate([("SFO", "BER", date(2027, 8, 20)), ("MUC", "SFO", date(2027, 9, 3))])
    ]
    offers = [
        {"key": f"2027-08-20:{label}", "label": label, "price": price, "price_kind": kind, "stops": 0}
        for label, price, kind in (("UA1", "900.00", "total"), ("TP5", "400.00", "one_way"))
    ]
    row = SnapshotLegOffers(snapshot_id=uuid.uuid4(), leg_id=legs[0].id, offers=offers, created_at=now)

    shared = leg_boards._board(row, legs[0], TripShape(legs=legs, tickets=[]), {}, None)
    alone = leg_boards._board(row, legs[0], TripShape(legs=legs[:1], tickets=[]), {}, None)

    assert shared is not None and [o.label for o in shared.options] == ["UA1"]
    assert alone is not None and [o.label for o in alone.options] == ["UA1", "TP5"]


def test_series_since_is_the_first_check_instant_not_its_utc_day():
    """A 5:20 PM check in California is stored at 01:20 UTC the next day; the client picks the day."""
    row = SimpleNamespace
    first = datetime(2026, 12, 14, 1, 20)  # naive, as SQLite returns it; written in UTC
    history = [
        row(id="newest", created_at=datetime(2026, 12, 15, 9, 0, tzinfo=UTC), flight_basis_key="k"),
        row(id="first", created_at=first, flight_basis_key="k"),
        row(id="older", created_at=datetime(2026, 12, 12, 9, 0, tzinfo=UTC), flight_basis_key="other"),
    ]
    current, since = leg_boards._series(history, "k", CurrentFares())
    assert current == "newest"
    assert since == datetime(2026, 12, 14, 1, 20, tzinfo=UTC)
    assert since.tzinfo is not None
    assert leg_boards._series(history, "missing", CurrentFares()) == (None, None)
    # A check made for other picks that found these flights starts the series.
    current, since = leg_boards._series(history, "k", CurrentFares({"older": Decimal("500")}))
    assert current == "newest" and since == datetime(2026, 12, 12, 9, 0, tzinfo=UTC)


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
