import logging

from app.core.config import settings
from app.services.billing import billing_open
from temporalio.client import (
    Client,
    Schedule,
    ScheduleActionStartWorkflow,
    ScheduleAlreadyRunningError,
    ScheduleOverlapPolicy,
    SchedulePolicy,
    ScheduleSpec,
    ScheduleUpdate,
    ScheduleUpdateInput,
)

SCHEDULE_ID = "daily-price-refresh"
WORKFLOW_NAME = "ScheduledRefreshAllUsersWorkflow"
WORKFLOW_ID = "scheduled-refresh-all-users"

HEALTH_SCHEDULE_ID = "daily-health-check"
HEALTH_WORKFLOW_NAME = "RunHealthCheckWorkflow"
HEALTH_WORKFLOW_ID = "daily-health-check-run"

RETRY_SCHEDULE_ID = "retry-failed-checks"
RETRY_WORKFLOW_NAME = "RetryFailedChecksWorkflow"
RETRY_WORKFLOW_ID = "retry-failed-checks-run"

RECHECK_SCHEDULE_ID = "recheck-subscriptions"
RECHECK_WORKFLOW_NAME = "RecheckSubscriptionsWorkflow"
RECHECK_WORKFLOW_ID = "recheck-subscriptions-run"

CHAT_RECORDS_SCHEDULE_ID = "delete-chat-records"
CHAT_RECORDS_WORKFLOW_NAME = "DeleteChatRecordsWorkflow"
CHAT_RECORDS_WORKFLOW_ID = "delete-chat-records-run"

REMINDERS_SCHEDULE_ID = "send-cancellation-reminders"
REMINDERS_WORKFLOW_NAME = "SendCancellationRemindersWorkflow"
REMINDERS_WORKFLOW_ID = "send-cancellation-reminders-run"

logger = logging.getLogger(__name__)


def _build_schedule(workflow_name: str, workflow_id: str, cron: str, timezone: str | None = None) -> Schedule:
    """A schedule that skips a run while the last one is still going. UTC unless given a zone."""
    return Schedule(
        action=ScheduleActionStartWorkflow(
            workflow_name,
            id=workflow_id,
            task_queue=settings.temporal_task_queue,
        ),
        spec=ScheduleSpec(cron_expressions=[cron], time_zone_name=timezone),
        policy=SchedulePolicy(overlap=ScheduleOverlapPolicy.SKIP),
    )


async def _create_or_update_schedule(client: Client, schedule_id: str, schedule: Schedule, cron: str) -> str:
    """Idempotently create the schedule, or update it if it already exists."""
    try:
        await client.create_schedule(schedule_id, schedule)
        logger.info(
            "Created schedule %s with cron %r (%s)",
            schedule_id,
            cron,
            schedule.spec.time_zone_name or "UTC",
            extra={"event": "schedule.bootstrap.ok", "schedule_id": schedule_id, "cron": str(cron)},
        )
        return "created"
    except ScheduleAlreadyRunningError:
        pass

    handle = client.get_schedule_handle(schedule_id)

    def _updater(_input: ScheduleUpdateInput) -> ScheduleUpdate:
        return ScheduleUpdate(schedule=schedule)

    await handle.update(_updater)
    logger.info(
        "Updated schedule %s with cron %r (%s)",
        schedule_id,
        cron,
        schedule.spec.time_zone_name or "UTC",
        extra={"event": "schedule.bootstrap.exists", "schedule_id": schedule_id, "cron": str(cron)},
    )
    return "updated"


async def ensure_daily_refresh_schedule(client: Client) -> None:
    schedule = _build_schedule(
        WORKFLOW_NAME, WORKFLOW_ID, settings.daily_refresh_cron, settings.price_check_timezone
    )
    await _create_or_update_schedule(client, SCHEDULE_ID, schedule, settings.daily_refresh_cron)


async def ensure_daily_health_schedule(client: Client) -> None:
    """Create/update the daily system-health digest schedule (idempotent)."""
    schedule = _build_schedule(
        HEALTH_WORKFLOW_NAME, HEALTH_WORKFLOW_ID, settings.daily_health_cron, settings.price_check_timezone
    )
    await _create_or_update_schedule(client, HEALTH_SCHEDULE_ID, schedule, settings.daily_health_cron)


async def ensure_retry_schedule(client: Client) -> None:
    """Create/update the schedule that checks trips again after a failed check (idempotent)."""
    schedule = _build_schedule(
        RETRY_WORKFLOW_NAME, RETRY_WORKFLOW_ID, settings.retry_failed_cron, settings.price_check_timezone
    )
    await _create_or_update_schedule(client, RETRY_SCHEDULE_ID, schedule, settings.retry_failed_cron)


async def ensure_recheck_schedule(client: Client) -> None:
    """Create/update the schedule that asks RevenueCat about subscriptions again, once people can pay."""
    if not billing_open():
        return
    cron = settings.recheck_subscriptions_cron
    schedule = _build_schedule(RECHECK_WORKFLOW_NAME, RECHECK_WORKFLOW_ID, cron)
    await _create_or_update_schedule(client, RECHECK_SCHEDULE_ID, schedule, cron)


async def ensure_chat_records_schedule(client: Client) -> None:
    """Create/update the schedule that deletes old and ownerless Langfuse records, when we send any."""
    if not settings.langfuse_enabled:
        return
    cron = settings.delete_chat_records_cron
    schedule = _build_schedule(CHAT_RECORDS_WORKFLOW_NAME, CHAT_RECORDS_WORKFLOW_ID, cron)
    await _create_or_update_schedule(client, CHAT_RECORDS_SCHEDULE_ID, schedule, cron)


async def ensure_reminders_schedule(client: Client) -> None:
    """Create/update the schedule that sends hotel cancellation reminders (idempotent).

    Made whatever the flag says: with it off nobody can add a deadline, and the ones saved before still count.
    """
    cron = settings.cancellation_reminders_cron
    schedule = _build_schedule(REMINDERS_WORKFLOW_NAME, REMINDERS_WORKFLOW_ID, cron)
    await _create_or_update_schedule(client, REMINDERS_SCHEDULE_ID, schedule, cron)
