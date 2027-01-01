from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from app.core.constants import NotificationStatus, TripStatus
from app.models.notification_outbox import NotificationOutbox
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.user import User
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool
from sqlmodel import SQLModel
from worker.activities import daily_checks
from worker.activities import health_check as hc

NOW = datetime.now(UTC)


class _FakeRedis:
    def __init__(self, *, ping_ok: bool = True, get_value: str | None = None) -> None:
        self._ping_ok = ping_ok
        self._get_value = get_value

    async def ping(self):
        if not self._ping_ok:
            raise RuntimeError("redis down")
        return True

    async def get(self, _key):
        return self._get_value


class _FakeResend:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def send(self, **kwargs):
        self.calls.append(kwargs)
        return {"id": "h1"}


class _BoomResend:
    async def send(self, **_kwargs):
        from app.clients.email import EmailSendError

        raise EmailSendError("resend down")


class _DuplicateKeyResend:
    """Resend rejecting an idempotency-key reuse with a different payload."""

    async def send(self, **_kwargs):
        from app.clients.email import EmailSendError

        raise EmailSendError("Resend rejected send: 409 conflict", status_code=409)


class _BoomSession:
    async def __aenter__(self):
        raise RuntimeError("db down")

    async def __aexit__(self, *_exc):
        return None


@pytest_asyncio.fixture
async def configured(monkeypatch):
    import app.models  # noqa: F401 - register tables

    engine = create_async_engine(
        "sqlite+aiosqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.create_all)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    monkeypatch.setattr(hc, "AsyncSessionLocal", factory)
    monkeypatch.setattr(hc, "redis_client", _FakeRedis())
    monkeypatch.setattr(daily_checks, "AsyncSessionLocal", factory)
    monkeypatch.setattr(daily_checks, "account_use", AsyncMock(return_value=None))
    # Baseline: nothing spent today on any backstop.
    monkeypatch.setattr(hc, "global_budget_used", AsyncMock(return_value=0))
    # Baseline: Temporal up with a clean last refresh, so individual tests isolate
    # whatever they break. Override _connect_temporal to test the down path.
    monkeypatch.setattr(
        hc,
        "_connect_temporal",
        AsyncMock(
            return_value=_temporal_client(
                recent_actions=[_action()],
                wf_result={"users_total": 1, "users_successful": 1, "users_failed": 0},
            )
        ),
    )
    monkeypatch.setattr(hc.settings, "admin_emails", "ops@example.com")
    monkeypatch.setattr(hc.settings, "axiom_query_token", "")  # error_volume → unknown
    monkeypatch.setattr(hc.settings, "frontend_url", "https://app.test")

    yield factory
    await engine.dispose()


async def _seed(factory, *, snapshots_24h=1, error_trips=0, failed_outbox=0):
    async with factory() as session:
        user = User(email="t@example.com", google_sub=f"s-{uuid.uuid4()}")
        session.add(user)
        await session.flush()
        trip = Trip(
            user_id=user.id,
            name="Trip",
            origin_airport="SFO",
            destination_code="OGG",
            depart_date=datetime(2026, 12, 1).date(),
            status=TripStatus.ACTIVE,
        )
        session.add(trip)
        await session.flush()
        for _ in range(snapshots_24h):
            session.add(PriceSnapshot(trip_id=trip.id, total_price=None, created_at=NOW))
        for _ in range(error_trips):
            session.add(
                Trip(
                    user_id=user.id,
                    name=f"err-{uuid.uuid4()}",
                    origin_airport="SFO",
                    destination_code="OGG",
                    depart_date=datetime(2026, 12, 1).date(),
                    status=TripStatus.ERROR,
                )
            )
        for _ in range(failed_outbox):
            session.add(
                NotificationOutbox(
                    user_id=user.id,
                    trip_id=trip.id,
                    snapshot_id=uuid.uuid4(),
                    new_price=1,
                    status=NotificationStatus.FAILED,
                )
            )
        await session.commit()


@pytest.mark.asyncio
async def test_sends_digest_to_admins(configured, monkeypatch):
    fake = _FakeResend()
    monkeypatch.setattr(hc.settings, "health_email_cc", "alerts@example.com")
    monkeypatch.setattr(hc, "ResendClient", lambda **_: fake)
    await _seed(configured, snapshots_24h=3)

    result = await hc.run_health_check_activity()

    assert result["sent"] == 1
    assert result["skipped"] is False
    assert len(fake.calls) == 1
    call = fake.calls[0]
    assert call["to"] == ["ops@example.com"]
    assert call["cc"] == ["alerts@example.com"]
    assert call["subject"].startswith("[VPT health]")
    assert call["idempotency_key"].startswith("health-summary-")


@pytest.mark.asyncio
@pytest.mark.parametrize(("setting", "sender"), [("health@example.com", "health@example.com"), ("", None)])
async def test_digest_can_have_its_own_sender(configured, monkeypatch, setting, sender):
    senders = []

    def client(from_address=None):
        senders.append(from_address)
        return _FakeResend()

    monkeypatch.setattr(hc.settings, "health_email_from", setting)
    monkeypatch.setattr(hc, "ResendClient", client)
    await _seed(configured, snapshots_24h=3)

    await hc.run_health_check_activity()

    # None leaves the client on EMAIL_FROM.
    assert senders == [sender]


@pytest.mark.asyncio
async def test_skips_when_no_admins(configured, monkeypatch):
    fake = _FakeResend()
    monkeypatch.setattr(hc, "ResendClient", lambda **_: fake)
    monkeypatch.setattr(hc.settings, "admin_emails", "")
    await _seed(configured)

    result = await hc.run_health_check_activity()

    assert result["skipped"] is True
    assert result["sent"] == 0
    assert fake.calls == []


@pytest.mark.asyncio
async def test_no_snapshots_is_fail(configured, monkeypatch):
    fake = _FakeResend()
    monkeypatch.setattr(hc, "ResendClient", lambda **_: fake)
    await _seed(configured, snapshots_24h=0)

    result = await hc.run_health_check_activity()

    assert result["status"] == "fail"
    assert result["sent"] == 1
    assert fake.calls[0]["subject"].startswith("[VPT health] FAIL")


@pytest.mark.asyncio
async def test_email_failure_is_swallowed(configured, monkeypatch):
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _BoomResend())
    await _seed(configured)

    result = await hc.run_health_check_activity()

    assert result["sent"] == 0
    assert result["skipped"] is False  # attempted, but failed gracefully


