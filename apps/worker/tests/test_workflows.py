from __future__ import annotations

import asyncio
import logging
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
    assert result["priced"] is True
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
async def test_refresh_all_counts_priced_and_skipped_trips(monkeypatch):
    """A finished check is not always a priced trip: it may be out of budget or have nothing to price."""
    import worker.workflows.refresh_all_trips as refresh_module

    results = {
        "priced": {"success": True, "snapshot_id": "s-1", "priced": True},
        "older-worker": {"success": True, "snapshot_id": "s-2"},
        "no-fares": {"success": True, "snapshot_id": "s-3", "priced": False},
        "nothing-tracked": {"success": True, "snapshot_id": None},
        "out-of-budget": {"success": False, "snapshot_id": None, "skipped": "provider_budget"},
    }

    async def fake_execute_activity(activity, *_args, **_kwargs):
        return list(results) if activity is refresh_module.get_active_trips else True

    async def fake_execute_child_workflow(_name, trip_id, *, id=None):
        return results[trip_id]

    monkeypatch.setattr(refresh_module.workflow, "execute_activity", fake_execute_activity)
    monkeypatch.setattr(refresh_module.workflow, "execute_child_workflow", fake_execute_child_workflow)
    monkeypatch.setattr(refresh_module.workflow, "info", lambda: SimpleNamespace(run_id="r", workflow_id="w"))

    result = await RefreshAllTripsWorkflow().run("user-1")
    assert result == {"total": 5, "successful": 5, "failed": 0, "priced": 2, "empty": 1, "skipped": 1}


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

    assert result == {"total": 0, "successful": 0, "failed": 0, "priced": 0, "empty": 0, "skipped": 0}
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

    assert result == {"success": True, "snapshot_id": None, "flight_error": None, "hotel_error": None, "priced": False}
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
    history = WorkflowHistory.from_json("price-check-replay", (FIXTURES / history_file).read_text())
    runner = SandboxedWorkflowRunner(
        restrictions=SandboxRestrictions.default.with_passthrough_modules("app", "sqlmodel", "sqlalchemy")
    )

    await Replayer(workflows=[PriceCheckWorkflow], workflow_runner=runner).replay_workflow(history)


# ---------------------------------------------------------------------------
# Per-ticket pricing (ticket-pricing-v1)
# ---------------------------------------------------------------------------


def _ticket(ticket_id: str, kind: str = "one_way") -> dict:
    leg = {
        "leg_id": f"{ticket_id}-leg",
        "position": 0,
        "origin": "SFO",
        "destination": "NRT",
        "depart_date": "2027-05-04",
        "picked_key": "2027-05-04:UA837" if ticket_id == "t-2" else None,
    }
    return {"ticket_id": ticket_id, "kind": kind, "legs": [leg]}


def _ticket_trip(basis_key: str = "a", **overrides) -> dict:
    trip = _route_insights_trip(
        trip_id="trip-tickets",
        pricing_path="legs",
        tickets=[_ticket("t-1"), _ticket("t-2")],
        flight_basis_key=basis_key,
        excluded_flight_keys=[],
    )
    trip.update(overrides)
    return trip


def _ticket_result(ticket_id: str, status: str = "ok", provider: str | None = "kiwi") -> dict:
    priced = status == "ok"
    return {
        "ticket_id": ticket_id,
        "price": "700.00" if priced else None,
        "basis": "cheapest",
        "picks_key": "",
        "cheapest_price": "700.00" if priced else None,
        "provider": provider if priced else None,
        "status": status,
        "boards": [{"leg_id": "l", "offers": [{"key": "k"}, {"key": "j"}]}] if priced else [],
    }


