"""price_ticket_activity: one ticket's boards and price."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from types import SimpleNamespace

import pytest
from app.clients.fast_flights import FastFlightsTransientError
from app.clients.fast_flights_parser import ParsedItinerary, ParsedPage, ParsedSegment
from app.clients.skiplagged import SkiplaggedMCPError
from app.core import spend
from app.core.errors import GlobalBudgetExceeded
from app.schemas.flight_search import FlightSearchFlight, FlightSearchResult
from temporalio.exceptions import ApplicationError
from worker.activities import ticket_pricing as tp

LEG0, LEG1 = "leg-0", "leg-1"


def _trip(**overrides) -> dict:
    trip = {
        "trip_id": "trip-1",
        "origin_airport": "SFO",
        "destination_code": "NRT",
        "is_round_trip": True,
        "depart_date": "2027-05-04",
        "return_date": "2027-05-18",
        "adults": 1,
        "track_flights": True,
        "track_hotels": False,
        "flight_prefs": {"airlines": [], "stops_mode": "any", "max_stops": None, "cabin": "economy"},
        "hotel_prefs": None,
        "excluded_flight_keys": [],
    }
    trip.update(overrides)
    return trip


def _round_trip(out_pick=None, ret_pick=None) -> dict:
    return {
        "ticket_id": "t-1",
        "kind": "round_trip",
        "legs": [
            {
                "leg_id": LEG1,
                "position": 1,
                "origin": "NRT",
                "destination": "SFO",
                "depart_date": "2027-05-18",
                "picked_key": ret_pick,
            },
            {
                "leg_id": LEG0,
                "position": 0,
                "origin": "SFO",
                "destination": "NRT",
                "depart_date": "2027-05-04",
                "picked_key": out_pick,
            },
        ],
    }


def _one_way(pick=None) -> dict:
    return {
        "ticket_id": "t-2",
        "kind": "one_way",
        "legs": [
            {
                "leg_id": LEG0,
                "position": 0,
                "origin": "SFO",
                "destination": "NRT",
                "depart_date": "2027-05-04",
                "picked_key": pick,
            }
        ],
    }


def _itin(frm, to, number, day, price, carrier="UA"):
    return ParsedItinerary(
        price=price,
        segments=[
            ParsedSegment(
                from_code=frm,
                to_code=to,
                departure=datetime(2027, 5, day, 11, 0),
                arrival=datetime(2027, 5, day, 22, 0),
                duration_minutes=660,
                carrier=carrier,
                flight_number=number,
            )
        ],
    )


class FakeGoogle:
    outbound = ParsedPage(itineraries=[_itin("SFO", "NRT", "837", 4, 1446), _itin("SFO", "NRT", "7", 4, 1512, "NH")])
    returns = ParsedPage(itineraries=[_itin("NRT", "SFO", "838", 18, 1446), _itin("NRT", "SFO", "876", 18, 1481)])
    return_error: Exception | None = None
    selected_seen: list = []

    async def fetch_outbound_page(self, *args, **kwargs):
        return self.outbound

    async def fetch_return_page(self, origin, destination, depart, ret, selected, **kwargs):
        FakeGoogle.selected_seen.append(selected)
        if self.return_error is not None:
            raise self.return_error
        return self.returns


def _sk_flight(out, ret, price, provider="skiplagged") -> FlightSearchFlight:
    return FlightSearchFlight(
        departure_airport="SFO",
        arrival_airport="NRT",
        departure_time=datetime(2027, 5, 4, 11, 0),
        arrival_time=datetime(2027, 5, 5, 14, 0),
        carrier_code=out[:2],
        price_amount=Decimal(price),
        provider=provider,
        raw_data={
            "id": f"SFO-NRT-2027-05-04-2027-05-18-trip={out},{ret}",
            "returnFlight": {
                "departure": {"airport": "NRT", "dateTime": "2027-05-18T17:00:00+09:00"},
                "arrival": {"airport": "SFO", "dateTime": "2027-05-18T10:00:00-07:00"},
            },
        },
    )


def _result(flights, provider) -> FlightSearchResult:
    return FlightSearchResult(
        flights=flights,
        origin="SFO",
        destination="NRT",
        departure_date="2027-05-04",
        provider=provider,
        total_results=len(flights),
    )


@pytest.fixture
def google(monkeypatch):
    monkeypatch.setattr(FakeGoogle, "return_error", None)
    monkeypatch.setattr(FakeGoogle, "selected_seen", [])
    monkeypatch.setattr(FakeGoogle, "outbound", FakeGoogle.outbound)
    monkeypatch.setattr(tp, "FastFlightsClient", FakeGoogle)
    return FakeGoogle


@pytest.fixture
def searches(monkeypatch):
    """Fallback/one-way searches: provider -> FlightSearchResult or exception."""
    answers: dict = {}
    calls: list = []
    beside: list = []

    async def fake_search(provider, request, *, client_factory, all_pages=False, failover=False):
        if request.one_ticket and request.return_date is None:
            # The one-way searches beside a round trip: (provider, origin) -> answer.
            beside.append((provider, request.origin))
            answer = answers.get((provider, request.origin), SkiplaggedMCPError("down"))
            if isinstance(answer, BaseException):
                raise answer
            return answer
        calls.append((provider, request.return_date, failover))
        answer = answers.get(provider)
        if answer is None:
            raise SkiplaggedMCPError("down")
        if isinstance(answer, BaseException):
            raise answer
        return answer

    monkeypatch.setattr(tp, "run_flight_search", fake_search)
    answers["_calls"] = calls
    answers["_beside"] = beside
    return answers


@pytest.mark.asyncio
async def test_round_trip_without_picks_prices_from_google(google, searches):
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (r["price"], r["status"], r["provider"], r["basis"]) == ("1446.00", "ok", "fast_flights", "cheapest")
    assert r["cheapest_price"] == "1446.00" and r["picks_key"] == ""
    assert [b["leg_id"] for b in r["boards"]] == [LEG0, LEG1]
    assert r["boards"][1]["offers"][0]["assumes"] == {"0": "2027-05-04:UA837"}
    assert [s.flight_number for s in google.selected_seen[0]] == ["837"]
    assert searches["_calls"] == []


@pytest.mark.asyncio
async def test_round_trip_with_both_picks_prices_that_pair(google, searches):
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip("2027-05-04:UA837", "2027-05-18:UA876")})
    assert (r["price"], r["basis"], r["picks_key"]) == ("1481.00", "picked", "2027-05-04:UA837|2027-05-18:UA876")


@pytest.mark.asyncio
async def test_round_trip_with_an_unlisted_outbound_pick_skips_the_return_fetch(google, searches):
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip("2027-05-04:ZZ1")})
    assert (r["status"], r["price"]) == ("pick_not_found", None)
    assert google.selected_seen == [] and r["boards"][1]["offers"] == []


@pytest.mark.asyncio
async def test_round_trip_falls_back_when_return_fetch_fails(google, searches):
    google.return_error = FastFlightsTransientError("Verifying...")
    searches["skiplagged"] = _result(
        [_sk_flight("UA837", "UA838", "3087"), _sk_flight("NH7", "NH8", "3300")], "skiplagged"
    )
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (r["provider"], r["price"], r["status"]) == ("skiplagged", "3087.00", "ok")
    assert searches["_calls"] == [("skiplagged", "2027-05-18", False)]

    picked = await tp.price_ticket_activity(
        {"trip": _trip(), "ticket": _round_trip("2027-05-04:UA837", "2027-05-18:UA876")}
    )
    assert (picked["status"], picked["price"]) == ("pick_not_found", None)


@pytest.mark.asyncio
async def test_a_return_page_listing_outbound_flights_falls_back(google, monkeypatch, searches):
    # Google ignored the selected outbound and served the outbound list again.
    monkeypatch.setattr(google, "returns", google.outbound)
    searches["skiplagged"] = _result([_sk_flight("UA837", "UA838", "3087")], "skiplagged")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (r["provider"], r["price"]) == ("skiplagged", "3087.00")
    assert searches["_calls"] == [("skiplagged", "2027-05-18", False)]


@pytest.mark.asyncio
async def test_a_return_page_keeps_only_flights_on_the_return_leg(google, monkeypatch, searches):
    mixed = ParsedPage(itineraries=[_itin("SFO", "NRT", "837", 4, 1300), _itin("NRT", "SFO", "838", 18, 1446)])
    monkeypatch.setattr(google, "returns", mixed)
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert [o["key"] for o in r["boards"][1]["offers"]] == ["2027-05-18:UA838"]
    assert (r["provider"], r["price"]) == ("fast_flights", "1446.00")


@pytest.mark.asyncio
async def test_fallback_moves_to_kiwi_when_skiplagged_fails(google, searches):
    google.outbound = ParsedPage()
    # Skiplagged-shaped rows, answered under Kiwi's name: the parser is not under test here.
    searches["kiwi"] = _result([_sk_flight("UA837", "UA838", "2999")], "kiwi")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (r["provider"], r["price"]) == ("kiwi", "2999.00")
    assert [c[0] for c in searches["_calls"]] == ["skiplagged", "kiwi"]


@pytest.mark.asyncio
async def test_all_sources_failing_returns_failed_without_raising(google, searches):
    google.return_error = FastFlightsTransientError("Verifying...")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip("2027-05-04:UA837")})
    assert r["status"] == "failed" and r["price"] is None and r["boards"] == []
    assert r["picks_key"] == "2027-05-04:UA837|-"


@pytest.mark.asyncio
async def test_google_timeout_falls_back(google, searches, monkeypatch):
    monkeypatch.setattr(tp, "GOOGLE_PHASE_TIMEOUT_SECONDS", 0.01)

    async def slow(*args, **kwargs):
        import asyncio

        await asyncio.sleep(1)

    monkeypatch.setattr(FakeGoogle, "fetch_outbound_page", slow)
    searches["skiplagged"] = _result([_sk_flight("UA837", "UA838", "3087")], "skiplagged")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["provider"] == "skiplagged"


def _limit_reached(counter: str) -> spend.DailyLimitReached:
    error = spend.DailyLimitReached("price_checks", 60)
    error.counter = counter
    return error


@pytest.mark.asyncio
@pytest.mark.parametrize("refused", ["fetch_outbound_page", "fetch_return_page"])
async def test_a_used_up_google_share_falls_back_to_skiplagged_then_kiwi(google, searches, monkeypatch, refused):
    async def refuse(*args, **kwargs):
        raise _limit_reached(spend.USER_GOOGLE_CALLS)

    monkeypatch.setattr(google, refused, refuse)
    searches["kiwi"] = _result([_sk_flight("UA837", "UA838", "2999")], "kiwi")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (r["provider"], r["price"], r["status"]) == ("kiwi", "2999.00", "ok")
    assert [c[0] for c in searches["_calls"]] == ["skiplagged", "kiwi"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error", [_limit_reached(spend.USER_PROVIDER_CALLS), GlobalBudgetExceeded("ceiling"), spend.MeterUnavailable()]
)
async def test_any_other_spent_limit_stops_a_round_trip(google, searches, monkeypatch, error):
    async def refuse(*args, **kwargs):
        raise error

    monkeypatch.setattr(google, "fetch_outbound_page", refuse)
    with pytest.raises(ApplicationError) as raised:
        await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert raised.value.type == type(error).__name__
    assert searches["_calls"] == []


@pytest.mark.asyncio
async def test_removed_outbound_is_left_off_the_board(google, searches):
    trip = _trip(excluded_flight_keys=["f1:2027-05-04:UA837|rt"])
    r = await tp.price_ticket_activity({"trip": trip, "ticket": _round_trip()})
    assert [o["key"] for o in r["boards"][0]["offers"]] == ["2027-05-04:NH7"]
    assert r["price"] == "1446.00"  # NH7's return list, from the fake
    assert [s.flight_number for s in google.selected_seen[0]] == ["7"]


@pytest.mark.asyncio
async def test_airline_preference_filters_each_board(google, searches):
    trip = _trip(flight_prefs={"airlines": ["NH"], "stops_mode": "any", "max_stops": None, "cabin": "economy"})
    r = await tp.price_ticket_activity({"trip": trip, "ticket": _round_trip()})
    assert [o["key"] for o in r["boards"][0]["offers"]] == ["2027-05-04:NH7"]
    assert r["boards"][1]["offers"] == []  # the fake's returns are UA only
    assert r["price"] == "1512.00"


@pytest.mark.asyncio
async def test_one_way_ticket_uses_the_provider_setting(searches, monkeypatch):
    async def setting():
        return "kiwi"

    monkeypatch.setattr(tp, "_provider_setting", setting)
    flight = _sk_flight("UA837", "UA838", "700")
    flight.raw_data = {"id": "SFO-NRT-2027-05-04-trip=UA837"}
    searches["kiwi"] = _result([flight], "kiwi")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _one_way()})
    assert (r["price"], r["provider"], r["status"]) == ("700.00", "kiwi", "ok")
    assert r["boards"][0]["offers"][0]["price_kind"] == "one_way"
    assert searches["_calls"] == [("kiwi", None, True)]


@pytest.mark.asyncio
async def test_one_way_provider_failure_is_failed(searches, monkeypatch):
    async def setting():
        return "skiplagged"

    monkeypatch.setattr(tp, "_provider_setting", setting)
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _one_way("2027-05-04:UA837")})
    assert (r["status"], r["picks_key"], r["boards"]) == ("failed", "2027-05-04:UA837", [])


@pytest.mark.asyncio
async def test_a_tripped_budget_raises_non_retryable(searches, monkeypatch):
    async def setting():
        return "skiplagged"

    monkeypatch.setattr(tp, "_provider_setting", setting)
    searches["skiplagged"] = GlobalBudgetExceeded("ceiling")
    with pytest.raises(ApplicationError) as err:
        await tp.price_ticket_activity({"trip": _trip(), "ticket": _one_way()})
    assert err.value.non_retryable


@pytest.mark.asyncio
async def test_ticket_calls_are_billed_to_the_trip_owner(searches, monkeypatch):
    import app.core.spend as spend

    async def setting():
        return "skiplagged"

    seen: list = []

    async def fake_search(provider, request, *, client_factory, all_pages=False, failover=False):
        seen.append(spend.current_subject())
        raise SkiplaggedMCPError("down")

    monkeypatch.setattr(tp, "_provider_setting", setting)
    monkeypatch.setattr(tp, "run_flight_search", fake_search)
    await tp.price_ticket_activity({"trip": _trip(user_id="owner-1", owner_exempt=True), "ticket": _one_way()})
    assert seen and all(s == spend.Subject(user_id="owner-1", exempt=True) for s in seen)


@pytest.mark.asyncio
@pytest.mark.parametrize("retryable", [False, True])
async def test_an_owner_out_of_budget_stops_the_ticket(searches, monkeypatch, retryable):
    import app.core.spend as spend

    async def setting():
        return "skiplagged"

    monkeypatch.setattr(tp, "_provider_setting", setting)
    searches["skiplagged"] = spend.MeterUnavailable() if retryable else spend.DailyLimitReached("provider_calls", 60)
    with pytest.raises(ApplicationError) as err:
        await tp.price_ticket_activity({"trip": _trip(user_id="owner-1"), "ticket": _one_way()})
    assert err.value.non_retryable is not retryable


@pytest.mark.asyncio
async def test_an_unexpected_error_is_failed(google, monkeypatch):
    async def boom(*args, **kwargs):
        raise RuntimeError("bug")

    monkeypatch.setattr(tp, "_price_round_trip", boom)
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["status"] == "failed"


@pytest.mark.asyncio
async def test_multi_city_tickets_are_not_priced_here():
    ticket = {**_round_trip(), "kind": "multi_city"}
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": ticket})
    assert r["status"] == "failed"


@pytest.mark.asyncio
async def test_mock_mode_returns_boards_without_network(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "mock_skiplagged_api", True)

    async def no_network(*args, **kwargs):  # pragma: no cover - must not run
        raise AssertionError("network")

    monkeypatch.setattr(tp, "run_flight_search", no_network)
    monkeypatch.setattr(tp, "FastFlightsClient", no_network)
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (r["status"], r["provider"]) == ("ok", "skiplagged_mock")
    out, ret = r["boards"][0]["offers"], r["boards"][1]["offers"]
    assert out and ret and ret[0]["assumes"] == {"0": out[0]["key"]}
    assert r["price"] == f"{Decimal(ret[0]['price']):.2f}" == f"{Decimal(out[0]['price']):.2f}"

    one = await tp.price_ticket_activity({"trip": _trip(), "ticket": _one_way()})
    assert one["status"] == "ok" and one["boards"][0]["offers"][0]["price_kind"] == "one_way"

    unlisted = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip("2027-05-04:ZZ1")})
    assert unlisted["status"] == "pick_not_found"


@pytest.mark.asyncio
async def test_mock_mode_with_no_flights_fails(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "mock_skiplagged_api", True)
    monkeypatch.setattr(tp, "mock_flight_search", lambda **_: {"flights": ["junk"]})
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["status"] == "failed"


@pytest.mark.asyncio
async def test_an_outbound_without_full_identity_falls_back(google, searches):
    nameless = _itin("SFO", "NRT", "837", 4, 1446)
    nameless.segments[0].to_code = None
    unpriced = _itin("SFO", "NRT", "9", 4, None)
    google.outbound = ParsedPage(itineraries=[_itin("SFO", "NRT", "837", 4, 1600), nameless, unpriced])
    searches["skiplagged"] = _result([_sk_flight("UA837", "UA838", "3087")], "skiplagged")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["provider"] == "skiplagged" and google.selected_seen == []


@pytest.mark.asyncio
async def test_fallback_rows_without_a_key_count_as_no_flights(google, searches):
    google.return_error = FastFlightsTransientError("Verifying...")
    unkeyed = _sk_flight("UA837", "UA838", "3087")
    unkeyed.raw_data = {"id": "no-trip-marker"}
    searches["skiplagged"] = _result([unkeyed], "skiplagged")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["status"] == "failed"


@pytest.mark.asyncio
async def test_provider_setting_reads_the_app_setting(monkeypatch):
    class Session:
        async def get(self, _model, _name):
            return SimpleNamespace(value="kiwi")

    class Manager:
        async def __aenter__(self):
            return Session()

        async def __aexit__(self, *exc):
            return None

    monkeypatch.setattr(tp, "AsyncSessionLocal", Manager)
    assert await tp._provider_setting() == "kiwi"


# ---------------------------------------------------------------------------
# load_trip_details: which pricing path, and the tickets to price
# ---------------------------------------------------------------------------


async def _seed(factory, *, flag: bool | None = None, bought_flight: bool = False):
    import uuid
    from datetime import date

    from app.core.feature_flags import FeatureFlags
    from app.models.feature_flag import FeatureFlag
    from app.models.trip import Trip
    from app.models.trip_excluded_offer import TripExcludedOffer
    from app.models.trip_purchase import TripPurchase
    from app.models.user import User

    async with factory() as session:
        user = User(google_sub=str(uuid.uuid4()), email="w@example.com")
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
        session.add(TripExcludedOffer(trip_id=trip.id, kind="flight", offer_key="f1:2027-05-04:UA837|rt", label="x"))
        session.add(TripExcludedOffer(trip_id=trip.id, kind="hotel", offer_key="h1:ritz", label="Ritz"))
        if flag is not None:
            session.add(FeatureFlag(name=FeatureFlags.MULTI_CITY_TRIPS, description="", enabled=flag))
        if bought_flight:
            session.add(
                TripPurchase(
                    trip_id=trip.id, kind="flight", price=Decimal("1"), purchased_on=date(2026, 12, 1), label="x"
                )
            )
        await session.commit()
        return str(trip.id)


@pytest.mark.asyncio
async def test_load_trip_details_picks_the_path(worker_db):
    from worker.activities import price_check as pc

    trip_id = await _seed(worker_db)
    details = await pc.load_trip_details(trip_id)
    assert details["pricing_path"] == "legs"
    [ticket] = details["tickets"]
    assert ticket["kind"] == "round_trip"
    assert [(leg["position"], leg["origin"], leg["depart_date"], leg["picked_key"]) for leg in ticket["legs"]] == [
        (0, "SFO", "2027-05-04", None),
        (1, "NRT", "2027-05-18", None),
    ]
    assert details["excluded_flight_keys"] == ["f1:2027-05-04:UA837|rt"]
    assert isinstance(details["flight_basis_key"], str) and len(details["flight_basis_key"]) == 64
    # Legs were written once: a second load sees the same ids.
    again = await pc.load_trip_details(trip_id)
    assert again["tickets"] == details["tickets"]


@pytest.mark.asyncio
async def test_load_trip_details_is_legacy_with_the_flag_off(worker_db):
    from worker.activities import price_check as pc

    details = await pc.load_trip_details(await _seed(worker_db, flag=False))
    assert details["pricing_path"] == "legacy" and "tickets" not in details


@pytest.mark.asyncio
async def test_load_trip_details_is_legacy_once_flights_are_bought(worker_db):
    from worker.activities import price_check as pc

    details = await pc.load_trip_details(await _seed(worker_db, bought_flight=True))
    assert details["pricing_path"] == "legacy" and details["track_flights"] is False


@pytest.mark.asyncio
async def test_google_saves_every_outbound_and_the_picked_ones_returns(google, searches):
    out, nh = "2027-05-04:UA837", "2027-05-04:NH7"
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["fares"] == {
        "search": tp.trip_search(_trip(), "round_trip"),
        "": "1446",
        f"{out}|-": "1446",
        f"{nh}|-": "1512",
        f"{out}|2027-05-18:UA838": "1446",
        f"{out}|2027-05-18:UA876": "1481",
    }


@pytest.mark.asyncio
async def test_a_removed_return_leaves_the_open_fares(google, searches):
    trip = _trip(excluded_flight_keys=["f1:2027-05-04:UA837|2027-05-18:UA838"])
    r = await tp.price_ticket_activity({"trip": trip, "ticket": _round_trip()})
    assert r["fares"]["2027-05-04:UA837|-"] == "1481"


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["skiplagged", "kiwi"])
async def test_a_fallback_saves_every_pair_it_listed(google, searches, provider):
    google.outbound = ParsedPage()
    searches[provider] = _result([_sk_flight("UA837", "UA838", "3087"), _sk_flight("NH7", "NH8", "3300")], provider)
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["provider"] == provider
    assert r["fares"]["2027-05-04:NH7|2027-05-18:NH8"] == "3300"
    assert r["fares"]["2027-05-04:NH7|-"] == "3300" and r["fares"][""] == "3087"


@pytest.mark.asyncio
async def test_a_failed_ticket_has_no_fares(google, searches):
    google.return_error = FastFlightsTransientError("Verifying...")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["status"] == "failed" and r["fares"] == {"search": tp.trip_search(_trip(), "round_trip")}


@pytest.mark.asyncio
async def test_the_no_pick_fare_leaves_out_a_removed_return(google, searches):
    # $1,446 was the removed UA838's: with UA837 picked or not, the open price is the next return's.
    trip = _trip(excluded_flight_keys=["f1:2027-05-04:UA837|2027-05-18:UA838"])
    for pick in (None, "2027-05-04:UA837"):
        r = await tp.price_ticket_activity({"trip": trip, "ticket": _round_trip(pick)})
        assert r["fares"][""] in ("1481", "1481.00")
    # Another outbound picked: the cheapest one's own returns were not asked for.
    r = await tp.price_ticket_activity({"trip": trip, "ticket": _round_trip("2027-05-04:NH7")})
    assert "" not in r["fares"]


@pytest.mark.asyncio
async def test_the_no_pick_fare_follows_the_airline_preference(google, monkeypatch, searches):
    returns = ParsedPage(itineraries=[_itin("NRT", "SFO", "8", 18, 1446, "NH"), _itin("NRT", "SFO", "876", 18, 1600)])
    monkeypatch.setattr(google, "returns", returns)
    prefs = {"airlines": ["UA"], "stops_mode": "any", "max_stops": None, "cabin": "economy"}
    r = await tp.price_ticket_activity({"trip": _trip(flight_prefs=prefs), "ticket": _round_trip("2027-05-04:UA837")})
    assert r["fares"][""] == "1600" and r["fares"]["2027-05-04:UA837|-"].startswith("1600")
    # The pair is still a fact.
    assert r["fares"]["2027-05-04:UA837|2027-05-18:NH8"] == "1446"


@pytest.mark.asyncio
async def test_a_fallback_no_pick_fare_leaves_out_a_removed_return(google, searches):
    google.outbound = ParsedPage()
    searches["skiplagged"] = _result([_sk_flight("UA837", "UA838", "3087"), _sk_flight("UA837", "UA9", "3300")], "skiplagged")
    trip = _trip(excluded_flight_keys=["f1:2027-05-04:UA837|2027-05-18:UA838"])
    r = await tp.price_ticket_activity({"trip": trip, "ticket": _round_trip("2027-05-04:UA837", "2027-05-18:UA9")})
    assert r["fares"][""] == "3300"


@pytest.mark.asyncio
async def test_a_removed_flight_still_picked_does_not_set_the_no_pick_fare(google, searches, monkeypatch):
    trip = _trip(excluded_flight_keys=["f1:2027-05-04:UA837|rt"])
    r = await tp.price_ticket_activity({"trip": trip, "ticket": _round_trip("2027-05-04:UA837")})
    assert (r["price"], r["fares"][""]) == ("1446.00", "1512")


def test_one_way_no_pick_fare_leaves_out_removed_flights():
    from app.services.ticket_fares import one_way_fares

    options = [{"key": "A", "price": "100"}, {"key": "B", "price": "120"}]
    assert one_way_fares(options, {"A"}) == {"A": "100", "B": "120", "": "120"}


def _one_way_flight(origin, dest, day, number, price, *, provider="skiplagged") -> FlightSearchFlight:
    return FlightSearchFlight(
        departure_airport=origin,
        arrival_airport=dest,
        departure_time=datetime(2027, 5, day, 11, 0),
        arrival_time=datetime(2027, 5, day, 22, 0),
        carrier_code=number[:2],
        price_amount=Decimal(price),
        provider=provider,
        raw_data={"id": f"{origin}-{dest}-2027-05-{day:02d}-trip={number}"},
    )


def _legs_one_way(searches, provider="skiplagged"):
    out = [_one_way_flight("SFO", "NRT", 4, "UA837", "700"), _one_way_flight("SFO", "NRT", 4, "NH7", "600")]
    back = [_one_way_flight("NRT", "SFO", 18, "UA838", "650")]
    searches[(provider, "SFO")] = _result(out, provider)
    searches[(provider, "NRT")] = _result(back, provider)


@pytest.mark.asyncio
async def test_a_round_trip_lists_its_legs_as_two_tickets_without_asking_google(google, searches):
    _legs_one_way(searches)
    trip = _trip()
    r = await tp.price_ticket_activity({"trip": trip, "ticket": _round_trip()})
    assert r["price"] == "1446.00"  # still the one ticket
    two = r["two_tickets"]
    assert two["provider"] == "skiplagged" and two["search"] == tp.trip_search(trip, "one_way")
    assert [(o["key"], o["price"]) for o in two["outbound"]] == [("2027-05-04:NH7", "600"), ("2027-05-04:UA837", "700")]
    assert [(o["key"], o["price"]) for o in two["return"]] == [("2027-05-18:UA838", "650")]
    assert "segments" not in two["outbound"][0]
    assert sorted(searches["_beside"]) == [("skiplagged", "NRT"), ("skiplagged", "SFO")]


@pytest.mark.asyncio
async def test_two_tickets_come_from_one_source_or_not_at_all(google, searches):
    _legs_one_way(searches)
    del searches[("skiplagged", "NRT")]
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["price"] == "1446.00" and "two_tickets" not in r
    _legs_one_way(searches, "kiwi")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["two_tickets"]["provider"] == "kiwi"
    # No return listed: nothing to add up.
    searches[("kiwi", "NRT")] = _result([], "kiwi")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert "two_tickets" not in r


@pytest.mark.asyncio
@pytest.mark.parametrize("trouble", ["slow", "budget"])
async def test_the_one_ticket_price_does_not_depend_on_the_two_ticket_search(google, searches, monkeypatch, trouble):
    if trouble == "slow":

        async def never(*args):
            await tp.asyncio.sleep(60)

        monkeypatch.setattr(tp, "_one_way_fares_of", never)
        monkeypatch.setattr(tp, "TWO_TICKETS_TIMEOUT_SECONDS", 0.01)
    else:
        searches[("skiplagged", "SFO")] = GlobalBudgetExceeded("spent")
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["price"] == "1446.00" and "two_tickets" not in r


@pytest.mark.asyncio
async def test_a_stopped_ticket_stops_its_two_ticket_search(google, searches, monkeypatch):
    stopped = []

    async def slow(*args):
        try:
            await tp.asyncio.sleep(60)
        except tp.asyncio.CancelledError:
            stopped.append(True)
            raise

    async def refused(*args):
        await tp.asyncio.sleep(0)
        raise GlobalBudgetExceeded("spent")

    monkeypatch.setattr(tp, "_two_tickets", slow)
    monkeypatch.setattr(tp, "_price_round_trip", refused)
    with pytest.raises(ApplicationError):
        await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    await tp.asyncio.sleep(0.01)
    assert stopped == [True]


@pytest.mark.asyncio
async def test_the_fallback_asks_for_one_ticket(google, searches, monkeypatch):
    google.outbound = ParsedPage()
    asked = []

    async def fake_search(provider, request, **kwargs):
        asked.append((provider, request.return_date is not None, request.one_ticket))
        return _result([], provider)

    monkeypatch.setattr(tp, "run_flight_search", fake_search)
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["status"] == "failed" and all(one_ticket for _, _, one_ticket in asked)
    assert {(p, rt) for p, rt, _ in asked} >= {("skiplagged", True), ("kiwi", True)}


@pytest.mark.asyncio
async def test_a_slow_first_source_leaves_time_for_the_second(google, searches, monkeypatch):
    _legs_one_way(searches, "kiwi")
    real, stopped = tp._one_way_fares_of, []

    async def slow_skiplagged(trip, leg, provider):
        if provider == "skiplagged":
            try:
                await tp.asyncio.sleep(60)
            finally:
                stopped.append(leg["position"])
        return await real(trip, leg, provider)

    monkeypatch.setattr(tp, "_one_way_fares_of", slow_skiplagged)
    monkeypatch.setattr(tp, "TWO_TICKETS_TIMEOUT_SECONDS", 0.05)
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["two_tickets"]["provider"] == "kiwi" and sorted(stopped) == [0, 1]
