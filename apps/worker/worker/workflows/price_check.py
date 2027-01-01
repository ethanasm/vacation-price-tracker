import asyncio
import logging
from collections.abc import Awaitable
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError, ApplicationError, WorkflowAlreadyStartedError

from worker.types import FetchResult, PriceCheckResult, PriceTicketResult, TicketData, TripDetails
from worker.wf_logging import wf_logger

logger = logging.getLogger(__name__)

with workflow.unsafe.imports_passed_through():
    # Activity imports pull in the DB/client stack (and, for notifications, the
    # email render stack — jinja2/httpx); keep them passed through so the
    # workflow sandbox doesn't re-import those modules under its restriction
    # checker. Re-importing worker.activities.price_check here unguarded was
    # the source of the workflow_sandbox._restrictions warning flood in prod.
    from app.core.constants import SEARCHAPI

    from worker.activities.notifications import (
        PUSH_ACTIVITY_SECONDS,
        PUSH_ATTEMPTS,
        evaluate_notifications_activity,
        send_push_notification_activity,
    )
    from worker.activities.price_check import (
        TRIP_GONE,
        admit_price_check_activity,
        fetch_flights_activity,
        fetch_hotels_activity,
        fetch_route_insights_activity,
        filter_results_activity,
        load_trip_details,
        save_snapshot_activity,
        snapshot_side_prices,
    )
    from worker.activities.ticket_pricing import price_ticket_activity
    from worker.workflows.fare_sweep import FareSweepWorkflow, fare_sweep_workflow_id

# Retries ride out a database outage, but end: the daily run waits for every check.
LOAD_TRIP_TIMEOUT = timedelta(hours=1)
# One search, asked again when it fails.
ROUTE_INSIGHTS_TIMEOUT = timedelta(seconds=60)
# One search per flight and up to three seller lookups, partly at the same time.
# Usually under 40 s; a step can take 43 s, and a walk can start over.
PRICE_TICKET_TIMEOUT = timedelta(minutes=5)
# Pages of up to 60 s each, one after another, then the rooms.
HOTELS_TIMEOUT = timedelta(minutes=5)
# The trip changed while a run was pricing: price it again this many more times.
MAX_REPRICE_PASSES = 2


def _on_ticket_path(trip: TripDetails) -> bool:
    return bool(trip["track_flights"] and trip.get("pricing_path") == "legs" and trip.get("tickets"))


def _has_multi_city(trip: TripDetails) -> bool:
    """Legs the summary route cannot describe: route insights would be for another trip."""
    if not trip.get("plain", True):
        return True
    return any(ticket["kind"] == "multi_city" for ticket in trip.get("tickets") or [])