class _TicketActivities:
    """``execute_activity`` fake for the ticket path; records into ``captured``."""

    def __init__(self, trips, captured, ticket_status, hotel_error):
        from worker.activities.ticket_pricing import price_ticket_activity

        self.loads = iter(trips)
        self.captured = captured
        self.ticket_status = ticket_status
        self.hotel_error = hotel_error
        for key in ("tickets", "saves", "evaluations", "filters"):
            captured.setdefault(key, [])
        captured.setdefault("hotels", 0)
        self.handlers = {
            load_trip_details: lambda *_a, **_k: next(self.loads),
            fetch_flights_activity: self.flights,
            price_ticket_activity: self.ticket,
            fetch_hotels_activity: self.hotels,
            fetch_route_insights_activity: lambda *_a, **_k: None,
            filter_results_activity: self.filter_results,
            save_snapshot_activity: self.save,
            evaluate_notifications_activity: self.evaluate,
            send_push_notification_activity: lambda *_a, **_k: 0,
        }

    async def __call__(self, activity, *args, **kwargs):
        return self.handlers[activity](*args, **kwargs)

    def flights(self, *_args, **_kwargs):
        raise AssertionError("the trip-level flight fetch must not run on the ticket path")

    def ticket(self, payload, **kwargs):
        ticket_id = payload["ticket"]["ticket_id"]
        self.captured["tickets"].append((payload["trip"]["flight_basis_key"], ticket_id))
        self.captured["ticket_kwargs"] = kwargs
        status = self.ticket_status(ticket_id)
        if status == "raise":
            raise ApplicationError("budget", non_retryable=True)
        return _ticket_result(ticket_id, status)

    def hotels(self, *_args, **_kwargs):
        self.captured["hotels"] += 1
        if self.hotel_error:
            raise ValueError(self.hotel_error)
        return {"offers": [{"price": "200"}], "raw": {"ok": True}, "error": None}

    def filter_results(self, payload, **_kwargs):
        self.captured["filters"].append(payload)
        return {"flights": [], "hotels": [{"price": "200"}], "raw_data": {}}

    def save(self, payload, **_kwargs):
        self.captured["saves"].append(payload)
        return f"snap-{len(self.captured['saves'])}"

    def evaluate(self, snapshot_id, **_kwargs):
        self.captured["evaluations"].append(snapshot_id)
        return False


def _ticket_activities(trips: list[dict], captured: dict, ticket_status=lambda _t: "ok", hotel_error=None):
    return _TicketActivities(trips, captured, ticket_status, hotel_error)


@pytest.mark.asyncio
async def test_workflow_prices_each_ticket_and_skips_the_old_fetch(monkeypatch, patch_ids):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trip = _ticket_trip()
    monkeypatch.setattr(price_check_module.workflow, "execute_activity", _ticket_activities([trip, trip], captured))

    result = await PriceCheckWorkflow().run("trip-tickets")

    assert result["success"] is True and result["snapshot_id"] == "snap-1"
    assert captured["tickets"] == [("a", "t-1"), ("a", "t-2")]
    assert captured["hotels"] == 1
    assert "ticket-pricing-v1" in patch_ids
    timeout = captured["ticket_kwargs"]["start_to_close_timeout"]
    assert timeout.total_seconds() == 90
    assert captured["ticket_kwargs"]["retry_policy"].maximum_attempts == 1
    flight_result = captured["filters"][0]["flight_result"]
    assert flight_result["offers"] == [] and flight_result["error"] is None
    assert flight_result["raw"] == {"provider": "kiwi", "total_results": 4}
    save = captured["saves"][0]
    assert [r["ticket_id"] for r in save["ticket_results"]] == ["t-1", "t-2"]
    assert save["flight_basis_key"] == "a"
    assert captured["evaluations"] == ["snap-1"]


@pytest.mark.asyncio
async def test_workflow_names_mixed_providers(monkeypatch):
    import worker.workflows.price_check as price_check_module
    from worker.activities.ticket_pricing import price_ticket_activity

    captured: dict = {}
    trip = _ticket_trip()
    base = _ticket_activities([trip, trip], captured)

    async def fake(activity, *args, **kwargs):
        if activity is price_ticket_activity:
            ticket_id = args[0]["ticket"]["ticket_id"]
            return _ticket_result(ticket_id, provider="kiwi" if ticket_id == "t-1" else "fast_flights")
        return await base(activity, *args, **kwargs)

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", fake)
    await PriceCheckWorkflow().run("trip-tickets")
    assert captured["filters"][0]["flight_result"]["raw"]["provider"] == "mixed"


@pytest.mark.asyncio
async def test_workflow_saves_the_hotel_side_when_every_ticket_failed(monkeypatch):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trip = _ticket_trip()
    statuses = {"t-1": "failed", "t-2": "raise"}
    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _ticket_activities([trip, trip], captured, ticket_status=statuses.get),
    )

    result = await PriceCheckWorkflow().run("trip-tickets")

    assert result["snapshot_id"] == "snap-1"
    assert result["flight_error"] and result["hotel_error"] is None
    flight_result = captured["filters"][0]["flight_result"]
    assert flight_result["error"] and flight_result["offers"] == []
    results = captured["saves"][0]["ticket_results"]
    assert [r["status"] for r in results] == ["failed", "failed"]
    assert results[1]["picks_key"] == "2027-05-04:UA837"  # the raised one keeps its pick


