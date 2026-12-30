"""Price the flight combinations a check did not reach, after it is saved.

Started by PriceCheckWorkflow, which does not wait: the sweep takes minutes,
and a new pick must be able to start its own check meanwhile.
"""

from __future__ import annotations

from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError, is_cancelled_exception

with workflow.unsafe.imports_passed_through():
    from worker.activities.fare_history import price_more_combinations_activity, sweep_should_wait_activity
    from worker.types import FareSweepInput

# Up to 60 searches, 4 at a time, most of them booking lookups (about 9 s, 35 s at worst).
MORE_COMBINATIONS_TIMEOUT = timedelta(minutes=20)
# One round, with its retries.
MORE_COMBINATIONS_HEARTBEAT = timedelta(minutes=5)

# The daily run's checks come first: how often, and how many times, a sweep looks whether they are done.
CHECKS_FIRST_WAIT = timedelta(minutes=5)
CHECKS_FIRST_TRIES = 12


def fare_sweep_workflow_id(ticket_id: str) -> str:
    """One sweep per ticket at a time."""
    return f"fare-sweep-{ticket_id}"


@workflow.defn
class FareSweepWorkflow:
    @workflow.run
    async def run(self, payload: FareSweepInput) -> None:
        # Patched: sweeps started before this went straight to their searches.
        if workflow.patched("checks-first-v1"):
            await self._wait_for_checks(payload)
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

    async def _wait_for_checks(self, payload: FareSweepInput) -> None:
        """Wait while the day's checks need the searches. After the last try the sweep's own limit decides."""
        for _ in range(CHECKS_FIRST_TRIES):
            try:
                wait = await workflow.execute_activity(
                    sweep_should_wait_activity,
                    payload,
                    start_to_close_timeout=timedelta(seconds=30),
                    retry_policy=RetryPolicy(maximum_attempts=3),
                )
            except ActivityError as exc:
                if is_cancelled_exception(exc):
                    raise
                return
            if not wait:
                return
            await workflow.sleep(CHECKS_FIRST_WAIT)
