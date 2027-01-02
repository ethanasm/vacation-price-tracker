"""Pricing a trip before tracking it, keeping its picks through an edit, and replacing a tracked trip in one step."""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.core import plans
from app.core.constants import TripStatus
from app.core.errors import PriceCheckWorkflowStartFailed
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.subscription import Subscription
from app.models.trip import Trip
from app.models.trip_draft import TripDraft
from app.models.trip_leg import TripLeg
from app.models.trip_prefs import TripHotelPrefs
from app.models.user import User
from app.routers import trip_drafts as routes
from app.routers import trip_legs as legs_module
from app.routers import trips as trips_module
from app.services import accounts, capacity, trip_drafts
from app.tools.delete_trip import DeleteTripTool
from app.tools.get_trip_details import GetTripDetailsTool
from app.tools.pause_resume import PauseTripTool, ResumeTripTool
from app.tools.set_notification import SetNotificationTool
from app.tools.trigger_refresh import RefreshTripPricesTool
from sqlalchemy import func, select

from tests.test_models import set_test_timestamps
from tests.test_trips import _authorize_client, _create_user

NOW = datetime.now(UTC)
GO = (NOW + timedelta(days=60)).date()
BACK = GO + timedelta(days=7)
URL = "/v1/trip-drafts"
LUFTHANSA = "f1:LH459@" + str(GO)


@pytest.fixture
async def api(client_with_csrf, mock_redis, monkeypatch, test_session):
    monkeypatch.setattr(trips_module, "redis_client", mock_redis)
    checks, running = AsyncMock(), AsyncMock(return_value=False)
    for module in (trips_module, legs_module, routes):
        monkeypatch.setattr(module, "trigger_price_check_workflow", checks)
    for module in (trips_module, trip_drafts):
        monkeypatch.setattr(module, "price_check_running", running)
    monkeypatch.setattr(routes, "redis_client", mock_redis)
    monkeypatch.setattr(routes, "cancel_workflows", AsyncMock(return_value=0))
    client_with_csrf.checks, client_with_csrf.running = checks, running
    await set_feature_flag(test_session, FeatureFlags.JOURNEYS_V2, True)
    await test_session.commit()
    user = await _create_user(test_session, email="drafts@example.com")
    _authorize_client(client_with_csrf, user)
    client_with_csrf.user_id = user.id
    return client_with_csrf


@pytest.fixture
async def trial(api, test_session):
    """One active trip allowed."""
    await set_feature_flag(test_session, FeatureFlags.SUBSCRIPTIONS, True)
    user = await test_session.get(User, api.user_id)
    user.free_access = False
    test_session.add(
        Subscription(
            user_id=api.user_id, store="app_store", product_id="m", is_trial=True, last_event_at=NOW,
            period_started_at=NOW - timedelta(days=1), expires_at=NOW + timedelta(days=13),
        )  # fmt: skip
    )
    await test_session.commit()
    return api


def _form(**more) -> dict:
    return {
        "name": "Denver", "origin_airport": "SFO", "destination_code": "DEN", "is_round_trip": True,
        "depart_date": str(GO), "return_date": str(BACK), "adults": 2,
        "flight_prefs": {"cabin": "economy", "stops_mode": "nonstop"},
        "hotel_prefs": {"city": "Denver", "rooms": 1, "adults_per_room": 2},
        "notification_prefs": {"threshold_value": 0, "notify_without_threshold": True}, **more,
    }  # fmt: skip


def _draft(api, **more) -> dict:
    response = api.post(URL, json=_form(**more), headers={"X-Idempotency-Key": str(uuid.uuid4())})
    assert response.status_code == 201, response.text
    return response.json()["data"]


async def _munich(session, user_id, name="Munich") -> Trip:
    trip = Trip(
        user_id=user_id, name=name, origin_airport="SFO", destination_code="MUC", depart_date=GO, return_date=BACK
    )
    set_test_timestamps(trip)
    session.add(trip)
    await session.commit()
    return trip


async def _price(session, trip_id: str, at: datetime | None = None) -> None:
    session.add(
        PriceSnapshot(
            trip_id=uuid.UUID(trip_id), flight_price=Decimal(900), hotel_price=Decimal(700), total_price=Decimal(1600),
            created_at=at or datetime.now(UTC) + timedelta(seconds=1), raw_data={},
        )  # fmt: skip
    )
    await session.commit()