@workflow.defn
class PriceCheckWorkflow:
    @workflow.run
    async def run(self, trip_id: str, asked: bool = False) -> PriceCheckResult:
        """Check one trip. ``asked``: for someone refreshing every trip. Started alone, a check is always asked for."""
        self._on_demand = asked or workflow.info().parent is None
        try:
            return await self._check(trip_id)
        except ActivityError as exc:
            if not (isinstance(exc.cause, ApplicationError) and exc.cause.type == TRIP_GONE):
                raise
            wf_logger(logger).info(
                "Price check ended: its trip was deleted",
                extra={"event": "workflow.price_check.trip_gone", "trip_id": trip_id},
            )
            return _skipped_result("trip_deleted")

    async def _check(self, trip_id: str) -> PriceCheckResult:
        trip = await workflow.execute_activity(
            load_trip_details,
            trip_id,
            start_to_close_timeout=timedelta(seconds=10),
            schedule_to_close_timeout=LOAD_TRIP_TIMEOUT,
        )
        trip["on_demand"] = self._on_demand

        skipped = await _skip_for_budget(trip, trip_id)
        if skipped is not None:
            return skipped

        # Patched: runs started before per-ticket pricing replay the trip-level
        # fetch. Asked only for trips on the ticket path, so other runs record
        # no marker.
        use_tickets = _on_ticket_path(trip) and workflow.patched("ticket-pricing-v1")
        self._ticket_results: list[PriceTicketResult] = []
        self._priced = False

        tasks = self._fetch_tasks(trip, use_tickets)

        # Route insights ride alongside the fetches but are not one of them: a
        # best-effort single attempt whose failure only leaves the snapshot's
        # insights empty. Patched so runs started before this existed replay
        # without scheduling it.
        insights: Awaitable[dict[str, Any] | None] | None = None
        # A multi-city trip has no single route to ask about.
        if trip["track_flights"] and not _has_multi_city(trip) and workflow.patched("route-insights-v1"):
            insights = workflow.execute_activity(
                fetch_route_insights_activity,
                trip,
                start_to_close_timeout=ROUTE_INSIGHTS_TIMEOUT,
                retry_policy=RetryPolicy(maximum_attempts=1),
            )

        # `return_exceptions=True` lets us observe which side failed. A partial
        # failure (e.g. flights throttled with 429 while hotels succeed) should
        # still persist a snapshot from the side that worked, with the failure
        # recorded. Only when EVERY tracked fetch fails do we abort without a
        # snapshot so the run can be retried later.
        results = await asyncio.gather(
            *(coro for _, coro in tasks),
            *([insights] if insights is not None else []),
            return_exceptions=True,
        )
        route_insights: dict[str, Any] | None = None
        if insights is not None:
            insights_result = results.pop()
            if isinstance(insights_result, BaseException):
                # Structured fields only: the trip id and the exception text stay
                # out of the message (CWE-117). The activity logs its own detail.
                wf_logger(logger).warning(
                    "Route insights unavailable; saving the snapshot without them",
                    extra={
                        "event": "workflow.price_check.route_insights_failed",
                        "trip_id": trip_id,
                        "error_type": type(insights_result).__name__,
                    },
                )
            else:
                route_insights = insights_result
        by_label: dict[str, FetchResult | BaseException] = dict(
            zip((label for label, _ in tasks), results, strict=True)
        )

        failed_labels = [label for label, result in by_label.items() if isinstance(result, BaseException)]
        succeeded_labels = [label for label, result in by_label.items() if not isinstance(result, BaseException)]

        if failed_labels and not succeeded_labels:
            failures = [f"{label}: {by_label[label]}" for label in failed_labels]
            raise ApplicationError(
                "All upstream fetches failed: " + "; ".join(failures),
                type="UpstreamFetchFailed",
                non_retryable=True,
            )

        # Degrade each failed side to an empty result that carries its error
        # message, so downstream filter/save still run and the error is persisted
        # alongside whatever data the successful side returned.
        for label in failed_labels:
            by_label[label] = _failed_fetch_result(label, str(by_label[label]))

        normalized_flight: FetchResult = (
            by_label["flights"]  # type: ignore[assignment]
            if "flights" in by_label
            else _skipped_fetch_result("flights")
        )
        normalized_hotel: FetchResult = (
            by_label["hotels"]  # type: ignore[assignment]
            if "hotels" in by_label
            else _skipped_fetch_result("hotels")
        )

        snapshot_id = await self._filter_and_save(
            trip, normalized_flight, normalized_hotel, route_insights, use_tickets
        )
        # Runs that loaded a trip before ``hotel_search`` existed have no key, so they replay as recorded.
        if (use_tickets or "hotel_search" in trip) and snapshot_id is not None:
            snapshot_id, normalized_flight, normalized_hotel = await self._reprice_changed_trip(
                trip, snapshot_id, normalized_flight, normalized_hotel, route_insights, use_tickets
            )

        result: PriceCheckResult = {
            "success": True,
            "snapshot_id": snapshot_id,
            "flight_error": normalized_flight["error"],
            "hotel_error": normalized_hotel["error"],
            "priced": self._priced,
        }

        # No snapshot: both sides were skipped (bought or untracked, or hotels
        # tracked with no hotel prefs or return date), so there is nothing
        # to alert on. Deterministic on replay: recorded histories never saved
        # None, and this schedules no new commands.
        if snapshot_id is None:
            wf_logger(logger).info(
                "Both sides skipped; price check saved no snapshot",
                extra={"event": "workflow.price_check.nothing_tracked", "trip_id": trip_id},
            )
            return result

        # Evaluate notification rules against the new snapshot. Idempotent on
        # snapshot_id, so this activity is safe to retry (unlike save_snapshot).
        await workflow.execute_activity(
            evaluate_notifications_activity,
            snapshot_id,
            start_to_close_timeout=timedelta(seconds=15),
            retry_policy=RetryPolicy(maximum_attempts=3),
        )
        # Fire OS push notifications for the same crossing. Runs after the
        # eval activity (which commits the outbox row push reads from);
        # delivery failures are swallowed inside the activity so push never
        # fails the price-check run.
        await workflow.execute_activity(
            send_push_notification_activity,
            snapshot_id,
            start_to_close_timeout=timedelta(seconds=PUSH_ACTIVITY_SECONDS),
            retry_policy=RetryPolicy(maximum_attempts=PUSH_ATTEMPTS),
        )

        await self._start_fare_sweeps(trip_id, snapshot_id)

        wf_logger(logger).info(
            "Price check complete for trip_id=%s",
            trip_id,
            extra={
                "event": "workflow.price_check.summary",
                "trip_id": trip_id,
                "snapshot_id": snapshot_id,
                "flight_error": normalized_flight["error"],
                "hotel_error": normalized_hotel["error"],
            },
        )
        return result

    def _fetch_tasks(self, trip: TripDetails, use_tickets: bool) -> list[tuple[str, Awaitable[FetchResult]]]:
        """The labelled flight and hotel fetches this run gathers."""
        tasks: list[tuple[str, Awaitable[FetchResult]]] = []
        if use_tickets:
            tasks.append(("flights", self._price_tickets(trip)))
        elif trip["track_flights"]:
            tasks.append(
                (
                    "flights",
                    workflow.execute_activity(
                        fetch_flights_activity,
                        trip,
                        start_to_close_timeout=timedelta(seconds=60),
                        retry_policy=RetryPolicy(maximum_attempts=2),
                    ),
                )
            )
        if trip["track_hotels"]:
            tasks.append(("hotels", self._fetch_hotels(trip)))
        return tasks

    async def _filter_and_save(
        self,
        trip: TripDetails,
        flight_result: FetchResult,
        hotel_result: FetchResult,
        route_insights: dict[str, Any] | None,
        use_tickets: bool,
    ) -> str | None:
        filtered = await workflow.execute_activity(
            filter_results_activity,
            {
                "flight_result": flight_result,
                "hotel_result": hotel_result,
                "flight_prefs": trip["flight_prefs"],
                "hotel_prefs": trip["hotel_prefs"],
            },
            start_to_close_timeout=timedelta(seconds=10),
        )
        payload: dict[str, Any] = {
            "trip_id": trip["trip_id"],
            "flights": filtered["flights"],
            "hotels": filtered["hotels"],
            "raw_data": filtered["raw_data"],
            "route_insights": route_insights,
        }
        if "hotel_search" in trip:
            payload["hotel_search"] = trip["hotel_search"]
        if use_tickets:
            payload["ticket_results"] = self._ticket_results
            payload["flight_basis_key"] = trip.get("flight_basis_key")
        prices = snapshot_side_prices(filtered["flights"], filtered["hotels"], payload.get("ticket_results"))
        self._priced = any(price is not None for price in prices)
        return await workflow.execute_activity(
            save_snapshot_activity,
            payload,
            start_to_close_timeout=timedelta(seconds=10),
            retry_policy=RetryPolicy(maximum_attempts=1),  # Prevent duplicate snapshots
        )

    async def _price_tickets(self, trip: TripDetails) -> FetchResult:
        """One ``price_ticket_activity`` per ticket, as the run's flight result.

        Raises (so the flight side reads as failed) only when every ticket
        failed; the per-ticket results land on ``self._ticket_results``.
        """
        tickets = trip.get("tickets") or []
        outcomes = await asyncio.gather(
            *(self._price_ticket(trip, ticket) for ticket in tickets),
            return_exceptions=True,
        )
        results: list[PriceTicketResult] = [
            _failed_ticket(ticket) if isinstance(outcome, BaseException) else outcome
            for ticket, outcome in zip(tickets, outcomes, strict=True)
        ]
        self._ticket_results = results
        if all(result["status"] == "failed" for result in results):
            raise ApplicationError("Every ticket failed to price", type="TicketsFailed", non_retryable=True)
        providers = {result["provider"] for result in results if result["provider"]}
        return {
            "offers": [],
            "raw": {
                "provider": providers.pop() if len(providers) == 1 else "mixed",
                "total_results": sum(len(board["offers"]) for result in results for board in result["boards"]),
            },
            "error": None,
        }

    def _price_ticket(self, trip: TripDetails, ticket: TicketData) -> Awaitable[PriceTicketResult]:
        return workflow.execute_activity(
            price_ticket_activity,
            {"trip": trip, "ticket": ticket},
            start_to_close_timeout=PRICE_TICKET_TIMEOUT,
            retry_policy=RetryPolicy(maximum_attempts=1),
        )

    async def _start_fare_sweeps(self, trip_id: str, snapshot_id: str) -> None:
        """Start pricing the combinations this check did not reach, without waiting for it."""
        sweeps = [r["ticket_id"] for r in self._ticket_results if r["provider"] == SEARCHAPI and r["boards"]]
        # Patched: asked only when there is something to sweep.
        if not sweeps or not workflow.patched("fare-sweep-v1"):
            return
        for ticket_id in sweeps:
            try:
                await workflow.start_child_workflow(
                    FareSweepWorkflow.run,
                    {"trip_id": trip_id, "snapshot_id": snapshot_id, "ticket_id": ticket_id},
                    id=fare_sweep_workflow_id(ticket_id),
                    parent_close_policy=workflow.ParentClosePolicy.ABANDON,
                )
            except WorkflowAlreadyStartedError:
                # An earlier check's sweep is still going; it covers today.
                continue

    async def _reprice_changed_trip(
        self,
        trip: TripDetails,
        snapshot_id: str,
        flight_result: FetchResult,
        hotel_result: FetchResult,
        route_insights: dict[str, Any] | None,
        use_tickets: bool,
    ) -> tuple[str, FetchResult, FetchResult]:
        """Price again when the picks or the hotel search changed while this run was pricing.

        An edit saved mid-run starts no second run (the workflow id is fixed), so
        the run reads the trip again after saving and prices the side that
        changed, reusing the other. The newest snapshot, which alerts read, is
        then for the trip as it is now.
        """
        for _ in range(MAX_REPRICE_PASSES):
            fresh = await workflow.execute_activity(
                load_trip_details,
                trip["trip_id"],
                start_to_close_timeout=timedelta(seconds=10),
                schedule_to_close_timeout=LOAD_TRIP_TIMEOUT,
            )
            new_hotels = "hotel_search" in trip and fresh.get("hotel_search") != trip["hotel_search"]
            if _on_ticket_path(fresh) != use_tickets:
                # The flights were turned on or off, or bought. Alone that waits for the next check.
                if not new_hotels:
                    break
                use_tickets = _on_ticket_path(fresh)
                if not use_tickets:
                    self._ticket_results = []
                    flight_result = _skipped_fetch_result("flights")
            new_picks = use_tickets and fresh.get("flight_basis_key") != trip.get("flight_basis_key")
            if not new_picks and not new_hotels:
                break
            trip = fresh
            trip["on_demand"] = self._on_demand
            if new_picks:
                try:
                    flight_result = await self._price_tickets(trip)
                except ApplicationError as exc:
                    flight_result = _failed_fetch_result("flights", str(exc))
            if new_hotels:
                hotel_result = await self._hotels_again(trip)
            saved = await self._filter_and_save(trip, flight_result, hotel_result, route_insights, use_tickets)
            if saved is None:  # The hotels were the only side, and are off now.
                break
            snapshot_id = saved
        return snapshot_id, flight_result, hotel_result

    async def _hotels_again(self, trip: TripDetails) -> FetchResult:
        """The hotels for the trip as it is now; a failure is an empty result with its error."""
        if not trip["track_hotels"]:
            return _skipped_fetch_result("hotels")
        try:
            return await self._fetch_hotels(trip)
        except ActivityError as exc:
            return _failed_fetch_result("hotels", str(exc))

    def _fetch_hotels(self, trip: TripDetails) -> Awaitable[FetchResult]:
        return workflow.execute_activity(
            fetch_hotels_activity,
            trip,
            start_to_close_timeout=HOTELS_TIMEOUT,
            retry_policy=RetryPolicy(maximum_attempts=2),
        )


