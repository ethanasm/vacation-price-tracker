"""Price checks through SearchApi: tickets, hotels, insights, the sweep and later retries."""

from __future__ import annotations

import itertools
import logging
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import pytest
from app.clients.searchapi import (
    FlightList,
    Itinerary,
    SearchApiRateLimitError,
    SearchApiTransientError,
    Segment,
    SellerFare,
    SellerList,
)
from app.core import spend
from app.core.config import settings
from app.core.errors import GlobalBudgetExceeded
from app.core.plans import STANDARD
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_compared_flights import TripComparedFlights
from app.models.trip_leg import TripLeg, TripTicket
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.schemas.hotel_search import HotelRoom, HotelSearchHotel, HotelSearchResult
from app.services import check_plan, checks_due
from app.services.ticket_fares import search_digest, ticket_search
from temporalio.client import WorkflowHistory
from temporalio.exceptions import ApplicationError, CancelledError
from temporalio.worker import Replayer
from temporalio.worker.workflow_sandbox import SandboxedWorkflowRunner, SandboxRestrictions
from test_fare_history import FakeRedis
from test_price_check_activities import _rows, _ticket_payload, _trip_with_legs
from test_ticket_pricing_activity import _round_trip, _trip
from worker.activities import fare_history as fh
from worker.activities import fare_store, search_plan
from worker.activities import price_check as pc
from worker.activities import ticket_pricing as tp
from worker.activities import trips as trips_activity


def _united(token: str) -> tuple[Segment, ...]:
    return tuple(Segment("UA", flight, "United", None, None, None, None, 600) for flight in token.split("/"))


OUT, OUT_2, BACK = "2027-05-04:UA1", "2027-05-04:UA2", "2027-05-18:UA8"
SEARCH = ticket_search(search_digest(1, {}))


def _hotel(name: str, total: str, **extra) -> HotelSearchHotel:
    return HotelSearchHotel(id=name, name=name, price_currency="USD", price_per_night=Decimal(total) / 14, price_total=Decimal(total), **extra)


class FakeSearchApi:
    """Two outbounds and one return; the airline's fare with a seat is $50 over the listed price."""

    def __init__(self) -> None:
        self.error: Exception | None = None
        self.fares: tuple[SellerFare, ...] | None = None
        self.queries: list = []
        self.subjects: list = []
        self.hotels = HotelSearchResult(
            hotels=[_hotel("Park", "1400"), _hotel("Hill", "1540")],
            city="Tokyo",
            checkin="2027-05-04",
            checkout="2027-05-18",
            total_results=2,
        )
        self.rooms: dict[str, object] = {}
        self.room_calls: list[str] = []
        self.hotel_calls: list[dict] = []

    async def _asked(self, query) -> None:
        self.queries.append(query)
        self.subjects.append(spend.current_subject())
        if self.error is not None:
            raise self.error

    async def list_flights(self, query, token=None):
        await self._asked(query)
        rows = [("UA8", 1, 900 if token == "UA1" else 960)] if token else [("UA1", 0, 900), ("UA2", 0, 960)]
        found = []
        for flight, index, price in rows:
            leg = query.slices[index]
            at = f"{leg.depart_date}T11:00:00"
            segment = Segment("UA", flight, "United", leg.origin, leg.destination, at, at, 600)
            found.append(Itinerary((segment,), Decimal(price), 600, f"{token}/{flight}" if token else flight))
        return FlightList(tuple(found))

    async def list_sellers(self, query, token):
        await self._asked(query)
        if self.fares is not None:
            return SellerList(_united(token), self.fares)
        price = Decimal(950 if token.startswith("UA1") else 1010)
        return SellerList(_united(token), (SellerFare("United", price, "Economy", ("Free seat selection",)),))

    async def fetch_insights(self, query):
        await self._asked(query)
        return {"lowest_price": 900, "price_level": "low", "typical_price_range": {"low_price": 950, "high_price": 1500}}

    async def search_hotels(self, **kwargs):
        self.hotel_calls.append(kwargs)
        if self.error is not None:
            raise self.error
        return self.hotels

    async def list_rooms(self, *, hotel_id, **_kwargs):
        self.room_calls.append(hotel_id)
        rooms = self.rooms.get(hotel_id, [])
        if isinstance(rooms, Exception):
            raise rooms
        return rooms


@pytest.fixture
def api(monkeypatch):
    fake = FakeSearchApi()
    for module in (pc, tp, fh):
        monkeypatch.setattr(module, "SearchApiClient", lambda: fake)
    monkeypatch.setattr(tp, "redis_client", FakeRedis())
    return fake


async def test_a_ticket_is_priced_at_the_airlines_fare_with_a_seat(api):
    result = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (result["status"], result["price"], result["provider"]) == ("ok", "950.00", "searchapi")
    assert result["fare"]["seller"] == "United" and result["fare"]["seat"] == "free"
    assert [len(board["offers"]) for board in result["boards"]] == [2, 1]
    assert result["fares"]["search"] == SEARCH and result["fares"][f"{OUT}|{BACK}"] == "950"
    assert result.get("two_tickets") is None
    assert {q.exclude_basic for q in api.queries} == {True}