async def _end(session, trip_id: str) -> None:
    (await session.get(TripDraft, uuid.UUID(trip_id))).expires_at = NOW - timedelta(seconds=1)
    await session.commit()


async def _status(session, trip: Trip) -> TripStatus:
    await session.refresh(trip)
    return trip.status


async def test_nothing_answers_while_the_switch_is_off(api, test_session):
    await set_feature_flag(test_session, FeatureFlags.JOURNEYS_V2, False)
    await test_session.commit()
    assert api.get(URL).status_code == 404
    assert api.post(URL, json=_form()).status_code == 404


async def test_a_draft_is_priced_but_listed_nowhere(api, test_session):
    draft = _draft(api)
    assert (draft["name"], draft["check"], draft["source"]) == ("Denver", "running", "vpt")
    api.checks.assert_awaited_once_with(uuid.UUID(draft["trip_id"]), replace=True)
    assert api.get("/v1/trips").json()["data"] == []
    assert api.get("/v1/trips").json()["meta"]["total"] == 0
    assert await accounts.stored_trips(test_session, api.user_id) == 0
    detail = api.get(f"/v1/trips/{draft['trip_id']}").json()["data"]["trip"]
    assert detail["name"] == "Denver"
    assert detail["status"] == "paused"
    assert (await test_session.execute(select(func.count()).select_from(NotificationRule))).scalar_one() == 0


async def test_a_draft_opens_on_another_device_until_it_ends(api, test_session):
    assert api.get(URL).json()["data"] is None
    draft = _draft(api)
    assert api.get(URL).json()["data"]["trip_id"] == draft["trip_id"]
    await _end(test_session, draft["trip_id"])
    assert api.get(URL).json()["data"] is None


async def test_the_check_is_followed_to_its_end(api, test_session):
    draft = _draft(api)
    api.running.return_value = True
    assert api.get(URL).json()["data"]["check"] == "running"
    row = await test_session.get(TripDraft, uuid.UUID(draft["trip_id"]))
    row.searched_at = datetime.now(UTC) - timedelta(seconds=30)
    await test_session.commit()
    api.running.return_value = False
    assert api.get(URL).json()["data"]["check"] == "failed"
    api.running.return_value = None
    assert api.get(URL).json()["data"]["check"] == "running"
    await _price(test_session, draft["trip_id"])
    assert api.get(URL).json()["data"]["check"] == "done"


async def test_a_check_that_did_not_start_can_be_asked_for_again(api):
    api.checks.side_effect = PriceCheckWorkflowStartFailed()
    draft = _draft(api)
    assert draft["check"] == "failed"
    api.checks.side_effect = None
    assert api.post(f"{URL}/{draft['trip_id']}/check").json()["data"]["check"] == "running"
    api.post(f"{URL}/{draft['trip_id']}/check")
    assert api.checks.await_count == 2


async def test_asking_again_follows_the_rules_of_any_refresh(api, test_session, mock_redis):
    draft = _draft(api)
    url = f"{URL}/{draft['trip_id']}/check"
    await _price(test_session, draft["trip_id"])
    api.checks.reset_mock()
    mock_redis.set.return_value = None
    assert api.post(url).status_code == 429
    mock_redis.set.return_value = True
    await set_feature_flag(test_session, FeatureFlags.MANUAL_REFRESH, False)
    await test_session.commit()
    assert api.post(url).status_code == 503
    api.checks.assert_not_awaited()
    await set_feature_flag(test_session, FeatureFlags.MANUAL_REFRESH, True)
    await test_session.commit()
    assert api.post(url).status_code == 200
    api.checks.assert_awaited_once()


async def test_old_prices_never_answer_for_new_dates(api, test_session):
    draft = _draft(api)
    url = f"{URL}/{draft['trip_id']}"
    await _price(test_session, draft["trip_id"], datetime.now(UTC))
    api.checks.side_effect = PriceCheckWorkflowStartFailed()
    moved = _form(depart_date=str(GO + timedelta(days=1)))
    assert api.put(url, json=moved).json()["data"]["check"] == "failed"
    api.checks.side_effect = None
    api.checks.reset_mock()
    assert api.post(f"{url}/track", json={}).status_code == 200
    api.checks.assert_awaited_once()


async def test_a_new_picks_check_is_followed_too(api, test_session):
    draft = _draft(api)
    await _price(test_session, draft["trip_id"])
    api.running.return_value = True
    assert api.get(URL).json()["data"]["check"] == "running"


