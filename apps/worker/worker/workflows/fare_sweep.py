"""Price the flight combinations a check did not reach, after it is saved.

Started by PriceCheckWorkflow, which does not wait: the Google sweep is paced
and takes minutes, and a new pick must be able to start its own check meanwhile.
"""

from __future__ import annotations

from datetime import timedelta

from temporalio import workflow
from temporalio.common import Priority, RetryPolicy
from temporalio.exceptions import ActivityError

with workflow.unsafe.imports_passed_through():
    from worker.activities.fare_history import (
        price_more_combinations_activity,
        price_more_returns_activity,
        price_open_ticket_activity,
    )
    from worker.queues import AHEAD_PRIORITY, MATRIX_TASK_QUEUE, MATRIX_TICKET_DEADLINE
    from worker.types import FareSweepInput

# Sweeps of several trips share one paced slot, so one can wait on the others.
MORE_RETURNS_TIMEOUT = timedelta(minutes=60)
MORE_RETURNS_HEARTBEAT = timedelta(seconds=60)
# Up to 60 searches, 4 at a time, most of them booking lookups (about 9 s, 35 s at worst).
MORE_COMBINATIONS_TIMEOUT = timedelta(minutes=20)
# One round, with its retries.
MORE_COMBINATIONS_HEARTBEAT = timedelta(minutes=5)
# One Matrix search (90 s client timeout) plus the reads and the write.
OPEN_TICKET_TIMEOUT = timedelta(seconds=100)


def fare_sweep_workflow_id(ticket_id: str) -> str:
    """One sweep per ticket at a time."""
    return f"fare-sweep-{ticket_id}"


@workflow.defn
class FareSweepWorkflow:
    @workflow.run
    async def run(self, payload: FareSweepInput) -> None:
        try:
            if payload["kind"] == "searchapi":
                await workflow.execute_activity(
                    price_more_combinations_activity,
                    payload,
                    start_to_close_timeout=MORE_COMBINATIONS_TIMEOUT,
                    heartbeat_timeout=MORE_COMBINATIONS_HEARTBEAT,
                    # Each search is paid: a sweep cut short is not started over.
                    retry_policy=RetryPolicy(maximum_attempts=1),
                )
            elif payload["kind"] == "round_trip":
                await workflow.execute_activity(
                    price_more_returns_activity,
                    payload,
                    start_to_close_timeout=MORE_RETURNS_TIMEOUT,
                    heartbeat_timeout=MORE_RETURNS_HEARTBEAT,
                    # A deploy restarts the worker mid-sweep; the retry picks up what is left.
                    retry_policy=RetryPolicy(maximum_attempts=3),
                )
            else:
                await workflow.execute_activity(
                    price_open_ticket_activity,
                    payload,
                    task_queue=MATRIX_TASK_QUEUE,
                    start_to_close_timeout=OPEN_TICKET_TIMEOUT,
                    schedule_to_close_timeout=MATRIX_TICKET_DEADLINE,
                    retry_policy=RetryPolicy(maximum_attempts=1),
                    priority=Priority(priority_key=AHEAD_PRIORITY),
                )
        except ActivityError:
            workflow.logger.warning("Fare sweep did not finish", extra={"ticket_id": payload["ticket_id"]})
