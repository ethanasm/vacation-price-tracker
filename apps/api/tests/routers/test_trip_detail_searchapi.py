"""Trip detail when SearchApi is the price source: fares, boards, picks and where history starts."""

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from app.models.app_setting import AppSetting
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.routers import trip_legs as trip_legs_module
from app.services.ticket_fares import repriced_since, same_search, search_digest, ticket_search
from app.services.trip_legs import flight_basis_key
from sqlmodel import select

from tests.routers.test_trip_detail_legs import OUT, RET, _detail, _opt, _shape
from tests.routers.test_trip_legs import _pick, _trip, api  # noqa: F401 - api is a fixture

A, B, R = f"{OUT}:UA837", f"{OUT}:NH7", f"{RET}:UA838"
OUT_BOARD = [_opt("UA837", OUT, "1300"), {**_opt("NH7", OUT, "1310"), "priced": True}]
RET_BOARD = [_opt("UA838", RET, "1310", kind="total", assumes={"0": B}, origin="NRT", dest="SFO")]
FARE = {"seller": "ANA", "name": "Value", "seat": "free", "basic": False, "sold_by_airline": True}


async def _use(test_session, source: str) -> None:
    row = (await test_session.execute(select(AppSetting).where(AppSetting.name == "flight_provider"))).scalars().first()
    if row is None:
        row = AppSetting(name="flight_provider", description="source", value=source)
    row.value = source
    test_session.add(row)
    await test_session.commit()


async def _check(test_session, trip, *, at=None, status="ok", price="1400", fare=FARE, fares=None, provider="searchapi"):
    shape = await _shape(test_session, trip)
    trip_id, at, ticket = uuid.UUID(trip["id"]), at or datetime.now(UTC), shape.tickets[0]
    snapshot = PriceSnapshot(
        trip_id=trip_id,
        created_at=at,
        flight_price=Decimal(price) if price else None,
        flight_basis_key=flight_basis_key(shape),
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
    search = ticket_search(search_digest(trip["adults"], trip.get("flight_prefs") or {}), "round_trip", shape.source)
    test_session.add(
        SnapshotTicketFares(
            snapshot_id=snapshot.id, trip_id=trip_id, ticket_id=ticket.id, fares={"search": search, **(fares or {})}
        )
    )
    for leg, offers in zip(shape.legs, (OUT_BOARD, RET_BOARD), strict=True):
        test_session.add(SnapshotLegOffers(**ids, leg_id=leg.id, offers=offers))
    await test_session.commit()
    return snapshot


async def _searchapi_trip(api, test_session):  # noqa: F811
    await _use(test_session, "searchapi")
    return await _trip(api, test_session, flight_prefs=None)


async def test_detail_names_the_fare_and_the_flight_it_is_for(api, test_session):  # noqa: F811
    trip = await _searchapi_trip(api, test_session)
    await _check(test_session, trip, fare={**FARE, "left_out_price": "1250.00"})
    body = _detail(api, trip)["trip"]
    [ticket] = body["tickets"]
    assert (ticket["status"], ticket["price"], ticket["provider"]) == ("ok", "1400.00", "searchapi")
    assert (ticket["fare"]["seller"], ticket["fare"]["seat"], ticket["fare"]["left_out_price"]) == ("ANA", "free", "1250.00")
    outbound, back = (leg["board"] for leg in body["legs"])
    assert [o["priced"] for o in outbound["options"]] == [None, True]
    assert (back["assumes_label"], back["stale"], back["partial"], back["one_way_listed"]) == ("NH7", False, False, True)
    assert ticket["two_tickets"] is None


async def test_a_ticket_with_no_allowed_fare_and_one_with_an_unreadable_fare(api, test_session):  # noqa: F811
    trip = await _searchapi_trip(api, test_session)
    await _check(test_session, trip, status="no_fare", price=None, fare={**FARE, "left_out_price": "1200.00"})
    [ticket] = _detail(api, trip)["trip"]["tickets"]
    assert (ticket["status"], ticket["price"], ticket["fare"]["left_out_price"]) == ("no_fare", None, "1200.00")
    await _check(test_session, trip, fare={"seat": "window"})
    [ticket] = _detail(api, trip)["trip"]["tickets"]
    assert ticket["status"] == "ok" and ticket["fare"] is None


async def test_a_new_pick_shows_only_a_fare_already_looked_up(api, test_session):  # noqa: F811
    trip = await _searchapi_trip(api, test_session)
    earlier = datetime.now(UTC) - timedelta(hours=1)
    await _check(test_session, trip, at=earlier, fares={"": "1400", f"{A}|-": "1450"})
    assert _pick(api, trip, 0, A).status_code == 200
    body = _detail(api, trip)["trip"]
    # The list's $1,300 may be a fare the settings leave out; $1,450 was looked up.
    assert (body["tickets"][0]["status"], body["tickets"][0]["price"]) == ("pricing", "1450.00")
    assert body["legs"][1]["board"]["stale"] is True
    assert _pick(api, trip, 0, B).status_code == 200
    assert _detail(api, trip)["trip"]["tickets"][0]["price"] is None


async def test_history_starts_over_at_the_switch(api, test_session):  # noqa: F811
    await _use(test_session, "kiwi")
    trip = await _trip(api, test_session, flight_prefs=None)
    day = datetime.now(UTC) - timedelta(days=1)
    old = await _check(test_session, trip, at=day, fare=None, provider="kiwi")
    old_id = old.id
    await _use(test_session, "searchapi")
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


async def test_a_multi_city_list_needs_no_second_search(api, test_session, monkeypatch):  # noqa: F811
    from unittest.mock import AsyncMock

    board, one_way = AsyncMock(), AsyncMock()
    monkeypatch.setattr(trip_legs_module, "trigger_leg_board_workflow", board)
    monkeypatch.setattr(trip_legs_module, "trigger_leg_one_way_workflow", one_way)
    await _use(test_session, "searchapi")
    legs = [
        {"origin": "SFO", "destination": "NRT", "depart_date": OUT},
        {"origin": "KIX", "destination": "SFO", "depart_date": RET},
    ]
    trip = await _trip(api, test_session, legs=legs)
    leg_id = trip["legs"][0]["id"]
    for path in ("board", "one-way"):
        assert api.post(f"/v1/trips/{trip['id']}/legs/{leg_id}/{path}").status_code == 202
    board.assert_not_called()
    one_way.assert_not_called()


async def test_changing_a_fare_setting_checks_again_and_an_older_app_keeps_it(api, test_session, monkeypatch):  # noqa: F811
    from unittest.mock import AsyncMock

    from app.models.notification_rule import NotificationRule
    from app.routers import trips as trips_module

    trip = await _searchapi_trip(api, test_session)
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