async def test_a_trip_that_counts_basic_fares_asks_for_them(api):
    trip = _trip()
    trip["flight_prefs"]["include_basic_fares"] = True
    api.fares = (SellerFare("United", Decimal(880), "Basic Economy", ("Seat selection for a fee",)),)
    result = await tp.price_ticket_activity({"trip": trip, "ticket": _round_trip()})
    assert result["price"] == "880.00" and result["fare"]["basic"] is True
    assert {q.exclude_basic for q in api.queries} == {False}


async def test_a_ticket_with_only_left_out_fares_saves_what_they_cost(api):
    api.fares = (SellerFare("Agency", Decimal(870)),)
    result = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (result["status"], result["price"]) == ("no_fare", None)
    assert result["fare"]["seller"] == "Agency" and result["fare"]["left_out_price"] == "870.00"


async def test_a_cheaper_fare_the_settings_leave_out_is_saved_beside_the_price(api):
    base = SellerFare("United", Decimal(870), "Base First", ("Seat selection for a fee",))
    api.fares = (base, SellerFare("United", Decimal(950), "First", ("Free seat selection",)))
    result = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (result["price"], result["fare"]["name"], result["fare"]["left_out_price"]) == ("950.00", "First", "870.00")
    assert (result["fare"]["left_out"]["name"], result["fare"]["left_out"]["seat"]) == ("Base First", "fee")


async def test_a_searchapi_outage_fails_the_ticket(api):
    api.error = SearchApiTransientError("down")
    result = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (result["status"], result["price"], result["boards"]) == ("failed", None, [])
    api.error = GlobalBudgetExceeded("spent")
    with pytest.raises(ApplicationError):
        await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})


async def test_a_new_pick_asks_only_who_sells_it_and_a_refresh_asks_everything(worker_db, api, monkeypatch):
    monkeypatch.setattr(tp, "AsyncSessionLocal", worker_db)
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    ticket = {**_round_trip(OUT, BACK), "ticket_id": ticket_id}

    async def check(out: str) -> dict:
        ticket["legs"][1]["picked_key"] = out
        api.queries.clear()
        result = await tp.price_ticket_activity({"trip": _trip(), "ticket": ticket})
        payload = _ticket_payload(trip_id, ticket_id, leg_ids)
        payload["ticket_results"][0] |= {"picks_key": result["picks_key"], "fares": result["fares"]}
        payload["flight_basis_key"] = out
        await pc.save_snapshot_activity(payload)
        return result

    assert (await check(OUT))["price"] == "950.00" and len(api.queries) == 3
    # Another first flight: its return list is new, the first list is not.
    assert (await check(OUT_2))["price"] == "1010.00" and len(api.queries) == 2
    # Back again: both lists are known, the price is still asked now.
    assert (await check(OUT))["price"] == "950.00" and len(api.queries) == 1
    # The same picks: a refresh or the daily check.
    assert (await check(OUT))["price"] == "950.00" and len(api.queries) == 3


async def test_an_unreadable_last_check_asks_for_everything(monkeypatch):
    def down():
        raise OSError("down")

    monkeypatch.setattr(tp, "AsyncSessionLocal", down)
    assert await tp._only_picks_changed(_trip(), str(uuid.uuid4()), "a|b") is False


# --- hotels ------------------------------------------------------------------

HOTEL_PREFS = {
    "rooms": 1,
    "adults_per_room": 2,
    "city": "Tokyo",
    "room_selection_mode": "cheapest",
    "preferred_room_types": [],
    "preferred_views": [],
    "min_star_rating": 4,
}


def _hotel_trip(**prefs) -> dict:
    return _trip(track_hotels=True, owner_exempt=True, hotel_prefs={**HOTEL_PREFS, **prefs})


async def test_hotels_are_priced_for_the_whole_stay(api):
    found = await pc.fetch_hotels_activity(_hotel_trip())
    assert [(o["name"], o["price"], o["provider"]) for o in found["offers"]] == [
        ("Park", "1400", "searchapi"),
        ("Hill", "1540", "searchapi"),
    ]
    assert found["raw"]["provider"] == "searchapi" and found["raw"]["check_in"] == "2027-05-04"
    [call] = api.hotel_calls
    assert (call["city"], call["adults"], call["min_stars"], api.room_calls) == ("Tokyo", 2, 4, [])


async def test_two_rooms_are_one_rooms_price_doubled_and_say_so(api):
    found = await pc.fetch_hotels_activity(_hotel_trip(rooms=2))
    assert found["offers"][0]["price"] == "2800"
    assert found["offers"][0]["description"] == "2 rooms at $1,400 each"


