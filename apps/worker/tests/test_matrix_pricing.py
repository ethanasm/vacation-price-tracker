"""Multi-city tickets priced by ITA Matrix, and a leg's full board on open."""

from __future__ import annotations

import json
import logging
import uuid
from dataclasses import replace
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from app.clients.ita_matrix import MatrixError, parse_booking_details, parse_solutions, split_batch
from app.core.errors import DailyLimitReached
from temporalio.exceptions import ApplicationError
from worker.activities import matrix_pricing as mp
from worker.activities import price_check as pc

FIXTURE = Path(__file__).parents[2] / "api" / "tests" / "clients" / "fixtures" / "matrix_open_return.json"
SOLS = parse_solutions(json.loads(FIXTURE.read_text()))
OUT_PICK = "2027-05-04:UA837"
# A recorded SFO-BER search and the booking details of its solutions, from one session.
BER = FIXTURE.parent
BER_SOLS = parse_solutions(json.loads((BER / "matrix_sfo_ber_search.json").read_text()))
BER_DETAILS = dict(parse_booking_details(p) for p in split_batch((BER / "matrix_sfo_ber_details.txt").read_text()))


class FakeMatrix:
    def __init__(self, solutions=SOLS, error: Exception | None = None) -> None:
        self.solutions = solutions
        self.error = error
        self.calls: list[dict] = []
        self.details: dict = {}
        self.details_error: Exception | None = None
        self.detail_calls: list[dict] = []

    async def search(self, slices, *, adults=1, cabin=None):
        self.calls.append({"slices": list(slices), "adults": adults, "cabin": cabin})
        if self.error is not None:
            raise self.error
        return self.solutions

    async def segment_details(self, slices, solutions, *, adults=1, cabin=None):
        self.detail_calls.append(
            {"slices": list(slices), "solutions": list(solutions), "adults": adults, "cabin": cabin}
        )
        if self.details_error is not None:
            raise self.details_error
        return self.details


@pytest.fixture
def fake(monkeypatch):
    client = FakeMatrix()
    monkeypatch.setattr(mp, "_matrix_client", lambda: client)
    monkeypatch.setattr(mp.settings, "mock_skiplagged_api", False)
    return client


def _trip(**overrides) -> dict:
    trip = {
        "trip_id": "trip-1",
        "user_id": "owner-1",
        "owner_exempt": False,
        "origin_airport": "SFO",
        "destination_code": "NRT",
        "is_round_trip": False,
        "depart_date": "2027-05-04",
        "return_date": None,
        "adults": 2,
        "track_flights": True,
        "track_hotels": False,
        "flight_prefs": {"airlines": [], "stops_mode": "any", "max_stops": None, "cabin": "business"},
        "hotel_prefs": None,
        "excluded_flight_keys": [],
    }
    trip.update(overrides)
    return trip


def _ticket(out_pick=OUT_PICK, ret_pick=None) -> dict:
    return {
        "ticket_id": "t-mc",
        "kind": "multi_city",
        "legs": [
            {
                "leg_id": "leg-1",
                "position": 1,
                "origin": "KIX",
                "destination": "SFO",
                "depart_date": "2027-05-18",
                "picked_key": ret_pick,
            },
            {
                "leg_id": "leg-0",
                "position": 0,
                "origin": "SFO",
                "destination": "NRT",
                "depart_date": "2027-05-04",
                "picked_key": out_pick,
            },
        ],
    }


async def test_multi_city_ticket_prices_from_one_matrix_search(fake):
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ticket()})
    assert (r["price"], r["provider"], r["status"], r["basis"]) == ("1476.59", "ita_matrix", "ok", "cheapest")
    assert [b["leg_id"] for b in r["boards"]] == ["leg-0", "leg-1"]
    assert [b["partial"] for b in r["boards"]] == [True, False] and len(fake.calls) == 1
    call = fake.calls[0]
    assert [(s.origin, s.destination, s.date, s.route) for s in call["slices"]] == [
        ("SFO", "NRT", "2027-05-04", "UA837"),
        ("KIX", "SFO", "2027-05-18", None),
    ]
    assert (call["adults"], call["cabin"]) == (2, "business")


async def test_the_search_is_billed_to_the_trip_owner(monkeypatch):
    import app.core.spend as spend

    seen: list = []

    class Spy(FakeMatrix):
        async def search(self, slices, *, adults=1, cabin=None):
            seen.append(spend.current_subject())
            return SOLS

    monkeypatch.setattr(mp, "_matrix_client", lambda: Spy())
    monkeypatch.setattr(mp.settings, "mock_skiplagged_api", False)
    await mp.price_multi_city_ticket_activity({"trip": _trip(owner_exempt=True), "ticket": _ticket()})
    assert seen == [spend.Subject(user_id="owner-1", exempt=True)]


async def test_matrix_error_is_failed_and_does_not_raise(fake):
    fake.error = MatrixError("timeout")
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ticket()})
    assert (r["status"], r["price"], r["boards"], r["picks_key"]) == ("failed", None, [], f"{OUT_PICK}|-")


