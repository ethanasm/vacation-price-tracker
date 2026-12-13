from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
from temporalio import workflow as temporal_workflow
from temporalio.client import WorkflowHistory
from temporalio.exceptions import ApplicationError
from temporalio.worker import Replayer
from temporalio.worker.workflow_sandbox import SandboxedWorkflowRunner, SandboxRestrictions
from worker.activities.notifications import (
    evaluate_notifications_activity,
    send_push_notification_activity,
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
from worker.workflows.price_check import PriceCheckWorkflow
from worker.workflows.refresh_all_trips import RefreshAllTripsWorkflow

FIXTURES = Path(__file__).parent / "fixtures"
# Captured before the autouse fixture below swaps it out.
_REAL_PATCHED = temporal_workflow.patched


@pytest.fixture(autouse=True)
def patch_ids(monkeypatch) -> list[str]:
    """Stand in for ``workflow.patched`` outside a Temporal event loop.

    These tests call ``run()`` directly, where the real ``patched`` raises.
    Defaults to the new-code path (what a fresh run sees); returns the list of
    patch ids the workflow asked about. A test can re-patch it to ``False`` to
    replay a pre-patch history.
    """
    import worker.workflows.price_check as price_check_module

    asked: list[str] = []

    def fake_patched(patch_id: str) -> bool:
        asked.append(patch_id)
        return True

    monkeypatch.setattr(price_check_module.workflow, "patched", fake_patched)
    return asked


@pytest.fixture(autouse=True)
def admitted_by_default(monkeypatch):
    """Admit every price check unless a test installs its own gate.

    The fakes below fail on an activity they do not expect, and the budget gate
    is not what most of them are about. The gate has its own tests at the end.
    """
    import worker.workflows.price_check as price_check_module

    async def admitted(_trip, _trip_id):
        return None

    monkeypatch.setattr(price_check_module, "_skip_for_budget", admitted)


@pytest.mark.asyncio
async def test_price_check_workflow_persists_partial_snapshot_when_one_side_fails(monkeypatch):
    """A partial fetch failure still saves a snapshot from the side that succeeded."""
    import worker.workflows.price_check as price_check_module

    trip = {
        "trip_id": "trip-123",
        "track_flights": True,
        "track_hotels": True,
        "flight_prefs": {"airlines": []},
        "hotel_prefs": {"preferred_room_types": [], "preferred_views": []},
    }
    flight_result = {"offers": [{"price": "100"}], "raw": {"ok": True}, "error": None}
    captured = {}

    async def fake_execute_activity(activity, *args, **_kwargs):
        if activity is load_trip_details:
            return trip
        if activity is fetch_flights_activity:
            return flight_result
        if activity is fetch_hotels_activity:
            raise ValueError("boom")
        if activity is fetch_route_insights_activity:
            return None
        if activity is filter_results_activity:
            captured["filter"] = args[0]
            return {"flights": [{"price": "100"}], "hotels": [], "raw_data": {"ok": True}}
        if activity is save_snapshot_activity:
            captured["save"] = args[0]
            return "snapshot-partial"
        if activity is evaluate_notifications_activity:
            captured["evaluate"] = args[0]
            return False
        if activity is send_push_notification_activity:
            return 0
        raise AssertionError("Unexpected activity")

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", fake_execute_activity)

    result = await PriceCheckWorkflow().run("trip-123")

    assert result["success"] is True
    assert result["snapshot_id"] == "snapshot-partial"
    # Flights succeeded; hotels degraded to an empty result carrying the error.
    assert captured["filter"]["flight_result"] == flight_result
    assert captured["filter"]["hotel_result"]["offers"] == []
    assert "boom" in captured["filter"]["hotel_result"]["error"]
    assert result["flight_error"] is None
    assert result["hotel_error"] is not None and "boom" in result["hotel_error"]


@pytest.mark.asyncio
async def test_price_check_workflow_fails_and_skips_snapshot_when_all_fetches_fail(monkeypatch):
    """When every tracked fetch fails, the workflow fails and saves no snapshot."""
    import worker.workflows.price_check as price_check_module

    trip = {
        "trip_id": "trip-123",
        "track_flights": True,
        "track_hotels": True,
        "flight_prefs": {"airlines": []},
        "hotel_prefs": {"preferred_room_types": [], "preferred_views": []},
    }
    save_called = False

    async def fake_execute_activity(activity, *_args, **_kwargs):
        nonlocal save_called
        if activity is load_trip_details:
            return trip
        if activity is fetch_flights_activity:
            raise ValueError("flights-boom")
        if activity is fetch_hotels_activity:
            raise ValueError("hotels-boom")
        if activity is fetch_route_insights_activity:
            return {"price_level": "low"}
        if activity is filter_results_activity:
            raise AssertionError("filter_results_activity must not run when all fetches failed")
        if activity is save_snapshot_activity:
            save_called = True
            raise AssertionError("save_snapshot_activity must not run when all fetches failed")
        raise AssertionError("Unexpected activity")

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", fake_execute_activity)

    with pytest.raises(ApplicationError, match="All upstream fetches failed"):
        await PriceCheckWorkflow().run("trip-123")

    assert save_called is False


@pytest.mark.asyncio
async def test_refresh_all_trips_workflow(monkeypatch):
    import worker.workflows.refresh_all_trips as refresh_module

    trip_ids = ["trip-1", "trip-2", "trip-3"]
    called_ids: list[str] = []
    released: list[list[str]] = []

    async def fake_execute_activity(activity, *_args, **kwargs):
        if activity is refresh_module.release_refresh_lock:
            released.append(kwargs["args"])
            return True
        if activity is refresh_module.clear_refresh_lock:
            raise AssertionError("new runs release the lock by owner")
        return trip_ids

    async def fake_execute_child_workflow(_name, trip_id, *, id=None):
        called_ids.append(id or "")
        if trip_id == "trip-2":
            raise RuntimeError("fail")
        return {"success": True}

    monkeypatch.setattr(refresh_module.workflow, "execute_activity", fake_execute_activity)
    monkeypatch.setattr(refresh_module.workflow, "execute_child_workflow", fake_execute_child_workflow)
    monkeypatch.setattr(
        refresh_module.workflow, "info", lambda: SimpleNamespace(run_id="run-1", workflow_id="refresh-abc")
    )

    workflow = RefreshAllTripsWorkflow()
    result = await workflow.run("user-1")

    # The lock is released only for this run's own id.
    assert released == [["user-1", "refresh-abc"]]
    assert result["total"] == 3
    assert result["successful"] == 2
    assert result["failed"] == 1
    assert all("run-1" in call_id for call_id in called_ids)

    progress = workflow.refresh_progress()
    assert progress["total"] == 3
    assert progress["completed"] == 3
    assert progress["failed"] == 1


@pytest.mark.asyncio
async def test_refresh_all_trips_returns_empty(monkeypatch):
    import worker.workflows.refresh_all_trips as refresh_module

    cleared: list[str] = []

    async def fake_execute_activity(activity, *args, **_kwargs):
        if activity is refresh_module.clear_refresh_lock:
            cleared.append(args[0])
        return []

    monkeypatch.setattr(refresh_module.workflow, "execute_activity", fake_execute_activity)
    # A run recorded before the patch replays the unconditional clear.
    monkeypatch.setattr(refresh_module.workflow, "patched", lambda _patch_id: False)

    workflow = RefreshAllTripsWorkflow()
    result = await workflow.run("user-2")

    assert result == {"total": 0, "successful": 0, "failed": 0}
    assert cleared == ["user-2"]


@pytest.mark.asyncio
async def test_price_check_workflow_skips_flights_when_track_flights_false(monkeypatch):
    import worker.workflows.price_check as price_check_module

    trip = {
        "trip_id": "trip-no-flights",
        "track_flights": False,
        "track_hotels": True,
        "flight_prefs": {"airlines": []},
        "hotel_prefs": {"city": "Downtown Orlando", "preferred_room_types": [], "preferred_views": []},
    }
    hotel_result = {"offers": [{"price": "200"}], "raw": {"ok": True}, "error": None}
    filtered = {"flights": [], "hotels": [{"price": "200"}], "raw_data": {"ok": True}}
    hotels_called = 0

    async def fake_execute_activity(activity, *args, **_kwargs):
        nonlocal hotels_called
        if activity is load_trip_details:
            return trip
        if activity is fetch_flights_activity:
            raise AssertionError("fetch_flights_activity should not be called when track_flights=False")
        if activity is fetch_hotels_activity:
            hotels_called += 1
            return hotel_result
        if activity is filter_results_activity:
            payload = args[0]
            # Flights are skipped, so normalized_flight should be the 'skipped' sentinel
            assert payload["flight_result"]["raw"].get("status") == "skipped"
            assert payload["hotel_result"] == hotel_result
            return filtered
        if activity is save_snapshot_activity:
            return "snapshot-no-flights"
        if activity is evaluate_notifications_activity:
            return False
        if activity is send_push_notification_activity:
            return 0
        raise AssertionError(f"Unexpected activity: {activity}")

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", fake_execute_activity)

    result = await PriceCheckWorkflow().run("trip-no-flights")

    assert result["success"] is True
    assert result["snapshot_id"] == "snapshot-no-flights"
    assert hotels_called == 1
    assert result["flight_error"] is None


@pytest.mark.asyncio
async def test_price_check_workflow_returns_early_when_nothing_was_saved(monkeypatch):
    """Nothing left to track: no fetches, no snapshot, so no notifications or push."""
    import worker.workflows.price_check as price_check_module

    trip = {
        "trip_id": "trip-booked",
        "track_flights": False,
        "track_hotels": False,
        "flight_prefs": {"airlines": []},
        "hotel_prefs": None,
    }
    called: list = []

    async def fake_execute_activity(activity, *args, **_kwargs):
        called.append(activity)
        if activity is load_trip_details:
            return trip
        if activity is filter_results_activity:
            return {"flights": [], "hotels": [], "raw_data": {}}
        if activity is save_snapshot_activity:
            return None
        raise AssertionError(f"Unexpected activity: {activity}")

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", fake_execute_activity)

    result = await PriceCheckWorkflow().run("trip-booked")

    assert result == {"success": True, "snapshot_id": None, "flight_error": None, "hotel_error": None}
    assert called == [load_trip_details, filter_results_activity, save_snapshot_activity]


@pytest.mark.asyncio
async def test_price_check_workflow_skips_hotels_when_track_hotels_false(monkeypatch):
    import worker.workflows.price_check as price_check_module

    trip = {
        "trip_id": "trip-no-hotels",
        "track_flights": True,
        "track_hotels": False,
        "flight_prefs": {"airlines": []},
        "hotel_prefs": None,
    }
    flight_result = {"offers": [{"price": "100"}], "raw": {"ok": True}, "error": None}
    filtered = {"flights": [{"price": "100"}], "hotels": [], "raw_data": {"ok": True}}
    flights_called = 0

    async def fake_execute_activity(activity, *args, **_kwargs):
        nonlocal flights_called
        if activity is load_trip_details:
            return trip
        if activity is fetch_flights_activity:
            flights_called += 1
            return flight_result
        if activity is fetch_hotels_activity:
            raise AssertionError("fetch_hotels_activity should not be called when track_hotels=False")
        if activity is fetch_route_insights_activity:
            return None
        if activity is filter_results_activity:
            payload = args[0]
            assert payload["flight_result"] == flight_result
            assert payload["hotel_result"]["raw"].get("status") == "skipped"
            return filtered
        if activity is save_snapshot_activity:
            return "snapshot-no-hotels"
        if activity is evaluate_notifications_activity:
            return False
        if activity is send_push_notification_activity:
            return 0
        raise AssertionError(f"Unexpected activity: {activity}")

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", fake_execute_activity)

    result = await PriceCheckWorkflow().run("trip-no-hotels")

    assert result["success"] is True
    assert result["snapshot_id"] == "snapshot-no-hotels"
    assert flights_called == 1
    assert result["hotel_error"] is None


# ---------------------------------------------------------------------------
# Route insights
# ---------------------------------------------------------------------------

_INSIGHTS = {"price_level": "low", "typical_low": 700, "typical_high": 950, "history": []}


def _route_insights_trip(**overrides) -> dict:
    trip = {
        "trip_id": "trip-insights",
        "track_flights": True,
        "track_hotels": True,
        "flight_prefs": {"airlines": []},
        "hotel_prefs": {"preferred_room_types": [], "preferred_views": []},
    }
    trip.update(overrides)
    return trip


def _fake_activities(trip: dict, captured: dict, insights_behavior):
    """Build an ``execute_activity`` fake; ``insights_behavior`` is awaited for insights."""
    flight_result = {"offers": [{"price": "100"}], "raw": {"ok": True}, "error": None}
    hotel_result = {"offers": [{"price": "200"}], "raw": {"ok": True}, "error": None}

    async def fake_execute_activity(activity, *args, **kwargs):
        if activity is load_trip_details:
            return trip
        if activity is fetch_flights_activity:
            return flight_result
        if activity is fetch_hotels_activity:
            return hotel_result
        if activity is fetch_route_insights_activity:
            captured["insights_calls"] = captured.get("insights_calls", 0) + 1
            captured["insights_kwargs"] = kwargs
            return await insights_behavior()
        if activity is filter_results_activity:
            return {"flights": [{"price": "100"}], "hotels": [{"price": "200"}], "raw_data": {}}
        if activity is save_snapshot_activity:
            captured["save"] = args[0]
            return "snapshot-insights"
        if activity is evaluate_notifications_activity:
            return False
        if activity is send_push_notification_activity:
            return 0
        raise AssertionError(f"Unexpected activity: {activity}")

    return fake_execute_activity


@pytest.mark.asyncio
async def test_price_check_saves_route_insights(monkeypatch, patch_ids):
    import worker.workflows.price_check as price_check_module

    async def insights_ok():
        return _INSIGHTS

    captured: dict = {}
    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _fake_activities(_route_insights_trip(), captured, insights_ok),
    )

    result = await PriceCheckWorkflow().run("trip-insights")

    assert result["success"] is True
    assert patch_ids == ["route-insights-v1"]
    assert captured["insights_calls"] == 1
    assert captured["save"]["route_insights"] == _INSIGHTS
    # Best-effort side request: one attempt, and a timeout wide enough to cover
    # the client's own retry loop.
    kwargs = captured["insights_kwargs"]
    assert kwargs["retry_policy"].maximum_attempts == 1
    assert kwargs["start_to_close_timeout"].total_seconds() >= 30


