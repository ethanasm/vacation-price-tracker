"""Fares for the flight combinations a price check did not reach."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from app.clients.fast_flights import FastFlightsTransientError
from app.clients.fast_flights_parser import ParsedPage
from app.core import spend
from app.core.errors import DailyLimitReached
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs
from app.services.ticket_fares import search_digest, ticket_search
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import select
from test_matrix_pricing import OUT_PICK, FakeMatrix, _multi_city_trip
from test_price_check_activities import _rows, _ticket_payload, _trip_with_legs
from test_ticket_pricing_activity import _itin
from worker.activities import fare_history as fh
from worker.activities import fare_store
from worker.activities import matrix_pricing as mp
from worker.activities import price_check as pc

SEARCH = ticket_search(search_digest(1, {}), "round_trip")
MULTI_CITY_SEARCH = search_digest(1, {})
OUTBOUNDS = [f"2027-05-04:UA{n}" for n in (1, 2, 3, 4)]


class FakeRedis:
    def __init__(self) -> None:
        self.keys: dict[str, object] = {}
        self.busy = 0
        self.error: Exception | None = None

    async def set(self, key, value, nx=False, ex=None, px=None):
        if self.error is not None:
            raise self.error
        if self.busy:
            self.busy -= 1
            return None
        if px is None and nx and key in self.keys:
            return None
        self.keys[key] = px or ex
        return True

    async def get(self, key):
        return self.keys.get(key)


class ReturnPages:
    """Google's return page, per outbound flight number; an exception is raised."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.subjects: list = []
        self.pages: dict[str, object] = {}

    async def fetch_return_page(self, origin, destination, depart, ret, selected, **kwargs):
        assert (origin, destination, depart, ret) == ("SFO", "NRT", "2027-05-04", "2027-05-18")
        number = selected[0].flight_number
        self.asked.append(number)
        self.subjects.append(spend.current_subject())
        default = ParsedPage(itineraries=[_itin("NRT", "SFO", "838", 18, 900), _itin("NRT", "SFO", "876", 18, 950)])
        page = self.pages.get(number, default)
        if isinstance(page, Exception):
            raise page
        return page


@pytest.fixture
def redis(monkeypatch):
    fake = FakeRedis()
    monkeypatch.setattr(fh, "redis_client", fake)
    return fake


@pytest.fixture
def google(monkeypatch, redis):
    fake = ReturnPages()
    monkeypatch.setattr(fh, "FastFlightsClient", lambda: fake)
    return fake


@pytest.fixture
def db(worker_db, monkeypatch):
    monkeypatch.setattr(fh, "AsyncSessionLocal", worker_db)
    monkeypatch.setattr(fare_store, "AsyncSessionLocal", worker_db)
    return worker_db


def _outbound(key: str) -> dict:
    number = key.split(":")[1]
    segment = {
        "carrier_code": number[:2],
        "flight_number": number,
        "departure_airport": "SFO",
        "arrival_airport": "NRT",
        "departure_time": "2027-05-04T11:00:00",
    }
    return {"key": key, "price": "900", "segments": [segment], "assumes": {}}


async def _checked_round_trip(db) -> tuple[dict, str]:
    """A round trip whose check just listed four outbounds; the sweep's payload and the outbound leg."""
    trip_id, ticket_id, leg_ids = await _trip_with_legs(db)
    payload = _ticket_payload(trip_id, ticket_id, leg_ids)
    result = payload["ticket_results"][0]
    result["boards"][0]["offers"] = [_outbound(key) for key in OUTBOUNDS]
    result["fares"] = {
        "search": SEARCH,
        "": "900",
        f"{OUTBOUNDS[0]}|-": "900",
        f"{OUTBOUNDS[0]}|2027-05-18:UA838": "900",
    }
    snapshot_id = await pc.save_snapshot_activity(payload)
    sweep = {"trip_id": trip_id, "snapshot_id": snapshot_id, "ticket_id": ticket_id, "kind": "round_trip"}
    return sweep, leg_ids[0]


async def _fares(db, sweep: dict) -> dict[str, str]:
    (row,) = await _rows(db, SnapshotTicketFares, snapshot_id=uuid.UUID(sweep["snapshot_id"]))
    return row.fares


async def test_the_sweep_prices_the_outbounds_the_check_did_not(db, google, redis):
    sweep, _ = await _checked_round_trip(db)
    await fh.price_more_returns_activity(sweep)
    assert google.asked == ["2", "3", "4"]
    fares = await _fares(db, sweep)
    assert fares[f"{OUTBOUNDS[1]}|2027-05-18:UA876"] == "950"
    assert fares[f"{OUTBOUNDS[3]}|-"] == "900" and fares[""] == "900"
    # Billed to the trip's owner, one call per slot.
    (trip,) = await _rows(db, Trip)
    assert {s.user_id for s in google.subjects} == {str(trip.user_id)}
    assert redis.keys[fh.SWEEP_SLOT_KEY] == fh.SWEEP_SPACING_MS

    # Asked again the same day, there is nothing left to price.
    await fh.price_more_returns_activity(sweep)
    assert google.asked == ["2", "3", "4"]


