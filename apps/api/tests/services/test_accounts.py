"""Plans: what each kind of account may do, against a real database."""

from __future__ import annotations

import math
import re
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.core import plans, spend
from app.core.config import settings
from app.core.constants import SEARCHAPI, JWTClaims, TripStatus
from app.core.errors import AllowanceUsedUp, MeterUnavailable, SubscriptionRequired, TripLimitExceeded
from app.core.schedules import check_to_come, daily_runs_before, due_on, last_daily_run, times
from app.core.security import create_access_token
from app.models.feature_flag import FeatureFlag
from app.models.subscription import Subscription, UsedTrial
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket
from app.models.trip_prefs import TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.models.user import User
from app.routers.account import get_plan
from app.routers.auth import UserResponse
from app.routers.trips import update_trip_status
from app.schemas.trip import TripStatusUpdate
from app.services import account_deletion, accounts, guards
from app.services.check_plan import check_shapes, plan_check
from app.tools.pause_resume import ResumeTripTool
from pydantic import ValidationError
from sqlalchemy import select

GROQ = spend.GROQ
NOW = datetime.now(UTC)
SEARCH = spend.usd(spend.FLAT_CALL_PRICES[SEARCHAPI])


async def _switch_on(session) -> None:
    session.add(FeatureFlag(name="subscriptions", description="", enabled=True))
    await session.commit()


async def _user(session, email: str = "new@example.com", **fields) -> User:
    fields = {"free_access": False, "google_sub": email} | fields
    user = User(email=email, created_at=NOW - timedelta(days=30), updated_at=NOW, **fields)
    session.add(user)
    await session.commit()
    return user


async def _trips(session, user: User, count: int, status: TripStatus = TripStatus.ACTIVE) -> None:
    for _ in range(count):
        session.add(
            Trip(
                user_id=user.id,
                name=uuid.uuid4().hex,
                origin_airport="SFO",
                destination_code="MCO",
                depart_date=date(2027, 6, 1),
                return_date=date(2027, 6, 8),
                status=status,
                created_at=NOW,
                updated_at=NOW,
            )
        )
    await session.commit()


async def _subscribe(
    session, user: User, *, ends_in: timedelta, failed: bool = False, store: str = "app_store", trial: bool = False
) -> None:
    session.add(
        Subscription(
            user_id=user.id,
            store=store,
            product_id="monthly",
            is_trial=trial,
            period_started_at=NOW + ends_in - timedelta(days=30),
            expires_at=NOW + ends_in,
            payment_failed_at=NOW if failed else None,
            last_event_at=NOW,
        )
    )
    await session.commit()


# --- States --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_nothing_changes_while_subscriptions_are_off(test_session):
    user = await _user(test_session)
    account = await accounts.load_account(test_session, user.id)
    assert (account.state, account.plan, account.may_check) == ("free", None, True)
    assert await accounts.allowance_of(test_session, account) is None
    assert await accounts.billing_subject(test_session, user.id, user.email) == spend.Subject(str(user.id))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("fields", "state", "plan"),
    [
        ({"free_access": True}, "free", plans.STANDARD),
        ({}, "new", None),
        ({"trial_ends_in": timedelta(days=1)}, "trial", plans.TRIAL),
        ({"trial_ends_in": timedelta(days=-1)}, "ended", None),
    ],
)
async def test_the_state_follows_the_stored_dates(test_session, fields, state, plan):
    await _switch_on(test_session)
    ends_in = fields.pop("trial_ends_in", None)
    user = await _user(test_session, **fields)
    if ends_in:
        await _subscribe(test_session, user, ends_in=ends_in, trial=True)
    account = await accounts.load_account(test_session, user.id)
    assert (account.state, account.plan) == (state, plan)
    assert account.may_check is (plan is not None)


async def test_a_failed_payment_leaves_only_the_paid_days(test_session):
    await _switch_on(test_session)
    paid, early, failed = [await _user(test_session, f"{n}@example.com") for n in ("paid", "early", "failed")]
    await _subscribe(test_session, paid, ends_in=timedelta(days=10))
    await _subscribe(test_session, early, ends_in=timedelta(hours=9), failed=True)
    await _subscribe(test_session, failed, ends_in=timedelta(minutes=-2), failed=True)
    # Not read since it ended. The failure is known, so nothing is left to wait for.
    row = await test_session.get(Subscription, (failed.id, "app_store", False))
    row.updated_at = NOW - timedelta(days=1)
    await test_session.commit()

    found = await accounts.load_accounts(test_session, [paid, early, failed])

    assert [found[user.id].state for user in (paid, early, failed)] == ["subscribed", "subscribed", "ended"]
    assert found[early.id].until == NOW + timedelta(hours=9)


@pytest.mark.asyncio
async def test_one_store_still_trying_to_charge_is_listed_beside_the_one_that_runs(test_session):
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=-9), failed=True, store="stripe")
    assert await accounts.running_subscriptions(test_session, user.id) == []
    await _subscribe(test_session, user, ends_in=timedelta(days=9))
    listed = await accounts.running_subscriptions(test_session, user.id)
    assert [row.store for row in listed] == ["app_store", "stripe"]


@pytest.mark.asyncio
async def test_a_subscription_to_fix_is_shown_before_one_that_ended_later(test_session):
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=-9), failed=True, store="stripe")
    await _subscribe(test_session, user, ends_in=timedelta(days=-1))
    assert (await accounts.load_account(test_session, user.id)).subscription.store == "stripe"