@pytest.mark.asyncio
async def test_price_check_route_insights_failure_still_saves_snapshot(monkeypatch):
    import worker.workflows.price_check as price_check_module

    async def insights_fail():
        raise RuntimeError("activity timed out")

    captured: dict = {}
    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _fake_activities(_route_insights_trip(), captured, insights_fail),
    )

    result = await PriceCheckWorkflow().run("trip-insights")

    assert result["success"] is True
    assert result["snapshot_id"] == "snapshot-insights"
    assert result["flight_error"] is None
    assert captured["save"]["route_insights"] is None


@pytest.mark.asyncio
async def test_price_check_route_insights_failure_log_keeps_input_out_of_message(monkeypatch, caplog):
    """The failure is logged as structured fields; the message itself never
    echoes the workflow input or the exception text (CWE-117)."""
    import logging

    import worker.workflows.price_check as price_check_module

    async def insights_fail():
        raise RuntimeError("activity timed out\nforged line")

    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _fake_activities(_route_insights_trip(), {}, insights_fail),
    )

    with caplog.at_level(logging.WARNING):
        await PriceCheckWorkflow().run("trip-insights\nforged")

    [record] = [r for r in caplog.records if getattr(r, "event", None) == "workflow.price_check.route_insights_failed"]
    assert record.trip_id == "trip-insights\nforged"
    assert record.error_type == "RuntimeError"
    assert "forged" not in record.getMessage()