async def test_the_sweep_takes_the_cheapest_and_the_ones_picked_before(db, google, monkeypatch):
    monkeypatch.setattr(fh.settings, "pair_sweep_outbounds", 2)
    sweep, _ = await _checked_round_trip(db)
    ticket_id, trip_id = uuid.UUID(sweep["ticket_id"]), uuid.UUID(sweep["trip_id"])
    async with db() as session:
        old = PriceSnapshot(trip_id=trip_id, created_at=datetime.now(UTC) - timedelta(days=3))
        session.add(old)
        await session.flush()
        session.add(
            SnapshotTicketPrice(
                snapshot_id=old.id,
                ticket_id=ticket_id,
                trip_id=trip_id,
                created_at=old.created_at,
                basis="picked",
                picks_key=f"{OUTBOUNDS[3]}|-",
                status="ok",
            )
        )
        await session.commit()
    await fh.price_more_returns_activity(sweep)
    assert google.asked == ["4", "2"]


@pytest.mark.parametrize("off", ["setting", "mock", "one_way"])
async def test_the_sweep_asks_nothing_when_it_does_not_apply(db, google, monkeypatch, off):
    sweep, _ = await _checked_round_trip(db)
    if off == "setting":
        monkeypatch.setattr(fh.settings, "pair_sweep_outbounds", 0)
    elif off == "mock":
        monkeypatch.setattr(fh.settings, "mock_skiplagged_api", True)
    else:
        sweep["ticket_id"] = str(uuid.uuid4())
    await fh.price_more_returns_activity(sweep)
    assert google.asked == []


async def test_the_sweep_stops_after_two_empty_answers(db, google):
    sweep, _ = await _checked_round_trip(db)
    google.pages = {"2": FastFlightsTransientError("no page"), "3": ParsedPage()}
    await fh.price_more_returns_activity(sweep)
    assert google.asked == ["2", "3"]


async def test_one_empty_answer_does_not_stop_the_sweep(db, google):
    sweep, _ = await _checked_round_trip(db)
    google.pages = {"2": ParsedPage(), "4": ParsedPage()}
    await fh.price_more_returns_activity(sweep)
    assert google.asked == ["2", "3", "4"]
    assert f"{OUTBOUNDS[2]}|-" in await _fares(db, sweep)


async def test_the_sweep_leaves_calls_for_checks_and_new_picks(db, google, monkeypatch):
    sweep, _ = await _checked_round_trip(db)
    # One active trip: (1 + 3 spare checks) x 3 calls stay.
    left = iter([14, 13, 12])

    async def remaining(_subject):
        return next(left)

    monkeypatch.setattr(spend, "google_calls_remaining", remaining)
    await fh.price_more_returns_activity(sweep)
    assert google.asked == ["2", "3"]


async def test_the_reserve_grows_with_the_owners_active_trips(db):
    sweep, _ = await _checked_round_trip(db)
    assert await fh._google_reserve(sweep["trip_id"]) == 12
    async with db() as session:
        first = await session.get(Trip, uuid.UUID(sweep["trip_id"]))
        for tracked in (True, True, False):
            other = first.model_dump(exclude={"id", "track_flights", "name"})
            session.add(Trip(**other, name=str(uuid.uuid4()), track_flights=tracked))
        await session.commit()
    assert await fh._google_reserve(sweep["trip_id"]) == 18


async def test_a_spent_budget_mid_sweep_stops_it(db, google):
    sweep, _ = await _checked_round_trip(db)
    google.pages = {"3": DailyLimitReached("google_calls", 40)}
    await fh.price_more_returns_activity(sweep)
    assert google.asked == ["2", "3"] and f"{OUTBOUNDS[1]}|-" in await _fares(db, sweep)


async def test_the_sweep_does_not_run_without_redis(db, google, redis):
    sweep, _ = await _checked_round_trip(db)
    redis.error = RedisConnectionError("down")
    await fh.price_more_returns_activity(sweep)
    assert google.asked == []


async def test_a_busy_slot_is_waited_for(redis, monkeypatch):
    naps: list = []

    async def nap(seconds):
        naps.append(seconds)

    monkeypatch.setattr(fh.asyncio, "sleep", nap)
    redis.busy = 2
    await fh._wait_for_slot()
    assert naps == [1, 1]