async def test_an_unexpected_error_is_failed(fake):
    fake.error = RuntimeError("bug")
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ticket()})
    assert r["status"] == "failed"


async def test_an_owner_out_of_budget_stops_the_ticket(fake):
    fake.error = DailyLimitReached("provider_calls", 60)
    with pytest.raises(ApplicationError) as err:
        await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ticket()})
    assert err.value.non_retryable


async def test_a_pick_matrix_did_not_honor_is_not_found(fake):
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ticket(ret_pick="2027-05-18:ZZ1")})
    assert (r["status"], r["price"]) == ("pick_not_found", None)


async def test_removed_flights_leave_the_boards(fake):
    trip = _trip(excluded_flight_keys=["f1:2027-05-18:UA34"])
    r = await mp.price_multi_city_ticket_activity({"trip": trip, "ticket": _ticket()})
    keys = [o["key"] for o in r["boards"][1]["offers"]]
    # Removing UA34 removes the plane, NH7070 (ANA's number on it) with it.
    assert "2027-05-18:UA34" not in keys and "2027-05-18:NH7070" not in keys and len(keys) == 3


async def test_the_airline_preference_limits_the_fares(fake):
    trip = _trip(flight_prefs={"airlines": ["UA"], "stops_mode": "any", "max_stops": None, "cabin": "economy"})
    r = await mp.price_multi_city_ticket_activity({"trip": trip, "ticket": _ticket()})
    labels = [o["label"] for o in r["boards"][1]["offers"]]
    assert labels == ["UA34", "UA802 + UA1945"] and r["price"] == "1476.59"


async def test_mock_mode_prices_without_the_network(monkeypatch):
    def boom():
        raise AssertionError("no network in mock mode")

    monkeypatch.setattr(mp, "_matrix_client", boom)
    monkeypatch.setattr(mp.settings, "mock_skiplagged_api", True)
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ticket(out_pick=None)})
    assert r["status"] == "ok" and r["provider"] == "matrix_mock"
    assert all(b["offers"] for b in r["boards"]) and [b["partial"] for b in r["boards"]] == [False, False]
    picked = r["boards"][0]["offers"][0]["key"]
    again = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ticket(out_pick=picked)})
    assert again["status"] == "ok" and again["boards"][0]["offers"][0]["key"] == picked


# ---------------------------------------------------------------------------
# Each flight's airports and times, from Matrix's booking details
# ---------------------------------------------------------------------------


def _ber_ticket(pick=None) -> dict:
    leg = {"leg_id": "leg-b", "position": 0, "origin": "SFO", "destination": "BER", "depart_date": "2027-08-20"}
    return {"ticket_id": "t-ber", "kind": "multi_city", "legs": [{**leg, "picked_key": pick}]}


@pytest.fixture
def ber(fake):
    fake.solutions = BER_SOLS
    fake.details = BER_DETAILS
    return fake


async def test_boards_carry_every_flights_times_from_the_booking_details(ber):
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert r["status"] == "ok" and r["price"] == "474.10"
    offers = r["boards"][0]["offers"]
    assert all(seg["departure_time"] and seg["arrival_time"] for o in offers for seg in o["segments"])
    sas = next(o for o in offers if o["label"] == "SK936 + SK1677")
    assert [(s["arrival_airport"], s["arrival_time"]) for s in sas["segments"]] == [
        ("CPH", "2027-08-21T11:50:00+02:00"),
        ("BER", "2027-08-21T14:00:00+02:00"),
    ]
    assert sas["segments"][1]["departure_time"] == "2027-08-21T13:00:00+02:00"
    (call,) = ber.detail_calls
    # One solution per option on the board, asked with the search's own slices and party.
    assert {s.legs[0].key for s in call["solutions"]} == {o["key"] for o in offers}
    assert [(s.origin, s.destination, s.route) for s in call["slices"]] == [("SFO", "BER", None)]
    assert (call["adults"], call["cabin"]) == (2, "business")


async def test_the_details_are_billed_to_the_trip_owner(ber):
    import app.core.spend as spend

    seen: list = []
    original = ber.segment_details

    async def spy(*args, **kwargs):
        seen.append(spend.current_subject())
        return await original(*args, **kwargs)

    ber.segment_details = spy
    await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert seen == [spend.Subject(user_id="owner-1", exempt=False)]


@pytest.mark.parametrize(
    "error", [MatrixError("timeout"), DailyLimitReached("provider_calls", 60), RuntimeError("bug")]
)
async def test_failed_details_keep_the_price_and_the_searchs_times(ber, error, caplog):
    ber.details_error = error
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert (r["status"], r["price"]) == ("ok", "474.10")
    sas = next(o for o in r["boards"][0]["offers"] if o["label"] == "SK936 + SK1677")
    assert [s["departure_time"] for s in sas["segments"]] == ["2027-08-20T16:35:00-07:00", None]
    assert any(getattr(rec, "event", None) == "activity.matrix_details.failed" for rec in caplog.records)