@pytest.mark.asyncio
@pytest.mark.parametrize("still_paid", ["app_store", "stripe"])
async def test_one_store_ending_does_not_end_the_other(test_session, still_paid):
    await _switch_on(test_session)
    user = await _user(test_session)
    for store in ("app_store", "stripe"):
        await _subscribe(test_session, user, ends_in=timedelta(days=9 if store == still_paid else -9), store=store)
    account = await accounts.load_account(test_session, user.id)
    assert (account.state, account.subscription.store) == ("subscribed", still_paid)


@pytest.mark.asyncio
async def test_a_failed_first_payment_ends_the_trial_at_once(test_session):
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=-1), failed=True, trial=True)
    assert (await accounts.load_account(test_session, user.id)).state == "ended"


@pytest.mark.asyncio
async def test_a_free_account_that_starts_a_trial_keeps_its_larger_limits(test_session):
    await _switch_on(test_session)
    user = await _user(test_session, free_access=True)
    await _subscribe(test_session, user, ends_in=timedelta(days=9), trial=True)
    account = await accounts.load_account(test_session, user.id)
    assert (account.state, account.plan) == ("free", plans.STANDARD)


@pytest.mark.asyncio
async def test_a_listed_email_never_pays_and_keeps_the_daily_limits(test_session, monkeypatch):
    await _switch_on(test_session)
    monkeypatch.setattr(settings, "free_access_emails", " Friend@Example.com, other@example.com")
    friend = await _user(test_session, "friend@example.COM")
    stranger = await _user(test_session, "stranger@example.com")
    found = await accounts.load_accounts(test_session, [friend, stranger])
    assert (found[friend.id].state, found[friend.id].plan, found[friend.id].pays) == ("free", plans.STANDARD, "free")
    assert (found[friend.id].may_check, found[friend.id].exempt) == (True, False)
    assert found[stranger.id].state == "new"
    # Off the list again, they pay like everyone else.
    monkeypatch.setattr(settings, "free_access_emails", "")
    assert (await accounts.load_account(test_session, friend.id)).state == "new"
    # An account from before subscriptions stays free without it.
    friend.free_access = True
    await test_session.commit()
    assert (await accounts.load_account(test_session, friend.id)).state == "free"
    assert not accounts.is_free_email(None)


@pytest.mark.asyncio
@pytest.mark.parametrize(("store", "state"), [("stripe", "new"), ("app_store", "subscribed")])
async def test_only_apples_test_purchases_open_the_app_in_production(test_session, monkeypatch, store, state):
    await _switch_on(test_session)
    monkeypatch.setattr(settings, "environment", "production")
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=9), store=store)
    row = (await test_session.execute(select(Subscription))).scalar_one()
    row.sandbox = True
    await test_session.commit()
    assert (await accounts.load_account(test_session, user.id)).state == state


async def _tester(session, email: str, *, days_ago: float = 0, ends_in=timedelta(days=1), trial=False) -> User:
    """Someone who bought in Apple's test mode, whose period began ``days_ago``."""
    user = await _user(session, email)
    session.add(
        Subscription(
            user_id=user.id, store="app_store", sandbox=True, product_id="monthly", is_trial=trial,
            period_started_at=NOW - timedelta(days=days_ago), expires_at=NOW + ends_in,
        )  # fmt: skip
    )
    await session.commit()
    return user


@pytest.mark.asyncio
@pytest.mark.parametrize(("trial", "trips"), [(True, plans.TRIAL.trips), (False, plans.STANDARD.trips)])
async def test_a_test_purchase_has_one_allowance_a_month_however_often_it_renews(test_session, monkeypatch, trial, trips):
    await _switch_on(test_session)
    user = await _tester(test_session, "tester@example.com", trial=trial)
    # On a test server it is a purchase like any other.
    assert (await accounts.load_account(test_session, user.id)).period[0] == NOW
    monkeypatch.setattr(settings, "environment", "production")
    before = await accounts.load_account(test_session, user.id)
    row = (await test_session.execute(select(Subscription))).scalar_one()
    row.period_started_at, row.expires_at = NOW + timedelta(minutes=5), NOW + timedelta(days=2)
    await test_session.commit()
    after = await accounts.load_account(test_session, user.id)
    assert before.period == after.period
    assert after.period[0].day == 1
    assert (after.plan.trips, after.plan.searches) == (trips, plans.STANDARD.searches)
    assert after.until == NOW + timedelta(days=2)


@pytest.mark.asyncio
async def test_only_the_latest_test_buyers_get_in(test_session, monkeypatch):
    await _switch_on(test_session)
    monkeypatch.setattr(settings, "environment", "production")
    monkeypatch.setattr(plans, "TEST_PURCHASE_ACCOUNTS", 2)
    oldest, second, latest = [await _tester(test_session, f"tester{n}@example.com", days_ago=3 - n) for n in range(3)]
    over = await _tester(test_session, "over@example.com", ends_in=timedelta(days=-3))
    payer = await _user(test_session, "payer@example.com")
    await _subscribe(test_session, payer, ends_in=timedelta(days=9))
    found = await accounts.load_accounts(test_session, [oldest, second, latest, over, payer])
    assert [found[user.id].state for user in (oldest, second, latest, over, payer)] == [
        "new", "subscribed", "subscribed", "ended", "subscribed",
    ]  # fmt: skip
    assert await accounts.running_subscriptions(test_session, oldest.id) == []
    assert len(await accounts.running_subscriptions(test_session, latest.id)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [{"will_renew": False}, {"payment_failed_at": NOW}, {"updated_at": NOW}, {}])
