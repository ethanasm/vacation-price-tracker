import asyncio
from types import SimpleNamespace

import pytest
import worker.__main__ as worker_main


class DummyClient:
    @staticmethod
    async def connect(*_args, **_kwargs):
        return object()


class DummyWorker:
    def __init__(self, *, run_immediate: bool = False) -> None:
        self.run_called = False
        self.shutdown_called = False
        self._run_immediate = run_immediate
        self._shutdown_event = asyncio.Event()

    async def run(self) -> None:
        self.run_called = True
        if self._run_immediate:
            return
        await self._shutdown_event.wait()

    async def shutdown(self) -> None:
        self.shutdown_called = True
        self._shutdown_event.set()


async def _noop_ensure_schedule(_client):
    return None


@pytest.mark.asyncio
async def test_main_triggers_shutdown_on_signal(monkeypatch):
    dummy_worker = DummyWorker()
    monkeypatch.setattr(worker_main, "Worker", lambda *args, **kwargs: dummy_worker)
    monkeypatch.setattr(worker_main, "Client", SimpleNamespace(connect=DummyClient.connect))
    monkeypatch.setattr(worker_main, "ensure_daily_refresh_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_daily_health_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_retry_schedule", _noop_ensure_schedule)

    loop = asyncio.get_running_loop()

    def add_signal_handler(_sig, callback, *args):
        callback(*args)

    monkeypatch.setattr(loop, "add_signal_handler", add_signal_handler)

    await worker_main.main()

    assert dummy_worker.run_called is True
    assert dummy_worker.shutdown_called is True


@pytest.mark.asyncio
async def test_main_exits_when_worker_finishes(monkeypatch):
    dummy_worker = DummyWorker(run_immediate=True)
    monkeypatch.setattr(worker_main, "Worker", lambda *args, **kwargs: dummy_worker)
    monkeypatch.setattr(worker_main, "Client", SimpleNamespace(connect=DummyClient.connect))
    monkeypatch.setattr(worker_main, "ensure_daily_refresh_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_daily_health_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_retry_schedule", _noop_ensure_schedule)

    loop = asyncio.get_running_loop()

    def add_signal_handler(_sig, _callback, *_args):
        return None

    monkeypatch.setattr(loop, "add_signal_handler", add_signal_handler)

    await worker_main.main()

    assert dummy_worker.run_called is True
    assert dummy_worker.shutdown_called is False


@pytest.mark.asyncio
async def test_main_uses_signal_fallback(monkeypatch):
    dummy_worker = DummyWorker(run_immediate=True)
    monkeypatch.setattr(worker_main, "Worker", lambda *args, **kwargs: dummy_worker)
    monkeypatch.setattr(worker_main, "Client", SimpleNamespace(connect=DummyClient.connect))
    monkeypatch.setattr(worker_main, "ensure_daily_refresh_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_daily_health_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_retry_schedule", _noop_ensure_schedule)

    loop = asyncio.get_running_loop()

    def add_signal_handler(*_args, **_kwargs):
        raise NotImplementedError

    captured = []

    def fake_signal(sig, _handler):
        captured.append(sig)

    monkeypatch.setattr(loop, "add_signal_handler", add_signal_handler)
    monkeypatch.setattr(worker_main.signal, "signal", fake_signal)

    await worker_main.main()

    assert captured


class RecordingWorkers:
    """A ``Worker`` stand-in that records each worker's queue and options."""

    def __init__(self) -> None:
        self.made: list[dict] = []

    def __call__(self, _client, **kwargs):
        self.made.append(kwargs)
        return DummyWorker(run_immediate=True)


async def _run_role(monkeypatch, role: str):
    from worker.queues import MATRIX_TASK_QUEUE

    workers = RecordingWorkers()
    schedules: list[str] = []

    async def refresh(_client):
        schedules.append("refresh")

    async def health(_client):
        schedules.append("health")

    async def retry(_client):
        schedules.append("retry")

    monkeypatch.setattr(worker_main.settings, "worker_role", role)
    monkeypatch.setattr(worker_main, "Worker", workers)
    monkeypatch.setattr(worker_main, "Client", SimpleNamespace(connect=DummyClient.connect))
    monkeypatch.setattr(worker_main, "ensure_daily_refresh_schedule", refresh)
    monkeypatch.setattr(worker_main, "ensure_daily_health_schedule", health)
    monkeypatch.setattr(worker_main, "ensure_retry_schedule", retry)
    loop = asyncio.get_running_loop()
    monkeypatch.setattr(loop, "add_signal_handler", lambda *_a, **_k: None)
    await worker_main.main()
    queues = [w["task_queue"] for w in workers.made]
    matrix = next((w for w in workers.made if w["task_queue"] == MATRIX_TASK_QUEUE), None)
    return queues, matrix, schedules