async def test_a_slow_details_call_is_cut_off_and_the_price_kept(ber, monkeypatch, caplog):
    import asyncio

    monkeypatch.setattr(mp, "DETAILS_MARGIN_SECONDS", 0.0)
    monkeypatch.setattr(mp, "DETAILS_MIN_SECONDS", 0.0)
    monkeypatch.setattr(mp, "_seconds_left", lambda: 0.05)
    original = ber.segment_details

    async def slow(*args, **kwargs):
        await asyncio.sleep(5)
        return await original(*args, **kwargs)

    ber.segment_details = slow
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert (r["status"], r["price"]) == ("ok", "474.10")
    sas = next(o for o in r["boards"][0]["offers"] if o["label"] == "SK936 + SK1677")
    assert [s["departure_time"] for s in sas["segments"]] == ["2027-08-20T16:35:00-07:00", None]
    failed = [rec for rec in caplog.records if getattr(rec, "event", None) == "activity.matrix_details.failed"]
    assert [rec.error_type for rec in failed] == ["TimeoutError"]


@pytest.mark.parametrize("left", [None, 1000.0])
async def test_the_details_call_never_waits_past_its_cap(ber, monkeypatch, left):
    import asyncio

    monkeypatch.setattr(mp, "DETAILS_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(mp, "DETAILS_MIN_SECONDS", 0.0)
    monkeypatch.setattr(mp, "_seconds_left", lambda: left)
    original = ber.segment_details

    async def slow(*args, **kwargs):
        await asyncio.sleep(5)
        return await original(*args, **kwargs)

    ber.segment_details = slow
    started = asyncio.get_running_loop().time()
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert asyncio.get_running_loop().time() - started < 2
    assert (r["status"], r["price"]) == ("ok", "474.10")


async def test_no_details_are_asked_with_too_little_time_left(ber, monkeypatch, caplog):
    caplog.set_level("INFO")
    monkeypatch.setattr(mp, "_seconds_left", lambda: mp.DETAILS_MARGIN_SECONDS + mp.DETAILS_MIN_SECONDS - 1)
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert r["status"] == "ok" and ber.detail_calls == []
    assert any(getattr(rec, "event", None) == "activity.matrix_details.skipped" for rec in caplog.records)


async def test_seconds_left_counts_down_to_the_activitys_limit():
    from datetime import UTC, datetime, timedelta

    from temporalio.testing import ActivityEnvironment

    assert mp._seconds_left() is None
    env = ActivityEnvironment()
    env.info = replace(
        env.info,
        started_time=datetime.now(UTC) - timedelta(seconds=30),
        start_to_close_timeout=timedelta(seconds=100),
    )
    left = await env.run(_left_now)
    assert 69 < left <= 70
    env.info = replace(env.info, start_to_close_timeout=None)
    assert await env.run(_left_now) is None


async def _left_now():
    return mp._seconds_left()


async def test_options_past_the_details_cap_are_counted(ber, monkeypatch, caplog):
    caplog.set_level("INFO")
    monkeypatch.setattr(mp, "MATRIX_DETAILS_MAX", 1)
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    (call,) = ber.detail_calls
    assert len(call["solutions"]) == 1
    (partial,) = [rec for rec in caplog.records if getattr(rec, "event", None) == "activity.matrix_details.partial"]
    assert partial.option_count == len(r["boards"][0]["offers"])
    assert partial.uncovered_count == partial.option_count - 1


async def test_nothing_is_counted_when_every_option_is_covered(ber, caplog):
    caplog.set_level("INFO")
    await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert not any(getattr(rec, "event", None) == "activity.matrix_details.partial" for rec in caplog.records)


async def test_no_details_are_asked_for_a_failed_search(ber):
    ber.error = MatrixError("timeout")
    await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert ber.detail_calls == []


async def test_no_details_are_asked_without_solutions(ber):
    ber.solutions = []
    await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert ber.detail_calls == []


async def test_no_details_are_asked_when_no_solution_has_a_ref(fake):
    from app.clients.ita_matrix import MatrixSolution

    fake.solutions = [MatrixSolution(s.total, s.legs) for s in BER_SOLS]
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ber_ticket()})
    assert r["status"] == "ok" and fake.detail_calls == []


# ---------------------------------------------------------------------------
# load_leg_board_activity
# ---------------------------------------------------------------------------