@pytest.mark.asyncio
async def test_price_check_route_insights_runs_concurrently_with_fetches(monkeypatch):
    """The insights call overlaps the flight fetch instead of queueing behind it.

    Each side waits for the other to have started; run sequentially, the first
    one would time out waiting.
    """
    import worker.workflows.price_check as price_check_module

    flights_started = asyncio.Event()
    insights_started = asyncio.Event()
    captured: dict = {}
    trip = _route_insights_trip(track_hotels=False, hotel_prefs=None)

    async def insights_waits_for_flights():
        insights_started.set()
        await asyncio.wait_for(flights_started.wait(), timeout=1)
        return _INSIGHTS

    base_fake = _fake_activities(trip, captured, insights_waits_for_flights)

    async def fake_execute_activity(activity, *args, **kwargs):
        if activity is fetch_flights_activity:
            flights_started.set()
            await asyncio.wait_for(insights_started.wait(), timeout=1)
        return await base_fake(activity, *args, **kwargs)

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", fake_execute_activity)

    result = await PriceCheckWorkflow().run("trip-insights")

    assert result["flight_error"] is None
    assert captured["save"]["route_insights"] == _INSIGHTS


@pytest.mark.asyncio
async def test_price_check_route_insights_skipped_for_hotel_only_trip(monkeypatch):
    import worker.workflows.price_check as price_check_module

    async def insights_ok():
        return _INSIGHTS

    captured: dict = {}
    trip = _route_insights_trip(track_flights=False)
    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _fake_activities(trip, captured, insights_ok),
    )

    await PriceCheckWorkflow().run("trip-insights")

    assert "insights_calls" not in captured
    assert captured["save"]["route_insights"] is None