def _room(title: str, total: str) -> HotelRoom:
    return HotelRoom(
        title=title,
        occupancy_limit=2,
        price_per_night=Decimal(total) / 14,
        price_total=Decimal(total),
        taxes_and_fees=Decimal(0),
        currency="USD",
        refundable=False,
        free_cancellation=False,
    )


async def test_a_room_preference_prices_that_room(api):
    api.rooms = {
        "Park": [_room("Standard King", "1400"), _room("Ocean View Suite", "2100")],
        "Hill": SearchApiTransientError("down"),
    }
    found = await pc.fetch_hotels_activity(_hotel_trip(preferred_room_types=["suite"], preferred_views=["ocean"]))
    assert api.room_calls == ["Park", "Hill"]
    assert [o["price"] for o in found["offers"]] == ["2100", "1540"]
    api.rooms = {"Park": GlobalBudgetExceeded("spent")}
    with pytest.raises(ApplicationError):
        await pc.fetch_hotels_activity(_hotel_trip(preferred_room_types=["suite"]))


async def test_a_failed_hotel_search_is_raised_for_a_retry_and_a_spent_budget_is_not(api):
    api.error = SearchApiRateLimitError("slow down")
    with pytest.raises(SearchApiRateLimitError):
        await pc.fetch_hotels_activity(_hotel_trip())
    api.error = GlobalBudgetExceeded("spent")
    with pytest.raises(ApplicationError):
        await pc.fetch_hotels_activity(_hotel_trip())


# --- insights, admission, the loaded trip --------------------------------------


async def test_route_insights_come_through_searchapi(api):
    payload = await pc._searchapi_insights(_trip())
    assert payload["price_level"] == "low" and payload["typical_high"] == 1500 and payload["history"] == []
    assert api.queries[0].kind == "round_trip"
    await pc._searchapi_insights(_trip(is_round_trip=False, return_date=None))
    assert api.queries[1].kind == "one_way"
    api.error = SearchApiTransientError("down")
    assert await pc._searchapi_insights(_trip()) is None


async def test_the_loaded_trip_names_its_fare_settings(worker_db):
    trip_id, _, _ = await _trip_with_legs(worker_db)
    async with worker_db() as session:
        session.add(TripFlightPrefs(trip_id=uuid.UUID(trip_id), include_basic_fares=True))
        await session.commit()
    trip = await pc.load_trip_details(trip_id)
    assert trip["flight_prefs"]["include_basic_fares"] is True
    assert trip["flight_prefs"]["include_agency_fares"] is False


# --- the sweep -----------------------------------------------------------------


@pytest.fixture
async def checked(worker_db, monkeypatch, api):
    """A round trip checked through SearchApi, ready to sweep."""
    redis = FakeRedis()
    monkeypatch.setattr(fh, "redis_client", redis)
    monkeypatch.setattr(fh, "AsyncSessionLocal", worker_db)
    monkeypatch.setattr(fare_store, "AsyncSessionLocal", worker_db)

    async def remaining(_subject):
        return checked_left["left"]

    checked_left = {"left": 1000}
    monkeypatch.setattr(spend, "searches_remaining", remaining)
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    payload = _ticket_payload(trip_id, ticket_id, leg_ids)
    payload["ticket_results"][0]["fares"] = {"search": SEARCH, "": "950", f"{OUT}|{BACK}": "950"}
    snapshot_id = await pc.save_snapshot_activity(payload)
    sweep = {"trip_id": trip_id, "snapshot_id": snapshot_id, "ticket_id": ticket_id}
    return sweep, checked_left, redis


async def _fares(db) -> dict[str, str]:
    [row] = await _rows(db, SnapshotTicketFares)
    return row.fares


async def test_the_sweep_saves_the_other_combinations_once_a_day(worker_db, api, checked):
    sweep, _, _ = checked
    await fh.price_more_combinations_activity(sweep)
    fares = await _fares(worker_db)
    assert fares[f"{OUT_2}|{BACK}"] == "1010" and fares[f"{OUT}|{BACK}"] == "950"
    [trip] = await _rows(worker_db, Trip)
    assert {s.user_id for s in api.subjects} == {str(trip.user_id)}
    asked = len(api.queries)
    await fh.price_more_combinations_activity(sweep)
    assert len(api.queries) == asked


async def test_the_sweep_looks_up_the_flights_on_the_chart_first(worker_db, api, checked, monkeypatch):
    sweep, _, _ = checked
    seen = []
    real = fh.Sweep
    monkeypatch.setattr(fh, "Sweep", lambda **fields: seen.append(fields["compared"]) or real(**fields))
    [out, back] = [leg["leg_id"] for leg in (await _ticket(sweep))["legs"]]
    for slot, legs in enumerate(([(out, OUT_2), (back, BACK)], [(str(uuid.uuid4()), OUT), (back, BACK)])):
        async with worker_db() as session:
            flights = [{"leg_id": leg, "key": key} for leg, key in legs]
            session.add(TripComparedFlights(trip_id=uuid.UUID(sweep["trip_id"]), slot=slot, flights=flights))
            await session.commit()
    await fh.price_more_combinations_activity(sweep)
    # The second is of a flight the trip no longer has.
    assert seen == [[(OUT_2, BACK)]]
    [row] = await _rows(worker_db, SnapshotTicketFares)
    assert row.flights[OUT_2]["label"] and row.flights[BACK]["departure_time"]