async def test_a_test_purchase_that_is_over_holds_no_place(test_session, monkeypatch, change):
    await _switch_on(test_session)
    monkeypatch.setattr(settings, "environment", "production")
    user = await _tester(test_session, "tester@example.com", ends_in=timedelta(hours=-2))
    row = (await test_session.execute(select(Subscription))).scalar_one()
    for name, value in ({"updated_at": NOW - timedelta(days=1)} | change).items():
        setattr(row, name, value)
    await test_session.commit()
    # Only a renewal nobody has confirmed yet keeps it open past its end.
    waiting = change == {}
    assert await accounts.tester_accounts(test_session) == ([user.id] if waiting else [])
    assert (await accounts.load_account(test_session, user.id)).may_check is waiting


@pytest.mark.asyncio
@pytest.mark.parametrize("trial", [True, False])
@pytest.mark.parametrize("test_payment_failed", [True, False])
async def test_a_real_subscription_wins_over_a_test_one(test_session, monkeypatch, trial, test_payment_failed):
    await _switch_on(test_session)
    monkeypatch.setattr(settings, "environment", "production")
    user = await _tester(test_session, "both@example.com", ends_in=timedelta(days=20))
    row = (await test_session.execute(select(Subscription))).scalar_one()
    row.payment_failed_at = NOW if test_payment_failed else None
    await _subscribe(test_session, user, ends_in=timedelta(days=3), store="stripe", trial=trial)
    account = await accounts.load_account(test_session, user.id)
    assert (account.subscription.store, account.state) == ("stripe", "trial" if trial else "subscribed")
    assert account.until == NOW + timedelta(days=3)


@pytest.mark.asyncio
async def test_a_paid_subscription_wins_over_a_trial_that_ends_later(test_session):
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=3))
    await _subscribe(test_session, user, ends_in=timedelta(days=13), store="stripe", trial=True)
    account = await accounts.load_account(test_session, user.id)
    assert (account.state, account.plan) == ("subscribed", plans.STANDARD)


@pytest.mark.asyncio
async def test_an_exempt_account_has_no_plan_limits(test_session, monkeypatch):
    await _switch_on(test_session)
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", "owner@example.com")
    user = await _user(test_session, "owner@example.com")
    subject = await accounts.billing_subject(test_session, user.id, user.email)
    assert (subject.exempt, subject.allowance) == (True, None)


@pytest.mark.asyncio
async def test_a_deleted_accounts_leftover_work_is_not_checked(test_session):
    assert (await accounts.load_account(test_session, uuid.uuid4())).may_check
    await _switch_on(test_session)
    assert not (await accounts.load_account(test_session, uuid.uuid4())).may_check


# --- Trips ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_trial_tracks_one_trip_and_a_subscriber_three(test_session):
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=9), trial=True)
    await _trips(test_session, user, 1)
    with pytest.raises(TripLimitExceeded, match="one trip"):
        await accounts.require_room_for_trip(test_session, user.id, new=True)

    row = await test_session.get(Subscription, (user.id, "app_store", False))
    row.is_trial = False
    await test_session.commit()
    await accounts.require_room_for_trip(test_session, user.id, new=True)
    await _trips(test_session, user, 1)
    await _trips(test_session, user, 1, TripStatus.ERROR)
    for new in (True, False):
        with pytest.raises(TripLimitExceeded, match="up to 3 trips"):
            await accounts.require_room_for_trip(test_session, user.id, new=new)


@pytest.mark.asyncio
async def test_paused_trips_do_not_count_until_too_many_are_kept(test_session, monkeypatch):
    await _switch_on(test_session)
    user = await _user(test_session, free_access=True)
    await _trips(test_session, user, 4, TripStatus.PAUSED)
    await accounts.require_room_for_trip(test_session, user.id, new=True)
    monkeypatch.setattr(plans, "STORED_TRIPS", 4)
    with pytest.raises(TripLimitExceeded, match="keep up to 4"):
        await accounts.require_room_for_trip(test_session, user.id, new=True)
    await accounts.require_room_for_trip(test_session, user.id, new=False)


@pytest.mark.asyncio
async def test_a_plan_covers_the_trips_made_first(test_session):
    await _switch_on(test_session)
    user = await _user(test_session, free_access=True)
    await _trips(test_session, user, 1, TripStatus.PAUSED)
    await _trips(test_session, user, 5)
    active = (await test_session.execute(select(Trip).where(Trip.status == TripStatus.ACTIVE))).scalars().all()
    for days, trip in enumerate(active):
        trip.created_at = NOW - timedelta(days=days)
    await test_session.commit()
    account = await accounts.load_account(test_session, user.id)
    assert await accounts.uncovered_trips(test_session, [account]) == {active[0].id, active[1].id}


