"""Percent-used log lines for outside account limits (`app.core.limits`)."""

from __future__ import annotations

from datetime import UTC, datetime
from unittest.mock import AsyncMock

import httpx
import pytest
from app.clients.groq import GroqClient, GroqRequestError, Message
from app.core import limits, quota, spend
from app.core.config import settings
from mcp_budget_governor import AccumulateResult

NOON = datetime(2026, 12, 29, 12, 0, tzinfo=UTC)
MODEL = "openai/gpt-oss-120b"


@pytest.fixture(autouse=True)
def _info_logs(caplog):
    caplog.set_level("INFO")


def _lines(caplog, event):
    return [record for record in caplog.records if getattr(record, "event", None) == event]


class FakeRedis:
    """The hash and set commands `UsageStore` uses, answering strings as the real client does."""

    def __init__(self) -> None:
        self.hashes: dict[str, dict[str, str]] = {}
        self.sets: dict[str, set[str]] = {}
        self.expiring: set[str] = set()

    async def hincrby(self, key, field, amount):
        fields = self.hashes.setdefault(key, {})
        fields[field] = str(int(fields.get(field, 0)) + amount)
        return int(fields[field])

    async def eval(self, script, _numkeys, key, field, used, _ttl):
        assert script == limits.RAISE_TO_LUA
        fields = self.hashes.setdefault(key, {})
        fields[field] = str(max(int(used), int(fields.get(field, 0))))
        self.expiring.add(key)

    async def hset(self, key, field, value):
        self.hashes.setdefault(key, {})[field] = str(value)

    async def hgetall(self, key):
        return dict(self.hashes.get(key, {}))

    async def sadd(self, key, member):
        members = self.sets.setdefault(key, set())
        added = member not in members
        members.add(member)
        return int(added)

    async def expire(self, key, _ttl):
        self.expiring.add(key)


@pytest.mark.asyncio
async def test_logs_first_use_then_each_ten_percent(caplog):
    for _ in range(25):
        await limits.count(limits.EMAILS_DAY, 1, 100, now=NOON)

    assert [line.pct for line in _lines(caplog, "limit.usage")] == [1.0, 10.0, 20.0]
    line = _lines(caplog, "limit.usage")[-1]
    assert (line.limit, line.used, line.cap) == ("resend_emails_day", 20, 100)
    assert (line.window, line.period, line.scope, line.final) == ("day", "2026-12-29", "app", False)
    assert not hasattr(line, "model")


@pytest.mark.asyncio
async def test_warns_once_at_eighty_percent_even_when_a_jump_passes_it(caplog):
    await limits.count(limits.EMAILS_DAY, 79, 100, now=NOON)
    assert not _lines(caplog, "limit.warning")
    await limits.count(limits.EMAILS_DAY, 12, 100, now=NOON)
    await limits.count(limits.EMAILS_DAY, 5, 100, now=NOON)

    [warning] = _lines(caplog, "limit.warning")
    assert (warning.levelname, warning.threshold, warning.pct) == ("WARNING", 80, 91.0)


@pytest.mark.asyncio
async def test_a_new_day_starts_over(caplog):
    await limits.count(limits.EMAILS_DAY, 90, 100, now=NOON)
    await limits.count(limits.EMAILS_DAY, 90, 100, now=NOON.replace(day=30))
    assert [w.period for w in _lines(caplog, "limit.warning")] == ["2026-12-29", "2026-12-30"]


@pytest.mark.asyncio
async def test_a_limit_the_account_does_not_have_is_not_recorded(caplog, limit_store):
    await limits.count(limits.EMAILS_DAY, 5, 0, now=NOON)
    await limits.observe("searchapi_searches", 5, 0, now=NOON)
    await limits.observe("searchapi_searches", 0, 100, now=NOON)
    assert await limit_store.totals("2026-12-29") == {}


@pytest.mark.asyncio
async def test_a_failing_store_never_breaks_the_call(caplog, monkeypatch):
    broken = AsyncMock(side_effect=ConnectionError("redis down"))
    for method in ("add", "raise_to", "totals"):
        monkeypatch.setattr(limits._store, method, broken)
    await limits.count(limits.EMAILS_DAY, 1, 100)
    await limits.observe("searchapi_searches", 1, 100)
    await limits.report_closing(NOON)
    assert len(_lines(caplog, "limit.usage_failed")) == 4


@pytest.mark.asyncio
async def test_closing_report_is_exact_and_logged_once(caplog):
    await limits.count(limits.EMAILS_DAY, 17, 100, now=NOON)
    await limits.count(limits.EMAILS_MONTH, 17, 3000, now=NOON)
    caplog.clear()

    morning = datetime(2026, 12, 30, 6, 30, tzinfo=UTC)
    await limits.report_closing(morning)
    await limits.report_closing(morning.replace(hour=7))  # the fallback health check

    lines = {line.limit: line for line in _lines(caplog, "limit.usage")}
    assert len(_lines(caplog, "limit.usage")) == 2
    assert (lines["resend_emails_day"].used, lines["resend_emails_day"].final) == (17, True)
    assert (lines["resend_emails_month"].period, lines["resend_emails_month"].final) == ("2026-12", False)


@pytest.mark.asyncio
async def test_closing_report_on_the_first_closes_the_month(caplog):
    await limits.count(limits.EMAILS_MONTH, 30, 3000, now=NOON.replace(day=31))
    caplog.clear()
    await limits.report_closing(datetime(2027, 1, 1, 6, 30, tzinfo=UTC))
    [line] = _lines(caplog, "limit.usage")
    assert (line.period, line.final) == ("2026-12", True)


