"""Every day: delete the Langfuse records of deleted accounts, and the ones past their keeping time."""

from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy

with workflow.unsafe.imports_passed_through():
    from worker.activities.chat_records import delete_chat_records_activity


@workflow.defn
class DeleteChatRecordsWorkflow:
    @workflow.run
    async def run(self) -> dict[str, int]:
        return await workflow.execute_activity(
            delete_chat_records_activity,
            start_to_close_timeout=timedelta(minutes=30),
            heartbeat_timeout=timedelta(minutes=5),
            retry_policy=RetryPolicy(initial_interval=timedelta(minutes=10), maximum_attempts=3),
        )
