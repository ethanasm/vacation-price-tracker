"""Check again, later in the day, the trips whose last check failed.

A trip is priced by one source, so when that source is down the daily refresh
saves no price. This runs a few hours later, twice a day.
"""

import asyncio
import logging
from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy

from worker.wf_logging import wf_logger

with workflow.unsafe.imports_passed_through():
    from worker.activities.trips import get_trips_to_retry

PRICE_CHECK_WORKFLOW_NAME = "PriceCheckWorkflow"
MAX_PARALLEL_RETRIES = 3
logger = logging.getLogger(__name__)


@workflow.defn
class RetryFailedChecksWorkflow:
    @workflow.run
    async def run(self) -> dict[str, int]:
        trip_ids = await workflow.execute_activity(
            get_trips_to_retry,
            start_to_close_timeout=timedelta(seconds=30),
            retry_policy=RetryPolicy(maximum_attempts=2),
        )
        failed = 0
        for start in range(0, len(trip_ids), MAX_PARALLEL_RETRIES):
            results = await asyncio.gather(
                *(self._check(trip_id) for trip_id in trip_ids[start : start + MAX_PARALLEL_RETRIES]),
                return_exceptions=True,
            )
            failed += sum(1 for result in results if isinstance(result, BaseException))
        if trip_ids:
            wf_logger(logger).info(
                "Checked trips again after a failed check",
                extra={"event": "workflow.retry_failed.summary", "trips_total": len(trip_ids), "trips_failed": failed},
            )
        return {"total": len(trip_ids), "failed": failed}

    async def _check(self, trip_id: str) -> None:
        await workflow.execute_child_workflow(
            PRICE_CHECK_WORKFLOW_NAME, trip_id, id=f"price-check-{trip_id}-{workflow.info().run_id}"
        )
