"""Per-user daily meters, in dollars, for paid APIs.

The rule this module enforces: one user may cost at most
``USER_DAILY_USD_CAP`` per UTC day, summed across every paid API. The one budget
all users draw from is the app's daily Groq limit, below. SearchApi's plan also
has a number of searches a month, so the app has a daily count of those.

How it works:

- **Attribution.** Every metered call is billed to a :class:`Subject`, bound
  with :func:`bill_to` by whoever knows the user: the chat service, the
  insights route, and the worker's fetch activities (the trip's owner). A
  metered call with no subject is refused (:class:`UnattributedSpend`), so a
  new call path cannot spend unmetered.
- **Paid APIs** (:func:`reserve_paid` / :func:`settle_paid`). The worst-case
  cost of a call is reserved against the user's day total before the call and
  reconciled to the real cost after it. A reservation that does not fit is
  refused, so concurrent calls cannot jointly pass the cap. Prices come from
  one table, :data:`MODEL_PRICES`.
- **SearchApi searches** (:func:`searches_remaining`). What is left today of the
  app's own count, or of what the user's dollar cap still pays for.
- **Exempt users** (``COST_CAP_EXEMPT_EMAILS``) skip the per-user limits. Their
  usage still counts toward the global backstops.
- **The app's Groq limit** (``GROQ_DAILY_USD_LIMIT``). Everyone's Groq spend
  together, exempt users included, held and settled with the user's own. Groq's
  monthly limit is shared with our other apps and stops them all when it runs
  out, so this one stops AI here for the rest of the day instead.
- **Global backstop.** ``paid_usd`` here is sized at ``MAX_USERS`` x the per-user cap, so they
  only trip if admission or a per-user limit has failed.
- **Fail closed.** Every limit here declares ``FailMode.CLOSED``: when Redis
  cannot answer, the call is refused (:class:`MeterUnavailable`).
- **Ledger.** Alongside the limits, :class:`SpendLedger` keeps who spent what
  per UTC day for three days, exempt users included, and who was refused at
  the cap. It feeds the admin user list and the daily summary email. It is
  reporting only: a ledger write that fails is logged and the call goes on.

Counters are the mcp-budget-governor library's (atomic Lua, UTC-day keys that
expire on their own), under ``mcpbg:{limit}:user={id}:{YYYYMMDD}`` and
``mcpbg:{paid_usd|groq_usd}:global:{YYYYMMDD}``.

**Adding a paid API**: give it a price
in :data:`MODEL_PRICES` or :data:`FLAT_CALL_PRICES` and wrap the call in
:func:`paid_call` (flat price) or ``reserve_paid``/``settle_paid`` (usage
priced). It must not ship without one of those.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import Any

import anyio
from mcp_budget_governor import (
    Backend,
    BackendUnavailable,
    BudgetExceeded,
    Context,
    FailMode,
    Governor,
    Limit,
    LimitExceeded,
    ModelPrice,
    Policy,
    PriceTable,
    RedisBackend,
    Reservation,
    Scope,
    Unit,
    Window,
    usd,
)
from redis.exceptions import RedisError

from app.core import limits, plans
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.config import settings
from app.core.constants import SEARCHAPI
from app.core.errors import AllowanceUsedUp, AppError, DailyLimitReached, GlobalBudgetExceeded, MeterUnavailable
from app.core.quota import _seconds_to_utc_midnight, global_budget_used
from app.db.redis import redis_client

logger = logging.getLogger(__name__)


# --- Prices: the one table ---------------------------------------------------------


@dataclass(frozen=True)
class ModelSpec:
    """List price in USD per million tokens, and the model's context window."""

    input_per_mtok: float
    output_per_mtok: float
    context_window: int


#: When the figures below were read from the vendors' pricing pages.
PRICES_AS_OF = "2026-12-12"

#: Usage-priced models. Groq: https://console.groq.com/docs/models. Cached
#: input is cheaper ($0.17) but is charged here at the full input price.
MODEL_PRICES: dict[str, ModelSpec] = {
    "openai/gpt-oss-120b": ModelSpec(input_per_mtok=0.33, output_per_mtok=0.71, context_window=131_072),
}

#: The app-wide daily count of SearchApi searches (``SEARCHAPI_DAILY_SEARCHES``).
SEARCHAPI_SEARCHES = "searchapi_searches"

#: Paid APIs billed per request, in USD per call. SearchApi's Developer plan is
#: $40 for 10,000 searches (https://www.searchapi.io/pricing).
FLAT_CALL_PRICES: dict[str, float] = {SEARCHAPI: 0.004}

#: The ``api`` name Groq calls are charged under.
GROQ = "groq"

#: Suggested wait when only calls still running fill the app's daily Groq limit.
GROQ_BUSY_RETRY_SECONDS = 60

#: Longest a dropped call waits to have its cost counted.
KEEP_PAID_TIMEOUT_SECONDS = 2.0

#: Tokens the provider's chat template adds on top of the request we serialize.
TEMPLATE_TOKEN_ALLOWANCE = 512

#: SearchApi searches one price check makes at most in the usual case: up to 6
#: flights and 3 seller lookups for the tickets, 3 pages of hotels.
PRICE_CHECK_SEARCHES = 12

