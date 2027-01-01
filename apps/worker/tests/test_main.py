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
    monkeypatch.setattr(worker_main, "ensure_recheck_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_chat_records_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_reminders_schedule", _noop_ensure_schedule)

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
    monkeypatch.setattr(worker_main, "ensure_recheck_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_chat_records_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_reminders_schedule", _noop_ensure_schedule)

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
    monkeypatch.setattr(worker_main, "ensure_recheck_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_chat_records_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_reminders_schedule", _noop_ensure_schedule)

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


@pytest.mark.asyncio
async def test_main_reports_metrics_under_its_own_process_name(monkeypatch):
    monkeypatch.setattr(worker_main, "Worker", lambda *args, **kwargs: DummyWorker(run_immediate=True))
    monkeypatch.setattr(worker_main, "Client", SimpleNamespace(connect=DummyClient.connect))
    monkeypatch.setattr(worker_main, "ensure_daily_refresh_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_daily_health_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_retry_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_recheck_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_chat_records_schedule", _noop_ensure_schedule)
    monkeypatch.setattr(worker_main, "ensure_reminders_schedule", _noop_ensure_schedule)
    started, stopped = [], []

    async def stop(task):
        stopped.append(task)

    monkeypatch.setattr(worker_main, "start_metrics", lambda name: started.append(name) or "task")
    monkeypatch.setattr(worker_main, "stop_metrics", stop)

    await worker_main.main()

    assert started == ["vpt-worker"]
    assert stopped == ["task"]


def test_the_worker_serves_the_sweep_with_the_price_checks(monkeypatch):
    from worker.activities.fare_history import price_more_combinations_activity, sweep_should_wait_activity
    from worker.activities.ticket_pricing import price_ticket_activity
    from worker.workflows.fare_sweep import FareSweepWorkflow

    workers = RecordingWorkers()
    monkeypatch.setattr(worker_main, "Worker", workers)
    worker_main._worker(SimpleNamespace())
    (main,) = workers.made
    assert main["task_queue"] == worker_main.settings.temporal_task_queue
    assert FareSweepWorkflow in main["workflows"]
    assert {price_more_combinations_activity, sweep_should_wait_activity, price_ticket_activity} <= set(main["activities"])
