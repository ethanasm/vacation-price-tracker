"""What an account may do now: free, new, on its trial, subscribed, or ended.

Everything here follows the ``subscriptions`` flag. While it is off every
account is ``free`` with the limits from before subscriptions
(``MAX_TRIPS_PER_USER``, counting every trip) and no monthly allowance.

The state is worked out from the stored dates on every read, so nothing has to
run when a trial or a subscription ends. A trip is never paused for its owner:
its checks stop, and start again when the owner subscribes. The trial is
the store's own, with payment details taken first, so a new account has to
start one before it can do anything. New and ended accounts are locked out of
everything but paying, signing out and deleting themselves
(``routers.account.require_open_account``).
"""

from __future__ import annotations

import hashlib
import hmac
import math
import uuid
from calendar import monthrange
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Literal

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import plans, spend
from app.core.config import settings
from app.core.constants import SEARCHAPI, TripStatus
from app.core.errors import (
    PAUSING_HELPS,
    AllowanceUsedUp,
    MeterUnavailable,
    SubscriptionRequired,
    TripLimitExceeded,
)
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.core.schedules import daily_runs_before
from app.models.subscription import Subscription, UsedTrial
from app.models.trip import Trip
from app.models.user import User
from app.services.check_plan import check_shapes, most_searches, plan_check
from app.services.trip_drafts import NOT_A_DRAFT

State = Literal["free", "new", "trial", "subscribed", "ended"]

#: Trips whose prices are followed, so they count toward the plan.
CHECKED = (TripStatus.ACTIVE, TripStatus.ERROR)


def as_utc(value: datetime) -> datetime:
    """SQLite returns stored times without their zone."""
    return value if value.tzinfo else value.replace(tzinfo=UTC)


@dataclass(frozen=True)
class Account:
    user_id: uuid.UUID
    state: State
    #: None when nothing but the old trip limit applies.
    plan: plans.Plan | None
    #: The allowance's period. None without a monthly allowance.
    period: tuple[datetime, datetime] | None = None
    #: When the trial ends or ended, or the subscription's paid time does.
    until: datetime | None = None
    subscription: Subscription | None = None
    exempt: bool = False
    #: Whether its trips far from departure are checked every third day (the ``spaced_checks`` flag).
    spaced: bool = False
    #: Whether it stays open when the subscription ends: an account that never has to pay.
    stays_open: bool = False

    @property
    def may_check(self) -> bool:
        """Whether it may use the app, and its trips' prices are checked."""
        return self.state not in ("new", "ended")

    @property
    def pays(self) -> str:
        """``trial``, ``paid`` or ``free``, as the logs name it. Showbook uses the same words."""
        return {"trial": "trial", "subscribed": "paid"}.get(self.state, "free")


def _month(now: datetime) -> tuple[datetime, datetime]:
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return start, (start + timedelta(days=32)).replace(day=1)


def _months_on(start: datetime, months: int) -> datetime:
    """The same day and time ``months`` later, or that month's last day when it has no such day."""
    year, month = divmod(start.month - 1 + months, 12)
    year, month = start.year + year, month + 1
    return start.replace(year=year, month=month, day=min(start.day, monthrange(year, month)[1]))


def usage_window(start: datetime, until: datetime, now: datetime) -> tuple[datetime, datetime]:
    """The stretch of a paid period one allowance covers: all of a month or a trial, and one month of anything longer.

    Counted from the first day each time, so January 31 gives February 28 and then March 31.
    """
    # By length: a plan bought on the 31st runs from February 28 to March 31, which is no longer than a month.
    if until - start <= timedelta(days=31, hours=plans.UNCONFIRMED_HOURS):
        return start, until
    month = (now.year - start.year) * 12 + now.month - start.month
    while month > 0 and _months_on(start, month) > now:
        month -= 1
    month = max(0, month)
    # The hours a late renewal is waited for belong to the last month, and never start another.
    end = _months_on(start, month + 1)
    return _months_on(start, month), until if until - end <= timedelta(hours=plans.UNCONFIRMED_HOURS) else end


def _test_purchase(subscription: Subscription) -> bool:
    """Whether nobody paid for it, on the server where everyone else does."""
    return subscription.sandbox and settings.is_production


