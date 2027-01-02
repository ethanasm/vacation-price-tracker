"""Flights compared on a trip's chart (/v1/trips/{trip_id}/compared-flights)."""

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares
from app.models.trip_compared_flights import TripComparedFlights
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_leg import TripLeg
from app.models.trip_purchase import TripPurchase
from app.services import compared_flights as service
from app.services.ticket_fares import search_digest, ticket_search
from sqlmodel import select

from tests.routers.test_trip_detail_legs import OUT, RET, _detail, _opt, _shape
from tests.routers.test_trip_legs import _build_trip_payload, _create_trip, _group, _trip, api  # noqa: F401 - api is a fixture

A, B, C = (f"{OUT}:{n}" for n in ("UA837", "NH7", "DL9"))
X, Y, Z = (f"{RET}:{n}" for n in ("UA838", "NH8", "DL8"))
NOW = datetime.now(UTC)


async def _check(test_session, trip, *fares, at=NOW, flights=None, adults=None):
    """A saved check; one dict of fares for each ticket."""
    shape = await _shape(test_session, trip)
    trip_id = uuid.UUID(trip["id"])
    snapshot = PriceSnapshot(trip_id=trip_id, created_at=at, flight_price=Decimal(1400), provider="searchapi", raw_data={})
    test_session.add(snapshot)
    await test_session.flush()
    search = ticket_search(search_digest(adults or trip["adults"], trip.get("flight_prefs") or {}))
    for ticket, found in zip(shape.tickets, fares, strict=True):
        test_session.add(
            SnapshotTicketFares(
                snapshot_id=snapshot.id,
                trip_id=trip_id,
                ticket_id=ticket.id,
                created_at=at,
                fares={"search": search, **found},
                flights=flights,
            )
        )
    await test_session.commit()
    return snapshot


def _url(trip, tail=""):
    return f"/v1/trips/{trip['id']}/compared-flights{tail}"


def _add(api, trip, *keys):  # noqa: F811
    flights = [{"leg_id": leg["id"], "key": key} for leg, key in zip(trip["legs"], keys, strict=False)]
    return api.post(_url(trip), json={"flights": flights})


def _options(api, trip, **chosen):  # noqa: F811
    wanted = [f"{trip['legs'][int(name[1:])]['id']}|{key}" for name, key in chosen.items()]
    response = api.get(_url(trip, "/options"), params={"flight": wanted})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _sets(response):
    assert response.status_code == 200, response.text
    return response.json()["data"]["trip"]["compared_flights"]


