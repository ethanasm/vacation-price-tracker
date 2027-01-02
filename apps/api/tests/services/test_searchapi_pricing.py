"""Walking a ticket through SearchApi's lists, and the sweep that prices other combinations."""

import asyncio
from dataclasses import replace
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.clients.searchapi import (
    FlightList,
    FlightQuery,
    Itinerary,
    SearchApiTransientError,
    Segment,
    SellerFare,
    SellerList,
    Slice,
)
from app.core.errors import GlobalBudgetExceeded
from app.services.fare_rules import FareRule
from app.services.searchapi_pricing import SearchApiMismatch, price_ticket, ticket_fares
from app.services.searchapi_sweep import Sweep

DAYS = ("2027-06-10", "2027-06-15", "2027-06-20")
AIRPORTS = ("SFO", "LHR", "FCO", "SFO")


def key(leg: int, flight: str) -> str:
    return f"{DAYS[leg]}:{flight}"


def query(legs: int) -> FlightQuery:
    kind = {1: "one_way", 2: "round_trip", 3: "multi_city"}[legs]
    ends = ("SFO", "LHR", "SFO") if legs == 2 else AIRPORTS
    return FlightQuery(kind, tuple(Slice(ends[i], ends[i + 1], DAYS[i]) for i in range(legs)))  # type: ignore[arg-type]


class Google:
    """``fares`` maps a full combination ("UA1/UA2") to its seated airline price; lists show ``discount`` less."""

    def __init__(self, fares: dict[str, int | None], discount: int = 0):
        self.fares, self.discount = fares, discount
        self.lists: list[str] = []
        self.lookups: list[str] = []
        self.wrong: list[int] = []
        self.fail: set[str] = set()

    async def list_flights(self, query, token=None):
        before = token or ""
        self.lists.append(before)
        if before in self.fail:
            raise SearchApiTransientError("down")
        depth = len(before.split("/")) if before else 0
        prices: dict[str, int] = {}
        for combo, price in self.fares.items():
            if before and not combo.startswith(before + "/"):
                continue
            start = "/".join(combo.split("/")[: depth + 1])
            prices[start] = min(prices.get(start, 10**6), (price or 900) - self.discount)
        extra = self.wrong.pop(0) if before and self.wrong else 0
        return FlightList(
            tuple(
                Itinerary((self._segment(query, depth, start),), Decimal(price + extra), 300, start)
                for start, price in prices.items()
            )
        )

    @staticmethod
    def _segment(query, depth, start):
        leg = query.slices[depth]
        flight = start.split("/")[-1]
        at = f"{leg.depart_date}T10:00:00"
        return Segment("UA", flight, "United", leg.origin, leg.destination, at, at, 300)

    def _flights(self, query, token):
        parts = token.split("/")
        return tuple(self._segment(query, i, "/".join(parts[: i + 1])) for i in range(len(parts)))

    async def list_sellers(self, query, token):
        self.lookups.append(token)
        if token in self.fail:
            raise SearchApiTransientError("down")
        price = self.fares[token]
        flights = self._flights(query, token)
        if price is None:
            return SellerList(flights, (SellerFare("Agency", Decimal(700)),))
        return SellerList(flights, (SellerFare("United", Decimal(price), "Economy", ("Free seat selection",)),))


async def test_a_one_way_looks_up_the_cheapest_until_none_left_can_beat_it():
    google = Google({"UA1": 300, "UA2": 310, "UA3": 500}, discount=5)
    priced = await price_ticket(google, query(1), [None], positions=[0])
    assert (priced.price.price, priced.price.status, priced.price.basis, priced.price.picks_key) == (300, "ok", "cheapest", "")
    assert google.lookups == ["UA1"]
    assert priced.fares == {key(0, "UA1"): "300", "": "300"}
    assert [o["price_kind"] for o in priced.boards[0]] == ["one_way"] * 3
    assert priced.fare is not None and priced.fare["seller"] == "United"


async def test_a_dearer_fare_with_a_seat_moves_the_price_to_the_next_flight():
    google = Google({"UA1": 300, "UA2": 310, "UA3": 320, "UA4": 330})
    real = google.list_sellers

    async def dear_first(query, token):
        found = await real(query, token)
        return found if token != "UA1" else SellerList(found.segments, (SellerFare("United", Decimal(450)),))

    google.list_sellers = dear_first  # type: ignore[method-assign]
    priced = await price_ticket(google, query(1), [None], positions=[0])
    assert priced.price.price == 310 and google.lookups == ["UA1", "UA2", "UA3"]
    assert priced.fares == {key(0, "UA1"): "450", key(0, "UA2"): "310", key(0, "UA3"): "320", "": "310"}


