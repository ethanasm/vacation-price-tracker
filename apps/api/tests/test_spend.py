"""The per-user daily meter (`app.core.spend`).

The rule under test: one user costs at most ``USER_DAILY_USD_CAP`` per UTC day,
summed across every paid API, and no budget is a pool other users draw from.

The proofs here run the real `GroqClient` (the only place Groq is called) over
a fake transport that bills like Groq does: it counts what it was sent and
reports token usage, and the test prices that usage with the real price table.
The meter runs on the library's in-memory backend, so reservations, caps and
settlements do their real arithmetic.
"""

from __future__ import annotations

import asyncio
import json
import re
from contextvars import ContextVar
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import anyio
import pytest
from app.clients.groq import GroqClient, Message, Tool
from app.core import limits, spend
from app.core.config import Settings, settings
from app.core.errors import DailyLimitReached, GlobalBudgetExceeded, MeterUnavailable
from app.services import chat as chat_service
from app.services import insights_summary

MODEL = "openai/gpt-oss-120b"
ALICE = spend.Subject(user_id="alice")
BOB = spend.Subject(user_id="bob")
OWNER = spend.Subject(user_id="the-owner", exempt=True)


def _micros(dollars: float) -> int:
    return round(dollars * 1_000_000)


class BillingGroq:
    """An `AsyncGroq` stand-in that keeps the bill Groq would send.

    ``prompt_tokens`` and ``completion_tokens`` decide the usage it reports for
    each call: fixed numbers, or callables of the request. ``billed_micros`` is
    that usage priced with the real table, per call, rounded up.
    """

    def __init__(self, *, prompt_tokens=1200, completion_tokens=300, hold: asyncio.Event | None = None) -> None:
        self._prompt_tokens = prompt_tokens
        self._completion_tokens = completion_tokens
        self._hold = hold
        self.requests: list[dict] = []
        self.billed_micros = 0
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _usage(self, kwargs: dict) -> SimpleNamespace:
        prompt = self._prompt_tokens(kwargs) if callable(self._prompt_tokens) else self._prompt_tokens
        completion = (
            self._completion_tokens(kwargs) if callable(self._completion_tokens) else self._completion_tokens
        )
        self.billed_micros += spend.model_cost_micros(MODEL, input_tokens=prompt, output_tokens=completion)
        return SimpleNamespace(
            prompt_tokens=prompt, completion_tokens=completion, total_tokens=prompt + completion
        )

    async def _create(self, **kwargs):
        self.requests.append(kwargs)
        if self._hold is not None:
            await self._hold.wait()
        usage = self._usage(kwargs)
        if not kwargs.get("stream"):
            message = SimpleNamespace(content="Prices are steady.", tool_calls=None)
            return SimpleNamespace(
                choices=[SimpleNamespace(message=message, finish_reason="stop")], usage=usage
            )

        async def stream():
            delta = SimpleNamespace(content="Here you go.", tool_calls=None)
            yield SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason="stop")], usage=None)
            yield SimpleNamespace(choices=[], usage=usage)

        return stream()


def _client(transport: BillingGroq) -> GroqClient:
    client = GroqClient(api_key="test-key", model=MODEL)
    client._get_client = lambda: transport  # type: ignore[method-assign]
    return client


async def _chat_turn(client: GroqClient, text: str = "Any cheaper flights to Maui this week?") -> None:
    """One assistant model call, through the chat service's own streaming function."""
    messages = [Message(role="system", content="You track trip prices."), Message(role="user", content=text)]
    tools = [Tool(function={"name": "list_trips", "parameters": {"type": "object"}})]
    async for _ in chat_service._stream_llm_response(client, messages, tools):
        pass


async def _insights_call(client: GroqClient, monkeypatch) -> None:
    """One home-page summary model call, through the insights service's own function."""
    monkeypatch.setattr(insights_summary, "groq_client", client)
    await insights_summary._complete([Message(role="user", content=json.dumps({"today": "2027-01-05"}))])


async def _spend_until_refused(client: GroqClient, monkeypatch, *, limit: int = 2000) -> dict[str, int]:
    """Alternate chat and insights calls until both have been refused; count the ones that ran."""
    ran = {"chat": 0, "insights": 0}
    refused: set[str] = set()
    for turn in range(limit):
        path = "chat" if turn % 2 == 0 else "insights"
        try:
            if path == "chat":
                await _chat_turn(client)
            else:
                await _insights_call(client, monkeypatch)
        except DailyLimitReached:
            refused.add(path)
            if refused == {"chat", "insights"}:
                return ran
        else:
            ran[path] += 1
    raise AssertionError("the cap never refused a call")


# --- The cap -----------------------------------------------------------------


