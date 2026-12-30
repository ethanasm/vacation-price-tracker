"""Unit tests for the daily-refresh cron expression.

These tests do NOT require Temporal — they just validate that the cron
string configured on `settings.daily_refresh_cron` parses correctly and
produces the expected next fire time. Catches typos like `"0 6 * *"` or
`"0 6 * * * *"` before they reach a running Temporal schedule.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from app.core.config import settings
from app.core.schedules import times
from croniter import CroniterBadCronError, croniter
from worker import schedule_bootstrap
from worker.schedule_bootstrap import _build_schedule


def test_daily_refresh_cron_is_parseable():
    base = datetime(2026, 4, 21, 3, 0, tzinfo=UTC)
    # Should not raise
    it = croniter(settings.daily_refresh_cron, base)
    assert it is not None


@pytest.mark.parametrize(("month", "utc_hour"), [(1, 13), (7, 12)])
def test_price_check_runs_at_5_am_pacific_all_year(month, utc_hour):
    assert (settings.price_check_timezone, settings.daily_refresh_cron) == ("America/Los_Angeles", "0 5 * * *")
    assert times(settings.daily_refresh_cron, datetime(2027, month, 5, tzinfo=UTC)) == [
        datetime(2027, month, 5, utc_hour, tzinfo=UTC)
    ]


@pytest.mark.parametrize("month", [1, 7])
def test_the_health_check_and_retries_follow_the_price_check_on_its_utc_day(month):
    day = datetime(2027, month, 5, tzinfo=UTC)
    [check] = times(settings.daily_refresh_cron, day)
    [health] = times(settings.daily_health_cron, day)
    retries = times(settings.retry_failed_cron, day)
    assert health == check + timedelta(hours=1)
    assert retries == [check + timedelta(hours=4), check + timedelta(hours=10)]


def test_schedule_spec_embeds_configured_cron():
    schedule = _build_schedule(
        "ScheduledRefreshAllUsersWorkflow",
        "scheduled-refresh-all-users",
        settings.daily_refresh_cron,
    )
    assert schedule.spec.cron_expressions == [settings.daily_refresh_cron]


async def test_schedules_run_in_the_price_check_zone(monkeypatch):
    made = {}

    async def _record(client, schedule_id, schedule, cron):
        made[schedule_id] = schedule.spec.time_zone_name

    monkeypatch.setattr(schedule_bootstrap, "_create_or_update_schedule", _record)
    monkeypatch.setattr(settings, "langfuse_public_key", "pk")
    monkeypatch.setattr(settings, "langfuse_secret_key", "sk")
    await schedule_bootstrap.ensure_daily_refresh_schedule(None)
    await schedule_bootstrap.ensure_daily_health_schedule(None)
    await schedule_bootstrap.ensure_retry_schedule(None)
    await schedule_bootstrap.ensure_chat_records_schedule(None)
    zone = "America/Los_Angeles"
    assert made == {
        "daily-price-refresh": zone,
        "daily-health-check": zone,
        "retry-failed-checks": zone,
        "delete-chat-records": None,
    }


@pytest.mark.parametrize(
    "bad_cron",
    [
        "0 6 * *",  # too few fields
        "not a cron",
        "99 6 * * *",  # minute out of range
    ],
)
def test_bad_cron_would_fail_validation(bad_cron):
    with pytest.raises((CroniterBadCronError, ValueError, KeyError)):
        croniter(bad_cron, datetime(2026, 4, 21, tzinfo=UTC))
