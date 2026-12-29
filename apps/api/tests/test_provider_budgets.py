"""Per-user call budgets at the three free-provider chokepoints.

Skiplagged, Kiwi and Google cost nothing per call but can rate-limit or ban
the server, so every call is charged to a user before it is sent.
"""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest
from app.clients.fast_flights import FastFlightsClient
from app.clients.kiwi import KiwiClient
from app.clients.skiplagged import SkiplaggedClient
from app.core import quota, spend
from app.core.config import settings
from app.core.errors import DailyLimitReached, GlobalBudgetExceeded, MeterUnavailable
from app.services.flight_provider import _FlightProvider
from provider_router import budget_exhausted, rate_limited

USER = spend.Subject(user_id="test-billing-user")
CLIENTS = [
    (SkiplaggedClient, "skiplagged", "skiplagged_calls"),
    (KiwiClient, "kiwi", "kiwi_calls"),
    (FastFlightsClient, "fast_flights", "fast_flights_calls"),
]


@pytest.fixture
def global_counts(monkeypatch) -> list[tuple[str, int, int]]:
    """Record the global backstop increments instead of sending them to Redis."""
    seen: list[tuple[str, int, int]] = []

    async def incr(metric, amount, limit, **_kwargs):
        seen.append((metric, amount, limit))
        return True, amount

    for module in ("skiplagged", "kiwi", "fast_flights"):
        monkeypatch.setattr(f"app.clients.{module}.incr_and_check_global_budget", incr)
    return seen


@pytest.mark.parametrize(("client_cls", "provider", "metric"), CLIENTS)
async def test_every_provider_call_charges_the_user_then_the_backstop(
    monkeypatch, global_counts, client_cls, provider, metric
):
    monkeypatch.setattr(settings, "max_users", 7)
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", 100)
    before = await spend.provider_calls_remaining(USER)

    await client_cls._enforce_global_budget()

    assert await spend.provider_calls_remaining(USER) == before - 1
    # The backstop is derived: every admitted user at their own cap.
    assert global_counts == [(metric, 1, 700)]


@pytest.mark.parametrize(("client_cls", "provider", "metric"), CLIENTS)
async def test_a_user_out_of_calls_is_refused_before_the_backstop_is_touched(
    monkeypatch, global_counts, client_cls, provider, metric
):
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", 0)

    with pytest.raises(DailyLimitReached) as refused:
        await client_cls._enforce_global_budget()

    assert refused.value.limit == "price_checks"
    assert global_counts == []


@pytest.mark.parametrize(("client_cls", "provider", "metric"), CLIENTS)
async def test_the_global_backstop_still_trips(monkeypatch, client_cls, provider, metric):
    async def over(_metric, _amount, _limit, **_kwargs):
        return False, 10**9

    monkeypatch.setattr(f"app.clients.{client_cls.__module__.rsplit('.', 1)[-1]}.incr_and_check_global_budget", over)

    with pytest.raises(GlobalBudgetExceeded):
        await client_cls._enforce_global_budget()


async def test_only_google_calls_draw_on_the_google_share(monkeypatch, global_counts):
    monkeypatch.setattr(settings, "google_daily_calls_per_user", 1)

    await FastFlightsClient._enforce_global_budget()
    for _ in range(3):
        await SkiplaggedClient._enforce_global_budget()
        await KiwiClient._enforce_global_budget()
    with pytest.raises(DailyLimitReached) as refused:
        await FastFlightsClient._enforce_global_budget()

    assert spend.is_google_share_error(refused.value)


async def test_kiwi_search_refused_by_the_users_budget_sends_nothing(monkeypatch):
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", 0)
    client = KiwiClient()

    async def must_not_send(*_args, **_kwargs):
        raise AssertionError("no request may leave once the budget is used up")

    monkeypatch.setattr(client, "_send_request", must_not_send)

    with pytest.raises(DailyLimitReached):
        await client.search_flights("SFO", "HNL", "2027-03-03")


async def test_skiplagged_search_refused_by_the_users_budget_sends_nothing(monkeypatch):
    """Not even the session handshake goes out: the charge comes first."""
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", 0)
    client = SkiplaggedClient()

    async def must_not_send(*_args, **_kwargs):
        raise AssertionError("no request may leave once the budget is used up")

    monkeypatch.setattr(client, "_send_request", must_not_send)
    monkeypatch.setattr(client, "_ensure_initialized", must_not_send)

    with pytest.raises(DailyLimitReached):
        await client.search_flights("SFO", "HNL", "2027-03-03")
    with pytest.raises(DailyLimitReached):
        await client.search_hotels("Honolulu", "2027-03-03", "2027-03-10")


