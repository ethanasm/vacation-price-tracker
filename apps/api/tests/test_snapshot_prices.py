"""Every reader of a snapshot's prices reports hotels as stay totals.

A snapshot stored before 2026-12-09 can hold a hotel offer priced at its nightly
rate, which then became the stored hotel minimum and total. These tests pin the
correction on each read path, not only the trip list and detail.
"""

import sys
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import pytest
from app.clients.fast_flights import FastFlightsClient
from app.clients.kiwi import KiwiClient
from app.clients.skiplagged import SkiplaggedClient
from app.models.price_snapshot import PriceSnapshot
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_purchase import TripPurchase
from app.routers.chat import _get_user_trips_for_context
from app.routers.sse import _format_snapshot_update, _get_user_trips_with_snapshots
from app.services import snapshot_prices as snapshot_prices_module
from app.services.excluded_offers import EMPTY_EXCLUSIONS, BoughtSide, Exclusions
from app.services.offers import parse_snapshot_offers
from app.services.snapshot_prices import filter_offers, snapshot_prices
from app.tools import GetTripDetailsTool, ListTripsTool

from tests.clients.ff_fixtures import page_html
from tests.clients.test_fast_flights import RETURN_PAGE as FF_RETURN_PAGE
from tests.clients.test_fast_flights import _as_direct as ff_as_direct
from tests.clients.test_fast_flights import _patch_fetch as ff_patch_fetch
from tests.clients.test_fast_flights import _ua_direct as ff_ua_direct
from tests.clients.test_kiwi import _itinerary as kiwi_itinerary
from tests.tools.test_trip_tools import create_test_trip, create_test_user


def mixed_basis_snapshot(trip_id: uuid.UUID | None = None) -> PriceSnapshot:
    """Stored hotel minimum $42 came from a nightly-only offer; the stay is $432.39."""
    return PriceSnapshot(
        trip_id=trip_id or uuid.uuid4(),
        flight_price=Decimal("317"),
        hotel_price=Decimal("42"),
        total_price=Decimal("359"),
        created_at=datetime.now(UTC),
        raw_data={
            "flights": {"data": []},
            "hotels": {
                "data": [
                    {"id": "kama", "name": "KAMA", "price": 432.385, "total_price": 432.385,
                     "rooms": [], "provider": "skiplagged"},
                    {"id": "pod", "name": "Pod", "price": 41.74, "rooms": [], "provider": "skiplagged"},
                ]
            },
        },
    )


def test_recomputed_hotel_price_is_rounded_to_cents():
    _, hotel, total = snapshot_prices(mixed_basis_snapshot())
    assert hotel == Decimal("432.39")
    assert total == Decimal("749.39")


def test_no_flight_and_only_nightly_hotels_leaves_everything_unpriced():
    snapshot = mixed_basis_snapshot()
    snapshot.flight_price = None
    snapshot.raw_data["hotels"]["data"] = snapshot.raw_data["hotels"]["data"][1:]
    assert snapshot_prices(snapshot) == (None, None, None)


def test_sse_price_update_uses_stay_total_prices():
    trip = type("TripStub", (), {"id": uuid.uuid4(), "name": "NYC"})()
    update = _format_snapshot_update(trip, mixed_basis_snapshot())
    assert update["hotel_price"] == "432.39"
    assert update["total_price"] == "749.39"
    assert update["flight_price"] == "317"


@pytest.mark.asyncio
async def test_list_trips_tool_reports_stay_total(test_session):
    user = await create_test_user(test_session, "stay-list@example.com")
    trip = await create_test_trip(test_session, user.id, "Stay List")
    test_session.add(mixed_basis_snapshot(trip.id))
    await test_session.commit()

    result = await ListTripsTool().execute({}, str(user.id), test_session)

    assert result.data["trips"][0]["current_price"] == 749.39