@pytest.mark.asyncio
async def test_email_idempotency_conflict_is_benign(configured, monkeypatch, caplog):
    """The cron fallback re-sends today's key with a different payload; the
    409 Resend answers with must log as info, not a daily ERROR."""
    import logging

    monkeypatch.setattr(hc, "ResendClient", lambda **_: _DuplicateKeyResend())
    await _seed(configured)

    with caplog.at_level(logging.INFO):
        result = await hc.run_health_check_activity()

    assert result["sent"] == 0
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert any(getattr(r, "event", None) == "health.check.email.duplicate_skipped" for r in caplog.records)


@pytest.mark.asyncio
async def test_redis_down_marks_fail(configured, monkeypatch):
    monkeypatch.setattr(hc, "redis_client", _FakeRedis(ping_ok=False))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured)

    result = await hc.run_health_check_activity()
    assert result["status"] == "fail"


def _used(**by_metric):
    async def used(metric):
        return by_metric.get(metric, 0)

    return used


@pytest.mark.asyncio
async def test_budget_warn_threshold(configured, monkeypatch):
    # 90% of the paid-API backstop (max_users x per-user cap) → warn.
    monkeypatch.setattr(hc.settings, "max_users", 10)
    monkeypatch.setattr(hc.settings, "user_daily_usd_cap", 1.0)
    monkeypatch.setattr(hc, "global_budget_used", _used(paid_usd=9_000_000))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)

    result = await hc.run_health_check_activity()
    assert result["warn"] >= 1
    assert result["status"] == "warn"


@pytest.mark.asyncio
async def test_budget_summaries_name_units(monkeypatch):
    monkeypatch.setattr(hc, "global_budget_used", _used(paid_usd=1_250_000, skiplagged_calls=1500))

    paid = await hc._check_budget("paid_api_budget", "paid_usd", 25_000_000, "Paid API spend", hc._dollars)
    calls = await hc._check_budget("skiplagged_budget", "skiplagged_calls", 30_000, "Skiplagged calls")

    assert paid["status"] == "ok" and paid["summary"] == "Paid API spend: $1.25/$25.00 (5%) today"
    assert calls["status"] == "ok" and calls["summary"] == "Skiplagged calls: 1,500/30,000 (5%) today"