async def test_the_sweep_uses_what_the_check_just_asked(worker_db, api, checked, monkeypatch, caplog):
    sweep, _, redis = checked
    monkeypatch.setattr(tp, "redis_client", redis)
    await tp.price_ticket_activity({"trip": await pc.load_trip_details(sweep["trip_id"]), "ticket": await _ticket(sweep)})
    assert len(api.queries) == 3
    with caplog.at_level(logging.INFO, logger=fh.logger.name):
        await fh.price_more_combinations_activity(sweep)
    [record] = [r for r in caplog.records if getattr(r, "event", "") == "activity.price_more_combinations.done"]
    # Five answers, three of them the check's own.
    assert (record.searches, record.reused, record.priced, len(api.queries)) == (2, 3, 2, 5)


async def _ticket(sweep) -> dict:
    return next(t for t in (await pc.load_trip_details(sweep["trip_id"]))["tickets"])


async def test_the_sweep_leaves_a_reserve_and_reports_failures(worker_db, api, checked, caplog):
    sweep, budget, redis = checked
    budget["left"] = 10
    await fh.price_more_combinations_activity(sweep)
    assert api.queries == []
    await fh.price_more_combinations_activity({**sweep, "ticket_id": str(uuid.uuid4())})
    budget["left"], redis.keys = 1000, {}
    api.error = SearchApiTransientError("down")
    caplog.clear()
    with caplog.at_level(logging.INFO, logger=fh.logger.name):
        await fh.price_more_combinations_activity(sweep)
    [record] = [r for r in caplog.records if getattr(r, "event", "") == "activity.price_more_combinations.done"]
    assert record.priced == 0 and record.failed >= 1


def _need(*, exempt=True, tickets=1, searches=6) -> checks_due.TripNeed:
    return checks_due.TripNeed(uuid.uuid4(), exempt, tickets, searches)


async def test_exempt_tickets_share_what_checks_leave_before_the_others(worker_db, checked, monkeypatch):
    exempt, capped = spend.Subject("a", exempt=True), spend.Subject("b", exempt=False)
    trips: list = []

    async def tracked(_session):
        return trips

    monkeypatch.setattr(fh, "tracked_trips", tracked)
    monkeypatch.setattr(settings, "searchapi_daily_searches", 320)
    monkeypatch.setattr(settings, "searchapi_check_reserve", 100)

    async def shares():
        return await fh._searchapi_share(exempt), await fh._searchapi_share(capped)

    trips[:] = [_need(tickets=2)]
    assert await shares() == (fh.SEARCHAPI_SWEEP_MAX, STANDARD.extra_searches)
    # 198 searches: 60 each for two exempt tickets, and 78 over 13 others.
    trips[:] = [_need(tickets=2), *[_need(exempt=False) for _ in range(13)]]
    assert await shares() == (60, 6)
    # Checks need 270: 45 are left, all for the exempt ticket.
    trips[:] = [_need(searches=0), *[_need(exempt=False, searches=9) for _ in range(30)]]
    assert await shares() == (45, 0)
    trips[:] = [_need(searches=400)]
    assert await shares() == (0, 0)


async def test_a_sweep_waits_for_the_checks_still_to_run(worker_db, api, checked, monkeypatch):
    sweep, left, redis = checked
    due = {"searches": 200}

    async def searches_due(_session, _trips):
        return due["searches"]

    due["searches"] = 200 - fh.SWEEPS_AT_ONCE

    monkeypatch.setattr(fh, "searches_due", searches_due)
    monkeypatch.setattr(settings, "searchapi_check_reserve", 100)
    left["left"] = 200
    assert await fh.sweep_should_wait_activity(sweep) is True
    await fh.price_more_combinations_activity(sweep)
    # Refused before its first search, so the ticket can still be swept today.
    assert api.queries == [] and redis.keys == {}
    left["left"] = 201
    assert await fh.sweep_should_wait_activity(sweep) is False
    # Nothing due: a day with few searches left is not worth waiting for.
    due["searches"], left["left"] = 0, 50
    assert await fh.sweep_should_wait_activity(sweep) is False
    monkeypatch.setattr(settings, "mock_prices", True)
    assert await fh.sweep_should_wait_activity(sweep) is False