def _failed_ticket(ticket: TicketData) -> PriceTicketResult:
    """A ticket whose activity raised (a tripped budget, a timeout): no price."""
    legs = sorted(ticket["legs"], key=lambda leg: leg["position"])
    picks = [leg["picked_key"] for leg in legs]
    return {
        "ticket_id": ticket["ticket_id"],
        "price": None,
        "basis": "cheapest",
        "picks_key": "|".join(pick or "-" for pick in picks) if any(picks) else "",
        "cheapest_price": None,
        "provider": None,
        "status": "failed",
        "boards": [],
    }


async def _skip_for_budget(trip: TripDetails, trip_id: str) -> PriceCheckResult | None:
    """The skipped result when the trip's owner is out of budget, else ``None``.

    The owner's daily search budget is checked before any fetch. A user
    who is out of budget skips today's check: no snapshot, no error, one log
    line from the activity. Patched so runs started before this existed replay
    without scheduling it.
    """
    if not workflow.patched("admit-price-check-v1"):
        return None
    admission = await workflow.execute_activity(
        admit_price_check_activity,
        trip,
        start_to_close_timeout=timedelta(seconds=10),
        retry_policy=RetryPolicy(maximum_attempts=3),
    )
    if admission["admitted"]:
        return None
    wf_logger(logger).info(
        "Price check skipped",
        extra={
            "event": "workflow.price_check.skipped",
            "trip_id": trip_id,
            "reason": admission["reason"],
        },
    )
    return _skipped_result(admission["reason"])


def _skipped_result(reason: str | None) -> PriceCheckResult:
    return {
        "success": False,
        "snapshot_id": None,
        "flight_error": None,
        "hotel_error": None,
        "skipped": reason,
    }


def _skipped_fetch_result(label: str) -> FetchResult:
    return {
        "offers": [],
        "raw": {"status": "skipped", "label": label},
        "error": None,
    }


def _failed_fetch_result(label: str, error: str) -> FetchResult:
    return {
        "offers": [],
        "raw": {"status": "error", "label": label, "provider": SEARCHAPI},
        "error": error,
    }