async def test_a_round_trip_follows_the_pick_and_prices_the_pair():
    google = Google({"UA1/UA8": 900, "UA1/UA9": 950, "UA2/UA8": 800})
    picks = [key(0, "UA1"), key(1, "UA9")]
    priced = await price_ticket(google, query(2), picks, positions=[0, 1])
    assert (priced.price.price, priced.price.basis, priced.price.picks_key) == (950, "picked", "|".join(picks))
    assert google.lists == ["", "UA1"] and google.lookups == ["UA1/UA9"]
    outbound, returns = priced.boards
    assert {o["price_kind"] for o in outbound} == {"from"} and {o["price_kind"] for o in returns} == {"total"}
    assert returns[0]["assumes"] == {"0": key(0, "UA1")}
    assert priced.fares == {"|".join(picks): "950"}


async def test_an_open_return_saves_the_price_for_every_question_it_answers():
    google = Google({"UA1/UA8/UA5": 900, "UA2/UA8/UA5": 1000})
    priced = await price_ticket(google, query(3), [None, None, None], positions=[0, 1, 2])
    a, b, c = key(0, "UA1"), key(1, "UA8"), key(2, "UA5")
    assert priced.price.cheapest_price == 900
    assert set(priced.fares) == {"", f"{a}|-|-", f"{a}|{b}|-", f"{a}|{b}|{c}"}
    assert priced.boards[2][0]["assumes"] == {"0": a, "1": b}


@pytest.mark.parametrize(("picks", "boards"), [(["2027-06-10:XX1", None], [2, 0]), ([None, "2027-06-15:XX1"], [2, 1])])
async def test_a_pick_google_does_not_list_is_not_replaced(picks, boards):
    google = Google({"UA1/UA8": 900, "UA2/UA8": 950})
    priced = await price_ticket(google, query(2), picks, positions=[0, 1])
    assert priced.price.status == "pick_not_found" and priced.price.price is None
    assert [len(b) for b in priced.boards] == boards and google.lookups == []


async def test_flights_sold_only_at_fares_the_trip_leaves_out_say_so():
    google = Google({"UA1/UA8": None, "UA1/UA9": None})
    priced = await price_ticket(google, query(2), [None, None], positions=[0, 1])
    assert priced.price.status == "no_fare" and priced.left_out_price == 700
    assert priced.fare is not None and priced.fare["seller"] == "Agency"
    allowed = await price_ticket(google, query(2), [None, None], positions=[0, 1], rule=FareRule(False, True))
    assert allowed.price.price == 700


async def test_an_open_ticket_moves_on_from_a_first_flight_only_agencies_sell():
    google = Google({"UA1/UA8": None, "UA2/UA8": 920, "UA3/UA8": 930})
    priced = await price_ticket(google, query(2), [None, None], positions=[0, 1])
    assert (priced.price.status, priced.price.price) == ("ok", 920)
    assert priced.priced_keys == (key(0, "UA2"), key(1, "UA8"))
    assert google.lists == ["", "UA1", "UA2"]  # The first list is not paid for twice.
    # A picked return keeps the pick; a picked outbound has nothing to move on to.
    assert (await price_ticket(google, query(2), [None, key(1, "UA8")], positions=[0, 1])).price.price == 920
    assert (await price_ticket(google, query(2), [key(0, "UA1"), None], positions=[0, 1])).price.status == "no_fare"


async def test_only_so_many_first_flights_are_tried():
    google = Google({f"UA{i}/UA8": None for i in range(1, 6)})
    assert (await price_ticket(google, query(2), [None, None], positions=[0, 1])).price.status == "no_fare"
    assert google.lists == ["", "UA1", "UA2", "UA3"]


@pytest.mark.parametrize("wrong", ["from", "to"])
@pytest.mark.parametrize("leg", [0, 1])
async def test_flights_between_other_airports_are_left_out(caplog, leg, wrong):
    """The first listed flight of the leg is cheaper and goes elsewhere. The same numbers sold elsewhere are no price either."""
    google = Google({"UA1/UA8": 800, "UA2/UA9": 900} if leg == 0 else {"UA1/UA8": 800, "UA1/UA9": 900})
    lists, sellers = google.list_flights, google.list_sellers
    moved = {"origin": "OAK"} if wrong == "from" else {"destination": "OAK"}

    async def listed(query, token=None):
        found = await lists(query, token)
        if bool(token) != bool(leg):
            return found
        first, *rest = found.itineraries
        return replace(found, itineraries=(replace(first, segments=(replace(first.segments[0], **moved),)), *rest))

    google.list_flights = listed  # type: ignore[method-assign]
    price = (await price_ticket(google, query(2), [None, None], positions=[0, 1])).price
    assert (price.status, price.price) == ("ok", 900)
    assert "searchapi.airports_mismatch" in [getattr(record, "event", None) for record in caplog.records]

    async def sold(query, token):
        found = await sellers(query, token)
        segments = list(found.segments)
        segments[leg] = replace(segments[leg], **moved)
        return replace(found, segments=tuple(segments))

    google.list_flights, google.list_sellers = lists, sold  # type: ignore[method-assign]
    with pytest.raises(SearchApiMismatch):
        await ticket_fares(google, query(2), [key(0, "UA1"), key(1, "UA8")], FareRule())