async def test_an_outbound_without_flight_numbers_is_not_asked_for(google):
    legs = [{"origin": "SFO"}, {"origin": "NRT"}]
    option = {"key": "k", "segments": [{"carrier_code": "UA", "flight_number": None}]}
    assert await fh._returns_for(google, {}, legs, option) == []
    assert google.asked == []


# ---------------------------------------------------------------------------
# A two-flight multi-city ticket, searched with both flights open
# ---------------------------------------------------------------------------


@pytest.fixture
def matrix(monkeypatch):
    fake = FakeMatrix()
    monkeypatch.setattr(mp, "_matrix_client", lambda: fake)
    return fake


async def _checked_multi_city(db) -> dict:
    trip_id, _, _ = await _multi_city_trip(db)
    async with db() as session:
        snapshot = (await _rows(db, PriceSnapshot))[0]
        from app.models.trip_leg import TripTicket

        (ticket,) = await _rows(db, TripTicket)
        session.add(
            SnapshotTicketFares(
                snapshot_id=snapshot.id,
                ticket_id=ticket.id,
                trip_id=snapshot.trip_id,
                fares={"search": MULTI_CITY_SEARCH, f"{OUT_PICK}|-": "1"},
            )
        )
        await session.commit()
    return {"trip_id": trip_id, "snapshot_id": str(snapshot.id), "ticket_id": str(ticket.id), "kind": "multi_city"}


async def test_an_open_search_saves_every_pair_once_a_day(db, matrix, redis):
    sweep = await _checked_multi_city(db)
    await fh.price_open_ticket_activity(sweep)
    (call,) = matrix.calls
    assert [s.route for s in call["slices"]] == [None, None]
    fares = await _fares(db, sweep)
    assert fares[""] == "1476.59" and f"{OUT_PICK}|2027-05-18:UA34" in fares
    # The check's own lower fare stays.
    assert fares[f"{OUT_PICK}|-"] == "1"
    await fh.price_open_ticket_activity(sweep)
    assert len(matrix.calls) == 1


async def test_a_failed_open_search_leaves_the_checks_fares(db, matrix, redis):
    sweep = await _checked_multi_city(db)
    matrix.error = RuntimeError("down")
    await fh.price_open_ticket_activity(sweep)
    assert await _fares(db, sweep) == {"search": MULTI_CITY_SEARCH, f"{OUT_PICK}|-": "1"}
    # A failed search does not use up the day.
    matrix.error = None
    await fh.price_open_ticket_activity(sweep)
    assert "" in await _fares(db, sweep)


async def test_no_open_search_when_the_owner_is_low_on_calls(db, matrix, redis, monkeypatch):
    sweep = await _checked_multi_city(db)

    async def remaining(_subject):
        return spend.PRICE_CHECK_CALLS

    monkeypatch.setattr(spend, "provider_calls_remaining", remaining)
    await fh.price_open_ticket_activity(sweep)
    monkeypatch.setattr(fh.settings, "mock_skiplagged_api", True)
    await fh.price_open_ticket_activity(sweep)
    assert matrix.calls == []


async def test_fares_are_not_saved_without_a_row_to_add_to(db):
    sweep, _ = await _checked_round_trip(db)
    snapshot_id, ticket_id = uuid.UUID(sweep["snapshot_id"]), uuid.UUID(sweep["ticket_id"])
    before = await _fares(db, sweep)
    await fare_store.save_fares(snapshot_id, ticket_id, {}, SEARCH)
    await fare_store.save_fares(uuid.uuid4(), ticket_id, {"": "1"}, SEARCH)
    await fare_store.save_fares(snapshot_id, ticket_id, {"": "1"}, "another search")
    assert await _fares(db, sweep) == before


async def test_a_check_saves_a_fares_row_even_when_a_ticket_failed(db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(db)
    snapshot_id = await pc.save_snapshot_activity(
        _ticket_payload(trip_id, ticket_id, leg_ids, price=None, status="failed")
    )
    (row,) = await _rows(db, SnapshotTicketFares, snapshot_id=uuid.UUID(snapshot_id))
    assert row.fares == {} and await _rows(db, SnapshotLegOffers) == []


# ---------------------------------------------------------------------------
# FareSweepWorkflow and the price check that starts it
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["round_trip", "multi_city"])
async def test_the_workflow_runs_the_sweep_for_the_ticket_kind(monkeypatch, kind):
    import worker.workflows.fare_sweep as module
    from worker.queues import AHEAD_PRIORITY, MATRIX_TASK_QUEUE

    ran: list = []

    async def fake(activity, payload, **kwargs):
        ran.append((activity, payload, kwargs))

    monkeypatch.setattr(module.workflow, "execute_activity", fake)
    payload = {"trip_id": "t", "snapshot_id": "s", "ticket_id": "k", "kind": kind}
    await module.FareSweepWorkflow().run(payload)
    ((activity, sent, kwargs),) = ran
    assert sent == payload
    if kind == "round_trip":
        assert activity is fh.price_more_returns_activity and "task_queue" not in kwargs
    else:
        assert activity is fh.price_open_ticket_activity and kwargs["task_queue"] == MATRIX_TASK_QUEUE
        assert kwargs["priority"].priority_key == AHEAD_PRIORITY


