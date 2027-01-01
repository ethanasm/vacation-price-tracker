"""How much of each outside account limit is used, logged for the shared dashboard.

Showbook logs the same events with the same field names, so one Axiom dashboard
("Apps overview") charts both apps. Change a name here only together with it:

- ``limit.usage`` (info): on the first use in a period and at each new 10% step,
  plus a closing line from the daily health check. Fields: ``limit``, ``used``,
  ``cap``, ``pct``, ``window`` ("day" or "month", UTC), ``period`` ("2026-12-29"
  or "2026-12"), ``scope``, and ``model`` for a per-model limit. ``final`` is
  true once the period is over.
- ``limit.warning`` (warn): the same fields plus ``threshold``, once per limit
  and period, when use reaches :data:`WARN_PCT`.

``scope`` says how to combine the apps. "account" means the provider reported
the whole account's use, so take the max. "app" means this app counted its own
use, so add the apps up: ``limit.warning`` on such a limit sees one app's share
only, and two apps at 45% each both stay silent.

Reporting only: nothing here refuses a call, and a failure is logged and
swallowed. The limits that refuse are in ``app.core.spend`` and
``app.core.quota``.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.config import settings
from app.db.redis import redis_client

logger = logging.getLogger(__name__)

#: Percent used at which ``limit.warning`` is logged.
WARN_PCT = 80
#: ``limit.usage`` is logged each time use reaches another multiple of this.
STEP_PCT = 10

GROQ_REQUESTS = "groq_requests"
GROQ_SPEND = "groq_spend_usd"
GROQ_SPEND_DAY = "groq_spend_usd_day"
EMAILS_DAY = "resend_emails_day"
EMAILS_MONTH = "resend_emails_month"
#: This app's searches a UTC day, and the month's as SearchApi itself counts them.
SEARCHES = "searchapi_searches"
SEARCHES_MONTH = "searchapi_searches_month"


@dataclass(frozen=True)
class LimitSpec:
    """How one limit is counted. ``divisor`` turns the stored integer into the logged unit."""

    window: str = "day"
    scope: str = "app"
    divisor: int = 1


#: Every limit reported. The ``*_calls`` names are the global backstop metrics of
#: ``app.core.quota``: those providers publish no limit, so ``cap`` is our own ceiling.
#: ``GROQ_SPEND_DAY`` is our own too: finished calls against the daily limit that
#: ``app.core.spend`` enforces.
LIMITS: dict[str, LimitSpec] = {
    GROQ_REQUESTS: LimitSpec(scope="account"),
    GROQ_SPEND: LimitSpec(window="month", divisor=1_000_000),
    GROQ_SPEND_DAY: LimitSpec(divisor=1_000_000),
    EMAILS_DAY: LimitSpec(),
    EMAILS_MONTH: LimitSpec(window="month"),
    SEARCHES: LimitSpec(),
    SEARCHES_MONTH: LimitSpec(window="month", scope="account"),
}


def _period(window: str, now: datetime) -> str:
    return now.astimezone(UTC).strftime("%Y-%m" if window == "month" else "%Y-%m-%d")


#: Keep the higher of the stored and the given total. One script, so a slow call
#: carrying an older total cannot overwrite a newer one.
RAISE_TO_LUA = """
if tonumber(ARGV[2]) > tonumber(redis.call('HGET', KEYS[1], ARGV[1]) or '0') then
    redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