@pytest.mark.asyncio
async def test_the_default_role_serves_both_queues(monkeypatch):
    from worker.activities.fare_history import price_open_ticket_activity
    from worker.activities.matrix_pricing import load_leg_board_activity, price_multi_city_ticket_activity
    from worker.queues import MATRIX_TASK_QUEUE

    queues, matrix, schedules = await _run_role(monkeypatch, "all")
    assert queues == [worker_main.settings.temporal_task_queue, MATRIX_TASK_QUEUE]
    assert matrix["max_concurrent_activities"] == 4
    assert matrix["activities"] == [
        price_multi_city_ticket_activity,
        load_leg_board_activity,
        price_open_ticket_activity,
    ]
    assert "workflows" not in matrix and schedules == ["refresh", "health", "retry"]


@pytest.mark.asyncio
async def test_the_main_role_leaves_the_matrix_queue_alone(monkeypatch):
    queues, matrix, schedules = await _run_role(monkeypatch, "main")
    assert queues == [worker_main.settings.temporal_task_queue] and matrix is None
    assert schedules == ["refresh", "health", "retry"]


def test_a_legs_one_way_search_runs_on_the_main_queue(monkeypatch):
    """Beside the Matrix search on its own queue, not behind it."""
    from worker.activities.matrix_pricing import load_leg_board_one_way_activity

    workers = RecordingWorkers()
    monkeypatch.setattr(worker_main, "Worker", workers)
    worker_main._main_worker(SimpleNamespace())
    (main,) = workers.made
    assert load_leg_board_one_way_activity in main["activities"]


@pytest.mark.asyncio
async def test_the_matrix_role_serves_only_matrix_and_creates_no_schedules(monkeypatch):
    from worker.queues import MATRIX_TASK_QUEUE

    queues, matrix, schedules = await _run_role(monkeypatch, "matrix")
    assert queues == [MATRIX_TASK_QUEUE] and matrix["max_concurrent_activities"] == 4
    assert schedules == []


@pytest.mark.asyncio
async def test_main_workflows_include_the_leg_board(monkeypatch):
    from worker.workflows.leg_board import LegBoardWorkflow, LegOneWayWorkflow

    workers = RecordingWorkers()
    monkeypatch.setattr(worker_main.settings, "worker_role", "main")
    monkeypatch.setattr(worker_main, "Worker", workers)
    monkeypatch.setattr(worker_main, "Client", SimpleNamespace(connect=DummyClient.connect))
    monkeypatch.setattr(worker_main, "ensure_daily_refresh_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_daily_health_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_retry_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(asyncio.get_running_loop(), "add_signal_handler", lambda *_a, **_k: None)
    await worker_main.main()
    assert LegBoardWorkflow in workers.made[0]["workflows"]
    assert LegOneWayWorkflow in workers.made[0]["workflows"]


def test_the_fare_sweep_runs_on_the_main_queue(monkeypatch):
    from worker.activities.fare_history import price_more_returns_activity, price_open_ticket_activity
    from worker.workflows.fare_sweep import FareSweepWorkflow

    workers = RecordingWorkers()
    monkeypatch.setattr(worker_main, "Worker", workers)
    worker_main._main_worker(SimpleNamespace())
    (main,) = workers.made
    assert FareSweepWorkflow in main["workflows"] and price_more_returns_activity in main["activities"]
    assert price_open_ticket_activity not in main["activities"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("role", "process"), [("all", "vpt-worker"), ("main", "vpt-worker"), ("matrix", "vpt-worker-matrix")]
)
async def test_main_reports_metrics_under_its_own_process_name(monkeypatch, role, process):
    monkeypatch.setattr(worker_main, "Worker", lambda *args, **kwargs: DummyWorker(run_immediate=True))
    monkeypatch.setattr(worker_main, "Client", SimpleNamespace(connect=DummyClient.connect))
    monkeypatch.setattr(worker_main, "ensure_daily_refresh_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_daily_health_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_retry_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main.settings, "worker_role", role)
    started, stopped = [], []

    async def stop(task):
        stopped.append(task)

    monkeypatch.setattr(worker_main, "start_metrics", lambda name: started.append(name) or "task")
    monkeypatch.setattr(worker_main, "stop_metrics", stop)

    await worker_main.main()

    assert started == [process]
    assert stopped == ["task"]