async def test_without_searches_left_the_draft_says_so(api, monkeypatch):
    monkeypatch.setattr(accounts, "may_start_check", AsyncMock(return_value=False))
    assert _draft(api)["check"] == "not_started"
    api.checks.assert_not_awaited()


async def test_a_new_draft_replaces_the_earlier_one(api, test_session):
    first, second = _draft(api), _draft(api, name="Vail")
    assert api.get(URL).json()["data"]["trip_id"] == second["trip_id"]
    assert await test_session.get(Trip, uuid.UUID(first["trip_id"])) is None


async def test_a_draft_from_pinpoints_lasts_half_an_hour_from_its_arrival(api):
    soon = datetime.now(UTC) + timedelta(minutes=12)
    draft = _draft(api, source="pinpoints", expires_at=soon.isoformat())
    assert datetime.fromisoformat(draft["expires_at"]) == soon
    later = _draft(api, source="pinpoints_ios", expires_at=(soon + timedelta(days=2)).isoformat())
    assert datetime.fromisoformat(later["expires_at"]) <= datetime.now(UTC) + timedelta(minutes=30)
    gone = api.post(URL, json=_form(source="pinpoints", expires_at=(NOW - timedelta(minutes=1)).isoformat()))
    assert gone.status_code == 410
    # An edit doesn't stretch it.
    api.put(f"{URL}/{later['trip_id']}", json=_form(adults=3))
    assert api.get(URL).json()["data"]["expires_at"] == later["expires_at"]


# --- r14, second check: picks stay through an unchanged edit --------------------------


async def _pick(session, trip_id: str) -> None:
    leg = (
        (await session.execute(select(TripLeg).where(TripLeg.trip_id == uuid.UUID(trip_id)).order_by(TripLeg.position)))
        .scalars()
        .first()
    )
    leg.picked_key, leg.picked_label, leg.picked_at = LUFTHANSA, "Lufthansa 459", NOW
    hotel = (
        (await session.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == uuid.UUID(trip_id))))
        .scalars()
        .one()
    )
    hotel.picked_hotel_key, hotel.picked_hotel_name = "h2:platzl", "Platzl Hotel"
    await session.commit()


async def _picks(session, trip_id: str) -> tuple[str | None, str | None]:
    session.expire_all()
    leg = (
        (await session.execute(select(TripLeg).where(TripLeg.trip_id == uuid.UUID(trip_id), TripLeg.retired_at.is_(None), TripLeg.position == 0)))
        .scalars()
        .one()
    )
    hotel = (
        (await session.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == uuid.UUID(trip_id))))
        .scalars()
        .one()
    )
    return leg.picked_key, hotel.picked_hotel_name


@pytest.mark.parametrize(
    ("change", "kept", "checks"),
    [
        ({}, (LUFTHANSA, "Platzl Hotel"), 0),
        ({"name": "Alps"}, (LUFTHANSA, "Platzl Hotel"), 0),
        ({"adults": 3}, (LUFTHANSA, "Platzl Hotel"), 1),
        ({"flight_prefs": {"cabin": "business", "stops_mode": "nonstop"}}, (LUFTHANSA, "Platzl Hotel"), 1),
        ({"hotel_prefs": {"city": "Denver", "rooms": 2, "adults_per_room": 1}}, (LUFTHANSA, "Platzl Hotel"), 1),
        ({"return_date": str(BACK + timedelta(days=1))}, (LUFTHANSA, "Platzl Hotel"), 1),
        ({"depart_date": str(GO - timedelta(days=1))}, (None, "Platzl Hotel"), 1),
        ({"hotel_prefs": {"city": "Boulder", "rooms": 1, "adults_per_room": 2}}, (LUFTHANSA, None), 1),
    ],
)
async def test_an_edit_keeps_the_picks_it_does_not_change(api, test_session, change, kept, checks):
    draft = _draft(api)
    await _price(test_session, draft["trip_id"])
    await _pick(test_session, draft["trip_id"])
    api.checks.reset_mock()
    response = api.put(f"{URL}/{draft['trip_id']}", json=_form(**change))
    assert response.status_code == 200, response.text
    assert await _picks(test_session, draft["trip_id"]) == kept
    assert api.checks.await_count == checks
    if not checks:
        assert response.json()["data"]["check"] == "done"
        detail = api.get(f"/v1/trips/{draft['trip_id']}").json()["data"]["trip"]
        assert (detail["legs"][0]["picked_key"], detail["picked_hotel"]["name"]) == (LUFTHANSA, "Platzl Hotel")


