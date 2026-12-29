"""Tests for trip legs and tickets (services/trip_legs.py)."""

import uuid
from datetime import date

import pytest
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket
from app.models.user import User
from app.services import trip_legs
from app.services.trip_legs import (
    LegSpec,
    ensure_trip_legs,
    flight_basis_key,
    load_live,
    picks_key,
    route_text,
    set_separate,
    summary_leg_specs,
    sync_legs,
    ticket_kind,
)
from sqlmodel import select

from tests.test_models import set_test_timestamps

OUT = LegSpec("SFO", "NRT", date(2027, 5, 4))
BACK = LegSpec("NRT", "SFO", date(2027, 5, 18))


async def _trip(session, *, round_trip: bool = True, return_date: date | None = date(2027, 5, 18)) -> Trip:
    user = User(google_sub=str(uuid.uuid4()), email=f"{uuid.uuid4().hex[:8]}@example.com")
    set_test_timestamps(user)
    session.add(user)
    await session.flush()
    trip = Trip(
        user_id=user.id,
        name="Japan",
        origin_airport="SFO",
        destination_code="NRT",
        is_round_trip=round_trip,
        depart_date=date(2027, 5, 4),
        return_date=return_date if round_trip else None,
    )
    set_test_timestamps(trip)
    session.add(trip)
    await session.commit()
    return trip


def _leg(origin, destination, day, picked=None, position=0):
    return TripLeg(
        trip_id=uuid.uuid4(),
        ticket_id=uuid.uuid4(),
        position=position,
        origin=origin,
        destination=destination,
        depart_date=day,
        picked_key=picked,
    )


def test_ticket_kind():
    assert ticket_kind([OUT]) == "one_way"
    assert ticket_kind([OUT, BACK]) == "round_trip"
    assert ticket_kind([OUT, LegSpec("KIX", "SFO", date(2027, 5, 18))]) == "multi_city"
    assert ticket_kind([OUT, LegSpec("NRT", "KIX", date(2027, 5, 10)), BACK]) == "multi_city"
    assert ticket_kind([_leg("SFO", "NRT", date(2027, 5, 4)), _leg("NRT", "SFO", date(2027, 5, 18))]) == "round_trip"


async def test_route_text_names_every_stop(test_session):
    trip = await _trip(test_session)
    assert route_text(trip, None) == "SFO → NRT → SFO"
    multi = trip_legs.TripShape(
        legs=[
            _leg("SFO", "BER", date(2027, 5, 4)),
            _leg("BER", "MUC", date(2027, 5, 8), position=1),
            _leg("MUC", "SFO", date(2027, 5, 18), position=2),
        ],
        tickets=[],
    )
    assert route_text(trip, multi) == "SFO → BER → MUC → SFO"
    one_way = await _trip(test_session, round_trip=False)
    assert route_text(one_way, None) == "SFO → NRT"


async def test_route_text_marks_a_gap_between_flights(test_session):
    trip = await _trip(test_session)
    open_jaw = trip_legs.TripShape(
        legs=[_leg("SFO", "NRT", date(2027, 5, 4)), _leg("KIX", "SFO", date(2027, 5, 18), position=1)],
        tickets=[],
    )
    assert route_text(trip, open_jaw) == "SFO → NRT, KIX → SFO"


def test_picks_key():
    a = _leg("SFO", "NRT", date(2027, 5, 4), position=0)
    b = _leg("NRT", "SFO", date(2027, 5, 18), position=1)
    assert picks_key([a, b]) == ""
    a.picked_key = "2027-05-04:UA837"
    assert picks_key([a, b]) == "2027-05-04:UA837|-"
    b.picked_key = "2027-05-18:UA838"
    assert picks_key([b, a]) == "2027-05-04:UA837|2027-05-18:UA838"


@pytest.mark.asyncio
async def test_summary_leg_specs(test_session):
    assert summary_leg_specs(await _trip(test_session)) == [OUT, BACK]
    assert summary_leg_specs(await _trip(test_session, round_trip=False)) == [OUT]
    assert summary_leg_specs(await _trip(test_session, return_date=None)) == [OUT]


@pytest.mark.asyncio
async def test_ensure_creates_two_legs_on_one_round_trip_ticket_and_is_idempotent(test_session):
    trip = await _trip(test_session)
    shape = await ensure_trip_legs(test_session, trip)
    await test_session.commit()

    assert [(leg.position, leg.origin, leg.destination, leg.depart_date) for leg in shape.legs] == [
        (0, "SFO", "NRT", date(2027, 5, 4)),
        (1, "NRT", "SFO", date(2027, 5, 18)),
    ]
    assert [t.kind for t in shape.tickets] == ["round_trip"]
    assert {leg.ticket_id for leg in shape.legs} == {shape.tickets[0].id}

    again = await ensure_trip_legs(test_session, trip)
    assert [leg.id for leg in again.legs] == [leg.id for leg in shape.legs]
    assert [t.id for t in again.tickets] == [shape.tickets[0].id]


