"""Tests for app.core.telemetry, against the real Langfuse package, and the client telemetry route."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import langfuse as langfuse_sdk
import pytest
from app.clients.groq import ChatChunk, GroqClient, Message
from app.core import spend, telemetry
from app.core.config import settings
from app.services import chat, mcp_router
from langfuse._client.resource_manager import LangfuseResourceManager
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter


@pytest.fixture
def exported(monkeypatch):
    """Turn tracing on with an exporter that keeps the spans here instead of sending them."""
    exporter = InMemorySpanExporter()
    client = langfuse_sdk.Langfuse(
        public_key="pk-lf-test",
        secret_key="sk-lf-test",
        environment="test",
        span_exporter=exporter,
        tracer_provider=TracerProvider(),
    )
    monkeypatch.setattr(telemetry, "langfuse", client)

    def spans() -> dict[str, dict]:
        client.flush()
        return {span.name: dict(span.attributes) for span in exporter.get_finished_spans()}

    yield spans
    # The SDK keeps one client per key, so the next test needs it gone.
    LangfuseResourceManager.reset()


async def test_a_chat_turn_reaches_langfuse(exported, ai_allowed):
    """The reply, the model call and its tokens are sent, all marked with the user and conversation."""

    @telemetry.observe(name="groq.chat", as_type="generation")
    async def model_call():
        telemetry.langfuse_context.update_current_observation(
            model="openai/gpt-oss-120b", input=[{"role": "user", "content": "hi"}], model_parameters={"n_tools": 0}
        )
        yield ChatChunk(content="Hel")
        yield ChatChunk(content="lo")
        GroqClient._record_generation_output(
            {
                "content": ["Hel", "lo"],
                "tool_calls": None,
                "usage": {"prompt_tokens": 7, "completion_tokens": 2, "total_tokens": 9},
            }
        )

    async def one_round(*_args):
        async for chunk in model_call():
            yield chunk, True
        yield None, False

    turn = telemetry.observe(name="chat.process_with_tools", output=chat._reply_text)(
        chat.process_chat_with_tools
    )
    with patch.object(chat, "_run_single_tool_round", one_round):
        chunks = [
            chunk
            async for chunk in turn(
                [Message(role="user", content="hi")],
                "user-1",
                AsyncMock(),
                client=MagicMock(),
                router=MagicMock(),
                conversation_id="conversation-1",
            )
        ]

    assert [chunk.content for chunk in chunks] == ["Hel", "lo"]
    spans = exported()
    root, generation = spans["chat.process_with_tools"], spans["groq.chat"]
    assert root["langfuse.observation.output"] == "Hello"
    assert "hi" in root["langfuse.observation.input"]
    assert generation["langfuse.observation.model.name"] == "openai/gpt-oss-120b"
    assert '"input": 7' in generation["langfuse.observation.usage_details"]
    for span in (root, generation):
        assert span["user.id"] == "user-1"
        assert span["session.id"] == "conversation-1"
        assert tuple(span["langfuse.trace.tags"]) == ("chat",)


async def test_a_tool_call_reaches_langfuse(exported):
    """An unknown tool is recorded with its arguments, and as a warning."""
    execute = telemetry.observe(name="mcp_router.execute", as_type="tool")(
        mcp_router.MCPRouter.execute
    )

    result = await execute(mcp_router.MCPRouter(), "no_such_tool", {"city": "Lisbon"}, "user-1")

    assert result.success is False
    span = exported()["mcp_router.execute"]
    assert span["langfuse.observation.type"] == "tool"
    assert "Lisbon" in span["langfuse.observation.input"]
    assert "no_such_tool" in span["langfuse.observation.output"]
    assert span["langfuse.observation.level"] == "WARNING"


async def test_the_users_mark_ends_with_the_trace(exported):
    """A later trace in the same task does not inherit the previous one's user."""

    @telemetry.observe(name="first")
    async def first():
        telemetry.langfuse_context.update_current_trace(user_id="user-1")

    @telemetry.observe(name="second")
    async def second():
        return None

    await first()
    await second()

    spans = exported()
    assert spans["first"]["user.id"] == "user-1"
    assert "user.id" not in spans["second"]