async def test_a_user_cannot_spend_past_the_daily_cap_through_chat_plus_insights(monkeypatch):
    """Chat and the insights summary draw on one per-user total, and it stops at the cap."""
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.02)
    cap = _micros(0.02)
    transport = BillingGroq()
    client = _client(transport)

    with spend.bill_to(ALICE):
        ran = await _spend_until_refused(client, monkeypatch)
        sent_before = len(transport.requests)
        # Still refused afterwards, on both paths, and nothing reaches Groq.
        with pytest.raises(DailyLimitReached):
            await _chat_turn(client)
        with pytest.raises(DailyLimitReached):
            await _insights_call(client, monkeypatch)

    assert ran["chat"] > 0 and ran["insights"] > 0
    assert len(transport.requests) == sent_before == ran["chat"] + ran["insights"]
    assert transport.billed_micros <= cap
    metered = await spend.paid_spend_today(ALICE)
    assert transport.billed_micros <= metered <= cap


async def test_the_cap_holds_when_every_call_bills_its_worst_case(monkeypatch):
    """Groq bills the most a request can cost: every byte a token, output at ``max_tokens``."""
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.05)
    cap = _micros(0.05)

    def every_byte_a_token(kwargs):
        return GroqClient._request_bytes(kwargs) + spend.TEMPLATE_TOKEN_ALLOWANCE

    transport = BillingGroq(prompt_tokens=every_byte_a_token, completion_tokens=lambda kw: kw["max_tokens"])
    client = _client(transport)

    with spend.bill_to(ALICE):
        ran = await _spend_until_refused(client, monkeypatch)

    assert ran["chat"] > 0 and ran["insights"] > 0
    assert transport.billed_micros <= cap
    assert transport.billed_micros == await spend.paid_spend_today(ALICE)


async def test_concurrent_calls_cannot_jointly_pass_the_cap(monkeypatch):
    """Fifty calls start at once; only as many as fit under the cap reach Groq."""
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.03)
    cap = _micros(0.03)
    release = asyncio.Event()
    transport = BillingGroq(
        prompt_tokens=lambda kw: GroqClient._request_bytes(kw) + spend.TEMPLATE_TOKEN_ALLOWANCE,
        completion_tokens=lambda kw: kw["max_tokens"],
        hold=release,
    )
    client = _client(transport)

    async def one_call() -> str:
        try:
            with spend.bill_to(ALICE):
                await _chat_turn(client)
        except DailyLimitReached:
            return "refused"
        return "ran"

    tasks = [asyncio.create_task(one_call()) for _ in range(50)]
    await asyncio.sleep(0)
    for _ in range(20):
        await asyncio.sleep(0)
    in_flight = len(transport.requests)
    release.set()
    outcomes = await asyncio.gather(*tasks)

    assert 0 < in_flight < 50
    assert outcomes.count("ran") == in_flight
    assert transport.billed_micros <= cap
    assert await spend.paid_spend_today(ALICE) <= cap


async def test_one_users_spending_does_not_touch_another_users_budget(monkeypatch):
    """No shared pool: Alice at her cap leaves Bob's day untouched."""
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.02)
    transport = BillingGroq()
    client = _client(transport)

    with spend.bill_to(ALICE):
        await _spend_until_refused(client, monkeypatch)
    with spend.bill_to(BOB):
        await _chat_turn(client)
        await _insights_call(client, monkeypatch)

    assert await spend.paid_spend_today(BOB) > 0
    assert await spend.paid_spend_today(BOB) < await spend.paid_spend_today(ALICE)


async def test_the_meter_keys_are_per_user_per_utc_day(spend_backend):
    """The Redis keys the caps live under. A change here resets live counters on deploy."""
    with spend.bill_to(ALICE):
        reservation = await spend.reserve_paid("groq", 1234)
    await spend.settle_paid(reservation, 1000)

    day = re.compile(r"^mcpbg:(user_usd:user=alice|paid_usd:global|groq_usd:global):\d{8}$")
    keys = sorted(spend_backend._entries)
    assert len(keys) == 3 and all(day.match(key) for key in keys)
    assert await spend.paid_spend_today(ALICE) == 1000
    assert await spend.global_paid_spend_today() == 1000


# --- The exempt list ---------------------------------------------------------


def test_exempt_list_is_matched_case_insensitively(monkeypatch):
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", " Owner@Example.com , friend@example.com ")

    assert spend.subject_for("u1", "owner@example.com") == spend.Subject(user_id="u1", exempt=True)
    assert spend.subject_for("u2", "FRIEND@example.com").exempt is True
    assert spend.subject_for("u3", "stranger@example.com").exempt is False
    assert spend.subject_for("u4", None).exempt is False


def test_no_one_is_exempt_by_default():
    assert Settings.model_fields["cost_cap_exempt_emails"].default == ""
    assert spend.is_exempt_email("anyone@example.com") is False


async def test_an_exempt_user_is_not_stopped_by_the_per_user_cap(monkeypatch):
    """The owner keeps working well past the cap a normal user is stopped at."""
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.02)
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", "owner@example.com")
    cap = _micros(0.02)
    transport = BillingGroq()
    client = _client(transport)
    owner = spend.subject_for("the-owner", "owner@example.com")

    with spend.bill_to(ALICE):
        normal = await _spend_until_refused(client, monkeypatch)
    billed_to_alice = transport.billed_micros
    with spend.bill_to(owner):
        for _ in range(3 * (normal["chat"] + normal["insights"])):
            await _chat_turn(client)
        await spend.ensure_paid_budget(owner)

    owner_bill = transport.billed_micros - billed_to_alice
    assert owner_bill > 2 * cap
    # The owner has no per-user counter at all; their spend shows on the global total.
    assert await spend.paid_spend_today(owner) == 0
    assert await spend.global_paid_spend_today() >= owner_bill + billed_to_alice