async def test_google_search_refused_by_the_google_share_sends_nothing(monkeypatch):
    monkeypatch.setattr(settings, "google_daily_calls_per_user", 0)
    client = FastFlightsClient()

    async def must_not_fetch(*_args, **_kwargs):
        raise AssertionError("no request to Google once the share is used up")

    monkeypatch.setattr(client, "_fetch_page_html", must_not_fetch, raising=False)

    with pytest.raises(DailyLimitReached) as refused:
        await client.search_flights("SFO", "HNL", "2027-03-03")
    assert spend.is_google_share_error(refused.value)
    with pytest.raises(DailyLimitReached):
        await client.fetch_route_insights(
            origin="SFO",
            destination="HNL",
            departure_date="2027-03-03",
            return_date=None,
            adults=1,
            max_stops=None,
            cabin="economy",
            airlines=None,
        )


# --- Failover ----------------------------------------------------------------


def _classify(exc: BaseException):
    return _FlightProvider("fast_flights", lambda _name: None, all_pages=True).classify(exc)


def test_a_used_up_google_share_fails_over_to_the_next_provider():
    """It limits one provider for one user, so it is treated like a rate limit."""
    error = DailyLimitReached("price_checks", 3600)
    error.counter = spend.USER_GOOGLE_CALLS

    assert _classify(error).kind == rate_limited("x").kind


@pytest.mark.parametrize(
    "error",
    [
        DailyLimitReached("price_checks", 3600),
        GlobalBudgetExceeded("ceiling"),
        MeterUnavailable(),
    ],
)
def test_a_spend_stop_ends_the_route_instead_of_trying_another_provider(error):
    """The user's whole budget, a global breaker, or no meter: the next provider would be refused too."""
    assert _classify(error).kind == budget_exhausted("x").kind


# --- Reporting ---------------------------------------------------------------


async def test_global_budget_used_reads_the_counter_the_breaker_counts_under(monkeypatch):
    from datetime import UTC, datetime
    from unittest.mock import AsyncMock

    peek = AsyncMock(return_value=4321)
    monkeypatch.setattr(quota._backend, "peek", peek)

    used = await quota.global_budget_used("paid_usd", now=datetime(2026, 12, 12, 9, 0, tzinfo=UTC))

    assert used == 4321
    assert peek.await_args.args == ("mcpbg:paid_usd:global:20261212",)


async def test_every_google_attempt_is_charged_retries_included(monkeypatch):
    """Each retry is another request to Google from this server's IP."""
    import app.clients.fast_flights as ff

    attempts = 0

    def blocked(*_args, **_kwargs):
        nonlocal attempts
        attempts += 1
        raise RuntimeError("blocked")

    monkeypatch.setattr(ff, "_fetch_page_html", blocked)
    monkeypatch.setattr(ff.asyncio, "sleep", AsyncMock())
    before = await spend.provider_calls_remaining(USER)

    with pytest.raises(ff.FastFlightsTransientError):
        await FastFlightsClient().search_flights("SFO", "HNL", "2027-03-03")

    assert attempts == ff.MAX_TRANSIENT_RETRIES + 1
    assert before - await spend.provider_calls_remaining(USER) == attempts


async def test_a_google_retry_stops_when_the_share_runs_out(monkeypatch):
    import app.clients.fast_flights as ff

    monkeypatch.setattr(settings, "google_daily_calls_per_user", 1)
    attempts = 0

    def blocked(*_args, **_kwargs):
        nonlocal attempts
        attempts += 1
        raise RuntimeError("blocked")

    monkeypatch.setattr(ff, "_fetch_page_html", blocked)
    monkeypatch.setattr(ff.asyncio, "sleep", AsyncMock())

    with pytest.raises(DailyLimitReached):
        await FastFlightsClient().search_flights("SFO", "HNL", "2027-03-03")

    assert attempts == 1


async def test_google_calls_remaining_counts_the_share_and_skips_exempt_users(monkeypatch, global_counts):
    monkeypatch.setattr(settings, "google_daily_calls_per_user", 5)
    assert await spend.google_calls_remaining(USER) == 5
    await FastFlightsClient._enforce_global_budget()
    assert await spend.google_calls_remaining(USER) == 4
    assert await spend.google_calls_remaining(spend.Subject(user_id="x", exempt=True)) is None


async def test_google_calls_remaining_is_unknown_without_the_meter(monkeypatch):
    class Down:
        async def status(self, _context):
            raise spend.BackendUnavailable("down", OSError())

    monkeypatch.setattr(spend, "_governor", lambda _limits: Down())
    with pytest.raises(MeterUnavailable):
        await spend.google_calls_remaining(USER)