@pytest.mark.asyncio
async def test_ensure_recovers_when_another_request_created_the_legs(test_session, monkeypatch):
    trip = await _trip(test_session)
    first = await ensure_trip_legs(test_session, trip)
    await test_session.commit()

    real_load_live = trip_legs.load_live
    calls = {"n": 0}

    async def stale_then_real(session, trip_ids):
        calls["n"] += 1
        if calls["n"] == 1:
            return {}
        return await real_load_live(session, trip_ids)

    monkeypatch.setattr(trip_legs, "load_live", stale_then_real)
    shape = await ensure_trip_legs(test_session, trip)

    assert [leg.id for leg in shape.legs] == [leg.id for leg in first.legs]
    live = (await test_session.execute(select(TripLeg).where(TripLeg.retired_at.is_(None)))).scalars().all()
    assert len(live) == 2


@pytest.mark.asyncio
async def test_sync_changed_return_date_replaces_leg_1_only(test_session):
    trip = await _trip(test_session)
    shape = await ensure_trip_legs(test_session, trip)
    shape.legs[0].picked_key = "2027-05-04:UA837"
    await test_session.commit()
    old_leg0, old_leg1, old_ticket = shape.legs[0].id, shape.legs[1].id, shape.tickets[0].id

    trip.return_date = date(2027, 5, 20)
    result = await sync_legs(test_session, trip, summary_leg_specs(trip))
    await test_session.commit()

    legs = result.shape.legs
    assert legs[0].id == old_leg0 and legs[0].picked_key == "2027-05-04:UA837"
    assert legs[1].id != old_leg1 and legs[1].picked_key is None and legs[1].depart_date == date(2027, 5, 20)
    assert result.shape.tickets[0].id != old_ticket and result.shape.tickets[0].kind == "round_trip"
    assert result.changed_positions == frozenset({1})
    retired_leg = await test_session.get(TripLeg, old_leg1)
    retired_ticket = await test_session.get(TripTicket, old_ticket)
    assert retired_leg.retired_at is not None and retired_ticket.retired_at is not None


@pytest.mark.asyncio
async def test_sync_with_no_change_keeps_everything(test_session):
    trip = await _trip(test_session)
    shape = await ensure_trip_legs(test_session, trip)
    await test_session.commit()

    result = await sync_legs(test_session, trip, summary_leg_specs(trip))

    assert [leg.id for leg in result.shape.legs] == [leg.id for leg in shape.legs]
    assert result.shape.tickets[0].id == shape.tickets[0].id
    assert result.changed_positions == frozenset()


@pytest.mark.asyncio
async def test_sync_round_trip_to_one_way_retires_leg_1(test_session):
    trip = await _trip(test_session)
    await ensure_trip_legs(test_session, trip)
    await test_session.commit()

    trip.is_round_trip = False
    trip.return_date = None
    result = await sync_legs(test_session, trip, summary_leg_specs(trip))

    assert len(result.shape.legs) == 1
    assert [t.kind for t in result.shape.tickets] == ["one_way"]
    assert result.changed_positions == frozenset({1})


@pytest.mark.asyncio
async def test_sync_removing_a_middle_leg_keeps_the_later_legs_pick(test_session):
    trip = await _trip(test_session)
    await ensure_trip_legs(test_session, trip)
    await test_session.commit()
    mid = LegSpec("NRT", "KIX", date(2027, 5, 10))
    last = LegSpec("KIX", "SFO", date(2027, 5, 18))
    shape = (await sync_legs(test_session, trip, [OUT, mid, last])).shape
    shape.legs[2].picked_key = "2027-05-18:UA34"
    await test_session.commit()
    last_id = shape.legs[2].id

    result = await sync_legs(test_session, trip, [OUT, last])
    await test_session.commit()

    assert [(leg.position, leg.origin) for leg in result.shape.legs] == [(0, "SFO"), (1, "KIX")]
    assert result.shape.legs[1].id == last_id and result.shape.legs[1].picked_key == "2027-05-18:UA34"
    assert [t.kind for t in result.shape.tickets] == ["multi_city"]


