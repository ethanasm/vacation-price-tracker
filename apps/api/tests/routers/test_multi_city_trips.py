"""Creating, editing and reading multi-city trips (legs on the trip payload)."""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers
from app.models.trip_prefs import TripHotelPrefs
from app.routers import trip_legs as trip_legs_module
from app.tools.get_trip_details import GetTripDetailsTool
from app.tools.list_trips import ListTripsTool
from sqlmodel import select

from tests.routers import test_trip_legs
from tests.test_trips import _authorize_client, _build_trip_payload, _create_trip, _create_user

# The pick tests' client fixture (trip and leg routes, Temporal starts mocked).
api = test_trip_legs.api
_pick = test_trip_legs._pick

TOKYO = [
    {"origin": "SFO", "destination": "NRT", "depart_date": "2027-05-04"},
    {"origin": "NRT", "destination": "KIX", "depart_date": "2027-05-10"},
    {"origin": "KIX", "destination": "SFO", "depart_date": "2027-05-18"},
]


def _payload(legs=None, **overrides) -> dict:
    body = _build_trip_payload("Japan")
    for field in ("origin_airport", "destination_code", "depart_date", "return_date"):
        body.pop(field)
    body["legs"] = TOKYO if legs is None else legs
    body["hotel_prefs"] = {"city": "Tokyo"}
    return {**body, **overrides}


async def _signed_in(api, test_session, email: str):
    user = await _create_user(test_session, email=email)
    _authorize_client(api, user)
    return user


async def _create(api, test_session, email="mc@example.com", **overrides) -> dict:
    await _signed_in(api, test_session, email)
    response = _create_trip(api, _payload(**overrides), f"idem-{email}")
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _detail(api, trip: dict) -> dict:
    response = api.get(f"/v1/trips/{trip['id']}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


@pytest.mark.asyncio
async def test_create_multi_city_trip(api, test_session):
    trip = await _create(api, test_session)

    t = _detail(api, trip)["trip"]
    assert [leg["origin"] + leg["destination"] for leg in t["legs"]] == ["SFONRT", "NRTKIX", "KIXSFO"]
    assert t["tickets"][0]["kind"] == "multi_city"
    assert (t["origin_airport"], t["destination_code"], t["depart_date"], t["return_date"], t["is_round_trip"]) == (
        "SFO",
        "NRT",
        "2027-05-04",
        "2027-05-18",
        True,
    )


@pytest.mark.asyncio
async def test_open_jaw_two_legs_is_multi_city_and_same_day_legs_are_allowed(api, test_session):
    # Back to where it started, so the summary calls it a round trip; the
    # legs don't reverse each other, so the ticket is multi-city.
    legs = [
        {"origin": "SFO", "destination": "NRT", "depart_date": "2027-05-04"},
        {"origin": "KIX", "destination": "SFO", "depart_date": "2027-05-04"},
    ]
    trip = await _create(api, test_session, legs=legs)

    t = _detail(api, trip)["trip"]
    assert t["tickets"][0]["kind"] == "multi_city"
    assert (t["return_date"], t["is_round_trip"]) == ("2027-05-04", True)


@pytest.mark.asyncio
async def test_legs_ending_elsewhere_are_not_a_round_trip(api, test_session):
    legs = [TOKYO[0], TOKYO[1]]
    trip = await _create(api, test_session, legs=legs)

    assert (trip["return_date"], trip["is_round_trip"]) == ("2027-05-10", False)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("legs", "copy"),
    [
        ([], "at least one flight"),
        ([*TOKYO, *TOKYO, TOKYO[0]], "at most 6"),
        ([TOKYO[0], {**TOKYO[1], "destination": "NRT"}], "Pick two different airports"),
        ([TOKYO[0], {**TOKYO[1], "depart_date": "2027-05-03"}], "This flight is before the one above it"),
    ],
)
async def test_leg_validation(api, test_session, legs, copy):
    await _signed_in(api, test_session, "bad-legs@example.com")

    response = _create_trip(api, _payload(legs=legs), "idem-bad-legs")

    assert response.status_code == 422
    assert copy in response.text


@pytest.mark.asyncio
async def test_the_first_leg_must_be_within_the_booking_window(api, test_session):
    await _signed_in(api, test_session, "past@example.com")
    past = (date.today() - timedelta(days=1)).isoformat()

    response = _create_trip(api, _payload(legs=[{**TOKYO[0], "depart_date": past}, TOKYO[1]]), "idem-past")

    assert response.status_code == 422
    assert "past" in response.text