# Limit names. They appear in Redis keys, so renaming one resets its counter.
USER_USD = "user_usd"
GLOBAL_USD = "paid_usd"
GROQ_USD = "groq_usd"


def _price_table() -> PriceTable:
    """The library price table for :data:`MODEL_PRICES`, built per call so the table has one source."""
    return PriceTable(
        prices={
            model: ModelPrice.from_dollars(spec.input_per_mtok, spec.output_per_mtok)
            for model, spec in MODEL_PRICES.items()
        },
        as_of=PRICES_AS_OF,
    )


#: Shares the app's Redis pool and does not own it. Tests swap in a
#: ``MemoryBackend`` to run the real limit arithmetic without Redis.
_backend: Backend = RedisBackend(redis_client)


class UnattributedSpend(AppError):
    """A metered call was made with no user to bill. A programming error."""

    detail = "A metered call was made without a user to bill."


class UnpricedCall(AppError):
    """A paid model or API has no price in this module's tables."""

    detail = "This paid API has no price configured, so it cannot be metered."


def model_cost_micros(model: str, *, input_tokens: int, output_tokens: int) -> int:
    """Cost of one completion in millionths of a dollar, rounded up."""
    if model not in MODEL_PRICES:
        logger.error("No price for model", extra={"event": "spend.unpriced", "api": model})
        raise UnpricedCall(f"No price configured for model {model}.")
    return _price_table().cost(model, input_tokens=input_tokens, output_tokens=output_tokens)


def model_worst_case_micros(model: str, *, request_bytes: int, max_tokens: int) -> int:
    """An upper bound on what one completion can cost, for the reservation.

    A byte-pair token covers at least one byte, so the serialized request's
    byte length (plus an allowance for the chat template) bounds the prompt
    tokens without the model's tokenizer; the context window bounds it again.
    ``max_tokens`` bounds the output.
    """
    if model not in MODEL_PRICES:
        logger.error("No price for model", extra={"event": "spend.unpriced", "api": model})
        raise UnpricedCall(f"No price configured for model {model}.")
    prompt_bound = min(request_bytes + TEMPLATE_TOKEN_ALLOWANCE, MODEL_PRICES[model].context_window)
    return _price_table().cost(model, input_tokens=prompt_bound, output_tokens=max_tokens)


# --- Who is billed ----------------------------------------------------------------


@dataclass(frozen=True)
class Allowance:
    """What a plan allows in one period, in millionths of a dollar (``app.core.plans``)."""

    #: Names the period in the counter's key: when it began.
    period: str
    #: When it ends, as a Unix time.
    ends_at: int
    searches_micros: int
    chat_micros: int
    #: Of the searches, what the daily checks still to come need. Nothing else may use it.
    checks_micros: int
    #: The same for a sweep of other flight combinations: a full check a day for each trip. A trip can need
    #: more later, when a hotel is added to it, and a sweep runs without anyone asking.
    kept_from_sweeps_micros: int = 0

    def limit(self, api: str, *, daily_check: bool) -> int:
        if api != SEARCHAPI:
            return self.chat_micros
        return max(0, self.searches_micros - (0 if daily_check else self.checks_micros))


@dataclass(frozen=True)
class Kept:
    """Searches today's scheduled checks still need, which nothing else may use (``services.checks_due``)."""

    app: int = 0
    own: int = 0
    #: Seconds until the next scheduled checks are through, for the "try again" time.
    wait: int = field(default=0, compare=False)


@dataclass(frozen=True)
class Subject:
    """The user a metered call is billed to."""

    user_id: str
    exempt: bool = False
    #: What the user's plan allows this period. None when no such limit applies.
    allowance: Allowance | None = None
    #: The work is a daily check, which may use the searches kept for daily checks.
    daily_check: bool = False
    #: What the user pays: ``trial``, ``paid`` or ``free``. Only logged.
    plan: str = "free"
    #: What the scheduled checks still to run today need. Left empty for a scheduled check itself.
    kept: Kept = Kept()


_subject: ContextVar[Subject | None] = ContextVar("spend_subject", default=None)


def is_exempt_email(email: str | None) -> bool:
    """Whether ``email`` is on ``COST_CAP_EXEMPT_EMAILS``."""
    return bool(email) and email.strip().lower() in settings.cost_cap_exempt_emails_list


def subject_for(user_id: object, email: str | None) -> Subject:
    """The billing subject for a user, exempt when their email is on the list."""
    return Subject(user_id=str(user_id), exempt=is_exempt_email(email))


def current_subject() -> Subject | None:
    """The subject bound by the innermost :func:`bill_to`, if any."""
    return _subject.get()


@contextmanager
def bill_to(subject: Subject) -> Iterator[Subject]:
    """Bill every metered call made inside the block to ``subject``."""
    token = _subject.set(subject)
    try:
        yield subject
    finally:
        try:
            _subject.reset(token)
        except ValueError:
            # An async generator closed from another task (a dropped stream)
            # exits in a different context, where the token is not valid. That
            # context is discarded with its task, so there is nothing to undo.
            pass


def _require_subject(api: str) -> Subject:
    subject = current_subject()
    if subject is None:
        logger.error(
            "Metered call with no billing subject",
            extra={"event": "spend.unattributed", "api": api},
        )
        raise UnattributedSpend()
    return subject


