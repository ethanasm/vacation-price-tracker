"""LegBoardWorkflow: list a multi-city leg's alternatives when the user opens it."""

from __future__ import annotations

from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy

with workflow.unsafe.imports_passed_through():
    from worker.activities.matrix_pricing import load_leg_board_activity
    from worker.queues import MATRIX_BOARD_DEADLINE, MATRIX_TASK_QUEUE
    from worker.types import LoadLegBoardInput

# One Matrix search (90 s client timeout) plus the reads and the write.
LOAD_LEG_BOARD_TIMEOUT = timedelta(seconds=100)


def leg_board_workflow_id(leg_id: str) -> str:
    """One board load per leg at a time."""
    return f"leg-board-{leg_id}"


@workflow.defn
class LegBoardWorkflow:
    @workflow.run
    async def run(self, payload: LoadLegBoardInput) -> None:
        await workflow.execute_activity(
            load_leg_board_activity,
            payload,
            task_queue=MATRIX_TASK_QUEUE,
            start_to_close_timeout=LOAD_LEG_BOARD_TIMEOUT,
            schedule_to_close_timeout=MATRIX_BOARD_DEADLINE,
            retry_policy=RetryPolicy(maximum_attempts=1),
        )
