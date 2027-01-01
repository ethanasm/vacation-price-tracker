"""A change is refused when the daily checks it promises would not fit, and scheduled checks come before anything else."""

import asyncio
import itertools
import uuid
from dataclasses import replace
from datetime import UTC, datetime, time, timedelta
from unittest.mock import AsyncMock

import pytest
from app.clients.searchapi import SearchApiClient
from app.core import plans, quota, spend
from app.core.config import settings
from app.core.constants import TripStatus
from app.core.errors import DailyLimitReached, GlobalBudgetExceeded, MeterUnavailable, TripLimitExceeded
from app.core.quota import global_budget_used, incr_and_check_global_budget
from app.core.schedules import daily_runs_before
from app.models.feature_flag import FeatureFlag
from app.models.price_snapshot import PriceSnapshot
from app.models.subscription import Subscription
from app.models.trip import Trip
from app.models.trip_leg import TripLeg
from app.services import accounts, capacity, checks_due
from app.tools.create_trip import CreateTripTool
from app.tools.pause_resume import ResumeTripTool
from mcp_budget_governor import BackendUnavailable
from redis.exceptions import ConnectionError as RedisDown
from sqlalchemy import func, select

from tests.routers import test_excluded_offers, test_purchases, test_trip_legs
from tests.services.test_usage_month import FOURTEEN, NINE, SEARCH, TEN, _month, _traveler
from tests.test_snapshot_prices import _stay_hotel

api = test_trip_legs.api
NOW = datetime.now(UTC)
SEARCHES = spend.SEARCHAPI_SEARCHES


@pytest.fixture(autouse=True)
def one_run_a_day(monkeypatch):
    monkeypatch.setattr(settings, "auth_allowed_emails", "")
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", "")
    monkeypatch.setattr(settings, "searchapi_daily_searches", 320)
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.50)
    monkeypatch.setattr(settings, "price_check_timezone", "America/Los_Angeles")
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 5 * * *")
    monkeypatch.setattr(settings, "retry_failed_cron", "0 9,15 * * *")


async def _subscriber(session, trips, *, away=60, trial=False, ends_in=30):
    """An account with a plan and ``trips``, given by the flights of each ticket."""
    user = await _traveler(session, trips, NOW + timedelta(days=away))
    user.approved = True
    session.add(FeatureFlag(name="subscriptions", description="", enabled=True))
    days = 14 if trial else 30
    session.add(
        Subscription(
            user_id=user.id, store="app_store", product_id="m", is_trial=trial, last_event_at=NOW,
            period_started_at=NOW + timedelta(days=ends_in - days), expires_at=NOW + timedelta(days=ends_in),
        )
    )  # fmt: skip
    await session.commit()
    return user


async def _admits(session, user) -> bool:
    """Whether the account may resume its last trip, with the others running."""
    last = (await session.execute(select(Trip).where(Trip.user_id == user.id).order_by(Trip.created_at.desc()))).scalars().first()
    last.status = TripStatus.PAUSED
    await session.commit()
    room = await capacity.measure(session, user.id)
    last.status = TripStatus.ACTIVE
    try:
        await room.check()
    except TripLimitExceeded:
        return False
    return True


SHAPES = {"nine": NINE, "ten": TEN, "fourteen": FOURTEEN}


@pytest.mark.parametrize("names", list(itertools.combinations_with_replacement(SHAPES, 3)) + [("fourteen",) * 2, ("ten",) * 2])
async def test_every_set_of_trips_that_is_admitted_gets_all_its_checks(test_session, names, monkeypatch):
    """Over 31 days, with everything else the plan allows used on the first (V05)."""
    trips = [SHAPES[name] for name in names]
    user = await _subscriber(test_session, trips)
    admitted = await _admits(test_session, user)
    assert admitted is (names in {("nine",) * 3, ("ten",) * 2})
    await test_session.rollback()
    if admitted:
        for model in (Trip, Subscription):
            for row in (await test_session.execute(select(model))).scalars():
                await test_session.delete(row)
        await test_session.delete(user)
        await test_session.commit()
        monkeypatch.setattr(settings, "user_daily_usd_cap", 100.0)
        assert (await _month(test_session, trips, days=31, plan=plans.STANDARD))["skipped"] == 0