@pytest.mark.asyncio
async def test_budget_read_failure_is_unknown_not_a_crash(monkeypatch):
    async def down(_metric):
        raise RuntimeError("redis down")

    monkeypatch.setattr(hc, "global_budget_used", down)

    check = await hc._check_budget("kiwi_budget", "kiwi_calls", 100, "Kiwi calls")

    assert check["status"] == "unknown"


@pytest.mark.asyncio
async def test_error_volume_check_uses_axiom(configured, monkeypatch):
    monkeypatch.setattr(hc.settings, "axiom_query_token", "tok")
    monkeypatch.setattr(hc.settings, "axiom_org_id", "org")
    monkeypatch.setattr(hc.settings, "axiom_dataset", "ds")
    query_count = AsyncMock(return_value=150)
    monkeypatch.setattr(hc, "query_count", query_count)
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)

    result = await hc.run_health_check_activity()
    assert result["status"] == "fail"  # 150 errors ≥ fail threshold
    # Another app's errors in the shared dataset must not count.
    assert all('app == "vpt"' in call.args[0] for call in query_count.await_args_list)


@pytest.mark.asyncio
@pytest.mark.parametrize(("count", "expected"), [(1, "ok"), (0, "fail"), (None, "unknown")])
async def test_backup_check(monkeypatch, count, expected):
    monkeypatch.setattr(hc.settings, "axiom_query_token", "tok")
    monkeypatch.setattr(hc.settings, "axiom_org_id", "org")
    monkeypatch.setattr(hc.settings, "axiom_dataset", "ds")
    query_count = AsyncMock(return_value=count)
    monkeypatch.setattr(hc, "query_count", query_count)

    assert (await hc._check_backup())["status"] == expected
    apl = query_count.await_args.args[0]
    assert '| top 1 by _time desc | where event == "backup.ok" | count' in apl
    assert 'app == "vpt" and env == "production"' in apl


@pytest.mark.asyncio
async def test_backup_check_is_unknown_without_a_token(monkeypatch):
    monkeypatch.setattr(hc.settings, "axiom_query_token", "")
    assert (await hc._check_backup())["status"] == "unknown"


@pytest.mark.asyncio
async def test_error_trips_and_failed_notifications_warn(configured, monkeypatch):
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2, error_trips=2, failed_outbox=1)

    result = await hc.run_health_check_activity()
    assert result["status"] == "warn"
    assert result["warn"] >= 2  # failed_trips + notifications


@pytest.mark.asyncio
async def test_budget_fail_when_over_ceiling(configured, monkeypatch):
    monkeypatch.setattr(hc.settings, "searchapi_daily_searches", 100)
    monkeypatch.setattr(hc, "global_budget_used", _used(searchapi_searches=100))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)

    result = await hc.run_health_check_activity()
    assert result["status"] == "fail"


@pytest.mark.asyncio
@pytest.mark.parametrize(("count", "expected"), [(0, "ok"), (5, "warn")])
async def test_error_volume_levels(configured, monkeypatch, count, expected):
    monkeypatch.setattr(hc.settings, "axiom_query_token", "tok")
    monkeypatch.setattr(hc.settings, "axiom_org_id", "org")
    monkeypatch.setattr(hc.settings, "axiom_dataset", "ds")

    async def query_count(apl):
        return 1 if "backup.ok" in apl else count

    monkeypatch.setattr(hc, "query_count", query_count)
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)

    result = await hc.run_health_check_activity()
    statuses = {expected}
    # ok path → overall ok; warn path → overall warn (no other warn/fail expected).
    assert result["status"] in statuses


def _temporal_client(*, recent_actions, wf_status="COMPLETED", wf_result=None):
    sched = SimpleNamespace(info=SimpleNamespace(recent_actions=recent_actions))
    wf = SimpleNamespace(
        describe=AsyncMock(return_value=SimpleNamespace(status=SimpleNamespace(name=wf_status))),
        result=AsyncMock(return_value=wf_result),
    )
    return SimpleNamespace(
        get_schedule_handle=lambda _id: SimpleNamespace(describe=AsyncMock(return_value=sched)),
        get_workflow_handle=lambda *_a, **_k: wf,
    )


def _action():
    return SimpleNamespace(
        action=SimpleNamespace(workflow_id="scheduled-refresh-all-users", first_execution_run_id="r1")
    )


