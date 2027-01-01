"""A trip's receipt, and the costs a user adds to it."""

from datetime import timedelta
from decimal import Decimal

import pytest
from app.core.constants import ThresholdType
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.trip_extra_costs import TripExtraCosts
from app.models.trip_prefs import TripHotelPrefs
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


@pytest.fixture
async def priced(api, test_session):  # noqa: F811
    """A trip at $300 for flights and $200 for the hotel, with the feature on."""
    await set_feature_flag(test_session, FeatureFlags.TRIP_RECEIPT, True)
    trip_id = await _trip(api, test_session, "receipt@example.com")
    await _snapshot(test_session, trip_id)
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
    await _snapshot(test_session, priced, age=timedelta(seconds=-5), hotels=[_stay_hotel("Kama", 250)])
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


async def test_a_hotel_without_a_check_out_is_named_and_mutes_a_total_alert(api, test_session):  # noqa: F811
    await set_feature_flag(test_session, FeatureFlags.TRIP_RECEIPT, True)
    one_way = _build_trip_payload() | {"is_round_trip": False, "return_date": None}
    trip_id = await _trip(api, test_session, "oneway@example.com", payload=one_way)
    snapshot = await _snapshot(test_session, trip_id, hotels=[])
    snapshot.hotel_price, snapshot.total_price = None, snapshot.flight_price
    await test_session.commit()
    receipt = _receipt(api, trip_id)
    assert _states(receipt) == [("flight", "tracked", 300), ("hotel", "no_dates", None)]
    assert _money(receipt) == [300, 0, 0, 300, None]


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


async def test_two_first_saves_at_once_keep_one(api, priced, test_session, monkeypatch):  # noqa: F811
    from sqlalchemy.exc import IntegrityError

    async def lost():
        raise IntegrityError("insert", {}, Exception("unique"))

    monkeypatch.setattr(test_session, "commit", lost)
    assert _save(api, priced, TAXI).status_code == 409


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