@pytest.mark.asyncio
async def test_multi_city_refused_when_flag_off(api, test_session):
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)
    await _signed_in(api, test_session, "off@example.com")

    response = _create_trip(api, _payload(), "idem-off")

    assert response.status_code == 409
    assert response.json()["detail"] == "Multi-city trips are turned off right now."


@pytest.mark.asyncio
async def test_a_round_trip_sent_as_legs_is_allowed_with_the_flag_off(api, test_session):
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)
    await _signed_in(api, test_session, "rt-legs@example.com")
    legs = [TOKYO[0], {"origin": "NRT", "destination": "SFO", "depart_date": "2027-05-18"}]

    response = _create_trip(api, _payload(legs=legs), "idem-rt-legs")

    assert response.status_code == 201, response.text
    assert response.json()["data"]["is_round_trip"] is True


@pytest.mark.asyncio
async def test_editing_one_leg_keeps_the_others_picks(api, test_session):
    trip = await _create(api, test_session)
    legs = trip["legs"]
    for leg in legs:
        test_session.add(
            SnapshotLegOffers(
                snapshot_id=(await _snapshot(test_session, trip)).id,
                leg_id=uuid.UUID(leg["id"]),
                trip_id=uuid.UUID(trip["id"]),
                offers=[{"key": f"{leg['depart_date']}:XX1", "label": "XX1", "price": "100.00"}],
            )
        )
    await test_session.commit()
    for position in (0, 2):
        assert _pick(api, trip, position, f"{legs[position]['depart_date']}:XX1").status_code == 200

    moved = [TOKYO[0], {**TOKYO[1], "depart_date": "2027-05-11"}, TOKYO[2]]
    response = api.patch(f"/v1/trips/{trip['id']}", json={"legs": moved})

    assert response.status_code == 200, response.text
    after = response.json()["data"]["legs"]
    assert [leg["id"] for leg in after][0::2] == [legs[0]["id"], legs[2]["id"]]
    assert after[1]["id"] != legs[1]["id"]
    assert [leg["picked_key"] for leg in after] == ["2027-05-04:XX1", None, "2027-05-18:XX1"]
    assert response.json()["data"]["return_date"] == "2027-05-18"


@pytest.mark.asyncio
async def test_one_leg_turns_a_multi_city_trip_into_a_one_way(api, test_session):
    trip = await _create(api, test_session)

    response = api.patch(f"/v1/trips/{trip['id']}", json={"legs": [TOKYO[0]]})

    assert response.status_code == 200, response.text
    body = response.json()["data"]
    assert (body["is_round_trip"], body["return_date"]) == (False, None)
    assert [leg["destination"] for leg in body["legs"]] == ["NRT"]


@pytest.mark.asyncio
async def test_old_build_cannot_change_a_multi_city_route(api, test_session):
    trip = await _create(api, test_session)

    refused = api.patch(f"/v1/trips/{trip['id']}", json={"return_date": "2027-05-20"})
    renamed = api.patch(f"/v1/trips/{trip['id']}", json={"name": "Japan 2027", "return_date": "2027-05-18"})

    assert refused.status_code == 422
    assert "Update the app to edit this trip's flights." in refused.text
    assert renamed.status_code == 200, renamed.text
    assert [leg["destination"] for leg in renamed.json()["data"]["legs"]] == ["NRT", "KIX", "SFO"]


@pytest.mark.asyncio
async def test_board_load_starts_the_workflow(api, test_session, monkeypatch):
    trigger = AsyncMock()
    monkeypatch.setattr(trip_legs_module, "trigger_leg_board_workflow", trigger)
    trip = await _create(api, test_session)
    leg_id = trip["legs"][1]["id"]

    response = api.post(f"/v1/trips/{trip['id']}/legs/{leg_id}/board")

    assert response.status_code == 202, response.text
    trigger.assert_awaited_once_with(uuid.UUID(trip["id"]), uuid.UUID(leg_id))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("partial", "assumes", "started"),
    [(False, {}, 0), (True, {}, 1), (False, {"0": "2027-05-04:UA837"}, 1)],
    ids=["complete", "partial", "complete for other picks"],
)
async def test_board_load_searches_only_a_board_not_complete(api, test_session, monkeypatch, partial, assumes, started):
    trigger = AsyncMock()
    monkeypatch.setattr(trip_legs_module, "trigger_leg_board_workflow", trigger)
    trip = await _create(api, test_session)
    snapshot = await _snapshot(test_session, trip)
    leg_id = trip["legs"][1]["id"]
    option = {"key": "2027-05-18:UA34", "price": "900", "price_kind": "total", "assumes": assumes}
    test_session.add(
        SnapshotLegOffers(
            snapshot_id=snapshot.id,
            leg_id=uuid.UUID(leg_id),
            trip_id=snapshot.trip_id,
            created_at=snapshot.created_at,
            offers=[option],
            partial=partial,
        )
    )
    await test_session.commit()

    response = api.post(f"/v1/trips/{trip['id']}/legs/{leg_id}/board")

    assert response.status_code == 202 and trigger.await_count == started