@pytest.mark.asyncio
async def test_get_trip_details_tool_history_uses_stay_totals(test_session):
    user = await create_test_user(test_session, "stay-detail@example.com")
    trip = await create_test_trip(test_session, user.id, "Stay Detail")
    test_session.add(mixed_basis_snapshot(trip.id))
    await test_session.commit()

    result = await GetTripDetailsTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    [point] = result.data["price_history"]
    assert point["hotel"] == 432.39
    assert point["total"] == 749.39


@pytest.mark.asyncio
async def test_chat_context_prices_use_stay_totals(test_session):
    user = await create_test_user(test_session, "stay-chat@example.com")
    trip = await create_test_trip(test_session, user.id, "Stay Chat")
    test_session.add(mixed_basis_snapshot(trip.id))
    await test_session.commit()

    _, prices, _, _ = await _get_user_trips_for_context(user.id, test_session)

    assert prices == {str(trip.id): 749.39}


# ---------------------------------------------------------------------------
# Prices without a trip's excluded offers
# ---------------------------------------------------------------------------

FLIGHT_A = "f1:2026-08-22:UA670"
FLIGHT_B = "f1:2026-08-22:UA672"
FLIGHT_C = "f1:2026-08-22:UA674"


def _kiwi_flight(price, number, out_date="2026-08-22"):
    """A one-way Kiwi offer keyed ``f1:<out_date>:<number>``."""
    departure = f"{out_date}T07:00:00"
    return {
        "provider": "kiwi",
        "id": f"kiwi-{number}",
        "price": price,
        "outbound": {
            "from": "SFO",
            "to": "HNL",
            "departureTime": departure,
            "segments": [{"carrier": "UA", "flightNumber": number, "departureTime": departure}],
        },
    }


def _stay_hotel(name, total):
    return {"id": name.lower(), "name": name, "price": total, "total_price": total,
            "rooms": [], "provider": "skiplagged"}


def _snapshot(flights, hotels, flight_price, hotel_price, total_price):
    return PriceSnapshot(
        trip_id=uuid.uuid4(),
        flight_price=flight_price,
        hotel_price=hotel_price,
        total_price=total_price,
        created_at=datetime.now(UTC),
        raw_data={"flights": {"data": flights}, "hotels": {"data": hotels}},
    )


def _two_flight_snapshot():
    """Flights $300 (A) and $350 (B); hotel $200 stored."""
    return _snapshot(
        [_kiwi_flight(300, "UA670"), _kiwi_flight(350, "UA672")],
        [_stay_hotel("Ritz", 200)],
        Decimal("300"), Decimal("200"), Decimal("500"),
    )


def test_no_exclusions_unchanged():
    plain = _two_flight_snapshot()
    stored = (plain.flight_price, plain.hotel_price, plain.total_price)
    assert snapshot_prices(plain) == stored
    assert snapshot_prices(plain, None) == stored
    assert snapshot_prices(plain, EMPTY_EXCLUSIONS) == stored
    # The nightly-hotel correction still applies with no exclusions.
    corrected = (Decimal("317"), Decimal("432.39"), Decimal("749.39"))
    assert snapshot_prices(mixed_basis_snapshot(), EMPTY_EXCLUSIONS) == corrected


def test_no_exclusions_never_parses_offers(monkeypatch):
    def fail(_raw):
        raise AssertionError("parsed offers without exclusions")

    monkeypatch.setattr(snapshot_prices_module, "parse_snapshot_offers", fail)
    snapshot_prices(_two_flight_snapshot(), EMPTY_EXCLUSIONS)
    snapshot_prices(_two_flight_snapshot(), Exclusions(flights=frozenset(), hotels=frozenset()))


def test_exclusions_parse_offers_once(monkeypatch):
    calls = []
    real = snapshot_prices_module.parse_snapshot_offers

    def counting(raw):
        calls.append(raw)
        return real(raw)

    monkeypatch.setattr(snapshot_prices_module, "parse_snapshot_offers", counting)
    exclusions = Exclusions(flights=frozenset({FLIGHT_A}), hotels=frozenset({"h1:ritz"}))
    snapshot_prices(_two_flight_snapshot(), exclusions)
    assert len(calls) == 1