# --- Limits -----------------------------------------------------------------------


def _user_usd_limit(kept: Kept = Kept()) -> Limit:
    return Limit(
        USER_USD,
        cap=max(0, settings.user_daily_usd_cap_micros - kept.own * usd(FLAT_CALL_PRICES[SEARCHAPI])),
        window=Window.DAY,
        scope=Scope.USER,
        unit=Unit.USD_MICROS,
        fail_mode=FailMode.CLOSED,
    )


def _global_usd_limit() -> Limit:
    return Limit(
        GLOBAL_USD,
        cap=settings.global_daily_usd_budget_micros,
        window=Window.DAY,
        unit=Unit.USD_MICROS,
        breaker=True,
        fail_mode=FailMode.CLOSED,
    )


def _groq_usd_limit() -> Limit:
    return Limit(
        GROQ_USD,
        cap=settings.groq_daily_usd_limit_micros,
        window=Window.DAY,
        unit=Unit.USD_MICROS,
        breaker=True,
        fail_mode=FailMode.CLOSED,
    )


def _paid_limits(kept: Kept = Kept()) -> tuple[Limit, Limit, Limit]:
    return _user_usd_limit(kept), _global_usd_limit(), _groq_usd_limit()


def _governor(*limits: Limit) -> Governor:
    """A governor over ``limits``, built per call so caps follow live settings."""
    return Governor(Policy.of(*limits), _backend, local_fallback=False)


def _context(subject: Subject) -> Context:
    return Context(user=subject.user_id)


def _unavailable(exc: BackendUnavailable) -> MeterUnavailable:
    return MeterUnavailable(extra={"limit": exc.limit_name})


def _breaker_error(api: str | None = None) -> GlobalBudgetExceeded:
    what = "Price checking" if api == SEARCHAPI else "The AI service"
    return GlobalBudgetExceeded(
        f"{what} has reached its daily usage ceiling. Please try again tomorrow.",
        retry_after=_seconds_to_utc_midnight(),
    )


def _assistant_limit_error(retry_after: int | None = None) -> DailyLimitReached:
    return DailyLimitReached(
        "assistant",
        retry_after if retry_after is not None else _seconds_to_utc_midnight(),
        "You've reached today's assistant limit. It resets at midnight UTC.",
    )


def ai_paused_error() -> DailyLimitReached:
    """The whole app's daily Groq limit is used up.

    The same error as a user's own limit, with its own sentence: web and mobile
    already show that sentence and the local reset time.
    """
    error = DailyLimitReached(
        "assistant",
        _seconds_to_utc_midnight(),
        "The assistant is paused for everyone because the app reached today's AI limit.",
    )
    error.app_wide = True
    return error


def _price_check_limit_error(retry_after: int | None = None) -> DailyLimitReached:
    return DailyLimitReached(
        "price_checks",
        retry_after if retry_after is not None else _seconds_to_utc_midnight(),
        "You've reached today's price check limit. It resets at midnight UTC.",
    )


def _kept_error(subject: Subject, api: str = SEARCHAPI) -> DailyLimitReached:
    """What is left today is for the scheduled checks, and some of it may be free again after them."""
    wait = subject.kept.wait or _seconds_to_utc_midnight()
    if api != SEARCHAPI:
        return DailyLimitReached(
            "assistant", wait, "The rest of today's assistant limit is kept for the daily price update. Try again after it."
        )
    return DailyLimitReached(
        "price_checks",
        wait,
        "Today's remaining price checks are kept for the daily update. Try again after it.",
    )


async def _only_kept_is_left(subject: Subject, micros: int) -> bool:
    """Whether the user's dollar cap would pay for this if nothing were kept for the scheduled checks."""
    if not subject.kept.own or subject.exempt:
        return False
    try:
        report = await _governor(_user_usd_limit()).status(_context(subject))
    except BackendUnavailable as exc:
        raise _unavailable(exc) from exc
    return report[USER_USD]["remaining"] >= micros


# --- Plan allowances ---------------------------------------------------------------


#: In one step, so that a call cut off half way leaves no half-done count. The second key says that this hold was made.
HOLD_ALLOWANCE_LUA = """
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if used + tonumber(ARGV[1]) > tonumber(ARGV[2]) then return 0 end
redis.call('INCRBY', KEYS[1], ARGV[1])
redis.call('EXPIREAT', KEYS[1], ARGV[3])
redis.call('SET', KEYS[2], '1', 'EX', ARGV[4])
return 1
"""

#: Counts once, and only for a hold that was made: it can be sent again, and for a hold whose answer never came.
CORRECT_ALLOWANCE_LUA = """
if redis.call('DEL', KEYS[2]) == 0 then return 0 end
redis.call('INCRBY', KEYS[1], ARGV[1])
redis.call('EXPIREAT', KEYS[1], ARGV[2])
return 1
"""


