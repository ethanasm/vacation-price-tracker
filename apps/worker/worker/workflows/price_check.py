import asyncio
import logging
from collections.abc import Awaitable
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ApplicationError

from worker.types import FetchResult, PriceCheckResult, TripDetails
from worker.wf_logging import wf_logger

logger = logging.getLogger(__name__)

with workflow.unsafe.imports_passed_through():
    # Activity imports pull in the DB/client stack (and, for notifications, the
    # email render stack — jinja2/httpx); keep them passed through so the
    # workflow sandbox doesn't re-import those modules under its restriction
    # checker. Re-importing worker.activities.price_check here unguarded was
    # the source of the workflow_sandbox._restrictions warning flood in prod.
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

# Route insights go through FastFlightsClient._fetch_page: up to 3 Google
# fetches, each capped by FETCH_TIMEOUT_SECONDS (10s), with 1s + 2s backoff
# between them, so ~33s worst case. Same ceiling as the flight fetch, which
# makes the same Google calls.
ROUTE_INSIGHTS_TIMEOUT = timedelta(seconds=60)


@workflow.defn
class PriceCheckWorkflow:
    @workflow.run
    async def run(self, trip_id: str) -> PriceCheckResult:
        trip = await workflow.execute_activity(
            load_trip_details,
            trip_id,
            start_to_close_timeout=timedelta(seconds=10),
        )

        skipped = await _skip_for_budget(trip, trip_id)
        if skipped is not None:
            return skipped

        tasks: list[tuple[str, Awaitable[FetchResult]]] = []
        if trip["track_flights"]:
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
            tasks.append(
                (
                    "hotels",
                    workflow.execute_activity(
                        fetch_hotels_activity,
                        trip,
                        start_to_close_timeout=timedelta(seconds=120),
                        retry_policy=RetryPolicy(maximum_attempts=2),
                    ),
                )
            )

        # Route insights ride alongside the fetches but are not one of them: a
        # best-effort single attempt whose failure only leaves the snapshot's
        # insights empty. Patched so runs started before this existed replay
        # without scheduling it.
        insights: Awaitable[dict[str, Any] | None] | None = None
        if trip["track_flights"] and workflow.patched("route-insights-v1"):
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

        failed_labels = [
            label for label, result in by_label.items() if isinstance(result, BaseException)
        ]
        succeeded_labels = [
            label for label, result in by_label.items() if not isinstance(result, BaseException)
        ]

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

        filtered = await workflow.execute_activity(
            filter_results_activity,
            {
                "flight_result": normalized_flight,
                "hotel_result": normalized_hotel,
                "flight_prefs": trip["flight_prefs"],
                "hotel_prefs": trip["hotel_prefs"],
            },
            start_to_close_timeout=timedelta(seconds=10),
        )

        snapshot_id = await workflow.execute_activity(
            save_snapshot_activity,
            {
                "trip_id": trip["trip_id"],
                "flights": filtered["flights"],
                "hotels": filtered["hotels"],
                "raw_data": filtered["raw_data"],
                "route_insights": route_insights,
            },
            start_to_close_timeout=timedelta(seconds=10),
            retry_policy=RetryPolicy(maximum_attempts=1),  # Prevent duplicate snapshots
        )

        result: PriceCheckResult = {
            "success": True,
            "snapshot_id": snapshot_id,
            "flight_error": normalized_flight["error"],
            "hotel_error": normalized_hotel["error"],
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
            start_to_close_timeout=timedelta(seconds=20),
            retry_policy=RetryPolicy(maximum_attempts=3),
        )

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


async def _skip_for_budget(trip: TripDetails, trip_id: str) -> PriceCheckResult | None:
    """The skipped result when the trip's owner is out of budget, else ``None``.

    The owner's daily provider-call budget is checked before any fetch. A user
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
        "Price check skipped; the trip owner is out of budget for today",
        extra={
            "event": "workflow.price_check.skipped",
            "trip_id": trip_id,
            "reason": admission["reason"],
        },
    )
    return {
        "success": False,
        "snapshot_id": None,
        "flight_error": None,
        "hotel_error": None,
        "skipped": admission["reason"],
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
        "raw": {"status": "error", "label": label, "provider": "skiplagged"},
        "error": error,
    }