async def test_a_trial_covers_its_own_days_and_not_a_month(test_session):
    user = await _subscriber(test_session, [TEN], trial=True, ends_in=14)
    assert await _admits(test_session, user)


async def test_what_was_already_used_this_month_counts(test_session, monkeypatch):
    user = await _subscriber(test_session, [NINE] * 3)
    account = await accounts.load_account(test_session, user.id)
    allowance = await accounts.allowance_of(test_session, account)
    payer = spend.Subject(str(user.id), allowance=allowance, daily_check=True)
    await spend._hold_allowance(payer, spend.SEARCHAPI, 300 * SEARCH)
    assert not await _admits(test_session, user)
    await test_session.rollback()
    await test_session.refresh(user)

    # What can't be read is not promised.
    monkeypatch.setattr(spend._allowances, "used", AsyncMock(side_effect=RedisDown()))
    with pytest.raises(MeterUnavailable):
        await _admits(test_session, user)


async def test_a_change_that_needs_less_is_never_refused(test_session):
    user = await _subscriber(test_session, [FOURTEEN] * 3)
    trip = (await test_session.execute(select(Trip).limit(1))).scalar_one()
    room = await capacity.measure(test_session, user.id)
    trip.name = "renamed"
    await room.check()
    trip.track_hotels = False
    await room.check()


async def test_a_trip_the_apps_day_has_no_room_for_is_refused(test_session, monkeypatch, caplog):
    user = await _subscriber(test_session, [NINE] * 2)
    monkeypatch.setattr(settings, "searchapi_daily_searches", 18)
    assert not await _admits(test_session, user)
    record = next(r for r in caplog.records if getattr(r, "event", "") == "trips.capacity_refused")
    assert (record.limit, record.needed, record.alert) == ("app", 18, "action")


async def _pick_all(session, key: str | None) -> None:
    for leg in (await session.execute(select(TripLeg))).scalars():
        leg.picked_key = key
    await session.commit()


async def test_flights_count_as_not_picked(test_session, monkeypatch):
    """A pick can be cleared, which makes a check dearer, so a trip has to fit without it."""
    user = await _subscriber(test_session, [NINE] * 2)
    account = await accounts.load_account(test_session, user.id)
    open_checks = await accounts.checked_plans(test_session, account)
    await _pick_all(test_session, "k")
    assert await accounts.checked_plans(test_session, account, most=True) == open_checks
    assert await accounts.refresh_searches(test_session, user.id) == 16
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.07)  # 17 searches: enough for 16 and not for 18.
    assert not await _admits(test_session, user)


async def test_a_day_dearer_than_the_owners_daily_dollars_is_refused(test_session, monkeypatch):
    user = await _subscriber(test_session, [NINE] * 2)
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.07)  # 17 searches, and two checks of 9.
    assert not await _admits(test_session, user)
    await test_session.rollback()
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.08)  # 20
    await test_session.refresh(user)
    assert await _admits(test_session, user)


# --- Where trips are saved ---------------------------------------------------------


async def _signed_in(api, session, trips, **kwargs):
    user = await _subscriber(session, trips, **kwargs)
    test_trip_legs._authorize_client(api, user)
    return user


def _body(**more) -> dict:
    day = (NOW + timedelta(days=60)).date()
    legs = [
        {"origin": a, "destination": b, "depart_date": str(day + timedelta(days=2 * n))}
        for n, (a, b) in enumerate(zip(["SFO", "JFK", "LHR", "CDG", "FCO"], ["JFK", "LHR", "CDG", "FCO", "SFO"], strict=True))
    ]
    hotel = {"city": "Rome", "preferred_room_types": ["King"], "check_in": str(day), "check_out": str(day + timedelta(days=8))}
    alert = {"threshold_type": "trip_total", "threshold_value": "500.00"}
    return {"name": "Long", "legs": legs, "track_hotels": True, "hotel_prefs": hotel, "notification_prefs": alert, **more}