async def _multi_city_trip(factory, *, snapshot: bool = True, retired: bool = False):
    from app.models.price_snapshot import PriceSnapshot
    from app.models.snapshot_ticket import SnapshotLegOffers
    from app.models.trip import Trip
    from app.models.trip_leg import TripLeg, TripTicket
    from app.models.user import User

    async with factory() as session:
        user = User(google_sub=str(uuid.uuid4()), email="mc@example.com")
        session.add(user)
        await session.flush()
        trip = Trip(
            user_id=user.id,
            name="Japan",
            origin_airport="SFO",
            destination_code="NRT",
            is_round_trip=False,
            depart_date=date(2027, 5, 4),
            track_hotels=False,
        )
        session.add(trip)
        await session.flush()
        ticket = TripTicket(trip_id=trip.id, position=0, kind="multi_city")
        session.add(ticket)
        await session.flush()
        out = TripLeg(
            trip_id=trip.id,
            ticket_id=ticket.id,
            position=0,
            origin="SFO",
            destination="NRT",
            depart_date=date(2027, 5, 4),
            picked_key=OUT_PICK,
        )
        ret = TripLeg(
            trip_id=trip.id,
            ticket_id=ticket.id,
            position=1,
            origin="KIX",
            destination="SFO",
            depart_date=date(2027, 5, 18),
            retired_at=datetime.now(UTC) if retired else None,
        )
        session.add_all([out, ret])
        await session.flush()
        if snapshot:
            snap = PriceSnapshot(trip_id=trip.id, flight_price=Decimal("1476.59"), total_price=Decimal("1476.59"))
            session.add(snap)
            await session.flush()
            session.add(
                SnapshotLegOffers(
                    snapshot_id=snap.id,
                    leg_id=out.id,
                    trip_id=trip.id,
                    created_at=snap.created_at,
                    offers=[{"key": OUT_PICK, "price": "1476.59"}],
                    partial=True,
                )
            )
        await session.commit()
        return str(trip.id), str(out.id), str(ret.id)


@pytest.fixture
def board_db(worker_db, monkeypatch, fake):
    from worker.activities import fare_store

    monkeypatch.setattr(mp, "AsyncSessionLocal", worker_db)
    monkeypatch.setattr(fare_store, "AsyncSessionLocal", worker_db)
    return worker_db


async def _board_row(factory, leg_id):
    from app.models.snapshot_ticket import SnapshotLegOffers
    from sqlalchemy import select

    async with factory() as session:
        return (
            (await session.execute(select(SnapshotLegOffers).where(SnapshotLegOffers.leg_id == uuid.UUID(leg_id))))
            .scalars()
            .all()
        )


async def test_load_leg_board_overwrites_the_partial_board(board_db, fake):
    fake.solutions = [s for s in SOLS]  # the open-outbound search returns the same six fares here
    trip_id, out_id, _ = await _multi_city_trip(board_db)
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id})
    (row,) = await _board_row(board_db, out_id)
    assert row.partial is False and len(fake.calls) == 1
    assert [(s.route) for s in fake.calls[0]["slices"]] == [None, None]
    assert [o["key"] for o in row.offers] == [OUT_PICK]
    assert row.offers[0]["price"] == "1476.59" and row.offers[0]["assumes"] == {}


async def test_load_leg_board_pins_the_other_legs_picks(board_db, fake):
    trip_id, out_id, ret_id = await _multi_city_trip(board_db)
    from app.models.price_snapshot import PriceSnapshot
    from app.models.snapshot_ticket import SnapshotLegOffers
    from sqlalchemy import select

    async with board_db() as session:
        snap = (await session.execute(select(PriceSnapshot))).scalars().one()
        session.add(
            SnapshotLegOffers(
                snapshot_id=snap.id,
                leg_id=uuid.UUID(ret_id),
                trip_id=snap.trip_id,
                created_at=snap.created_at,
                offers=[],
                partial=True,
            )
        )
        await session.commit()
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": ret_id})
    (row,) = await _board_row(board_db, ret_id)
    # Six solutions, four planes once codeshares merge.
    assert row.partial is False and len(row.offers) == 4
    assert row.offers[0]["assumes"] == {"0": OUT_PICK}
    assert [s.route for s in fake.calls[0]["slices"]] == ["UA837", None]


async def test_an_opened_leg_keeps_its_saved_pick_over_a_cheaper_twin(board_db, fake):
    # NH7070 is ANA's number on UA34, which Matrix prices lower. The opened
    # leg is searched open, but the plane stays on the board as the pick.
    trip_id, _, ret_id = await _multi_city_trip(board_db)
    from app.models.price_snapshot import PriceSnapshot
    from app.models.snapshot_ticket import SnapshotLegOffers
    from app.models.trip_leg import TripLeg
    from sqlalchemy import select

    async with board_db() as session:
        snap = (await session.execute(select(PriceSnapshot))).scalars().one()
        leg = await session.get(TripLeg, uuid.UUID(ret_id))
        leg.picked_key = "2027-05-18:NH7070"
        session.add(leg)
        session.add(
            SnapshotLegOffers(
                snapshot_id=snap.id,
                leg_id=uuid.UUID(ret_id),
                trip_id=snap.trip_id,
                created_at=snap.created_at,
                offers=[],
                partial=True,
            )
        )
        await session.commit()
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": ret_id})
    (row,) = await _board_row(board_db, ret_id)
    keys = [o["key"] for o in row.offers]
    assert "2027-05-18:NH7070" in keys and "2027-05-18:UA34" not in keys
    assert [s.route for s in fake.calls[0]["slices"]] == ["UA837", None]


async def test_load_leg_board_is_a_no_op_without_a_snapshot(board_db, fake):
    trip_id, out_id, _ = await _multi_city_trip(board_db, snapshot=False)
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id})
    assert await _board_row(board_db, out_id) == [] and fake.calls == []


