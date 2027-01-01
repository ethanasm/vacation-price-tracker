"""The metrics events: what is logged, and that a failed reading costs only itself."""

import asyncio
import logging
import os
import uuid
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from app.core import observability
from app.core.config import settings
from app.metrics import activity, database, log, query, reporter, system, usage
from sqlalchemy.exc import IntegrityError

MB = 1024 * 1024


@pytest.fixture
def events(caplog):
    caplog.set_level(logging.DEBUG, logger="app.metrics")

    def _events(name: str) -> list[dict]:
        return [r.event_fields for r in caplog.records if getattr(r, "event", None) == name]

    return _events


@pytest.fixture
def failures(caplog):
    return lambda: [r.reason for r in caplog.records if getattr(r, "event", None) == "metrics.failed"]


# --- log ---------------------------------------------------------------------


def test_process_field_ships_inside_the_fields_map(caplog):
    """``extra`` refuses "process", and the dashboard reads ['fields']['process']."""
    caplog.set_level(logging.INFO, logger="app.metrics")
    log.emit("system.stats", {"process": "vpt-api", "process_mb": 1.5})

    shipped = observability.reshape_for_axiom(observability._record_to_event(caplog.records[-1], "vpt-api"))

    assert shipped["event"] == "system.stats"
    assert shipped["service"] == "vpt-api"
    assert shipped["pid"] == os.getpid()
    assert shipped["fields"]["process"] == "vpt-api"
    assert shipped["fields"]["process_mb"] == 1.5
    assert "event_fields" not in shipped["fields"]


def test_failures_log_one_warning_an_hour(monkeypatch, failures):
    clock = SimpleNamespace(now=10.0)
    monkeypatch.setattr(log.time, "monotonic", lambda: clock.now)
    readings = log.Readings()

    def boom():
        raise OSError("no")

    assert readings.read("a", boom) == {}
    assert readings.read("b", boom) == {}
    assert failures() == ["a"]
    clock.now += log.FAILURE_LOG_SECONDS
    readings.read("c", boom)
    assert failures() == ["a", "c"]


def test_warning_needs_a_streak_and_fires_once_a_day(monkeypatch, events):
    now = datetime(2026, 12, 29, 12, tzinfo=UTC)
    clock = MagicMock()
    clock.now.side_effect = lambda _tz: now
    monkeypatch.setattr(log, "datetime", clock)
    warnings = log.Warnings()

    for used in (95, 95, 50, 95, 95):
        warnings.check("host_memory", used, 90, samples=3)
    assert events("system.warning") == []
    warnings.check("host_memory", 95.04, 90, samples=3)
    warnings.check("host_memory", 96, 90, samples=3)
    assert events("system.warning") == [{"kind": "host_memory", "used_pct": 95.0, "limit": 90}]

    now += timedelta(days=1)
    warnings.check("host_memory", 97, 90, samples=3)
    assert len(events("system.warning")) == 2


# --- system ------------------------------------------------------------------


@pytest.fixture
def machine(tmp_path, monkeypatch):
    """A fake root with a container using 450 of 512 MB on a 16 GB machine."""
    files = {
        "proc/self/status": "Name:\tpython\nVmRSS:\t  204800 kB\n",
        "proc/meminfo": "MemTotal: 16384000 kB\nMemFree: 1 kB\nMemAvailable: 8192000 kB\nHugePages_Total: 0\n",
        "sys/fs/cgroup/memory.current": f"{500 * MB}\n",
        "sys/fs/cgroup/memory.stat": f"anon 1\ninactive_file {50 * MB}\n",
        "sys/fs/cgroup/memory.max": f"{512 * MB}\n",
    }
    for name, content in files.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
    disk = SimpleNamespace(f_blocks=100 * 1024, f_bavail=40 * 1024, f_frsize=MB)
    monkeypatch.setattr(system.os, "statvfs", lambda _path: disk)
    monkeypatch.setattr(system.os, "getloadavg", lambda: (0.123, 0, 0))
    monkeypatch.setattr(system.os, "cpu_count", lambda: 8)
    return SimpleNamespace(root=tmp_path, disk=disk)


def _system_sampler(machine):
    return system.SystemSampler("vpt-worker", log.Readings(), log.Warnings(), root=machine.root)