async def test_a_new_trip_that_does_not_fit_is_not_saved(api, test_session):
    await _signed_in(api, test_session, [FOURTEEN, FOURTEEN])
    response = api.post("/v1/trips", json=_body(), headers={"X-Idempotency-Key": "k"})
    assert (response.status_code, response.json()["type"].rsplit("/", 1)[-1]) == (400, "trip-limit-exceeded")
    assert "can't check all of this every day" in response.json()["detail"]
    await test_session.rollback()  # As closing the request's own session does.
    assert (await test_session.execute(select(func.count()).select_from(Trip))).scalar_one() == 2


async def test_a_flight_put_on_its_own_ticket_is_refused_when_it_does_not_fit(api, test_session):
    """Two one-way tickets make a check of 10 searches out of one of 9 (V05)."""
    user = await _signed_in(api, test_session, [NINE, NINE, TEN])
    first = (await test_session.execute(select(Trip).where(Trip.user_id == user.id).order_by(Trip.created_at))).scalars().first()
    legs = (await test_session.execute(select(TripLeg).where(TripLeg.trip_id == first.id))).scalars().all()
    trip = {"id": str(first.id), "legs": [{"id": str(leg.id)} for leg in legs]}
    response = test_trip_legs._group(api, trip, 0, True)
    assert response.status_code == 400, response.text
    await test_session.rollback()  # As closing the request's own session does.
    tickets = (await test_session.execute(select(TripLeg.ticket_id).where(TripLeg.trip_id == uuid.UUID(trip["id"])))).scalars()
    assert len(set(tickets)) == 1
    api.trigger.assert_not_awaited()


async def test_a_pause_that_lets_a_dearer_trip_in_goes_through(api, test_session):
    user = await _signed_in(api, test_session, [NINE, NINE, NINE, FOURTEEN])
    first = (await test_session.execute(select(Trip.id).where(Trip.user_id == user.id).order_by(Trip.created_at))).scalars().first()
    response = api.patch(f"/v1/trips/{first}/status", json={"status": "paused"})
    assert response.status_code == 200, response.text


async def test_the_chat_is_refused_the_same_way_and_goes_on(test_session):
    user = await _subscriber(test_session, [FOURTEEN, FOURTEEN])
    trips = (await test_session.execute(select(Trip))).scalars().all()
    trips[0].status = TripStatus.PAUSED
    await test_session.commit()
    refused = await ResumeTripTool().execute({"trip_id": str(trips[0].id)}, str(user.id), test_session)
    assert "every day" in refused.error
    await test_session.refresh(trips[0])
    assert trips[0].status == TripStatus.PAUSED

    settings_before = settings.searchapi_daily_searches
    settings.searchapi_daily_searches = 15
    try:
        day = (NOW + timedelta(days=60)).date()
        args = {"name": "From chat", "origin_airport": "SFO", "destination_code": "JFK", "depart_date": str(day),
                "return_date": str(day + timedelta(days=5)), "threshold_type": "trip_total", "threshold_value": 500}  # fmt: skip
        refused = await CreateTripTool().execute(args, str(user.id), test_session)
    finally:
        settings.searchapi_daily_searches = settings_before
    assert "most trips we can check" in refused.error
    assert (await test_session.execute(select(func.count()).select_from(Trip))).scalar_one() == 2


async def test_every_change_that_can_cost_more_is_measured(api, test_session, monkeypatch):
    """A resume, an edit, a hotel pick and an undone purchase change nothing when they don't fit."""
    trip_id = await test_purchases._trip(api, test_session, "all@example.com")
    await test_excluded_offers._snapshot(test_session, trip_id, hotels=[_stay_hotel("Ritz", 210), _stay_hotel("Kama", 240)])
    bought = test_purchases._bought(api, trip_id, "flight")
    assert api.patch(f"/v1/trips/{trip_id}/status", json={"status": "paused"}).status_code == 200

    checked = []

    async def full(_room):
        checked.append(1)
        raise TripLimitExceeded("full")

    monkeypatch.setattr(capacity.Room, "check", full)
    path = f"/v1/trips/{trip_id}"
    for number, response in enumerate(
        (
            api.patch(f"{path}/status", json={"status": "active"}),
            api.patch(path, json={"adults": 4}),
            api.put(f"{path}/hotel-pick", json={"key": "h1:kama"}),
            api.delete(f"{path}/purchases/{bought['id']}"),
        ),
        1,
    ):
        assert (response.status_code, response.json()["detail"]) == (400, "full"), number
    assert len(checked) == 4
    await test_session.rollback()
    trip = api.get(path).json()["data"]["trip"]
    assert (trip["status"], trip["adults"], trip["picked_hotel"]) == ("paused", 1, None)
    assert [side["id"] for side in trip["purchases"]] == [bought["id"]]