@pytest.mark.asyncio
async def test_a_new_account_is_asked_to_subscribe(test_session):
    await _switch_on(test_session)
    user = await _user(test_session)
    with pytest.raises(SubscriptionRequired):
        await accounts.require_room_for_trip(test_session, user.id, new=False)
    with pytest.raises(SubscriptionRequired):
        await accounts.billing_subject(test_session, user.id, user.email)
    assert not await accounts.may_start_check(test_session, user.id)


# --- The trial -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_accounts_from_before_the_switch_stay_free(test_session):
    before = User(google_sub="a", email="a@example.com")
    await accounts.set_up_new_user(test_session, before)
    await _switch_on(test_session)
    after = User(google_sub="b", email="b@example.com")
    await accounts.set_up_new_user(test_session, after)
    assert (before.free_access, after.free_access) == (True, False)


@pytest.mark.asyncio
async def test_only_a_used_trial_is_carried_to_a_new_way_to_sign_in(test_session):
    user = await _user(test_session, google_sub="same-person")
    await accounts.remember_trial(test_session, user)
    assert await accounts.used_trial(test_session, user) is None
    await accounts.remember_trial(test_session, user, NOW)
    user.apple_sub = "same-apple"
    await accounts.remember_trial(test_session, user, NOW + timedelta(days=9))
    apple_alone = User(email="other@example.com", apple_sub="same-apple")
    assert await accounts.used_trial(test_session, apple_alone) == NOW


@pytest.mark.asyncio
async def test_deleting_the_account_does_not_give_a_second_trial(test_session):
    await _switch_on(test_session)
    user = await _user(test_session, google_sub="same-person", apple_sub="same-apple")
    assert (await get_plan(test_session, _me(user))).trial_available
    await accounts.remember_trial(test_session, user, NOW)
    await test_session.commit()
    await account_deletion.delete_user_rows(test_session, user.id)
    await test_session.commit()

    for identity in ({"google_sub": "same-person"}, {"apple_sub": "same-apple"}):
        again = await _user(test_session, f"{next(iter(identity))}@example.com", **({"google_sub": None} | identity))
        plan = await get_plan(test_session, _me(again))
        assert (plan.state, plan.trial_available) == ("new", False)
    hashes = (await test_session.execute(select(UsedTrial.identity_hash))).scalars().all()
    assert len(hashes) == 2
    assert not any("same" in value for value in hashes)


# --- The monthly allowance -----------------------------------------------------------


@pytest.mark.asyncio
async def test_searches_for_the_coming_daily_checks_are_kept(test_session, monkeypatch):
    monkeypatch.setattr(accounts, "daily_runs_before", lambda *_: 10)
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=10))
    await _trips(test_session, user, 2)
    subject = await accounts.billing_subject(test_session, user.id, user.email)

    assert subject.allowance is not None
    assert subject.plan == "paid"
    kept = subject.allowance.checks_micros
    # Without tickets a trip needs the price level and three hotel pages; then one in twenty on top.
    assert kept == (10 * 2 * 4 + 4) * SEARCH
    assert subject.allowance.kept_from_sweeps_micros == 10 * 2 * 9 * SEARCH
    assert subject.allowance.limit(SEARCHAPI, daily_check=True) == 900 * SEARCH
    assert subject.allowance.limit(SEARCHAPI, daily_check=False) == 900 * SEARCH - kept
    assert subject.allowance.limit(GROQ, daily_check=False) == spend.usd(0.25)


async def _trip_to_check(session, user: User, tickets: list[list[str | None]], **fields) -> Trip:
    """A trip with these tickets, each given as the picks of its flights. The hotel is tracked only on request."""
    days = {"depart_date": date(2027, 6, 1), "return_date": date(2027, 6, 8), "track_hotels": False}
    trip = Trip(
        user_id=user.id, name=uuid.uuid4().hex, origin_airport="SFO", destination_code="MCO", **(days | fields)
    )
    session.add(trip)
    await session.flush()
    position = 0
    for number, picks in enumerate(tickets):
        ticket = TripTicket(trip_id=trip.id, position=number, kind="round_trip" if len(picks) > 1 else "one_way")
        session.add(ticket)
        await session.flush()
        for pick in picks:
            session.add(
                TripLeg(
                    trip_id=trip.id,
                    ticket_id=ticket.id,
                    position=position,
                    origin="SFO",
                    destination="MCO",
                    depart_date=trip.depart_date,
                    picked_key=pick,
                )
            )
            position += 1
    await session.commit()
    return trip


@pytest.mark.asyncio
async def test_each_trip_keeps_what_its_own_checks_need(test_session, monkeypatch):
    monkeypatch.setattr(accounts, "daily_runs_before", lambda *_: 10)
    monkeypatch.setattr(plans, "RETRIES_KEPT", 0)
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=10))

    async def kept() -> int:
        subject = await accounts.billing_subject(test_session, user.id, user.email)
        assert subject.allowance is not None
        return subject.allowance.checks_micros // SEARCH

    one_way = await _trip_to_check(test_session, user, [[None]], return_date=None)
    assert await kept() == 10 * 4  # The list, two seller lookups and the price level.
    leg = (await test_session.execute(select(TripLeg).where(TripLeg.trip_id == one_way.id))).scalar_one()
    leg.picked_key = "picked"
    await test_session.commit()
    assert await kept() == 10 * 3
    split = await _trip_to_check(test_session, user, [[None]] * 5, track_hotels=True)
    test_session.add(
        TripHotelPrefs(trip_id=split.id, rooms=1, adults_per_room=2, picked_hotel_key="h", preferred_room_types=["suite"])
    )
    await test_session.commit()
    assert await kept() == 10 * (3 + 14)  # Past the nine a check usually fits in.
    one_way.status = TripStatus.PAUSED
    await test_session.commit()
    assert await kept() == 10 * 14
    for kind in ("flight", "hotel"):
        test_session.add(
            TripPurchase(trip_id=split.id, kind=kind, price=Decimal(900), purchased_on=date(2027, 1, 1), label="Bought")
        )
    await test_session.commit()
    assert await kept() == 0