@pytest.mark.asyncio
async def test_refresh_run_no_actions_warn(configured, monkeypatch):
    monkeypatch.setattr(hc, "_connect_temporal", AsyncMock(return_value=_temporal_client(recent_actions=[])))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)
    result = await hc.run_health_check_activity()
    assert result["status"] == "warn"


@pytest.mark.asyncio
async def test_refresh_run_completed_with_failures_warn(configured, monkeypatch):
    client = _temporal_client(
        recent_actions=[_action()],
        wf_result={"users_total": 3, "users_successful": 2, "users_failed": 1},
    )
    monkeypatch.setattr(hc, "_connect_temporal", AsyncMock(return_value=client))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)
    result = await hc.run_health_check_activity()
    assert result["status"] == "warn"


@pytest.mark.asyncio
async def test_refresh_run_failed_status_is_fail(configured, monkeypatch):
    client = _temporal_client(recent_actions=[_action()], wf_status="FAILED")
    monkeypatch.setattr(hc, "_connect_temporal", AsyncMock(return_value=client))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)
    result = await hc.run_health_check_activity()
    assert result["status"] == "fail"


def test_rollup_precedence():
    mk = lambda s: {"name": "x", "status": s, "summary": "", "detail": None}  # noqa: E731
    assert hc._rollup([mk("ok"), mk("fail"), mk("warn")]) == "fail"
    assert hc._rollup([mk("ok"), mk("warn")]) == "warn"
    assert hc._rollup([mk("unknown"), mk("unknown")]) == "unknown"
    assert hc._rollup([mk("ok"), mk("unknown")]) == "ok"


@pytest.mark.asyncio
async def test_refresh_run_still_running_is_warn(configured, monkeypatch):
    """The cron health check fires an hour after the refresh — a run still
    open at that point is stuck or badly delayed (the Jun 2026 outage sat
    RUNNING for 11 days and read as ok here)."""
    client = _temporal_client(recent_actions=[_action()], wf_status="RUNNING")
    monkeypatch.setattr(hc, "_connect_temporal", AsyncMock(return_value=client))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)
    assert (await hc.run_health_check_activity())["status"] == "warn"


def _schedule_averse_client():
    """Temporal client stub that fails the test if schedule history is read."""

    def _boom(_id):
        raise AssertionError("schedule history must not be consulted for a chained run")

    return SimpleNamespace(get_schedule_handle=_boom, get_workflow_handle=_boom)


@pytest.mark.asyncio
async def test_refresh_run_uses_chained_summary(configured, monkeypatch):
    """A chained run reports the passed-in results (including the digest
    outcome) instead of reading Temporal schedule history."""
    monkeypatch.setattr(hc, "_connect_temporal", AsyncMock(return_value=_schedule_averse_client()))
    fake = _FakeResend()
    monkeypatch.setattr(hc, "ResendClient", lambda **_: fake)
    await _seed(configured, snapshots_24h=2)

    summary = {
        "users_total": 2,
        "users_successful": 2,
        "users_failed": 0,
        "digests": {"users_total": 2, "sent": 1, "skipped": 1},
    }
    result = await hc.run_health_check_activity(summary)

    assert result["status"] == "ok"
    assert (
        "Today&#39;s refresh OK (2/2 users); digests sent 1/2 (skipped 1)" in fake.calls[0]["html"]
        or "Today's refresh OK (2/2 users); digests sent 1/2 (skipped 1)" in fake.calls[0]["html"]
    )


@pytest.mark.asyncio
async def test_refresh_run_chained_summary_with_failures_is_warn(configured, monkeypatch):
    monkeypatch.setattr(hc, "_connect_temporal", AsyncMock(return_value=_schedule_averse_client()))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)

    summary = {"users_total": 3, "users_successful": 2, "users_failed": 1}
    result = await hc.run_health_check_activity(summary)

    assert result["status"] == "warn"


@pytest.mark.asyncio
async def test_refresh_run_completed_non_dict_result(configured, monkeypatch):
    client = _temporal_client(recent_actions=[_action()], wf_status="COMPLETED", wf_result=None)
    monkeypatch.setattr(hc, "_connect_temporal", AsyncMock(return_value=client))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)
    assert (await hc.run_health_check_activity())["status"] == "ok"