async def test_a_stop_on_the_way_is_fine():
    google = Google({"UA1/UA8": 800})
    lists = google.list_flights

    async def via(query, token=None):
        found = await lists(query, token)
        [flight] = found.itineraries
        [whole] = flight.segments
        stops = (replace(whole, destination="ORD"), replace(whole, origin="ORD", designator="UA77", carrier="UA"))
        return replace(found, itineraries=(replace(flight, segments=stops),))

    google.list_flights = via  # type: ignore[method-assign]
    google.list_sellers = AsyncMock(side_effect=lambda *_: SellerList((), (SellerFare("United", Decimal(800)),)))  # type: ignore[method-assign]
    fares = await ticket_fares(google, query(2), [f"{key(0, 'UA1')},UA77", f"{key(1, 'UA8')},UA77"], FareRule())
    assert fares


async def test_sellers_of_other_flights_are_not_a_price():
    google = Google({"UA1/UA8": 900})
    real = google.list_sellers

    async def other(query, token):
        found = await real(query, token)
        return SellerList((found.segments[0], replace(found.segments[1], designator="UA99")), found.fares)

    google.list_sellers = other  # type: ignore[method-assign]
    with pytest.raises(SearchApiMismatch):
        await price_ticket(google, query(2), [None, None], positions=[0, 1])


async def test_a_return_list_that_contradicts_the_outbound_is_asked_again():
    google = Google({"UA1/UA8": 900})
    google.wrong = [6000]
    priced = await price_ticket(google, query(2), [None, None], positions=[0, 1])
    assert priced.price.price == 900 and google.lists == ["", "UA1", "", "UA1"]


async def test_a_contradiction_two_walks_agree_on_is_believed_and_one_they_do_not_fails():
    google = Google({"UA1/UA8": 900})
    google.wrong = [6000, 6010]
    assert (await price_ticket(google, query(2), [None, None], positions=[0, 1])).price.status == "ok"
    google.wrong = [6000, 9000, 14000]
    assert (await price_ticket(google, query(2), [None, None], positions=[0, 1])).price.status == "failed"


async def test_removed_flights_are_skipped_and_an_empty_list_fails():
    google = Google({"UA1/UA8": 900, "UA2/UA8": 950})
    removed = frozenset({f"f1:{key(0, 'UA1')}|rt"})
    priced = await price_ticket(google, query(2), [None, None], positions=[0, 1], excluded=removed)
    assert priced.price.price == 950
    assert (await price_ticket(Google({}), query(1), [None], positions=[0])).price.status == "failed"


async def test_one_failed_lookup_is_passed_over_and_all_failed_is_an_error():
    google = Google({"UA1": 300, "UA2": 310})
    google.fail = {"UA1"}
    assert (await price_ticket(google, query(1), [None], positions=[0])).price.price == 310
    google.fail = {"UA1", "UA2"}
    with pytest.raises(SearchApiTransientError):
        await price_ticket(google, query(1), [None], positions=[0])


# --- the sweep ---------------------------------------------------------------


async def yes() -> bool:
    return True


def sweep(google, legs=2, picks=None, limit=50, **kw) -> Sweep:
    fields = {"excluded": frozenset(), "rule": FareRule(), "may_search": yes, **kw}
    return Sweep(google, query(legs), picks or [None] * legs, range(legs), limit=limit, **fields)


async def collect(run: Sweep) -> dict[str, str]:
    found: dict[str, str] = {}
    async for fares in run.run():
        found |= fares
    return found


async def test_the_sweep_prices_every_combination_when_it_can_afford_to():
    google = Google({"UA1/UA8": 900, "UA1/UA9": 950, "UA2/UA8": 800})
    run = sweep(google)
    found = await collect(run)
    a, b, x, y = key(0, "UA1"), key(0, "UA2"), key(1, "UA8"), key(1, "UA9")
    assert found == {f"{a}|{x}": "900", f"{a}|{y}": "950", f"{b}|{x}": "800", f"{a}|-": "900", f"{b}|-": "800"}
    assert (run.searches, run.priced, run.stopped) == (6, 3, None)