# --- The day's searches ------------------------------------------------------------


def _at(hour: int) -> datetime:
    return NOW.replace(hour=hour, minute=0, second=0, microsecond=0)


async def test_searches_are_kept_until_the_days_checks_are_done(test_session):
    user = await _subscriber(test_session, [NINE, TEN])
    # 5 AM Pacific is 12:00 or 13:00 UTC.
    kept = await checks_due.kept_for_checks(test_session, user.id, _at(8))
    assert kept == spend.Kept(app=20, own=20)  # 19, and one in twenty for a search sent twice.
    other = await checks_due.kept_for_checks(test_session, uuid.uuid4(), _at(8))
    assert other == spend.Kept(app=20, own=0)
    trips = (await test_session.execute(select(Trip.id).order_by(Trip.created_at))).scalars().all()
    test_session.add(PriceSnapshot(trip_id=trips[0], flight_price=1, raw_data={}, created_at=_at(14)))
    await test_session.commit()
    assert (await checks_due.kept_for_checks(test_session, user.id, _at(15))).app == 11
    assert await checks_due.kept_for_checks(test_session, user.id, _at(23).replace(minute=59)) in (
        spend.Kept(), spend.Kept(app=11, own=11),  # The last retry is 23:00 UTC in winter and 22:00 in summer.
    )  # fmt: skip


async def test_requests_are_billed_with_what_is_kept(test_session):
    user = await _subscriber(test_session, [NINE])
    subject = await accounts.billing_subject(test_session, user.id, user.email)
    assert subject.kept == await checks_due.kept_for_checks(test_session, user.id)
    assert subject.daily_check is False


async def test_optional_work_first_leaves_every_scheduled_check_its_searches():
    """25 accounts whose checks need 297 searches, and ten comparisons of 24 that come first (V08)."""
    checks = [27] * 5 + [9] * 18
    kept = spend.Kept(app=sum(checks))
    client = SearchApiClient("k")

    async def search(subject) -> bool:
        with spend.bill_to(subject):
            try:
                await client._charge_app()
            except GlobalBudgetExceeded:
                return False
        return True

    optional = await asyncio.gather(*(search(spend.Subject(f"c{n % 10}", kept=kept)) for n in range(240)))
    assert sum(optional) == 320 - 297
    scheduled = await asyncio.gather(*(search(spend.Subject(f"s{n}", daily_check=True)) for n in range(297)))
    assert all(scheduled)
    assert await global_budget_used(SEARCHES) == 320  # Nothing refused was left in the count.


async def test_a_travelers_own_optional_work_leaves_their_own_checks():
    """The dollar cap is 125 searches, 27 of them kept."""
    optional = spend.Subject("one", kept=spend.Kept(app=27, own=27))

    async def pay(subject) -> bool:
        with spend.bill_to(subject):
            try:
                async with spend.paid_call(spend.SEARCHAPI):
                    return True
            except DailyLimitReached:
                return False

    assert await spend.searches_remaining(optional) == 98
    assert sum([await pay(optional) for _ in range(125)]) == 98
    assert await spend.searches_remaining(optional) == 0
    assert all([await pay(spend.Subject("one", daily_check=True)) for _ in range(27)])