async def test_load_leg_board_skips_a_retired_leg(board_db, fake):
    trip_id, _, ret_id = await _multi_city_trip(board_db, retired=True)
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": ret_id})
    assert fake.calls == []


async def test_load_leg_board_skips_a_leg_of_another_trip(board_db, fake):
    _, out_id, _ = await _multi_city_trip(board_db)
    await mp.load_leg_board_activity({"trip_id": str(uuid.uuid4()), "leg_id": out_id})
    assert fake.calls == []


async def test_a_loaded_board_carries_each_flights_times(board_db, fake):
    trip_id, out_id, _ = await _multi_city_trip(board_db)
    fake.details = {"unused": ()}
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id})
    (call,) = fake.detail_calls
    assert [s.route for s in call["slices"]] == [None, None]
    assert len(call["solutions"]) >= 1


async def test_load_leg_board_leaves_the_board_on_a_matrix_error(board_db, fake):
    fake.error = MatrixError("timeout")
    trip_id, out_id, _ = await _multi_city_trip(board_db)
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id})
    (row,) = await _board_row(board_db, out_id)
    assert row.partial is True and row.offers == [{"key": OUT_PICK, "price": "1476.59"}]


# ---------------------------------------------------------------------------
# load_trip_details for a multi-city trip
# ---------------------------------------------------------------------------


async def _set_flag(factory, enabled: bool) -> None:
    from app.core.feature_flags import FeatureFlags
    from app.models.feature_flag import FeatureFlag

    async with factory() as session:
        session.add(FeatureFlag(name=FeatureFlags.MULTI_CITY_TRIPS, description="", enabled=enabled))
        await session.commit()


async def test_flag_on_prices_a_multi_city_trip_on_the_ticket_path(worker_db):
    from worker.activities import price_check as pc

    trip_id, _, _ = await _multi_city_trip(worker_db)
    details = await pc.load_trip_details(trip_id)
    assert details["pricing_path"] == "legs" and details["track_flights"] is True
    [ticket] = details["tickets"]
    assert ticket["kind"] == "multi_city" and [leg["origin"] for leg in ticket["legs"]] == ["SFO", "KIX"]


async def test_flag_off_pauses_a_multi_city_trip(worker_db):
    from worker.activities import price_check as pc

    trip_id, _, _ = await _multi_city_trip(worker_db)
    await _set_flag(worker_db, False)
    details = await pc.load_trip_details(trip_id)
    assert details["pricing_path"] == "paused" and details["track_flights"] is False
    assert "tickets" not in details


async def _split_onto_one_way_tickets(factory, trip_id: str) -> None:
    from app.models.trip_leg import TripLeg, TripTicket
    from sqlalchemy import select

    async with factory() as session:
        legs = (await session.execute(select(TripLeg).where(TripLeg.trip_id == uuid.UUID(trip_id)))).scalars().all()
        tickets = (
            (await session.execute(select(TripTicket).where(TripTicket.trip_id == uuid.UUID(trip_id)))).scalars().all()
        )
        tickets[0].kind = "one_way"
        second = TripTicket(trip_id=uuid.UUID(trip_id), position=1, kind="one_way")
        session.add(second)
        await session.flush()
        sorted(legs, key=lambda leg: leg.position)[1].ticket_id = second.id
        await session.commit()


async def test_flag_off_pauses_multi_city_legs_split_onto_one_way_tickets(worker_db):
    from worker.activities import price_check as pc

    trip_id, _, _ = await _multi_city_trip(worker_db)
    await _split_onto_one_way_tickets(worker_db, trip_id)
    await _set_flag(worker_db, False)
    details = await pc.load_trip_details(trip_id)
    assert details["pricing_path"] == "paused" and details["track_flights"] is False


async def test_split_multi_city_legs_are_not_plain_on_the_ticket_path(worker_db):
    from worker.activities import price_check as pc

    trip_id, _, _ = await _multi_city_trip(worker_db)
    await _split_onto_one_way_tickets(worker_db, trip_id)
    details = await pc.load_trip_details(trip_id)
    assert details["pricing_path"] == "legs" and details["plain"] is False


def test_a_legs_search_key_names_what_its_list_was_searched_for():
    legs = sorted(_ticket()["legs"], key=lambda leg: leg["position"])
    key = mp._search_key("t-mc", legs, _trip(), 0)
    assert key == mp._search_key("t-mc", legs, _trip(), 0)
    assert key != mp._search_key("t-other", legs, _trip(), 0)
    assert key != mp._search_key("t-mc", legs[:1], _trip(), 0)
    assert key != mp._search_key("t-mc", legs, _trip(adults=1), 0)
    prefs = _trip()["flight_prefs"]
    assert key != mp._search_key("t-mc", legs, _trip(flight_prefs={**prefs, "cabin": "economy"}), 0)
    assert key != mp._search_key("t-mc", legs, _trip(flight_prefs={**prefs, "airlines": ["UA"]}), 0)
    assert key != mp._search_key("t-mc", legs, _trip(excluded_flight_keys=["f1:2027-05-04:UA1"]), 0)