async def test_an_unchanged_edit_asks_again_when_its_prices_are_old(api, test_session):
    draft = _draft(api)
    row = await test_session.get(TripDraft, uuid.UUID(draft["trip_id"]))
    row.searched_at = NOW - timedelta(hours=9)
    await _price(test_session, draft["trip_id"], NOW - timedelta(hours=8))
    await _pick(test_session, draft["trip_id"])
    api.checks.reset_mock()
    assert api.put(f"{URL}/{draft['trip_id']}", json=_form()).json()["data"]["check"] == "running"
    api.checks.assert_awaited_once()
    assert await _picks(test_session, draft["trip_id"]) == (LUFTHANSA, "Platzl Hotel")


async def test_prices_for_other_travelers_are_forgotten(api, test_session):
    draft = _draft(api)
    await _price(test_session, draft["trip_id"])
    api.put(f"{URL}/{draft['trip_id']}", json=_form(adults=3))
    assert api.get(f"/v1/trips/{draft['trip_id']}").json()["data"]["price_history"] == []


async def test_any_kind_of_trip_can_become_another(api):
    draft = _draft(api)
    far = [("SFO", "DEN", GO), ("DEN", "ORD", GO + timedelta(days=2)), ("ORD", "SFO", BACK)]
    legs = [{"origin": a, "destination": b, "depart_date": str(day)} for a, b, day in far]
    url = f"{URL}/{draft['trip_id']}"
    assert api.put(url, json=_form(legs=legs)).status_code == 200
    one_way = api.put(url, json=_form(is_round_trip=False, return_date=None, track_hotels=False))
    assert one_way.status_code == 200
    assert one_way.json()["data"]["return_date"] is None


def _dropped(api) -> list[str]:
    return [each["label"] for each in api.get(URL).json()["data"]["dropped_picks"]]


async def test_a_pick_an_edit_let_go_is_named_until_it_is_answered(api, test_session):
    draft = _draft(api)
    await _price(test_session, draft["trip_id"])
    await _pick(test_session, draft["trip_id"])
    url = f"{URL}/{draft['trip_id']}"
    moved = _form(depart_date=str(GO - timedelta(days=1)), hotel_prefs={"city": "Boulder", "rooms": 1, "adults_per_room": 2})
    named = api.put(url, json=moved).json()["data"]["dropped_picks"]
    assert [each["label"] for each in named] == ["Lufthansa 459", "Platzl Hotel"]
    assert (named[0]["leg_id"] is None, named[1]["leg_id"]) == (False, None)
    # Another device, and a second edit, still name them, and nothing is tracked meanwhile.
    api.put(url, json=moved)
    assert _dropped(api) == ["Lufthansa 459", "Platzl Hotel"]
    refused = api.post(f"{url}/track", json={})
    assert (refused.status_code, "Lufthansa 459 and Platzl Hotel" in refused.json()["detail"]) == (409, True)
    # An answer for the flight is none for the hotel.
    leg = f"/v1/trips/{draft['trip_id']}/legs/{named[0]['leg_id']}/pick"
    assert api.patch(leg, json={"key": None}).status_code == 200
    assert _dropped(api) == ["Platzl Hotel"]
    assert api.put(f"/v1/trips/{draft['trip_id']}/hotel-pick", json={"key": None}).status_code == 200
    assert _dropped(api) == []
    assert api.post(f"{url}/track", json={}).status_code == 200


async def test_the_cheapest_can_take_every_lost_picks_place_without_a_search(api, test_session):
    draft = _draft(api)
    await _price(test_session, draft["trip_id"])
    await _pick(test_session, draft["trip_id"])
    url = f"{URL}/{draft['trip_id']}"
    api.put(url, json=_form(depart_date=str(GO - timedelta(days=1))))
    api.checks.reset_mock()
    assert api.post(f"{url}/use-cheapest").json()["data"]["dropped_picks"] == []
    api.checks.assert_not_awaited()
    # A flight that is no longer flown has no pick to answer for.
    await _pick(test_session, draft["trip_id"])
    api.put(url, json=_form(track_flights=False, flight_prefs=None))
    assert _dropped(api) == []


