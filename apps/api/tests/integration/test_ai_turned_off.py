"""Turning AI off while a reply is being written stops it before anything more is sent."""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest
from app.clients.groq import ChatChunk as GroqChatChunk
from app.clients.groq import GroqClient, ToolCall, ToolCallFunction
from app.core.errors import AiPermissionNeeded
from app.models.user import User
from app.schemas.mcp import ToolResult
from app.services import chat
from app.services.mcp_router import MCPRouter


@pytest.mark.parametrize("off_during", ["tool", "answer"])
async def test_turning_ai_off_mid_reply_sends_nothing_more(test_session, monkeypatch, off_during):
    user = User(google_sub="ai-off", email="ai-off@example.com", ai_sharing_allowed=True)
    test_session.add(user)
    await test_session.flush()
    calls = 0

    async def turn_off():
        user.ai_sharing_allowed = False
        await test_session.flush()

    async def model(*_args, **_kwargs):
        nonlocal calls
        calls += 1
        if off_during == "tool":
            call = ToolCall(id="c1", type="function", function=ToolCallFunction(name="list_trips", arguments="{}"))
            yield GroqChatChunk(tool_calls=[call], finish_reason="tool_calls")
        else:
            yield GroqChatChunk(content="You have no trips.")
            await turn_off()
            yield GroqChatChunk(finish_reason="stop")

    async def run_tool(*_args, **_kwargs):
        await turn_off()
        return ToolResult(success=True, data={"trips": []})

    client = MagicMock(spec=GroqClient)
    client.chat = model
    router = MagicMock(spec=MCPRouter)
    router.execute_from_json = run_tool
    title = AsyncMock(return_value="My trips")
    monkeypatch.setattr(chat, "generate_title", title)

    service = chat.ChatService(groq_client_instance=client, mcp_router=router)
    chunks = [chunk async for chunk in service.send_message(user=user, message="List my trips", db=test_session)]

    assert calls == 1
    title.assert_not_awaited()
    errors = [(chunk.error, chunk.code) for chunk in chunks if chunk.error]
    assert errors == ([(AiPermissionNeeded.detail, "ai_permission_needed")] if off_during == "tool" else [])
