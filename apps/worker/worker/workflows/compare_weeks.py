"""Compare the dates of a round trip once. Started by ``POST /v1/comparisons``."""

from __future__ import annotations

from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError

with workflow.unsafe.imports_passed_through():
    from worker.activities.compare_weeks import close_comparison_activity, compare_weeks_activity


@workflow.defn
class CompareWeeksWorkflow:
    @workflow.run
    async def run(self, comparison_id: str) -> None:
        try:
            await workflow.execute_activity(
                compare_weeks_activity,
                comparison_id,
                # A comparison stops itself after 150 seconds.
                start_to_close_timeout=timedelta(minutes=4),
                schedule_to_start_timeout=timedelta(minutes=5),
                heartbeat_timeout=timedelta(seconds=45),
                # Its searches are paid for, so one cut short is not started over.
                retry_policy=RetryPolicy(maximum_attempts=1),
            )
        except ActivityError:
            await workflow.execute_activity(
                close_comparison_activity,
                comparison_id,
                start_to_close_timeout=timedelta(seconds=30),
                schedule_to_close_timeout=timedelta(hours=1),
            )