async def test_an_exempt_user_is_still_stopped_by_the_global_backstop(monkeypatch):
    """Exemption lifts the per-user cap only: total exposure stays max_users x cap."""
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.01)
    monkeypatch.setattr(settings, "max_users", 2)
    transport = BillingGroq()
    client = _client(transport)

    with spend.bill_to(OWNER), pytest.raises(GlobalBudgetExceeded):
        for _ in range(2000):
            await _chat_turn(client)

    assert transport.billed_micros <= settings.global_daily_usd_budget_micros == _micros(0.02)
    sent = len(transport.requests)
    with spend.bill_to(OWNER), pytest.raises(GlobalBudgetExceeded):
        await _chat_turn(client)
    assert len(transport.requests) == sent


async def test_the_edge_gates_refuse_everyone_once_the_backstop_is_used_up(monkeypatch):
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.001)
    monkeypatch.setattr(settings, "max_users", 1)
    with spend.bill_to(OWNER):
        await spend.reserve_paid("groq", 1000)

    assert await spend.paid_backstop_tripped() is True
    for subject in (OWNER, ALICE):
        with pytest.raises(GlobalBudgetExceeded):
            await spend.ensure_paid_budget(subject)


async def test_exempt_users_skip_the_provider_call_budgets(monkeypatch):
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", 1)
    monkeypatch.setattr(settings, "google_daily_calls_per_user", 0)

    with spend.bill_to(OWNER):
        for _ in range(5):
            await spend.charge_provider_call("skiplagged")
            await spend.charge_provider_call("fast_flights")

    assert await spend.provider_calls_remaining(OWNER) is None
    await spend.ensure_provider_budget(OWNER)


# --- The backstops are derived, not pools ------------------------------------


def test_global_backstops_are_max_users_times_the_per_user_caps(monkeypatch):
    monkeypatch.setattr(settings, "max_users", 40)
    monkeypatch.setattr(settings, "user_daily_usd_cap", 2.0)
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", 600)

    assert settings.user_daily_usd_cap_micros == 2_000_000
    assert settings.global_daily_usd_budget_micros == 80_000_000
    assert settings.global_daily_provider_call_budget == 24_000


def test_the_default_limits_are_25_accounts_at_fifty_cents_and_the_old_pool_knobs_are_gone():
    fields = Settings.model_fields
    assert fields["max_users"].default == 25
    assert fields["user_daily_usd_cap"].default == pytest.approx(0.50)
    assert fields["groq_daily_usd_limit"].default == pytest.approx(0.50)
    assert "global_daily_groq_token_budget" not in fields
    assert "global_daily_skiplagged_call_budget" not in fields


def test_groq_list_prices_are_the_ones_read_on_the_stated_date():
    spec = spend.MODEL_PRICES["openai/gpt-oss-120b"]

    assert (spec.input_per_mtok, spec.output_per_mtok, spec.context_window) == (0.33, 0.71, 131_072)
    assert spend.PRICES_AS_OF == "2026-12-12"
    assert settings.groq_model in spend.MODEL_PRICES
    # 1M input + 1M output tokens cost $1.04.
    assert spend.model_cost_micros(MODEL, input_tokens=1_000_000, output_tokens=1_000_000) == 1_040_000


def test_cost_rounds_up_so_a_call_is_never_free():
    assert spend.model_cost_micros(MODEL, input_tokens=1, output_tokens=0) == 1


def test_an_unpriced_model_cannot_be_costed():
    with pytest.raises(spend.UnpricedCall):
        spend.model_cost_micros("mystery-model", input_tokens=1, output_tokens=1)
    with pytest.raises(spend.UnpricedCall):
        spend.model_worst_case_micros("mystery-model", request_bytes=10, max_tokens=10)


# --- Attribution -------------------------------------------------------------


async def test_a_metered_call_with_no_user_to_bill_is_refused(monkeypatch, caplog):
    monkeypatch.setattr(spend, "_subject", ContextVar("unbound", default=None))

    with caplog.at_level("ERROR", logger="app.core.spend"):
        with pytest.raises(spend.UnattributedSpend):
            await spend.reserve_paid("groq", 10)
        with pytest.raises(spend.UnattributedSpend):
            await spend.charge_provider_call("kiwi")

    events = [getattr(r, "event", None) for r in caplog.records]
    assert events == ["spend.unattributed", "spend.unattributed"]
    assert await spend.global_paid_spend_today() == 0


async def test_bill_to_nests_and_restores(monkeypatch):
    monkeypatch.setattr(spend, "_subject", ContextVar("unbound", default=None))

    assert spend.current_subject() is None
    with spend.bill_to(ALICE):
        assert spend.current_subject() == ALICE
        with spend.bill_to(BOB):
            assert spend.current_subject() == BOB
        assert spend.current_subject() == ALICE
    assert spend.current_subject() is None


