"""Every half hour: the subscriptions whose end just passed, and the ones not read for most of a day."""

from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy

with workflow.unsafe.imports_passed_through():
    from worker.activities.subscriptions import recheck_subscriptions_activity


@workflow.defn
class RecheckSubscriptionsWorkflow:
    @workflow.run
    async def run(self) -> dict[str, int]:
        return await workflow.execute_activity(
            recheck_subscriptions_activity,
            start_to_close_timeout=timedelta(minutes=20),
            heartbeat_timeout=timedelta(minutes=2),
            # The next run is the retry.
            retry_policy=RetryPolicy(maximum_attempts=1),
        )
