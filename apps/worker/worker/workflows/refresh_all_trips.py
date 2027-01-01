import asyncio
import logging
from datetime import timedelta
from typing import TypedDict

from temporalio import workflow

from worker.wf_logging import wf_logger

with workflow.unsafe.imports_passed_through():
    from worker.activities.trips import clear_refresh_lock, get_active_trips, release_refresh_lock

PRICE_CHECK_WORKFLOW_NAME = "PriceCheckWorkflow"
MAX_PARALLEL_PRICE_CHECKS = 5
logger = logging.getLogger(__name__)


class RefreshProgress(TypedDict):
    total: int
    completed: int
    failed: int
    in_progress: int


class RefreshResult(TypedDict):
    total: int
    successful: int
    failed: int
    priced: int  # saved a snapshot with a price
    empty: int  # saved a snapshot, but no source listed a price
    skipped: int  # the owner's daily call budget was used up


@workflow.defn
class RefreshAllTripsWorkflow:
    def __init__(self) -> None:
        self._total = 0
        self._successful = 0
        self._failed = 0
        self._priced = 0
        self._empty = 0
        self._skipped = 0
        self._in_progress = 0

    @workflow.query
    def refresh_progress(self) -> RefreshProgress:
        completed = self._successful + self._failed
        return {
            "total": self._total,
            "completed": completed,
            "failed": self._failed,
            "in_progress": self._in_progress,
        }

    @workflow.run
    async def run(self, user_id: str) -> RefreshResult:
        try:
            trip_ids = await workflow.execute_activity(
                get_active_trips,
                # The daily run starts this as a child; someone refreshing starts it alone, and gets every trip.
                args=[user_id, workflow.info().parent is not None],
                start_to_close_timeout=timedelta(seconds=30),
            )

            self._total = len(trip_ids)
            if not trip_ids:
                return {"total": 0, "successful": 0, "failed": 0, "priced": 0, "empty": 0, "skipped": 0}

            for start in range(0, len(trip_ids), MAX_PARALLEL_PRICE_CHECKS):
                batch = trip_ids[start : start + MAX_PARALLEL_PRICE_CHECKS]
                await asyncio.gather(*(self._run_child(trip_id) for trip_id in batch))

            wf_logger(logger).info(
                "Refresh-all complete for user_id=%s (%d/%d ok)",
                user_id,
                self._successful,
                self._total,
                extra={
                    "event": "workflow.refresh_all.summary",
                    "user_id": user_id,
                    "total": self._total,
                    "successful": self._successful,
                    "failed": self._failed,
                    "priced": self._priced,
                    "empty": self._empty,
                    "skipped": self._skipped,
                },
            )
            return {
                "total": self._total,
                "successful": self._successful,
                "failed": self._failed,
                "priced": self._priced,
                "empty": self._empty,
                "skipped": self._skipped,
            }
        finally:
            # Release the refresh lock when the run ends, if this run holds it.
            # Runs recorded before the patch replay the unconditional clear.
            if workflow.patched("refresh-lock-owner-v1"):
                await workflow.execute_activity(
                    release_refresh_lock,
                    args=[user_id, workflow.info().workflow_id],
                    start_to_close_timeout=timedelta(seconds=10),
                )
            else:
                await workflow.execute_activity(
                    clear_refresh_lock,
                    user_id,
                    start_to_close_timeout=timedelta(seconds=10),
                )

    async def _run_child(self, trip_id: str) -> None:
        self._in_progress += 1
        try:
            result = await workflow.execute_child_workflow(
                PRICE_CHECK_WORKFLOW_NAME,
                # The daily run starts this as a child. Alone, someone asked for it.
                args=[trip_id, workflow.info().parent is None],
                id=self._child_workflow_id(trip_id),
            )
            self._successful += 1
            if result.get("skipped"):
                self._skipped += 1
            elif result.get("snapshot_id"):
                # A check finished by a worker from before the flag counts as priced.
                if result.get("priced", True):
                    self._priced += 1
                else:
                    self._empty += 1
        except Exception as exc:
            # workflow.logger (not a module logger) so replays don't re-fire the
            # event — a retried workflow task was re-logging every prior child
            # failure, inflating this event's Axiom counts ~10x.
            wf_logger(logger).error(
                "Child workflow failed for trip_id=%s",
                trip_id,
                exc_info=exc,
                extra={"event": "workflow.refresh_all.failed", "trip_id": trip_id},
            )
            self._failed += 1
        finally:
            self._in_progress -= 1

    def _child_workflow_id(self, trip_id: str) -> str:
        return f"price-check-{trip_id}-{workflow.info().run_id}"
