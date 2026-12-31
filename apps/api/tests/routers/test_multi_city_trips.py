"""Creating, editing and reading multi-city trips (legs on the trip payload)."""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip_leg import TripTicket
from app.models.trip_prefs import TripHotelPrefs
from app.services.ticket_fares import search_digest, ticket_search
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
@pytest.mark.parametrize("round_trip", [True, False])
async def test_a_plain_trip_needs_two_different_airports(api, test_session, round_trip):
    await _signed_in(api, test_session, "same-airport@example.com")
    body = {**_build_trip_payload("Nowhere"), "is_round_trip": round_trip}
    if not round_trip:
        body.pop("return_date")

    refused = _create_trip(api, {**body, "destination_code": body["origin_airport"]}, "idem-same")
    assert refused.status_code == 422
    assert "Pick two different airports" in refused.text

    trip = _create_trip(api, body, "idem-different").json()["data"]
    route = {"origin_airport": "SFO", "destination_code": "SFO"}
    refused = api.patch(f"/v1/trips/{trip['id']}", json=route)
    assert refused.status_code == 422
    assert "Pick two different airports" in refused.text
    assert _detail(api, trip)["trip"]["destination_code"] == "HNL"

    # With legs the route fields are ignored, so they can't refuse the update.
    legs = [{"origin": "SFO", "destination": "OGG", "depart_date": body["depart_date"]}]
    assert api.patch(f"/v1/trips/{trip['id']}", json={**route, "legs": legs}).status_code == 200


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
    # The list leaves the legs out so that every trip fits; its route names each stop.
    assert "legs" not in listed.data["trips"][0]
    assert listed.data["trips"][0]["route"] == details.data["route"]
    assert all(code in details.data["route"] for code in ("NRT", "KIX", "SFO"))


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
async def test_earlier_checks_for_other_nights_list_no_hotels(api, test_session):
    trip = await _create(
        api, test_session, hotel_prefs={"city": "Tokyo", "check_in": "2027-05-05", "check_out": "2027-05-10"}
    )
    now = datetime.now(UTC)
    # Newest first: matching stay, matching stay, other nights, matching stay behind the break, none recorded.
    stays = [
        ("2027-05-05", "2027-05-10"),
        ("2027-05-05", "2027-05-10"),
        ("2027-05-04", "2027-05-18"),
        ("2027-05-05", "2027-05-10"),
        None,
    ]
    for days_ago, stay in enumerate(stays):
        snapshot = await _snapshot(test_session, trip, "900.00", at=now - timedelta(days=days_ago))
        nights = {} if stay is None else {"check_in": stay[0], "check_out": stay[1]}
        hotel = {"id": "1", "name": "Stay", "price": 500, "total_price": 500}
        snapshot.hotel_price = Decimal("500.00")
        snapshot.total_price = Decimal("1400.00")
        snapshot.raw_data = {"flights": {}, "hotels": {"provider": "searchapi", "data": [hotel], **nights}}
    await test_session.commit()

    body = _detail(api, trip)
    history = body["price_history"]

    assert [len(item["hotel_offers"]) for item in history] == [1, 1, 0, 0, 0]
    assert body["trip"]["current_hotel_price"] == "500.00"
    assert body["trip"]["total_price"] == "1400.00"
    # The charts read a missing hotel price as $0, so each check keeps its stored prices.
    assert {item["total_price"] for item in history} == {"1400.00"}
    second_page = api.get(f"/v1/trips/{trip['id']}?page=2&limit=2").json()["data"]["price_history"]
    assert [len(item["hotel_offers"]) for item in second_page] == [0, 0]


@pytest.mark.asyncio
async def test_newest_wrong_night_check_clears_earlier_matching_stay_offers(api, test_session):
    """When the newest check priced another stay (A -> B -> A), earlier stay-A offers must not be resurrected."""
    trip = await _create(
        api, test_session, hotel_prefs={"city": "Tokyo", "check_in": "2027-05-05", "check_out": "2027-05-10"}
    )
    now = datetime.now(UTC)
    for hours_ago, stay in ((1, ("2027-05-04", "2027-05-18")), (12, ("2027-05-05", "2027-05-10"))):
        snapshot = await _snapshot(test_session, trip, "900.00", at=now - timedelta(hours=hours_ago))
        hotel = {"id": "1", "name": "Stay", "price": 500, "total_price": 500}
        snapshot.hotel_price = Decimal("500.00")
        snapshot.total_price = Decimal("1400.00")
        snapshot.raw_data = {
            "flights": {},
            "hotels": {"provider": "searchapi", "data": [hotel], "check_in": stay[0], "check_out": stay[1]},
        }
    await test_session.commit()

    body = _detail(api, trip)
    assert [len(item["hotel_offers"]) for item in body["price_history"]] == [0, 0]
    assert body["trip"]["current_flight_price"] == "900.00"
    assert body["trip"]["current_hotel_price"] is None
    assert body["trip"]["total_price"] is None
    second_page = api.get(f"/v1/trips/{trip['id']}?page=2&limit=1").json()["data"]["price_history"]
    assert [len(item["hotel_offers"]) for item in second_page] == [0]