@pytest.mark.asyncio
async def test_temporal_down_marks_fail_and_refresh_unknown(configured, monkeypatch):
    monkeypatch.setattr(hc, "_connect_temporal", AsyncMock(return_value=None))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)
    result = await hc.run_health_check_activity()
    assert result["status"] == "fail"  # temporal check fails
    assert result["unknown"] >= 1  # refresh_run + error_volume unknown


@pytest.mark.asyncio
async def test_db_check_errors_handled(configured, monkeypatch):
    monkeypatch.setattr(hc, "AsyncSessionLocal", lambda: _BoomSession())
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    result = await hc.run_health_check_activity()
    assert result["status"] == "fail"  # database/data_freshness/etc. all fail gracefully


@pytest.mark.asyncio
async def test_budget_read_error_is_unknown(configured, monkeypatch):
    async def read_fails(_metric):
        raise RuntimeError("redis get boom")

    monkeypatch.setattr(hc, "global_budget_used", read_fails)
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)
    result = await hc.run_health_check_activity()
    assert result["unknown"] >= 3  # every budget check → unknown


@pytest.mark.asyncio
async def test_error_volume_query_failure_is_unknown(configured, monkeypatch):
    monkeypatch.setattr(hc.settings, "axiom_query_token", "tok")
    monkeypatch.setattr(hc.settings, "axiom_org_id", "org")
    monkeypatch.setattr(hc.settings, "axiom_dataset", "ds")
    monkeypatch.setattr(hc, "query_count", AsyncMock(return_value=None))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)
    result = await hc.run_health_check_activity()
    assert result["unknown"] >= 1


@pytest.mark.asyncio
async def test_connect_temporal_returns_none_on_error(monkeypatch):
    monkeypatch.setattr(hc.Client, "connect", AsyncMock(side_effect=RuntimeError("no temporal")))
    assert await hc._connect_temporal() is None


@pytest.mark.asyncio
async def test_refresh_run_from_temporal_history(configured, monkeypatch):
    # Fake a completed scheduled-refresh run with no failures.
    action = SimpleNamespace(
        action=SimpleNamespace(workflow_id="scheduled-refresh-all-users", first_execution_run_id="r1")
    )
    sched = SimpleNamespace(info=SimpleNamespace(recent_actions=[action]))
    wf = SimpleNamespace(
        describe=AsyncMock(return_value=SimpleNamespace(status=SimpleNamespace(name="COMPLETED"))),
        result=AsyncMock(return_value={"users_total": 3, "users_successful": 3, "users_failed": 0}),
    )
    client = SimpleNamespace(
        get_schedule_handle=lambda _id: SimpleNamespace(describe=AsyncMock(return_value=sched)),
        get_workflow_handle=lambda *_a, **_k: wf,
    )
    monkeypatch.setattr(hc, "_connect_temporal", AsyncMock(return_value=client))
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=2)

    result = await hc.run_health_check_activity()
    # database/redis/temporal/data_freshness/failed_trips/notifications/budgets/refresh_run ok,
    # error_volume unknown → rollup ok.
    assert result["status"] == "ok"


# --- The owner's daily spend summary -----------------------------------------


async def _spend_users(factory, *emails: str) -> list[User]:
    async with factory() as session:
        users = [User(email=email, google_sub=f"s-{uuid.uuid4()}") for email in emails]
        session.add_all(users)
        await session.commit()
        return users


async def _ledger_day(when: datetime, spend_by_user: dict[str, int], capped: tuple[str, ...] = ()) -> None:
    from app.core import spend

    day = spend.utc_day(when)
    for user_id, micros in spend_by_user.items():
        await spend._ledger.add(day, user_id, micros)
    for user_id in capped:
        await spend._ledger.mark_capped(day, user_id)


