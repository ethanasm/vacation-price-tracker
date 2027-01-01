import asyncio
import logging
import signal
from datetime import timedelta

from app.core.config import settings
from app.core.observability import flush as flush_observability
from app.core.observability import init_observability
from app.metrics.reporter import start_metrics, stop_metrics
from temporalio.client import Client
from temporalio.worker import Worker
from temporalio.worker.workflow_sandbox import (
    SandboxedWorkflowRunner,
    SandboxRestrictions,
)

from worker.activities.cancellation_reminders import send_cancellation_reminders_activity
from worker.activities.chat_records import delete_chat_records_activity
from worker.activities.compare_weeks import close_comparison_activity, compare_weeks_activity
from worker.activities.fare_history import price_more_combinations_activity, sweep_should_wait_activity
from worker.activities.health_check import run_health_check_activity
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
from worker.activities.subscriptions import recheck_subscriptions_activity
from worker.activities.ticket_pricing import price_ticket_activity
from worker.activities.trips import (
    clear_refresh_lock,
    expire_past_trips,
    get_active_trips,
    get_all_user_ids_with_active_trips,
    get_trips_to_retry,
    release_refresh_lock,
)
from worker.schedule_bootstrap import (
    ensure_chat_records_schedule,
    ensure_daily_health_schedule,
    ensure_daily_refresh_schedule,
    ensure_recheck_schedule,
    ensure_reminders_schedule,
    ensure_retry_schedule,
)
from worker.workflows.cancellation_reminders import SendCancellationRemindersWorkflow
from worker.workflows.compare_weeks import CompareWeeksWorkflow
from worker.workflows.delete_chat_records import DeleteChatRecordsWorkflow
from worker.workflows.fare_sweep import FareSweepWorkflow
from worker.workflows.health_check import RunHealthCheckWorkflow
from worker.workflows.price_check import PriceCheckWorkflow
from worker.workflows.recheck_subscriptions import RecheckSubscriptionsWorkflow
from worker.workflows.refresh_all_trips import RefreshAllTripsWorkflow
from worker.workflows.retry_failed import RetryFailedChecksWorkflow
from worker.workflows.scheduled_refresh import ScheduledRefreshAllUsersWorkflow
from worker.workflows.send_daily_digests import SendDailyDigestsWorkflow


async def main() -> None:
    init_observability("vpt-worker")
    client = await Client.connect(settings.temporal_address, namespace=settings.temporal_namespace)
    await ensure_daily_refresh_schedule(client)
    await ensure_daily_health_schedule(client)
    await ensure_retry_schedule(client)
    await ensure_recheck_schedule(client)
    await ensure_chat_records_schedule(client)
    await ensure_reminders_schedule(client)
    logging.getLogger(__name__).info(
        "Worker starting",
        extra={
            "event": "worker.start",
            "task_queue": settings.temporal_task_queue,
            "revision": settings.revision[:7],
        },
    )
    metrics = start_metrics("vpt-worker")
    await _run_until_stopped(_worker(client))
    await stop_metrics(metrics)
    flush_observability()


def _worker(client: Client) -> Worker:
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
            FareSweepWorkflow,
            RetryFailedChecksWorkflow,
            RecheckSubscriptionsWorkflow,
            DeleteChatRecordsWorkflow,
            SendCancellationRemindersWorkflow,
            CompareWeeksWorkflow,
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
            price_more_combinations_activity,
            sweep_should_wait_activity,
            evaluate_notifications_activity,
            send_push_notification_activity,
            get_pending_digest_user_ids,
            send_user_digest_activity,
            run_health_check_activity,
            recheck_subscriptions_activity,
            delete_chat_records_activity,
            send_cancellation_reminders_activity,
            compare_weeks_activity,
            close_comparison_activity,
        ],
        graceful_shutdown_timeout=timedelta(seconds=30),
        workflow_runner=sandbox_runner,
    )


async def _run_until_stopped(worker: Worker) -> None:
    """Run the worker until a signal arrives or it stops on its own."""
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

    worker_task = asyncio.create_task(worker.run())
    stop_task = asyncio.create_task(stop_event.wait())
    await asyncio.wait({worker_task, stop_task}, return_when=asyncio.FIRST_COMPLETED)

    if not stop_task.done():
        stop_task.cancel()
        await asyncio.gather(stop_task, return_exceptions=True)
    if not worker_task.done():
        await worker.shutdown()
    # A worker that ended by itself re-raises its error here, and the container restarts.
    await worker_task


if __name__ == "__main__":
    asyncio.run(main())