def test_system_stats(machine, events):
    _system_sampler(machine).sample()

    assert events("system.stats") == [
        {
            "process": "vpt-worker",
            "process_mb": 200.0,
            "container_mb": 450.0,
            "container_limit_mb": 512.0,
            "host_total_mb": 16000.0,
            "host_used_mb": 8000.0,
            "load_1m": 0.12,
            "cpus": 8,
            "disk_total_gb": 100.0,
            "disk_free_gb": 40.0,
        }
    ]
    assert events("system.warning") == []


def test_container_without_a_limit_leaves_it_out(machine, events):
    (machine.root / "sys/fs/cgroup/memory.max").write_text("max\n")
    _system_sampler(machine).sample()
    fields = events("system.stats")[0]
    assert fields["container_mb"] == 450.0
    assert "container_limit_mb" not in fields


def test_missing_files_leave_fields_out_quietly(machine, events, failures):
    """No cgroup v2 and no /proc is a kind of host, not a failure."""
    for name in ("proc/self/status", "proc/meminfo", "sys/fs/cgroup/memory.current"):
        (machine.root / name).unlink()
    _system_sampler(machine).sample()
    assert set(events("system.stats")[0]) == {"process", "load_1m", "cpus", "disk_total_gb", "disk_free_gb"}
    assert failures() == []


def test_system_warnings(machine, events):
    (machine.root / "proc/meminfo").write_text("MemTotal: 1000 kB\nMemAvailable: 50 kB\n")
    (machine.root / "sys/fs/cgroup/memory.max").write_text(f"{460 * MB}")
    machine.disk.f_bavail = 5 * 1024
    sampler = _system_sampler(machine)

    sampler.sample()
    assert [w["kind"] for w in events("system.warning")] == ["disk"]
    sampler.sample()
    sampler.sample()
    assert {w["kind"]: (w["used_pct"], w["limit"]) for w in events("system.warning")} == {
        "disk": (95.0, 90),
        "host_memory": (95.0, 90),
        "container_memory": (97.8, 90),
    }


# --- query -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_queries_are_tagged_and_time_limited(monkeypatch):
    connection = MagicMock()
    result = MagicMock()
    result.mappings.return_value.all.return_value = [{"a": 1}]
    connection.execute = AsyncMock(return_value=result)
    engine = MagicMock()
    engine.connect.return_value.__aenter__ = AsyncMock(return_value=connection)
    engine.connect.return_value.__aexit__ = AsyncMock(return_value=False)
    monkeypatch.setattr(query, "async_engine", engine)

    assert await query.fetch_one("SELECT a", {"b": 2}) == {"a": 1}
    await query.ping()

    sent = [str(call.args[0]) for call in connection.execute.await_args_list]
    assert sent == ["SET LOCAL statement_timeout = 5000", "SELECT a /* metrics */", "SELECT true /* metrics */"]


# --- database ----------------------------------------------------------------


@pytest.fixture
def postgres(monkeypatch):
    """Canned answers by statement; an exception is raised instead of returned."""
    answers = {
        database.STATEMENTS_SQL: [{"queries": 100, "exec_ms": 1000.0}],
        database.STATEMENTS_BY_ID_SQL: [],
        database.SIZE_SQL: [{"size": 20 * MB}],
        database.MEMORY_SQL: [{"current": f"{90 * MB}\n", "stat": f"anon 5\ninactive_file {30 * MB}\n"}],
        database.CONNECTIONS_SQL: [{"connections": 12, "max_connections": 100}],
        database.CACHE_SQL: [{"hit": 1000, "read": 100}],
    }
    asked = []

    async def fetch(sql, params=None):
        asked.append((sql, params))
        answer = answers[sql]
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(query, "fetch", fetch)
    monkeypatch.setattr(query, "ping", AsyncMock())
    return SimpleNamespace(answers=answers, asked=asked)


@pytest.fixture
def db_sampler():
    return database.DatabaseSampler(log.Readings(), log.Warnings())


@pytest.mark.asyncio
async def test_db_stats_logs_growth_since_the_last_sample(postgres, db_sampler, events):
    await db_sampler.sample(hourly=False)
    first = events("db.stats")[0]
    assert first.pop("ping_ms") >= 0
    assert first == {"size_mb": 20.0, "memory_mb": 60.0, "connections": 12, "max_connections": 100}

    postgres.answers[database.STATEMENTS_SQL] = [{"queries": 150, "exec_ms": 1100.5}]
    postgres.answers[database.CACHE_SQL] = [{"hit": 1090, "read": 110}]
    await db_sampler.sample(hourly=False)
    second = events("db.stats")[1]
    assert (second["queries"], second["exec_ms"], second["cache_hit_pct"]) == (50, 100.5, 90.0)