@pytest.mark.asyncio
async def test_spend_summary_reports_yesterdays_total_top_five_and_cap_hits(configured, monkeypatch):
    monkeypatch.setattr(hc.settings, "user_daily_usd_cap", 0.5)
    now = datetime(2026, 12, 13, 6, 5, tzinfo=UTC)
    users = await _spend_users(configured, *[f"u{n}@example.com" for n in range(7)])
    ids = [str(user.id) for user in users]
    yesterday = {ids[0]: 500_000, ids[1]: 310_000, ids[2]: 120_000, ids[3]: 90_000, ids[4]: 40_000, ids[5]: 10_000}
    await _ledger_day(datetime(2026, 12, 12, 15, tzinfo=UTC), yesterday, capped=(ids[0],))
    # Today's and the day before's spend are not yesterday's.
    await _ledger_day(now, {ids[6]: 9_000_000})
    await _ledger_day(datetime(2026, 12, 11, 23, 59, tzinfo=UTC), {ids[6]: 9_000_000}, capped=(ids[6],))

    check = await hc._check_spend_yesterday(now)

    assert check["name"] == "spend_yesterday" and check["status"] == "ok"
    assert check["summary"] == (
        "Paid spend yesterday: $1.07 across 6 users. "
        "Top: u0@example.com $0.50, u1@example.com $0.31, u2@example.com $0.12, "
        "u3@example.com $0.09, u4@example.com $0.04. "
        "Hit the $0.50 cap: u0@example.com."
    )
    assert check["detail"] == {"total_micros": 1_070_000, "spenders": 6, "capped": 1}
    # Logs get counts, not addresses.
    assert check["log_summary"] == "Paid spend yesterday: $1.07 across 6 users. 1 hit the cap."


@pytest.mark.asyncio
async def test_spend_summary_on_a_day_with_no_spend(configured):
    check = await hc._check_spend_yesterday(datetime(2026, 12, 13, 6, 5, tzinfo=UTC))

    assert check["status"] == "ok"
    assert check["summary"] == "Paid spend yesterday: $0.00 across 0 users. No one hit the cap."


@pytest.mark.asyncio
async def test_spend_summary_names_a_deleted_account_without_failing(configured):
    now = datetime(2026, 12, 13, 6, 5, tzinfo=UTC)
    await _ledger_day(datetime(2026, 12, 12, 9, tzinfo=UTC), {str(uuid.uuid4()): 250_000})

    check = await hc._check_spend_yesterday(now)

    assert check["summary"] == (
        "Paid spend yesterday: $0.25 across 1 user. Top: deleted account $0.25. No one hit the cap."
    )


@pytest.mark.asyncio
async def test_spend_summary_is_unknown_when_the_ledger_cannot_be_read(configured, monkeypatch):
    from app.core import spend

    class Broken:
        async def by_user(self, _day):
            raise ConnectionError("redis down")

    monkeypatch.setattr(spend, "_ledger", Broken())

    check = await hc._check_spend_yesterday(datetime(2026, 12, 13, 6, 5, tzinfo=UTC))

    assert check["status"] == "unknown"
    assert "Spend ledger read failed" in check["summary"]


@pytest.mark.asyncio
async def test_the_digest_email_names_spenders_and_the_log_does_not(configured, monkeypatch, caplog):
    fake = _FakeResend()
    monkeypatch.setattr(hc, "ResendClient", lambda **_: fake)
    await _seed(configured, snapshots_24h=2)
    [spender] = await _spend_users(configured, "spender@example.com")
    await _ledger_day(datetime.now(UTC) - timedelta(days=1), {str(spender.id): 420_000}, capped=(str(spender.id),))

    with caplog.at_level("INFO", logger=hc.logger.name):
        result = await hc.run_health_check_activity()

    assert result["sent"] == 1
    html = fake.calls[0]["html"]
    assert "Paid spend yesterday: $0.42 across 1 user" in html
    assert "spender@example.com" in html
    logged = [r.getMessage() for r in caplog.records if getattr(r, "event", "") == "health.check.spend_yesterday.ok"]
    assert logged == ["Health check spend_yesterday: ok — Paid spend yesterday: $0.42 across 1 user. 1 hit the cap."]
    assert not any("spender@example.com" in r.getMessage() for r in caplog.records)


# --- A refresh that ran but priced nothing ------------------------------------------


def _refresh(**counts) -> dict:
    base = {"users_total": 1, "users_successful": 1, "users_failed": 0}
    return {**base, "trips_total": 0, "trips_priced": 0, "trips_empty": 0, "trips_failed": 0, "trips_skipped": 0, **counts}


@pytest.mark.parametrize(
    ("summary", "status"),
    [
        (_refresh(trips_total=2, trips_failed=2), "fail"),
        (_refresh(trips_total=2, trips_skipped=2), "fail"),
        (_refresh(trips_total=2, trips_empty=2), "fail"),
        (_refresh(users_successful=0, users_failed=1), "fail"),
        (_refresh(trips_total=2, trips_priced=1, trips_failed=1), "ok"),
        # Nothing to price is not a failure: every trip bought, or no trips at all.
        (_refresh(trips_total=2), "ok"),
        (_refresh(users_total=0, users_successful=0), "ok"),
    ],
)
@pytest.mark.asyncio
async def test_refresh_run_fails_when_no_trip_was_priced(summary, status):
    """Every trip failed for 12 nights in December 2026 while this check said ok."""
    assert (await hc._refresh_run_check(None, summary))["status"] == status

    client = _temporal_client(recent_actions=[_action()], wf_result=summary)
    assert (await hc._refresh_run_check(client, None))["status"] == status