@pytest.mark.asyncio
async def test_only_covered_trips_keep_searches(test_session, monkeypatch):
    monkeypatch.setattr(accounts, "daily_runs_before", lambda *_: 20)
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=10))
    for number in range(5):
        await _trip_to_check(test_session, user, [["a"]], return_date=None, created_at=NOW + timedelta(minutes=number))
    subject = await accounts.billing_subject(test_session, user.id, user.email)
    assert subject.allowance is not None
    assert subject.allowance.checks_micros == (20 * 3 * 3 + 9) * SEARCH  # And one in twenty for a search sent twice.


@pytest.mark.asyncio
@pytest.mark.parametrize(("runs", "at_once"), [(30, True), (31, False)])
async def test_a_third_trip_gets_its_first_check_when_the_daily_ones_leave_it(test_session, monkeypatch, runs, at_once):
    """Searches sent twice come first. Made before the first of 31 daily runs, it waits for that run."""
    monkeypatch.setattr(accounts, "daily_runs_before", lambda *_: runs)
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=30))
    for number in range(3):
        trip = await _trip_to_check(
            test_session, user, [[None, None]], track_hotels=True, created_at=NOW + timedelta(minutes=number)
        )
        rooms = TripHotelPrefs(trip_id=trip.id, rooms=1, adults_per_room=2, preferred_room_types=["suite"])
        test_session.add(rooms)
    await test_session.commit()
    monkeypatch.setattr(spend._allowances, "used", AsyncMock(return_value=2 * 9 * SEARCH))
    subject = await accounts.billing_subject(test_session, user.id, user.email)
    assert subject.allowance is not None
    assert subject.allowance.checks_micros == math.ceil(runs * 27 * 1.05) * SEARCH
    assert await accounts.may_start_check(test_session, user.id) is at_once


@pytest.mark.asyncio
async def test_checks_end_with_the_trip_or_the_period(test_session, monkeypatch):
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 6 * * *")
    monkeypatch.setattr(settings, "price_check_timezone", "UTC")
    monkeypatch.setattr(plans, "RETRIES_KEPT", 0)
    user = await _user(test_session)
    start = datetime(2027, 5, 20, 12, tzinfo=UTC)
    account = accounts.Account(user.id, "subscribed", plans.STANDARD, (start, start + timedelta(days=30)))
    trip = await _trip_to_check(test_session, user, [["a", "b"]])
    a_check = plan_check((await check_shapes(test_session, [trip.id]))[trip.id]).searches

    async def kept() -> int:
        allowance = await accounts.allowance_of(test_session, account, start)
        assert allowance is not None
        return allowance.checks_micros // SEARCH

    # May 21 to June 8, the day home included.
    assert await kept() == 19 * a_check
    trip.return_date = date(2027, 9, 1)
    await test_session.commit()
    assert await kept() == 30 * a_check


def _subject(searches: int, *, kept: int = 0, daily_check: bool = False) -> spend.Subject:
    ends = int((NOW + timedelta(days=5)).timestamp())
    allowance = spend.Allowance("p", ends, searches * SEARCH, spend.usd(0.1), kept * SEARCH)
    return spend.Subject("u", allowance=allowance, daily_check=daily_check)


@pytest.mark.asyncio
async def test_a_search_past_the_allowance_is_refused_and_not_counted():
    with spend.bill_to(_subject(3, kept=1)):
        for _ in range(2):
            await spend.reserve_paid(SEARCHAPI, SEARCH)
        with pytest.raises(AllowanceUsedUp) as refused:
            await spend.reserve_paid(SEARCHAPI, SEARCH)
    assert refused.value.retry_after > 0
    # The daily check may use what was kept for it, and nothing beyond.
    with spend.bill_to(_subject(3, kept=1, daily_check=True)):
        await spend.reserve_paid(SEARCHAPI, SEARCH)
        with pytest.raises(AllowanceUsedUp):
            await spend.reserve_paid(SEARCHAPI, SEARCH)


@pytest.mark.asyncio
async def test_a_call_another_limit_refuses_is_given_back(monkeypatch):
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0)
    subject = _subject(3)
    with spend.bill_to(subject), pytest.raises(Exception, match="") as refused:
        await spend.reserve_paid(SEARCHAPI, SEARCH)
    assert not isinstance(refused.value, AllowanceUsedUp)
    assert await spend._allowance_left(subject, SEARCHAPI) == 3 * SEARCH


@pytest.mark.asyncio
async def test_settling_corrects_the_allowance():
    subject = _subject(3)
    with spend.bill_to(subject):
        held = await spend.reserve_paid(GROQ, 5_000)
        await spend.settle_paid(held, 2_000)
    assert await spend._allowance_left(subject, GROQ) == spend.usd(0.1) - 2_000