@pytest.mark.asyncio
async def test_db_stats_skips_a_counter_that_went_down(postgres, db_sampler, events):
    await db_sampler.sample(hourly=False)
    postgres.answers[database.STATEMENTS_SQL] = [{"queries": 5, "exec_ms": 3.0}]
    await db_sampler.sample(hourly=False)  # Also no block was read since, so no hit rate.
    assert not {"queries", "exec_ms", "cache_hit_pct"} & set(events("db.stats")[1])

    postgres.answers[database.STATEMENTS_SQL] = [{"queries": 9, "exec_ms": 7.0}]
    await db_sampler.sample(hourly=False)
    assert events("db.stats")[2]["queries"] == 4


@pytest.mark.asyncio
async def test_db_stats_survives_failed_readings(postgres, db_sampler, events, failures):
    postgres.answers[database.STATEMENTS_SQL] = RuntimeError("not preloaded")
    postgres.answers[database.MEMORY_SQL] = [{"current": None, "stat": None}]
    await db_sampler.sample(hourly=False)
    assert set(events("db.stats")[0]) == {"ping_ms", "size_mb", "connections", "max_connections"}
    assert failures() == ["db_queries"]


@pytest.mark.asyncio
async def test_nothing_is_logged_while_the_database_is_down(postgres, db_sampler, events, monkeypatch):
    monkeypatch.setattr(query, "ping", AsyncMock(side_effect=OSError("down")))
    for sql in postgres.answers:
        postgres.answers[sql] = OSError("down")
    await db_sampler.sample(hourly=False)
    assert events("db.stats") == []


@pytest.mark.asyncio
async def test_connections_warning(postgres, db_sampler, events):
    postgres.answers[database.CONNECTIONS_SQL] = [{"connections": 85, "max_connections": 100}]
    await db_sampler.sample(hourly=False)
    assert events("system.warning") == [{"kind": "db_connections", "used_pct": 85.0, "limit": 80}]


def _statements(**by_id):
    return [{"queryid": int(k[1:]), "calls": calls, "total_ms": ms} for k, (calls, ms) in by_id.items()]


@pytest.mark.asyncio
async def test_slow_queries_rank_by_time_since_the_last_call(postgres, db_sampler, events):
    postgres.answers[database.STATEMENTS_BY_ID_SQL] = _statements(q1=(10, 9000.0), q2=(1, 1.0), q3=(50, 50.0))
    await db_sampler.sample(hourly=True)
    assert events("db.slow_query") == []

    # q1 did not run again, q3 was reset, q4 is new.
    postgres.answers[database.STATEMENTS_BY_ID_SQL] = _statements(
        q1=(10, 9000.0), q2=(5, 21.0), q3=(2, 2.0), q4=(2, 100.0), q5=(1, 5.0)
    )
    postgres.answers[database.STATEMENT_TEXT_SQL] = [
        {"queryid": 4, "query": "SELECT 'it''s me@example.com', $1, \"col\"" + "x" * 400},
        {"queryid": 2, "query": "UPDATE t SET a = 'cut off"},
    ]
    await db_sampler.sample(hourly=True)

    slow = events("db.slow_query")
    assert postgres.asked[-1][1] == {"ids": [4, 2, 5]}
    assert [(s["calls"], s["total_ms"], s["avg_ms"]) for s in slow] == [(2, 100.0, 50.0), (4, 20.0, 5.0)]
    assert slow[0]["query"].startswith("SELECT '?', $1, \"col\"x")
    assert len(slow[0]["query"]) == 300
    assert slow[1]["query"] == "UPDATE t SET a = '?'"


@pytest.mark.asyncio
async def test_slow_queries_start_as_soon_as_the_extension_answers(postgres, db_sampler, events):
    postgres.answers[database.STATEMENTS_BY_ID_SQL] = RuntimeError("no extension yet")
    await db_sampler.sample(hourly=True)
    postgres.answers[database.STATEMENTS_BY_ID_SQL] = _statements(q1=(1, 1.0))
    await db_sampler.sample(hourly=False)
    postgres.answers[database.STATEMENTS_BY_ID_SQL] = _statements(q1=(3, 5.0))
    postgres.answers[database.STATEMENT_TEXT_SQL] = [{"queryid": 1, "query": "q1"}]
    await db_sampler.sample(hourly=False)
    assert events("db.slow_query") == []
    await db_sampler.sample(hourly=True)
    assert events("db.slow_query") == [{"query": "q1", "calls": 2, "total_ms": 4.0, "avg_ms": 2.0}]


