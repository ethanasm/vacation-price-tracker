"""A trip's receipt, and the costs a user adds to it."""

import uuid
from datetime import date, timedelta
from decimal import Decimal

import pytest
from app.core.constants import ThresholdType
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.snapshot_ticket import SnapshotTicketFares
from app.models.trip_extra_costs import TripExtraCosts
from app.models.trip_prefs import TripHotelPrefs
from app.services import receipts
from app.services.ticket_fares import search_digest, ticket_search
from app.services.trip_legs import flight_basis_key, load_live, picks_key
from sqlmodel import select

from tests.routers.test_excluded_offers import _snapshot, _stay_hotel
from tests.routers.test_purchases import (  # noqa: F401
    _bought,
    _detail,
    _listed,
    _rule,
    _set_rule,
    _trip,
    _undo,
    api,
    refresh_mock,
)
from tests.test_trips import _authorize_client, _build_trip_payload, _create_user

TAXI = {"kind": "other", "label": "Taxi", "amount": "80.00"}


async def _check(test_session, trip_id: str, fares: dict | None = None, **kwargs):
    """A check of the trip's flights as they are now, with more ``fares`` it found, by picks key."""
    snapshot = await _snapshot(test_session, trip_id, **kwargs)
    shape = (await load_live(test_session, [uuid.UUID(trip_id)]))[uuid.UUID(trip_id)]
    snapshot.flight_basis_key = flight_basis_key(shape)
    search = ticket_search(search_digest(1, {}))
    for ticket in shape.tickets:
        test_session.add(
            SnapshotTicketFares(
                snapshot_id=snapshot.id, ticket_id=ticket.id, trip_id=snapshot.trip_id, created_at=snapshot.created_at,
                fares={picks_key(shape.legs_of(ticket.id)): "300", **(fares or {}), "search": search},
            )
        )  # fmt: skip
    await test_session.commit()
    return snapshot


@pytest.fixture
async def priced(api, test_session):  # noqa: F811
    """A trip at $300 for flights and $200 for the hotel, with the feature on."""
    await set_feature_flag(test_session, FeatureFlags.TRIP_RECEIPT, True)
    trip_id = await _trip(api, test_session, "receipt@example.com")
    await _check(test_session, trip_id)
    return trip_id


def _save(api, trip_id, *items, revision=None):  # noqa: F811
    return api.put(f"/v1/trips/{trip_id}/extra-costs", json={"items": list(items), "revision": revision})


def _saved(api, trip_id, *items, revision=None) -> dict:  # noqa: F811
    response = _save(api, trip_id, *items, revision=revision)
    assert response.status_code == 200, response.text
    return response.json()["data"]["trip"]["receipt"]


def _receipt(api, trip_id) -> dict:  # noqa: F811
    """The trip page's receipt, which the trips list has to match."""
    receipt = _detail(api, trip_id)["trip"]["receipt"]
    assert _listed(api, trip_id)["receipt"] == receipt
    return receipt


def _money(receipt: dict) -> list[int | None]:
    keys = ("tracked_total", "paid_total", "extra_costs_total", "estimated_total", "alert_price")
    return [None if receipt[key] is None else int(Decimal(receipt[key])) for key in keys]


def _states(receipt: dict) -> list[tuple]:
    return [
        (side["kind"], side["state"], side["amount"] and int(Decimal(side["amount"]))) for side in receipt["sides"]
    ]


async def test_added_costs_move_the_estimate_and_nothing_else(api, priced, test_session):  # noqa: F811
    before = _detail(api, priced)
    assert _money(before["trip"]["receipt"]) == [500, 0, 0, 500, 500]
    rule_before = (await _rule(test_session, priced)).model_dump()

    first = _saved(api, priced, TAXI)
    assert _money(first) == [500, 0, 80, 580, 500]
    free = _saved(api, priced, TAXI | {"amount": "0"}, revision=first["extra_costs_revision"])
    assert _money(free) == [500, 0, 0, 500, 500]
    again = _saved(api, priced, TAXI, revision=free["extra_costs_revision"])
    assert _money(again) == [500, 0, 80, 580, 500]

    after = _detail(api, priced)
    assert after["price_history"] == before["price_history"]
    assert {**after["trip"], "receipt": None} == {**before["trip"], "receipt": None}
    assert (await _rule(test_session, priced)).model_dump() == rule_before
    assert _receipt(api, priced) == after["trip"]["receipt"]


async def test_a_bought_side_is_paid_and_the_alert_judges_what_is_left(api, priced):  # noqa: F811
    _saved(api, priced, TAXI)
    flights = _bought(api, priced, "flight", price="290")
    receipt = _receipt(api, priced)
    assert _states(receipt) == [("flight", "bought", 290), ("hotel", "tracked", 200)]
    assert _money(receipt) == [200, 290, 80, 570, 200]

    _bought(api, priced, "hotel", price="210")
    receipt = _receipt(api, priced)
    assert _money(receipt) == [None, 500, 80, 580, None]
    assert receipt["next_check_at"] is None

    _undo(api, priced, flights["id"])
    assert _states(_receipt(api, priced)) == [("flight", "tracked", 300), ("hotel", "bought", 210)]


