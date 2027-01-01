"""A whole paid month and a whole trial, day by day, on the real meter.

The traveler is as hard on the budget as can be: everything the plan lets them spend goes on the first day.
Then every daily check still has to find its searches. What one needs is ``plan_check``'s count, not a real call.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest
from app.core import plans, spend
from app.core.config import settings
from app.core.constants import SEARCHAPI
from app.core.errors import AllowanceUsedUp
from app.core.quota import incr_and_check_global_budget
from app.core.schedules import due_on
from app.models.feature_flag import FeatureFlag
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket
from app.models.trip_prefs import TripHotelPrefs
from app.models.user import User
from app.services import accounts
from app.services.check_plan import check_shapes, plan_check

SEARCH = spend.usd(spend.FLAT_CALL_PRICES[SEARCHAPI])
START = datetime(2027, 1, 1, tzinfo=UTC)

# One ticket of two flights, two one-way tickets and five, each with a picked hotel and a room type: 9, 10, 14 searches.
NINE, TEN, FOURTEEN = [2], [1, 1], [1] * 5


@pytest.fixture(autouse=True)
def only_the_plan(monkeypatch):
    """The plan's allowance is what is measured, and the real clock stays on one day, so the daily limit is out of the way."""
    monkeypatch.setattr(settings, "user_daily_usd_cap", 100.0)
    monkeypatch.setattr(settings, "price_check_timezone", "America/Los_Angeles")
    monkeypatch.setattr(settings, "daily_refresh_cron", "0 5 * * *")


async def _search(subject: spend.Subject) -> bool:
    with spend.bill_to(subject):
        try:
            await spend.reserve_paid(SEARCHAPI, SEARCH)
        except AllowanceUsedUp:
            return False
    return True


async def _traveler(session, trips: list[list[int]], departs: datetime) -> User:
    user = User(email="m@example.com", google_sub="m", free_access=False, created_at=START, updated_at=START)
    session.add(user)
    await session.flush()
    for number, tickets in enumerate(trips):
        day = departs.date()
        trip = Trip(
            user_id=user.id,
            name=str(number),
            origin_airport="SFO",
            destination_code="MUC",
            depart_date=day,
            return_date=day + timedelta(days=7),
            track_hotels=True,
            created_at=START + timedelta(minutes=number),
            updated_at=START,
        )
        session.add(trip)
        await session.flush()
        session.add(
            TripHotelPrefs(trip_id=trip.id, rooms=1, adults_per_room=2, picked_hotel_key="h", preferred_room_types=["suite"])
        )
        for position, legs in enumerate(tickets):
            ticket = TripTicket(trip_id=trip.id, position=position, kind="round_trip" if legs > 1 else "one_way")
            session.add(ticket)
            await session.flush()
            for leg in range(legs):
                session.add(
                    TripLeg(
                        trip_id=trip.id,
                        ticket_id=ticket.id,
                        position=position * 2 + leg,
                        origin="SFO",
                        destination="MUC",
                        depart_date=day,
                    )
                )
    await session.commit()
    return user


async def _month(session, trips: list[list[int]], *, days: int, plan: plans.Plan, away: int = 40, repeats: int = 0) -> dict[str, int]:
    """Searches free on the first day and left on the last, and the daily checks that found too few and were skipped."""
    user = await _traveler(session, trips, START + timedelta(days=away))
    loaded = await accounts.load_account(session, user.id)
    account = replace(loaded, state="subscribed", plan=plan, period=(START, START + timedelta(days=days)))

    async def subject(now: datetime, *, daily_check: bool) -> spend.Subject:
        allowance = await accounts.allowance_of(session, account, now)
        return spend.Subject(str(user.id), allowance=allowance, daily_check=daily_check)

    async def spend_all(now: datetime) -> int:
        spent = 0
        while await _search(await subject(now, daily_check=False)):
            spent += 1
        return spent

    free = await spend_all(START)
    skipped = used = 0
    rows = {trip.id: trip for trip in (await session.execute(Trip.__table__.select())).all()}
    shapes: dict[uuid.UUID, int] = {key: plan_check(shape).searches for key, shape in (await check_shapes(session, list(rows))).items()}
    for day in range(days):
        run = START + timedelta(days=day, hours=13)
        for trip_id, needed in shapes.items():
            if account.spaced and not due_on(rows[trip_id].depart_date, run.date()):
                continue
            payer = await subject(run, daily_check=True)
            if await spend.searches_remaining(payer) < needed:  # As ``admit_price_check_activity`` does.
                skipped += 1
                continue
            assert all([await _search(payer) for _ in range(needed)])
            used += needed
            if repeats:
                repeats -= 1
                assert await _search(payer)
    # What was kept for searches sent twice, when none was.
    return {"free": free, "left": await spend_all(START + timedelta(days=days, hours=-1)), "checks": used, "skipped": skipped}