class AllowanceStore:
    """What each user has spent of their plan's allowance per period, in Redis."""

    def __init__(self, redis: Any) -> None:
        self._redis = redis

    async def hold(self, key: str, micros: int, limit: int, ends_at: int, hold: str) -> bool:
        """Add to the total if it stays within ``limit``. The key outlives its period by a day."""
        keys = key, f"{key}:{hold}"
        return bool(
            await self._redis.eval(HOLD_ALLOWANCE_LUA, 2, *keys, micros, limit, ends_at + 86_400, 2 * OWED_SECONDS)
        )

    async def add(self, key: str, micros: int, ends_at: int, hold: str) -> None:
        """Correct the total once for ``hold``. Nothing changes if it was corrected before or never made."""
        await self._redis.eval(CORRECT_ALLOWANCE_LUA, 2, key, f"{key}:{hold}", micros, ends_at + 86_400)

    async def used(self, key: str) -> int:
        return int(await self._redis.get(key) or 0)

    async def forget(self, user_id: str) -> None:
        """Delete the user's own counters: every period of the plan, the day's dollar cap, and the day's requests."""
        patterns = (
            CacheKeys.allowance(user_id, "*", "*"),
            f"mcpbg:{USER_USD}:user={user_id}:*",
            f"mcpbg:*:user=user:{user_id}:*",  # named by middleware.rate_limit
        )
        keys = [key for pattern in patterns async for key in self._redis.scan_iter(match=pattern, count=500)]
        if keys:
            await self._redis.delete(*keys)


class MemoryAllowanceStore:
    """The store in process memory, for tests."""

    def __init__(self) -> None:
        self._totals: dict[str, int] = {}
        self._holds: set[str] = set()

    async def hold(self, key: str, micros: int, limit: int, ends_at: int, hold: str) -> bool:
        if self._totals.get(key, 0) + micros > limit:
            return False
        self._holds.add(hold)
        self._totals[key] = self._totals.get(key, 0) + micros
        return True

    async def add(self, key: str, micros: int, ends_at: int, hold: str) -> None:
        del ends_at
        if hold in self._holds:
            self._holds.remove(hold)
            self._totals[key] = self._totals.get(key, 0) + micros

    async def used(self, key: str) -> int:
        return self._totals.get(key, 0)

    async def forget(self, user_id: str) -> None:
        prefix = CacheKeys.allowance(user_id, "", "").rstrip(":")
        self._totals = {key: used for key, used in self._totals.items() if not key.startswith(f"{prefix}:")}


_allowances: AllowanceStore | MemoryAllowanceStore = AllowanceStore(redis_client)


#: How long a correction that failed is tried again.
OWED_SECONDS = 86_400


@dataclass(frozen=True)
class _Correction:
    """A change to an allowance that Redis has not confirmed yet."""

    key: str
    micros: int
    ends_at: int
    hold: str
    made_at: float = field(default_factory=time.time)


#: Corrections still to make, in this process only: one that is lost over-counts.
_owed: list[_Correction] = []


async def _make_corrections(key: str) -> None:
    """Try again what failed for ``key``, before its total is read. Raises what Redis raises."""
    for owed in [owed for owed in _owed if owed.key == key]:
        if time.time() - owed.made_at < OWED_SECONDS:
            await _allowances.add(owed.key, owed.micros, owed.ends_at, owed.hold)
        if owed in _owed:  # Another call may have made it meanwhile.
            _owed.remove(owed)


def _allowance_key(subject: Subject, api: str) -> str:
    assert subject.allowance is not None
    return CacheKeys.allowance(subject.user_id, subject.allowance.period, api)


def _allowance_error(subject: Subject, api: str) -> AllowanceUsedUp:
    assert subject.allowance is not None
    wait = max(1, subject.allowance.ends_at - int(datetime.now(UTC).timestamp()))
    if api != SEARCHAPI:
        return AllowanceUsedUp("assistant", wait, "You've used all the assistant time in your plan for now.")
    return AllowanceUsedUp(
        "price_checks", wait, "You've used your plan's extra price checks for now. Prices still update every day."
    )


async def _hold_allowance(subject: Subject, api: str, micros: int) -> str:
    """Take ``micros`` from the plan's allowance, or refuse. Returns the hold's name, to correct it by."""
    hold = uuid.uuid4().hex
    if subject.allowance is None:
        return hold
    key, ends_at = _allowance_key(subject, api), subject.allowance.ends_at
    limit = subject.allowance.limit(api, daily_check=subject.daily_check)
    try:
        await _make_corrections(key)
        try:
            held = await _allowances.hold(key, micros, limit, ends_at, hold)
        except BaseException:
            _owed.append(_Correction(key, -micros, ends_at, hold))  # It may have been made.
            raise
    except (RedisError, OSError) as exc:
        raise MeterUnavailable() from exc
    if held:
        return hold
    logger.info(
        "Plan allowance used up",
        extra={"event": "spend.allowance_used_up", "user_id": subject.user_id, "api": api, "limit": "plan"},
    )
    raise _allowance_error(subject, api)


async def _settle_allowance(subject: Subject, api: str, delta_micros: int, hold: str) -> None:
    """Correct what was held to the real cost. One that fails or is cut off is made before the total is used again."""
    if subject.allowance is None or not delta_micros:
        return
    correction = _Correction(_allowance_key(subject, api), delta_micros, subject.allowance.ends_at, hold)
    _owed.append(correction)
    try:
        await _allowances.add(correction.key, correction.micros, correction.ends_at, correction.hold)
        if correction in _owed:  # A read meanwhile may have made it.
            _owed.remove(correction)
    except (RedisError, OSError) as exc:
        logger.warning(
            "Could not settle a plan's allowance",
            exc_info=exc,
            extra={"event": "spend.settle_failed", "api": api, "limit": "plan"},
        )