async def tester_accounts(session: AsyncSession) -> list[uuid.UUID]:
    """The accounts that Apple's test purchases may open in production: those whose purchase or renewal is the latest.

    So whoever buys now gets in, and that may be Apple's reviewer. ``still_open`` is :func:`paid_until` in SQL.
    """
    now = datetime.now(UTC)
    unconfirmed = and_(
        Subscription.expires_at > now - timedelta(hours=plans.UNCONFIRMED_HOURS),
        Subscription.updated_at < Subscription.expires_at,
        Subscription.will_renew,
        Subscription.payment_failed_at.is_(None),
    )
    still_open = or_(Subscription.expires_at > now, unconfirmed)
    rows = await session.execute(
        select(Subscription.user_id)
        .where(Subscription.sandbox, Subscription.store == "app_store", still_open)
        .order_by(Subscription.period_started_at.desc(), Subscription.user_id)
        .limit(plans.TEST_PURCHASE_ACCOUNTS)
    )
    return list(rows.scalars())


async def _counted(session: AsyncSession, rows: Iterable[Subscription]) -> list[Subscription]:
    """Those that may open the app. In production no Stripe test purchase does, and Apple's only for a few accounts."""
    found = [row for row in rows if not (_test_purchase(row) and row.store == "stripe")]
    now = datetime.now(UTC)
    # An ended one stays, so that its owner reads as "ended" and not as new.
    testers = [row for row in found if _test_purchase(row) and paid_until(row, now) > now]
    if not testers:
        return found
    allowed = await tester_accounts(session)
    return [row for row in found if row not in testers or row.user_id in allowed]


def paid_until(subscription: Subscription, now: datetime) -> datetime:
    """When the subscription stops opening the app, as far as is known at ``now``."""
    expires = as_utc(subscription.expires_at)
    unread = as_utc(subscription.updated_at) < expires <= now
    unconfirmed = unread and subscription.will_renew and subscription.payment_failed_at is None
    if unconfirmed:
        # Nobody has said yet whether it renewed: a subscriber isn't locked out by our outage or RevenueCat's.
        return expires + timedelta(hours=plans.UNCONFIRMED_HOURS)
    return expires


def is_free_email(email: str | None) -> bool:
    """Whether ``email`` is on ``FREE_ACCESS_EMAILS``. No new account gets one without proof (``services.sign_in``)."""
    return bool(email) and email.strip().lower() in settings.free_access_emails_list


def _never_pays(user: User) -> bool:
    # Either is enough. The setting never writes the column, so taking someone off the list ends only what the list gave.
    return user.free_access or is_free_email(user.email)


def sign_in_mark(user: User) -> dict[str, bool]:
    """``free: true`` for a sign-in's log line when the account isn't a customer's, so the money dashboard skips it.

    Who it is decides, not what they pay: an account with free access is marked even if it also subscribed.
    ``TEST_ACCOUNT_EMAILS`` gives the mark and nothing else: those accounts still have to subscribe.
    """
    ours = (user.email or "").strip().lower() in settings.test_account_emails_list
    return {"free": True} if ours or _never_pays(user) or spend.is_exempt_email(user.email) else {}


def account_of(user: User, subscription: Subscription | None, *, on: bool, now: datetime) -> Account:
    """The account's state at ``now``. ``on`` is the ``subscriptions`` flag."""
    exempt = spend.is_exempt_email(user.email)
    if not on or exempt:
        return Account(user.id, "free", None, subscription=subscription if on else None, exempt=exempt)
    until = paid_until(subscription, now) if subscription is not None else None
    never_pays = _never_pays(user)
    # A free account that starts a trial keeps the larger limits it has.
    if subscription is not None and until is not None and now < until and not (never_pays and subscription.is_trial):
        state, plan = ("trial", plans.TRIAL) if subscription.is_trial else ("subscribed", plans.STANDARD)
        period = usage_window(as_utc(subscription.period_started_at), until, now)
        if _test_purchase(subscription):
            # Apple renews these every few minutes, or every day on TestFlight. Each renewal must not be a new allowance.
            period = _month(now)
            plan = replace(plan, searches=plans.STANDARD.searches, chat_usd=plans.STANDARD.chat_usd)
        return Account(user.id, state, plan, period, until, subscription, stays_open=never_pays)
    if never_pays:
        return Account(user.id, "free", plans.STANDARD, _month(now), subscription=subscription, stays_open=True)
    return Account(user.id, "new" if subscription is None else "ended", None, until=until, subscription=subscription)