async def test_every_option_on_a_board_carries_its_legs_search(fake):
    trip, ticket = _trip(), _ticket()
    r = await mp.price_multi_city_ticket_activity({"trip": trip, "ticket": ticket})
    legs = sorted(ticket["legs"], key=lambda leg: leg["position"])
    for index, board in enumerate(r["boards"]):
        assert {o["search"] for o in board["offers"]} == {mp._search_key("t-mc", legs, trip, index)}


async def test_the_price_check_and_an_opened_leg_stamp_the_same_search(board_db, fake, monkeypatch):
    from app.core.feature_flags import FeatureFlags

    async def flag_on(_session, flag):
        return flag == FeatureFlags.MULTI_CITY_TRIPS

    monkeypatch.setattr(pc, "is_feature_enabled", flag_on)
    fake.solutions = list(SOLS)
    trip_id, out_id, _ = await _multi_city_trip(board_db)
    trip = await pc.load_trip_details(trip_id)
    r = await mp.price_multi_city_ticket_activity({"trip": trip, "ticket": trip["tickets"][0]})
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id})
    (row,) = await _board_row(board_db, out_id)
    assert {o["search"] for o in row.offers} == {r["boards"][0]["offers"][0]["search"]}


# ---------------------------------------------------------------------------
# load_leg_board_one_way_activity: the leg's one-way fares, beside Matrix
# ---------------------------------------------------------------------------


def _one_way(flights, price, dep, arr):
    designators = flights.split(",")
    return {
        "key": f"2027-05-18:{flights}",
        "label": " + ".join(designators),
        "price": price,
        "price_kind": "one_way",
        "assumes": {},
        "departure_time": dep,
        "arrival_time": arr,
        "duration_minutes": 600,
        "stops": len(designators) - 1,
        "stop_airports": [],
        "carriers": sorted({d[:2] for d in designators}),
        "segments": [
            {"flight_number": d, "carrier_code": d[:2], "departure_airport": "KIX", "arrival_airport": "SFO"}
            for d in designators
        ],
    }


# A JAL flight Matrix does not list, and Google's copy of a flight Matrix prices.
JL = _one_way("JL2", "910", "2027-05-18T17:00", "2027-05-18T10:00")
UA34_ALONE = _one_way("UA34", "880", "2027-05-18T16:45", "2027-05-18T10:25")


class FakeOneWay:
    def __init__(self, options=None, error: Exception | None = None) -> None:
        self.options = [JL, UA34_ALONE] if options is None else options
        self.error = error
        self.calls: list[dict] = []
        self.billed_to: list = []

    async def __call__(self, trip, leg, provider):
        from app.core.spend import current_subject

        assert provider == "fast_flights"
        self.calls.append(leg)
        self.billed_to.append(current_subject())
        if self.error is not None:
            raise self.error
        return list(self.options), "fast_flights"


@pytest.fixture
def one_way(monkeypatch):
    fake_one_way = FakeOneWay()
    monkeypatch.setattr(mp, "one_way_options", fake_one_way)
    monkeypatch.setattr(mp, "_provider_setting", AsyncMock(return_value="fast_flights"))
    # The owner has the day's price check covered unless a test says otherwise.
    monkeypatch.setattr(mp.spend, "provider_calls_remaining", AsyncMock(return_value=None))
    return fake_one_way


async def _open_return(factory) -> tuple[str, str]:
    """A trip whose return board holds only the price check's pinned row."""
    from app.models.price_snapshot import PriceSnapshot
    from app.models.snapshot_ticket import SnapshotLegOffers
    from sqlalchemy import select

    trip_id, _, ret_id = await _multi_city_trip(factory)
    async with factory() as session:
        snap = (await session.execute(select(PriceSnapshot))).scalars().one()
        session.add(
            SnapshotLegOffers(
                snapshot_id=snap.id,
                leg_id=uuid.UUID(ret_id),
                trip_id=snap.trip_id,
                created_at=snap.created_at,
                offers=[],
                partial=True,
            )
        )
        await session.commit()
    return trip_id, ret_id


async def test_one_way_fares_fill_the_board_while_it_waits_for_matrix(board_db, fake, one_way):
    trip_id, ret_id = await _open_return(board_db)
    await mp.load_leg_board_one_way_activity({"trip_id": trip_id, "leg_id": ret_id})
    (row,) = await _board_row(board_db, ret_id)
    assert row.partial is True and fake.calls == []
    assert [(o["key"], o["price_kind"]) for o in row.offers] == [
        (UA34_ALONE["key"], "one_way"),
        (JL["key"], "one_way"),
    ]
    # Like the Matrix rows they join: the other leg's pick, and this load's search.
    assert {tuple(o["assumes"].items()) for o in row.offers} == {(("0", OUT_PICK),)}
    assert len({o["search"] for o in row.offers}) == 1
    # Stamped with when they were searched, so a repricing keeps them for a while.
    stamps = {datetime.fromisoformat(o["searched_at"]) for o in row.offers}
    assert len(stamps) == 1 and (datetime.now(UTC) - stamps.pop()).total_seconds() < 60
    (leg,) = one_way.calls
    assert (leg["origin"], leg["destination"], leg["depart_date"]) == ("KIX", "SFO", "2027-05-18")