@pytest.mark.asyncio
async def test_workflow_fails_when_tickets_and_hotel_all_fail(monkeypatch):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trip = _ticket_trip()
    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _ticket_activities([trip], captured, ticket_status=lambda _t: "failed", hotel_error="hotels-boom"),
    )
    with pytest.raises(ApplicationError, match="All upstream fetches failed"):
        await PriceCheckWorkflow().run("trip-tickets")
    assert captured["saves"] == []


@pytest.mark.asyncio
async def test_workflow_one_ticket_failing_keeps_the_flight_side(monkeypatch):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trip = _ticket_trip()
    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _ticket_activities([trip, trip], captured, ticket_status=lambda t: "failed" if t == "t-2" else "ok"),
    )
    result = await PriceCheckWorkflow().run("trip-tickets")
    assert result["flight_error"] is None


@pytest.mark.asyncio
async def test_workflow_reprices_when_basis_key_changed_during_run(monkeypatch):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trips = [_ticket_trip("a"), _ticket_trip("b"), _ticket_trip("b")]
    monkeypatch.setattr(price_check_module.workflow, "execute_activity", _ticket_activities(trips, captured))

    result = await PriceCheckWorkflow().run("trip-tickets")

    assert [key for key, _ in captured["tickets"]] == ["a", "a", "b", "b"]
    assert [s["flight_basis_key"] for s in captured["saves"]] == ["a", "b"]
    assert captured["hotels"] == 1
    assert captured["saves"][1]["hotels"] == [{"price": "200"}]
    assert captured["evaluations"] == ["snap-2"] and result["snapshot_id"] == "snap-2"


@pytest.mark.asyncio
async def test_workflow_stops_repricing_after_the_pass_limit(monkeypatch):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trips = [_ticket_trip(k) for k in ("a", "b", "c", "d", "e")]
    monkeypatch.setattr(price_check_module.workflow, "execute_activity", _ticket_activities(trips, captured))
    await PriceCheckWorkflow().run("trip-tickets")
    assert [s["flight_basis_key"] for s in captured["saves"]] == ["a", "b", "c"]
    assert captured["evaluations"] == ["snap-3"]


@pytest.mark.asyncio
async def test_workflow_stops_repricing_when_flights_are_no_longer_on_the_ticket_path(monkeypatch):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trips = [_ticket_trip("a"), _ticket_trip("b", pricing_path="legacy")]
    monkeypatch.setattr(price_check_module.workflow, "execute_activity", _ticket_activities(trips, captured))
    await PriceCheckWorkflow().run("trip-tickets")
    assert len(captured["saves"]) == 1


@pytest.mark.asyncio
async def test_workflow_uses_the_old_fetch_before_the_patch(monkeypatch):
    import worker.workflows.price_check as price_check_module

    monkeypatch.setattr(price_check_module.workflow, "patched", lambda patch_id: patch_id != "ticket-pricing-v1")
    captured: dict = {}
    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _fake_activities(_ticket_trip(), captured, lambda: _none()),
    )
    result = await PriceCheckWorkflow().run("trip-tickets")
    assert result["snapshot_id"] == "snapshot-insights"
    assert "ticket_results" not in captured["save"]


@pytest.mark.asyncio
async def test_workflow_legacy_trips_never_ask_about_the_patch(monkeypatch, patch_ids):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trip = _route_insights_trip(pricing_path="legacy")
    monkeypatch.setattr(
        price_check_module.workflow, "execute_activity", _fake_activities(trip, captured, lambda: _none())
    )
    await PriceCheckWorkflow().run("trip-insights")
    assert "ticket-pricing-v1" not in patch_ids


async def _none():
    return None