@pytest.mark.asyncio
async def test_redis_store_matches_the_memory_store(monkeypatch):
    redis = FakeRedis()
    for store in (limits.UsageStore(redis), limits.MemoryUsageStore()):
        assert await store.add("p", "a", 3) == 3
        assert await store.add("p", "a", 4) == 7
        await store.raise_to("p", "b", 9)
        await store.raise_to("p", "b", 5)
        await store.set_cap("p", "a", 10)
        await store.set_cap("p", "b", 20)
        await store.add("p", "no-cap", 1)
        assert await store.totals("p") == {"a": (7, 10), "b": (9, 20)}
        assert [await store.first("p", "x"), await store.first("p", "x")] == [True, False]
    assert redis.expiring == set(redis.hashes) | set(redis.sets)


# --- Where the numbers come from ----------------------------------------------------


@pytest.mark.asyncio
async def test_backstop_counters_report_their_use(caplog, monkeypatch):
    monkeypatch.setattr(
        quota._backend, "accumulate", AsyncMock(return_value=AccumulateResult(within=True, total=24_000, crossed=False))
    )
    await quota.incr_and_check_global_budget("searchapi_searches", 1, 30_000, now=NOON)
    [warning] = _lines(caplog, "limit.warning")
    assert (warning.limit, warning.used, warning.cap) == ("searchapi_searches", 24_000, 30_000)

    await quota.incr_and_check_global_budget("something_else", 1, 30_000, now=NOON)
    assert len(_lines(caplog, "limit.usage")) == 1


@pytest.mark.asyncio
async def test_groq_spend_counts_what_was_settled(limit_store, monkeypatch):
    monkeypatch.setattr(settings, "groq_monthly_usd_limit", 25.0)
    kept = await spend.reserve_paid("groq", 40_000)
    await spend.settle_paid(kept, 1_500)
    await spend.release_paid(await spend.reserve_paid("groq", 40_000))
    # Never settled (Groq reported no usage), so the worst case stands.
    await spend.reserve_paid("groq", 2_000)
    # Another provider's dollars are not Groq's.
    await spend.settle_paid(await spend.reserve_paid("searchapi", 9_000), 9_000)

    month = f"{datetime.now(UTC):%Y-%m}"
    assert await limit_store.totals(month) == {"groq_spend_usd": (3_500, 25_000_000)}


@pytest.mark.asyncio
async def test_groq_spend_is_logged_in_dollars(caplog):
    await limits.count(limits.GROQ_SPEND, 20_000_000, 25_000_000, now=NOON)
    [warning] = _lines(caplog, "limit.warning")
    assert (warning.used, warning.cap, warning.pct, warning.window) == (20.0, 25.0, 80.0, "month")


@pytest.mark.asyncio
async def test_groq_request_use_is_kept_per_model(caplog):
    headers = {"x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "15"}
    await limits.observe_groq_headers(headers, "model-a")
    await limits.observe_groq_headers(headers, "model-b")
    assert [(w.model, w.used, w.scope) for w in _lines(caplog, "limit.warning")] == [
        ("model-a", 85, "account"),
        ("model-b", 85, "account"),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("headers", [{}, {"x-ratelimit-limit-requests": "lots", "x-ratelimit-remaining-requests": "1"}])
async def test_groq_answers_without_usable_headers_are_ignored(headers, caplog):
    await limits.observe_groq_headers(headers, MODEL)
    assert not caplog.records


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [200, 400])
async def test_every_groq_answer_is_read_through_the_real_sdk(status, limit_store, monkeypatch):
    """The hook is wired to the real client, for answers and refusals alike."""

    def respond(_request):
        headers = {"x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "88"}
        if status == 400:
            return httpx.Response(400, headers=headers, json={"error": {"message": "no"}})
        body = {"id": "1", "object": "chat.completion", "created": 1, "model": MODEL, "choices": []}
        return httpx.Response(200, headers=headers, json=body)

    client = GroqClient(api_key="gsk_test", model=MODEL)
    client._get_client()._client._transport = httpx.MockTransport(respond)
    # The environment's proxy settings mount transports that would win over ours.
    client._get_client()._client._mounts = {}
    refused = False
    try:
        async for _ in client.chat([Message(role="user", content="hi")], stream=False):
            pass
    except GroqRequestError:
        refused = True
    assert refused is (status == 400)

    day = f"{datetime.now(UTC):%Y-%m-%d}"
    assert (await limit_store.totals(day))[f"groq_requests|{MODEL}"] == (12, 100)


@pytest.mark.asyncio
async def test_a_providers_own_month_is_logged_once_a_day_and_warned_about_once(caplog, monkeypatch):
    async def report(used, day):
        await limits.report_daily(limits.SEARCHES_MONTH, used, 10_000, "2026-12-29/2027-01-29", NOON.replace(day=day))

    await report(7_900, 29)
    await report(8_000, 29)
    await report(8_100, 30)
    lines = _lines(caplog, "limit.usage")
    assert [(line.used, line.scope, line.period) for line in lines] == [
        (7_900, "account", "2026-12-29/2027-01-29"),
        (8_100, "account", "2026-12-29/2027-01-29"),
    ]
    [warning] = _lines(caplog, "limit.warning")
    assert (warning.used, warning.cap) == (8_000, 10_000)

    # No limit to compare with, and a store that is down.
    await limits.report_daily(limits.SEARCHES_MONTH, 5, 0, "p", NOON)
    monkeypatch.setattr(limits._store, "first", AsyncMock(side_effect=RuntimeError("down")))
    await limits.report_daily(limits.SEARCHES_MONTH, 9, 10, "p", NOON)
    assert _lines(caplog, "limit.usage")[-1].used == 9  # Said twice rather than not at all.
    assert len(_lines(caplog, "limit.usage_failed")) == 2
