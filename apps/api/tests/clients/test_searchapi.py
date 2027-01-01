"""SearchApi client against trimmed real answers."""

import asyncio
import json
from contextlib import asynccontextmanager
from datetime import date
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from app.clients import searchapi
from app.clients.searchapi import (
    Block,
    FlightQuery,
    SearchApiClient,
    SearchApiNotConfigured,
    SearchApiRateLimitError,
    SearchApiRequestError,
    SearchApiTransientError,
    Searches,
    SearchLimitReached,
    Slice,
    insights_json,
    parse_flight_list,
    parse_rooms,
    parse_sellers,
    ticket_query,
)
from app.core.config import settings
from app.core.errors import GlobalBudgetExceeded

REAL_CLIENT = httpx.AsyncClient
FIXTURES = Path(__file__).parents[1] / "fixtures" / "searchapi"


def load(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text())


@pytest.fixture(autouse=True)
def real_searches(monkeypatch):
    """Off, whatever the developer's own ``.env`` says."""
    monkeypatch.setattr(settings, "mock_prices", False)


class Wire:
    """Answers requests in order and records what was asked and charged."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.requests: list[httpx.Request] = []
        self.charged = self.refunded = 0

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        status, body = answer if isinstance(answer, tuple) else (200, answer)
        return httpx.Response(status, **({"json": body} if isinstance(body, dict) else {"text": body}))

    @property
    def params(self) -> dict[str, str]:
        return dict(self.requests[-1].url.params)


@pytest.fixture
def wire(monkeypatch):
    def make(*answers, within=True):
        wire = Wire(*answers)
        real = REAL_CLIENT

        @asynccontextmanager
        async def paid_call(api):
            assert api == "searchapi"
            wire.charged += 1
            charge = SimpleNamespace(unanswered=False)
            try:
                yield charge
            except Exception:  # A cancelled search stays charged, as in ``spend.paid_call``.
                wire.refunded += not charge.unanswered
                raise

        async def budget(metric, amount, limit, **_):
            assert (metric, amount, limit) == ("searchapi_searches", 1, settings.searchapi_daily_searches)
            return within, 1

        async def no_wait(_seconds):
            return None

        monkeypatch.setattr(settings, "searchapi_key", "test-key")
        monkeypatch.setattr(searchapi.spend, "paid_call", paid_call)
        monkeypatch.setattr(searchapi, "incr_and_check_global_budget", budget)
        monkeypatch.setattr(searchapi.asyncio, "sleep", no_wait)
        monkeypatch.setattr(
            searchapi.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(wire.handle), **kw)
        )
        return wire

    return make


ROUND_TRIP = FlightQuery("round_trip", (Slice("SFO", "LHR", "2027-06-10"), Slice("LHR", "SFO", "2027-06-20")), adults=2)


def test_a_round_trip_search_asks_for_one_ticket_and_the_whole_party():
    assert ROUND_TRIP.params() == {
        "engine": "google_flights",
        "flight_type": "round_trip",
        "currency": "USD",
        "adults": "2",
        "travel_class": "economy",
        "sort_by": "price",
        "departure_id": "SFO",
        "arrival_id": "LHR",
        "outbound_date": "2027-06-10",
        "return_date": "2027-06-20",
        "separate_tickets": "1",
    }


def test_a_multi_city_search_carries_every_leg_and_the_trips_settings():
    legs = [("SFO", "MUC", "2027-08-25"), ("VIE", "BOS", "2027-09-09")]
    query = ticket_query("multi_city", legs, adults=2, cabin="business", max_stops="none", airlines=["ua", "LH"])
    params = query.params()
    assert json.loads(params["multi_city_json"])[1] == {
        "departure_id": "VIE",
        "arrival_id": "BOS",
        "outbound_date": "2027-09-09",
    }
    assert (params["travel_class"], params["stops"], params["included_airlines"]) == ("business", "nonstop", "LH,UA")
    # Google has the basic filter for economy only.
    assert "exclude_basic_economy" not in params
    assert "departure_id" not in params


def test_basic_economy_is_left_out_of_economy_lists_unless_the_trip_wants_it():
    leg = [("SFO", "BOS", "2027-08-25")]
    asked = ticket_query("one_way", leg, adults=1, cabin=None, max_stops=None)
    wanted = ticket_query("one_way", leg, adults=1, cabin=None, max_stops=None, exclude_basic=False)
    assert asked.params()["exclude_basic_economy"] == "true"
    assert "exclude_basic_economy" not in wanted.params()


def test_a_flight_list_keeps_local_times_designators_and_tokens():
    found = parse_flight_list(load("rt0"))
    first = found.itineraries[0]
    assert (first.price, first.token, len(first.segments)) == (Decimal(1158), "rt0-0", 2)
    assert first.segments[0].designator == "TP236" and first.segments[0].carrier == "TP"
    assert first.segments[0].departure.startswith("2027-06-10T")
    assert found.lowest == Decimal(1158)
    assert found.page_url.startswith("https://www.google.com/travel/")


def test_malformed_rows_are_unknown_not_errors():
    found = parse_flight_list(
        {
            "best_flights": [
                {"flights": [{"flight_number": "nonsense", "departure_airport": {"date": "x"}, "duration": -1}], "price": "?"},
                {"flights": []},
                "junk",
            ],
            "airlines": {"airlines": [{"name": None}]},
            "search_metadata": {"request_url": "javascript:alert(1)"},
        }
    )
    [only] = found.itineraries
    assert only.price is None and only.token is None and found.lowest is None and found.page_url is None
    assert only.segments[0].designator is None and only.segments[0].departure is None
    assert parse_sellers({"booking_options": [{"book_with": "X"}, {"price": 5}]}).fares == ()


async def test_a_search_is_charged_and_sends_the_key_only_in_the_header(wire):
    sent = wire(load("rt0"))
    found = await SearchApiClient().list_flights(ROUND_TRIP, "tok")
    assert len(found.itineraries) == 5 and sent.charged == 1 and sent.refunded == 0
    assert sent.params["departure_token"] == "tok"
    assert sent.requests[0].headers["authorization"] == "Bearer test-key"
    assert "test-key" not in str(sent.requests[0].url)


async def test_no_flights_is_an_empty_list(wire):
    sent = wire(load("no-results"), load("no-results"))
    assert (await SearchApiClient().list_flights(ROUND_TRIP)).itineraries == ()
    assert sent.charged == 2


async def test_a_wrong_no_results_answer_is_asked_again(wire):
    wire(load("no-results"), load("rt0"))
    assert (await SearchApiClient().list_flights(ROUND_TRIP)).itineraries


async def test_a_blip_is_retried_and_each_try_is_metered(wire):
    sent = wire((503, "busy"), httpx.ReadTimeout("slow"), load("mc3-book"))
    sellers = await SearchApiClient().list_sellers(ROUND_TRIP, "tok")
    assert sellers.fares and sent.params["booking_token"] == "tok"
    assert (sent.charged, sent.refunded) == (3, 1)


@pytest.mark.parametrize(("error", "refunded"), [(httpx.ConnectError, 1), (httpx.ConnectTimeout, 1), (httpx.ReadError, 0)])
async def test_a_search_that_went_out_stays_charged_without_an_answer(wire, error, refunded):
    sent = wire(error("gone"), load("mc3-book"))
    await SearchApiClient().list_sellers(ROUND_TRIP, "tok")
    assert (sent.charged, sent.refunded) == (2, refunded)


async def _silent(wire, monkeypatch, *answers, silent=1):
    """A wire whose first ``silent`` searches never answer."""
    sent = wire(*answers)
    monkeypatch.setattr(searchapi, "SLOW_ANSWER_SECONDS", 0.01)
    answer = SearchApiClient._send

    async def send(self, params):
        nonlocal silent
        if silent:
            silent -= 1
            async with searchapi.spend.paid_call("searchapi"):
                await asyncio.Event().wait()
        return await answer(self, params)

    monkeypatch.setattr(SearchApiClient, "_send", send)
    return sent


async def test_a_silent_search_is_sent_again_and_the_first_answer_counts(wire, monkeypatch, caplog):
    sent = await _silent(wire, monkeypatch, load("mc3-book"), silent=2)
    assert (await SearchApiClient().list_sellers(ROUND_TRIP, "tok")).fares
    # SearchApi may still answer and bill the two dropped ones, so they stay counted.
    assert (sent.charged, sent.refunded) == (3, 0)
    assert [r.event for r in caplog.records if hasattr(r, "event")].count("searchapi.slow_retry") == 2


@pytest.mark.parametrize("stop", [GlobalBudgetExceeded("spent"), SearchApiRateLimitError("none left")])
async def test_a_stop_is_reported_even_when_the_first_copy_then_times_out(wire, monkeypatch, stop):
    monkeypatch.setattr(searchapi, "SLOW_ANSWER_SECONDS", 0.01)
    second = asyncio.Event()

    async def send(self, params):
        if not second.is_set():
            second.set()
            await stopped.wait()
            raise SearchApiTransientError("timed out")
        stopped.set()
        raise stop

    stopped = asyncio.Event()
    monkeypatch.setattr(SearchApiClient, "_send", send)
    with pytest.raises(type(stop)):
        await SearchApiClient().list_sellers(ROUND_TRIP, "tok")


async def test_an_answer_during_the_pause_after_a_failure_is_used_at_once(wire, monkeypatch):
    monkeypatch.setattr(searchapi, "SLOW_ANSWER_SECONDS", 0.01)
    monkeypatch.setattr(searchapi, "RETRY_BACKOFF_SECONDS", 30.0)
    tries, failed = 0, asyncio.Event()

    async def send(self, params):
        nonlocal tries
        tries += 1
        if tries == 1:
            await failed.wait()
            await asyncio.wait({asyncio.create_task(asyncio.Event().wait())}, timeout=0.02)
            return load("mc3-book")
        failed.set()
        raise SearchApiTransientError("busy")

    monkeypatch.setattr(SearchApiClient, "_send", send)
    assert (await asyncio.wait_for(SearchApiClient().list_sellers(ROUND_TRIP, "tok"), 5)).fares
    assert tries == 2


async def test_a_refused_second_copy_still_waits_for_the_first(wire, monkeypatch):
    monkeypatch.setattr(searchapi, "SLOW_ANSWER_SECONDS", 0.01)
    second = asyncio.Event()
    tries = 0

    async def send(self, params):
        nonlocal tries
        tries += 1
        if tries == 1:
            await second.wait()
            return load("mc3-book")
        second.set()
        raise GlobalBudgetExceeded("spent")

    monkeypatch.setattr(SearchApiClient, "_send", send)
    assert (await SearchApiClient().list_sellers(ROUND_TRIP, "tok")).fares
    assert tries == 2


@pytest.mark.parametrize(
    ("answers", "error", "tries"),
    [
        ([(429, {"error": "slow down"})], SearchApiRateLimitError, 1),
        ([(401, {"error": "key"})], SearchApiRequestError, 1),
        ([(400, {"error": "Invalid outbound_date"})], SearchApiRequestError, 1),
        ([(500, "x")] * 3, SearchApiTransientError, 3),
        ([(200, "<html>")] * 3, SearchApiTransientError, 3),
        ([{"error": "Google could not be read"}] * 3, SearchApiTransientError, 3),
    ],
)
async def test_failures_are_typed_and_never_carry_the_key(wire, answers, error, tries, caplog):
    sent = wire(*answers)
    with pytest.raises(error) as caught:
        await SearchApiClient().list_flights(ROUND_TRIP)
    assert len(sent.requests) == tries
    assert "test-key" not in str(caught.value) and "test-key" not in caplog.text


async def test_nothing_is_sent_past_the_apps_daily_limit_or_without_a_key(wire, monkeypatch):
    sent = wire(within=False)
    with pytest.raises(GlobalBudgetExceeded):
        await SearchApiClient().list_flights(ROUND_TRIP)
    monkeypatch.setattr(settings, "searchapi_key", "")
    with pytest.raises(SearchApiNotConfigured):
        await SearchApiClient().list_flights(ROUND_TRIP)
    assert sent.requests == [] and sent.charged == sent.refunded  # Refused, so it costs the user nothing.


async def test_the_shared_search_shape_prices_round_trips_at_the_total(wire):
    sent = wire(load("rt0"))
    args = {"origin": "SFO", "destination": "LHR", "departure_date": "2027-06-10", "return_date": "2027-06-20"}
    result = await SearchApiClient().search_flights(**args, adults=2, cabin="economy", sort="duration", limit=3)
    assert (result.provider, result.is_round_trip, result.total_results, len(result.flights)) == ("searchapi", True, 5, 3)
    durations = [f.duration_minutes for f in result.flights]
    assert durations == sorted(durations) and sent.params["return_date"] == "2027-06-20"
    raw = result.flights[0].raw_data
    assert raw["provider"] == "searchapi" and raw["round_trip_total"] is True and raw["segments"][0]["flightNumber"]
    assert result.flights[0].booking_link.startswith("https://www.google.com/travel/")


async def test_a_one_way_in_the_shared_shape_skips_unpriced_flights(wire):
    page = load("ow0")
    page["other_flights"][0].pop("price")
    wire(page)
    result = await SearchApiClient().search_flights(origin="SFO", destination="JFK", departure_date="2027-02-11")
    listed = len(page["best_flights"]) + len(page["other_flights"])
    assert result.total_results == listed - 1 and result.is_round_trip is False


async def test_a_search_leaves_out_flights_from_another_airport_and_says_so(wire, caplog):
    page = load("ow0")
    page["other_flights"][0]["flights"][0]["departure_airport"]["id"] = "OAK"
    wire(page)
    result = await SearchApiClient().search_flights(origin="SFO", destination="JFK", departure_date="2027-02-11")
    assert result.total_results == len(page["best_flights"]) + len(page["other_flights"]) - 1
    assert "searchapi.airports_mismatch" in [getattr(record, "event", None) for record in caplog.records]


async def test_insights_allow_separate_tickets_since_google_needs_that(wire):
    sent = wire({"price_insights": {"lowest_price": 1415, "price_level": "low", "typical_price_range": {"low_price": 1650, "high_price": 2500}}})
    raw = await SearchApiClient().fetch_insights(ROUND_TRIP)
    assert "separate_tickets" not in sent.params
    assert insights_json(raw) == {
        "price_level": "low",
        "price_level_code": None,
        "lowest_price": 1415,
        "typical_low": 1650,
        "typical_high": 2500,
        "history": [],
    }
    assert insights_json(None) is None and insights_json({"price_level": "odd"}) is None


HOTEL_ARGS = {"city": "Lisbon", "checkin": "2027-06-10", "checkout": "2027-06-20"}


async def test_hotels_leave_out_rentals_and_repeats_and_use_the_stay_total(wire):
    page = load("hotels")
    rental = [p for p in page["properties"] if p["type"] != "hotel"]
    sent = wire(page, {**page, "pagination": {}})
    result = await SearchApiClient().search_hotels(**HOTEL_ARGS, min_stars=4, max_pages=3, sort="price")
    assert rental and result.total_results == len(page["properties"]) - len(rental)
    totals = [h.price_total for h in result.hotels]
    assert totals == sorted(totals) and result.error is None
    assert len(sent.requests) == 2 and sent.params["next_page_token"] == "page-2"
    assert (sent.params["hotel_class"], sent.params["property_type"]) == ("4,5", "hotel")


async def test_a_failed_later_hotel_page_keeps_the_first_and_says_so(wire):
    wire(load("hotels"), (429, {}))
    result = await SearchApiClient().search_hotels(**HOTEL_ARGS, max_pages=2, limit=1)
    assert len(result.hotels) == 1 and result.error
    wire((429, {}))
    with pytest.raises(SearchApiRateLimitError):
        await SearchApiClient().search_hotels(**HOTEL_ARGS)


# The Holiday Inn Munich - South, as SearchApi named it on 2027-01-01.
PICKED_TOKEN, PICKED = "ChgInujXld-oyobwARoLL2cvMXRkY2ZienAQAQ", "h2:1.17297527124201436190"
PICKED_PAGE = {"type": "hotel", "property_token": PICKED_TOKEN, "name": "Holiday Inn", "total_price": {"extracted_price": 410}}


async def test_a_picked_hotel_no_page_lists_is_asked_for_in_place_of_the_last_page(wire):
    page = {**load("hotels"), "pagination": {"next_page_token": "more"}}
    sent = wire(page, page, {"property": PICKED_PAGE})
    result = await SearchApiClient().search_hotels(**HOTEL_ARGS, max_pages=3, sort="price", picked=PICKED)
    assert [h.price_total for h in result.hotels if h.id == PICKED_TOKEN] == [Decimal(410)]
    assert len(sent.requests) == 3 and sent.params["property_token"] == "CgsInujXld-oyobwARAB"
    assert (sent.params["check_in_date"], sent.params["check_out_date"]) == ("2027-06-10", "2027-06-20")


@pytest.mark.parametrize(
    "answer", [{"property": {**PICKED_PAGE, "total_price": None}}, {"property": {**PICKED_PAGE, "property_token": "other"}}, {}]
)
async def test_a_picked_hotel_without_a_price_for_the_stay_stays_out(wire, answer):
    wire({**load("hotels"), "pagination": {}}, answer)
    result = await SearchApiClient().search_hotels(**HOTEL_ARGS, max_pages=3, picked=PICKED)
    assert result.hotels and result.error is None and "Holiday Inn" not in {h.name for h in result.hotels}


async def test_a_picked_hotel_that_is_listed_costs_no_search_of_its_own(wire):
    page = load("hotels")
    listed = {**page, "properties": [*page["properties"], PICKED_PAGE], "pagination": {"next_page_token": "more"}}
    sent = wire(listed, page, {**page, "pagination": {}})
    await SearchApiClient().search_hotels(**HOTEL_ARGS, max_pages=3, picked=PICKED)
    assert [r.url.params["engine"] for r in sent.requests] == ["google_hotels"] * 3


async def test_a_failed_question_about_the_picked_hotel_keeps_the_list_and_says_so(wire):
    wire({**load("hotels"), "pagination": {}}, (429, {}))
    result = await SearchApiClient().search_hotels(**HOTEL_ARGS, max_pages=3, picked=PICKED)
    assert result.hotels and result.error


async def test_rooms_come_with_stay_totals_cheapest_first(wire):
    sent = wire(load("rooms"))
    rooms = await SearchApiClient().list_rooms(hotel_id="hotel-1", checkin="2027-06-10", checkout="2027-06-17")
    assert "Deluxe Ocean View King 1 king bed · Breakfast included" in {r.title for r in rooms}
    assert rooms[0].price_total <= Decimal(2624)
    assert [r.price_total for r in rooms] == sorted(r.price_total for r in rooms)
    assert sent.params["engine"] == "google_hotels_property"


async def test_prices_for_other_nights_than_asked_are_refused(wire):
    stay = {"checkin": "2027-06-10", "checkout": "2027-06-17"}
    asked = {"check_in_date": "2027-06-10", "check_out_date": "2027-06-17"}
    wire({**load("rooms"), "search_parameters": asked})
    assert await SearchApiClient().list_rooms(hotel_id="hotel-1", **stay)
    sent = wire(*[{**load("rooms"), "search_parameters": {**asked, "check_out_date": "2027-06-18"}}] * 3)
    with pytest.raises(SearchApiTransientError, match="other hotel nights"):
        await SearchApiClient().list_rooms(hotel_id="hotel-1", **stay)
    assert sent.charged and sent.refunded == 0  # SearchApi bills an answer, whatever is in it.


def test_a_room_two_sellers_list_is_kept_once_at_its_lower_price():
    def offer(price):
        return {"rooms": [{"name": "Suite", "total_price": {"extracted_price": price}}, {"name": "No price"}]}

    [room] = parse_rooms({"property": {"featured_offers": [offer(300), offer(250), offer(280)]}})
    assert room.price_total == Decimal(250)


async def test_mock_prices_send_nothing_and_need_no_key(wire, monkeypatch):
    asked = wire()
    monkeypatch.setattr(settings, "mock_prices", True)
    monkeypatch.setattr(settings, "searchapi_key", "")
    client = SearchApiClient()
    trip = {"origin": "SFO", "destination": "CDG", "departure_date": "2027-06-15"}

    one_way = await client.search_flights(**trip, sort="price", limit=2)
    assert [f.carrier_code for f in one_way.flights] == ["FR", "IB"] and one_way.total_results == 10
    first = one_way.flights[1]
    # Arrives at 05:45 the next day.
    assert first.arrival_time.isoformat() == "2027-06-16T05:45:00" and first.duration_minutes == 885
    assert first.stops == 2 and first.price_amount > 0

    both_ways = await client.search_flights(**trip, return_date="2027-06-22", adults=2, max_stops="none")
    assert both_ways.is_round_trip and all(f.stops == 0 and f.return_stops is None for f in both_ways.flights)

    stay = {"city": "Paris", "checkin": "2027-06-15", "checkout": "2027-06-18"}
    hotels = await client.search_hotels(**stay, rooms=2)
    assert len(hotels.hotels) == 8 and all(h.price_total == h.price_per_night * 3 for h in hotels.hotels)
    assert len((await client.search_hotels(**stay, limit=2, offset=1)).hotels) == 2

    assert {one_way.provider, both_ways.provider, hotels.provider} == {"mock"}
    assert asked.requests == [] and asked.charged == 0


def test_a_fare_keeps_its_bags_and_googles_link():
    def fare(**extra):
        return parse_sellers({"booking_options": [{"book_with": "ANA", "price": 5, **extra}]}).fares[0]

    google = {"url": "https://www.google.com/travel/clk/f", "post_data": "u=1"}
    found = fare(baggage_prices=["1 free checked bags", "1st checked bag: 262", 4], booking_request=google)
    assert found.bags == ("1 free checked bag", "1st checked bag: $262")
    assert found.link == searchapi.BookingLink(google["url"], "u=1")
    assert fare(booking_request={**google, "url": "https://elsewhere.example/travel/"}).link is None
    assert fare(booking_request={"url": google["url"]}).link is None


async def test_hotel_sellers_cheapest_first_one_line_each(monkeypatch):
    def offer(source, total, **extra):
        return {"source": source, "total_price": {"extracted_price": total}, **extra}

    listed = [
        offer("B", 300, link="https://b.example/", num_guests=2, free_cancellation_until={"date": "Jun 15"}),
        offer("A", 250, tracking_link="https://www.google.com/x"),
        offer("B", 200, num_guests=1),
        offer("C", None),
        offer("D", 400, link="javascript:alert(1)"),
    ]
    client = SearchApiClient()
    asked = {}

    async def get(params):
        asked.update(params)
        return {"property": {"name": "Hotel Torbräu", "all_offers": listed}}

    monkeypatch.setattr(client, "_get", get)
    found = await client.list_hotel_sellers(hotel_id="H", checkin="2027-06-10", checkout="2027-06-15", adults=2)
    assert [(s.seller, s.price, s.link and s.link.url) for s in found] == [
        ("A", 250, "https://www.google.com/x"),
        ("B", 300, "https://b.example/"),
        ("D", 400, None),
    ]
    assert (found[1].free_cancellation_until, found[1].guests) == ("Jun 15", 2)
    assert {s.hotel for s in found} == {"Hotel Torbräu"}
    assert (asked["property_token"], asked["adults"]) == ("H", "2")


# --- The account's own count ---------------------------------------------------------


@pytest.mark.asyncio
async def test_the_accounts_own_count_is_read_without_a_search(wire):
    sent = wire(
        {
            "account": {"current_month_usage": 519, "monthly_allowance": 10_000, "remaining_searches": 9481},
            "subscription": {"period_start": "2026-12-29T22:21:28Z", "period_end": "2027-01-29T22:21:28Z"},
        }
    )
    use = await searchapi.account_use()
    assert (use.used, use.allowed) == (519, 10_000)
    assert (use.starts.isoformat(), use.ends.isoformat()) == ("2026-12-29T22:21:28+00:00", "2027-01-29T22:21:28+00:00")
    assert sent.requests[0].url.path == "/api/v1/me"
    assert sent.charged == 0


@pytest.mark.asyncio
async def test_the_accounts_own_count_fails_loudly_and_needs_a_key(wire, monkeypatch):
    wire((500, "down"))
    with pytest.raises(httpx.HTTPStatusError):
        await searchapi.account_use()
    monkeypatch.setattr(settings, "searchapi_key", "")
    assert await searchapi.account_use() is None


# -- price calendars and a limit on searches --------------------------------


async def test_a_flight_calendar_tells_no_flights_from_an_unknown_price(wire):
    calendar = [
        {"departure": "2027-10-01", "return": "2027-10-08", "price": 812, "is_lowest_price": True},
        {"departure": "2027-10-02", "return": "2027-10-09", "has_no_flights": True},
        {"departure": "2027-10-03", "return": "2027-10-10"},
        {"departure": "soon", "return": "2027-10-10", "price": 5},
    ]
    sent = wire({"calendar": calendar})
    block = Block(date(2027, 10, 1), date(2027, 10, 14), date(2027, 10, 8), date(2027, 10, 21))
    query = ticket_query(
        "round_trip", [("SFO", "MUC", block.depart_from), ("MUC", "SFO", block.return_from)],
        adults=2, cabin="economy", max_stops="none", airlines=["UA"],
    )  # fmt: skip
    assert await SearchApiClient("k").flight_calendar(query, block) == {
        (date(2027, 10, 1), date(2027, 10, 8)): Decimal(812),
        (date(2027, 10, 2), date(2027, 10, 9)): None,
    }
    assert sent.params == {
        "engine": "google_flights_calendar", "flight_type": "round_trip", "currency": "USD", "adults": "2",
        "travel_class": "economy", "departure_id": "SFO", "arrival_id": "MUC", "stops": "nonstop",
        "included_airlines": "UA", "separate_tickets": "1", "exclude_basic_economy": "true",
        "outbound_date": "2027-10-01", "outbound_date_start": "2027-10-01", "outbound_date_end": "2027-10-14",
        "return_date": "2027-10-08", "return_date_start": "2027-10-08", "return_date_end": "2027-10-21",
    }  # fmt: skip


async def test_a_hotel_calendar_reads_the_whole_stay_and_skips_days_without_a_price(wire):
    def stay(check_in, check_out, **more):
        return {"check_in_date": check_in, "check_out_date": check_out, **more}

    total = {"total_price": {"extracted_price": 1400.5}}
    sent = wire({"calendar": [
        stay("2027-10-01", "2027-10-08", price_per_night={"extracted_price": 200}, currency="USD", **total),
        stay("2027-10-02", "2027-10-09"),
        stay("2027-10-03", "2027-10-10", currency="EUR", **total),
        stay("2027-10-04", "2027-10-09", currency="USD", **total),
    ]})  # fmt: skip
    found = await SearchApiClient("k").hotel_calendar(
        hotel_id="tok", first=date(2027, 10, 1), last=date(2027, 10, 4), nights=7, adults=2
    )
    assert found == {date(2027, 10, 1): Decimal("1400.5")}
    assert sent.params == {
        "engine": "google_hotels_price_calendar", "property_token": "tok", "check_in_date_start": "2027-10-01",
        "check_in_date_end": "2027-10-04", "nights": "7", "adults": "2", "currency": "USD",
    }  # fmt: skip


async def test_a_limit_counts_repeats_and_stops_before_a_search_is_charged(wire):
    sent = wire((503, {}), (503, {}))
    whole = Searches(5)
    part = Searches(2, whole)
    with pytest.raises(SearchLimitReached):
        await SearchApiClient("k", searches=part).list_flights(ROUND_TRIP)
    assert (part.used, part.left, whole.left) == (2, 0, 3)
    assert len(sent.requests) == sent.charged == 2


def test_a_part_stops_when_the_whole_is_used_up():
    whole = Searches(1)
    Searches(3, whole).take()
    other = Searches(3, whole)
    with pytest.raises(SearchLimitReached):
        other.take()
    assert other.used == 0


async def test_an_empty_answer_stands_when_the_limit_refuses_asking_again(wire):
    sent = wire({"error": "Google Flights didn't return any results."})
    found = await SearchApiClient("k", searches=Searches(1)).list_flights(ROUND_TRIP)
    assert found.itineraries == () and len(sent.requests) == 1


async def test_a_search_the_app_limit_refuses_is_not_counted(wire):
    sent = wire(within=False)
    whole = Searches(5)
    with pytest.raises(GlobalBudgetExceeded):
        await SearchApiClient("k", searches=Searches(3, whole)).list_flights(ROUND_TRIP)
    assert (whole.used, sent.requests) == (0, [])


async def test_made_up_prices_never_pay_for_a_calendar(wire, monkeypatch):
    sent = wire()
    monkeypatch.setattr(settings, "mock_prices", True)
    day = date(2027, 10, 1)
    with pytest.raises(SearchApiNotConfigured):
        await SearchApiClient("k").flight_calendar(ROUND_TRIP, Block(day, day, day, day))
    with pytest.raises(SearchApiNotConfigured):
        await SearchApiClient("k").hotel_calendar(hotel_id="t", first=day, last=day, nights=3)
    assert sent.requests == []