@pytest.mark.asyncio
async def test_workflow_reprice_with_every_ticket_failing_still_saves(monkeypatch):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trips = [_ticket_trip("a"), _ticket_trip("b"), _ticket_trip("b")]
    calls = {"n": 0}

    def status(_ticket_id):
        calls["n"] += 1
        return "ok" if calls["n"] <= 2 else "failed"

    monkeypatch.setattr(
        price_check_module.workflow, "execute_activity", _ticket_activities(trips, captured, ticket_status=status)
    )
    result = await PriceCheckWorkflow().run("trip-tickets")
    assert len(captured["saves"]) == 2
    assert captured["filters"][1]["flight_result"]["error"]
    assert [r["status"] for r in captured["saves"][1]["ticket_results"]] == ["failed", "failed"]
    assert result["flight_error"] and result["snapshot_id"] == "snap-2"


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


# ---------------------------------------------------------------------------
# Multi-city tickets on the Matrix queue; the paused path; leg boards
# ---------------------------------------------------------------------------


def _multi_city_activities(trips, captured, multi_city_status="ok"):
    from worker.activities.matrix_pricing import price_multi_city_ticket_activity

    base = _ticket_activities(trips, captured)
    captured.setdefault("matrix", [])
    captured.setdefault("insights", 0)

    def matrix(payload, **kwargs):
        captured["matrix"].append((payload["ticket"]["ticket_id"], kwargs))
        if multi_city_status == "raise":
            raise ApplicationError("budget", non_retryable=True)
        return _ticket_result(payload["ticket"]["ticket_id"], multi_city_status, provider="ita_matrix")

    def insights(*_args, **_kwargs):
        captured["insights"] += 1

    base.handlers[price_multi_city_ticket_activity] = matrix
    base.handlers[fetch_route_insights_activity] = insights
    return base


@pytest.mark.asyncio
async def test_workflow_routes_multi_city_to_the_matrix_queue(monkeypatch, patch_ids):
    import worker.workflows.price_check as price_check_module
    from worker.queues import MATRIX_TASK_QUEUE

    captured: dict = {}
    trip = _ticket_trip(tickets=[_ticket("t-1", "multi_city"), _ticket("t-2")])
    monkeypatch.setattr(price_check_module.workflow, "execute_activity", _multi_city_activities([trip, trip], captured))

    result = await PriceCheckWorkflow().run("trip-tickets")

    assert result["snapshot_id"] == "snap-1"
    ((ticket_id, kwargs),) = captured["matrix"]
    assert ticket_id == "t-1" and kwargs["task_queue"] == MATRIX_TASK_QUEUE
    assert MATRIX_TASK_QUEUE.endswith("-matrix")
    assert kwargs["start_to_close_timeout"].total_seconds() == 100
    assert kwargs["retry_policy"].maximum_attempts == 1 and "schedule_to_start_timeout" not in kwargs
    # A Matrix queue nobody polls must fail the ticket, not hold the refresh forever.
    assert kwargs["schedule_to_close_timeout"].total_seconds() == 45 * 60
    assert captured["tickets"] == [("a", "t-2")]
    assert captured["insights"] == 0, "route insights are skipped for a multi-city trip"
    assert "matrix-tickets-v1" in patch_ids


@pytest.mark.asyncio
async def test_a_matrix_failure_leaves_other_tickets_and_the_hotel_alone(monkeypatch):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trip = _ticket_trip(tickets=[_ticket("t-1", "multi_city"), _ticket("t-2")])
    monkeypatch.setattr(
        price_check_module.workflow,
        "execute_activity",
        _multi_city_activities([trip, trip], captured, multi_city_status="failed"),
    )

    result = await PriceCheckWorkflow().run("trip-tickets")

    assert result["snapshot_id"] == "snap-1" and result["hotel_error"] is None
    save = captured["saves"][0]
    assert [(r["ticket_id"], r["status"]) for r in save["ticket_results"]] == [("t-1", "failed"), ("t-2", "ok")]
    assert save["hotels"] == [{"price": "200"}]


@pytest.mark.asyncio
async def test_paused_trip_fetches_hotels_only(monkeypatch):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    trip = _route_insights_trip(pricing_path="paused", track_flights=False)
    monkeypatch.setattr(price_check_module.workflow, "execute_activity", _multi_city_activities([trip], captured))

    result = await PriceCheckWorkflow().run("trip-tickets")

    assert result["snapshot_id"] == "snap-1"
    assert captured["hotels"] == 1 and captured["tickets"] == [] and captured["matrix"] == []
    assert captured["insights"] == 0
    assert captured["filters"][0]["flight_result"]["offers"] == []


