"""List a multi-city leg's alternatives when the user opens it.

LegBoardWorkflow fills one partial leg: its one-way fares, then Matrix's one-ticket
totals. After a price check it also runs ahead of time for each leg left partial
(``ahead_of``), with the Matrix search alone, so opening the leg seldom waits.
LegOneWayWorkflow lists the one-way fares of a ticket's legs whose boards have
none yet, so every leg shows the flights sold separately beside the ones on one
ticket, and their separate-ticket totals can be counted.
"""

from __future__ import annotations

from datetime import timedelta

from temporalio import workflow
from temporalio.common import Priority, RetryPolicy
from temporalio.exceptions import ActivityError

with workflow.unsafe.imports_passed_through():
    from worker.activities.matrix_pricing import load_leg_board_activity, load_leg_board_one_way_activity
    from worker.queues import AHEAD_PRIORITY, MATRIX_BOARD_DEADLINE, MATRIX_TASK_QUEUE
    from worker.types import LoadLegBoardInput, LoadLegOneWayInput

# One Matrix search (90 s client timeout) plus the reads and the write.
LOAD_LEG_BOARD_TIMEOUT = timedelta(seconds=100)
# One one-way search with failover, as fetch_flights_activity allows.
LOAD_ONE_WAY_TIMEOUT = timedelta(seconds=60)
# Queueing included: past this the Matrix search goes ahead without it.
LOAD_ONE_WAY_DEADLINE = timedelta(seconds=90)


def leg_board_workflow_id(leg_id: str) -> str:
    """One board load per leg at a time."""
    return f"leg-board-{leg_id}"


def leg_board_ahead_workflow_id(leg_id: str, snapshot_id: str) -> str:
    """A load ahead of time, one per leg and snapshot.

    Not the opened leg's id, so opening the leg meanwhile still lists its
    one-way fares at once, and a second pick's load never meets the first's.
    """
    return f"leg-board-ahead-{leg_id}-{snapshot_id}"


@workflow.defn
class LegBoardWorkflow:
    @workflow.run
    async def run(self, payload: LoadLegBoardInput) -> None:
        # Patched: runs started before the one-way search replay the Matrix search alone.
        # A load ahead of time skips it too: opening the leg asks for those
        # (LegOneWayWorkflow, seconds), and Google's daily calls are few.
        ahead = bool(payload.get("ahead_of"))
        if not ahead and workflow.patched("leg-board-one-way-v1"):
            # The leg's one-way fares first (seconds, on this queue), so the
            # Matrix search (up to a minute, on its own queue) lands after them.
            try:
                await workflow.execute_activity(
                    load_leg_board_one_way_activity,
                    payload,
                    start_to_close_timeout=LOAD_ONE_WAY_TIMEOUT,
                    schedule_to_close_timeout=LOAD_ONE_WAY_DEADLINE,
                    retry_policy=RetryPolicy(maximum_attempts=1),
                )
            except ActivityError:
                workflow.logger.warning("Leg board one-way search did not finish", extra={"leg_id": payload["leg_id"]})
        await workflow.execute_activity(
            load_leg_board_activity,
            payload,
            task_queue=MATRIX_TASK_QUEUE,
            start_to_close_timeout=LOAD_LEG_BOARD_TIMEOUT,
            schedule_to_close_timeout=MATRIX_BOARD_DEADLINE,
            retry_policy=RetryPolicy(maximum_attempts=1),
            priority=Priority(priority_key=AHEAD_PRIORITY) if ahead else Priority.default,
        )


@workflow.defn
class LegOneWayWorkflow:
    @workflow.run
    async def run(self, payload: LoadLegOneWayInput) -> None:
        # One search per leg, each a few seconds; one leg failing leaves the others.
        for leg_id in payload["leg_ids"]:
            try:
                await workflow.execute_activity(
                    load_leg_board_one_way_activity,
                    {"trip_id": payload["trip_id"], "leg_id": leg_id},
                    start_to_close_timeout=LOAD_ONE_WAY_TIMEOUT,
                    schedule_to_close_timeout=LOAD_ONE_WAY_DEADLINE,
                    retry_policy=RetryPolicy(maximum_attempts=1),
                )
            except ActivityError:
                workflow.logger.warning("Leg one-way search did not finish", extra={"leg_id": leg_id})