@pytest.mark.asyncio
async def test_set_separate_splits_into_two_one_way_tickets_and_back(test_session):
    trip = await _trip(test_session)
    shape = await ensure_trip_legs(test_session, trip)
    shape.legs[0].picked_key = "2027-05-04:UA837"
    await test_session.commit()
    leg_ids = [leg.id for leg in shape.legs]

    split = await set_separate(test_session, trip, leg_ids[1], True)
    await test_session.commit()
    assert [t.kind for t in split.tickets] == ["one_way", "one_way"]
    assert [leg.id for leg in split.legs] == leg_ids
    assert split.legs[0].picked_key == "2027-05-04:UA837"
    assert split.legs[0].ticket_id != split.legs[1].ticket_id

    again = await set_separate(test_session, trip, leg_ids[1], True)
    assert [t.id for t in again.tickets] == [t.id for t in split.tickets]

    together = await set_separate(test_session, trip, leg_ids[1], False)
    await test_session.commit()
    assert [t.kind for t in together.tickets] == ["round_trip"]
    assert together.legs[0].ticket_id == together.legs[1].ticket_id


@pytest.mark.asyncio
async def test_sync_keeps_a_separated_leg_separate_when_its_date_changes(test_session):
    trip = await _trip(test_session)
    shape = await ensure_trip_legs(test_session, trip)
    await test_session.commit()
    await set_separate(test_session, trip, shape.legs[1].id, True)
    await test_session.commit()

    trip.return_date = date(2027, 5, 21)
    result = await sync_legs(test_session, trip, summary_leg_specs(trip))

    assert [t.kind for t in result.shape.tickets] == ["one_way", "one_way"]
    assert result.shape.legs[0].ticket_id != result.shape.legs[1].ticket_id


@pytest.mark.asyncio
async def test_set_separate_unknown_leg_raises(test_session):
    trip = await _trip(test_session)
    await ensure_trip_legs(test_session, trip)
    with pytest.raises(LookupError):
        await set_separate(test_session, trip, uuid.uuid4(), True)


@pytest.mark.asyncio
async def test_basis_key_changes_with_a_pick_and_is_stable_otherwise(test_session):
    trip = await _trip(test_session)
    shape = await ensure_trip_legs(test_session, trip)
    await test_session.commit()

    key = flight_basis_key(shape)
    assert len(key) == 64 and key == flight_basis_key((await load_live(test_session, [trip.id]))[trip.id])
    shape.legs[1].picked_key = "2027-05-18:UA838"
    assert flight_basis_key(shape) != key


@pytest.mark.asyncio
async def test_sync_keeps_an_unchanged_separate_legs_ticket(test_session):
    trip = await _trip(test_session)
    shape = await ensure_trip_legs(test_session, trip)
    await test_session.commit()
    split = await set_separate(test_session, trip, shape.legs[1].id, True)
    await test_session.commit()
    own_ticket = split.legs[1].ticket_id

    trip.depart_date = date(2027, 5, 5)
    result = await sync_legs(test_session, trip, summary_leg_specs(trip))

    assert result.shape.legs[1].ticket_id == own_ticket
    assert result.changed_positions == frozenset({0})


@pytest.mark.asyncio
async def test_rejoining_a_leg_already_on_the_shared_ticket_changes_nothing(test_session):
    trip = await _trip(test_session)
    shape = await ensure_trip_legs(test_session, trip)
    await test_session.commit()

    again = await set_separate(test_session, trip, shape.legs[0].id, False)
    assert [t.id for t in again.tickets] == [t.id for t in shape.tickets]


@pytest.mark.asyncio
async def test_load_live_with_no_trips(test_session):
    assert await load_live(test_session, []) == {}


@pytest.fixture
def foreign_keys(test_engine):
    from sqlalchemy import event

    def on(dbapi_connection, _record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    event.listen(test_engine.sync_engine, "connect", on)
    yield
    event.remove(test_engine.sync_engine, "connect", on)


@pytest.mark.asyncio
async def test_legs_never_point_at_a_missing_ticket(foreign_keys, test_session):
    trip = await _trip(test_session)
    shape = await ensure_trip_legs(test_session, trip)
    await test_session.commit()
    await set_separate(test_session, trip, shape.legs[1].id, True)
    await test_session.commit()
    trip.return_date = date(2027, 5, 22)
    await sync_legs(test_session, trip, [OUT, LegSpec("NRT", "KIX", date(2027, 5, 10)), BACK])
    await test_session.commit()

    live = (await test_session.execute(select(TripLeg).where(TripLeg.retired_at.is_(None)))).scalars().all()
    assert len(live) == 3