def _found(free: int, left: int, checks: int, skipped: int = 0) -> dict[str, int]:
    return {"free": free, "left": left, "checks": checks, "skipped": skipped}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("trips", "expected"),
    [
        ([NINE], _found(607, 14, 279)),
        # A comparison takes 24: none on the first day and two by the end, if no search had to be sent twice.
        ([NINE] * 3, _found(21, 42, 837)),
        # More than the plan holds: the last checks of the month are skipped.
        ([TEN] * 3, _found(0, 0, 900, skipped=3)),
        ([FOURTEEN] * 3, _found(0, 4, 896, skipped=29)),
    ],
    ids=["one trip", "three trips", "three trips of two tickets", "three trips of five tickets"],
)
async def test_a_paid_month_of_31_days(test_session, trips, expected):
    assert await _month(test_session, trips, days=31, plan=plans.STANDARD) == expected


@pytest.mark.asyncio
async def test_a_trial_of_a_dearer_trip_has_its_first_check(test_session):
    found = await _month(test_session, [[1] * 4], days=14, plan=plans.TRIAL)
    each = found["checks"] // 14
    assert (each > plans.TRIAL.check_searches, found["free"] >= each, found["skipped"]) == (True, True, 0), found


@pytest.mark.asyncio
@pytest.mark.parametrize("repeats", [19, 42])
async def test_searches_sent_twice_cost_no_check(test_session, repeats):
    """One in twenty is billed twice, after everything else was used on the first day."""
    assert await _month(test_session, [NINE] * 3, days=31, plan=plans.STANDARD, repeats=repeats) == _found(21, 42 - repeats, 837)


@pytest.mark.asyncio
async def test_a_trial(test_session):
    assert await _month(test_session, [NINE], days=14, plan=plans.TRIAL) == _found(67, 7, 126)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("away", "expected"),
    [(130, _found(588, 42, 270)), (110, _found(389, 52, 459)), (95, _found(106, 65, 729))],
)
async def test_three_far_trips_on_spaced_checks(test_session, away, expected):
    """The month crosses day 90 at 110 and 95 days away, and what was set aside is still what the checks take."""
    test_session.add(FeatureFlag(name="spaced_checks", description="", enabled=True))
    assert await _month(test_session, [NINE] * 3, days=31, plan=plans.STANDARD, away=away) == expected


@pytest.mark.asyncio
async def test_twelve_full_accounts_are_more_than_a_day_holds():
    """Eleven accounts with three trips of nine searches fit in the app's day, and the twelfth does not."""
    answers = [
        [(await incr_and_check_global_budget(spend.SEARCHAPI_SEARCHES, 1, 320))[0] for _ in range(27)] for _ in range(12)
    ]
    assert [all(account) for account in answers] == [True] * 11 + [False]
    assert answers[11].count(False) == 4


@pytest.mark.asyncio
async def test_only_one_of_many_gets_the_last_search():
    now = datetime.now(UTC)
    allowance = spend.Allowance(
        period="p", ends_at=int((now + timedelta(days=1)).timestamp()), searches_micros=SEARCH, chat_micros=0, checks_micros=0
    )
    won = await asyncio.gather(*(_search(spend.Subject("racer", allowance=allowance)) for _ in range(20)))
    assert won.count(True) == 1
