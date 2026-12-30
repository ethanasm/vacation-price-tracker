"""Trip detail's prices: fares, boards, picks and where history starts."""

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip_leg import TripLeg, TripTicket
from app.routers import trips as trips_module
from app.services.ticket_fares import repriced_since, same_search, search_digest, ticket_search
from app.services.trip_legs import SEARCHAPI_MARK, _basis_key, flight_basis_key
from sqlmodel import delete, select

from tests.routers.test_trip_detail_legs import OUT, RET, _detail, _opt, _shape
from tests.routers.test_trip_legs import _group, _pick, _trip, api  # noqa: F401 - api is a fixture

A, B, R = f"{OUT}:UA837", f"{OUT}:NH7", f"{RET}:UA838"
OUT_BOARD = [_opt("UA837", OUT, "1300"), {**_opt("NH7", OUT, "1310"), "priced": True}]
RET_BOARD = [{**_opt("UA838", RET, "1310", kind="total", assumes={"0": B}, origin="NRT", dest="SFO"), "priced": True}]
FARE = {"seller": "ANA", "name": "Value", "seat": "free", "basic": False, "sold_by_airline": True}


async def _check(test_session, trip, *, at=None, status="ok", price="1400", fare=FARE, fares=None, provider="searchapi"):
    shape = await _shape(test_session, trip)
    trip_id, at, ticket = uuid.UUID(trip["id"]), at or datetime.now(UTC), shape.tickets[0]
    snapshot = PriceSnapshot(
        trip_id=trip_id,
        created_at=at,
        flight_price=Decimal(price) if price else None,
        flight_basis_key=flight_basis_key(shape) if provider == "searchapi" else _basis_key(shape, lambda _: ""),
        provider=provider,
        raw_data={"flights": {"provider": provider}, "hotels": {"data": []}},
    )
    test_session.add(snapshot)
    await test_session.flush()
    ids = {"snapshot_id": snapshot.id, "trip_id": trip_id, "created_at": at}
    test_session.add(
        SnapshotTicketPrice(
            **ids,
            ticket_id=ticket.id,
            price=Decimal(price) if price else None,
            basis="cheapest",
            picks_key="",
            provider=provider,
            status=status,
            fare=fare,
        )
    )
    # The question asked: the trip's own settings, through this source.
    search = ticket_search(search_digest(trip["adults"], trip.get("flight_prefs") or {}))
    if provider != "searchapi":
        search = search.removesuffix(SEARCHAPI_MARK)
    test_session.add(
        SnapshotTicketFares(
            snapshot_id=snapshot.id, trip_id=trip_id, ticket_id=ticket.id, fares={"search": search, **(fares or {})}
        )
    )
    for leg, offers in zip(shape.legs, (OUT_BOARD, RET_BOARD), strict=True):
        test_session.add(SnapshotLegOffers(**ids, leg_id=leg.id, offers=offers))
    await test_session.commit()
    return snapshot


async def test_detail_names_the_fare_and_the_flight_it_is_for(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, fare={**FARE, "left_out_price": "1250.00", "left_out": {**FARE, "name": "Basic", "basic": True}})
    body = _detail(api, trip)["trip"]
    [ticket] = body["tickets"]
    assert (ticket["status"], ticket["price"], ticket["provider"]) == ("ok", "1400.00", "searchapi")
    assert (ticket["fare"]["seller"], ticket["fare"]["seat"], ticket["fare"]["left_out_price"]) == ("ANA", "free", "1250.00")
    assert (ticket["fare"]["left_out"]["name"], ticket["fare"]["left_out"]["basic"]) == ("Basic", True)
    outbound, back = (leg["board"] for leg in body["legs"])
    assert [o["priced"] for o in outbound["options"]] == [None, True]
    assert (back["assumes_label"], back["stale"]) == ("NH7", False)