def test_supplied_parsed_offers_are_used_instead_of_parsing(monkeypatch):
    exclusions = Exclusions(flights=frozenset({FLIGHT_A}), hotels=frozenset({"h1:ritz"}))
    expected = snapshot_prices(_two_flight_snapshot(), exclusions)
    snapshot = _two_flight_snapshot()
    parsed = parse_snapshot_offers(snapshot.raw_data)

    def fail(_raw):
        raise AssertionError("parsed offers again")

    monkeypatch.setattr(snapshot_prices_module, "parse_snapshot_offers", fail)
    assert snapshot_prices(snapshot, exclusions, parsed=parsed) == expected
    assert expected == (Decimal("350.00"), None, Decimal("350.00"))


def test_excluded_cheapest_flight_moves_to_next():
    exclusions = Exclusions(flights=frozenset({FLIGHT_A}))
    assert snapshot_prices(_two_flight_snapshot(), exclusions) == (
        Decimal("350.00"), Decimal("200"), Decimal("550.00"),
    )


def test_excluded_hotel_recomputes_stay_price():
    # The stored $42 came from a nightly-only offer; with KAMA removed the
    # cheapest stay left is the Ritz, and the nightly Pod stays ignored.
    snapshot = mixed_basis_snapshot()
    snapshot.raw_data["hotels"]["data"].append(_stay_hotel("The Ritz", 500.004))
    exclusions = Exclusions(hotels=frozenset({"h1:kama"}))
    assert snapshot_prices(snapshot, exclusions) == (
        Decimal("317"), Decimal("500.00"), Decimal("817.00"),
    )


def test_excluded_hotel_rounds_half_up_to_cents():
    snapshot = mixed_basis_snapshot()
    snapshot.raw_data["hotels"]["data"].append(_stay_hotel("The Ritz", 500.005))
    _, hotel, _ = snapshot_prices(snapshot, Exclusions(hotels=frozenset({"h1:kama"})))
    assert hotel == Decimal("500.01")


def test_all_flights_excluded_gives_none_flight():
    exclusions = Exclusions(flights=frozenset({FLIGHT_A, FLIGHT_B}))
    assert snapshot_prices(_two_flight_snapshot(), exclusions) == (None, Decimal("200"), Decimal("200"))


def test_everything_excluded_gives_no_prices():
    exclusions = Exclusions(flights=frozenset({FLIGHT_A, FLIGHT_B}), hotels=frozenset({"h1:ritz"}))
    assert snapshot_prices(_two_flight_snapshot(), exclusions) == (None, None, None)


def test_malformed_items_skipped_with_exclusions():
    # Missing data in stored offers: a non-dict item, an unpriced offer, an
    # unparseable price, and a cheaper offer with no flight number (no key, so
    # never excluded). None of it raises, and the unkeyed offer still prices.
    no_number = _kiwi_flight(320, None)
    no_number["outbound"]["segments"][0].pop("flightNumber")
    snapshot = _snapshot(
        [
            "not-an-offer",
            None,
            _kiwi_flight(0, "UA676"),
            _kiwi_flight("n/a", "UA678"),
            _kiwi_flight(300, "UA670"),
            no_number,
            _kiwi_flight(350, "UA672"),
        ],
        [_stay_hotel("Ritz", 200), 42, {"name": "Broken", "price": {"amount": "x"}}],
        Decimal("300"), Decimal("200"), Decimal("500"),
    )
    exclusions = Exclusions(flights=frozenset({FLIGHT_A}), hotels=frozenset({"h1:nowhere"}))
    flight, hotel, total = snapshot_prices(snapshot, exclusions)
    assert (flight, hotel, total) == (Decimal("320.00"), Decimal("200"), Decimal("520.00"))