async def test_bill_to_tolerates_exiting_in_another_context(monkeypatch):
    """A dropped stream closes its generator from a different task; that must not raise."""
    monkeypatch.setattr(spend, "_subject", ContextVar("unbound", default=None))
    scope = spend.bill_to(ALICE)
    scope.__enter__()

    await asyncio.create_task(asyncio.sleep(0, result=scope.__exit__(None, None, None)))
    other_task_exit = asyncio.get_running_loop().create_task(_exit_elsewhere(spend.bill_to(BOB)))
    await other_task_exit


async def _exit_elsewhere(scope) -> None:
    import contextvars

    entered = contextvars.copy_context().run(scope.__enter__)
    assert entered == BOB
    scope.__exit__(None, None, None)


# --- Reserve, settle, release ------------------------------------------------


async def test_a_reservation_that_does_not_fit_is_refused_and_leaves_nothing(monkeypatch, caplog):
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.001)

    with spend.bill_to(ALICE):
        held = await spend.reserve_paid("groq", 800)
        with caplog.at_level("INFO", logger="app.core.spend"):
            for _ in range(2):
                with pytest.raises(DailyLimitReached) as refused:
                    await spend.reserve_paid("groq", 300)

    assert refused.value.extra == {"limit": "assistant"}
    assert refused.value.status_code == 429 and refused.value.retry_after > 0
    assert await spend.paid_spend_today(ALICE) == 800
    assert await spend.global_paid_spend_today() == 800
    # Refused twice, logged once: the owner's alert fires once per user per day.
    [record] = [r for r in caplog.records if getattr(r, "event", None) == "cost.cap.reached"]
    assert (record.user_id, record.cap_micros, record.levelname) == ("alice", 1000, "WARNING")
    await spend.release_paid(held)
    assert await spend.paid_spend_today(ALICE) == 0


async def test_settling_above_the_estimate_still_records_the_real_cost():
    """An estimate that turns out low is not hidden: the overrun is charged."""
    with spend.bill_to(ALICE):
        held = await spend.reserve_paid("groq", 100)
    await spend.settle_paid(held, 250)

    assert await spend.paid_spend_today(ALICE) == 250
    assert await spend.global_paid_spend_today() == 250


async def test_a_backstop_refusal_gives_the_users_reservation_back(monkeypatch):
    monkeypatch.setattr(settings, "max_users", 1)
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.001)
    with spend.bill_to(BOB):
        await spend.reserve_paid("groq", 900)

    with spend.bill_to(ALICE), pytest.raises(GlobalBudgetExceeded):
        await spend.reserve_paid("groq", 200)

    assert await spend.paid_spend_today(ALICE) == 0
    assert await spend.global_paid_spend_today() == 900


async def test_settle_never_raises_when_the_store_fails(monkeypatch, caplog):
    """The call already happened: a failed settlement must not fail the request.

    A refund that cannot be written leaves the ceiling charged (over-counts).
    An overrun that cannot be written is logged as `spend.settle_failed`.
    """
    with spend.bill_to(ALICE):
        cheaper = await spend.reserve_paid("groq", 500)
        dearer = await spend.reserve_paid("groq", 500)
    monkeypatch.setattr(spend, "_backend", _DownBackend())

    with caplog.at_level("WARNING", logger="app.core.spend"):
        await spend.settle_paid(cheaper, 100)
        await spend.settle_paid(dearer, 900)

    failed = [r for r in caplog.records if getattr(r, "event", None) == "spend.settle_failed"]
    assert {r.limit for r in failed} == {"user_usd", "paid_usd", "groq_usd"}


# --- Fail closed -------------------------------------------------------------


class _DownBackend:
    """Every operation fails as if Redis were unreachable."""

    def __getattr__(self, _name):
        async def down(*_args, **_kwargs):
            raise ConnectionError("redis is down")

        return down


async def test_everything_metered_is_refused_when_the_store_is_down(monkeypatch):
    """No meter, no spend: paid calls, provider calls and the up-front gates all refuse."""
    monkeypatch.setattr(spend, "_backend", _DownBackend())
    transport = BillingGroq()
    client = _client(transport)

    with spend.bill_to(ALICE):
        with pytest.raises(MeterUnavailable):
            await _chat_turn(client)
        with pytest.raises(MeterUnavailable):
            await spend.charge_provider_call("skiplagged")
        with pytest.raises(MeterUnavailable):
            await spend.ensure_paid_budget(ALICE)
        with pytest.raises(MeterUnavailable):
            await spend.ensure_provider_budget(ALICE)
        with pytest.raises(MeterUnavailable):
            await spend.paid_spend_today(ALICE)
    with pytest.raises(MeterUnavailable):
        await spend.paid_backstop_tripped()
    with pytest.raises(MeterUnavailable):
        await spend.groq_limit_error()
    with pytest.raises(MeterUnavailable):
        await spend.global_paid_spend_today()
    # The owner is not exempt from the meter being down: the backstop cannot be checked.
    with spend.bill_to(OWNER), pytest.raises(MeterUnavailable):
        await _chat_turn(client)

    assert transport.requests == []