@pytest.mark.asyncio
async def test_board_load_is_only_for_a_multi_city_leg(api, test_session, monkeypatch):
    monkeypatch.setattr(trip_legs_module, "trigger_leg_board_workflow", AsyncMock())
    await _signed_in(api, test_session, "rt-board@example.com")
    trip = _create_trip(api, _build_trip_payload(), "idem-rt-board").json()["data"]

    response = api.post(f"/v1/trips/{trip['id']}/legs/{trip['legs'][1]['id']}/board")

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_board_load_refused_when_flag_off(api, test_session, monkeypatch):
    monkeypatch.setattr(trip_legs_module, "trigger_leg_board_workflow", AsyncMock())
    trip = await _create(api, test_session)
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)

    response = api.post(f"/v1/trips/{trip['id']}/legs/{trip['legs'][0]['id']}/board")

    assert response.status_code == 409


async def _snapshot(test_session, trip: dict, price: str | None = None, at: datetime | None = None) -> PriceSnapshot:
    snapshot = PriceSnapshot(
        trip_id=uuid.UUID(trip["id"]),
        created_at=at or datetime.now(UTC),
        flight_price=Decimal(price) if price else None,
        raw_data={"flights": {}, "hotels": {"data": []}},
    )
    test_session.add(snapshot)
    await test_session.flush()
    return snapshot


@pytest.mark.asyncio
async def test_paused_when_flag_off(api, test_session):
    trip = await _create(api, test_session)
    await _snapshot(test_session, trip, "1476.59", at=datetime.now(UTC) - timedelta(days=2))
    await _snapshot(test_session, trip, None)
    await test_session.commit()
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)

    t = _detail(api, trip)["trip"]

    assert t["flights_paused"] is True
    assert t["last_flight_price"] == "1476.59"
    assert t["last_flight_price_at"] is not None


@pytest.mark.asyncio
async def test_paused_when_flag_off_even_with_the_flights_on_separate_tickets(api, test_session):
    from app.models.trip_leg import TripLeg, TripTicket
    from sqlmodel import select

    trip = await _create(api, test_session)
    trip_id = uuid.UUID(trip["id"])
    legs = (await test_session.execute(select(TripLeg).where(TripLeg.trip_id == trip_id))).scalars().all()
    for position, leg in enumerate(sorted(legs, key=lambda leg: leg.position)):
        ticket = TripTicket(trip_id=trip_id, position=position + 10, kind="one_way")
        test_session.add(ticket)
        await test_session.flush()
        leg.ticket_id = ticket.id
    for old in (await test_session.execute(select(TripTicket).where(TripTicket.kind == "multi_city"))).scalars():
        old.retired_at = datetime.now(UTC)
    await test_session.commit()
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)

    assert _detail(api, trip)["trip"]["flights_paused"] is True


@pytest.mark.asyncio
async def test_not_paused_with_the_flag_on(api, test_session):
    trip = await _create(api, test_session)

    assert _detail(api, trip)["trip"]["flights_paused"] is False


@pytest.mark.asyncio
async def test_a_multi_city_trip_gets_no_legacy_flight_offers(api, test_session):
    trip = await _create(api, test_session)
    snapshot = await _snapshot(test_session, trip, "900.00")
    snapshot.flight_basis_key = "k"
    leg_id = uuid.UUID(trip["legs"][0]["id"])
    test_session.add(
        SnapshotLegOffers(
            snapshot_id=snapshot.id,
            leg_id=leg_id,
            trip_id=uuid.UUID(trip["id"]),
            offers=[{"key": "2027-05-04:UA837", "label": "UA837", "price": "900.00"}],
        )
    )
    await test_session.commit()

    history = _detail(api, trip)["price_history"]

    assert history[0]["flight_offers"] == []