def test_malformed_raw_data_with_exclusions_keeps_stored_prices():
    snapshot = _two_flight_snapshot()
    snapshot.raw_data = {"flights": "garbage", "hotels": ["not", "a", "section"]}
    exclusions = Exclusions(flights=frozenset({FLIGHT_A}), hotels=frozenset({"h1:ritz"}))
    assert snapshot_prices(snapshot, exclusions) == (Decimal("300"), Decimal("200"), Decimal("500"))
    snapshot.raw_data = None
    assert snapshot_prices(snapshot, exclusions) == (Decimal("300"), Decimal("200"), Decimal("500"))


def test_flight_exclusions_leave_hotel_column_untouched():
    # The stored hotel column ($199.99) differs from the parsed minimum ($200);
    # a flight removal must not recompute the hotel side.
    snapshot = _two_flight_snapshot()
    snapshot.hotel_price = Decimal("199.99")
    snapshot.total_price = Decimal("499.99")
    flight, hotel, total = snapshot_prices(snapshot, Exclusions(flights=frozenset({FLIGHT_A})))
    assert hotel == Decimal("199.99")
    assert (flight, total) == (Decimal("350.00"), Decimal("549.99"))


def test_flight_exclusions_keep_nightly_hotel_correction():
    snapshot = mixed_basis_snapshot()
    snapshot.raw_data["flights"]["data"] = [_kiwi_flight(317, "UA670"), _kiwi_flight(400, "UA672")]
    exclusions = Exclusions(flights=frozenset({FLIGHT_A}))
    assert snapshot_prices(snapshot, exclusions) == (
        Decimal("400.00"), Decimal("432.39"), Decimal("832.39"),
    )


def test_exclusion_absent_from_snapshot_keeps_stored_price():
    # This day's stored flight column ($299.99) differs from the parsed
    # minimum ($300): recomputing a day the removal doesn't touch would move it.
    snapshot = _two_flight_snapshot()
    snapshot.flight_price = Decimal("299.99")
    snapshot.total_price = Decimal("499.99")
    exclusions = Exclusions(flights=frozenset({FLIGHT_C}), hotels=frozenset({"h1:elsewhere"}))
    assert snapshot_prices(snapshot, exclusions) == (Decimal("299.99"), Decimal("200"), Decimal("499.99"))


def test_filter_offers_drops_excluded_keeps_unkeyed():
    flights, hotels = parse_snapshot_offers({
        "flights": {"data": [_kiwi_flight(300, "UA670"), _kiwi_flight(350, "UA672")]},
        "hotels": {"data": [_stay_hotel("Ritz", 200), _stay_hotel("KAMA", 300)]},
    })
    flights[1].stable_key = None
    assert filter_offers(flights, frozenset({FLIGHT_A})) == [flights[1]]
    assert filter_offers(hotels, frozenset({"h1:kama"})) == [hotels[0]]
    assert filter_offers(hotels, frozenset()) == hotels


# ---------------------------------------------------------------------------
# Parity: the parsed minimum equals the worker's stored minimum
# ---------------------------------------------------------------------------
# A removal recomputes a side from parsed offers, while untouched days keep
# the worker's stored column. These pin, per provider, that the two agree on
# realistic stored offers built by the real client normalizers and the
# worker's own offer-dict and min-price code, so a removal's day doesn't
# shift for reasons other than the removal.

_WORKER_ROOT = Path(__file__).resolve().parents[2] / "worker"
if str(_WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(_WORKER_ROOT))

from worker.activities.price_check import (  # noqa: E402
    _extract_min_price as worker_min_price,
)
from worker.activities.price_check import (  # noqa: E402
    _flight_to_offer_dict as worker_offer_dict,
)