async def test_a_review_that_ended_opens_again_with_its_picks(api, test_session):
    draft = _draft(api)
    await _price(test_session, draft["trip_id"])
    await _pick(test_session, draft["trip_id"])
    row = await test_session.get(TripDraft, uuid.UUID(draft["trip_id"]))
    row.expires_at = NOW - timedelta(minutes=1)
    await test_session.commit()
    api.checks.reset_mock()
    key = {"X-Idempotency-Key": str(uuid.uuid4())}
    # Sent twice because the first answer was lost, and then from another device that still shows the end.
    for headers in (key, key, {"X-Idempotency-Key": str(uuid.uuid4())}):
        again = api.post(URL, json=_form(continues=draft["trip_id"]), headers=headers).json()["data"]
        assert (again["trip_id"], again["dropped_picks"]) == (draft["trip_id"], [])
    api.checks.assert_not_awaited()
    assert again["trip_id"] == draft["trip_id"]
    assert datetime.fromisoformat(again["expires_at"]) > NOW + timedelta(hours=23)
    assert await _picks(test_session, draft["trip_id"]) == (LUFTHANSA, "Platzl Hotel")
    # Going elsewhere from there names them, as it would have before the end.
    await _end(test_session, draft["trip_id"])
    moved = _draft(
        api, continues=draft["trip_id"], destination_code="ORD", hotel_prefs={"city": "Chicago", "rooms": 1, "adults_per_room": 2}
    )
    assert [each["label"] for each in moved["dropped_picks"]] == ["Lufthansa 459", "Platzl Hotel"]
    # A new trip is a new trip, and so is one that continues a draft of someone else's or none.
    await _end(test_session, draft["trip_id"])
    assert _draft(api)["trip_id"] != draft["trip_id"]
    assert _draft(api, continues=str(uuid.uuid4()))["dropped_picks"] == []


def _tour(*flights) -> dict:
    legs = [{"origin": a, "destination": b, "depart_date": str(GO + timedelta(days=day))} for a, b, day in flights]
    return _form(legs=legs)


async def _pick_legs(session, trip_id: str, **labels) -> None:
    legs = (await session.execute(select(TripLeg).where(TripLeg.trip_id == uuid.UUID(trip_id)))).scalars()
    for leg in legs:
        if leg.retired_at is None and leg.origin in labels:
            leg.picked_key = leg.picked_label = labels[leg.origin]
    await session.commit()


async def test_a_lost_pick_follows_its_flight_when_others_come_and_go(api, test_session):
    a, b, c = ("SFO", "DEN", 0), ("DEN", "ORD", 3), ("ORD", "SFO", 6)
    later = ("DEN", "ORD", 4)
    front = ("LAX", "SFO", -1)
    for edits, expected in (
        ([(a, later, c), (later, c)], [("DEN", "UA2")]),
        ([(later, c)], [("DEN", "UA2")]),
        ([(a, later, c), (front, a, later, c)], [("DEN", "UA2")]),
        ([(a, c)], []),
        ([(("SFO", "DEN", 1), later, c)], [("SFO", "UA1"), ("DEN", "UA2")]),
    ):
        url = f"{URL}/{_draft(api, **_tour(a, b, c))['trip_id']}"
        await _pick_legs(test_session, url[-36:], SFO="UA1", DEN="UA2", ORD="UA3")
        for flights in edits:
            named = api.put(url, json=_tour(*flights))
            assert named.status_code == 200, named.text
        origins = {leg["id"]: leg["origin"] for leg in api.get(f"/v1/trips/{url[-36:]}").json()["data"]["trip"]["legs"]}
        dropped = named.json()["data"]["dropped_picks"]
        assert [(origins[each["leg_id"]], each["label"]) for each in dropped] == expected, edits
        assert api.post(f"{url}/track", json={}).status_code == (409 if expected else 200)
        for trip in (await test_session.execute(select(Trip))).scalars():
            await test_session.delete(trip)
        await test_session.commit()


async def test_a_flight_filled_in_with_another_is_no_answer(api, test_session):
    draft = _draft(api)
    await _price(test_session, draft["trip_id"])
    await _pick(test_session, draft["trip_id"])
    url = f"{URL}/{draft['trip_id']}"
    api.put(url, json=_form(depart_date=str(GO - timedelta(days=1))))
    await _pick_legs(test_session, draft["trip_id"], SFO="UA 7")
    (named,) = api.get(URL).json()["data"]["dropped_picks"]
    assert (named["label"], named["filled_with"]) == ("Lufthansa 459", "UA 7")
    assert api.post(f"{url}/track", json={}).status_code == 409
    api.post(f"{url}/use-cheapest")
    assert api.post(f"{url}/track", json={}).status_code == 200