@pytest.mark.asyncio
async def test_the_board_says_when_it_lists_only_the_pick(api, test_session):
    trip = await _create(api, test_session)
    snapshot = await _snapshot(test_session, trip, "900.00")
    test_session.add(
        SnapshotLegOffers(
            snapshot_id=snapshot.id,
            leg_id=uuid.UUID(trip["legs"][1]["id"]),
            trip_id=uuid.UUID(trip["id"]),
            offers=[{"key": "2027-05-10:NH5", "label": "NH5", "price": "900.00"}],
            partial=True,
        )
    )
    await test_session.commit()

    legs = _detail(api, trip)["trip"]["legs"]

    assert legs[1]["board"]["partial"] is True


@pytest.mark.asyncio
async def test_hotel_dates_save_and_check_out_must_follow_check_in(api, test_session):
    hotel = {"city": "Tokyo", "check_in": "2027-05-05", "check_out": "2027-05-10"}
    trip = await _create(api, test_session, hotel_prefs=hotel)

    stored = (
        await test_session.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == uuid.UUID(trip["id"])))
    ).scalar_one()
    assert (str(stored.check_in), str(stored.check_out)) == ("2027-05-05", "2027-05-10")
    assert _detail(api, trip)["trip"]["hotel_prefs"]["check_in"] == "2027-05-05"

    backwards = api.patch(
        f"/v1/trips/{trip['id']}", json={"hotel_prefs": {**hotel, "check_out": "2027-05-05"}}
    )
    assert backwards.status_code == 422


@pytest.mark.asyncio
async def test_chat_trip_details_list_the_legs(api, test_session):
    trip = await _create(api, test_session)
    user_id = (await _signed_in_user_id(test_session, "mc@example.com"))

    details = await GetTripDetailsTool().execute({"trip_id": trip["id"]}, user_id, test_session)
    listed = await ListTripsTool().execute({}, user_id, test_session)

    assert [leg["destination"] for leg in details.data["legs"]] == ["NRT", "KIX", "SFO"]
    assert details.data["legs"][1] == {"origin": "NRT", "destination": "KIX", "date": "2027-05-10"}
    assert listed.data["trips"][0]["legs"] == details.data["legs"]


async def _signed_in_user_id(test_session, email: str) -> str:
    from app.models.user import User

    return str((await test_session.execute(select(User.id).where(User.email == email))).scalar_one())



@pytest.mark.asyncio
async def test_a_pick_saves_the_legs_its_option_assumed_by_their_index_on_the_ticket(api, test_session):
    trip = await _create(api, test_session)
    legs = trip["legs"]
    assert api.patch(
        f"/v1/trips/{trip['id']}/legs/{legs[0]['id']}/grouping", json={"separate": True}
    ).status_code == 200
    snapshot = await _snapshot(test_session, trip, "900.00")
    # Legs 1 and 2 share a ticket now: on it they are index 0 and 1.
    test_session.add(
        SnapshotLegOffers(
            snapshot_id=snapshot.id,
            leg_id=uuid.UUID(legs[2]["id"]),
            trip_id=uuid.UUID(trip["id"]),
            offers=[
                {
                    "key": "2027-05-18:JL2",
                    "label": "JL2",
                    "price": "900.00",
                    "assumes": {"0": "2027-05-10:NH5", "1": "2027-05-18:JL2"},
                }
            ],
        )
    )
    await test_session.commit()

    after = _pick(api, trip, 2, "2027-05-18:JL2").json()["data"]["trip"]["legs"]

    assert [leg["picked_key"] for leg in after] == [None, "2027-05-10:NH5", "2027-05-18:JL2"]


async def _board(test_session, trip: dict, position: int, offers: list[dict], snapshot: PriceSnapshot) -> None:
    test_session.add(
        SnapshotLegOffers(
            snapshot_id=snapshot.id,
            leg_id=uuid.UUID(trip["legs"][position]["id"]),
            trip_id=uuid.UUID(trip["id"]),
            offers=offers,
        )
    )


TOTAL = {"key": "2027-05-04:UA837", "label": "UA837", "price": "900.00", "price_kind": "total"}
ONE_WAY = {"key": "2027-05-04:JL1", "label": "JL1", "price": "700.00", "price_kind": "one_way"}


