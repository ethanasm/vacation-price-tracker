"""Running a saved comparison of dates."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from app.core import spend
from app.models.user import User
from app.models.week_comparison import WeekComparison
from app.schemas.comparison import ComparisonCreate
from app.services.compare_weeks import Comparison, Week
from temporalio.exceptions import ActivityError, ApplicationError
from worker.activities import compare_weeks as cw
from worker.workflows import compare_weeks as flow

FIRST = (datetime.now(UTC) + timedelta(days=60)).date()


@pytest.fixture
async def saved(worker_db, monkeypatch):
    monkeypatch.setattr(cw, "AsyncSessionLocal", worker_db)
    async with worker_db() as session:
        user = User(email="u@example.com", google_sub="u", created_at=datetime.now(UTC), updated_at=datetime.now(UTC))
        session.add(user)
        await session.flush()
        wanted = ComparisonCreate(origin="SFO", destination="MUC", first_day=FIRST, last_day=FIRST, nights=7)
        row = WeekComparison(
            user_id=user.id, search_key="k", search=wanted.model_dump(mode="json"), created_at=datetime.now(UTC)
        )
        session.add(row)
        await session.commit()
        return str(row.id)


async def _row(db, comparison_id) -> WeekComparison:
    async with db() as session:
        return await session.get(WeekComparison, uuid.UUID(comparison_id))


async def test_it_is_billed_to_its_owner_and_every_step_is_kept(worker_db, saved, monkeypatch):
    seen = {}

    async def compare(search, make_source, *, on_change):
        seen["subject"] = spend.current_subject()
        found = Comparison(weeks=[Week(depart=FIRST, back=FIRST)], searches=3)
        await on_change(found)
        seen["step"] = (await _row(worker_db, saved)).result["searches"]
        found.weeks[0].status, found.done, found.searches = "verified", True, 5
        return found

    monkeypatch.setattr(cw, "compare", compare)
    await cw.compare_weeks_activity(saved)
    row = await _row(worker_db, saved)
    assert (row.status, row.counted, row.result["searches"], seen["step"]) == ("done", True, 5, 3)
    assert seen["subject"].user_id == str(row.user_id) and not seen["subject"].daily_check

    monkeypatch.setattr(cw, "compare", None)
    await cw.compare_weeks_activity(saved)  # Over: nothing is searched again.
    await cw.compare_weeks_activity(str(uuid.uuid4()))


async def test_one_cut_short_is_closed(worker_db, saved, monkeypatch):
    async def compare(*_args, **_kwargs):
        raise asyncio.CancelledError

    monkeypatch.setattr(cw, "compare", compare)
    with pytest.raises(asyncio.CancelledError):
        await cw.compare_weeks_activity(saved)
    assert (await _row(worker_db, saved)).status == "running"
    await cw.close_comparison_activity(saved)
    row = await _row(worker_db, saved)
    assert (row.status, row.counted, row.result["stopped"]) == ("done", False, "failed")


@pytest.mark.parametrize("lost", [False, True])
async def test_the_workflow_runs_it_once_and_closes_one_that_was_lost(monkeypatch, lost):
    called = []

    async def execute(activity, comparison_id, **options):
        called.append(activity)
        if activity is flow.compare_weeks_activity:
            assert options["retry_policy"].maximum_attempts == 1
            if lost:
                raise ActivityError(
                    "lost", scheduled_event_id=1, started_event_id=2, identity="w", activity_type="a", activity_id="1",
                    retry_state=None,
                ) from ApplicationError("gone")  # fmt: skip

    monkeypatch.setattr(flow.workflow, "execute_activity", execute)
    await flow.CompareWeeksWorkflow().run("id")
    assert called == [flow.compare_weeks_activity, *([flow.close_comparison_activity] if lost else [])]