async def load_accounts(session: AsyncSession, users: Sequence[User]) -> dict[uuid.UUID, Account]:
    """Each user's account, by user id."""
    on = await is_feature_enabled(session, FeatureFlags.SUBSCRIPTIONS)
    found: dict[uuid.UUID, Subscription] = {}
    now = datetime.now(UTC)
    if on and users:
        rows = await session.execute(select(Subscription).where(Subscription.user_id.in_([user.id for user in users])))

        def rank(row: Subscription) -> tuple[bool, bool, bool, bool, datetime]:
            """Of several: a real one before a test one, one that is paid for, a trial, one to fix, then the one that ends later."""
            until = paid_until(row, now)
            is_open = until > now
            return is_open and not _test_purchase(row), is_open and not row.is_trial, is_open, row.payment_failed_at is not None, until

        ordered = sorted(await _counted(session, rows.scalars()), key=rank)
        found = {row.user_id: row for row in ordered}
    spaced = await is_feature_enabled(session, FeatureFlags.SPACED_CHECKS)
    accounts = [account_of(user, found.get(user.id), on=on, now=now) for user in users]
    # Nobody saves on an exempt account, so its trips stay on daily checks.
    return {account.user_id: replace(account, spaced=spaced and not account.exempt) for account in accounts}


async def running_subscriptions(session: AsyncSession, user_id: uuid.UUID) -> list[Subscription]:
    """The account's subscriptions that open the app now: two when it pays in both stores.

    Beside a running one, one with a failed payment too: that store may still charge for it.
    """
    now = datetime.now(UTC)
    rows = await session.execute(select(Subscription).where(Subscription.user_id == user_id))
    counted = await _counted(session, rows.scalars())
    if not any(paid_until(row, now) > now for row in counted):
        return []
    running = [row for row in counted if paid_until(row, now) > now or row.payment_failed_at is not None]
    return sorted(running, key=lambda row: row.store)


async def load_account(session: AsyncSession, user_id: uuid.UUID | str) -> Account:
    user = await session.get(User, uuid.UUID(str(user_id)))
    if user is None:
        # A deleted account's leftover work.
        on = await is_feature_enabled(session, FeatureFlags.SUBSCRIPTIONS)
        return Account(uuid.UUID(str(user_id)), "ended" if on else "free", None)
    return (await load_accounts(session, [user]))[user.id]


async def checked_trips(session: AsyncSession, user_id: uuid.UUID) -> int:
    count = select(func.count()).select_from(Trip).where(Trip.user_id == user_id, Trip.status.in_(CHECKED))
    return (await session.execute(count)).scalar_one()


async def stored_trips(session: AsyncSession, user_id: uuid.UUID) -> int:
    """Every trip the account keeps, paused and past ones included."""
    count = select(func.count()).select_from(Trip).where(Trip.user_id == user_id, NOT_A_DRAFT)
    return (await session.execute(count)).scalar_one()


async def uncovered_trips(session: AsyncSession, accounts: Iterable[Account]) -> set[uuid.UUID]:
    """Active trips past what their owner's plan covers: a plan checks the ones made first.

    An account can have more than its plan allows when it had them before the plan.
    """
    plan_trips = {account.user_id: account.plan.trips for account in accounts if account.plan is not None}
    if not plan_trips:
        return set()
    place = func.row_number().over(partition_by=Trip.user_id, order_by=(Trip.created_at, Trip.id))
    rows = await session.execute(
        select(Trip.id, Trip.user_id, place).where(Trip.user_id.in_(plan_trips), Trip.status.in_(CHECKED))
    )
    return {trip_id for trip_id, user_id, nth in rows if nth > plan_trips[user_id]}