async def test_a_refusal_says_the_rest_is_kept_and_until_when(caplog):
    """Chat pays from the same dollars, so it is held to what is kept too."""
    subject = spend.Subject("one", kept=spend.Kept(app=100, own=100, wait=600))
    with spend.bill_to(subject):
        await spend.reserve_paid(spend.GROQ, 25 * SEARCH)
        with pytest.raises(DailyLimitReached, match="kept for the daily price update") as chat:
            await spend.reserve_paid(spend.GROQ, 1000)
    assert (chat.value.limit, chat.value.retry_after) == ("assistant", 600)
    with pytest.raises(DailyLimitReached, match="kept for the daily price update"):
        await spend.ensure_paid_budget(subject)
    with spend.bill_to(subject), pytest.raises(DailyLimitReached, match="kept for the daily update") as refused:
        async with spend.paid_call(spend.SEARCHAPI):
            pass
    assert refused.value.retry_after == 600
    with pytest.raises(DailyLimitReached, match="kept for the daily update"):
        await spend.ensure_search_budget(subject)
    assert not [r for r in caplog.records if getattr(r, "event", "") == "cost.cap.reached"]
    with spend.bill_to(replace(subject, kept=spend.Kept())):
        await spend.reserve_paid(spend.GROQ, settings.user_daily_usd_cap_micros - 25 * SEARCH)
    # With the dollars spent, the ordinary limit is the true answer.
    with spend.bill_to(subject):
        with pytest.raises(DailyLimitReached, match="midnight"):
            await spend.reserve_paid(spend.SEARCHAPI, SEARCH)


@pytest.mark.parametrize("action", ["resume", "chat", "create", "split", "undo"])
async def test_nothing_dearer_is_saved_while_redis_cannot_say_what_is_left(api, test_session, monkeypatch, action):
    user = await _signed_in(api, test_session, [NINE] * (3 if action in ("resume", "chat") else 2))
    user_id = user.id
    trip_id = (await test_session.scalars(select(Trip.id).order_by(Trip.created_at.desc()).limit(1))).one()
    url = f"/v1/trips/{trip_id}"
    if action in ("resume", "chat"):
        assert api.patch(url + "/status", json={"status": "paused"}).status_code == 200
    if action == "undo":
        purchase = test_purchases._bought(api, str(trip_id), "hotel")
    if action == "split":
        legs = await test_session.scalars(select(TripLeg.id).where(TripLeg.trip_id == trip_id).order_by(TripLeg.position))
        detail = {"id": str(trip_id), "legs": [{"id": str(leg)} for leg in legs]}
    before = (await capacity.measure(test_session, user_id)).before

    with monkeypatch.context() as down:
        down.setattr(spend._allowances, "used", AsyncMock(side_effect=RedisDown()))
        if action == "chat":
            answer = await ResumeTripTool().execute({"trip_id": str(trip_id)}, str(user_id), test_session)
            assert "Try again shortly" in answer.error
        else:
            if action == "resume":
                answer = api.patch(url + "/status", json={"status": "active"})
            elif action == "create":
                answer = api.post("/v1/trips", json=_body(), headers={"X-Idempotency-Key": "down"})
            elif action == "split":
                answer = test_trip_legs._group(api, detail, 0, True)
            else:
                answer = test_purchases._undo(api, str(trip_id), purchase["id"])
            assert answer.status_code == 503
        await test_session.rollback()  # As the end of the request does.
        test_session.expire_all()
        # Pausing needs nothing more, so it still works.
        other = (await test_session.scalars(select(Trip.id).order_by(Trip.created_at).limit(1))).one()
        assert (await capacity.measure(test_session, user_id)).before == before
        assert api.patch(f"/v1/trips/{other}/status", json={"status": "paused"}).status_code == 200


@pytest.mark.parametrize("gone", ["app", "chat"])
async def test_a_trip_today_has_no_searches_left_for_waits_until_tomorrow(api, test_session, gone):
    user = await _signed_in(api, test_session, [NINE] * 3)
    trip_id = (await test_session.scalars(select(Trip.id).order_by(Trip.created_at.desc()).limit(1))).one()
    url = f"/v1/trips/{trip_id}/status"
    assert api.patch(url, json={"status": "paused"}).status_code == 200
    if gone == "app":
        assert (await incr_and_check_global_budget(SEARCHES, 301, 320, keep=19))[0]  # 19 left, for 27.
    else:
        with spend.bill_to(spend.Subject(str(user.id))):
            await spend.reserve_paid(spend.GROQ, settings.user_daily_usd_cap_micros - 20 * SEARCH)
    refused = api.patch(url, json={"status": "active"})
    assert (refused.status_code, "tomorrow" in refused.json()["detail"]) == (400, True)