@pytest.mark.asyncio
async def test_leg_board_workflow_runs_the_activity_on_the_matrix_queue(monkeypatch):
    import worker.workflows.leg_board as leg_board_module
    from worker.activities.matrix_pricing import load_leg_board_activity
    from worker.queues import MATRIX_TASK_QUEUE
    from worker.workflows.leg_board import LegBoardWorkflow, leg_board_workflow_id

    calls = []

    async def fake(activity, payload, **kwargs):
        calls.append((activity, payload, kwargs))

    monkeypatch.setattr(leg_board_module.workflow, "execute_activity", fake)
    # A run started before the one-way search was added replays the Matrix search alone.
    monkeypatch.setattr(leg_board_module.workflow, "patched", lambda _id: False)
    await LegBoardWorkflow().run({"trip_id": "t", "leg_id": "l"})
    ((activity, payload, kwargs),) = calls
    assert activity is load_leg_board_activity and payload == {"trip_id": "t", "leg_id": "l"}
    assert kwargs["task_queue"] == MATRIX_TASK_QUEUE and kwargs["retry_policy"].maximum_attempts == 1
    assert kwargs["schedule_to_close_timeout"].total_seconds() == 10 * 60
    assert leg_board_workflow_id("l") == "leg-board-l"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "history_file",
    ["leg_board_history_pre_one_way.json", "leg_board_history_one_way_v1.json"],
)
async def test_leg_board_replays_recorded_history(monkeypatch, history_file):
    """Real Temporal replay (no server): a run from before the one-way search, and one with it.

    Recorded against a Temporal dev server with stub activities.
    """
    import worker.workflows.leg_board as leg_board_module
    from worker.workflows.leg_board import LegBoardWorkflow

    monkeypatch.setattr(leg_board_module.workflow, "patched", _REAL_PATCHED)
    history = WorkflowHistory.from_json("leg-board-replay", (FIXTURES / history_file).read_text())
    runner = SandboxedWorkflowRunner(
        restrictions=SandboxRestrictions.default.with_passthrough_modules("app", "sqlmodel", "sqlalchemy")
    )
    await Replayer(workflows=[LegBoardWorkflow], workflow_runner=runner).replay_workflow(history)


@pytest.mark.asyncio
async def test_leg_board_workflow_lists_one_way_fares_before_the_matrix_search(monkeypatch):
    import worker.workflows.leg_board as leg_board_module
    from worker.activities.matrix_pricing import load_leg_board_activity, load_leg_board_one_way_activity
    from worker.queues import MATRIX_TASK_QUEUE
    from worker.workflows.leg_board import LegBoardWorkflow

    calls = []

    async def fake(activity, payload, **kwargs):
        calls.append((activity, kwargs))

    monkeypatch.setattr(leg_board_module.workflow, "execute_activity", fake)
    monkeypatch.setattr(leg_board_module.workflow, "patched", lambda patch_id: patch_id == "leg-board-one-way-v1")
    await LegBoardWorkflow().run({"trip_id": "t", "leg_id": "l"})
    # Matrix always lands last, so its rows are the ones that complete the board.
    assert [activity for activity, _ in calls] == [load_leg_board_one_way_activity, load_leg_board_activity]
    one_way, matrix = (kwargs for _, kwargs in calls)
    assert "task_queue" not in one_way and one_way["retry_policy"].maximum_attempts == 1
    assert one_way["start_to_close_timeout"].total_seconds() == 60
    assert one_way["schedule_to_close_timeout"].total_seconds() == 90
    assert matrix["task_queue"] == MATRIX_TASK_QUEUE


@pytest.mark.asyncio
async def test_a_failed_one_way_search_does_not_stop_the_matrix_search(monkeypatch):
    import worker.workflows.leg_board as leg_board_module
    from temporalio.exceptions import ActivityError, RetryState
    from worker.activities.matrix_pricing import load_leg_board_activity, load_leg_board_one_way_activity
    from worker.workflows.leg_board import LegBoardWorkflow

    ran = []

    async def fake(activity, payload, **kwargs):
        if activity is load_leg_board_one_way_activity:
            raise ActivityError(
                "timed out",
                scheduled_event_id=1,
                started_event_id=2,
                identity="w",
                activity_type="load_leg_board_one_way_activity",
                activity_id="1",
                retry_state=RetryState.TIMEOUT,
            )
        ran.append(activity)

    monkeypatch.setattr(leg_board_module.workflow, "execute_activity", fake)
    monkeypatch.setattr(leg_board_module.workflow, "patched", lambda _id: True)
    # workflow.logger works only inside a workflow's event loop.
    monkeypatch.setattr(leg_board_module.workflow, "logger", logging.getLogger("leg-board-test"))
    await LegBoardWorkflow().run({"trip_id": "t", "leg_id": "l"})
    assert ran == [load_leg_board_activity]