end
redis.call('EXPIRE', KEYS[1], ARGV[3])
return 1
"""


class UsageStore:
    """Use and cap of each limit per period, and which lines were already logged, in Redis."""

    def __init__(self, redis: Any) -> None:
        self._redis = redis

    async def add(self, period: str, field: str, amount: int) -> int:
        """Add to a count this app keeps. Returns the new total."""
        key = CacheKeys.limit_used(period)
        total = await self._redis.hincrby(key, field, amount)
        await self._redis.expire(key, CacheTTL.LIMIT_USAGE)
        return int(total)

    async def raise_to(self, period: str, field: str, used: int) -> None:
        """Record a total read elsewhere, keeping the period's highest."""
        await self._redis.eval(RAISE_TO_LUA, 1, CacheKeys.limit_used(period), field, used, CacheTTL.LIMIT_USAGE)

    async def set_cap(self, period: str, field: str, cap: int) -> None:
        key = CacheKeys.limit_cap(period)
        await self._redis.hset(key, field, cap)
        await self._redis.expire(key, CacheTTL.LIMIT_USAGE)

    async def first(self, period: str, line: str) -> bool:
        """Whether ``line`` has not been logged in this period yet. Marks it logged."""
        key = CacheKeys.limit_logged(period)
        added = await self._redis.sadd(key, line)
        await self._redis.expire(key, CacheTTL.LIMIT_USAGE)
        return bool(added)

    async def totals(self, period: str) -> dict[str, tuple[int, int]]:
        """``{field: (used, cap)}`` for every limit used in the period."""
        used = await self._redis.hgetall(CacheKeys.limit_used(period))
        caps = await self._redis.hgetall(CacheKeys.limit_cap(period))
        return {field: (int(total), int(caps[field])) for field, total in used.items() if field in caps}


class MemoryUsageStore:
    """The store in process memory, for tests."""

    def __init__(self) -> None:
        self._used: dict[str, dict[str, int]] = {}
        self._caps: dict[str, dict[str, int]] = {}
        self._logged: set[tuple[str, str]] = set()

    async def add(self, period: str, field: str, amount: int) -> int:
        used = self._used.setdefault(period, {})
        used[field] = used.get(field, 0) + amount
        return used[field]

    async def raise_to(self, period: str, field: str, used: int) -> None:
        totals = self._used.setdefault(period, {})
        totals[field] = max(used, totals.get(field, 0))

    async def set_cap(self, period: str, field: str, cap: int) -> None:
        self._caps.setdefault(period, {})[field] = cap

    async def first(self, period: str, line: str) -> bool:
        if (period, line) in self._logged:
            return False
        self._logged.add((period, line))
        return True

    async def totals(self, period: str) -> dict[str, tuple[int, int]]:
        caps = self._caps.get(period, {})
        return {field: (used, caps[field]) for field, used in self._used.get(period, {}).items() if field in caps}


_store: UsageStore | MemoryUsageStore = UsageStore(redis_client)


def _fields(field: str, used: int, cap: int, period: str) -> dict[str, Any]:
    name, _, model = field.partition("|")
    spec = LIMITS[name]
    fields: dict[str, Any] = {
        "limit": name,
        "used": used if spec.divisor == 1 else round(used / spec.divisor, 4),
        "cap": cap if spec.divisor == 1 else round(cap / spec.divisor, 4),
        "pct": round(used / cap * 100, 1),
        "window": spec.window,
        "period": period,
        "scope": spec.scope,
        "final": False,
    }
    if model:
        fields["model"] = model
    return fields


async def _report(field: str, used: int, cap: int, period: str) -> None:
    await _store.set_cap(period, field, cap)
    fields = _fields(field, used, cap, period)
    # Integer steps, so 80% of a cap is never 79.99.
    step = used * 100 // cap // STEP_PCT
    if await _store.first(period, f"{field}:step:{step}"):
        logger.info("Limit use: %s at %s%%", fields["limit"], fields["pct"], extra={"event": "limit.usage", **fields})
    await _warn(field, used, cap, period)


async def _warn(field: str, used: int, cap: int, period: str) -> None:
    if used * 100 >= cap * WARN_PCT and await _store.first(period, f"{field}:warned"):
        fields = _fields(field, used, cap, period)
        logger.warning(
            "Limit nearly used up: %s at %s%%",
            fields["limit"],
            fields["pct"],
            extra={"event": "limit.warning", "threshold": WARN_PCT, **fields},
        )


def _log_failure(name: str, exc: Exception) -> None:
    logger.warning(
        "Could not record limit use",
        exc_info=exc,
        extra={"event": "limit.usage_failed", "limit": name},
    )