async def _allowance_left(subject: Subject, api: str) -> int | None:
    """Millionths of a dollar left for ``api`` this period, or None without an allowance."""
    if subject.allowance is None:
        return None
    try:
        await _make_corrections(_allowance_key(subject, api))
        used = await _allowances.used(_allowance_key(subject, api))
    except (RedisError, OSError) as exc:
        raise MeterUnavailable() from exc
    return max(0, subject.allowance.limit(api, daily_check=subject.daily_check) - used)


# --- Ledger: who spent what (reporting only) --------------------------------------


def utc_day(now: datetime | None = None) -> str:
    """The UTC day bucket (``YYYYMMDD``) the counters and the ledger are keyed by."""
    return (now or datetime.now(UTC)).astimezone(UTC).strftime("%Y%m%d")


#: Who a deleted account's spend is counted under, so that the day's total stays right.
DELETED_ACCOUNT = "deleted"

#: Days whose ledger can still be there: kept ``CacheTTL.SPEND_LEDGER`` after the last write, which may come after midnight.
LEDGER_DAYS = CacheTTL.SPEND_LEDGER // 86_400 + 2

#: In one step. The new entry goes in first: a set that empties loses its expiry.
FORGET_IN_LEDGER_LUA = """
local spent = redis.call('ZSCORE', KEYS[1], ARGV[1])
if spent then
    redis.call('ZINCRBY', KEYS[1], spent, ARGV[2])
    redis.call('ZREM', KEYS[1], ARGV[1])
end
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then
    redis.call('SADD', KEYS[2], ARGV[2])
    redis.call('SREM', KEYS[2], ARGV[1])
end
return 1
"""


class SpendLedger:
    """Per-day paid spend by user, and who was refused at the cap, in Redis."""

    def __init__(self, redis: Any) -> None:
        self._redis = redis

    async def add(self, day: str, user_id: str, delta_micros: int) -> None:
        key = CacheKeys.spend_ledger(day)
        await self._redis.zincrby(key, delta_micros, user_id)
        await self._redis.expire(key, CacheTTL.SPEND_LEDGER)

    async def mark_capped(self, day: str, user_id: str) -> bool:
        """Record that the user was refused at the cap. True the first time that day."""
        key = CacheKeys.spend_capped(day)
        added = await self._redis.sadd(key, user_id)
        await self._redis.expire(key, CacheTTL.SPEND_LEDGER)
        return bool(added)

    async def by_user(self, day: str) -> dict[str, int]:
        rows = await self._redis.zrange(CacheKeys.spend_ledger(day), 0, -1, withscores=True)
        return {_text(user_id): int(score) for user_id, score in rows}

    async def capped(self, day: str) -> frozenset[str]:
        return frozenset(_text(user_id) for user_id in await self._redis.smembers(CacheKeys.spend_capped(day)))

    async def forget(self, user_id: str) -> None:
        """Count the user's spend under :data:`DELETED_ACCOUNT` instead, on every day still kept."""
        now = datetime.now(UTC)
        for days_ago in range(LEDGER_DAYS):
            day = utc_day(now - timedelta(days=days_ago))
            keys = CacheKeys.spend_ledger(day), CacheKeys.spend_capped(day)
            await self._redis.eval(FORGET_IN_LEDGER_LUA, 2, *keys, user_id, DELETED_ACCOUNT)


class MemoryLedger:
    """The ledger in process memory, for tests."""

    def __init__(self) -> None:
        self._spend: dict[str, dict[str, int]] = {}
        self._capped: dict[str, set[str]] = {}

    async def add(self, day: str, user_id: str, delta_micros: int) -> None:
        users = self._spend.setdefault(day, {})
        users[user_id] = users.get(user_id, 0) + delta_micros

    async def mark_capped(self, day: str, user_id: str) -> bool:
        users = self._capped.setdefault(day, set())
        first = user_id not in users
        users.add(user_id)
        return first

    async def by_user(self, day: str) -> dict[str, int]:
        return dict(self._spend.get(day, {}))

    async def capped(self, day: str) -> frozenset[str]:
        return frozenset(self._capped.get(day, set()))

    async def forget(self, user_id: str) -> None:
        for users in self._spend.values():
            if user_id in users:
                users[DELETED_ACCOUNT] = users.get(DELETED_ACCOUNT, 0) + users.pop(user_id)
        for capped in self._capped.values():
            if user_id in capped:
                capped.remove(user_id)
                capped.add(DELETED_ACCOUNT)


def _text(value: Any) -> str:
    return value.decode() if isinstance(value, bytes) else str(value)


_ledger: SpendLedger | MemoryLedger = SpendLedger(redis_client)


@dataclass(frozen=True)
class SpendDay:
    """One UTC day of paid spend, in millionths of a dollar."""

    day: str
    by_user: dict[str, int]
    capped: frozenset[str]

    @property
    def total(self) -> int:
        return sum(self.by_user.values())

    def top(self, count: int) -> list[tuple[str, int]]:
        """The ``count`` users who spent the most, largest first. Zero spend is left out."""
        ranked = sorted(self.by_user.items(), key=lambda item: (-item[1], item[0]))
        return [(user_id, micros) for user_id, micros in ranked if micros > 0][:count]


