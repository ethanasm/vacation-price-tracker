"""What the chat loop does about cost: trimmed tool results and limit errors."""

from __future__ import annotations

import json
from unittest.mock import MagicMock

import pytest
from app.clients.groq import GroqClient, ToolCall, ToolCallFunction
from app.clients.groq import Message as GroqMessage
from app.core.config import settings
from app.core.errors import DailyLimitReached, MeterUnavailable
from app.schemas.chat import ChatChunkType
from app.schemas.mcp import ToolResult
from app.services.chat import _create_tool_result_message, process_chat_with_tools, trim_tool_result
from app.services.mcp_router import MCPRouter

pytestmark = pytest.mark.usefixtures("ai_allowed")


def _flights(count: int) -> dict:
    return {
        "flights": [
            {"id": f"SFO-HNL-{n}", "airline": "United", "price": 400 + n, "segments": ["UA1", "UA2"] * 4}
            for n in range(count)
        ],
        "total_results": count,
    }


def test_a_short_result_is_passed_through_unchanged():
    payload = {"trips": [{"name": "Maui", "price": 1200}]}

    assert trim_tool_result(payload, 6000) == json.dumps(payload)


def test_a_long_list_is_cut_to_its_head_with_a_count_of_what_was_dropped():
    """Results are sorted, so the head is what the model needs; the cut is stated."""
    text = trim_tool_result(_flights(75), 6000)
    trimmed = json.loads(text)

    assert len(text) <= 6000
    assert trimmed["total_results"] == 75
    kept = [item for item in trimmed["flights"] if isinstance(item, dict)]
    assert [flight["id"] for flight in kept] == [f"SFO-HNL-{n}" for n in range(len(kept))]
    assert trimmed["flights"][-1] == f"({75 - len(kept)} more omitted)"
    assert 1 <= len(kept) < 75


@pytest.mark.parametrize("max_chars", [80, 400, 2000, 6000])
def test_the_result_never_exceeds_the_limit(max_chars):
    payloads = [
        _flights(300),
        {"note": 'He said "hi" \\ and left. ' * 2000},
        {"deep": {"deeper": {"rows": [["x" * 50] * 40] * 40}}},
        ["plain", "list", "of", "strings"] * 500,
    ]

    for payload in payloads:
        text = trim_tool_result(payload, max_chars)
        assert len(text) <= max_chars
        json.loads(text)


def test_text_that_cannot_be_shortened_as_lists_is_cut_and_marked():
    trimmed = json.loads(trim_tool_result({"note": "x" * 50_000}, 1000))

    assert trimmed["truncated"] is True
    assert trimmed["partial"].startswith('{"note": "xxx')


def test_the_tool_message_sent_to_the_model_is_trimmed_to_the_configured_size(monkeypatch):
    monkeypatch.setattr(settings, "chat_tool_result_max_chars", 500)
    call = ToolCall(id="call-1", type="function", function=ToolCallFunction(name="search_flights", arguments="{}"))

    ok = _create_tool_result_message(call, ToolResult(success=True, data=_flights(75)))
    failed = _create_tool_result_message(call, ToolResult(success=False, error="provider is down"))

    assert (ok.role, ok.tool_call_id) == ("tool", "call-1")
    assert len(ok.content) <= 500
    assert json.loads(failed.content) == {"error": "provider is down"}


def test_ten_rounds_of_a_large_tool_result_stay_bounded():
    """Each round re-sends every earlier result: 10 searches cost 55 copies, each capped."""
    per_result = len(trim_tool_result(_flights(75), settings.chat_tool_result_max_chars))
    untrimmed = len(json.dumps(_flights(75)))

    assert per_result <= settings.chat_tool_result_max_chars == 6000
    assert untrimmed > 2 * per_result


async def _run_with_error(error: Exception) -> list:
    client = MagicMock(spec=GroqClient)

    async def chat(*_args, **_kwargs):
        if False:
            yield
        raise error

    client.chat = chat
    chunks = []
    async for chunk in process_chat_with_tools(
        messages=[GroqMessage(role="user", content="Hi")],
        user_id="user-123",
        db=None,
        client=client,
        router=MagicMock(spec=MCPRouter),
    ):
        chunks.append(chunk)
    return chunks


async def test_the_users_daily_limit_ends_the_stream_with_a_coded_error():
    """The code and reset time are what web and mobile turn into the limit state."""
    chunks = await _run_with_error(DailyLimitReached("assistant", 5400, "You've reached today's assistant limit."))

    [error] = [c for c in chunks if c.type == ChatChunkType.ERROR]
    assert error.code == "daily_limit_reached"
    assert error.retry_after == 5400
    assert error.error == "You've reached today's assistant limit."


async def test_a_meter_outage_ends_the_stream_with_a_plain_error(caplog):
    with caplog.at_level("WARNING", logger="app.services.chat"):
        chunks = await _run_with_error(MeterUnavailable())

    [error] = [c for c in chunks if c.type == ChatChunkType.ERROR]
    assert error.code is None
    assert "metering is unavailable" in error.error.lower()
    [record] = [r for r in caplog.records if getattr(r, "event", None) == "chat.spend_guard"]
    assert record.reason == "MeterUnavailable"