def test_meter_unavailable_is_a_503_problem():
    error = MeterUnavailable()

    assert error.status_code == 503
    assert error.to_problem_detail("/v1/chat/messages")["type"].endswith("/problems/meter-unavailable")


def test_every_limit_fails_closed():
    from mcp_budget_governor import FailMode

    limits = [
        spend._user_usd_limit(),
        spend._global_usd_limit(),
        spend._user_calls_limit(),
        spend._user_google_limit(),
    ]

    assert [limit.fail_mode for limit in limits] == [FailMode.CLOSED] * 4


# --- Up-front gates ----------------------------------------------------------


async def test_ensure_paid_budget_refuses_only_the_user_who_is_at_the_cap(monkeypatch):
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.001)
    with spend.bill_to(ALICE):
        await spend.reserve_paid("groq", 1000)

    with pytest.raises(DailyLimitReached) as refused:
        await spend.ensure_paid_budget(ALICE)
    await spend.ensure_paid_budget(BOB)
    await spend.ensure_paid_budget(OWNER)

    assert refused.value.extra == {"limit": "assistant"}
    assert await spend.paid_backstop_tripped() is False


# --- Free providers ----------------------------------------------------------


async def test_provider_calls_are_capped_per_user(monkeypatch, caplog):
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", 3)

    with spend.bill_to(ALICE):
        for provider in ("skiplagged", "kiwi", "skiplagged"):
            await spend.charge_provider_call(provider)
        with caplog.at_level("INFO", logger="app.core.spend"), pytest.raises(DailyLimitReached) as refused:
            await spend.charge_provider_call("kiwi")
    with spend.bill_to(BOB):
        await spend.charge_provider_call("skiplagged")

    assert refused.value.extra == {"limit": "price_checks"}
    assert refused.value.counter == "user_provider_calls"
    assert spend.is_google_share_error(refused.value) is False
    assert await spend.provider_calls_remaining(ALICE) == 0
    assert await spend.provider_calls_remaining(BOB) == 2
    [record] = [r for r in caplog.records if getattr(r, "event", None) == "spend.provider_cap_reached"]
    assert (record.user_id, record.provider, record.limit) == ("alice", "kiwi", "user_provider_calls")


async def test_google_calls_have_their_own_smaller_share(monkeypatch):
    """Google requests leave from the home IP, so they run out first and alone."""
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", 100)
    monkeypatch.setattr(settings, "google_daily_calls_per_user", 2)

    with spend.bill_to(ALICE):
        await spend.charge_provider_call("fast_flights")
        await spend.charge_provider_call("fast_flights")
        with pytest.raises(DailyLimitReached) as refused:
            await spend.charge_provider_call("fast_flights")
        # The other providers are unaffected by the Google share running out.
        await spend.charge_provider_call("skiplagged")
        await spend.charge_provider_call("kiwi")

    assert spend.is_google_share_error(refused.value) is True
    assert refused.value.counter == "user_google_calls"
    assert spend.is_google_share_error(GlobalBudgetExceeded("ceiling")) is False


async def test_ensure_provider_budget_needs_room_for_a_whole_check(monkeypatch):
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", spend.PRICE_CHECK_CALLS)

    await spend.ensure_provider_budget(ALICE)
    with spend.bill_to(ALICE):
        await spend.charge_provider_call("skiplagged")
    with pytest.raises(DailyLimitReached) as refused:
        await spend.ensure_provider_budget(ALICE)

    assert refused.value.extra == {"limit": "price_checks"}
    await spend.ensure_provider_budget(ALICE, calls=spend.PRICE_CHECK_CALLS - 1)


def test_one_price_check_is_thirty_provider_calls_and_a_day_allows_twenty():
    assert spend.PRICE_CHECK_CALLS == 30
    assert Settings.model_fields["provider_daily_calls_per_user"].default == 20 * spend.PRICE_CHECK_CALLS
    assert Settings.model_fields["google_daily_calls_per_user"].default < spend.PRICE_CHECK_CALLS * 2


def test_budget_stop_errors_cover_the_three_reasons_to_stop_spending():
    assert spend.BUDGET_STOP_ERRORS == (GlobalBudgetExceeded, DailyLimitReached, MeterUnavailable)


# --- The seam for the next paid API ------------------------------------------


async def test_a_flat_priced_api_charges_the_same_per_user_meter(monkeypatch):
    """How SearchAPI (or any per-request API) joins: one price, one `paid_call`."""
    monkeypatch.setitem(spend.FLAT_CALL_PRICES, "searchapi", 0.004)
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.01)
    calls = 0

    with spend.bill_to(ALICE):
        async with spend.paid_call("searchapi") as reservation:
            calls += 1
        assert reservation.amount == 4000
        # A call that fails is not charged.
        with pytest.raises(RuntimeError):
            async with spend.paid_call("searchapi"):
                raise RuntimeError("upstream 500")
        async with spend.paid_call("searchapi"):
            calls += 1
        # $0.008 spent of $0.01: a third $0.004 call does not fit.
        with pytest.raises(DailyLimitReached):
            async with spend.paid_call("searchapi"):
                calls += 1

    assert calls == 2
    assert await spend.paid_spend_today(ALICE) == 8000