async def checked_plans(
    session: AsyncSession, account: Account, *, most: bool = False
) -> dict[uuid.UUID, tuple[date, date, int]]:
    """The first and last day and the searches a check needs, for each trip the plan covers and that has a side to track.

    ``most`` counts every flight as not picked.
    """
    if account.plan is None:
        return {}
    rows = await session.execute(
        select(Trip.id, Trip.depart_date, func.coalesce(Trip.return_date, Trip.depart_date))
        .where(Trip.user_id == account.user_id, Trip.status.in_(CHECKED))
        .order_by(Trip.created_at, Trip.id)
        .limit(account.plan.trips)
    )
    days = {trip_id: (first, last) for trip_id, first, last in rows}
    shapes = await check_shapes(session, list(days))
    return {
        trip_id: (*days[trip_id], most_searches(shape) if most else plan_check(shape).searches)
        for trip_id, shape in shapes.items()
    }


async def refresh_searches(session: AsyncSession, user_id: uuid.UUID) -> int:
    """Searches that checking every trip of the user once takes."""
    found = await checked_plans(session, await load_account(session, user_id))
    return sum(searches for *_, searches in found.values())


async def allowance_of(session: AsyncSession, account: Account, now: datetime | None = None) -> spend.Allowance | None:
    """What the account may spend this period, with the coming daily checks of its trips set aside.

    Worked out from the trips as they are now, so an edit, a pick, a pause or a purchase counts at once.
    """
    if account.plan is None or account.period is None:
        return None
    start, end = account.period
    now = now or datetime.now(UTC)
    needed = most = 0
    one_check = account.plan.check_searches
    for first_day, last_day, searches in (await checked_plans(session, account)).values():
        # A trip is checked through its last day, in UTC (``expire_past_trips``).
        ends = min(end, datetime.combine(last_day + timedelta(days=1), time.min, UTC))
        runs = daily_runs_before(ends, now)
        if account.spaced:
            # One more: an edited or resumed trip is checked in the next run, whatever its day.
            runs = min(runs, daily_runs_before(ends, now, first_day) + 1)
        needed += runs * searches
        one_check = max(one_check, searches)
        most += runs * max(searches, account.plan.check_searches)
    # The part on top leaves one check's worth: a new trip's first check needs it.
    spare = min(math.ceil(needed * plans.RETRIES_KEPT), account.plan.searches - one_check - needed)
    price = spend.usd(spend.FLAT_CALL_PRICES[SEARCHAPI])
    return spend.Allowance(
        period=start.strftime("%Y%m%d%H%M"),
        ends_at=int(end.timestamp()),
        searches_micros=account.plan.searches * price,
        chat_micros=spend.usd(account.plan.chat_usd),
        checks_micros=(needed + max(0, spare)) * price,
        kept_from_sweeps_micros=most * price,
    )


async def billing_subject(session: AsyncSession, user_id: uuid.UUID | str, email: str | None) -> spend.Subject:
    """Who a request's paid calls are billed to.

    Raises:
        SubscriptionRequired: the account has no trial or subscription.
    """
    from app.services.checks_due import kept_for_checks  # It needs the accounts.

    if not await is_feature_enabled(session, FeatureFlags.SUBSCRIPTIONS):
        return replace(spend.subject_for(user_id, email), kept=await kept_for_checks(session, user_id))
    account = await load_account(session, user_id)
    if not account.may_check:
        raise SubscriptionRequired()
    return spend.Subject(
        str(user_id), exempt=account.exempt, allowance=await allowance_of(session, account), plan=account.pays,
        kept=await kept_for_checks(session, user_id),
    )


async def may_start_check(session: AsyncSession, user_id: uuid.UUID | str) -> bool:
    """Whether a change to a trip may check its prices now, or has to wait for the daily check.

    Only a plan's allowance is asked about here. The daily dollar limit is the worker's to enforce.
    """
    if not await is_feature_enabled(session, FeatureFlags.SUBSCRIPTIONS):
        return True
    account = await load_account(session, user_id)
    if not account.may_check:
        return False
    subject = spend.Subject(str(user_id), exempt=account.exempt, allowance=await allowance_of(session, account))
    try:
        await spend.ensure_allowance(subject)
    except (AllowanceUsedUp, MeterUnavailable):
        return False
    return True


# --- Trips ------------------------------------------------------------------------