def _skiplagged_card(trip_id, amount, return_departure="2026-08-29T10:00:00-10:00"):
    return {
        "type": "FlightCard",
        "id": f"SFO-HNL-2026-08-22-2026-08-29-trip={trip_id}",
        "airlines": "United Airlines",
        "departure": {"airport": "SFO", "dateTime": "2026-08-22T07:00:00-07:00"},
        "arrival": {"airport": "HNL", "dateTime": "2026-08-22T10:10:00-10:00"},
        "duration": "6h 10m",
        "layovers": 0,
        "price": {"amount": amount, "currency": "USD"},
        "deepLink": "https://skiplagged.com/flights/test",
        "returnFlight": {
            "departure": {"airport": "HNL", "dateTime": return_departure},
            "arrival": {"airport": "SFO", "dateTime": "2026-08-29T18:20:00-07:00"},
            "duration": "5h 20m",
        },
    }


def _skiplagged_flights():
    content = {
        "flights": [
            _skiplagged_card("UA670,UA555", 412.37),
            _skiplagged_card("UA1234-UA22,UA555", 389.5),
            _skiplagged_card("AS3361,AS3360", 0),  # degraded, unpriced
            _skiplagged_card("HA11,HA12", 401),
        ],
        "pagination": {"totalAvailable": 4, "hasMoreResults": False},
    }
    result, _ = SkiplaggedClient()._parse_flights_response(
        content, "SFO", "HNL", "2026-08-22", "2026-08-29"
    )
    return result.flights


def _kiwi_flights():
    response = {
        "itineraries": [
            kiwi_itinerary(price=412, itinerary_id="a_0|a_1"),
            kiwi_itinerary(price=187, outbound_stops=1, itinerary_id="b_0|b_1"),
            kiwi_itinerary(price=233, inbound_stops=1, itinerary_id="c_0|c_1"),
        ]
    }
    return KiwiClient()._parse_flights_response(response, "USD", round_trip=True)


async def _fast_flights_flights():
    outbound_page = page_html(best=[ff_as_direct(1585)], other=[ff_ua_direct(1815)])

    def fetcher(query, proxy=None):
        return FF_RETURN_PAGE if query.flight_data[0].from_airport.airport == "OGG" else outbound_page

    with ff_patch_fetch(side_effect=fetcher):
        result = await FastFlightsClient(proxy=None).search_flights_all(
            "SFO", "OGG", "2026-12-11", return_date="2026-12-18"
        )
    return result.flights


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["skiplagged", "kiwi", "fast_flights"])
async def test_parsed_min_matches_stored_min_per_provider(provider):
    if provider == "skiplagged":
        flights = _skiplagged_flights()
    elif provider == "kiwi":
        flights = _kiwi_flights()
    else:
        flights = await _fast_flights_flights()
    assert len(flights) >= 2

    stored_items = [worker_offer_dict(flight) for flight in flights]
    stored_min = worker_min_price(stored_items)
    parsed, _ = parse_snapshot_offers({"flights": {"provider": provider, "data": stored_items}})

    # Every priced stored offer parses and keys.
    assert len(parsed) == len([i for i in stored_items if worker_min_price([i]) is not None])
    assert all(offer.stable_key for offer in parsed)
    assert stored_min is not None
    assert min(offer.price for offer in parsed) == stored_min


# ---------------------------------------------------------------------------
# The other readers (SSE, chat context, chat tools) skip removed offers
# ---------------------------------------------------------------------------


async def _trip_with_removed_flight(test_session, email: str):
    """A trip whose latest check has flights A $300 / B $350, with A removed."""
    user = await create_test_user(test_session, email)
    trip = await create_test_trip(test_session, user.id, "Removal")
    snapshot = _two_flight_snapshot()
    snapshot.trip_id = trip.id
    test_session.add(snapshot)
    test_session.add(TripExcludedOffer(trip_id=trip.id, kind="flight", offer_key=FLIGHT_A, label="A"))
    await test_session.commit()
    return user, trip


def test_sse_price_update_ignores_excluded_offers():
    trip = type("TripStub", (), {"id": uuid.uuid4(), "name": "NYC"})()
    update = _format_snapshot_update(trip, _two_flight_snapshot(), Exclusions(flights=frozenset({FLIGHT_A})))
    assert update["flight_price"] == "350.00"
    assert update["total_price"] == "550.00"