async def test_a_ticket_with_no_allowed_fare_and_one_with_an_unreadable_fare(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, status="no_fare", price=None, fare={**FARE, "left_out_price": "1200.00"})
    [ticket] = _detail(api, trip)["trip"]["tickets"]
    assert (ticket["status"], ticket["price"], ticket["fare"]["left_out_price"]) == ("no_fare", None, "1200.00")
    await _check(test_session, trip, fare={"seat": "window"})
    [ticket] = _detail(api, trip)["trip"]["tickets"]
    assert ticket["status"] == "ok" and ticket["fare"] is None


async def test_a_new_pick_shows_only_a_fare_already_looked_up(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    earlier = datetime.now(UTC) - timedelta(hours=1)
    await _check(test_session, trip, at=earlier, fares={"": "1400", f"{A}|-": "1450"})
    assert _pick(api, trip, 0, A).status_code == 200
    body = _detail(api, trip)["trip"]
    # The list's $1,300 may be a fare the settings leave out; $1,450 was looked up.
    assert (body["tickets"][0]["status"], body["tickets"][0]["price"]) == ("pricing", "1450.00")
    assert body["legs"][1]["board"]["stale"] is True
    assert _pick(api, trip, 0, B).status_code == 200
    assert _detail(api, trip)["trip"]["tickets"][0]["price"] is None


async def test_a_new_pick_the_newest_check_missed_shows_the_fare_on_its_row(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None, track_hotels=False)
    now = datetime.now(UTC)
    await _check(test_session, trip, at=now - timedelta(hours=20), fares={f"{B}|{R}": "1450", f"{A}|-": "1250"})
    await _check(test_session, trip, at=now - timedelta(hours=1), fares={"": "1400"})
    assert _pick(api, trip, 0, B).status_code == 200
    # Nobody looked up NH7 with the return left open.
    assert _detail(api, trip)["trip"]["tickets"][0]["price"] is None
    assert _pick(api, trip, 1, R).status_code == 200
    body = _detail(api, trip)["trip"]
    assert body["legs"][1]["board"]["options"][0]["fare_price"] == "1450.00"
    assert (body["tickets"][0]["status"], body["tickets"][0]["price"]) == ("pricing", "1450.00")
    assert (body["current_flight_price"], body["total_price"]) == ("1450.00", "1450.00")
    # Another outbound's returns say nothing about this pair: its own row still shows the fare.
    boards = (await test_session.execute(select(SnapshotLegOffers).order_by(SnapshotLegOffers.created_at.desc()))).scalars().all()
    returns = next(row for row in boards if row.offers[0]["key"] == R)
    returns.offers = [{**returns.offers[0], "assumes": {"0": A}, "price": "1600"}]
    await test_session.commit()
    stale = _detail(api, trip)["trip"]
    assert (stale["legs"][1]["board"]["stale"], stale["tickets"][0]["price"]) == (True, "1450.00")
    # A newer return list for this very pair asks more, or no longer has it: the fare is out of date.
    for changed in ({"price": "1600"}, {"key": f"{RET}:UA9"}):
        returns.offers = [{**returns.offers[0], "assumes": {"0": B}, "price": "1310", **changed}]
        await test_session.commit()
        assert _detail(api, trip)["trip"]["tickets"][0]["price"] is None
    # A fare under today's listed price is out of date: neither the row nor the total uses it.
    assert _pick(api, trip, 1, None).status_code == 200
    assert _pick(api, trip, 0, A).status_code == 200
    assert _detail(api, trip)["trip"]["tickets"][0]["price"] is None


async def test_one_ticket_with_no_known_fare_leaves_the_last_checks_flight_price(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None, track_hotels=False)
    assert _group(api, trip, 1, True).status_code == 200
    now = datetime.now(UTC)
    await _check(test_session, trip, at=now - timedelta(hours=20), fares={B: "1450"})
    await _check(test_session, trip, at=now - timedelta(hours=1), fares={"": "1400"})
    assert _pick(api, trip, 0, B).status_code == 200
    assert _pick(api, trip, 1, R).status_code == 200
    body = _detail(api, trip)["trip"]
    assert [ticket["price"] for ticket in body["tickets"]] == ["1450.00", None]
    # Never one ticket's fare as if it were the whole trip's.
    assert (body["current_flight_price"], body["total_price"]) == ("1400.00", None)


async def test_a_pick_waits_for_its_check_and_no_longer(api, test_session, monkeypatch):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    now = datetime.now(UTC)
    await _check(test_session, trip, at=now - timedelta(hours=1))
    assert _pick(api, trip, 0, A).status_code == 200
    state = AsyncMock()
    monkeypatch.setattr(trips_module, "price_check_running", state)
    leg = (await test_session.execute(select(TripLeg).where(TripLeg.position == 0))).scalars().one()
    ticket = (await test_session.execute(select(TripTicket))).scalars().one()

    async def status(running, seconds):
        state.return_value = running
        leg.picked_at = datetime.now(UTC) - timedelta(seconds=seconds)
        ticket.created_at = now - timedelta(hours=2)
        await test_session.commit()
        [shown] = _detail(api, trip)["trip"]["tickets"]
        assert shown["provider"] == "searchapi"  # Its lists still read "from".
        return shown["status"]

    assert await status(False, 5) == "pricing"  # The check may be about to start.
    assert await status(False, 30) == "failed"
    assert await status(True, 400) == "pricing"
    assert await status(None, 100) == "pricing"
    assert await status(None, 200) == "failed"
    asked = state.await_count
    assert await status(True, 700) == "failed"
    assert state.await_count == asked  # Long over: not asked.


async def test_a_cleared_pick_does_not_lend_its_row_another_flights_price(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    await _check(test_session, trip, at=datetime.now(UTC) - timedelta(hours=4))
    assert _pick(api, trip, 0, A).status_code == 200
    # The check priced A for its pick, and its sweep found the open ticket cheaper with B.
    await _check(test_session, trip, at=datetime.now(UTC) - timedelta(hours=1), price="1500", fares={"": "1400", f"{A}|-": "1500"})

    def priced():
        body = _detail(api, trip)["trip"]
        return body["tickets"][0]["status"], body["tickets"][0]["price"], [o["priced"] for o in body["legs"][0]["board"]["options"]]

    assert priced() == ("pricing", "1500.00", [None, None])
    leg = (await test_session.execute(select(TripLeg).where(TripLeg.position == 0))).scalars().one()
    leg.picked_at = datetime.now(UTC) - timedelta(hours=2)
    for ticket in (await test_session.execute(select(TripTicket))).scalars():
        ticket.created_at = datetime.now(UTC) - timedelta(hours=3)
    await test_session.commit()
    assert priced() == ("ok", "1500.00", [None, True])
    assert _pick(api, trip, 0, None).status_code == 200
    assert priced() == ("pricing", "1400.00", [None, None])


async def test_a_failed_check_of_an_earlier_pick_keeps_the_newest_fare_found(api, test_session, monkeypatch):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None, track_hotels=False)
    now = datetime.now(UTC)
    await _check(test_session, trip, at=now - timedelta(days=4))
    assert _pick(api, trip, 0, A).status_code == 200
    await _check(test_session, trip, at=now - timedelta(days=3), fares={f"{A}|-": "1400"})
    assert _pick(api, trip, 0, B).status_code == 200
    await _check(test_session, trip, at=now - timedelta(hours=1), price="1450", fares={f"{B}|-": "1450", f"{A}|-": "1900"})
    assert _pick(api, trip, 0, A).status_code == 200
    state = AsyncMock(return_value=True)
    monkeypatch.setattr(trips_module, "price_check_running", state)

    def shown():
        body = _detail(api, trip)["trip"]
        [ticket] = body["tickets"]
        return ticket["status"], ticket["price"], ticket["fare"] is None, body["total_price"], body["verdict"]["current"]

    assert shown() == ("pricing", "1900.00", True, "1900.00", "1900.00")
    state.return_value = False
    leg = (await test_session.execute(select(TripLeg).where(TripLeg.position == 0))).scalars().one()
    leg.picked_at = datetime.now(UTC) - timedelta(seconds=30)
    ticket = (await test_session.execute(select(TripTicket))).scalars().one()
    ticket.created_at = now - timedelta(days=5)
    await test_session.commit()
    assert shown() == ("ok", "1900.00", True, "1900.00", "1900.00")


async def test_lists_from_an_earlier_source_keep_its_name(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    snapshot = await _check(test_session, trip, at=datetime.now(UTC) - timedelta(hours=1), fare=None, provider="kiwi")
    await test_session.execute(delete(SnapshotTicketFares).where(SnapshotTicketFares.snapshot_id == snapshot.id))
    await test_session.commit()
    body = _detail(api, trip)["trip"]
    assert body["legs"][0]["board"]["options"] and body["tickets"][0]["provider"] == "kiwi"


async def test_the_lists_show_the_fares_looked_up_for_the_trips_settings(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    now = datetime.now(UTC)

    def fares():
        body = _detail(api, trip)["trip"]
        return [[option["fare_price"] for option in leg["board"]["options"]] for leg in body["legs"]]

    # Too old to stand, then one under today's listed price: neither is shown.
    await _check(test_session, trip, at=now - timedelta(hours=30), fares={f"{A}|-": "1500"})
    await _check(test_session, trip, at=now - timedelta(hours=3), fares={f"{A}|-": "1250"})
    assert fares() == [[None, None], [None]]
    # The newest answer counts, wherever today's sweep saved it. The return is priced with the flight its list assumed.
    await _check(test_session, trip, at=now - timedelta(hours=2), fares={f"{A}|-": "1450", f"{B}|{R}": "1400"})
    await _check(test_session, trip, at=now - timedelta(hours=1), fares={f"{A}|-": "1460"})
    assert fares() == [["1460.00", None], ["1400.00"]]
    # With basic fares on, these answer another question.
    assert api.patch(f"/v1/trips/{trip['id']}", json={"flight_prefs": {"cabin": "economy", "include_basic_fares": True}}).status_code == 200
    assert fares() == [[None, None], [None]]


async def test_history_starts_over_at_the_switch(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session, flight_prefs=None)
    day = datetime.now(UTC) - timedelta(days=1)
    old = await _check(test_session, trip, at=day, fare=None, provider="kiwi")
    old_id = old.id
    body = _detail(api, trip)
    # The old price answers another question: waiting for the first new check, not failed.
    assert body["trip"]["tickets"][0]["status"] in ("pending", "pricing")
    assert body["trip"]["flight_series_since"] is None
    new = await _check(test_session, trip)
    new_id = new.id
    body = _detail(api, trip)
    current = body["trip"]["flight_basis_key"]
    assert [s["flight_basis_key"] == current for s in body["price_history"]] == [True, False]
    assert not await same_search(test_session, old_id, new_id)
    assert await repriced_since(test_session, old_id, new_id)
    assert not await repriced_since(test_session, new_id, new_id)


async def test_changing_a_fare_setting_checks_again_and_an_older_app_keeps_it(api, test_session, monkeypatch):  # noqa: F811
    from unittest.mock import AsyncMock

    from app.models.notification_rule import NotificationRule
    from app.routers import trips as trips_module

    trip = await _trip(api, test_session, flight_prefs=None)
    checks = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", checks)
    rule = (await test_session.execute(select(NotificationRule))).scalars().first()
    if rule is None:
        rule = NotificationRule(trip_id=uuid.UUID(trip["id"]), threshold_type="trip_total", threshold_value=Decimal("800"))
    rule.last_notified_price = Decimal("616")
    test_session.add(rule)
    await test_session.commit()

    def save(prefs):
        response = api.patch(f"/v1/trips/{trip['id']}", json={"flight_prefs": prefs})
        assert response.status_code == 200, response.text
        return response.json()["data"]["flight_prefs"]

    assert save({"cabin": "economy", "include_basic_fares": True})["include_basic_fares"] is True
    await test_session.refresh(rule)
    assert checks.await_count == 1 and rule.last_notified_price is None
    # Sent by an app from before the setting existed.
    assert save({"cabin": "economy"})["include_basic_fares"] is True
    assert checks.await_count == 1