async def test_fares_go_to_the_newest_check_of_today(worker_db, api, checked):
    sweep, _, redis = checked
    [old] = await _rows(worker_db, SnapshotTicketFares)
    async with worker_db() as session:
        row = await session.get(SnapshotTicketFares, (old.snapshot_id, old.ticket_id))
        row.created_at = datetime.now(UTC) - timedelta(days=1)
        await session.commit()
    # Yesterday's check: today's searches and today's turn are not spent on it.
    await fh.price_more_combinations_activity(sweep)
    assert api.queries == [] and redis.keys == {}

    async def saved(search: str) -> uuid.UUID:
        snapshot = PriceSnapshot(trip_id=uuid.UUID(sweep["trip_id"]), created_at=datetime.now(UTC), raw_data={})
        async with worker_db() as session:
            session.add(snapshot)
            await session.flush()
            session.add(
                SnapshotTicketFares(
                    snapshot_id=snapshot.id, ticket_id=old.ticket_id, trip_id=snapshot.trip_id, fares={"search": search}
                )
            )
            await session.commit()
        return snapshot.id

    await saved("another search")
    await fh.price_more_combinations_activity(sweep)
    assert api.queries == [] and redis.keys == {}
    newest = await saved(SEARCH)
    await fh.price_more_combinations_activity(sweep)
    [row] = await _rows(worker_db, SnapshotTicketFares, snapshot_id=newest)
    assert row.fares[f"{OUT_2}|{BACK}"] == "1010" and any(key.startswith("fare-sweep:") for key in redis.keys)


async def test_a_capped_owners_sweep_leaves_half_of_what_they_may_spend(monkeypatch):
    async def remaining(subject):
        return 300 if subject.exempt else 62

    monkeypatch.setattr(spend, "searches_remaining", remaining)
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.50)
    assert await fh._may_sweep(spend.Subject("a", exempt=True), 0) is True
    assert await fh._may_sweep(spend.Subject("b", exempt=False), 0) is False


@pytest.mark.parametrize(("left", "sweeps"), [(46, True), (45, False)])
async def test_a_plans_sweep_leaves_searches_for_refreshes_and_picks(monkeypatch, left, sweeps):
    async def remaining(subject):
        return 300 if subject.exempt or subject.allowance is None else left

    monkeypatch.setattr(spend, "searches_remaining", remaining)
    assert await fh._may_sweep(spend.Subject("c", allowance=spend.Allowance("p", 0, 1, 1, 0)), 0) is sweeps


async def test_checks_are_due_until_nothing_will_run_them_today(worker_db, checked, monkeypatch):
    sweep, _, _ = checked
    monkeypatch.setattr(settings, "auth_allowed_emails", "")
    monkeypatch.setattr(settings, "price_check_timezone", "UTC")
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 6 * * *")
    monkeypatch.setattr(settings, "retry_failed_cron", "0 10,16 * * *")
    [snapshot] = await _rows(worker_db, PriceSnapshot)
    day = snapshot.created_at.replace(tzinfo=UTC, hour=0, minute=0, second=0, microsecond=0)

    async def due_at(hour: int, saved_hour: int | None = None) -> int:
        async with worker_db() as session:
            if saved_hour is not None:
                row = await session.get(PriceSnapshot, snapshot.id)
                row.created_at = day + timedelta(hours=saved_hour)
                await session.commit()
            trips = await checks_due.tracked_trips(session)
            return await checks_due.searches_due(session, trips, day + timedelta(hours=hour))

    needed = search_plan.trip_plan(await pc.load_trip_details(sweep["trip_id"])).searches
    # A check made before the daily run is made again by it, but not by a retry.
    assert await due_at(5, saved_hour=1) == needed
    assert await due_at(7) == needed
    assert await due_at(10) == 0
    assert await due_at(7, saved_hour=6) == 0
    # Yesterday's check only: due until the last retry is over.
    assert await due_at(16, saved_hour=-1) == needed
    assert await due_at(17) == 0
    # Without retries, until the daily run is over; and any other schedule counts from midnight.
    monkeypatch.setattr(settings, "retry_failed_cron", "@hourly")
    assert (await due_at(9), await due_at(10)) == (needed, 0)
    for cron in ("@daily", "0 6 * * 1", "0 */6 * * *"):
        monkeypatch.setattr(settings, "daily_refresh_cron", cron)
        assert (await due_at(3, saved_hour=1), await due_at(3, saved_hour=-1), await due_at(4)) == (0, needed, 0)


