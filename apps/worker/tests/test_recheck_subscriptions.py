"""Asking RevenueCat again about subscriptions that are due."""

import uuid
from unittest.mock import AsyncMock

import pytest
from app.core.config import settings
from app.core.errors import BillingUnavailable
from temporalio.testing import ActivityEnvironment
from worker import schedule_bootstrap
from worker.activities import subscriptions
from worker.workflows import recheck_subscriptions


@pytest.mark.parametrize(("fails", "error"), [(0, None), (1, BillingUnavailable()), (1, KeyError("expires_date"))])
async def test_every_due_account_is_read_and_a_failure_stops_none(worker_db, monkeypatch, fails, error):
    monkeypatch.setattr(subscriptions, "AsyncSessionLocal", worker_db)
    due = [uuid.uuid4() for _ in range(3)]
    read = []

    async def refresh(_session, user_id):
        read.append(user_id)
        if len(read) <= fails:
            raise error

    monkeypatch.setattr(subscriptions.billing, "accounts_to_recheck", AsyncMock(return_value=due))
    monkeypatch.setattr(subscriptions.billing, "refresh", refresh)
    # What RevenueCat wasn't told is told again, and there too a failure stops none.
    waiting = [(uuid.uuid4(), "sub_1"), (uuid.uuid4(), "sub_2")]
    report = AsyncMock(side_effect=[error, None])
    monkeypatch.setattr(subscriptions.billing, "untold", AsyncMock(return_value=waiting))
    monkeypatch.setattr(subscriptions.billing, "report_again", report)
    result = await ActivityEnvironment().run(subscriptions.recheck_subscriptions_activity)
    assert (result, read) == ({"due": 3, "failed": fails}, due)
    assert [call.args[1:] for call in report.await_args_list] == waiting


async def test_nothing_is_due_while_billing_is_off(worker_db, monkeypatch):
    monkeypatch.setattr(subscriptions, "AsyncSessionLocal", worker_db)
    result = await ActivityEnvironment().run(subscriptions.recheck_subscriptions_activity)
    assert result == {"due": 0, "failed": 0}


async def test_the_workflow_runs_the_activity_once(monkeypatch):
    run = AsyncMock(return_value={"due": 0, "failed": 0})
    monkeypatch.setattr(recheck_subscriptions.workflow, "execute_activity", run)
    assert await recheck_subscriptions.RecheckSubscriptionsWorkflow().run() == {"due": 0, "failed": 0}
    assert run.await_args.args == (subscriptions.recheck_subscriptions_activity,)
    assert run.await_args.kwargs["retry_policy"].maximum_attempts == 1


async def test_the_schedule_is_made_only_once_people_can_pay(monkeypatch):
    client = AsyncMock()
    await schedule_bootstrap.ensure_recheck_schedule(client)
    client.create_schedule.assert_not_awaited()
    monkeypatch.setattr(settings, "billing_mode", "test")
    await schedule_bootstrap.ensure_recheck_schedule(client)
    schedule_id, schedule = client.create_schedule.await_args.args
    assert schedule_id == "recheck-subscriptions"
    assert schedule.action.workflow == "RecheckSubscriptionsWorkflow"
