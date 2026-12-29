import asyncio
import logging
import signal
from datetime import timedelta

from app.core.config import settings
from app.core.observability import flush as flush_observability
from app.core.observability import init_observability
from app.core.telemetry import flush as flush_telemetry
from app.metrics.reporter import start_metrics, stop_metrics
from temporalio.client import Client
from temporalio.worker import Worker
from temporalio.worker.workflow_sandbox import (
    SandboxedWorkflowRunner,
    SandboxRestrictions,
)

from worker.activities.fare_history import (
    price_more_combinations_activity,
    price_more_returns_activity,
    price_open_ticket_activity,
)
from worker.activities.health_check import run_health_check_activity
from worker.activities.matrix_pricing import (
    load_leg_board_activity,
    load_leg_board_one_way_activity,
    price_multi_city_ticket_activity,
)
from worker.activities.notifications import (
    evaluate_notifications_activity,
    get_pending_digest_user_ids,
    send_push_notification_activity,
    send_user_digest_activity,
)
from worker.activities.price_check import (
    admit_price_check_activity,
    fetch_flights_activity,
    fetch_hotels_activity,
    fetch_route_insights_activity,
    filter_results_activity,
    load_trip_details,
    save_snapshot_activity,
)
from worker.activities.ticket_pricing import price_ticket_activity
from worker.activities.trips import (
    clear_refresh_lock,
    expire_past_trips,
    get_active_trips,
    get_all_user_ids_with_active_trips,
    get_trips_to_retry,
    release_refresh_lock,
)
from worker.queues import MATRIX_MAX_SEARCHES, MATRIX_TASK_QUEUE
from worker.schedule_bootstrap import (
    ensure_daily_health_schedule,
    ensure_daily_refresh_schedule,
    ensure_retry_schedule,
)
from worker.workflows.fare_sweep import FareSweepWorkflow
from worker.workflows.health_check import RunHealthCheckWorkflow
from worker.workflows.leg_board import LegBoardWorkflow, LegOneWayWorkflow
from worker.workflows.price_check import PriceCheckWorkflow
from worker.workflows.refresh_all_trips import RefreshAllTripsWorkflow
from worker.workflows.retry_failed import RetryFailedChecksWorkflow
from worker.workflows.scheduled_refresh import ScheduledRefreshAllUsersWorkflow
from worker.workflows.send_daily_digests import SendDailyDigestsWorkflow


def _matrix_worker(client: Client) -> Worker:
    """The Matrix queue: at most ``MATRIX_MAX_SEARCHES`` searches at once."""
    return Worker(
        client,
        task_queue=MATRIX_TASK_QUEUE,
        activities=[price_multi_city_ticket_activity, load_leg_board_activity, price_open_ticket_activity],
        max_concurrent_activities=MATRIX_MAX_SEARCHES,
        graceful_shutdown_timeout=timedelta(seconds=30),
    )


async def main() -> None:
    init_observability("vpt-worker")
    client = await Client.connect(settings.temporal_address, namespace=settings.temporal_namespace)
    role = settings.worker_role
    workers: list[Worker] = []
    queues: list[str] = []
    if role in ("all", "main"):
        await ensure_daily_refresh_schedule(client)
        await ensure_daily_health_schedule(client)
        await ensure_retry_schedule(client)
        workers.append(_main_worker(client))
        queues.append(settings.temporal_task_queue)
    if role in ("all", "matrix"):
        workers.append(_matrix_worker(client))
        queues.append(MATRIX_TASK_QUEUE)
    logging.getLogger(__name__).info(
        "Worker starting", extra={"event": "worker.start", "role": role, "task_queues": queues}
    )
    metrics = start_metrics("vpt-worker-matrix" if role == "matrix" else "vpt-worker")
    await _run_until_stopped(workers)
    await stop_metrics(metrics)
    flush_telemetry()
    flush_observability()


def _main_worker(client: Client) -> Worker:
    """Every workflow and every activity except the Matrix ones."""
    # Configure sandbox to pass through modules that are only used in activities
    sandbox_runner = SandboxedWorkflowRunner(
        restrictions=SandboxRestrictions.default.with_passthrough_modules(
            "app",
            "sqlmodel",
            "sqlalchemy",
        )
    )

    return Worker(
        client,
        task_queue=settings.temporal_task_queue,
        workflows=[
            RefreshAllTripsWorkflow,
            PriceCheckWorkflow,
            ScheduledRefreshAllUsersWorkflow,
            SendDailyDigestsWorkflow,
            RunHealthCheckWorkflow,
            LegBoardWorkflow,
            LegOneWayWorkflow,
            FareSweepWorkflow,
            RetryFailedChecksWorkflow,
        ],
        activities=[
            get_active_trips,
            get_all_user_ids_with_active_trips,
            get_trips_to_retry,
            expire_past_trips,
            clear_refresh_lock,
            release_refresh_lock,
            load_trip_details,
            admit_price_check_activity,
            fetch_flights_activity,
            fetch_hotels_activity,
            fetch_route_insights_activity,
            filter_results_activity,
            save_snapshot_activity,
            price_ticket_activity,
            price_more_returns_activity,
            price_more_combinations_activity,
            load_leg_board_one_way_activity,
            evaluate_notifications_activity,
            send_push_notification_activity,
            get_pending_digest_user_ids,
            send_user_digest_activity,
            run_health_check_activity,
        ],
        graceful_shutdown_timeout=timedelta(seconds=30),
        workflow_runner=sandbox_runner,
    )


async def _run_until_stopped(workers: list[Worker]) -> None:
    """Run the workers until a signal arrives or one of them stops on its own."""
    stop_event = asyncio.Event()

    def _request_shutdown(signal_name: str) -> None:
        logging.getLogger(__name__).info(
            "Received %s, shutting down worker.",
            signal_name,
            extra={"event": "worker.shutdown.requested", "reason": signal_name},
        )
        stop_event.set()

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _request_shutdown, sig.name)
        except NotImplementedError:
            signal.signal(sig, lambda *_args, sig_name=sig.name: _request_shutdown(sig_name))

    worker_tasks = {asyncio.create_task(w.run()): w for w in workers}
    stop_task = asyncio.create_task(stop_event.wait())

    done, _pending = await asyncio.wait(
        {*worker_tasks, stop_task},
        return_when=asyncio.FIRST_COMPLETED,
    )

    if stop_task not in done:
        stop_task.cancel()
        await asyncio.gather(stop_task, return_exceptions=True)
    # A signal, or one worker ending (its error re-raised below): stop the rest,
    # so the process exits and the container restarts as a whole.
    for task, running in worker_tasks.items():
        if not task.done():
            await running.shutdown()
    await asyncio.gather(*worker_tasks)


if __name__ == "__main__":
    asyncio.run(main())