async def spend_report(day: str | None = None) -> SpendDay:
    """Paid spend by user for one UTC day (default today), exempt users included.

    Raises whatever Redis raises: callers decide how to show a missing report.
    """
    day = day or utc_day()
    return SpendDay(day=day, by_user=await _ledger.by_user(day), capped=await _ledger.capped(day))


async def forget_user(user_id: str) -> None:
    """Drop what is counted under a deleted account. The app-wide limits and the day's total keep its spend.

    Raises whatever Redis raises. The counters expire by themselves if this fails.
    """
    try:
        await _ledger.forget(user_id)
    finally:
        await _allowances.forget(user_id)


async def _ledger_add(subject: Subject, day: str, delta_micros: int) -> None:
    """Best effort: the ledger reports, the governor limits."""
    if not delta_micros:
        return
    try:
        await _ledger.add(day, subject.user_id, delta_micros)
    except Exception as exc:
        logger.warning(
            "Could not record spend in the ledger",
            exc_info=exc,
            extra={"event": "spend.ledger_failed", "user_id": subject.user_id},
        )


async def _note_cap_reached(subject: Subject, source: str) -> None:
    """Log ``cost.cap.reached`` once per user per day, and remember it for the daily summary."""
    try:
        first = await _ledger.mark_capped(utc_day(), subject.user_id)
    except Exception as exc:
        logger.warning(
            "Could not record a cap hit in the ledger",
            exc_info=exc,
            extra={"event": "spend.ledger_failed", "user_id": subject.user_id},
        )
        first = True
    if first:
        logger.warning(
            "User reached the daily dollar cap",
            extra={
                "event": "cost.cap.reached",
                "user_id": subject.user_id,
                "cap_micros": settings.user_daily_usd_cap_micros,
                "source": source,
            },
        )


async def _count_account_spend(api: str, day: str, delta_micros: int) -> None:
    """Add to the month's use of the provider's own spend limit (reporting only)."""
    if api == GROQ:
        await limits.count(
            limits.GROQ_SPEND,
            delta_micros,
            round(settings.groq_monthly_usd_limit * 1_000_000),
            now=datetime.strptime(day, "%Y%m%d").replace(tzinfo=UTC),
        )


async def _count_groq_day(reservation: PaidReservation, micros: int) -> None:
    """Add a finished call to the day's logged Groq use (reporting only).

    Counted when a call ends, not when it is held: the limit's own counter also
    includes the worst case of every call still running.
    """
    if reservation.api == GROQ and not reservation.closed:
        reservation.closed = True
        await limits.count(
            limits.GROQ_SPEND_DAY,
            micros,
            settings.groq_daily_usd_limit_micros,
            now=datetime.strptime(reservation.day, "%Y%m%d").replace(tzinfo=UTC),
        )


async def keep_paid(reservation: PaidReservation) -> None:
    """End a call whose real cost is unknown: the worst case stays charged. No-op once settled.

    Shielded, with a time limit: a client that drops a stream cancels the
    request, and that cancellation repeats at every later ``await``.
    """
    with anyio.move_on_after(KEEP_PAID_TIMEOUT_SECONDS, shield=True):
        await _count_groq_day(reservation, reservation.amount)


async def _groq_refusal(estimate_micros: int) -> AppError:
    """Why ``estimate_micros`` does not fit under the app's daily Groq limit.

    Paused until midnight UTC when finished calls leave no room for it. When only
    calls still running are in the way, room comes back in seconds, so: busy.
    """
    settled = await limits.used_today(limits.GROQ_SPEND_DAY)
    if settled is not None and settled + estimate_micros <= settings.groq_daily_usd_limit_micros:
        return GlobalBudgetExceeded(
            "The assistant is busy right now. Please try again in a minute.", retry_after=GROQ_BUSY_RETRY_SECONDS
        )
    return ai_paused_error()


# --- Paid APIs --------------------------------------------------------------------


@dataclass
class PaidReservation:
    """Worst-case cost held against the user, the global backstop and, for Groq, the app's daily limit."""

    api: str
    subject: Subject
    amount: int
    user: Reservation | None
    backstop: Reservation
    groq: Reservation | None = None
    #: Names what the plan's allowance holds for it.
    hold: str = ""
    #: The UTC day the reservation was taken on, and what the ledger holds for it.
    day: str = field(default_factory=utc_day)
    recorded: int = 0
    #: The call has ended and its cost is in the day's logged Groq use.
    closed: bool = False
    #: The request may have gone out. Cleared by a caller with something left to do first.
    sent: bool = True
    #: The request went out and no answer came, so the API may bill it: an error keeps the charge.
    unanswered: bool = False