@pytest.mark.asyncio
async def test_chat_stops_when_its_allowance_is_used():
    subject = _subject(3)
    await spend._hold_allowance(subject, GROQ, subject.allowance.chat_micros)
    with pytest.raises(AllowanceUsedUp, match="assistant"):
        await spend.ensure_paid_budget(subject)


@pytest.mark.asyncio
async def test_a_refresh_needs_room_for_a_whole_check(test_session, monkeypatch):
    await spend.ensure_search_budget(_subject(9))
    with pytest.raises(AllowanceUsedUp):
        await spend.ensure_search_budget(_subject(8))

    # Refreshing every trip needs room for what they all need, and no more.
    await guards.require_manual_refresh(test_session, _subject(4), searches=4)
    with pytest.raises(AllowanceUsedUp):
        await guards.require_manual_refresh(test_session, _subject(26), searches=27)

    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=1))
    assert await accounts.may_start_check(test_session, user.id)
    monkeypatch.setattr(spend._allowances, "used", AsyncMock(return_value=900 * SEARCH))
    assert not await accounts.may_start_check(test_session, user.id)


@pytest.mark.asyncio
async def test_the_redis_store_counts_and_expires_after_the_period(monkeypatch):
    redis = AsyncMock()
    redis.eval.return_value = 0
    redis.get.return_value = None
    store = spend.AllowanceStore(redis)
    assert (await store.hold("k", 7, 6, 1_000, "h"), await store.used("k")) == (False, 0)
    redis.eval.assert_awaited_once_with(spend.HOLD_ALLOWANCE_LUA, 2, "k", "k:h", 7, 6, 1_000 + 86_400, 2 * 86_400)
    await store.add("k", -7, 1_000, "h")
    redis.eval.assert_awaited_with(spend.CORRECT_ALLOWANCE_LUA, 2, "k", "k:h", -7, 1_000 + 86_400)

    redis.eval.side_effect = redis.get.side_effect = ConnectionError("down")
    monkeypatch.setattr(spend, "_allowances", store)
    subject = _subject(3)
    with pytest.raises(MeterUnavailable):
        await spend._hold_allowance(subject, SEARCHAPI, 1)
    with pytest.raises(MeterUnavailable):
        await spend._allowance_left(subject, SEARCHAPI)
    await spend._settle_allowance(subject, SEARCHAPI, 1, "h")  # Kept for later.
    assert [(owed.micros, owed.hold) for owed in spend._owed][-1] == (1, "h")
    spend._owed.clear()


def test_a_subscribers_month_costs_less_than_apple_leaves():
    """The numbers in plans.py: raise a limit past what a month brings in and this fails."""
    apple_leaves = Decimal(str(plans.PRICES["usd"])) * Decimal("0.85")
    worst = Decimal(plans.STANDARD.searches * SEARCH) / 1_000_000 + Decimal(str(plans.STANDARD.chat_usd))
    assert worst < apple_leaves
    assert plans.STANDARD.trips * plans.STANDARD.check_searches * 31 <= plans.STANDARD.searches
    assert plans.TRIAL.trips * plans.TRIAL.check_searches * plans.TRIAL_DAYS <= plans.TRIAL.searches


# --- Schedules -----------------------------------------------------------------------


def test_daily_runs_before_the_end_of_a_period(monkeypatch):
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 6 * * *")
    monkeypatch.setattr(settings, "price_check_timezone", "UTC")
    now = datetime(2027, 1, 1, 5, tzinfo=UTC)
    assert daily_runs_before(datetime(2027, 1, 3, 6, tzinfo=UTC), now) == 2
    assert daily_runs_before(datetime(2027, 1, 3, 7, tzinfo=UTC), now) == 3
    assert daily_runs_before(datetime(2027, 1, 1, 7, tzinfo=UTC), now.replace(hour=6)) == 0
    assert times("*/5 * * * *", now) == []


def test_daily_runs_keep_pacific_time(monkeypatch):
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 5 * * *")
    monkeypatch.setattr(settings, "price_check_timezone", "America/Los_Angeles")
    winter, summer = datetime(2027, 1, 5, tzinfo=UTC), datetime(2027, 7, 5, tzinfo=UTC)
    for hour in (0, 2, 12, 23):  # The evening of the 4th in California is already the 5th in UTC.
        assert times("0 5 * * *", winter.replace(hour=hour)) == [winter.replace(hour=13)]
        assert times("0 9,15 * * *", winter.replace(hour=hour)) == [winter.replace(hour=17), winter.replace(hour=23)]
        assert times("0 5 * * *", summer.replace(hour=hour)) == [summer.replace(hour=12)]
    assert check_to_come(winter.replace(hour=12)) and not check_to_come(winter.replace(hour=13))
    # Seven runs a week, also when the clocks change (March 14 and November 7).
    for start in (winter, datetime(2027, 3, 11, tzinfo=UTC), datetime(2027, 11, 4, tzinfo=UTC)):
        assert daily_runs_before(start + timedelta(days=7), start) == 7
        assert daily_runs_before(start + timedelta(days=7), start.replace(hour=14)) == 6


@pytest.mark.parametrize("name", ["", "Nowhere/Here", "../etc"])
def test_an_unknown_timezone_stops_the_start(name):
    with pytest.raises(ValidationError, match="PRICE_CHECK_TIMEZONE"):
        type(settings)(price_check_timezone=name)