@pytest.mark.asyncio
async def test_editing_hotel_dates_triggers_check_and_hides_stale_hotel_prices(api, test_session, monkeypatch):
    from unittest.mock import AsyncMock

    from app.models.notification_rule import NotificationRule
    from app.routers import trips as trips_module

    trigger = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger)

    san_diego = [
        {"origin": "SFO", "destination": "SAN", "depart_date": "2027-07-07"},
        {"origin": "SAN", "destination": "LAX", "depart_date": "2027-07-10"},
        {"origin": "LAX", "destination": "SFO", "depart_date": "2027-07-13"},
    ]
    trip = await _create(
        api,
        test_session,
        legs=san_diego,
        hotel_prefs={"city": "San Diego", "check_in": "2027-07-09", "check_out": "2027-07-13"},
    )
    now = datetime.now(UTC)
    four_night = await _snapshot(test_session, trip, "615.00", at=now - timedelta(hours=1))
    hotel_4n = {"id": "h1", "name": "San Diego Stay", "price": 205, "total_price": 205}
    four_night.hotel_price = Decimal("205.00")
    four_night.total_price = Decimal("820.00")
    four_night.raw_data = {
        "flights": {},
        "hotels": {
            "provider": "searchapi",
            "check_in": "2027-07-09",
            "check_out": "2027-07-13",
            "data": [hotel_4n],
        },
    }
    rule = (await test_session.execute(select(NotificationRule))).scalars().one()
    rule.last_notified_price = Decimal("820.00")
    await test_session.commit()

    def patch_trip(body: dict):
        return api.patch(
            f"/v1/trips/{trip['id']}",
            json=body,
            headers={"X-CSRF-Token": api.headers.get("X-CSRF-Token")},
        )

    # Before editing dates, the 4-night stay prices and offers are active everywhere.
    before_detail = _detail(api, trip)
    assert before_detail["trip"]["current_hotel_price"] == "205.00"
    assert before_detail["trip"]["total_price"] == "820.00"
    assert len(before_detail["price_history"][0]["hotel_offers"]) == 1

    # Shorten hotel check-in from Jul 9–13 (4 nights) to Jul 10–13 (3 nights).
    trigger.reset_mock()
    patched = patch_trip({"hotel_prefs": {"city": "San Diego", "check_in": "2027-07-10", "check_out": "2027-07-13"}})
    assert patched.status_code == 200, patched.text
    patched_trip = patched.json()["data"]
    assert patched_trip["current_flight_price"] == "615.00"
    assert patched_trip["current_hotel_price"] is None
    assert patched_trip["total_price"] is None
    trigger.assert_awaited_once()
    await test_session.refresh(rule)
    assert rule.last_notified_price is None

    # Detail, list, and status endpoints must never expose the stale 4-night total or offers.
    after_detail = _detail(api, trip)
    assert after_detail["trip"]["current_flight_price"] == "615.00"
    assert after_detail["trip"]["current_hotel_price"] is None
    assert after_detail["trip"]["total_price"] is None
    assert after_detail["price_history"][0]["hotel_offers"] == []
    assert after_detail["trip"]["verdict"]["line"] == "Waiting for the next check"

    listed = api.get("/v1/trips").json()["data"]
    assert listed[0]["current_flight_price"] == "615.00"
    assert listed[0]["current_hotel_price"] is None
    assert listed[0]["total_price"] is None

    status_res = api.patch(
        f"/v1/trips/{trip['id']}/status",
        json={"status": "paused"},
        headers={"X-CSRF-Token": api.headers.get("X-CSRF-Token")},
    )
    assert status_res.status_code == 200
    assert status_res.json()["data"]["current_hotel_price"] is None
    assert status_res.json()["data"]["total_price"] is None

    # Editing hotel dates while the trip is paused must NOT start a paid check.
    trigger.reset_mock()
    paused_edit = patch_trip({"hotel_prefs": {"city": "San Diego", "check_in": "2027-07-10", "check_out": "2027-07-14"}})
    assert paused_edit.status_code == 200
    trigger.assert_not_awaited()

    # Resume tracking; renaming without changing hotel dates still starts no check.
    resume_res = api.patch(
        f"/v1/trips/{trip['id']}/status",
        json={"status": "active"},
        headers={"X-CSRF-Token": api.headers.get("X-CSRF-Token")},
    )
    assert resume_res.status_code == 200
    renamed = patch_trip(
        {
            "name": "San Diego Shortened",
            "hotel_prefs": {"city": " San Diego ", "check_in": "2027-07-10", "check_out": "2027-07-14"},
        }
    )
    assert renamed.status_code == 200
    trigger.assert_not_awaited()

    # Editing check-out on the active trip triggers a fresh check.
    shortened_again = patch_trip(
        {"hotel_prefs": {"city": "San Diego", "check_in": "2027-07-10", "check_out": "2027-07-13"}}
    )
    assert shortened_again.status_code == 200
    trigger.assert_awaited_once()

    # Once a fresh check lands for Jul 10–13, hotel offers and combined total return.
    fresh = await _snapshot(test_session, trip, "615.00", at=now)
    hotel_fresh = {"id": "h2", "name": "San Diego Stay", "price": 240, "total_price": 240}
    fresh.hotel_price = Decimal("240.00")
    fresh.total_price = Decimal("855.00")
    fresh.raw_data = {
        "flights": {},
        "hotels": {
            "provider": "searchapi",
            "check_in": "2027-07-10",
            "check_out": "2027-07-13",
            "data": [hotel_fresh],
        },
    }
    await test_session.commit()

    refreshed_detail = _detail(api, trip)
    assert refreshed_detail["trip"]["current_hotel_price"] == "240.00"
    assert refreshed_detail["trip"]["total_price"] == "855.00"
    assert [o["price"] for o in refreshed_detail["price_history"][0]["hotel_offers"]] == ["240"]
    assert refreshed_detail["price_history"][1]["hotel_offers"] == []
    listed_after = api.get("/v1/trips").json()["data"]
    assert listed_after[0]["current_hotel_price"] == "240.00"
    assert listed_after[0]["total_price"] == "855.00"


