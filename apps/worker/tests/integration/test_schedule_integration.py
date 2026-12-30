"""Integration test: the daily-refresh schedule actually fires the right workflow.

Spins up Temporal's local dev server via `WorkflowEnvironment.start_local()`,
bootstraps the schedule, forces an immediate fire with `ScheduleHandle.trigger()`
(no need to wait 24h for cron), and asserts the configured workflow runs.

This is intentionally gated behind the `integration` marker so it's excluded from
the default test run. CI runs it in a dedicated step; locally you can invoke it
with `uv run pytest apps/worker/tests -m integration`.

The local dev server binary is downloaded by temporalio on first use, which
requires outbound network access to GitHub. In sandboxed environments without
network, this test is skipped via the marker rather than failing.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import timedelta

import pytest
from temporalio import activity
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker
from worker.schedule_bootstrap import (
    SCHEDULE_ID,
    WORKFLOW_NAME,
    ensure_daily_refresh_schedule,
)
from worker.workflows.health_check import RunHealthCheckWorkflow
from worker.workflows.scheduled_refresh import ScheduledRefreshAllUsersWorkflow
from worker.workflows.send_daily_digests import SendDailyDigestsWorkflow

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

# Fixed test-scoped task queue so the stub worker doesn't collide with a real
# worker listening on settings.temporal_task_queue.
_TEST_TASK_QUEUE = "test-scheduled-refresh-" + uuid.uuid4().hex[:8]


@activity.defn(name="get_all_user_ids_with_active_trips")
async def _fake_get_all_user_ids() -> list[str]:
    """Stub activity — returns empty so no child workflows are started."""
    return []


@activity.defn(name="expire_past_trips")
async def _fake_expire_past_trips() -> int:
    """Stub activity — the scheduled workflow expires past trips before fan-out."""
    return 0


@activity.defn(name="get_pending_digest_user_ids")
async def _fake_get_pending_digest_user_ids() -> list[str]:
    """Stub activity — no pending notifications, so the digest is a no-op."""
    return []


@activity.defn(name="send_user_digest_activity")
async def _fake_send_user_digest(_user_id: str) -> dict:
    """Stub activity — not reached when there are no pending digests."""
    return {"sent": False, "count": 0}


@activity.defn(name="run_health_check_activity")
async def _fake_run_health_check(_refresh_summary: dict | None = None) -> dict:
    """Stub activity — registered so RunHealthCheckWorkflow stays sandbox-valid."""
    return {"status": "ok", "sent": 0, "skipped": True, "ok": 0, "warn": 0, "fail": 0, "unknown": 0}


# Substrings identifying transient network failures from the Temporal CLI
# download inside start_local(). Deterministic failures (port already bound,
# unsupported platform, bad config) don't match and re-raise immediately.
_TRANSIENT_START_ERRORS = (
    "error decoding response body",
    "error sending request",
    "operation timed out",
    "connection reset",
)


async def _start_local_env() -> WorkflowEnvironment:
    """Start the local Temporal dev server, retrying transient startup failures.

    `start_local()` downloads the Temporal CLI on first use; a flaky download
    surfaces as `RuntimeError: Failed starting Temporal dev server: error
    decoding response body` (took main red on 2026-07-07 while the same suite
    passed minutes earlier on the PR run).
    """
    attempts = 3
    for attempt in range(1, attempts + 1):
        try:
            return await WorkflowEnvironment.start_local()
        except RuntimeError as exc:
            if attempt == attempts or not any(marker in str(exc).lower() for marker in _TRANSIENT_START_ERRORS):
                raise
            logging.getLogger(__name__).warning(
                "Temporal dev server startup attempt %d/%d failed (%s); retrying",
                attempt,
                attempts,
                exc,
            )
            await asyncio.sleep(2**attempt)
    raise AssertionError("unreachable")


async def _wait_for_recent_actions(handle, timeout_seconds: float = 20.0):
    """Poll the schedule until it records a triggered action, or time out."""
    deadline = asyncio.get_event_loop().time() + timeout_seconds
    while asyncio.get_event_loop().time() < deadline:
        desc = await handle.describe()
        if desc.info.recent_actions:
            return desc
        await asyncio.sleep(0.25)
    return await handle.describe()


async def test_ensure_daily_refresh_schedule_creates_correct_spec(monkeypatch):
    """Bootstrap creates a schedule whose cron + action match the config."""
    # Override the task queue so the schedule targets our stub worker.
    monkeypatch.setattr(
        "worker.schedule_bootstrap.settings.temporal_task_queue",
        _TEST_TASK_QUEUE,
    )

    async with await _start_local_env() as env:
        await ensure_daily_refresh_schedule(env.client)

        handle = env.client.get_schedule_handle(SCHEDULE_ID)
        desc = await handle.describe()

        assert desc.schedule.action.workflow == WORKFLOW_NAME
        assert desc.schedule.action.task_queue == _TEST_TASK_QUEUE
        # Temporal normalizes cron_expressions → ScheduleCalendarSpec on the
        # server side, so describe() always returns calendars=[] + cron_expressions=[].
        # Assert the calendar spec is present and fires at 5 AM Pacific.
        assert desc.schedule.spec.calendars, "expected at least one calendar spec"
        hour_ranges = desc.schedule.spec.calendars[0].hour
        assert any(r.start == 5 for r in hour_ranges), (
            f"expected schedule to fire at hour 5, got hour ranges: {hour_ranges}"
        )
        assert desc.schedule.spec.time_zone_name == "America/Los_Angeles"
        # Overlap policy SKIP prevents stacking slow runs.
        from temporalio.client import ScheduleOverlapPolicy

        assert desc.schedule.policy.overlap == ScheduleOverlapPolicy.SKIP


async def test_schedule_trigger_runs_configured_workflow(monkeypatch):
    """Triggering the schedule actually starts ScheduledRefreshAllUsersWorkflow
    on the configured task queue, and it runs to completion."""
    monkeypatch.setattr(
        "worker.schedule_bootstrap.settings.temporal_task_queue",
        _TEST_TASK_QUEUE,
    )

    async with await _start_local_env() as env:
        # Register the real workflow + a stub activity so we don't need a DB.
        async with Worker(
            env.client,
            task_queue=_TEST_TASK_QUEUE,
            workflows=[
                ScheduledRefreshAllUsersWorkflow,
                SendDailyDigestsWorkflow,
                RunHealthCheckWorkflow,
            ],
            activities=[
                _fake_get_all_user_ids,
                _fake_expire_past_trips,
                _fake_get_pending_digest_user_ids,
                _fake_send_user_digest,
                _fake_run_health_check,
            ],
        ):
            await ensure_daily_refresh_schedule(env.client)

            handle = env.client.get_schedule_handle(SCHEDULE_ID)
            await handle.trigger()

            desc = await _wait_for_recent_actions(handle, timeout_seconds=20.0)
            assert desc.info.recent_actions, "schedule did not fire within 20s"

            # The triggered action references a specific workflow execution —
            # grab its handle and wait for completion.
            action = desc.info.recent_actions[-1]
            wf_handle = env.client.get_workflow_handle(
                action.action.workflow_id,
                run_id=action.action.first_execution_run_id,
            )
            result = await wf_handle.result(rpc_timeout=timedelta(seconds=30))
            assert result == {
                "users_total": 0,
                "users_successful": 0,
                "users_failed": 0,
                "trips_total": 0,
                "trips_priced": 0,
                "trips_empty": 0,
                "trips_failed": 0,
                "trips_skipped": 0,
            }