async def test_a_search_is_not_sent_when_the_apps_count_cannot_be_read(test_session, monkeypatch):
    """The dollars and the plan's search that were held for it are given back."""
    user = await _subscriber(test_session, [NINE])
    allowance = await accounts.allowance_of(test_session, await accounts.load_account(test_session, user.id))
    payer, client = spend.Subject(str(user.id), allowance=allowance, daily_check=True), SearchApiClient("offline")
    client._request = AsyncMock(return_value={})
    with spend.bill_to(payer):
        with monkeypatch.context() as down:
            down.setattr(quota._backend, "consume", AsyncMock(side_effect=RedisDown()))
            with pytest.raises(MeterUnavailable):
                await client._send({"type": "x"})
        client._request.assert_not_awaited()
        assert (await spend.plan_searches_left(payer), await spend.paid_spend_today(payer)) == (900, 0)
        await client._send({"type": "x"})
    assert (await spend.plan_searches_left(payer), await global_budget_used(SEARCHES)) == (899, 1)


@pytest.mark.parametrize("how", ["cancelled", "refund failed"])
async def test_a_search_stopped_before_it_was_sent_costs_nothing(test_session, monkeypatch, how):
    user = await _subscriber(test_session, [NINE])
    allowance = await accounts.allowance_of(test_session, await accounts.load_account(test_session, user.id))
    payer, client = spend.Subject(str(user.id), allowance=allowance, daily_check=True), SearchApiClient("offline")
    client._request = AsyncMock(return_value={})
    waiting = asyncio.Event()

    async def count():
        waiting.set()
        if how == "cancelled":
            await asyncio.Event().wait()
        raise GlobalBudgetExceeded()

    with spend.bill_to(payer):
        with monkeypatch.context() as patched:
            patched.setattr(client, "_charge_app", count)
            if how == "refund failed":
                patched.setattr(spend._allowances, "add", AsyncMock(side_effect=RedisDown()))
            search = asyncio.create_task(client._send({"type": "x"}))
            await waiting.wait()
            if how == "cancelled":
                search.cancel()
            with pytest.raises((asyncio.CancelledError, GlobalBudgetExceeded)):
                await search
        assert await spend.plan_searches_left(payer) == 900
        await client._send({"type": "x"})
    assert (await spend.plan_searches_left(payer), await spend.paid_spend_today(payer)) == (899, SEARCH)
    assert not spend._owed


@pytest.mark.parametrize("how", ["refund hangs", "hold cancelled", "hold unanswered"])
async def test_what_redis_never_confirmed_is_put_right_before_the_next_search(test_session, monkeypatch, how):
    user = await _subscriber(test_session, [NINE])
    allowance = await accounts.allowance_of(test_session, await accounts.load_account(test_session, user.id))
    payer = spend.Subject(str(user.id), allowance=allowance, daily_check=True)
    monkeypatch.setattr(spend, "KEEP_PAID_TIMEOUT_SECONDS", 0.01)
    hold, waiting = spend._allowances.hold, asyncio.Event()

    async def unconfirmed(*args):
        await hold(*args)
        if how == "hold unanswered":
            raise RedisDown()
        waiting.set()
        await asyncio.Event().wait()

    async def search():
        with spend.bill_to(payer):
            async with spend.paid_call(spend.SEARCHAPI) as charge:
                charge.sent = False
                waiting.set()
                await asyncio.Event().wait()

    with monkeypatch.context() as patched:
        if how == "refund hangs":
            patched.setattr(spend._allowances, "add", lambda *_: asyncio.Event().wait())
        else:
            patched.setattr(spend._allowances, "hold", unconfirmed)
        task = asyncio.create_task(search())
        if how != "hold unanswered":
            await waiting.wait()
            task.cancel()
        with pytest.raises((asyncio.CancelledError, MeterUnavailable)):
            await task
        assert len(spend._owed) == 1
    assert [await spend.plan_searches_left(payer) for _ in range(2)] == [900, 900]
    assert not spend._owed