async def test_a_dropped_reply_is_cleaned_up_before_the_reader_moves_on(exported):
    """Cancelling the reader runs the generator's own cleanup, awaits included, in that same task."""
    events = []

    @telemetry.observe(name="dropped")
    async def reply():
        task = asyncio.current_task()
        try:
            yield "first"
            await asyncio.Event().wait()
        finally:
            await asyncio.sleep(0)
            events.append(("cleaned up", asyncio.current_task() is task))

    async def read():
        try:
            async for _ in reply():
                events.append("read")
        finally:
            events.append("reader ended")

    reader = asyncio.create_task(read())
    while not events:
        await asyncio.sleep(0)
    await asyncio.sleep(0)
    reader.cancel()
    with pytest.raises(asyncio.CancelledError):
        await reader

    assert events == ["read", ("cleaned up", True), "reader ended"]
    assert exported()["dropped"]["langfuse.observation.level"] == "WARNING"


async def test_the_reader_is_outside_the_trace(exported):
    """A trace started by whoever reads a traced generator is not filed under it."""

    @telemetry.observe(name="inner")
    async def numbers():
        telemetry.langfuse_context.update_current_trace(user_id="user-1")
        yield 1
        yield 2

    @telemetry.observe(name="reader")
    async def reader():
        return None

    async for _ in numbers():
        await reader()

    spans = exported()
    assert spans["inner"]["user.id"] == "user-1"
    assert "user.id" not in spans["reader"]


async def test_a_closed_reply_keeps_what_was_read(exported):
    """A reader that stops early still leaves one finished trace, with the part it read."""

    @telemetry.observe(name="closed", output=list)
    async def numbers():
        yield 1
        yield 2

    before = telemetry.otel_context.get_current()
    steps = numbers()
    assert await anext(steps) == 1
    await steps.aclose()

    assert telemetry.otel_context.get_current() is before
    span = exported()["closed"]
    assert span["langfuse.observation.output"] == "[1]"
    assert "langfuse.observation.level" not in span


async def test_a_failure_reaches_the_caller_and_the_trace(exported):
    @telemetry.observe(name="generator")
    async def numbers():
        yield 1
        raise ValueError("no more")

    @telemetry.observe(name="coroutine")
    async def number():
        raise ValueError("none")

    with pytest.raises(ValueError, match="no more"):
        _ = [n async for n in numbers()]
    with pytest.raises(ValueError, match="none"):
        await number()

    spans = exported()
    assert spans["generator"]["langfuse.observation.level"] == "ERROR"
    assert spans["coroutine"]["langfuse.observation.status_message"] == "none"


@pytest.mark.parametrize("broken", ["start", "record"])
async def test_a_tracing_failure_never_reaches_the_request(monkeypatch, caplog, broken):
    """The function runs and its results arrive even when Langfuse's package raises."""
    client = MagicMock()
    observation = MagicMock(**{"update.side_effect": TypeError("bad"), "end.side_effect": TypeError("bad")})
    if broken == "start":
        client.start_as_current_observation.side_effect = TypeError("bad")
    else:
        client.start_as_current_observation.return_value.__enter__.return_value = observation
        client.start_as_current_observation.return_value.__exit__.return_value = False
    client.update_current_span.side_effect = TypeError("bad")
    client.update_current_generation.side_effect = TypeError("bad")
    client.flush.side_effect = TypeError("bad")
    monkeypatch.setattr(telemetry, "langfuse", client)

    @telemetry.observe(name="numbers", output=list)
    async def numbers():
        telemetry.langfuse_context.update_current_observation(output="x")
        yield 1

    @telemetry.observe(name="number")
    async def number():
        telemetry.langfuse_context.update_current_observation(model="m")
        return 2

    assert [n async for n in numbers()] == [1]
    assert await number() == 2
    telemetry.flush()
    assert "langfuse.trace_failed" in {getattr(r, "event", None) for r in caplog.records}