async def test_groq_and_a_flat_priced_api_share_one_cap(monkeypatch):
    """The cap is per user across every paid API, not per API."""
    monkeypatch.setitem(spend.FLAT_CALL_PRICES, "searchapi", 0.004)
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.02)
    client = _client(BillingGroq())

    with spend.bill_to(ALICE):
        for _ in range(4):
            async with spend.paid_call("searchapi"):
                pass
        await _spend_until_refused(client, monkeypatch)
        with pytest.raises(DailyLimitReached):
            async with spend.paid_call("searchapi"):
                raise AssertionError("no room left for a paid call")

    assert await spend.paid_spend_today(ALICE) <= _micros(0.02)


async def test_a_paid_api_with_no_price_cannot_be_called(caplog):
    with caplog.at_level("ERROR", logger="app.core.spend"), pytest.raises(spend.UnpricedCall):
        async with spend.paid_call("somethingelse"):
            raise AssertionError("an unpriced API must not run")

    assert [getattr(r, "event", None) for r in caplog.records] == ["spend.unpriced"]


def test_no_paid_api_key_is_read_outside_the_meter():
    """Tripwire: a module that reads a paid API's key must also go through the meter."""
    repo = Path(__file__).resolve().parents[3]
    sources = [*repo.glob("apps/api/app/**/*.py"), *repo.glob("apps/worker/worker/**/*.py")]
    key_read = re.compile(r"settings\.(searchapi_key|groq_api_key)\b")
    metered = re.compile(r"spend\.(reserve_paid|paid_call)\(")

    readers = {path.relative_to(repo).as_posix() for path in sources if key_read.search(path.read_text())}
    unmetered = {name for name in readers if not metered.search((repo / name).read_text())}

    assert readers == {"apps/api/app/clients/groq.py", "apps/api/app/clients/searchapi.py"}
    assert unmetered == set()
    assert set(spend.FLAT_CALL_PRICES) == {"searchapi"}


# --- The ledger: who spent what, for the owner's reports ---------------------


async def test_the_ledger_follows_reserve_settle_and_release():
    """It ends at what each call really cost, per user."""
    with spend.bill_to(ALICE):
        kept = await spend.reserve_paid("groq", 900)
        assert (await spend.spend_report()).by_user == {"alice": 900}
        await spend.settle_paid(kept, 250)
        released = await spend.reserve_paid("groq", 400)
        await spend.release_paid(released)
    with spend.bill_to(BOB):
        await spend.settle_paid(await spend.reserve_paid("groq", 100), 130)

    report = await spend.spend_report()

    assert report.by_user == {"alice": 250, "bob": 130}
    assert report.total == 380
    assert report.top(1) == [("alice", 250)]
    # It matches the meter the cap is enforced on.
    assert await spend.paid_spend_today(ALICE) == 250


async def test_the_ledger_counts_exempt_users_too(monkeypatch):
    """The per-user meter skips the owner; the report still shows what the owner spent."""
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 10.0)
    owner = spend.Subject(user_id="owner", exempt=True)
    with spend.bill_to(owner):
        await spend.settle_paid(await spend.reserve_paid("groq", 5_000_000), 4_200_000)

    assert await spend.paid_spend_today(owner) == 0
    assert (await spend.spend_report()).by_user == {"owner": 4_200_000}


async def test_settling_twice_does_not_count_twice():
    with spend.bill_to(ALICE):
        held = await spend.reserve_paid("groq", 500)
        await spend.settle_paid(held, 200)
        await spend.settle_paid(held, 200)

    assert (await spend.spend_report()).by_user == {"alice": 200}


async def test_a_user_refused_at_the_request_gate_is_recorded_as_capped(monkeypatch, caplog):
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.001)
    with spend.bill_to(ALICE):
        await spend.reserve_paid("groq", 1000)

    with caplog.at_level("WARNING", logger="app.core.spend"):
        for _ in range(3):
            with pytest.raises(DailyLimitReached):
                await spend.ensure_paid_budget(ALICE)
        await spend.ensure_paid_budget(BOB)

    report = await spend.spend_report()
    assert report.capped == frozenset({"alice"})
    assert [r.user_id for r in caplog.records if getattr(r, "event", None) == "cost.cap.reached"] == ["alice"]


async def test_spend_days_are_kept_apart():
    yesterday = spend.utc_day(datetime(2026, 12, 11, 23, 59, tzinfo=UTC))
    await spend._ledger.add(yesterday, "alice", 700)
    await spend._ledger.mark_capped(yesterday, "alice")

    assert yesterday == "20261211"
    assert (await spend.spend_report()).by_user == {}
    report = await spend.spend_report(yesterday)
    assert (report.by_user, report.capped) == ({"alice": 700}, frozenset({"alice"}))