async def test_a_failed_sweep_does_not_fail_its_workflow(monkeypatch):
    import logging

    import worker.workflows.fare_sweep as module
    from temporalio.exceptions import ActivityError

    async def fail(*_args, **_kwargs):
        raise ActivityError(
            "x",
            scheduled_event_id=1,
            started_event_id=1,
            identity="w",
            activity_type="a",
            activity_id="1",
            retry_state=None,
        )

    monkeypatch.setattr(module.workflow, "execute_activity", fail)
    monkeypatch.setattr(module.workflow, "logger", logging.getLogger("fare-sweep-test"))
    await module.FareSweepWorkflow().run({"trip_id": "t", "snapshot_id": "s", "ticket_id": "k", "kind": "round_trip"})


async def test_fares_found_hours_after_a_check_are_not_its_fares(db):
    sweep, _ = await _checked_round_trip(db)
    async with db() as session:
        for row in (await session.execute(select(SnapshotTicketFares))).scalars().all():
            row.created_at = datetime.now(UTC) - timedelta(hours=7)
        await session.commit()
    before = await _fares(db, sweep)
    await fare_store.save_fares(uuid.UUID(sweep["snapshot_id"]), uuid.UUID(sweep["ticket_id"]), {"": "1"}, SEARCH)
    assert await _fares(db, sweep) == before


@pytest.mark.parametrize("edit", [{"adults": 2}, {"airlines": ["UA"]}])
async def test_an_edited_trip_is_not_swept_onto_its_old_check(db, google, edit):
    sweep, _ = await _checked_round_trip(db)
    trip_id = uuid.UUID(sweep["trip_id"])
    async with db() as session:
        if "adults" in edit:
            (await session.get(Trip, trip_id)).adults = edit["adults"]
        else:
            session.add(TripFlightPrefs(trip_id=trip_id, **edit))
        await session.commit()
    await fh.price_more_returns_activity(sweep)
    assert google.asked == []


async def test_a_return_the_airline_preference_skips_still_counts_as_asked(db, google):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(db)
    async with db() as session:
        session.add(TripFlightPrefs(trip_id=uuid.UUID(trip_id), airlines=["UA"]))
        await session.commit()
    payload = _ticket_payload(trip_id, ticket_id, leg_ids)
    payload["ticket_results"][0]["boards"][0]["offers"] = [_outbound(OUTBOUNDS[0])]
    payload["ticket_results"][0]["fares"] = {
        "search": ticket_search(search_digest(1, {"airlines": ["ua"]}), "round_trip")
    }
    snapshot_id = await pc.save_snapshot_activity(payload)
    sweep = {"trip_id": trip_id, "snapshot_id": snapshot_id, "ticket_id": ticket_id, "kind": "round_trip"}
    google.pages = {"1": ParsedPage(itineraries=[_itin("NRT", "SFO", "8", 18, 900, "NH")])}
    await fh.price_more_returns_activity(sweep)
    fares = await _fares(db, sweep)
    assert fares[f"{OUTBOUNDS[0]}|2027-05-18:NH8"] == "900" and f"{OUTBOUNDS[0]}|-" not in fares
    await fh.price_more_returns_activity(sweep)
    assert google.asked == ["1"]


async def test_the_budget_is_read_after_the_wait_for_a_slot(db, google, monkeypatch):
    sweep, _ = await _checked_round_trip(db)
    order: list[str] = []

    async def slot():
        order.append("slot")

    async def may_call(*_args):
        order.append("budget")
        return False

    monkeypatch.setattr(fh, "_wait_for_slot", slot)
    monkeypatch.setattr(fh, "_may_call", may_call)
    await fh.price_more_returns_activity(sweep)
    assert order == ["slot", "budget"] and google.asked == []


async def test_a_sweep_past_midnight_still_reads_its_own_check(db, google, monkeypatch):
    sweep, _ = await _checked_round_trip(db)
    monkeypatch.setattr(fh, "_midnight", lambda: datetime.now(UTC) + timedelta(hours=1))
    await fh.price_more_returns_activity(sweep)
    assert google.asked == ["2", "3", "4"]