@pytest.mark.asyncio
async def test_price_check_route_insights_not_fetched_when_replaying_pre_patch_history(
    monkeypatch,
):
    """A run started before the patch replays without the insights activity."""
    import worker.workflows.price_check as price_check_module

    async def insights_ok():
        return _INSIGHTS

    captured: dict = {}
    monkeypatch.setattr(price_check_module.workflow, "patched", lambda _patch_id: False)
    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _fake_activities(_route_insights_trip(), captured, insights_ok),
    )

    result = await PriceCheckWorkflow().run("trip-insights")

    assert result["success"] is True
    assert "insights_calls" not in captured
    assert captured["save"]["route_insights"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "history_file",
    [
        # Recorded from the workflow as it was before route insights: flights,
        # hotels, filter, save. Replaying it without the `route-insights-v1`
        # guard fails with a nondeterminism error (insights command vs the
        # recorded filter_results_activity).
        "price_check_history_pre_route_insights.json",
        # Recorded from the patched workflow: marker, then flights, hotels and
        # insights scheduled in the same workflow task.
        "price_check_history_route_insights_v1.json",
    ],
)
async def test_price_check_route_insights_replays_recorded_history(monkeypatch, history_file):
    """Real Temporal replay (no server): the patch keeps both histories deterministic.

    Histories were recorded against a Temporal dev server with stub activities.
    """
    import worker.workflows.price_check as price_check_module

    monkeypatch.setattr(price_check_module.workflow, "patched", _REAL_PATCHED)
    history = WorkflowHistory.from_json(
        "price-check-replay", (FIXTURES / history_file).read_text()
    )
    runner = SandboxedWorkflowRunner(
        restrictions=SandboxRestrictions.default.with_passthrough_modules(
            "app", "sqlmodel", "sqlalchemy"
        )
    )

    await Replayer(workflows=[PriceCheckWorkflow], workflow_runner=runner).replay_workflow(
        history
    )