async def test_tracked_trips_need_what_their_checks_plan(worker_db, monkeypatch):
    monkeypatch.setattr(settings, "auth_allowed_emails", "")
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", "")
    trip_id, ticket_id, leg_ids = await _trip_with_legs(worker_db)
    tid = uuid.UUID(trip_id)

    async def change(*rows, **trip_values):
        async with worker_db() as session:
            trip = await session.get(Trip, tid)
            for name, value in trip_values.items():
                setattr(trip, name, value)
            session.add_all(rows)
            await session.commit()

    async def tracked() -> list[checks_due.TripNeed]:
        async with worker_db() as session:
            return await checks_due.tracked_trips(session)

    prefs = TripHotelPrefs(trip_id=tid, rooms=1, adults_per_room=2, preferred_room_types=["suite"], picked_hotel_key="h1:park")
    retired = TripTicket(trip_id=tid, position=9, kind="one_way", retired_at=datetime.now(UTC))
    await change(prefs, retired, track_hotels=True)
    old_leg = {"trip_id": tid, "origin": "SFO", "destination": "NRT", "depart_date": date(2027, 5, 4)}
    await change(
        TripLeg(**old_leg, ticket_id=retired.id, position=9),
        TripLeg(**old_leg, ticket_id=uuid.UUID(ticket_id), position=0, retired_at=datetime.now(UTC)),
    )
    for exempt in ("", "save@example.com"):
        monkeypatch.setattr(settings, "cost_cap_exempt_emails", exempt)
        planned = search_plan.trip_plan(await pc.load_trip_details(trip_id)).searches
        assert await tracked() == [checks_due.TripNeed(tid, bool(exempt), 1, planned)]
    await change(TripPurchase(trip_id=tid, kind="flight", price=Decimal(900), purchased_on=date(2026, 12, 1), label="UA1"))
    planned = search_plan.trip_plan(await pc.load_trip_details(trip_id)).searches
    assert await tracked() == [checks_due.TripNeed(tid, True, 0, planned)]
    await change(status="paused")
    assert await tracked() == []
    await change(status="active")
    monkeypatch.setattr(settings, "auth_blocked_emails", "save@example.com")
    assert await tracked() == []


@pytest.mark.parametrize(
    ("shape", "plan"),
    [
        # searches, open lookups, price level, hotel pages, cheapest hotels' rooms
        ({"tickets": ((2, False),), "hotels": True}, (8, 2, True, 3, 0)),
        ({"tickets": ((2, True),), "hotels": True}, (7, 2, True, 3, 0)),
        # Rooms are paid for one by one, so fewer hotels are asked about.
        ({"tickets": ((2, False),), "hotels": True, "rooms": True}, (9, 2, True, 1, 3)),
        ({"flights": False, "hotels": True, "rooms": True}, (9, 2, False, 1, 8)),
        # A picked hotel is looked for on every page, and its own rooms come first.
        ({"tickets": ((2, False),), "hotels": True, "rooms": True, "picked_hotel": True}, (9, 2, True, 3, 0)),
        # What a check cannot do without is asked even when it does not fit.
        ({"tickets": ((6, False), (4, False)), "hotels": True}, (13, 1, False, 1, 0)),
    ],
)
def test_a_standard_check_fits_its_searches(shape, plan):
    shape = check_plan.CheckShape(exempt=False, **{"flights": True, **shape})
    assert check_plan.plan_check(shape) == check_plan.CheckPlan(*plan)


def test_a_flight_pick_changes_no_hotel_search():
    for legs, rooms in itertools.product((((2, False),), ((1, False), (1, False))), (False, True)):
        open_, picked = (
            check_plan.plan_check(check_plan.CheckShape(False, tuple((n, p) for n, _ in legs), True, True, rooms))
            for p in (False, True)
        )
        assert (open_.hotel_pages, open_.room_lookups) == (picked.hotel_pages, picked.room_lookups)


async def test_a_standard_check_looks_as_far_as_its_plan(api):
    trip = _trip(tickets=[_round_trip()], owner_exempt=False)
    rooms = {**HOTEL_PREFS, "preferred_room_types": ["suite"]}
    api.hotels.hotels[:] = [_hotel(f"Inn {n}", str(1000 + n)) for n in range(12)]
    await pc.fetch_hotels_activity({**trip, "track_hotels": True, "hotel_prefs": rooms})
    assert len(api.room_calls) == 3


# --- checking again after a failure ---------------------------------------------