async def test_a_ledger_failure_never_fails_or_unmeters_a_call(monkeypatch, caplog):
    """The ledger reports. The governor limits, and still does when the ledger is down."""

    class Broken:
        async def set_cap(self, *_args):
            raise ConnectionError("redis down")

        async def mark_capped(self, *_args):
            raise ConnectionError("redis down")

    monkeypatch.setattr(spend, "_ledger", Broken())
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.001)

    with caplog.at_level("WARNING", logger="app.core.spend"), spend.bill_to(ALICE):
        await spend.settle_paid(await spend.reserve_paid("groq", 900), 900)
        with pytest.raises(DailyLimitReached):
            await spend.reserve_paid("groq", 200)

    assert await spend.paid_spend_today(ALICE) == 900
    events = [getattr(r, "event", None) for r in caplog.records]
    assert "spend.ledger_failed" in events
    # With no record of an earlier hit, the cap event is logged rather than lost.
    assert "cost.cap.reached" in events


async def test_the_redis_ledger_uses_day_keys_that_expire():
    """Yesterday's day has to outlive the next morning's summary, and then go away."""

    class Redis:
        def __init__(self):
            self.zsets, self.sets, self.ttl = {}, {}, {}

        async def zincrby(self, key, amount, member):
            self.zsets.setdefault(key, {})
            self.zsets[key][member] = self.zsets[key].get(member, 0) + amount

        async def expire(self, key, seconds):
            self.ttl[key] = seconds

        async def sadd(self, key, member):
            new = member not in self.sets.setdefault(key, set())
            self.sets[key].add(member)
            return int(new)

        async def zrange(self, key, start, stop, withscores=False):
            assert (start, stop, withscores) == (0, -1, True)
            return [(member.encode(), float(score)) for member, score in self.zsets.get(key, {}).items()]

        async def smembers(self, key):
            return {member.encode() for member in self.sets.get(key, set())}

    redis = Redis()
    ledger = spend.SpendLedger(redis)

    await ledger.add("20261212", "alice", 300)
    await ledger.add("20261212", "alice", -100)
    assert await ledger.mark_capped("20261212", "alice") is True
    assert await ledger.mark_capped("20261212", "alice") is False

    assert await ledger.by_user("20261212") == {"alice": 200}
    assert await ledger.capped("20261212") == frozenset({"alice"})
    assert await ledger.by_user("20261213") == {}
    assert redis.ttl == {"spend:ledger:20261212": 259200, "spend:capped:20261212": 259200}



# --- The app's daily Groq limit ----------------------------------------------


def _events(caplog) -> list[str | None]:
    return [getattr(record, "event", None) for record in caplog.records]


async def _groq_used() -> int:
    return int((await spend._governor(spend._groq_usd_limit()).status())[spend.GROQ_USD]["total"])


async def test_the_apps_groq_limit_adds_everyone_up_exempt_users_included(monkeypatch, caplog):
    """Many users, each far under their own cap, cannot together pass the app's limit."""
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 0.02)
    transport = BillingGroq()
    client = _client(transport)

    with pytest.raises(DailyLimitReached) as refused:
        for turn in range(2000):
            subject = OWNER if turn % 2 else spend.Subject(user_id=f"user-{turn}")
            with spend.bill_to(subject):
                await _chat_turn(client)

    assert 0 < transport.billed_micros <= _micros(0.02)
    assert await _groq_used() == transport.billed_micros
    assert refused.value.limit == "assistant"
    assert "paused for everyone" in str(refused.value.detail)
    assert 0 < refused.value.retry_after <= 86_400
    assert "budget.breaker_rejected" in _events(caplog)
    assert "cost.cap.reached" not in _events(caplog)  # nobody reached their own cap
    assert (await spend.spend_report()).capped == frozenset()


async def test_a_call_refused_by_the_groq_limit_holds_nothing(monkeypatch):
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 0.001)
    with spend.bill_to(BOB):
        await spend.settle_paid(await spend.reserve_paid("groq", 900), 900)
    with spend.bill_to(ALICE), pytest.raises(DailyLimitReached):
        await spend.reserve_paid("groq", 200)

    assert await spend.paid_spend_today(ALICE) == 0
    assert await spend.global_paid_spend_today() == 900
    assert await _groq_used() == 900


async def test_the_groq_limit_settles_to_the_real_cost_and_ignores_other_apis(monkeypatch):
    with spend.bill_to(ALICE):
        await spend.settle_paid(await spend.reserve_paid("groq", 900), 250)
        await spend.release_paid(await spend.reserve_paid("groq", 400))
        await spend.settle_paid(await spend.reserve_paid("searchapi", 700), 700)

    assert await _groq_used() == 250
    assert await spend.global_paid_spend_today() == 950


async def test_the_edge_gate_refuses_everyone_once_the_groq_limit_is_used_up(monkeypatch):
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 0.001)
    assert await spend.groq_limit_error() is None
    with spend.bill_to(BOB):
        await spend.settle_paid(await spend.reserve_paid("groq", 1000), 1000)

    assert isinstance(await spend.groq_limit_error(), DailyLimitReached)
    for subject in (OWNER, ALICE):
        with pytest.raises(DailyLimitReached, match="paused for everyone"):
            await spend.ensure_paid_budget(subject)