async def test_the_one_way_search_is_billed_to_the_trip_owner(board_db, fake, one_way):
    trip_id, ret_id = await _open_return(board_db)
    await mp.load_leg_board_one_way_activity({"trip_id": trip_id, "leg_id": ret_id})
    trip = await pc.load_trip_details(trip_id)
    assert one_way.billed_to == [await mp._owner_subject(trip)]


@pytest.mark.parametrize("one_way_first", [True, False])
async def test_matrix_and_one_way_rows_merge_whichever_lands_first(board_db, fake, one_way, one_way_first):
    trip_id, ret_id = await _open_return(board_db)
    payload = {"trip_id": trip_id, "leg_id": ret_id}
    steps = [mp.load_leg_board_one_way_activity, mp.load_leg_board_activity]
    for step in steps if one_way_first else reversed(steps):
        await step(payload)
    (row,) = await _board_row(board_db, ret_id)
    kinds = [o["price_kind"] for o in row.offers]
    keys = [o["key"] for o in row.offers]
    assert row.partial is False
    # Matrix's four planes at their one-ticket totals, then the JAL flight alone.
    assert kinds == ["total"] * 4 + ["one_way"] and keys[-1] == JL["key"]
    # UA34 is on one ticket, so Google's one-way copy of it is not listed.
    assert "2027-05-18:UA34" not in keys or kinds[keys.index("2027-05-18:UA34")] == "total"
    assert keys.count(UA34_ALONE["key"]) <= 1


async def test_removed_flights_stay_off_the_one_way_rows(board_db, fake, one_way):
    from app.models.trip_excluded_offer import TripExcludedOffer

    trip_id, ret_id = await _open_return(board_db)
    async with board_db() as session:
        session.add(
            TripExcludedOffer(trip_id=uuid.UUID(trip_id), kind="flight", offer_key=f"f1:{JL['key']}", label="JL2")
        )
        await session.commit()
    await mp.load_leg_board_one_way_activity({"trip_id": trip_id, "leg_id": ret_id})
    (row,) = await _board_row(board_db, ret_id)
    assert [o["key"] for o in row.offers] == [UA34_ALONE["key"]]


async def test_a_failed_one_way_search_leaves_the_board(board_db, fake, one_way, caplog):
    from app.clients.fast_flights import FastFlightsTransientError

    one_way.error = FastFlightsTransientError("blocked")
    trip_id, ret_id = await _open_return(board_db)
    await mp.load_leg_board_one_way_activity({"trip_id": trip_id, "leg_id": ret_id})
    (row,) = await _board_row(board_db, ret_id)
    assert row.partial is True and row.offers == []
    assert any(r.__dict__.get("event") == "activity.load_leg_board.one_way_failed" for r in caplog.records)


async def _return_board(factory, leg_id: str) -> list[dict]:
    from app.models.snapshot_ticket import SnapshotLegOffers
    from sqlalchemy import select

    async with factory() as session:
        query = select(SnapshotLegOffers).where(SnapshotLegOffers.leg_id == uuid.UUID(leg_id))
        row = (await session.execute(query)).scalars().one()
        return list(row.offers)


async def test_an_owner_out_of_budget_skips_the_one_way_search(board_db, fake, one_way, caplog):
    # A budget stop here is not the board load's failure: the Matrix search still runs.
    one_way.error = DailyLimitReached("price_checks", 3600)
    trip_id, ret_id = await _open_return(board_db)
    before = await _return_board(board_db, ret_id)
    with caplog.at_level(logging.INFO):
        await mp.load_leg_board_one_way_activity({"trip_id": trip_id, "leg_id": ret_id})
    assert await _return_board(board_db, ret_id) == before
    assert any(r.__dict__.get("event") == "activity.load_leg_board.one_way_skipped" for r in caplog.records)


async def test_the_one_way_search_leaves_the_owner_their_daily_price_check(board_db, fake, one_way, monkeypatch):
    from app.core import spend

    monkeypatch.setattr(mp.spend, "provider_calls_remaining", AsyncMock(return_value=spend.PRICE_CHECK_CALLS - 1))
    trip_id, ret_id = await _open_return(board_db)
    await mp.load_leg_board_one_way_activity({"trip_id": trip_id, "leg_id": ret_id})
    assert one_way.calls == []


async def test_the_one_way_search_skips_a_leg_with_no_board_to_fill(board_db, fake, one_way):
    trip_id, _, ret_id = await _multi_city_trip(board_db, retired=True)
    await mp.load_leg_board_one_way_activity({"trip_id": trip_id, "leg_id": ret_id})
    assert one_way.calls == []


async def test_mock_mode_lists_one_way_fares_without_the_network(board_db, fake, one_way, monkeypatch):
    monkeypatch.setattr(mp.settings, "mock_skiplagged_api", True)
    trip_id, ret_id = await _open_return(board_db)
    await mp.load_leg_board_one_way_activity({"trip_id": trip_id, "leg_id": ret_id})
    (row,) = await _board_row(board_db, ret_id)
    assert one_way.calls == [] and row.offers and {o["price_kind"] for o in row.offers} == {"one_way"}