@pytest.mark.asyncio
async def test_slow_queries_stop_at_ten(postgres, db_sampler, events):
    postgres.answers[database.STATEMENTS_BY_ID_SQL] = []
    await db_sampler.sample(hourly=True)
    await db_sampler.sample(hourly=True)
    postgres.answers[database.STATEMENTS_BY_ID_SQL] = _statements(**{f"q{i}": (1, float(i)) for i in range(1, 15)})
    postgres.answers[database.STATEMENT_TEXT_SQL] = [{"queryid": i, "query": f"q{i}"} for i in range(1, 15)]
    await db_sampler.sample(hourly=True)
    assert [s["query"] for s in events("db.slow_query")] == [f"q{i}" for i in range(14, 4, -1)]


# --- usage -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_usage_counts_utc_calendar_days(postgres, events, monkeypatch):
    clock = MagicMock(wraps=datetime)
    clock.now.return_value = datetime(2026, 12, 29, 23, 30, tzinfo=UTC)
    monkeypatch.setattr(usage, "datetime", clock)
    monkeypatch.setattr(usage.settings, "revision", "abc1234def")
    postgres.answers[usage.USERS_SQL] = [{"total": 9, "new_1d": 1, "new_7d": 2}]
    postgres.answers[usage.PLANS_SQL] = [{"paying": 2, "trialing": 1}]
    postgres.answers[usage.ACTIVE_SQL] = [{"active_1d": 3, "active_7d": 4, "active_30d": 5}]
    for sql in usage.FEATURES_SQL.values():
        postgres.answers[sql] = [{"total": 7}]

    await usage.sample(log.Readings())

    assert events("users.stats") == [
        {
            "total": 9,
            "new_1d": 1,
            "new_7d": 2,
            "active_1d": 3,
            "active_7d": 4,
            "active_30d": 5,
            "paying": 2,
            "trialing": 1,
            "revision": "abc1234",
        }
    ]
    assert events("feature.usage") == [{"feature": name, "total": 7} for name in usage.FEATURES_SQL]
    asked = dict(postgres.asked)
    midnight = datetime(2026, 12, 29, tzinfo=UTC)
    assert asked[usage.USERS_SQL] == {"since_1d": midnight, "since_7d": datetime(2026, 12, 23, tzinfo=UTC)}
    assert asked[usage.ACTIVE_SQL] == {
        "day_1d": date(2026, 12, 29),
        "day_7d": date(2026, 12, 23),
        "day_30d": date(2026, 11, 30),
    }
    assert asked[usage.FEATURES_SQL["trips_created"]] == {"since_1d": midnight}
    assert asked[usage.FEATURES_SQL["alerts_set"]] is None


@pytest.mark.asyncio
async def test_usage_failures_leave_the_rest(postgres, events):
    postgres.answers[usage.USERS_SQL] = postgres.answers[usage.ACTIVE_SQL] = RuntimeError("no table")
    postgres.answers[usage.PLANS_SQL] = RuntimeError("no table")
    for sql in usage.FEATURES_SQL.values():
        postgres.answers[sql] = RuntimeError("no table")
    postgres.answers[usage.FEATURES_SQL["alerts_set"]] = [{"total": 2}]
    await usage.sample(log.Readings())
    assert events("users.stats") == []
    assert events("feature.usage") == [{"feature": "alerts_set", "total": 2}]


# --- activity ----------------------------------------------------------------


@pytest.fixture
def activity_db(monkeypatch):
    session = MagicMock()
    session.execute = AsyncMock()
    session.commit = AsyncMock()
    factory = MagicMock()
    factory.return_value.__aenter__ = AsyncMock(return_value=session)
    factory.return_value.__aexit__ = AsyncMock(return_value=False)
    monkeypatch.setattr(activity, "AsyncSessionLocal", factory)
    monkeypatch.setattr(settings, "environment", "production")
    return session


async def _settle(activity_log):
    await asyncio.gather(*activity_log._tasks)