@pytest.mark.asyncio
async def test_route_insights_are_skipped_for_a_trip_the_summary_cannot_describe(monkeypatch, patch_ids):
    import worker.workflows.price_check as price_check_module

    captured: dict = {}
    # Multi-city legs split onto one-way tickets: no multi_city ticket, still not a plain trip.
    trip = _ticket_trip(tickets=[_ticket("t-1"), _ticket("t-2")], plain=False)
    monkeypatch.setattr(price_check_module.workflow, "execute_activity", _multi_city_activities([trip, trip], captured))

    await PriceCheckWorkflow().run("trip-tickets")

    assert captured["insights"] == 0


@pytest.mark.asyncio
async def test_leg_one_way_workflow_lists_every_asked_legs_one_way_fares(monkeypatch):
    import worker.workflows.leg_board as leg_board_module
    from worker.activities.matrix_pricing import load_leg_board_one_way_activity
    from worker.workflows.leg_board import LegOneWayWorkflow

    calls = []

    async def fake(activity, payload, **kwargs):
        calls.append((activity, payload, kwargs))

    monkeypatch.setattr(leg_board_module.workflow, "execute_activity", fake)
    await LegOneWayWorkflow().run({"trip_id": "t", "leg_ids": ["l1", "l2"]})
    assert [(activity, payload) for activity, payload, _ in calls] == [
        (load_leg_board_one_way_activity, {"trip_id": "t", "leg_id": "l1"}),
        (load_leg_board_one_way_activity, {"trip_id": "t", "leg_id": "l2"}),
    ]
    for _, _, kwargs in calls:
        assert "task_queue" not in kwargs and kwargs["retry_policy"].maximum_attempts == 1
        assert kwargs["start_to_close_timeout"].total_seconds() == 60
        assert kwargs["schedule_to_close_timeout"].total_seconds() == 90


@pytest.mark.asyncio
async def test_one_legs_failed_one_way_search_does_not_stop_the_others(monkeypatch):
    import worker.workflows.leg_board as leg_board_module
    from temporalio.exceptions import ActivityError, RetryState
    from worker.workflows.leg_board import LegOneWayWorkflow

    ran = []

    async def fake(activity, payload, **kwargs):
        if payload["leg_id"] == "l1":
            raise ActivityError(
                "timed out",
                scheduled_event_id=1,
                started_event_id=2,
                identity="w",
                activity_type="load_leg_board_one_way_activity",
                activity_id="1",
                retry_state=RetryState.TIMEOUT,
            )
        ran.append(payload["leg_id"])

    monkeypatch.setattr(leg_board_module.workflow, "execute_activity", fake)
    monkeypatch.setattr(leg_board_module.workflow, "logger", logging.getLogger("leg-one-way-test"))
    await LegOneWayWorkflow().run({"trip_id": "t", "leg_ids": ["l1", "l2"]})
    assert ran == ["l2"]


def _partial_boards_run(monkeypatch, *, patched=True):
    """A price check whose multi-city ticket left two legs partial; returns the board loads it started."""
    import worker.workflows.price_check as price_check_module
    from worker.activities.matrix_pricing import price_multi_city_ticket_activity

    captured: dict = {}
    trip = _ticket_trip(tickets=[_ticket("t-1", "multi_city"), _ticket("t-2")])
    activities = _multi_city_activities([trip, trip], captured)
    boards = [
        {"leg_id": "leg-a", "offers": [{"key": "k"}], "partial": True},
        {"leg_id": "leg-b", "offers": [{"key": "k"}, {"key": "j"}], "partial": False},
        {"leg_id": "leg-c", "offers": [{"key": "k"}], "partial": True},
    ]
    activities.handlers[price_multi_city_ticket_activity] = lambda *_a, **_k: {
        **_ticket_result("t-1"),
        "boards": boards,
    }
    started: list = []

    async def start(_run, payload, **kwargs):
        started.append((payload, kwargs))

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", activities)
    monkeypatch.setattr(price_check_module.workflow, "start_child_workflow", start)
    monkeypatch.setattr(
        price_check_module.workflow, "patched", lambda patch_id: patched or patch_id != "leg-boards-ahead-v1"
    )
    return started, captured