@pytest.mark.parametrize("source", ["pinpoints", "pinpoints_ios"])
async def test_a_confirmation_sent_again_makes_nothing_new(api, test_session, source):
    key = {"X-Idempotency-Key": str(uuid.uuid4())}
    form = _form(source=source, expires_at=(datetime.now(UTC) + timedelta(minutes=12)).isoformat())
    assert api.post(URL, json=form).status_code == 400
    first = api.post(URL, json=form, headers=key).json()["data"]
    again = api.post(URL, json=form, headers=key)
    assert (again.status_code, again.json()["data"]["trip_id"]) == (201, first["trip_id"])
    api.checks.assert_awaited_once()
    # A newer choice stays, and so does a trip it became.
    newer = _draft(api, source=source, origin_airport="LAX")
    refused = api.post(URL, json=form, headers=key)
    assert (refused.status_code, refused.json()["type"].rsplit("/")[-1]) == (409, "draft-confirmation-used")
    assert api.get(URL).json()["data"]["trip_id"] == newer["trip_id"]
    assert api.checks.await_count == 2
    # The same words from someone else are another confirmation.
    _authorize_client(api, await _create_user(test_session, email="other@example.com"))
    assert api.post(URL, json=form, headers=key).json()["data"]["trip_id"] not in (first["trip_id"], newer["trip_id"])


# --- r14, first check: a failed replacement leaves the tracked trip alone --------------


async def test_a_replacement_pauses_the_old_trip_and_tracks_the_new_one_once(trial, test_session):
    munich = await _munich(test_session, trial.user_id)
    draft = _draft(trial)
    await _price(test_session, draft["trip_id"])
    trial.checks.reset_mock()
    url = f"{URL}/{draft['trip_id']}/track"

    full = trial.post(url, json={})
    assert (full.status_code, full.json()["pausing_helps"]) == (400, True)
    assert await _status(test_session, munich) == TripStatus.ACTIVE

    done = trial.post(url, json={"pause_trip_id": str(munich.id)}).json()["data"]
    assert done == {
        "trip_id": draft["trip_id"], "name": "Denver", "created": True,
        "paused": {"id": str(munich.id), "name": "Munich"},
    }  # fmt: skip
    assert await _status(test_session, munich) == TripStatus.PAUSED
    trial.checks.assert_not_awaited()  # Its prices are minutes old.

    again = trial.post(url, json={"pause_trip_id": str(munich.id)}).json()["data"]
    assert (again["trip_id"], again["created"], again["paused"]["name"]) == (draft["trip_id"], False, "Munich")
    listed = {trip["name"]: trip["status"] for trip in trial.get("/v1/trips").json()["data"]}
    assert listed == {"Munich": "paused", "Denver": "active"}
    rule = (await test_session.execute(select(NotificationRule))).scalars().one()
    assert (str(rule.trip_id), rule.notify_without_threshold) == (draft["trip_id"], True)


async def test_a_draft_that_ends_while_deciding_leaves_the_old_trip_tracked(trial, test_session):
    munich = await _munich(test_session, trial.user_id)
    draft = _draft(trial, source="pinpoints")
    await _end(test_session, draft["trip_id"])
    response = trial.post(f"{URL}/{draft['trip_id']}/track", json={"pause_trip_id": str(munich.id)})
    assert response.status_code == 410
    assert response.json()["type"].endswith("/draft-expired")
    assert await _status(test_session, munich) == TripStatus.ACTIVE


async def test_a_discarded_draft_leaves_the_old_trip_tracked(trial, test_session):
    munich = await _munich(test_session, trial.user_id)
    draft = _draft(trial)
    assert trial.delete(f"{URL}/{draft['trip_id']}").status_code == 204
    response = trial.post(f"{URL}/{draft['trip_id']}/track", json={"pause_trip_id": str(munich.id)})
    assert response.status_code == 404
    assert await _status(test_session, munich) == TripStatus.ACTIVE
    assert trial.delete(f"{URL}/{draft['trip_id']}").status_code == 404