async def test_a_missing_price_leaves_no_total(api, priced, test_session):  # noqa: F811
    hotel = _detail(api, priced)["price_history"][0]["hotel_offers"][0]["stable_key"]
    assert api.put(f"/v1/trips/{priced}/hotel-pick", json={"key": hotel}).status_code == 200
    _saved(api, priced, TAXI)
    await _check(test_session, priced, age=timedelta(seconds=-5), hotels=[_stay_hotel("Kama", 250)])
    receipt = _receipt(api, priced)
    assert _states(receipt) == [("flight", "tracked", 300), ("hotel", "no_price", None)]
    assert _money(receipt) == [None, 0, 80, None, None]


async def test_before_the_first_price_there_are_no_totals(api, test_session):  # noqa: F811
    await set_feature_flag(test_session, FeatureFlags.TRIP_RECEIPT, True)
    trip_id = await _trip(api, test_session, "new@example.com")
    receipt = _receipt(api, trip_id)
    assert _states(receipt) == [("flight", "no_price", None), ("hotel", "no_price", None)]
    assert _money(receipt) == [None, 0, 0, None, None]
    assert receipt["next_check_at"] is not None


async def test_a_hotel_without_a_check_out_leaves_no_total(api, test_session):  # noqa: F811
    await set_feature_flag(test_session, FeatureFlags.TRIP_RECEIPT, True)
    one_way = _build_trip_payload() | {"is_round_trip": False, "return_date": None}
    trip_id = await _trip(api, test_session, "oneway@example.com", payload=one_way)
    snapshot = await _check(test_session, trip_id, hotels=[])
    snapshot.hotel_price, snapshot.total_price = None, snapshot.flight_price
    await test_session.commit()
    receipt = _receipt(api, trip_id)
    assert _states(receipt) == [("flight", "tracked", 300), ("hotel", "incomplete", None)]
    assert _money(receipt) == [None, 0, 0, None, None]


@pytest.mark.parametrize(
    ("kind", "price"), [(ThresholdType.FLIGHT_TOTAL, 300), (ThresholdType.HOTEL_TOTAL, 200), (None, None)]
)
async def test_the_alert_price_is_the_one_the_alert_watches(api, priced, test_session, kind, price):  # noqa: F811
    await _set_rule(test_session, priced, **({"threshold_type": kind} if kind else {"email_enabled": False}))
    assert _money(_receipt(api, priced))[-1] == price


async def test_rooms_say_the_quote_is_multiplied(api, priced, test_session):  # noqa: F811
    assert _receipt(api, priced)["sides"][1]["rooms"] is None
    prefs = (await test_session.execute(select(TripHotelPrefs))).scalars().one()
    prefs.rooms = 2
    await test_session.commit()
    assert _receipt(api, priced)["sides"][1]["rooms"] == 2


async def test_an_old_request_changes_nothing(api, priced):  # noqa: F811
    first = _saved(api, priced, TAXI)
    assert _saved(api, priced, TAXI) == first  # Sent twice.
    parking = {"kind": "other", "label": "Parking", "amount": "30.50"}
    second = _saved(api, priced, TAXI, parking, revision=first["extra_costs_revision"])
    assert _save(api, priced, revision=first["extra_costs_revision"]).status_code == 409
    assert _receipt(api, priced)["extra_costs"] == [TAXI, parking]

    _saved(api, priced, revision=second["extra_costs_revision"])
    refused = _save(api, priced, TAXI)  # The very first request, arriving last.
    assert (refused.status_code, refused.json()["type"].rsplit("/", 1)[-1]) == (409, "extra-costs-changed")
    assert _receipt(api, priced)["extra_costs"] == []


@pytest.fixture
def meanwhile(monkeypatch, test_session):
    """Another device saves between this request's read and its write."""
    read = receipts._saved_costs

    def saves(*items) -> None:
        async def first_read(db, trip_id):
            found = await read(db, trip_id)
            monkeypatch.setattr(receipts, "_saved_costs", read)
            row = await test_session.get(TripExtraCosts, trip_id) or TripExtraCosts(trip_id=trip_id)
            row.items, row.revision = list(items), uuid.uuid4()
            test_session.add(row)
            await test_session.commit()
            test_session.expunge(row)
            return found

        monkeypatch.setattr(receipts, "_saved_costs", first_read)

    return saves


@pytest.mark.parametrize("first_save", [True, False])
async def test_of_two_saves_at_once_one_is_kept(api, priced, meanwhile, first_save):  # noqa: F811
    revision = None if first_save else _saved(api, priced, TAXI)["extra_costs_revision"]
    parking, lounge = TAXI | {"label": "Parking"}, TAXI | {"label": "Lounge"}
    meanwhile(parking)
    assert _save(api, priced, lounge, revision=revision).status_code == 409
    assert _receipt(api, priced)["extra_costs"] == [parking]


