"""Every five minutes: the hotel cancellation reminders that are due."""

from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy

with workflow.unsafe.imports_passed_through():
    from worker.activities.cancellation_reminders import send_cancellation_reminders_activity


@workflow.defn
class SendCancellationRemindersWorkflow:
    @workflow.run
    async def run(self) -> dict[str, int]:
        return await workflow.execute_activity(
            send_cancellation_reminders_activity,
            start_to_close_timeout=timedelta(minutes=20),
            heartbeat_timeout=timedelta(minutes=2),
            # The next run is the retry.
            retry_policy=RetryPolicy(maximum_attempts=1),
        )