async def _newest_snapshot(factory) -> str:
    from app.models.price_snapshot import PriceSnapshot
    from sqlalchemy import select

    async with factory() as session:
        return str((await session.execute(select(PriceSnapshot.id))).scalars().one())


async def _pick(factory, leg_id: str, key: str) -> None:
    from app.models.trip_leg import TripLeg

    async with factory() as session:
        leg = await session.get(TripLeg, uuid.UUID(leg_id))
        leg.picked_key = key
        await session.commit()


async def test_a_board_complete_for_the_current_picks_is_not_searched_again(board_db, fake):
    trip_id, out_id, ret_id = await _multi_city_trip(board_db)
    load = {"trip_id": trip_id, "leg_id": out_id}
    await mp.load_leg_board_activity(load)
    await mp.load_leg_board_activity(load)
    assert len(fake.calls) == 1
    # Another leg's new pick makes the list out of date, so it is searched again.
    await _pick(board_db, ret_id, "2027-05-18:UA34")
    await mp.load_leg_board_activity(load)
    assert len(fake.calls) == 2 and fake.calls[1]["slices"][1].route == "UA34"


async def test_rows_for_picks_that_changed_during_the_search_are_dropped(board_db, fake, monkeypatch, caplog):
    trip_id, out_id, ret_id = await _multi_city_trip(board_db)
    search = fake.search

    async def picked_meanwhile(*args, **kwargs):
        await _pick(board_db, ret_id, "2027-05-18:UA34")
        return await search(*args, **kwargs)

    monkeypatch.setattr(fake, "search", picked_meanwhile)
    with caplog.at_level(logging.INFO):
        await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id})
    (row,) = await _board_row(board_db, out_id)
    assert row.partial is True and row.offers == [{"key": OUT_PICK, "price": "1476.59"}]
    assert "activity.load_leg_board.picks_changed" in [getattr(r, "event", None) for r in caplog.records]


async def test_a_load_ahead_of_an_older_snapshot_does_nothing(board_db, fake):
    trip_id, out_id, _ = await _multi_city_trip(board_db)
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id, "ahead_of": str(uuid.uuid4())})
    assert fake.calls == []


@pytest.mark.parametrize(("spare", "searches"), [(-1, 0), (0, 1)])
async def test_a_load_ahead_leaves_the_owner_their_daily_price_check(board_db, fake, monkeypatch, spare, searches):
    from app.core import spend

    remaining = AsyncMock(return_value=spend.PRICE_CHECK_CALLS + spare)
    monkeypatch.setattr(mp.spend, "provider_calls_remaining", remaining)
    trip_id, out_id, _ = await _multi_city_trip(board_db)
    snapshot_id = await _newest_snapshot(board_db)
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id, "ahead_of": snapshot_id})
    (row,) = await _board_row(board_db, out_id)
    assert len(fake.calls) == searches and row.partial is (searches == 0)


async def test_a_load_ahead_stops_when_the_meter_is_unreadable(board_db, fake, monkeypatch):
    from app.core.errors import MeterUnavailable

    monkeypatch.setattr(mp.spend, "provider_calls_remaining", AsyncMock(side_effect=MeterUnavailable("down")))
    trip_id, out_id, _ = await _multi_city_trip(board_db)
    snapshot_id = await _newest_snapshot(board_db)
    with pytest.raises(ApplicationError):
        await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id, "ahead_of": snapshot_id})
    assert fake.calls == []


async def test_a_pinned_ticket_saves_the_pairs_with_its_pick(fake):
    r = await mp.price_multi_city_ticket_activity({"trip": _trip(), "ticket": _ticket()})
    assert r["fares"][f"{OUT_PICK}|-"] == "1476.59" and f"{OUT_PICK}|2027-05-18:UA34" in r["fares"]
    assert all(key.startswith(OUT_PICK) for key in r["fares"] if key != "search")


async def test_a_loaded_board_adds_its_fares_to_the_check(board_db, fake):
    from app.models.price_snapshot import PriceSnapshot
    from app.models.snapshot_ticket import SnapshotTicketFares
    from app.models.trip_leg import TripTicket
    from sqlalchemy import select

    trip_id, out_id, _ = await _multi_city_trip(board_db)
    async with board_db() as session:
        snap = (await session.execute(select(PriceSnapshot))).scalars().one()
        ticket = (await session.execute(select(TripTicket))).scalars().one()
        session.add(SnapshotTicketFares(snapshot_id=snap.id, ticket_id=ticket.id, trip_id=snap.trip_id, fares={}))
        await session.commit()
    await mp.load_leg_board_activity({"trip_id": trip_id, "leg_id": out_id})
    async with board_db() as session:
        row = (await session.execute(select(SnapshotTicketFares))).scalars().one()
    assert row.fares[""] == "1476.59" and f"{OUT_PICK}|2027-05-18:UA34" in row.fares