async def hold_room_for_trip(session: AsyncSession, user_id: uuid.UUID, *, new: bool) -> None:
    """:func:`require_room_for_trip`, holding the place until the commit.

    The user's row is locked so that two requests cannot both take the last
    place. The lock lets other tables refer to the row meanwhile, and a refusal
    lets go of it at once: a chat goes on for a while after a tool says no.
    SQLite, used in tests, has no row locks and ignores this.
    """
    async with session.begin_nested():
        await hold_owner(session, user_id)
        await require_room_for_trip(session, user_id, new=new)


async def hold_owner(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Make other changes to what the user tracks wait until the commit."""
    await session.execute(select(User.id).where(User.id == user_id).with_for_update(key_share=True))


async def hold_room_for_draft(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Refuse a trip to review that could not be kept. A plan with every trip in use can still review one.

    Raises:
        SubscriptionRequired: the account has no trial or subscription.
        TripLimitExceeded: too many trips are kept.
    """
    await hold_owner(session, user_id)
    account = await load_account(session, user_id)
    if not account.may_check:
        raise SubscriptionRequired()
    _require_shelf(account, await stored_trips(session, user_id))


def _require_shelf(account: Account, stored: int) -> None:
    if account.plan is None and stored >= settings.max_trips_per_user:
        raise TripLimitExceeded(f"Trip limit reached ({settings.max_trips_per_user}).")
    if account.plan is not None and stored >= plans.STORED_TRIPS:
        raise TripLimitExceeded(f"You can keep up to {plans.STORED_TRIPS} trips. Delete one to add another.")


async def require_room_for_trip(session: AsyncSession, user_id: uuid.UUID, *, new: bool) -> None:
    """Refuse one more checked trip: a ``new`` one, or a paused one starting again.

    Raises:
        SubscriptionRequired: the account has no trial or subscription.
        TripLimitExceeded: the plan's trips are all in use, or too many are kept.
    """
    account = await load_account(session, user_id)
    if not account.may_check:
        raise SubscriptionRequired()
    if new:
        _require_shelf(account, await stored_trips(session, user_id))
    if account.plan is None:
        return
    if await checked_trips(session, user_id) < account.plan.trips:
        return
    if account.state == "trial":
        raise TripLimitExceeded(
            f"Your free trial tracks one trip. You can track {plans.STANDARD.trips} once your paid month starts.",
            extra=PAUSING_HELPS,
        )
    raise TripLimitExceeded(
        f"You can track up to {account.plan.trips} trips at once. Pause or delete one to track another.",
        extra=PAUSING_HELPS,
    )


# --- The trial --------------------------------------------------------------------


def _identity_hashes(user: User) -> list[str]:
    identities = (("google", user.google_sub), ("apple", user.apple_sub))
    key = settings.secret_key.encode()
    return [
        hmac.new(key, f"used-trial:{kind}:{sub}".encode(), hashlib.sha256).hexdigest() for kind, sub in identities if sub
    ]


async def used_trial(session: AsyncSession, user: User) -> datetime | None:
    """When any way this account signs in first started a free trial, here or on a deleted account."""
    first = select(func.min(UsedTrial.started_at)).where(UsedTrial.identity_hash.in_(_identity_hashes(user)))
    started = (await session.execute(first)).scalar_one()
    return as_utc(started) if started is not None else None


async def remember_trial(session: AsyncSession, user: User, started_at: datetime | None = None) -> None:
    """Mark every way this account signs in as having used its trial. The caller commits.

    Without ``started_at`` only a trial that one of them already used is carried to the others.
    """
    started_at = await used_trial(session, user) or started_at
    if started_at is None:
        return
    hashes = _identity_hashes(user)
    known = set(
        (await session.execute(select(UsedTrial.identity_hash).where(UsedTrial.identity_hash.in_(hashes)))).scalars()
    )
    session.add_all(UsedTrial(identity_hash=h, started_at=started_at) for h in hashes if h not in known)


async def set_up_new_user(session: AsyncSession, user: User) -> None:
    """An account made before subscriptions are on stays free."""
    user.free_access = not await is_feature_enabled(session, FeatureFlags.SUBSCRIPTIONS)