@pytest.mark.asyncio
async def test_one_way_load_asks_for_the_tickets_legs_that_have_no_one_way_fares(api, test_session, monkeypatch):
    trigger = AsyncMock()
    monkeypatch.setattr(trip_legs_module, "trigger_leg_one_way_workflow", trigger)
    trip = await _create(api, test_session)
    snapshot = await _snapshot(test_session, trip, "900.00")
    await _board(test_session, trip, 0, [TOTAL, ONE_WAY], snapshot)
    # A fare remembered on a one-ticket row counts too: the one-way search has answered for that leg.
    await _board(test_session, trip, 1, [{**TOTAL, "key": "2027-05-10:NH5", "one_way_price": "650.00"}], snapshot)
    await _board(test_session, trip, 2, [{**TOTAL, "key": "2027-05-18:UA34"}], snapshot)
    await test_session.commit()

    response = api.post(f"/v1/trips/{trip['id']}/legs/{trip['legs'][0]['id']}/one-way")

    assert response.status_code == 202, response.text
    trigger.assert_awaited_once_with(
        uuid.UUID(trip["id"]), uuid.UUID(trip["legs"][0]["ticket_id"]), [uuid.UUID(trip["legs"][2]["id"])]
    )


@pytest.mark.asyncio
async def test_one_way_load_leaves_out_an_opened_partial_leg_whose_board_load_searches_it(api, test_session, monkeypatch):
    trigger = AsyncMock()
    monkeypatch.setattr(trip_legs_module, "trigger_leg_one_way_workflow", trigger)
    trip = await _create(api, test_session)
    snapshot = await _snapshot(test_session, trip, "900.00")
    for position in range(3):
        await _board(test_session, trip, position, [TOTAL], snapshot)
    await test_session.commit()
    from app.models.snapshot_ticket import SnapshotLegOffers as Offers

    opened = await test_session.get(Offers, (snapshot.id, uuid.UUID(trip["legs"][1]["id"])))
    opened.partial = True
    await test_session.commit()

    response = api.post(f"/v1/trips/{trip['id']}/legs/{trip['legs'][1]['id']}/one-way")

    assert response.status_code == 202, response.text
    legs = [uuid.UUID(trip["legs"][i]["id"]) for i in (0, 2)]
    trigger.assert_awaited_once_with(uuid.UUID(trip["id"]), uuid.UUID(trip["legs"][0]["ticket_id"]), legs)


@pytest.mark.asyncio
async def test_one_way_load_starts_nothing_when_every_leg_has_its_fares(api, test_session, monkeypatch):
    trigger = AsyncMock()
    monkeypatch.setattr(trip_legs_module, "trigger_leg_one_way_workflow", trigger)
    trip = await _create(api, test_session)
    snapshot = await _snapshot(test_session, trip, "900.00")
    for position in range(3):
        await _board(test_session, trip, position, [ONE_WAY], snapshot)
    await test_session.commit()

    response = api.post(f"/v1/trips/{trip['id']}/legs/{trip['legs'][1]['id']}/one-way")

    assert response.status_code == 202, response.text
    trigger.assert_not_awaited()


@pytest.mark.asyncio
async def test_one_way_load_is_only_for_a_multi_city_leg(api, test_session, monkeypatch):
    monkeypatch.setattr(trip_legs_module, "trigger_leg_one_way_workflow", AsyncMock())
    await _signed_in(api, test_session, "rt-one-way@example.com")
    trip = _create_trip(api, _build_trip_payload(), "idem-rt-one-way").json()["data"]

    response = api.post(f"/v1/trips/{trip['id']}/legs/{trip['legs'][1]['id']}/one-way")

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_one_way_load_refused_when_flag_off(api, test_session, monkeypatch):
    monkeypatch.setattr(trip_legs_module, "trigger_leg_one_way_workflow", AsyncMock())
    trip = await _create(api, test_session)
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)

    response = api.post(f"/v1/trips/{trip['id']}/legs/{trip['legs'][0]['id']}/one-way")

    assert response.status_code == 409


BERLIN = [
    {"origin": "SFO", "destination": "BER", "depart_date": "2027-08-20"},
    {"origin": "MUC", "destination": "SFO", "depart_date": "2027-09-03"},
]
OUT_KEY = "2027-08-20:LH459,LH1952"


async def _set_pick(test_session, trip: dict, position: int, key: str) -> None:
    from app.models.trip_leg import TripLeg

    leg = await test_session.get(TripLeg, uuid.UUID(trip["legs"][position]["id"]))
    leg.picked_key = key
    test_session.add(leg)


