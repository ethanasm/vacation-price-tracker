"""Price the flight combinations a check did not reach, after it is saved.

Started by PriceCheckWorkflow, which does not wait: the sweep takes minutes,
and a new pick must be able to start its own check meanwhile.
"""

from __future__ import annotations

from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError

with workflow.unsafe.imports_passed_through():
    from worker.activities.fare_history import price_more_combinations_activity
    from worker.types import FareSweepInput

# Up to 60 searches, 4 at a time, most of them booking lookups (about 9 s, 35 s at worst).
MORE_COMBINATIONS_TIMEOUT = timedelta(minutes=20)
# One round, with its retries.
MORE_COMBINATIONS_HEARTBEAT = timedelta(minutes=5)


def fare_sweep_workflow_id(ticket_id: str) -> str:
    """One sweep per ticket at a time."""
    return f"fare-sweep-{ticket_id}"


@workflow.defn
class FareSweepWorkflow:
    @workflow.run
    async def run(self, payload: FareSweepInput) -> None:
        try:
            await workflow.execute_activity(
                price_more_combinations_activity,
                payload,
                start_to_close_timeout=MORE_COMBINATIONS_TIMEOUT,
                heartbeat_timeout=MORE_COMBINATIONS_HEARTBEAT,
                # Each search is paid: a sweep cut short is not started over.
                retry_policy=RetryPolicy(maximum_attempts=1),
            )
        except ActivityError:
            workflow.logger.warning("Fare sweep did not finish", extra={"ticket_id": payload["ticket_id"]})
