"""Price checks through SearchApi: tickets, hotels, insights, the sweep and later retries."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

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
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs
from app.schemas.hotel_search import HotelRoom, HotelSearchHotel, HotelSearchResult
from app.services.ticket_fares import search_digest, ticket_search
from temporalio.exceptions import ApplicationError
from test_fare_history import FakeRedis
from test_price_check_activities import _rows, _ticket_payload, _trip_with_legs
from test_ticket_pricing_activity import _round_trip, _trip
from worker.activities import fare_history as fh
from worker.activities import fare_store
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
    return _trip(track_hotels=True, hotel_prefs={**HOTEL_PREFS, **prefs})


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


async def test_a_ticket_gets_an_even_share_of_the_days_searches(worker_db, checked, monkeypatch):
    exempt, capped = spend.Subject("a", exempt=True), spend.Subject("b", exempt=False)
    monkeypatch.setattr(settings, "searchapi_daily_searches", 130)
    monkeypatch.setattr(settings, "searchapi_check_reserve", 100)
    assert await fh._searchapi_share(exempt) == 27
    monkeypatch.setattr(settings, "searchapi_daily_searches", 10_000)
    assert await fh._searchapi_share(exempt) == fh.SEARCHAPI_SWEEP_MAX
    assert fh._searchapi_reserve(capped) <= fh._searchapi_reserve(exempt) == 100


# --- checking again after a failure ---------------------------------------------


async def test_trips_whose_newest_check_failed_today_are_checked_again(worker_db, monkeypatch):
    monkeypatch.setattr(trips_activity, "AsyncSessionLocal", worker_db)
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


async def test_the_sweep_workflow_pays_for_a_sweep_once(monkeypatch):
    import worker.workflows.fare_sweep as module

    ran: list = []

    async def fake(activity, payload, **kwargs):
        ran.append((activity, kwargs["retry_policy"].maximum_attempts))

    monkeypatch.setattr(module.workflow, "execute_activity", fake)
    await module.FareSweepWorkflow().run({"trip_id": "t", "snapshot_id": "s", "ticket_id": "k"})
    assert ran == [(fh.price_more_combinations_activity, 1)]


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


async def test_the_searches_a_check_needs_follow_the_trip():
    trip = _trip(tickets=[_round_trip()])
    assert pc._searches_needed(trip) == 6
    rooms = {**HOTEL_PREFS, "preferred_room_types": ["suite"]}
    assert pc._searches_needed({**trip, "track_hotels": True, "hotel_prefs": HOTEL_PREFS}) == 6 + pc.SEARCHAPI_HOTEL_PAGES
    everything = {**trip, "track_hotels": True, "hotel_prefs": rooms}
    assert pc._searches_needed(everything) == 6 + pc.SEARCHAPI_HOTEL_PAGES + pc.SEARCHAPI_ROOM_LOOKUPS


async def test_the_picked_hotel_is_priced_and_its_rooms_read_wherever_it_ranks(api):
    hotels = [_hotel(f"Inn {n}", str(1000 + n)) for n in range(pc.SEARCHAPI_MAX_HOTELS + 5)]
    api.hotels.hotels[:] = hotels
    found = await pc.fetch_hotels_activity(_hotel_trip())
    assert len(found["offers"]) == pc.SEARCHAPI_MAX_HOTELS

    pick = {"picked_hotel_key": "h1:inn 43", "preferred_room_types": ["suite"]}
    found = await pc.fetch_hotels_activity(_hotel_trip(**pick))
    assert len(found["offers"]) == pc.SEARCHAPI_MAX_HOTELS + 1
    assert "Inn 43" in [offer["name"] for offer in found["offers"]]
    assert len(api.room_calls) == pc.SEARCHAPI_ROOM_LOOKUPS + 1 and api.room_calls[-1] == "Inn 43"
    trip = _hotel_trip(**pick)
    unpicked = _hotel_trip(preferred_room_types=["suite"])
    assert pc._searches_needed(trip) == pc._searches_needed(unpicked) + 1