# --- The owner's budget gate -------------------------------------------------


def _gated_run(monkeypatch, admission, *, patched=True):
    """Run the workflow with the real gate; returns the activities it executed."""
    import worker.workflows.price_check as price_check_module

    monkeypatch.undo()
    called: list = []
    trip = {
        "trip_id": "trip-gated",
        "user_id": "owner-1",
        "track_flights": False,
        "track_hotels": False,
        "flight_prefs": {"airlines": []},
        "hotel_prefs": None,
    }

    async def fake_execute_activity(activity, *args, **_kwargs):
        called.append(activity)
        if activity is load_trip_details:
            return trip
        if activity is admit_price_check_activity:
            assert args[0] == trip
            return admission
        if activity is filter_results_activity:
            return {"flights": [], "hotels": [], "raw_data": {}}
        if activity is save_snapshot_activity:
            return None
        raise AssertionError(f"Unexpected activity: {activity}")

    monkeypatch.setattr(price_check_module.workflow, "patched", lambda _patch_id: patched)
    monkeypatch.setattr(price_check_module.workflow, "execute_activity", fake_execute_activity)
    return called


@pytest.mark.asyncio
async def test_price_check_skips_when_the_owner_is_out_of_budget(monkeypatch):
    """No fetch, no snapshot, no notification: the check is skipped for the day."""
    called = _gated_run(monkeypatch, {"admitted": False, "reason": "provider_budget"})

    result = await PriceCheckWorkflow().run("trip-gated")

    assert result == {
        "success": False,
        "snapshot_id": None,
        "flight_error": None,
        "hotel_error": None,
        "skipped": "provider_budget",
    }
    assert called == [load_trip_details, admit_price_check_activity]


@pytest.mark.asyncio
async def test_price_check_runs_when_the_owner_is_admitted(monkeypatch):
    called = _gated_run(monkeypatch, {"admitted": True, "reason": None})

    result = await PriceCheckWorkflow().run("trip-gated")

    assert result["success"] is True and "skipped" not in result
    assert called[:2] == [load_trip_details, admit_price_check_activity]
    assert save_snapshot_activity in called


@pytest.mark.asyncio
async def test_price_check_gate_is_not_scheduled_when_replaying_a_pre_gate_history(monkeypatch):
    """A run recorded before the gate existed replays without the admit activity."""
    called = _gated_run(monkeypatch, {"admitted": False, "reason": "provider_budget"}, patched=False)

    result = await PriceCheckWorkflow().run("trip-gated")

    assert result["success"] is True
    assert admit_price_check_activity not in called