async def test_the_same_save_twice_at_once_is_fine(api, priced, meanwhile):  # noqa: F811
    meanwhile(TAXI)
    assert _money(_saved(api, priced, TAXI)) == [500, 0, 80, 580, 500]


async def _set_pick(test_session, trip_id: str, key: str | None) -> None:
    shape = (await load_live(test_session, [uuid.UUID(trip_id)]))[uuid.UUID(trip_id)]
    shape.legs[0].picked_key = key
    await test_session.commit()


async def test_a_changed_pick_is_priced_only_by_a_check_that_found_it(api, priced, test_session):  # noqa: F811
    await _check(test_session, priced, {"2027-05-04:UA1|-": "410"}, age=timedelta(seconds=-5))
    await _set_pick(test_session, priced, "2027-05-04:UA1")
    assert _money(_receipt(api, priced)) == [610, 0, 0, 610, 610]
    await _set_pick(test_session, priced, "2027-05-04:UA2")
    receipt = _receipt(api, priced)
    assert _states(receipt) == [("flight", "no_price", None), ("hotel", "tracked", 200)]
    assert _money(receipt) == [None, 0, 0, None, None]


async def test_back_to_an_earlier_pick_has_no_price_until_it_is_checked(api, priced, test_session):  # noqa: F811
    await _set_pick(test_session, priced, "2027-05-04:UA2")
    await _check(test_session, priced, age=timedelta(seconds=-5), flight_price="380")
    assert _money(_receipt(api, priced))[0] == 580
    await _set_pick(test_session, priced, None)  # Priced $300 by the check before.
    assert _states(_receipt(api, priced))[0] == ("flight", "no_price", None)


@pytest.mark.parametrize(
    "edit", [{"depart_date": (date.today() + timedelta(days=31)).isoformat()}, {"adults": 2}]
)
async def test_an_edited_search_has_no_price_until_it_is_checked(api, priced, edit):  # noqa: F811
    answer = api.patch(f"/v1/trips/{priced}", json=edit)
    assert answer.status_code == 200, answer.text
    receipt = answer.json()["data"]["receipt"]
    assert _states(receipt)[0] == ("flight", "no_price", None)
    assert _money(receipt) == [None, 0, 0, None, None]
    assert _receipt(api, priced) == receipt


async def test_switching_multi_city_off_does_not_bring_an_old_price_back(api, priced, test_session):  # noqa: F811
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)
    assert _money(_receipt(api, priced))[0] == 500
    moved = {"depart_date": (date.today() + timedelta(days=31)).isoformat()}
    assert api.patch(f"/v1/trips/{priced}", json=moved).status_code == 200
    assert _states(_receipt(api, priced))[0] == ("flight", "no_price", None)


async def test_an_amount_comes_back_in_cents(api, priced):  # noqa: F811
    assert _saved(api, priced, TAXI | {"amount": "1e2"})["extra_costs"][0]["amount"] == "100.00"


@pytest.mark.parametrize(
    "items",
    [
        [TAXI | {"amount": "-1"}],
        [TAXI | {"amount": "1.005"}],
        [TAXI | {"label": "   "}],
        [TAXI | {"kind": "bags"}] * 2,
        [TAXI] * 21,
    ],
)
async def test_bad_costs_are_refused(api, priced, items):  # noqa: F811
    assert _save(api, priced, *items).status_code == 422


async def test_only_the_owner_can_add_costs(api, priced, test_session):  # noqa: F811
    _authorize_client(api, await _create_user(test_session, email="other@example.com"))
    assert _save(api, priced, TAXI).status_code == 404


async def test_switched_off_nothing_shows_and_nothing_is_lost(api, priced, test_session):  # noqa: F811
    _saved(api, priced, TAXI)
    await set_feature_flag(test_session, FeatureFlags.TRIP_RECEIPT, False)
    assert _receipt(api, priced) is None
    refused = _save(api, priced)
    assert (refused.status_code, refused.json()["type"].rsplit("/", 1)[-1]) == (409, "extra-costs-off")
    row = (await test_session.execute(select(TripExtraCosts))).scalars().one()
    assert (str(row.trip_id), len(row.items)) == (priced, 1)


async def test_a_pause_and_an_edit_answer_with_the_receipt(api, priced):  # noqa: F811
    _saved(api, priced, TAXI)
    paused = api.patch(f"/v1/trips/{priced}/status", json={"status": "paused"}).json()["data"]["receipt"]
    assert (_money(paused), paused["next_check_at"]) == ([500, 0, 80, 580, 500], None)
    renamed = api.patch(f"/v1/trips/{priced}", json={"name": "Renamed"}).json()["data"]["receipt"]
    assert renamed == paused


async def test_saving_costs_logs_a_count_and_no_amount(api, priced, caplog):  # noqa: F811
    with caplog.at_level("INFO"):
        _saved(api, priced, TAXI)
    [line] = [record for record in caplog.records if getattr(record, "event", "") == "trips.extra_costs.saved"]
    assert line.count == 1
    assert "Taxi" not in str(line.__dict__) and "80" not in line.getMessage()