@pytest.mark.asyncio
async def test_a_flight_sold_separately_shows_both_flights_on_two_tickets(api, test_session):
    trip = await _create(api, test_session, legs=BERLIN)
    snapshot = await _snapshot(test_session, trip, "12157.00")
    await _set_pick(test_session, trip, 0, OUT_KEY)
    # The outbound on one ticket with the return, and on its own for 8928 (Google's one-way fare).
    await _board(test_session, trip, 0, [{**TOTAL, "key": OUT_KEY, "price": "12157", "one_way_price": "8928"}], snapshot)
    await _board(
        test_session,
        trip,
        1,
        [
            {**TOTAL, "key": "2027-09-03:LH458", "price": "12157"},
            {**ONE_WAY, "key": "2027-09-03:TP555,TP237", "price": "4214"},
        ],
        snapshot,
    )
    await test_session.commit()

    legs = _detail(api, trip)["trip"]["legs"]

    assert legs[0]["board"]["one_way_listed"] is True
    assert Decimal(legs[0]["board"]["options"][0]["one_way_price"]) == Decimal("8928")
    ret = {o["key"]: o for o in legs[1]["board"]["options"]}
    assert Decimal(ret["2027-09-03:TP555,TP237"]["separate_total"]) == Decimal("13142")
    assert ret["2027-09-03:LH458"]["separate_total"] is None


@pytest.mark.asyncio
async def test_no_two_ticket_total_without_the_other_flights_one_way_fare(api, test_session):
    trip = await _create(api, test_session, legs=BERLIN)
    snapshot = await _snapshot(test_session, trip, "12157.00")
    await _set_pick(test_session, trip, 0, OUT_KEY)
    # Google never listed the outbound on its own: no fare to add, so no total.
    await _board(test_session, trip, 0, [{**TOTAL, "key": OUT_KEY, "price": "12157"}], snapshot)
    await _board(test_session, trip, 1, [{**ONE_WAY, "key": "2027-09-03:TP555,TP237", "price": "4214"}], snapshot)
    await test_session.commit()

    legs = _detail(api, trip)["trip"]["legs"]

    assert legs[0]["board"]["one_way_listed"] is False
    assert legs[1]["board"]["options"][0]["separate_total"] is None


@pytest.mark.asyncio
async def test_no_two_ticket_total_on_a_ticket_of_three_flights(api, test_session):
    # Booking one flight of three apart leaves the other two on one ticket, not on one-way fares.
    trip = await _create(api, test_session)
    snapshot = await _snapshot(test_session, trip, "900.00")
    await _set_pick(test_session, trip, 0, TOTAL["key"])
    await _set_pick(test_session, trip, 1, "2027-05-10:NH5")
    await _board(test_session, trip, 0, [{**TOTAL, "one_way_price": "500"}], snapshot)
    await _board(test_session, trip, 1, [{**TOTAL, "key": "2027-05-10:NH5", "one_way_price": "200"}], snapshot)
    await _board(test_session, trip, 2, [{**ONE_WAY, "key": "2027-05-18:JL2"}], snapshot)
    await test_session.commit()

    legs = _detail(api, trip)["trip"]["legs"]

    assert legs[2]["board"]["options"][0]["separate_total"] is None


@pytest.mark.asyncio
async def test_earlier_checks_for_other_nights_list_no_hotels(api, test_session):
    trip = await _create(
        api, test_session, hotel_prefs={"city": "Tokyo", "check_in": "2027-05-05", "check_out": "2027-05-10"}
    )
    now = datetime.now(UTC)
    # Newest first: other nights but the newest, the trip's nights, other nights, none recorded.
    stays = [("2027-05-04", "2027-05-18"), ("2027-05-05", "2027-05-10"), ("2027-05-04", "2027-05-18"), None]
    for days_ago, stay in enumerate(stays):
        snapshot = await _snapshot(test_session, trip, "900.00", at=now - timedelta(days=days_ago))
        nights = {} if stay is None else {"check_in": stay[0], "check_out": stay[1]}
        hotel = {"id": "1", "name": "Stay", "price": 500, "total_price": 500}
        snapshot.hotel_price = Decimal("500.00")
        snapshot.total_price = Decimal("1400.00")
        snapshot.raw_data = {"flights": {}, "hotels": {"data": [hotel], **nights}}
    await test_session.commit()

    history = _detail(api, trip)["price_history"]

    assert [len(item["hotel_offers"]) for item in history] == [1, 1, 0, 0]
    # The charts read a missing hotel price as $0, so the check keeps its prices.
    assert {item["total_price"] for item in history} == {"1400.00"}
    second_page = api.get(f"/v1/trips/{trip['id']}?page=2&limit=2").json()["data"]["price_history"]
    assert [len(item["hotel_offers"]) for item in second_page] == [0, 0]