@pytest.mark.asyncio
async def test_enabling_hotel_tracking_on_skipped_snapshot_clears_flight_only_total(api, test_session, monkeypatch):
    """Turning track_hotels on after a flights-only (hotels skipped) check must not serve flight price as total."""
    from unittest.mock import AsyncMock

    from app.routers import trips as trips_module

    trigger = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger)

    trip = await _create(api, test_session, track_hotels=False, hotel_prefs=None)
    snapshot = await _snapshot(test_session, trip, "615.00", at=datetime.now(UTC) - timedelta(hours=1))
    snapshot.hotel_price = None
    snapshot.total_price = Decimal("615.00")
    snapshot.raw_data = {"flights": {}, "hotels": {"status": "skipped", "label": "hotels"}}
    await test_session.commit()

    assert api.get("/v1/trips").json()["data"][0]["total_price"] == "615.00"

    trigger.reset_mock()
    patched = api.patch(
        f"/v1/trips/{trip['id']}",
        json={"track_hotels": True, "hotel_prefs": {"city": "Tokyo"}},
        headers={"X-CSRF-Token": api.headers.get("X-CSRF-Token")},
    )
    assert patched.status_code == 200, patched.text
    trigger.assert_awaited_once()
    assert patched.json()["data"]["current_flight_price"] == "615.00"
    assert patched.json()["data"]["current_hotel_price"] is None
    assert patched.json()["data"]["total_price"] is None

    detail = _detail(api, trip)["trip"]
    assert detail["current_flight_price"] == "615.00"
    assert detail["current_hotel_price"] is None
    assert detail["total_price"] is None

    listed = api.get("/v1/trips").json()["data"][0]
    assert listed["current_flight_price"] == "615.00"
    assert listed["current_hotel_price"] is None
    assert listed["total_price"] is None