async def count(name: str, amount: int, cap: int, *, now: datetime | None = None) -> None:
    """Add ``amount`` to a limit this app counts itself. Never raises.

    A negative amount gives use back (a settled reservation) and logs nothing.
    A cap of 0 means the account has no such limit, so nothing is recorded.
    """
    if cap <= 0 or not amount:
        return
    try:
        period = _period(LIMITS[name].window, now or datetime.now(UTC))
        # The cap first: a total without one is not reported.
        await _store.set_cap(period, name, cap)
        used = await _store.add(period, name, amount)
        if amount > 0:
            await _report(name, used, cap, period)
    except Exception as exc:
        _log_failure(name, exc)


async def observe(name: str, used: int, cap: int, *, model: str | None = None, now: datetime | None = None) -> None:
    """Record a total counted elsewhere: by the provider, or by a backstop. Never raises."""
    if cap <= 0 or used <= 0:
        return
    try:
        period = _period(LIMITS[name].window, now or datetime.now(UTC))
        field = f"{name}|{model}" if model else name
        await _store.raise_to(period, field, used)
        await _report(field, used, cap, period)
    except Exception as exc:
        _log_failure(name, exc)


async def first_today(line: str, now: datetime) -> bool:
    """Whether a once-a-day ``line`` has not been logged this UTC day yet. Marks it logged. True when that can't be read."""
    try:
        return await _store.first(_period("day", now), line)
    except Exception as exc:
        _log_failure(line, exc)
        return True


async def report_daily(name: str, used: int, cap: int, period: str, now: datetime) -> None:
    """Log a total the provider counts over a period of its own, once a day, and warn once a period. Never raises."""
    if cap <= 0:
        return
    try:
        if await first_today(f"{name}:daily", now):
            fields = _fields(name, used, cap, period)
            logger.info(
                "Limit use: %s at %s%%", fields["limit"], fields["pct"], extra={"event": "limit.usage", **fields}
            )
        await _warn(name, used, cap, period)
    except Exception as exc:
        _log_failure(name, exc)


async def used_on(name: str, day: datetime) -> tuple[int, int] | None:
    """``(used, cap)`` of a limit in the period holding ``day``, or None if it was not used."""
    return (await _store.totals(_period(LIMITS[name].window, day))).get(name)


async def used_today(name: str) -> int | None:
    """Use of a limit so far in the current period. None when it cannot be read."""
    try:
        found = await used_on(name, datetime.now(UTC))
    except Exception as exc:
        _log_failure(name, exc)
        return None
    return found[0] if found else 0


async def observe_groq_headers(headers: Mapping[str, str], model: str) -> None:
    """Record how much of the account's daily requests for ``model`` is used, as Groq reports it.

    Groq sends the day's request limit and what is left of it with each answer
    (https://console.groq.com/docs/rate-limits), for the whole organization, so
    the figure includes Showbook's calls. Groq's documented reset times suggest the
    allowance refills through the day, so the closing figure is the day's peak use,
    not a request count. An answer without the headers is ignored.
    """
    try:
        cap = int(headers["x-ratelimit-limit-requests"])
        remaining = int(headers["x-ratelimit-remaining-requests"])
    except (KeyError, ValueError):
        return
    await observe(GROQ_REQUESTS, cap - remaining, cap, model=model)


async def count_emails(recipients: int) -> None:
    """Count sent emails. Resend counts each recipient as one."""
    await count(EMAILS_DAY, recipients, settings.resend_daily_email_limit)
    await count(EMAILS_MONTH, recipients, settings.resend_monthly_email_limit)


async def report_closing(now: datetime) -> None:
    """Log yesterday's totals, and the month's so far, once per day. Never raises.

    The steps above are up to 10% behind; this is the exact figure. The month is
    yesterday's, so on the 1st it is the closed month's (``final`` true).
    """
    yesterday = now - timedelta(days=1)
    for window in ("day", "month"):
        period = _period(window, yesterday)
        final = period != _period(window, now)
        try:
            for field, (used, cap) in sorted((await _store.totals(period)).items()):
                if not await _store.first(period, f"{field}:closing:{_period('day', yesterday)}"):
                    continue
                fields = {**_fields(field, used, cap, period), "final": final}
                logger.info(
                    "Limit use: %s closed at %s%%",
                    fields["limit"],
                    fields["pct"],
                    extra={"event": "limit.usage", **fields},
                )
        except Exception as exc:
            _log_failure(window, exc)