async def test_the_sweep_starts_with_the_picks_and_stops_at_its_limit():
    fares = {f"UA{i}/UA9{j}": 100 * i + j for i in range(1, 7) for j in range(5)}
    google = Google(fares)
    run = sweep(google, picks=[key(0, "UA6"), None], limit=9)
    found = await collect(run)
    assert run.searches == 9 and run.stopped == "limit"
    assert google.lists[1] == "UA6" and f"{key(0, 'UA6')}|{key(1, 'UA90')}" in found


async def test_an_open_return_is_saved_at_its_cheapest_whatever_was_looked_up_first():
    fares = {"UA1/UA7": 700, "UA1/UA8": 710, "UA1/UA9": 1000}
    a = key(0, "UA1")
    found = await collect(sweep(Google(fares), picks=[a, key(1, "UA9")]))
    assert found[f"{a}|-"] == "700"

    slow = Google(fares)
    real = slow.list_sellers

    async def cheapest_last(query, token):
        await asyncio.sleep(0.02 if token == "UA1/UA7" else 0)
        return await real(query, token)

    slow.list_sellers = cheapest_last  # type: ignore[method-assign]
    assert (await collect(sweep(slow)))[f"{a}|-"] == "700"

    broken = Google(fares)
    broken.fail = {"UA1/UA7"}
    found = await collect(sweep(broken))
    assert f"{a}|-" not in found and found[f"{a}|{key(1, 'UA8')}"] == "710"


async def test_the_sweep_leaves_the_days_reserve_and_a_spent_budget_alone():
    async def no() -> bool:
        return False

    google = Google({"UA1/UA8": 900})
    run = sweep(google, may_search=no)
    assert await collect(run) == {} and run.stopped == "budget" and google.lists == []

    async def refuse(_query, _token=None):
        raise GlobalBudgetExceeded("spent")

    google.list_flights = refuse  # type: ignore[method-assign]
    run = sweep(google)
    assert await collect(run) == {} and run.stopped == "budget"


async def test_the_sweep_gives_up_after_repeated_failures_and_skips_contradictions():
    google = Google({f"UA{i}/UA9": 100 * i for i in range(1, 9)})
    google.fail = {f"UA{i}" for i in range(1, 9)}
    run = sweep(google)
    assert await collect(run) == {} and run.stopped == "failures"
    google = Google({"UA1/UA8": 900})
    google.wrong = [5000]
    run = sweep(google)
    assert await collect(run) == {} and run.failed == 1


async def test_the_sweep_skips_removed_flights_and_raises_what_it_does_not_know():
    google = Google({"UA1/UA8": 900, "UA2/UA8": 950})
    removed = frozenset({f"f1:{key(0, 'UA1')}|rt"})
    assert all(k.startswith(key(0, "UA2")) for k in await collect(sweep(google, excluded=removed)))

    async def broken(_query, _token=None):
        raise RuntimeError("bug")

    google.list_flights = broken  # type: ignore[method-assign]
    with pytest.raises(RuntimeError):
        await collect(sweep(google))


async def test_every_fare_for_the_flights_shown_or_none_when_one_is_gone():
    google = Google({"UA1/UA8": 900, "UA1/UA9": 950})
    [option] = await ticket_fares(google, query(2), [key(0, "UA1"), key(1, "UA9")], FareRule())
    assert (option.offer.price, option.tracked, option.fits) == (950, True, True)
    assert google.lists == ["", "UA1"] and google.lookups == ["UA1/UA9"]
    assert await ticket_fares(google, query(2), [key(0, "UA1"), key(1, "UA7")], FareRule()) is None
    assert await ticket_fares(google, query(2), [], FareRule()) is None
    assert google.lookups == ["UA1/UA9"]


async def test_the_flights_on_the_chart_are_looked_up_right_after_the_picks():
    fares = {f"UA{i}/UA9{j}": 100 * i + j for i in range(1, 7) for j in range(5)}
    compared = [(key(0, "UA5"), key(1, "UA94"))]
    run = sweep(Google(fares), picks=[key(0, "UA6"), key(1, "UA93")], limit=9, compared=compared)
    found = await collect(run)
    assert {f"{key(0, 'UA6')}|{key(1, 'UA93')}", "|".join(compared[0])} <= found.keys()
    assert run.searches == 9 and run.flights[compared[0][1]]["departure_time"]
    # Without a place on the chart they wait behind everything that keeps one of the picks.
    other = sweep(Google(fares), picks=[key(0, "UA6"), key(1, "UA93")], limit=9)
    assert "|".join(compared[0]) not in await collect(other)