async def test_trips_whose_newest_check_failed_today_are_checked_again(worker_db, monkeypatch):
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", worker_db)
    monkeypatch.setattr(trips_activity, "check_to_come", lambda now: False)
    monkeypatch.setattr(settings, "auth_allowed_emails", "")
    trip_id, ticket_id, _ = await _trip_with_legs(worker_db)
    tid, now = uuid.UUID(trip_id), datetime.now(UTC)

    async def saved(at, errors, status):
        snapshot = PriceSnapshot(trip_id=tid, created_at=at, raw_data={"errors": errors})
        async with worker_db() as session:
            session.add(snapshot)
            await session.flush()
            session.add(
                SnapshotTicketPrice(
                    snapshot_id=snapshot.id, ticket_id=uuid.UUID(ticket_id), trip_id=tid, basis="cheapest", picks_key="", status=status
                )
            )
            await session.commit()

    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    # Yesterday's check does not count: none ran today.
    await saved(midnight - timedelta(hours=1), {"flights": None, "hotels": None}, "ok")
    assert await trips_activity.get_trips_to_retry() == [trip_id]
    await saved(midnight, {"flights": None, "hotels": None}, "failed")
    assert await trips_activity.get_trips_to_retry() == [trip_id]
    await saved(midnight + timedelta(microseconds=1), {"flights": None, "hotels": "down"}, "ok")
    assert await trips_activity.get_trips_to_retry() == [trip_id]
    await saved(midnight + timedelta(microseconds=2), {"flights": None, "hotels": None}, "no_fare")
    assert await trips_activity.get_trips_to_retry() == []
    # With the multi-city flag off no flight is priced, and asking again changes nothing.
    await saved(midnight + timedelta(microseconds=3), {"flights": pc.NEEDS_TICKETS, "hotels": None}, "ok")
    assert await trips_activity.get_trips_to_retry() == []
    await saved(midnight + timedelta(microseconds=4), {"flights": pc.NEEDS_TICKETS, "hotels": "down"}, "ok")
    assert await trips_activity.get_trips_to_retry() == [trip_id]


async def test_a_retry_after_midnight_leaves_trips_to_the_days_check(monkeypatch):
    monkeypatch.setattr(trips_activity, "check_to_come", lambda now: True)
    assert await trips_activity.get_trips_to_retry() == []


@pytest.mark.parametrize(("month", "check"), [(1, 13), (7, 12)])
def test_checks_still_to_run_in_pacific_time(monkeypatch, month, check):
    """The UTC day starts in the California afternoon before, with its check, retries and budget still ahead."""
    monkeypatch.setattr(settings, "price_check_timezone", "America/Los_Angeles")
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 5 * * *")
    monkeypatch.setattr(settings, "retry_failed_cron", "0 9,15 * * *")
    midnight = datetime(2027, month, 5, tzinfo=UTC)

    def since(hours: float):
        return checks_due._not_done_since(midnight + timedelta(hours=hours))

    run = midnight + timedelta(hours=check)
    assert since(0) == midnight
    assert since(check - 0.5) == run - timedelta(minutes=30)
    assert since(check + 1) == run
    assert since(check + 4) == since(check + 10.5) == midnight
    # In winter the last retry's hour ends with the UTC day.
    if check == 12:
        assert since(23.5) is None


async def test_the_retry_workflow_checks_each_trip_and_outlives_a_failure(monkeypatch):
    import worker.workflows.retry_failed as module

    checked_ids: list = []

    async def activities(_activity, **_kwargs):
        return ["a", "b", "c", "d"]

    async def child(name, trip_id, *, id):
        checked_ids.append((name, trip_id, id))
        if trip_id == "b":
            raise RuntimeError("down")

    monkeypatch.setattr(module.workflow, "execute_activity", activities)
    monkeypatch.setattr(module.workflow, "execute_child_workflow", child)
    monkeypatch.setattr(module.workflow, "info", lambda: type("Info", (), {"run_id": "run"}))
    monkeypatch.setattr(module, "wf_logger", lambda logger: logger)
    assert await module.RetryFailedChecksWorkflow().run() == {"total": 4, "failed": 1}
    assert checked_ids[0] == ("PriceCheckWorkflow", "a", "price-check-a-run") and len(checked_ids) == 4


@pytest.mark.parametrize("waits", [0, 2, 99])
async def test_the_sweep_workflow_waits_for_checks_and_pays_once(monkeypatch, waits):
    import worker.workflows.fare_sweep as module

    ran, slept = [], []

    async def fake(activity, payload, **kwargs):
        ran.append(activity)
        if activity is fh.sweep_should_wait_activity:
            return len(slept) < waits
        assert kwargs["retry_policy"].maximum_attempts == 1

    async def sleep(duration):
        slept.append(duration)

    monkeypatch.setattr(module.workflow, "patched", lambda _id: True)
    monkeypatch.setattr(module.workflow, "sleep", sleep)
    monkeypatch.setattr(module.workflow, "execute_activity", fake)
    await module.FareSweepWorkflow().run({"trip_id": "t", "snapshot_id": "s", "ticket_id": "k"})
    assert len(slept) == min(waits, module.CHECKS_FIRST_TRIES)
    assert ran[-1] is fh.price_more_combinations_activity and ran.count(ran[-1]) == 1


async def test_a_sweep_cancelled_while_it_waits_makes_no_search(monkeypatch):
    import worker.workflows.fare_sweep as module

    ran = []

    async def cancelled(activity, *_args, **_kwargs):
        ran.append(activity)
        raise CancelledError("stop")

    monkeypatch.setattr(module.workflow, "patched", lambda _id: True)
    monkeypatch.setattr(module, "ActivityError", CancelledError)
    monkeypatch.setattr(module.workflow, "execute_activity", cancelled)
    with pytest.raises(CancelledError):
        await module.FareSweepWorkflow().run({"trip_id": "t", "snapshot_id": "s", "ticket_id": "k"})
    assert ran == [fh.sweep_should_wait_activity]