@pytest.mark.asyncio
async def test_ticket_repricing_keeps_total_blank_while_hotel_stay_is_stale(api, test_session):
    """When flights are re-priced by ticket while hotel dates are stale, total must not collapse to flight-only."""
    trip = await _create(
        api, test_session, hotel_prefs={"city": "Tokyo", "check_in": "2027-05-05", "check_out": "2027-05-10"}
    )
    now = datetime.now(UTC)
    snapshot = await _snapshot(test_session, trip, "900.00", at=now + timedelta(seconds=1))
    snapshot.flight_basis_key = "old-basis"
    snapshot.hotel_price = Decimal("500.00")
    snapshot.total_price = Decimal("1400.00")
    snapshot.raw_data = {
        "flights": {},
        "hotels": {
            "provider": "searchapi",
            "check_in": "2027-05-04",
            "check_out": "2027-05-18",
            "data": [{"id": "1", "name": "Stay", "price": 500, "total_price": 500}],
        },
    }
    ticket = (
        await test_session.execute(
            select(TripTicket).where(
                TripTicket.trip_id == uuid.UUID(trip["id"]),
                TripTicket.retired_at.is_(None),
            )
        )
    ).scalars().one()
    test_session.add(
        SnapshotTicketPrice(
            snapshot_id=snapshot.id,
            ticket_id=ticket.id,
            trip_id=uuid.UUID(trip["id"]),
            created_at=snapshot.created_at,
            price=Decimal("920.00"),
            basis="cheapest",
            picks_key="",
            provider="searchapi",
            status="ok",
        )
    )
    test_session.add(
        SnapshotTicketFares(
            snapshot_id=snapshot.id,
            ticket_id=ticket.id,
            trip_id=uuid.UUID(trip["id"]),
            fares={
                "search": ticket_search(search_digest(trip["adults"], trip.get("flight_prefs") or {})),
                "": "920.00",
            },
        )
    )
    await test_session.commit()

    detail = _detail(api, trip)["trip"]
    assert detail["current_flight_price"] == "920.00"
    assert detail["current_hotel_price"] is None
    assert detail["total_price"] is None


@pytest.mark.asyncio
async def test_each_hotel_setting_starts_one_check_and_a_bought_hotel_none(api, test_session, monkeypatch):
    from unittest.mock import AsyncMock

    from app.models.trip_purchase import TripPurchase
    from app.routers import trips as trips_module

    trigger = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", trigger)
    trip = await _create(api, test_session)

    def checks_after(body: dict) -> int:
        trigger.reset_mock()
        response = api.patch(
            f"/v1/trips/{trip['id']}", json=body, headers={"X-CSRF-Token": api.headers.get("X-CSRF-Token")}
        )
        assert response.status_code == 200, response.text
        return trigger.await_count

    prefs: dict = {"city": "Tokyo"}
    for change in ({"city": "Kyoto"}, {"rooms": 2}, {"adults_per_room": 1}, {"min_star_rating": 4}):
        prefs |= change
        assert checks_after({"hotel_prefs": prefs}) == 1, change
        assert checks_after({"hotel_prefs": prefs}) == 0, change
    # Nothing prices by this setting, so it starts no paid check.
    assert checks_after({"hotel_prefs": prefs | {"room_selection_mode": "preferred"}}) == 0

    assert checks_after({"track_hotels": False}) == 0
    assert checks_after({"track_hotels": True}) == 1

    test_session.add(
        TripPurchase(trip_id=uuid.UUID(trip["id"]), kind="hotel", label="Park", price=Decimal("300"), purchased_on=date(2027, 1, 1))
    )
    await test_session.commit()
    assert checks_after({"hotel_prefs": prefs | {"rooms": 3}}) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(("running", "state"), [(True, "checking"), (False, "waiting"), (None, "checking")])
async def test_detail_says_whether_the_edited_hotel_is_being_checked(api, test_session, monkeypatch, running, state):
    from unittest.mock import AsyncMock

    from app.routers import trips as trips_module

    monkeypatch.setattr(trips_module, "price_check_running", AsyncMock(return_value=running))
    trip = await _create(api, test_session)
    snapshot = await _snapshot(test_session, trip, "900.00", at=datetime.now(UTC))
    snapshot.raw_data = {"flights": {}, "hotels": {"provider": "searchapi", "data": []}}
    await test_session.commit()
    assert _detail(api, trip)["trip"]["hotel_check"] is None

    prefs = (await test_session.execute(select(TripHotelPrefs))).scalars().one()
    prefs.check_in = date(2027, 5, 6)
    await test_session.commit()
    assert _detail(api, trip)["trip"]["hotel_check"] == state