async def test_a_save_that_fails_leaves_the_old_trip_tracked_and_the_draft_there(trial, test_session, monkeypatch):
    munich = await _munich(test_session, trial.user_id)
    draft = _draft(trial)
    url = f"{URL}/{draft['trip_id']}/track"
    real = capacity.Room.check

    async def full(_self):
        raise capacity.TripLimitExceeded("No room today.")

    monkeypatch.setattr(capacity.Room, "check", full)
    assert trial.post(url, json={"pause_trip_id": str(munich.id)}).status_code == 400
    await test_session.rollback()  # The app gives each request its own session.
    assert await _status(test_session, munich) == TripStatus.ACTIVE
    assert trial.get(URL).json()["data"]["trip_id"] == draft["trip_id"]

    monkeypatch.setattr(capacity.Room, "check", real)
    assert trial.post(url, json={"pause_trip_id": str(munich.id)}).json()["data"]["created"] is True
    assert await _status(test_session, munich) == TripStatus.PAUSED


async def test_someone_elses_trip_is_never_paused(trial, test_session):
    other = await _create_user(test_session, email="other@example.com")
    theirs = await _munich(test_session, other.id)
    draft = _draft(trial)
    done = trial.post(f"{URL}/{draft['trip_id']}/track", json={"pause_trip_id": str(theirs.id)}).json()["data"]
    assert done["paused"] is None
    assert await _status(test_session, theirs) == TripStatus.ACTIVE


# --- Resuming a paused trip in another's place --------------------------------------


async def _two_trips(session, user_id):
    """Munich is tracked; Vienna is paused."""
    vienna = await _munich(session, user_id)
    vienna.name, vienna.status = "Vienna", TripStatus.PAUSED
    await session.commit()
    return await _munich(session, user_id), vienna


async def test_resuming_a_trip_pauses_the_one_it_replaces(trial, test_session):
    munich, vienna = await _two_trips(test_session, trial.user_id)
    url = f"/v1/trips/{vienna.id}/status"
    full = trial.patch(url, json={"status": "active"})
    assert (full.status_code, full.json()["pausing_helps"]) == (400, True)
    done = trial.patch(url, json={"status": "active", "pause_trip_id": str(munich.id)})
    assert done.status_code == 200, done.text
    assert done.json()["meta"] == {"paused_trip_id": str(munich.id)}
    assert await _status(test_session, munich) == TripStatus.PAUSED
    assert await _status(test_session, vienna) == TripStatus.ACTIVE
    # Munich is paused already, so it makes no room for a third.
    again = trial.patch(url, json={"status": "active", "pause_trip_id": str(munich.id)})
    assert again.status_code == 200
    # Vienna is tracked already, so another trip isn't paused for it.
    oslo = await _munich(test_session, trial.user_id, "Oslo")
    other = trial.patch(url, json={"status": "active", "pause_trip_id": str(oslo.id)})
    assert (other.status_code, other.json()["meta"]) == (200, None)
    assert await _status(test_session, oslo) == TripStatus.ACTIVE


async def test_a_resume_that_fails_pauses_nothing(trial, test_session, monkeypatch):
    munich, vienna = await _two_trips(test_session, trial.user_id)

    async def full(_self):
        raise capacity.TripLimitExceeded("No room today.")

    monkeypatch.setattr(capacity.Room, "check", full)
    body = {"status": "active", "pause_trip_id": str(munich.id)}
    assert trial.patch(f"/v1/trips/{vienna.id}/status", json=body).status_code == 400
    await test_session.rollback()  # The app gives each request its own session.
    assert await _status(test_session, munich) == TripStatus.ACTIVE
    assert await _status(test_session, vienna) == TripStatus.PAUSED


async def test_a_resume_never_pauses_someone_elses_trip(trial, test_session):
    _, vienna = await _two_trips(test_session, trial.user_id)
    other = await _create_user(test_session, email="other@example.com")
    theirs = await _munich(test_session, other.id)
    body = {"status": "active", "pause_trip_id": str(theirs.id)}
    assert trial.patch(f"/v1/trips/{vienna.id}/status", json=body).status_code == 404
    await test_session.rollback()
    assert await _status(test_session, theirs) == TripStatus.ACTIVE