# --- GET /v1/account/plan ------------------------------------------------------------


def _me(user: User) -> UserResponse:
    return UserResponse(id=str(user.id), email=user.email)


@pytest.mark.asyncio
async def test_the_plan_endpoint(test_session):
    user = await _user(test_session)
    await _trips(test_session, user, 1)
    await _trips(test_session, user, 2, TripStatus.PAUSED)
    off = await get_plan(test_session, _me(user))
    assert off.trips_used == 3
    assert (off.subscriptions_enabled, off.state, off.trips_allowed) == (False, "free", settings.max_trips_per_user)

    await _switch_on(test_session)
    new = await get_plan(test_session, _me(user))
    assert (new.state, new.trips_allowed, new.trial_available) == ("new", 0, True)
    await _subscribe(test_session, user, ends_in=timedelta(days=1), failed=True)
    paid = await get_plan(test_session, _me(user))
    assert (paid.state, paid.trips_used, paid.trips_allowed) == ("subscribed", 1, 3)
    assert (paid.store, paid.payment_failed, paid.will_renew, paid.price_usd) == ("app_store", True, True, 4.99)

    row = await test_session.get(Subscription, (user.id, "app_store", False))
    row.expires_at = NOW - timedelta(days=1)
    await test_session.commit()
    ended = await get_plan(test_session, _me(user))
    assert (ended.state, ended.trips_allowed, ended.will_renew, ended.payment_failed) == ("ended", 0, False, True)
    row.payment_failed_at = None
    await test_session.commit()
    assert not (await get_plan(test_session, _me(user))).payment_failed


# --- Resuming, and the lock ----------------------------------


@pytest.mark.asyncio
async def test_resuming_needs_room_in_the_plan(test_session, mock_redis, monkeypatch):
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=9), trial=True)
    await _trips(test_session, user, 1)
    await _trips(test_session, user, 1, TripStatus.PAUSED)
    paused, active = [
        (await test_session.execute(select(Trip).where(Trip.status == status))).scalar_one()
        for status in (TripStatus.PAUSED, TripStatus.ACTIVE)
    ]
    resume = TripStatusUpdate(status=TripStatus.ACTIVE)
    with pytest.raises(TripLimitExceeded):
        await update_trip_status(paused.id, resume, test_session, _me(user))
    refused = await ResumeTripTool().execute({"trip_id": str(paused.id)}, str(user.id), test_session)
    assert "one trip" in refused.error

    each = await accounts.refresh_searches(test_session, user.id)
    # With nothing left this month, its daily checks could not be paid for.
    active.status = TripStatus.PAUSED
    await test_session.commit()
    used = AsyncMock(return_value=200 * SEARCH)
    monkeypatch.setattr(spend._allowances, "used", used)
    refused = await ResumeTripTool().execute({"trip_id": str(paused.id)}, str(user.id), test_session)
    assert "left this month" in refused.error
    await test_session.refresh(paused)

    # With searches for the daily checks and no extra one, it waits for the daily one.
    needed = daily_runs_before(NOW + timedelta(days=9), NOW) * each
    used.return_value = (200 - math.ceil(needed * (1 + plans.RETRIES_KEPT))) * SEARCH
    resumed = await ResumeTripTool().execute({"trip_id": str(paused.id)}, str(user.id), test_session)
    assert "daily one" in resumed.data["message"]


@pytest.mark.asyncio
async def test_without_a_subscription_only_paying_and_leaving_work(client, test_session):
    user = await _user(test_session)
    token = create_access_token(data={JWTClaims.SUBJECT: str(user.id)})
    client.headers["Authorization"] = f"Bearer {token}"
    trip_id = uuid.uuid4()
    #: Works without a subscription: seeing and paying for one, leaving, and what a sign-in needs.
    stays_open = ("/v1/account/", "/v1/billing/", "/v1/auth/", "/v1/users/", "/v1/features", "/v1/notifications/", "/v1/book/")
    #: Admin switches, and tools that check their own credentials.
    not_for_users = ("/v1/user-access", "/v1/feature-flags", "/v1/admin/", "/v1/e2e/", "/v1/telemetry/")
    assert client.get("/v1/trips").status_code == 200
    await _switch_on(test_session)
    locked = 0
    for path, methods in client.app.openapi()["paths"].items():
        if not path.startswith("/v1/") or path.startswith(stays_open + not_for_users):
            continue
        for method in methods:
            url = re.sub(r"{[^}]+}", str(trip_id), path)
            refused = client.request(method, url, json={}, headers={"X-Idempotency-Key": "k"})
            assert (method, path, refused.status_code) == (method, path, 403)
            assert refused.json()["type"].endswith("/subscription-required")
            locked += 1
    assert locked > 20
    assert client.get("/v1/account/plan").json()["state"] == "new"
    assert client.get("/v1/auth/me").status_code == 200
    assert client.get("/v1/book/unknown").status_code != 403