@pytest.mark.asyncio
async def test_activity_is_written_once_per_user_and_day(activity_db, monkeypatch):
    clock = MagicMock()
    clock.now.return_value = datetime(2026, 12, 29, tzinfo=UTC)
    monkeypatch.setattr(activity, "datetime", clock)
    activity_log = activity.ActivityLog()
    user, other = uuid.uuid4(), uuid.uuid4()

    for user_id in (user, user, other):
        activity_log.record(user_id)
    await _settle(activity_log)
    clock.now.return_value = datetime(2026, 12, 30, tzinfo=UTC)
    activity_log.record(user)
    await _settle(activity_log)

    assert [call.args[1] for call in activity_db.execute.await_args_list] == [
        {"user_id": user, "day": date(2026, 12, 29)},
        {"user_id": other, "day": date(2026, 12, 29)},
        {"user_id": user, "day": date(2026, 12, 30)},
    ]


@pytest.mark.asyncio
async def test_activity_failure_pauses_then_retries(activity_db, monkeypatch, failures):
    clock = SimpleNamespace(now=1000.0)
    monkeypatch.setattr(activity.time, "monotonic", lambda: clock.now)
    activity_db.execute.side_effect = RuntimeError("no table")
    activity_log = activity.ActivityLog()
    user = uuid.uuid4()

    activity_log.record(user)
    await _settle(activity_log)
    activity_log.record(user)
    assert activity_db.execute.await_count == 1
    assert failures() == ["activity"]

    clock.now += activity.RETRY_SECONDS
    activity_db.execute.side_effect = None
    activity_log.record(user)
    await _settle(activity_log)
    assert activity_db.execute.await_count == 2


@pytest.mark.asyncio
async def test_activity_of_a_deleted_user_is_dropped_quietly(activity_db, failures):
    """The database error names the user id, and other users must not be paused."""
    activity_db.execute.side_effect = IntegrityError("INSERT", {}, Exception("Key (user_id)=(...)"))
    activity_log = activity.ActivityLog()
    activity_log.record(uuid.uuid4())
    await _settle(activity_log)
    activity_log.record(uuid.uuid4())
    await _settle(activity_log)
    assert activity_db.execute.await_count == 2
    assert failures() == []


@pytest.mark.asyncio
async def test_activity_is_off_outside_production(activity_db, monkeypatch):
    monkeypatch.setattr(settings, "environment", "development")
    activity_log = activity.ActivityLog()
    activity_log.record(uuid.uuid4())
    assert not activity_log._tasks


# --- reporter ----------------------------------------------------------------


@pytest.fixture
def ticks(monkeypatch):
    """Let the loop sleep ``limit`` times, then cancel it."""
    seen = []

    async def sleep(seconds):
        seen.append(seconds)
        if len(seen) == 13:
            raise asyncio.CancelledError

    monkeypatch.setattr(reporter.asyncio, "sleep", sleep)
    return seen


def _stub(metrics, monkeypatch):
    metrics._system = MagicMock()
    metrics._database = metrics._database and AsyncMock()
    monkeypatch.setattr(usage, "sample", AsyncMock())


@pytest.mark.asyncio
async def test_reporter_samples_users_at_startup_and_hourly(ticks, monkeypatch):
    metrics = reporter.MetricsReporter("vpt-api", database=True)
    _stub(metrics, monkeypatch)
    with pytest.raises(asyncio.CancelledError):
        await metrics.run()
    assert ticks == [300] * 13
    assert metrics._system.sample.call_count == 13
    assert [c.kwargs["hourly"] for c in metrics._database.sample.await_args_list] == [True] + [False] * 11 + [True]
    assert usage.sample.await_count == 2


@pytest.mark.asyncio
async def test_worker_reports_only_the_system_and_survives_a_crash(ticks, monkeypatch, failures):
    metrics = reporter.MetricsReporter("vpt-worker", database=False)
    _stub(metrics, monkeypatch)
    metrics._system.sample.side_effect = RuntimeError("boom")
    with pytest.raises(asyncio.CancelledError):
        await metrics.run()
    assert metrics._system.sample.call_count == 13
    usage.sample.assert_not_awaited()
    assert failures() == ["sample"]


@pytest.mark.asyncio
async def test_start_and_stop(monkeypatch):
    assert reporter.start_metrics("vpt-api") is None
    await reporter.stop_metrics(None)

    monkeypatch.setattr(settings, "environment", "production")
    monkeypatch.setattr(reporter.MetricsReporter, "run", lambda _self: asyncio.Event().wait())
    task = reporter.start_metrics("vpt-worker")
    await asyncio.sleep(0)
    await reporter.stop_metrics(task)
    assert task.cancelled()