@pytest.mark.asyncio
async def test_a_price_check_loads_partial_leg_boards_ahead(monkeypatch):
    from temporalio import workflow

    started, captured = _partial_boards_run(monkeypatch)
    await PriceCheckWorkflow().run("trip-tickets")
    assert [payload for payload, _ in started] == [
        {"trip_id": "trip-tickets", "leg_id": "leg-a", "ahead_of": "snap-1"},
        {"trip_id": "trip-tickets", "leg_id": "leg-c", "ahead_of": "snap-1"},
    ]
    assert [kwargs["id"] for _, kwargs in started] == [
        "leg-board-ahead-leg-a-snap-1",
        "leg-board-ahead-leg-c-snap-1",
    ]
    # The loads outlive the price check, which does not wait for them.
    assert all(k["parent_close_policy"] == workflow.ParentClosePolicy.ABANDON for _, k in started)
    assert captured["evaluations"] == ["snap-1"]


@pytest.mark.asyncio
async def test_a_run_from_before_boards_loaded_ahead_starts_none(monkeypatch):
    started, _ = _partial_boards_run(monkeypatch, patched=False)
    await PriceCheckWorkflow().run("trip-tickets")
    assert started == []


@pytest.mark.asyncio
async def test_a_board_loaded_ahead_runs_the_matrix_search_alone(monkeypatch):
    import worker.workflows.leg_board as leg_board_module
    from worker.activities.matrix_pricing import load_leg_board_activity
    from worker.workflows.leg_board import LegBoardWorkflow

    ran = []

    async def fake(activity, _payload, **kwargs):
        ran.append((activity, kwargs["priority"].priority_key if "priority" in kwargs else None))

    monkeypatch.setattr(leg_board_module.workflow, "execute_activity", fake)
    monkeypatch.setattr(leg_board_module.workflow, "patched", lambda _id: True)
    await LegBoardWorkflow().run({"trip_id": "t", "leg_id": "l", "ahead_of": "s"})
    await LegBoardWorkflow().run({"trip_id": "t", "leg_id": "l", "ahead_of": ""})
    # Behind the searches someone waits for, which keep the default priority.
    assert ran[0] == (load_leg_board_activity, 5) and ran[-1] == (load_leg_board_activity, None)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("history_file", "loads"),
    [("price_check_history_pre_boards_ahead.json", 0), ("price_check_history_boards_ahead_v1.json", 2)],
)
async def test_price_check_replays_histories_around_boards_loaded_ahead(monkeypatch, history_file, loads):
    """Real Temporal replay: a price check that left two boards partial, before the loads ahead and with them.

    Recorded against a Temporal dev server with stub activities.
    """
    import worker.workflows.price_check as price_check_module

    monkeypatch.setattr(price_check_module.workflow, "patched", _REAL_PATCHED)
    text = (FIXTURES / history_file).read_text()
    assert text.count('"EVENT_TYPE_START_CHILD_WORKFLOW_EXECUTION_INITIATED"') == loads
    runner = SandboxedWorkflowRunner(
        restrictions=SandboxRestrictions.default.with_passthrough_modules("app", "sqlmodel", "sqlalchemy")
    )
    history = WorkflowHistory.from_json("price-check-replay", text)
    await Replayer(workflows=[PriceCheckWorkflow], workflow_runner=runner).replay_workflow(history)


def _sweep_run(monkeypatch, results, *, patched=True, already=()):
    """A price check whose tickets answered ``results``; returns the fare sweeps it started."""
    import worker.workflows.price_check as price_check_module
    from temporalio.exceptions import WorkflowAlreadyStartedError
    from worker.activities.ticket_pricing import price_ticket_activity

    trip = _ticket_trip(tickets=[_ticket(result["ticket_id"]) for result in results])
    activities = _ticket_activities([trip, trip], {})
    answers = {result["ticket_id"]: result for result in results}
    activities.handlers[price_ticket_activity] = lambda payload, **_k: answers[payload["ticket"]["ticket_id"]]
    started: list = []

    async def start(_run, payload, **kwargs):
        if payload["ticket_id"] in already:
            raise WorkflowAlreadyStartedError("id", "type")
        started.append((payload, kwargs))

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", activities)
    monkeypatch.setattr(price_check_module.workflow, "start_child_workflow", start)
    monkeypatch.setattr(price_check_module.workflow, "patched", lambda i: patched or i != "fare-sweep-v1")
    return started