async def test_a_taken_name_gets_a_number_and_old_prices_a_check(api, test_session):
    await _munich(test_session, api.user_id)
    draft = _draft(api, name="Munich")
    (await test_session.get(TripDraft, uuid.UUID(draft["trip_id"]))).searched_at = NOW - timedelta(hours=9)
    await _price(test_session, draft["trip_id"], datetime.now(UTC) - timedelta(hours=8))
    api.checks.reset_mock()
    url = f"{URL}/{draft['trip_id']}/track"
    assert api.post(url, json={}).json()["data"]["name"] == "Munich (2)"
    api.checks.assert_awaited_once()


async def test_a_running_check_is_not_started_twice(api):
    draft = _draft(api)
    api.running.return_value = True
    api.checks.reset_mock()
    assert api.post(f"{URL}/{draft['trip_id']}/track", json={}).status_code == 200
    api.checks.assert_not_awaited()


async def test_a_trip_that_is_no_draft_and_not_tracked_is_refused(api, test_session):
    munich = await _munich(test_session, api.user_id)
    munich.status = TripStatus.PAUSED
    await test_session.commit()
    assert api.post(f"{URL}/{munich.id}/track", json={}).status_code == 404


async def test_a_name_taken_in_the_same_moment_is_a_refusal(api, test_session, monkeypatch):
    await _munich(test_session, api.user_id)
    draft = _draft(api)
    monkeypatch.setattr(routes, "_free_name", AsyncMock(return_value="Munich"))
    assert api.post(f"{URL}/{draft['trip_id']}/track", json={}).status_code == 409
    test_session.expire_all()
    assert api.get(URL).json()["data"]["trip_id"] == draft["trip_id"]


# --- Around it -------------------------------------------------------------------------


async def test_a_draft_is_changed_only_by_its_own_routes(api, test_session):
    trip_id = _draft(api)["trip_id"]
    assert api.patch(f"/v1/trips/{trip_id}", json={"name": "Mine"}).status_code == 404
    assert api.patch(f"/v1/trips/{trip_id}/status", json={"status": "active"}).status_code == 404
    bought = {"kind": "flight", "price": "900", "purchased_on": str(date.today()), "label": "LH 459"}
    assert api.post(f"/v1/trips/{trip_id}/purchases", json=bought).status_code == 404


async def test_the_assistant_does_not_touch_a_draft(api, test_session):
    trip_id = _draft(api)["trip_id"]
    tools = (SetNotificationTool, PauseTripTool, ResumeTripTool, DeleteTripTool, RefreshTripPricesTool, GetTripDetailsTool)
    for tool in tools:
        answer = await tool().execute({"trip_id": trip_id, "threshold_value": 900}, str(api.user_id), test_session)
        assert not answer.success and "not found" in answer.error.lower(), tool.__name__


async def test_deleting_every_trip_takes_the_draft_too(api, test_session):
    await _munich(test_session, api.user_id)
    _draft(api)
    assert api.delete("/v1/trips").json()["data"]["deleted_count"] == 1
    assert api.get(URL).json()["data"] is None


async def test_an_account_without_a_plan_or_room_gets_no_draft(trial, test_session, monkeypatch):
    monkeypatch.setattr(plans, "STORED_TRIPS", 1)
    await _munich(test_session, trial.user_id)
    assert trial.post(URL, json=_form()).status_code == 400
    (await test_session.execute(select(Subscription))).scalars().one().expires_at = NOW - timedelta(days=9)
    await test_session.commit()
    assert trial.post(URL, json=_form()).status_code == 403


async def test_expired_drafts_are_deleted_but_never_a_tracked_trip(api, test_session):
    draft = _draft(api)
    assert await trip_drafts.purge_expired(test_session) == 0
    await _end(test_session, draft["trip_id"])
    assert await trip_drafts.purge_expired(test_session) == 0
    row = await test_session.get(TripDraft, uuid.UUID(draft["trip_id"]))
    row.expires_at = NOW - trip_drafts.REOPENS - timedelta(minutes=1)
    await test_session.commit()
    assert await trip_drafts.purge_expired(test_session) == 1
    test_session.expire_all()
    assert await test_session.get(Trip, uuid.UUID(draft["trip_id"])) is None

    resumed = _draft(api)
    (await test_session.get(Trip, uuid.UUID(resumed["trip_id"]))).status = TripStatus.ACTIVE
    await _end(test_session, resumed["trip_id"])
    await trip_drafts.purge_expired(test_session)
    test_session.expire_all()
    assert await test_session.get(Trip, uuid.UUID(resumed["trip_id"])) is not None
