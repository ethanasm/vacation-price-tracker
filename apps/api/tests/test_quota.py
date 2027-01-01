"""Tests for the cost/abuse ceiling adapter over mcp-budget-governor.

The Lua, the key scheme, and the gated/ungated counter semantics are the
library's and are tested there (fakeredis executing the scripts for real, plus a
real-Redis CI job). What vpt owns — and what these tests pin — is the adapter
contract: the public signatures and return shapes the middleware and the
provider clients rely on, the fail-open behaviour, the preserved Axiom events,
and the exact keys the counters land under (a silently changed key is a silently
reset quota).
"""

from __future__ import annotations

from datetime import UTC, datetime
from functools import partial
from unittest.mock import AsyncMock

import pytest
from app.core import quota
from app.core.cache_keys import CacheTTL
from mcp_budget_governor import BackendUnavailable, ConsumeResult, MemoryBackend

NOON = datetime(2026, 6, 23, 12, 0, 0, tzinfo=UTC)

# =============================================================================
# _seconds_to_utc_midnight / _day_bucket
# =============================================================================


def test_seconds_to_utc_midnight_midday():
    assert quota._seconds_to_utc_midnight(NOON) == 12 * 3600


def test_seconds_to_utc_midnight_floor_near_midnight():
    now = datetime(2026, 6, 23, 23, 59, 59, tzinfo=UTC)
    # 1 second to midnight, but floored to the minimum TTL.
    assert quota._seconds_to_utc_midnight(now) == CacheTTL.DAILY_QUOTA_MIN_TTL


def test_day_bucket_is_utc_yyyymmdd():
    now = datetime(2026, 6, 23, 5, 30, 0, tzinfo=UTC)
    assert quota._day_bucket(now) == "20260623"


# =============================================================================
# check_and_incr_daily_quota
# =============================================================================


@pytest.mark.asyncio
async def test_daily_quota_allowed(monkeypatch):
    consume = AsyncMock(return_value=ConsumeResult(allowed=True, total=1, remaining=41))
    monkeypatch.setattr(quota._backend, "consume", consume)

    allowed, remaining, retry_after = await quota.check_and_incr_daily_quota(
        "user:abc", "chat", 42, now=NOON
    )
    assert (allowed, remaining, retry_after) == (True, 41, 0)


@pytest.mark.asyncio
async def test_daily_quota_key_is_the_library_scheme(monkeypatch):
    """The exact key matters: changing it silently resets everyone's quota.

    Pinned here so a library upgrade that moves the scheme fails a vpt test
    instead of resetting production counters unnoticed.
    """
    consume = AsyncMock(return_value=ConsumeResult(allowed=True, total=1, remaining=1))
    monkeypatch.setattr(quota._backend, "consume", consume)

    await quota.check_and_incr_daily_quota("user:abc", "chat", 42, now=NOON)

    key, amount, cap, ttl = consume.await_args.args
    assert key == "mcpbg:daily_chat:user=user:abc:20260623"
    assert (amount, cap) == (1, 42)
    assert ttl == 12 * 3600  # to UTC midnight


@pytest.mark.asyncio
async def test_daily_quota_exceeded_returns_retry_after(monkeypatch):
    consume = AsyncMock(return_value=ConsumeResult(allowed=False, total=42, remaining=0))
    monkeypatch.setattr(quota._backend, "consume", consume)

    allowed, remaining, retry_after = await quota.check_and_incr_daily_quota(
        "user:abc", "chat", 42, now=NOON
    )
    assert allowed is False
    assert remaining == 0
    # Not floored: the caller is told the real seconds to midnight.
    assert retry_after == 12 * 3600


@pytest.mark.asyncio
async def test_daily_quota_fails_open_on_redis_error(monkeypatch):
    monkeypatch.setattr(
        quota._backend, "consume", AsyncMock(side_effect=RuntimeError("redis down"))
    )
    allowed, remaining, retry_after = await quota.check_and_incr_daily_quota(
        "user:abc", "api", 100, now=NOON
    )
    # Fail open exactly as before the library swap: allowed, full headroom.
    assert (allowed, remaining, retry_after) == (True, 100, 0)


# =============================================================================
# release_daily_quota
# =============================================================================


@pytest.mark.asyncio
async def test_release_targets_the_same_key_consume_charged(monkeypatch):
    """A refund against a different key than the charge would be a silent no-op
    — the leak this function exists to fix would be back, invisibly."""
    consume = AsyncMock(return_value=ConsumeResult(allowed=True, total=1, remaining=1))
    release = AsyncMock()
    monkeypatch.setattr(quota._backend, "consume", consume)
    monkeypatch.setattr(quota._backend, "release", release)

    await quota.check_and_incr_daily_quota("user:abc", "api", 100, now=NOON)
    await quota.release_daily_quota("user:abc", "api", now=NOON)

    charged_key = consume.await_args.args[0]
    released_key, released_amount = release.await_args.args
    assert released_key == charged_key
    assert released_amount == 1


@pytest.mark.asyncio
async def test_release_swallows_redis_errors(monkeypatch, caplog):
    """A failed refund must not turn a 429 into a 500."""
    monkeypatch.setattr(
        quota._backend, "release", AsyncMock(side_effect=RuntimeError("redis down"))
    )
    with caplog.at_level("WARNING"):
        await quota.release_daily_quota("user:abc", "api", now=NOON)
    assert "Daily quota refund failed" in caplog.text


# =============================================================================
# incr_and_check_global_budget
# =============================================================================


@pytest.mark.asyncio
async def test_global_budget_counts_only_what_fits(monkeypatch, caplog):
    backend = MemoryBackend()
    monkeypatch.setattr(quota, "_backend", backend)
    take = partial(quota.incr_and_check_global_budget, "searches", now=NOON)

    with caplog.at_level("WARNING"):
        assert await take(9, 10) == (True, 9)
        assert await take(1, 10, keep=1) == (False, 9)
        assert not caplog.records
        assert await take(1, 10) == (True, 10)
        assert [await take(1, 10) for _ in range(3)] == [(False, 10)] * 3
    # Once, when the last one is taken: dashboards key on it.
    assert [getattr(r, "event", None) for r in caplog.records] == ["budget.breaker_tripped"]
    assert await backend.peek("mcpbg:searches:global:20260623") == 10


@pytest.mark.asyncio
async def test_global_budget_fails_closed_on_redis_error(monkeypatch):
    monkeypatch.setattr(quota._backend, "consume", AsyncMock(side_effect=RuntimeError("redis down")))
    with pytest.raises(BackendUnavailable):
        await quota.incr_and_check_global_budget("searches", 1, 1000, now=NOON)


# =============================================================================
# Adapter configuration guarantees
# =============================================================================


def test_governor_is_configured_for_prod_parity():
    """local_fallback must stay off until turning it on is its own decision.

    Production vpt has always failed fully open on a Redis outage; the library
    can instead degrade to per-replica enforcement, which is a behaviour change
    this adoption deliberately does not make. This test is the tripwire against
    someone flipping it as a drive-by.
    """
    governor = quota._governor(quota._daily_limit("api", 10), NOON)
    assert governor._fallback is None


def test_backend_does_not_own_the_shared_redis_client():
    """Closing vpt's Redis client is the app lifespan's job, not the adapter's."""
    assert quota.RedisBackend(quota.redis_client)._owns_client is False