async def reserve_paid(api: str, estimate_micros: int) -> PaidReservation:
    """Hold ``estimate_micros`` against the current subject's day and the app-wide limits.

    All or nothing: a refusal by one limit gives back what the others held.

    Raises:
        UnattributedSpend: no subject is bound.
        DailyLimitReached: the estimate does not fit under the user's cap, or
            under what the app's daily Groq limit has left.
        GlobalBudgetExceeded: the estimate does not fit under the backstop, or
            fits under the Groq limit only once calls still running finish.
        AllowanceUsedUp: it does not fit in what the user's plan allows this period.
        MeterUnavailable: Redis cannot answer.
    """
    subject = _require_subject(api)
    hold = await _hold_allowance(subject, api, estimate_micros)
    try:
        reservation = await _reserve_limits(api, subject, estimate_micros)
    except BaseException:
        with anyio.move_on_after(KEEP_PAID_TIMEOUT_SECONDS, shield=True):
            await _settle_allowance(subject, api, -estimate_micros, hold)
        raise
    reservation.hold = hold
    return reservation


async def _reserve_limits(api: str, subject: Subject, estimate_micros: int) -> PaidReservation:
    # Chat pays from the same dollars, so it too leaves what today's scheduled checks need.
    governor = _governor(*_paid_limits(subject.kept))
    names = [] if subject.exempt else [USER_USD]
    names.append(GLOBAL_USD)
    if api == GROQ:
        names.append(GROQ_USD)
    held: dict[str, Reservation] = {}
    try:
        try:
            for name in names:
                held[name] = await governor.reserve(name, estimate_micros, _context(subject))
        except BaseException:
            with anyio.move_on_after(KEEP_PAID_TIMEOUT_SECONDS, shield=True):
                for reservation in held.values():
                    await governor.settle(reservation, 0)
            raise
    except BackendUnavailable as exc:
        raise _unavailable(exc) from exc
    except BudgetExceeded as exc:
        logger.warning(
            "Daily %s limit reached; refusing %s call",
            exc.limit_name,
            api,
            extra={"event": "budget.breaker_rejected", "metric": exc.limit_name, "api": api},
        )
        if exc.limit_name == GROQ_USD:
            raise await _groq_refusal(estimate_micros) from exc
        raise _breaker_error(api) from exc
    except LimitExceeded as exc:
        if await _only_kept_is_left(subject, estimate_micros):
            raise _kept_error(subject, api) from exc
        await _note_cap_reached(subject, api)
        refusal = _price_check_limit_error if api == SEARCHAPI else _assistant_limit_error
        raise refusal(exc.retry_after) from exc
    reservation = PaidReservation(
        api=api,
        subject=subject,
        amount=estimate_micros,
        user=held.get(USER_USD),
        backstop=held[GLOBAL_USD],
        groq=held.get(GROQ_USD),
    )
    await _ledger_add(subject, reservation.day, estimate_micros)
    await _count_account_spend(api, reservation.day, estimate_micros)
    reservation.recorded = estimate_micros
    return reservation


async def settle_paid(reservation: PaidReservation, actual_micros: int) -> None:
    """Reconcile a reservation to what the call really cost.

    Never raises: the call has already happened. If Redis fails here the
    reservation stays charged, which over-counts (the estimate is a ceiling).
    """
    delta = actual_micros - reservation.recorded
    # First: it is made later if the time a cancelled call has for this runs out.
    await _settle_allowance(reservation.subject, reservation.api, delta, reservation.hold)
    governor = _governor(*_paid_limits())
    for held in (reservation.user, reservation.backstop, reservation.groq):
        if held is None:
            continue
        try:
            await governor.settle(held, actual_micros)
        except Exception as exc:
            logger.warning(
                "Could not settle a paid-API reservation; the estimate stays charged",
                exc_info=exc,
                extra={"event": "spend.settle_failed", "api": reservation.api, "limit": held.limit_name},
            )
    await _ledger_add(reservation.subject, reservation.day, delta)
    await _count_account_spend(reservation.api, reservation.day, delta)
    reservation.recorded = actual_micros
    await _count_groq_day(reservation, actual_micros)
    logger.info(
        "Paid call metered",
        extra={
            "event": "spend.paid_call",
            "api": reservation.api,
            "user_id": reservation.subject.user_id,
            "cost_micros": actual_micros,
            "reserved_micros": reservation.amount,
            "exempt": reservation.subject.exempt,
            "plan": reservation.subject.plan,
        },
    )


async def release_paid(reservation: PaidReservation) -> None:
    """Give a reservation back in full: the call was never billed."""
    await settle_paid(reservation, 0)


@asynccontextmanager
async def paid_call(api: str) -> AsyncIterator[PaidReservation]:
    """Charge one flat-priced call to the current subject. The seam for new paid APIs.

    The price comes from :data:`FLAT_CALL_PRICES`. The charge stands when the
    block completes, is cancelled once ``sent``, or ends ``unanswered``, and is
    given back when it raises otherwise.
    """
    if api not in FLAT_CALL_PRICES:
        logger.error("No price for paid API", extra={"event": "spend.unpriced", "api": api})
        raise UnpricedCall(f"No price configured for paid API {api}.")
    price = usd(FLAT_CALL_PRICES[api])
    reservation = await reserve_paid(api, price)
    try:
        yield reservation
    except asyncio.CancelledError:
        # Once sent, the API may bill it.
        with anyio.move_on_after(KEEP_PAID_TIMEOUT_SECONDS, shield=True):
            await settle_paid(reservation, price if reservation.sent else 0)
        raise
    except BaseException:
        await settle_paid(reservation, price if reservation.unanswered else 0)
        raise
    await settle_paid(reservation, price)