@pytest.mark.asyncio
async def test_sse_stream_ignores_excluded_offers(test_session):
    user, trip = await _trip_with_removed_flight(test_session, "sse-removed@example.com")

    [update] = await _get_user_trips_with_snapshots(test_session, user.id)

    assert update["trip_id"] == str(trip.id)
    assert update["flight_price"] == "350.00"
    assert update["total_price"] == "550.00"


@pytest.mark.asyncio
async def test_chat_context_ignores_excluded_offers(test_session):
    user, trip = await _trip_with_removed_flight(test_session, "chat-removed@example.com")
    other = await create_test_trip(test_session, user.id, "Untouched")
    plain = _two_flight_snapshot()
    plain.trip_id = other.id
    test_session.add(plain)
    await test_session.commit()

    _, prices, _, _ = await _get_user_trips_for_context(user.id, test_session)

    assert prices == {str(trip.id): 550.0, str(other.id): 500.0}


@pytest.mark.asyncio
async def test_list_trips_tool_ignores_excluded_offers(test_session):
    user, _ = await _trip_with_removed_flight(test_session, "list-removed@example.com")

    result = await ListTripsTool().execute({}, str(user.id), test_session)

    assert result.data["trips"][0]["current_price"] == 550.0


@pytest.mark.asyncio
async def test_get_trip_details_tool_ignores_excluded_offers(test_session):
    user, trip = await _trip_with_removed_flight(test_session, "detail-removed@example.com")

    result = await GetTripDetailsTool().execute({"trip_id": str(trip.id)}, str(user.id), test_session)

    [point] = result.data["price_history"]
    assert point["flight"] == 350.0
    assert point["total"] == 550.0


# ---------------------------------------------------------------------------
# A bought side is absent from a trip's prices
# ---------------------------------------------------------------------------


def _bought(kind: str, price: str = "512") -> BoughtSide:
    return BoughtSide(
        id=uuid.uuid4(),
        kind=kind,  # type: ignore[arg-type]
        price=Decimal(price),
        purchased_on=date(2026, 8, 1),
        label=kind,
        offer_key=None,
        created_at=datetime(2026, 8, 1, tzinfo=UTC),
    )


def _no_parse(monkeypatch):
    def fail(_raw):
        raise AssertionError("parsed offers for a purchase alone")

    monkeypatch.setattr(snapshot_prices_module, "parse_snapshot_offers", fail)


def test_flights_bought_leaves_only_the_hotel(monkeypatch):
    _no_parse(monkeypatch)
    prices = snapshot_prices(_two_flight_snapshot(), Exclusions(bought=(_bought("flight"),)))
    assert prices == (None, Decimal("200"), Decimal("200"))


def test_hotel_bought_leaves_only_flights(monkeypatch):
    _no_parse(monkeypatch)
    prices = snapshot_prices(_two_flight_snapshot(), Exclusions(bought=(_bought("hotel"),)))
    assert prices == (Decimal("300"), None, Decimal("300"))


def test_both_bought_leaves_no_prices(monkeypatch):
    _no_parse(monkeypatch)
    exclusions = Exclusions(bought=(_bought("flight"), _bought("hotel")))
    assert snapshot_prices(_two_flight_snapshot(), exclusions) == (None, None, None)


def test_flights_bought_on_a_flights_only_snapshot_leaves_nothing(monkeypatch):
    # A check that priced flights but found no hotel: buying the flights
    # leaves no side priced, not a total that still counts the flights.
    _no_parse(monkeypatch)
    snapshot = _snapshot([_kiwi_flight(300, "UA670")], [], Decimal("300"), None, Decimal("300"))
    assert snapshot_prices(snapshot, Exclusions(bought=(_bought("flight"),))) == (None, None, None)


def test_bought_side_with_nightly_hotel_correction(monkeypatch):
    # The remaining hotel keeps its stay-total correction.
    _no_parse(monkeypatch)
    prices = snapshot_prices(mixed_basis_snapshot(), Exclusions(bought=(_bought("flight"),)))
    assert prices == (None, Decimal("432.39"), Decimal("432.39"))