async def test_a_meter_lost_while_working_out_the_refusal_is_still_a_lost_meter(monkeypatch):
    subject = spend.Subject("one", kept=spend.Kept(app=125, own=125, wait=6))
    real, asked = spend._governor, []

    def governor(*limits):
        made = real(*limits)
        asked.append(made)
        if len(asked) > 1:
            made.status = AsyncMock(side_effect=BackendUnavailable("user_usd", RuntimeError("down")))
        return made

    monkeypatch.setattr(spend, "_governor", governor)
    with pytest.raises(MeterUnavailable):
        await spend.ensure_paid_budget(subject)


async def test_a_refusal_for_this_month_says_when_it_will_fit(api, test_session, monkeypatch):
    """Three trips of 27 a day need 810 in 30 days, and 41 for repeats. In five days 709 are needed and 710 left."""
    user = await _signed_in(api, test_session, [NINE] * 3)
    trip_id = (await test_session.scalars(select(Trip.id).order_by(Trip.created_at.desc()).limit(1))).one()
    url = f"/v1/trips/{trip_id}/status"
    assert api.patch(url, json={"status": "paused"}).status_code == 200
    allowance = await accounts.allowance_of(test_session, await accounts.load_account(test_session, user.id))
    payer = spend.Subject(str(user.id), allowance=allowance, daily_check=True)
    await spend._hold_allowance(payer, spend.SEARCHAPI, 49 * SEARCH)
    assert api.patch(url, json={"status": "active"}).status_code == 200
    assert api.patch(url, json={"status": "paused"}).status_code == 200
    for more, checks in ((1, 1), (50, 5)):
        await spend._hold_allowance(payer, spend.SEARCHAPI, more * SEARCH)
        refused = api.patch(url, json={"status": "active"}).json()["detail"]
        await test_session.rollback()  # As a request's own session does when it ends.
        midnights = (datetime.combine(NOW + timedelta(days=n), time.min, UTC) for n in range(1, 9))
        fits = next(day for day in midnights if daily_runs_before(day, NOW) == checks)
        assert f"Try again on {fits:%B %-d}," in refused


@pytest.mark.parametrize("hour", [9, 20], ids=["before the day's run", "after it"])
def test_the_day_named_is_the_first_that_fits_when_a_trip_ends_early(hour):
    """Three trips of 9, one gone in five days: its checks stop making room then."""
    now = datetime(2027, 1, 1, hour, tzinfo=UTC)
    ends = now + timedelta(days=30)
    others = ((now + timedelta(days=5), 9), (ends + timedelta(days=9), 9))

    def need(checks, at):
        return capacity._Need(0, 0, 0, 0, 0, 0, checks).until(ends, at)

    room = capacity.Room(None, uuid.uuid4(), capacity._Need(0, 0, 0, 0, 0, 0, others))
    wanted = capacity._Need(0, 0, 0, 0, 0, 0, (*others, (ends + timedelta(days=9), 9)))

    def fits(left, at):
        return need(wanted.checks, at) * 1.05 <= left - (need(others, now) - need(others, at))

    for left in range(need(others, now), 620):
        if fits(left, now):
            continue
        day = room._fits_on(wanted, left, ends, now)
        assert day == ends or (fits(left, day) and fits(left, day + timedelta(hours=18)))
        before = day - timedelta(days=1)
        assert before <= now or not fits(left, before)


async def test_a_refused_request_never_takes_a_scheduled_checks_place():
    """All 10 are kept and 30 requests push at the same time."""
    asked = [incr_and_check_global_budget(SEARCHES, 1, 10, keep=10) for _ in range(30)]
    checks = [incr_and_check_global_budget(SEARCHES, 1, 10) for _ in range(10)]
    answers = await asyncio.gather(*(pair for both in zip(asked, checks, strict=False) for pair in both), *asked[10:])
    assert sum(within for within, _ in answers) == 10


async def test_what_is_kept_is_refused_without_tripping_the_breaker(caplog):
    answers = [await incr_and_check_global_budget(SEARCHES, 1, 10, keep=8) for _ in range(3)]
    assert answers == [(True, 1), (True, 2), (False, 2)]
    assert await global_budget_used(SEARCHES) == 2
    assert not [r for r in caplog.records if getattr(r, "event", "") == "budget.breaker_tripped"]
