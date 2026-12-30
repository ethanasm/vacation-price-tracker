"""Deleting Langfuse records: deleted accounts' traces, old traces, and nothing else."""

import json
import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import httpx
import pytest
from app.core.config import settings
from app.models.user import User
from langfuse.api.core import ApiError
from sqlalchemy import delete
from temporalio.testing import ActivityEnvironment
from worker import schedule_bootstrap
from worker.activities import chat_records
from worker.workflows import delete_chat_records

HERE, GONE = uuid.uuid4(), uuid.uuid4()


class FakeLangfuse:
    """Answers the two Langfuse calls over HTTP, so the real SDK builds and reads them."""

    def __init__(self, *pages: list[dict]) -> None:
        self.pages = pages
        self.listed: list[httpx.QueryParams] = []
        self.deleted: list[list[str]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.method == "DELETE":
            assert request.url.path == "/api/public/traces"
            self.deleted.append(json.loads(request.content)["traceIds"])
            return httpx.Response(200, json={"message": "Traces deleted"})
        assert request.url.path == "/api/public/v2/observations"
        self.listed.append(request.url.params)
        number = int(request.url.params.get("cursor", 0))
        more = {"cursor": str(number + 1)} if number + 1 < len(self.pages) else {}
        return httpx.Response(200, json={"data": self.pages[number], "meta": more})


def step(trace_id: str, user_id: uuid.UUID | str | None, days_old: float = 0) -> dict:
    return {
        "id": uuid.uuid4().hex,
        "traceId": trace_id,
        "startTime": (datetime.now(UTC) - timedelta(days=days_old)).isoformat(),
        "endTime": None,
        "projectId": "project",
        "parentObservationId": None,
        "type": "SPAN",
        "userId": user_id and str(user_id),
    }


@pytest.fixture
async def run(worker_db, monkeypatch):
    """Run the job against these pages of records, with one account (HERE) in the database."""
    monkeypatch.setattr(settings, "langfuse_public_key", "pk-lf-test")
    monkeypatch.setattr(settings, "langfuse_secret_key", "sk-lf-test")
    monkeypatch.setattr(settings, "langfuse_environment", "Production")
    monkeypatch.setattr(chat_records, "AsyncSessionLocal", worker_db)
    now = datetime.now(UTC)
    async with worker_db() as session:
        session.add(User(id=HERE, google_sub="here", email="here@example.com", created_at=now, updated_at=now))
        await session.commit()
    real_client = httpx.AsyncClient

    async def _run(handler):
        monkeypatch.setattr(
            chat_records.httpx, "AsyncClient", lambda **_: real_client(transport=httpx.MockTransport(handler))
        )
        return await ActivityEnvironment().run(chat_records.delete_chat_records_activity)

    return _run


async def test_only_deleted_accounts_and_old_records_go(run):
    langfuse = FakeLangfuse(
        [step("kept", HERE), step("gone", GONE), step("gone", GONE), step("not-an-id", "someone")],
        [],  # a page can be empty and still have a next one
        [step("old", HERE, days_old=22), step("old-and-gone", GONE, days_old=22), step("nearly-old", HERE, days_old=20)],
        [step("unnamed", None), step("old-unnamed", None, days_old=25)],
    )

    result = await run(langfuse)

    assert langfuse.deleted == [["gone", "not-an-id", "old", "old-and-gone", "old-unnamed"]]
    assert result == {"deleted_account": 3, "expired": 2}


async def test_it_reads_only_this_environment_within_the_plans_window(run):
    """Another environment's accounts are not in this database, so its traces must never be looked at."""
    langfuse = FakeLangfuse([step("kept", HERE)], [])

    await run(langfuse)

    assert langfuse.deleted == []
    assert len(langfuse.listed) == 2
    for params in langfuse.listed:
        assert params["environment"] == "production"
        assert params["fields"] == "basic"
        since = datetime.fromisoformat(params["fromStartTime"])
        assert timedelta(days=28) < datetime.now(UTC) - since < timedelta(days=30)
    assert chat_records.KEEP_DAYS < chat_records.LOOK_BACK_DAYS < 30


async def test_deletes_are_split_to_what_langfuse_accepts(run, monkeypatch):
    monkeypatch.setattr(chat_records, "_DELETE_BATCH", 2)
    langfuse = FakeLangfuse([step(name, GONE) for name in "abc"])
    await run(langfuse)
    assert langfuse.deleted == [["a", "b"], ["c"]]


async def test_an_empty_database_is_not_taken_for_everyone_leaving(run, worker_db, caplog):
    async with worker_db() as session:
        await session.execute(delete(User))
        await session.commit()
    langfuse = FakeLangfuse([step("someones", HERE), step("old", HERE, days_old=22)])

    result = await run(langfuse)

    assert langfuse.deleted == [["old"]]
    assert result == {"deleted_account": 0, "expired": 1}
    assert [record.event for record in caplog.records if record.levelname == "ERROR"] == ["langfuse.cleanup.no_accounts"]


async def test_a_refusal_fails_the_run_so_it_is_tried_again(run, caplog):
    with pytest.raises(ApiError):
        await run(lambda _request: httpx.Response(401, json={"message": "Invalid credentials"}))
    assert [record.event for record in caplog.records if record.levelname == "ERROR"] == ["langfuse.cleanup.failed"]


async def test_a_busy_langfuse_is_asked_again(run):
    langfuse = FakeLangfuse([step("gone", GONE)])
    refused = []

    def busy_once(request):
        if not refused:
            refused.append(request)
            return httpx.Response(429, headers={"Retry-After": "1"})
        return langfuse(request)

    assert await run(busy_once) == {"deleted_account": 1, "expired": 0}
    assert langfuse.deleted == [["gone"]]


async def test_nothing_happens_without_langfuse_keys(monkeypatch):
    monkeypatch.setattr(settings, "langfuse_public_key", "")
    result = await ActivityEnvironment().run(chat_records.delete_chat_records_activity)
    assert result == {"deleted_account": 0, "expired": 0}


async def test_the_workflow_retries_the_activity(monkeypatch):
    run = AsyncMock(return_value={"deleted_account": 1, "expired": 0})
    monkeypatch.setattr(delete_chat_records.workflow, "execute_activity", run)
    result = await delete_chat_records.DeleteChatRecordsWorkflow().run()
    assert result == {"deleted_account": 1, "expired": 0}
    assert run.await_args.args == (chat_records.delete_chat_records_activity,)
    assert run.await_args.kwargs["retry_policy"].maximum_attempts == 3


async def test_the_schedule_is_made_only_when_langfuse_is_on(monkeypatch):
    client = AsyncMock()
    monkeypatch.setattr(settings, "langfuse_public_key", "")
    await schedule_bootstrap.ensure_chat_records_schedule(client)
    client.create_schedule.assert_not_awaited()
    monkeypatch.setattr(settings, "langfuse_public_key", "pk-lf-test")
    monkeypatch.setattr(settings, "langfuse_secret_key", "sk-lf-test")
    await schedule_bootstrap.ensure_chat_records_schedule(client)
    schedule_id, schedule = client.create_schedule.await_args.args
    assert schedule_id == "delete-chat-records"
    assert schedule.action.workflow == "DeleteChatRecordsWorkflow"