async def test_options_are_the_priced_sets_cheapest_first_with_older_prices_last(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    facts = {C: {"label": "DL9", "departure_time": f"{OUT}T07:00:00", "arrival_time": f"{OUT}T17:00:00", "stops": 1}}
    await _check(test_session, trip, {f"{A}|{X}": "1000"}, at=NOW - timedelta(days=30))
    older = (await _check(test_session, trip, {f"{C}|{Z}": "900", f"{A}|{X}": "1200"}, at=NOW - timedelta(days=3))).id
    await _check(test_session, trip, {"": "1", f"{A}|-": "2", f"{A}|{X}": "1400", f"{B}|{Y}": "1300"}, flights=facts)
    await _check(test_session, trip, {f"{B}|{X}": "5"}, adults=3)

    data = _options(api, trip)
    assert [(o["keys"], o["price"]) for o in data["options"]] == [([B, Y], "1300"), ([A, X], "1400"), ([C, Z], "900")]
    assert data["options"][1]["first_priced_at"][:10] == (NOW - timedelta(days=30)).date().isoformat()
    assert data["options"][2]["priced_at"][:10] == (NOW - timedelta(days=3)).date().isoformat()
    assert data["options"][2]["check_id"] == str(older)
    outbound = data["legs"][0]["flights"]
    assert [(f["key"], f["stops"]) for f in outbound] == [(C, 1), (B, None), (A, None)] and not data["more"]
    assert [o["keys"] for o in _options(api, trip, _0=A)["options"]] == [[A, X]]
    assert _options(api, trip, _0=A, _1=Y)["options"] == []


async def test_a_set_keeps_its_slot_and_every_checks_price(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    old = await _check(test_session, trip, {f"{A}|{X}": "1200"}, at=NOW - timedelta(days=2))
    await _check(test_session, trip, {"": "1100"}, at=NOW - timedelta(days=1))
    new = await _check(test_session, trip, {f"{A}|{X}": "1400", f"{B}|{Y}": "1300", f"{C}|{Z}": "1", f"{A}|{Y}": "2"})

    [line] = _sets(_add(api, trip, A, X))
    assert (line["slot"], [f["key"] for f in line["flights"]], line["flights"][0]["label"]) == (0, [A, X], "UA837")
    assert line["prices"] == {str(old.id): "1200.00", str(new.id): "1400.00"}
    assert len(_sets(_add(api, trip, A, X))) == 1
    _add(api, trip, B, Y)
    assert [s["slot"] for s in _sets(_add(api, trip, C, Z))] == [0, 1, 2]
    full = _add(api, trip, A, Y)
    assert full.status_code == 409 and full.json()["type"].endswith("compared-flights-full")

    left = _sets(api.delete(_url(trip, f"/{line['id']}")))
    assert [s["slot"] for s in left] == [1, 2] and _sets(api.delete(_url(trip, f"/{line['id']}"))) == left
    assert [s["slot"] for s in _sets(_add(api, trip, A, Y))] == [0, 1, 2]
    api.trigger.assert_not_awaited()


async def test_flights_get_their_times_once_a_list_names_them(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    snapshot = await _check(test_session, trip, {f"{A}|{X}": "1200"})
    [line] = _sets(_add(api, trip, A, X))
    assert line["flights"][0]["departure_time"] is None
    test_session.add(
        SnapshotLegOffers(
            snapshot_id=snapshot.id,
            leg_id=uuid.UUID(trip["legs"][0]["id"]),
            trip_id=uuid.UUID(trip["id"]),
            offers=[_opt("UA837", OUT, "1200"), "broken"],
        )
    )
    await test_session.commit()
    [line] = _detail(api, trip)["trip"]["compared_flights"]
    assert line["flights"][0]["departure_time"] == f"{OUT}T10:00:00" and line["flights"][1]["departure_time"] is None


async def test_tracking_a_set_swaps_it_with_the_picks_and_checks_the_price(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, {f"{A}|{X}": "1200", f"{B}|{Y}": "1300"})
    [first] = _sets(_add(api, trip, A, X))
    # Nothing was picked, so nothing takes the set's place.
    response = api.post(_url(trip, f"/{first['id']}/track"))
    assert _sets(response) == []
    assert [leg["picked_key"] for leg in response.json()["data"]["trip"]["legs"]] == [A, X]
    api.trigger.assert_awaited_once()

    [second] = _sets(_add(api, trip, B, Y))
    [swapped] = _sets(api.post(_url(trip, f"/{second['id']}/track")))
    assert (swapped["slot"], [f["key"] for f in swapped["flights"]]) == (0, [A, X])
    assert api.post(_url(trip, f"/{uuid.uuid4()}/track")).status_code == 422


async def test_only_this_trips_priced_flights_can_be_added(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, {f"{A}|{X}": "1200", f"{B}|{Y}": "1300"})
    for keys in ((A,), (A, Y)):
        assert _add(api, trip, *keys).status_code == 422
    _add(api, trip, A, X)
    test_session.add(TripExcludedOffer(trip_id=uuid.UUID(trip["id"]), kind="flight", offer_key=f"f1:{A}|rt", label="UA"))
    await test_session.commit()
    assert _detail(api, trip)["trip"]["compared_flights"] == []
    assert _add(api, trip, A, X).status_code == 422
    assert [o["keys"] for o in _options(api, trip)["options"]] == [[B, Y]]
    assert [f["key"] for f in _options(api, trip)["legs"][0]["flights"]] == [B]
    # The one left out made room.
    assert [s["slot"] for s in _sets(_add(api, trip, B, Y))] == [0]


async def test_a_set_of_legs_the_trip_no_longer_has_is_left_out(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, {f"{A}|{X}": "1200"})
    _add(api, trip, A, X)
    row = (await test_session.execute(select(TripComparedFlights))).scalars().one()
    row.flights = [{**row.flights[0], "leg_id": str(uuid.uuid4())}, row.flights[1]]
    await test_session.commit()
    assert _detail(api, trip)["trip"]["compared_flights"] == []


async def test_bought_flights_have_nothing_to_compare(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, {f"{A}|{X}": "1200"})
    _add(api, trip, A, X)
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)
    assert _detail(api, trip)["trip"]["compared_flights"] == [] and _add(api, trip, A, X).status_code == 409
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, True)
    test_session.add(TripPurchase(trip_id=uuid.UUID(trip["id"]), kind="flight", price=Decimal(1000), purchased_on=NOW.date(), label="UA 1"))
    await test_session.commit()
    assert _detail(api, trip)["trip"]["compared_flights"] == [] and api.get(_url(trip, "/options")).status_code == 409


async def test_separate_tickets_need_a_fare_each_in_the_same_check(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    assert _group(api, trip, 1, True).status_code == 200
    both = await _check(test_session, trip, {A: "700", B: "500"}, {X: "300", Y: "350"}, at=NOW - timedelta(hours=1))
    await _check(test_session, trip, {A: "650"}, {})
    data = _options(api, trip)
    assert [(o["keys"], o["price"]) for o in data["options"]] == [
        ([B, X], "800"), ([B, Y], "850"), ([A, X], "1000"), ([A, Y], "1050"),
    ]  # fmt: skip
    [line] = _sets(_add(api, trip, B, Y))
    assert line["prices"] == {str(both.id): "850.00"}


async def test_a_long_list_says_there_is_more(api, test_session, monkeypatch):  # noqa: F811
    monkeypatch.setattr(service, "MAX_OPTIONS", 1)
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, {f"{A}|{X}": "1200", f"{B}|{Y}": "1300"})
    data = _options(api, trip)
    assert [o["keys"] for o in data["options"]] == [[A, X]] and data["more"]


async def test_tracking_twice_does_not_swap_back(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, {f"{A}|{X}": "1200", f"{B}|{Y}": "1300"})
    [first] = _sets(_add(api, trip, A, X))
    api.post(_url(trip, f"/{first['id']}/track"))
    [second] = _sets(_add(api, trip, B, Y))
    assert len(_sets(api.post(_url(trip, f"/{second['id']}/track")))) == 1
    assert api.post(_url(trip, f"/{second['id']}/track")).status_code == 422
    assert [leg["picked_key"] for leg in _detail(api, trip)["trip"]["legs"]] == [B, Y]


async def test_tracking_does_not_draw_the_old_flights_twice(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, {f"{A}|{X}": "1200", f"{B}|{Y}": "1300"})
    _add(api, trip, A, X)
    first, _ = _sets(_add(api, trip, B, Y))
    # B and Y picked from the flight lists: their line is hidden, not gone.
    for leg, key in zip((await _shape(test_session, trip)).legs, (B, Y), strict=True):
        leg.picked_key = key
    await test_session.commit()
    [left] = _sets(api.post(_url(trip, f"/{first['id']}/track")))
    assert (left["slot"], [f["key"] for f in left["flights"]]) == (1, [B, Y])


async def test_a_fare_without_every_flight_is_no_set(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    assert _group(api, trip, 1, True).status_code == 200
    await _check(test_session, trip, {A: "700", "-": "500"}, {X: "300"})
    assert _add(api, trip, "-", X).status_code == 422
    assert _add(api, trip, "search", X).status_code == 422
    assert _detail(api, trip)["trip"]["compared_flights"] == []


async def test_someone_elses_trip_is_not_found(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, email="first@example.com", flight_prefs=None)
    await _check(test_session, trip, {f"{A}|{X}": "1200"})
    [line] = _sets(_add(api, trip, A, X))
    await _trip(api, test_session, email="second@example.com", flight_prefs=None)
    own = f"/{line['id']}"
    for response in (api.get(_url(trip, "/options")), _add(api, trip, A, X), api.delete(_url(trip, own)), api.post(_url(trip, f"{own}/track"))):
        assert response.status_code == 404
    assert len((await test_session.execute(select(TripComparedFlights))).scalars().all()) == 1
    legs = (await test_session.execute(select(TripLeg).where(TripLeg.picked_key.is_not(None)))).scalars().all()
    assert legs == []


async def test_a_set_belongs_to_one_trip(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, {f"{A}|{X}": "1200"})
    [line] = _sets(_add(api, trip, A, X))
    other = _create_trip(api, {**_build_trip_payload(), "name": "Another trip"}, "idem-other").json()["data"]
    assert api.post(_url(other, f"/{line['id']}/track")).status_code == 422
    assert _sets(api.delete(_url(other, f"/{line['id']}"))) == []
    assert [s["id"] for s in _detail(api, trip)["trip"]["compared_flights"]] == [line["id"]]


@pytest.mark.parametrize("shown", [1, 2])
def test_the_lowest_sums_come_first(shown):
    lists = [[(Decimal(p), {str(i): f"{i}-{p}"}) for p in (1, 5, 9)] for i in range(shown)]
    sums = [price for price, _ in service._cheapest(lists)]
    assert sums == sorted(sums) and len(sums) == 3**shown