async def ensure_paid_budget(subject: Subject) -> None:
    """Refuse up front when the user's dollar cap or an app-wide limit is used up.

    A cheap read for the edge of a request, before any work. The reservation
    in :func:`reserve_paid` is still what enforces the cap.
    """
    try:
        report = await _governor(*_paid_limits(subject.kept)).status(_context(subject))
    except BackendUnavailable as exc:
        raise _unavailable(exc) from exc
    if report[GLOBAL_USD]["remaining"] <= 0:
        raise _breaker_error()
    if report[GROQ_USD]["remaining"] <= 0:
        raise await _groq_refusal(1)
    if not subject.exempt and report[USER_USD]["remaining"] <= 0:
        if await _only_kept_is_left(subject, 1):
            raise _kept_error(subject, GROQ)
        await _note_cap_reached(subject, "request")
        raise _assistant_limit_error()
    if await _allowance_left(subject, GROQ) == 0:
        raise _allowance_error(subject, GROQ)


async def paid_backstop_tripped() -> bool:
    """Whether the global paid-API backstop is used up (read-only).

    Raises:
        MeterUnavailable: Redis cannot answer.
    """
    try:
        report = await _governor(_global_usd_limit()).status()
    except BackendUnavailable as exc:
        raise _unavailable(exc) from exc
    return report[GLOBAL_USD]["remaining"] <= 0


async def groq_limit_error() -> AppError | None:
    """The refusal to give when the app's daily Groq limit is used up, else None (read-only).

    Raises:
        MeterUnavailable: Redis cannot answer.
    """
    try:
        report = await _governor(_groq_usd_limit()).status()
    except BackendUnavailable as exc:
        raise _unavailable(exc) from exc
    return await _groq_refusal(1) if report[GROQ_USD]["remaining"] <= 0 else None


async def paid_spend_today(subject: Subject) -> int:
    """The subject's metered paid spend today, in millionths of a dollar."""
    try:
        report = await _governor(_user_usd_limit()).status(_context(subject))
    except BackendUnavailable as exc:
        raise _unavailable(exc) from exc
    return int(report[USER_USD]["total"])


async def global_paid_spend_today() -> int:
    """Everyone's metered paid spend today (exempt users included), in millionths of a dollar."""
    try:
        report = await _governor(_global_usd_limit()).status()
    except BackendUnavailable as exc:
        raise _unavailable(exc) from exc
    return int(report[GLOBAL_USD]["total"])


# --- SearchApi searches ---------------------------------------------------------------


async def searches_remaining(subject: Subject) -> int:
    """SearchApi searches left today: the app's own limit, or what the user's dollar cap still pays for.

    Without those kept for today's scheduled checks, unless the subject is one of them.

    Raises:
        MeterUnavailable: Redis cannot answer.
    """
    app, own = await searches_left_today(subject)
    plan = await plan_searches_left(subject)
    return max(0, min(left for left in (app, own, plan) if left is not None))


async def searches_left_today(subject: Subject) -> tuple[int, int | None]:
    """What the app's count and the user's dollars still hold today, without what is kept. None for no dollar cap.

    Raises:
        MeterUnavailable: Redis cannot answer.
    """
    try:
        app = settings.searchapi_daily_searches - subject.kept.app - await global_budget_used(SEARCHAPI_SEARCHES)
        if subject.exempt:
            return app, None
        report = await _governor(_user_usd_limit(subject.kept)).status(_context(subject))
    except BackendUnavailable as exc:
        raise _unavailable(exc) from exc
    except (RedisError, OSError) as exc:
        raise MeterUnavailable() from exc
    return app, int(report[USER_USD]["remaining"]) // usd(FLAT_CALL_PRICES[SEARCHAPI])


async def plan_searches_left(subject: Subject) -> int | None:
    """The searches the user's plan has left this period. None without a plan."""
    left = await _allowance_left(subject, SEARCHAPI)
    return None if left is None else left // usd(FLAT_CALL_PRICES[SEARCHAPI])


async def ensure_allowance(subject: Subject, searches: int = plans.STANDARD.check_searches) -> None:
    """Refuse when the user's plan has fewer than ``searches`` left to use now: one check's worth when not given."""
    left = await _allowance_left(subject, SEARCHAPI)
    if left is not None and left < searches * usd(FLAT_CALL_PRICES[SEARCHAPI]):
        raise _allowance_error(subject, SEARCHAPI)


async def ensure_search_budget(subject: Subject, searches: int = PRICE_CHECK_SEARCHES, *, whole: bool = False) -> None:
    """Refuse up front when fewer than ``searches`` SearchApi searches are left today.

    A plan's check never takes more than its ``check_searches``, so that many is
    enough, unless the ``whole`` number is needed.
    """
    if subject.allowance is not None and not whole:
        searches = min(searches, plans.STANDARD.check_searches)
        await ensure_allowance(subject, searches)
    if await searches_remaining(subject) < searches:
        if subject.kept.app and await searches_remaining(replace(subject, kept=Kept())) >= searches:
            raise _kept_error(subject)
        raise _price_check_limit_error()


#: Errors that mean "stop spending": handled wherever a tripped global breaker is.
BUDGET_STOP_ERRORS = (GlobalBudgetExceeded, DailyLimitReached, MeterUnavailable)