async def test_groq_limit_use_is_logged_and_warns_once_at_80_percent(monkeypatch, caplog):
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 0.001)
    with caplog.at_level("INFO", logger="app.core.limits"), spend.bill_to(ALICE):
        # A large hold that settles low is not use.
        await spend.settle_paid(await spend.reserve_paid("groq", 900), 100)
        assert "limit.warning" not in _events(caplog)
        await spend.settle_paid(await spend.reserve_paid("groq", 750), 750)
        await spend.settle_paid(await spend.reserve_paid("groq", 50), 50)

    [warning] = [r for r in caplog.records if getattr(r, "event", None) == "limit.warning"]
    assert (warning.limit, warning.window, warning.scope) == ("groq_spend_usd_day", "day", "app")
    assert (warning.cap, warning.pct) == (0.001, 85.0)


async def test_calls_still_running_are_neither_use_nor_a_pause(monkeypatch, caplog):
    """Ten overlapping calls hold most of the limit, then cost almost nothing."""
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 0.001)
    users = [spend.Subject(user_id=f"user-{n}") for n in range(12)]

    async def hold(user):
        with spend.bill_to(user):
            return await spend.reserve_paid("groq", 95)

    with caplog.at_level("INFO", logger="app.core.limits"):
        results = await asyncio.gather(*(hold(user) for user in users), return_exceptions=True)
        held = [r for r in results if isinstance(r, spend.PaidReservation)]
        refused = [r for r in results if not isinstance(r, spend.PaidReservation)]
        assert len(held) == 10  # 10 x 95 fits under 1000, together, across users
        assert all(isinstance(r, GlobalBudgetExceeded) and "busy" in str(r.detail) for r in refused)
        assert {r.retry_after for r in refused} == {60}
        for reservation in held:
            await spend.settle_paid(reservation, 2)

    assert await _groq_used() == 20
    assert "limit.warning" not in _events(caplog)
    day = datetime.now(UTC)
    assert await limits.used_on(limits.GROQ_SPEND_DAY, day) == (20, 1000)


async def test_a_call_with_no_known_cost_counts_its_worst_case_once():
    with spend.bill_to(ALICE):
        held = await spend.reserve_paid("groq", 700)
    await spend.keep_paid(held)
    await spend.keep_paid(held)

    assert await limits.used_today(limits.GROQ_SPEND_DAY) == 700


async def test_a_reply_without_usage_counts_its_worst_case(monkeypatch):
    transport = BillingGroq()
    monkeypatch.setattr(transport, "_usage", lambda _kwargs: None)
    with spend.bill_to(ALICE):
        await _chat_turn(_client(transport))

    assert await limits.used_today(limits.GROQ_SPEND_DAY) == await _groq_used() > 0


async def test_a_dropped_stream_still_counts_its_worst_case(monkeypatch):
    """The server cancels a dropped response through a task group, which cancels again at every await."""

    class SlowStore(limits.MemoryUsageStore):
        async def set_cap(self, *args):
            await anyio.sleep(0.01)
            await super().set_cap(*args)

        async def add(self, *args):
            await anyio.sleep(0.01)
            return await super().add(*args)

    monkeypatch.setattr(limits, "_store", SlowStore())
    transport = BillingGroq(hold=asyncio.Event())  # never answers
    client = _client(transport)

    async def stream():
        with spend.bill_to(ALICE):
            await _chat_turn(client)

    async with anyio.create_task_group() as group:
        group.start_soon(stream)
        while not transport.requests:
            await anyio.sleep(0.001)
        group.cancel_scope.cancel()

    assert await limits.used_today(limits.GROQ_SPEND_DAY) == await _groq_used() > 0


async def test_an_unreadable_use_count_reads_as_a_pause(monkeypatch, caplog):
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 0.001)

    class Broken:
        async def totals(self, _period):
            raise ConnectionError("redis down")

        async def set_cap(self, *_args):
            raise ConnectionError("redis down")

    monkeypatch.setattr(limits, "_store", Broken())
    with spend.bill_to(BOB):
        await spend.reserve_paid("groq", 1000)

    assert isinstance(await spend.groq_limit_error(), DailyLimitReached)
    assert "limit.usage_failed" in _events(caplog)


# --- SearchApi's daily allowance ---------------------------------------------


async def test_searchapi_searches_stop_at_the_days_allowance(monkeypatch):
    monkeypatch.setattr(settings, "searchapi_daily_searches", 100)
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.04)
    used = AsyncMock(return_value=0)
    monkeypatch.setattr(spend, "global_budget_used", used)

    # Four cents buys ten searches; an exempt account has only the app's own limit.
    assert await spend.searches_remaining(ALICE) == 10
    assert await spend.searches_remaining(OWNER) == 100
    await spend.ensure_search_budget(ALICE, 10)

    # The plan is shared, so once it is spent nobody can search.
    used.return_value = 100
    for subject in (ALICE, BOB, OWNER):
        with pytest.raises(DailyLimitReached):
            await spend.ensure_search_budget(subject, 1)

    used.side_effect = OSError("redis is down")
    with pytest.raises(MeterUnavailable):
        await spend.searches_remaining(ALICE)