# --- Usage windows -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("start", "until", "now", "window"),
    [
        # A month is one window, whatever its length, and the wait for a late renewal is part of it.
        ("2027-01-10", "2027-02-10", "2027-02-09", ("2027-01-10", "2027-02-10")),
        ("2027-01-31", "2027-02-28", "2027-02-10", ("2027-01-31", "2027-02-28")),
        ("2027-01-10", "2027-02-11", "2027-02-10", ("2027-01-10", "2027-02-11")),
        # Bought on the 31st, with the wait for a late renewal or without.
        ("2027-02-28", "2027-03-31", "2027-03-29", ("2027-02-28", "2027-03-31")),
        ("2027-04-30", "2027-06-01", "2027-05-31", ("2027-04-30", "2027-06-01")),
        # So is a trial.
        ("2027-01-10", "2027-01-24", "2027-01-20", ("2027-01-10", "2027-01-24")),
        # A year is twelve, each counted from the first day.
        ("2027-01-31", "2028-01-31", "2027-02-27", ("2027-01-31", "2027-02-28")),
        ("2027-01-31", "2028-01-31", "2027-02-28", ("2027-02-28", "2027-03-31")),
        ("2027-01-31", "2028-01-31", "2027-03-31", ("2027-03-31", "2027-04-30")),
        ("2027-12-31", "2028-12-31", "2028-02-29", ("2028-02-29", "2028-03-31")),
        ("2027-01-31", "2028-01-31", "2028-01-30", ("2027-12-31", "2028-01-31")),
        # The wait after a year belongs to its last month and starts no new allowance.
        ("2027-01-31", "2028-02-01", "2028-01-31", ("2028-01-31", "2028-02-01")),
        # A renewal reported a little early.
        ("2027-02-10", "2028-02-10", "2027-02-09", ("2027-02-10", "2027-03-10")),
    ],
)
def test_usage_windows(start, until, now, window):
    def day(text):
        return datetime.fromisoformat(text).replace(tzinfo=UTC)

    assert accounts.usage_window(day(start), day(until), day(now)) == tuple(day(text) for text in window)


@pytest.mark.asyncio
async def test_a_longer_plan_has_a_new_allowance_each_month(test_session):
    user = await _user(test_session)
    await _switch_on(test_session)
    test_session.add(
        Subscription(
            user_id=user.id,
            store="app_store",
            product_id="yearly",
            is_trial=False,
            period_started_at=NOW - timedelta(days=100),
            expires_at=NOW + timedelta(days=265),
            last_event_at=NOW,
        )
    )
    await test_session.commit()
    account = await accounts.load_account(test_session, user.id)
    start, end = account.period
    assert start <= NOW < end
    assert end - start <= timedelta(days=31)
    assert account.until > end


def test_the_newest_daily_run(monkeypatch):
    monkeypatch.setattr(settings, "price_check_timezone", "America/Los_Angeles")
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 5 * * *")
    today = datetime(2027, 1, 2, 13, tzinfo=UTC)
    assert last_daily_run(today) == today
    assert last_daily_run(today + timedelta(hours=14)) == today
    assert last_daily_run(today - timedelta(seconds=1)) == today - timedelta(days=1)
    monkeypatch.setattr(settings, "daily_refresh_cron", "*/5 * * * *")
    assert last_daily_run(today) == today - timedelta(days=1)


# --- Spaced checks: every third day until 90 days before departure -------------------


def test_spaced_checks_turn_daily_90_days_before_departure():
    depart = date(2027, 6, 1)
    due = [ahead for ahead in range(100, 86, -1) if due_on(depart, depart - timedelta(days=ahead))]
    assert due == [99, 96, 93, 90, 89, 88, 87]
    assert due_on(depart, depart + timedelta(days=2))  # Under way: daily until the last day.


def test_runs_of_a_spaced_trip_are_the_days_it_is_due(monkeypatch):
    monkeypatch.setattr(settings, "price_check_timezone", "America/Los_Angeles")
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 5 * * *")
    now = datetime(2027, 3, 1, 20, tzinfo=UTC)  # After the day's run; the clocks change on March 14.
    end = now + timedelta(days=30)
    for ahead in (60, 89, 90, 91, 94, 105, 200):
        depart = (now + timedelta(days=ahead)).date()
        days = [(now + timedelta(days=day)).date() for day in range(1, 31)]
        assert daily_runs_before(end, now, depart) == sum(due_on(depart, day) for day in days)
    assert daily_runs_before(end, now, (now + timedelta(days=200)).date()) == 10
    assert daily_runs_before(end, now) == 30


@pytest.mark.asyncio
async def test_spaced_checks_keep_fewer_searches_and_are_off_by_default(test_session, monkeypatch):
    monkeypatch.setattr(plans, "RETRIES_KEPT", 0)
    await _switch_on(test_session)
    user = await _user(test_session)
    await _subscribe(test_session, user, ends_in=timedelta(days=12))
    far = (NOW + timedelta(days=200)).date()
    trip = await _trip_to_check(test_session, user, [["a"]], return_date=None, depart_date=far)

    async def kept() -> int:
        return (await accounts.billing_subject(test_session, user.id, user.email)).allowance.checks_micros // SEARCH

    daily = await kept()
    test_session.add(FeatureFlag(name="spaced_checks", description="", enabled=True))
    await test_session.commit()
    assert daily in (11 * 3, 12 * 3)
    assert await kept() in (4 * 3, 5 * 3)  # By the hour the test runs at, with one more for an edit.
    trip.depart_date = (NOW + timedelta(days=60)).date()
    await test_session.commit()
    assert await kept() == daily

    monkeypatch.setattr(settings, "cost_cap_exempt_emails", user.email)
    assert not (await accounts.load_account(test_session, user.id)).spaced