def test_bought_side_applies_when_removed_offers_touch_nothing():
    # A removed key absent from this snapshot takes the early "nothing
    # recomputed" path; the bought side must still be dropped.
    exclusions = Exclusions(flights=frozenset({FLIGHT_C}), bought=(_bought("hotel"),))
    assert snapshot_prices(_two_flight_snapshot(), exclusions) == (Decimal("300"), None, Decimal("300"))


def test_flights_bought_with_removed_hotel():
    snapshot = _snapshot(
        [_kiwi_flight(300, "UA670")],
        [_stay_hotel("Ritz", 200), _stay_hotel("Pod", 260)],
        Decimal("300"), Decimal("200"), Decimal("500"),
    )
    exclusions = Exclusions(hotels=frozenset({"h1:ritz"}), bought=(_bought("flight"),))
    assert snapshot_prices(snapshot, exclusions) == (None, Decimal("260.00"), Decimal("260.00"))


def test_hotel_bought_with_removed_flight():
    exclusions = Exclusions(flights=frozenset({FLIGHT_A}), bought=(_bought("hotel"),))
    assert snapshot_prices(_two_flight_snapshot(), exclusions) == (Decimal("350.00"), None, Decimal("350.00"))


def test_sse_price_update_drops_a_bought_side():
    trip = type("TripStub", (), {"id": uuid.uuid4(), "name": "NYC"})()
    update = _format_snapshot_update(trip, _two_flight_snapshot(), Exclusions(bought=(_bought("flight"),)))
    assert update["flight_price"] is None
    assert update["hotel_price"] == "200"
    assert update["total_price"] == "200"


@pytest.mark.asyncio
async def test_chat_context_drops_a_bought_side(test_session):
    user = await create_test_user(test_session, "chat-bought@example.com")
    trip = await create_test_trip(test_session, user.id, "Bought")
    snapshot = _two_flight_snapshot()
    snapshot.trip_id = trip.id
    test_session.add(snapshot)
    test_session.add(
        TripPurchase(trip_id=trip.id, kind="flight", price=Decimal("512"), purchased_on=date(2026, 8, 1), label="UA")
    )
    await test_session.commit()

    _, prices, _, _ = await _get_user_trips_for_context(user.id, test_session)

    assert prices == {str(trip.id): 200.0}


@pytest.mark.asyncio
async def test_chat_context_returns_the_trip_purchases(test_session):
    user = await create_test_user(test_session, "chat-purchases@example.com")
    trip = await create_test_trip(test_session, user.id, "Bought Context")
    other = await create_test_trip(test_session, user.id, "Nothing Bought")
    test_session.add(
        TripPurchase(trip_id=trip.id, kind="hotel", price=Decimal("900"), purchased_on=date(2026, 8, 2), label="Ritz")
    )
    await test_session.commit()

    _, _, purchases, _ = await _get_user_trips_for_context(user.id, test_session)

    [side] = purchases[str(trip.id)]
    assert (side.kind, side.price, side.purchased_on) == ("hotel", Decimal("900"), date(2026, 8, 2))
    assert str(other.id) not in purchases


@pytest.mark.asyncio
async def test_sse_stream_drops_a_bought_side(test_session):
    user = await create_test_user(test_session, "sse-bought@example.com")
    trip = await create_test_trip(test_session, user.id, "SSE Bought")
    snapshot = _two_flight_snapshot()
    snapshot.trip_id = trip.id
    test_session.add(snapshot)
    test_session.add(
        TripPurchase(trip_id=trip.id, kind="flight", price=Decimal("512"), purchased_on=date(2026, 8, 1), label="UA")
    )
    await test_session.commit()

    [update] = await _get_user_trips_with_snapshots(test_session, user.id)

    assert update["flight_price"] is None
    assert update["total_price"] == "200"