@pytest.mark.asyncio
async def test_health_check_logs_yesterdays_limit_totals(configured, monkeypatch, caplog):
    from app.core import limits

    caplog.set_level("INFO")
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    await _seed(configured, snapshots_24h=1)
    await limits.count(limits.EMAILS_DAY, 7, 100, now=NOW - timedelta(days=1))
    await hc.run_health_check_activity()

    closing = [r for r in caplog.records if getattr(r, "event", None) == "limit.usage" and r.final]
    assert [(r.limit, r.used) for r in closing if r.window == "day"] == [("resend_emails_day", 7)]


# --- The app's daily Groq limit ----------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("used", "status", "summary"),
    [
        (0, "ok", "Groq spend, whole app: $0.00/$0.50 (0%) yesterday"),
        (100_000, "ok", "Groq spend, whole app: $0.10/$0.50 (20%) yesterday"),
        (470_000, "warn", "Groq spend, whole app: $0.47/$0.50 (94%) yesterday. The assistant may have been paused"),
    ],
)
async def test_groq_budget_reports_yesterday(used, status, summary):
    now = datetime(2026, 12, 13, 6, 5, tzinfo=UTC)
    await hc.limits.count(hc.limits.GROQ_SPEND_DAY, used, 500_000, now=now - timedelta(days=1))
    await hc.limits.count(hc.limits.GROQ_SPEND_DAY, 500_000, 500_000, now=now)

    check = await hc._check_groq_yesterday(now)

    assert (check["name"], check["status"], check["summary"]) == ("groq_budget", status, summary)


@pytest.mark.asyncio
async def test_groq_budget_says_when_the_limit_is_zero_or_unreadable(monkeypatch):
    now = datetime(2026, 12, 13, 6, 5, tzinfo=UTC)

    async def down(*_args):
        raise ConnectionError("redis down")

    monkeypatch.setattr(hc.limits, "used_on", down)
    assert (await hc._check_groq_yesterday(now))["status"] == "unknown"
    monkeypatch.setattr(hc.settings, "groq_daily_usd_limit", 0.0)
    assert (await hc._check_groq_yesterday(now))["status"] == "warn"


@pytest.mark.asyncio
async def test_the_digest_includes_the_groq_limit(configured, monkeypatch):
    fake = _FakeResend()
    monkeypatch.setattr(hc, "ResendClient", lambda **_: fake)

    await hc.run_health_check_activity()

    assert "Groq spend, whole app" in fake.calls[0]["html"]


@pytest.mark.asyncio
async def test_daily_check_lines_say_how_soon_to_look(configured, monkeypatch, caplog):
    """A check that needs someone carries the mark in its log line, and one that breaks doesn't stop the rest."""
    monkeypatch.setattr(hc, "ResendClient", lambda **_: _FakeResend())
    urgent = {"name": "price_checks", "status": "fail", "summary": "No price", "detail": None, "alert": "urgent"}
    monkeypatch.setattr(hc, "check_price_checks", AsyncMock(return_value=urgent))
    monkeypatch.setattr(hc, "check_searchapi_account", AsyncMock(side_effect=RuntimeError("down")))
    await _seed(configured)

    result = await hc.run_health_check_activity()

    assert result["status"] == "fail"
    lines = {record.event: record for record in caplog.records if getattr(record, "event", "").startswith("health.")}
    assert lines["health.check.price_checks.fail"].alert == "urgent"
    assert "health.check.searchapi_account.error" in lines


@pytest.mark.asyncio
async def test_a_day_with_no_trip_due_is_not_stale(configured, monkeypatch):
    await _seed(configured, snapshots_24h=0)
    for due, status in ((False, "ok"), (True, "fail")):
        need = SimpleNamespace(due_on=lambda _day, due=due: due)
        monkeypatch.setattr(hc, "tracked_trips", AsyncMock(return_value=[need]))
        assert (await hc._check_data_freshness())["status"] == status