async def test_a_title_and_a_submitted_form_name_the_user_and_conversation(exported):
    """Neither has a chat turn above it, and a user's records must be findable to delete them."""
    usage = SimpleNamespace(prompt_tokens=7, completion_tokens=2, total_tokens=9)

    async def one_chunk():
        delta = SimpleNamespace(content="Lisbon in May", tool_calls=None)
        yield SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason="stop")], usage=usage)

    groq = MagicMock()
    groq.chat.completions.create = AsyncMock(side_effect=lambda **_kwargs: one_chunk())
    client = GroqClient(api_key="test", model="openai/gpt-oss-120b")
    client._get_client = lambda: groq
    ask = telemetry.observe(name="groq.chat", as_type="generation")(GroqClient.chat)
    execute = telemetry.observe(name="mcp_router.execute", as_type="tool")(mcp_router.MCPRouter.execute)

    with spend.bill_to(spend.Subject(user_id="user-1")), telemetry.conversation_trace("conversation-1"):
        text = [chunk.content async for chunk in ask(client, [Message(role="user", content="hi")])]
        await execute(mcp_router.MCPRouter(), "no_such_tool", {}, "user-1")

    assert "Lisbon in May" in text
    spans = exported()
    for name in ("groq.chat", "mcp_router.execute"):
        assert spans[name]["user.id"] == "user-1"
        assert spans[name]["session.id"] == "conversation-1"


def test_without_keys_nothing_is_traced():
    def add(a, b):
        return a + b

    assert telemetry.langfuse is None
    assert telemetry.observe(name="add")(add) is add
    telemetry.langfuse_context.update_current_observation(output="x")
    telemetry.langfuse_context.update_current_trace(user_id="user-1")
    telemetry.flush()


def test_client_uses_the_configured_project(monkeypatch):
    monkeypatch.setattr(settings, "langfuse_public_key", "pk-lf-test")
    monkeypatch.setattr(settings, "langfuse_secret_key", "sk-lf-test")
    monkeypatch.setattr(settings, "langfuse_environment", "Production")
    with patch.object(langfuse_sdk, "Langfuse") as create:
        telemetry._create_client()
    assert create.call_args.kwargs == {
        "public_key": "pk-lf-test",
        "secret_key": "sk-lf-test",
        "base_url": settings.langfuse_host,
        "environment": "production",
    }


def test_flush_sends_queued_traces(monkeypatch):
    client = MagicMock()
    monkeypatch.setattr(telemetry, "langfuse", client)
    telemetry.flush()
    client.flush.assert_called_once_with()


class TestContextValueScrubbing:
    """Allowlisted context *values* are scrubbed, not just the keys.

    The allowlist bounds which fields exist; it says nothing about their
    contents, so a newline-bearing value used to reach the logger intact — the
    same CWE-117 vector `message` and `event` were already scrubbed for.
    """

    def test_control_characters_are_stripped_from_context_values(self, client, caplog):
        resp = client.post(
            "/v1/telemetry/client",
            json={
                "event": "checkout.failed",
                "message": "boom",
                "context": {"reason": "ok\r\n2026-01-01 ERROR forged-entry"},
            },
        )
        assert resp.status_code == 200
        record = next(r for r in caplog.records if getattr(r, "event", "") == "web.checkout.failed")
        assert "\n" not in record.reason
        assert "\r" not in record.reason
        assert "forged-entry" in record.reason  # scrubbed, not dropped

    def test_non_string_context_values_pass_through(self, client, caplog):
        resp = client.post(
            "/v1/telemetry/client",
            json={
                "event": "req.slow",
                "message": "slow",
                "context": {"http_status": 503, "elapsed_ms": 1234},
            },
        )
        assert resp.status_code == 200
        record = next(r for r in caplog.records if getattr(r, "event", "") == "web.req.slow")
        assert record.http_status == 503
        assert record.elapsed_ms == 1234