@pytest.mark.parametrize("version", ["pre_checks_first", "checks_first_v1"])
async def test_recorded_sweeps_replay(version):
    """Recorded against a Temporal dev server with stub activities, before and after ``checks-first-v1``."""
    from worker.workflows.fare_sweep import FareSweepWorkflow

    file = Path(__file__).parent / "fixtures" / f"fare_sweep_history_{version}.json"
    runner = SandboxedWorkflowRunner(
        restrictions=SandboxRestrictions.default.with_passthrough_modules("app", "sqlmodel", "sqlalchemy")
    )
    history = WorkflowHistory.from_json("fare-sweep-replay", file.read_text())
    await Replayer(workflows=[FareSweepWorkflow], workflow_runner=runner).replay_workflow(history)


async def test_a_named_view_must_belong_to_the_room_type_or_the_hotel(api):
    api.hotels.hotels[1] = _hotel("Hill", "1540", amenities=["Ocean view"])
    api.rooms = {
        "Park": [_room("Garden Suite", "2100"), _room("Ocean View King", "1400")],
        "Hill": [_room("Suite", "1900"), _room("King", "1540")],
    }
    found = await pc.fetch_hotels_activity(_hotel_trip(preferred_room_types=["suite"], preferred_views=["ocean"]))
    # Park's suite has no ocean view, so its king's price is not used for it.
    assert [offer["price"] for offer in found["offers"]] == [None, "1900"]


async def test_a_trip_level_flight_search_saves_no_price(api):
    found = await pc.fetch_flights_activity(_trip())
    assert found["offers"] == [] and found["error"] == pc.NEEDS_TICKETS and api.queries == []


def _needed(trip) -> int:
    return search_plan.trip_plan(trip).searches


async def test_the_searches_a_check_needs_follow_the_trip():
    trip = _trip(tickets=[_round_trip()], owner_exempt=True)
    assert _needed(trip) == 6
    rooms = {**HOTEL_PREFS, "preferred_room_types": ["suite"]}
    assert _needed({**trip, "track_hotels": True, "hotel_prefs": HOTEL_PREFS}) == 6 + check_plan.HOTEL_PAGES
    everything = {**trip, "track_hotels": True, "hotel_prefs": rooms}
    assert _needed(everything) == 6 + check_plan.HOTEL_PAGES + check_plan.ROOM_LOOKUPS


async def test_the_picked_hotel_is_priced_and_its_rooms_read_wherever_it_ranks(api):
    hotels = [_hotel(f"Inn {n}", str(1000 + n)) for n in range(pc.SEARCHAPI_MAX_HOTELS + 5)]
    api.hotels.hotels[:] = hotels
    found = await pc.fetch_hotels_activity(_hotel_trip())
    assert len(found["offers"]) == pc.SEARCHAPI_MAX_HOTELS

    pick = {"picked_hotel_key": "h2:Inn 43", "preferred_room_types": ["suite"]}
    found = await pc.fetch_hotels_activity(_hotel_trip(**pick))
    assert len(found["offers"]) == pc.SEARCHAPI_MAX_HOTELS + 1 and found["raw"]["picked"] == "h2:Inn 43"
    assert "Inn 43" in [offer["name"] for offer in found["offers"]]
    assert len(api.room_calls) == check_plan.ROOM_LOOKUPS + 1 and api.room_calls[-1] == "Inn 43"
    assert api.hotel_calls[-1]["picked"] == "h2:Inn 43"
    await pc.fetch_hotels_activity(_hotel_trip(**pick, preferred_views=["ocean"]))
    assert api.hotel_calls[-1]["picked"] is None  # Only the list knows a hotel's views.
    trip = _hotel_trip(**pick)
    unpicked = _hotel_trip(preferred_room_types=["suite"])
    assert _needed(trip) == _needed(unpicked) + 1


async def test_a_sweep_stops_when_its_trip_is_deleted(worker_db, api, checked, monkeypatch, caplog):
    """Every look-up is paid, and there is nothing left to save its fare to."""
    sweep, _, _ = checked
    looks = []

    async def gone(trip_id):
        looks.append(trip_id)
        return False

    monkeypatch.setattr(fh, "_trip_exists", gone)
    with caplog.at_level(logging.INFO, logger=fh.logger.name):
        await fh.price_more_combinations_activity(sweep)
    assert "trip_deleted" in [getattr(record, "stopped", None) for record in caplog.records]
    assert api.queries == [] and looks[0] == sweep["trip_id"]


async def test_a_trip_is_looked_up_by_id(worker_db, checked):
    sweep, _, _ = checked
    assert await fh._trip_exists(sweep["trip_id"]) is True
    assert await fh._trip_exists(str(uuid.uuid4())) is False