def _swept_results() -> list[dict]:
    boards = [{"leg_id": leg, "offers": [{"key": "k"}]} for leg in ("a", "b")]
    pinned = {"picks_key": "k|-", "boards": boards}
    return [
        {**_ticket_result("google", provider="fast_flights"), "boards": boards},
        {**_ticket_result("google-one-way", provider="fast_flights"), "boards": boards[:1]},
        {**_ticket_result("skiplagged", provider="skiplagged"), "boards": boards},
        {**_ticket_result("matrix-open", provider="ita_matrix"), "boards": boards},
        {**_ticket_result("matrix-pinned", provider="ita_matrix"), **pinned},
        {**_ticket_result("matrix-three", provider="ita_matrix"), **pinned, "boards": [*boards, boards[0]]},
        _ticket_result("failed", "failed"),
    ]


@pytest.mark.asyncio
async def test_a_price_check_sweeps_only_the_tickets_it_did_not_list_in_full(monkeypatch):
    from temporalio import workflow

    started = _sweep_run(monkeypatch, _swept_results())
    await PriceCheckWorkflow().run("trip-tickets")
    assert [(p["ticket_id"], p["kind"], p["snapshot_id"]) for p, _ in started] == [
        ("google", "round_trip", "snap-1"),
        ("matrix-pinned", "multi_city", "snap-1"),
    ]
    assert [k["id"] for _, k in started] == ["fare-sweep-google", "fare-sweep-matrix-pinned"]
    assert all(k["parent_close_policy"] == workflow.ParentClosePolicy.ABANDON for _, k in started)


@pytest.mark.asyncio
async def test_a_sweep_still_running_does_not_stop_the_others(monkeypatch):
    started = _sweep_run(monkeypatch, _swept_results(), already=("google",))
    result = await PriceCheckWorkflow().run("trip-tickets")
    assert [p["ticket_id"] for p, _ in started] == ["matrix-pinned"] and result["success"] is True


@pytest.mark.asyncio
async def test_a_run_from_before_the_sweep_starts_none(monkeypatch):
    started = _sweep_run(monkeypatch, _swept_results(), patched=False)
    await PriceCheckWorkflow().run("trip-tickets")
    assert started == []


@pytest.mark.asyncio
async def test_refresh_counts_no_trip_as_priced_when_every_snapshot_has_no_price(monkeypatch):
    """Sources that answer with no fares save a snapshot, but nothing was priced."""
    import worker.workflows.price_check as price_check_module
    import worker.workflows.refresh_all_trips as refresh_module

    trip = {
        "track_flights": True,
        "track_hotels": True,
        "flight_prefs": {"airlines": []},
        "hotel_prefs": {"preferred_room_types": [], "preferred_views": []},
    }

    async def fake_execute_activity(activity, *args, **_kwargs):
        if activity is load_trip_details:
            return {"trip_id": args[0], **trip}
        if activity in (fetch_flights_activity, fetch_hotels_activity):
            return {"offers": [], "raw": {}, "error": None}
        if activity is filter_results_activity:
            return {"flights": [], "hotels": [], "raw_data": {}}
        if activity is save_snapshot_activity:
            return f"snap-{args[0]['trip_id']}"
        if activity is refresh_module.get_active_trips:
            return ["trip-1", "trip-2"]
        return None

    async def fake_execute_child_workflow(_name, trip_id, **_kwargs):
        return await PriceCheckWorkflow().run(trip_id)

    monkeypatch.setattr(price_check_module.workflow, "execute_activity", fake_execute_activity)
    monkeypatch.setattr(refresh_module.workflow, "execute_child_workflow", fake_execute_child_workflow)
    monkeypatch.setattr(refresh_module.workflow, "info", lambda: SimpleNamespace(run_id="r", workflow_id="w"))

    result = await refresh_module.RefreshAllTripsWorkflow().run("user-1")

    assert result["total"] == result["successful"] == result["empty"] == 2
    assert result["priced"] == 0
