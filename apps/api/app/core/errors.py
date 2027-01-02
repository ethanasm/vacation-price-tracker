from __future__ import annotations

import logging
from typing import Any

from fastapi import HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette import status

logger = logging.getLogger(__name__)

PROBLEM_TYPE_BASE = "https://vacation-price-tracker.dev/problems"
PROBLEM_JSON_MEDIA_TYPE = "application/problem+json"


def problem_type(slug: str) -> str:
    return f"{PROBLEM_TYPE_BASE}/{slug}"


class AppError(Exception):
    status_code = status.HTTP_500_INTERNAL_SERVER_ERROR
    title = "Internal Server Error"
    detail = "An unexpected error occurred."
    type = problem_type("internal-error")

    def __init__(self, detail: str | None = None, *, extra: dict[str, Any] | None = None) -> None:
        super().__init__(detail or self.detail)
        self.detail = detail or self.detail
        self.extra = extra or {}

    def to_problem_detail(self, instance: str | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "type": self.type,
            "title": self.title,
            "status": self.status_code,
            "detail": self.detail,
        }
        if instance:
            payload["instance"] = instance
        if self.extra:
            payload.update(self.extra)
        return payload


class BadRequestError(AppError):
    status_code = status.HTTP_400_BAD_REQUEST
    title = "Bad Request"
    type = problem_type("bad-request")
    detail = "The request could not be processed."


class UnauthorizedError(AppError):
    status_code = status.HTTP_401_UNAUTHORIZED
    title = "Unauthorized"
    type = problem_type("unauthorized")
    detail = "Authentication required."


class ForbiddenError(AppError):
    status_code = status.HTTP_403_FORBIDDEN
    title = "Forbidden"
    type = problem_type("forbidden")
    detail = "Access denied."


class NotFoundError(AppError):
    status_code = status.HTTP_404_NOT_FOUND
    title = "Not Found"
    type = problem_type("not-found")
    detail = "Resource not found."


class ConflictError(AppError):
    status_code = status.HTTP_409_CONFLICT
    title = "Conflict"
    type = problem_type("conflict")
    detail = "Resource conflict."


class UnprocessableEntityError(AppError):
    status_code = status.HTTP_422_UNPROCESSABLE_CONTENT
    title = "Unprocessable Entity"
    type = problem_type("unprocessable-entity")
    detail = "Validation failed."


class UpstreamServiceError(AppError):
    status_code = status.HTTP_502_BAD_GATEWAY
    title = "Bad Gateway"
    type = problem_type("bad-gateway")
    detail = "Upstream service error."


class ServiceUnavailableError(AppError):
    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    title = "Service Unavailable"
    type = problem_type("service-unavailable")
    detail = "Service unavailable."


class AuthenticationRequired(UnauthorizedError):
    type = problem_type("auth-required")
    detail = "Not authenticated."


class AccessDenied(ForbiddenError):
    type = problem_type("access-denied")


class IdempotencyKeyRequired(BadRequestError):
    type = problem_type("idempotency-key-required")
    detail = "X-Idempotency-Key header required."


class IdempotencyKeyConflict(ConflictError):
    type = problem_type("idempotency-key-conflict")
    detail = "Idempotency key already used."


class TripLimitExceeded(BadRequestError):
    type = problem_type("trip-limit-exceeded")
    detail = "Trip limit exceeded."


#: On a trip limit that pausing another trip gets under, so a client can offer that.
PAUSING_HELPS: dict[str, Any] = {"pausing_helps": True}


class SubscriptionRequired(ForbiddenError):
    """The account has no trial or subscription, so the app is locked. Any trips and history are kept."""

    type = problem_type("subscription-required")
    detail = "Price Tracker needs a subscription. Any trips you made, and their price history, are saved."


class AiPermissionNeeded(ForbiddenError):
    """The user has not said yes to sending their messages and trips to the AI companies."""

    type = problem_type("ai-permission-needed")
    detail = "The assistant is off until you allow it. You can turn it on in Settings."


class BillingClosed(ServiceUnavailableError):
    """``BILLING_MODE`` is off, or subscriptions are not switched on yet."""

    type = problem_type("billing-closed")
    detail = "Subscriptions aren't open yet."


class BillingUnavailable(ServiceUnavailableError):
    """Stripe or RevenueCat could not be asked. Nothing was charged by the request that failed."""

    type = problem_type("billing-unavailable")
    detail = "We couldn't reach the payment service. Try again in a few minutes."


class AlreadySubscribed(ConflictError):
    """A second subscription would charge the same person twice."""

    type = problem_type("already-subscribed")
    detail = "This account can already use Price Tracker, so there is nothing to pay."


class PaymentToFix(ConflictError):
    """A subscription is waiting for a payment. A new one beside it could charge the same person twice."""

    type = problem_type("payment-to-fix")
    detail = "Your last payment didn't go through. Fix that one instead of subscribing again."


class NotSoldHere(ConflictError):
    """The website doesn't sell in the visitor's country (plans.sold_in)."""

    type = problem_type("not-sold-here")
    detail = "Not sold on our website in your country yet."


class NoSubscriptionToManage(ConflictError):
    type = problem_type("no-web-subscription")
    detail = "This account has no subscription bought on the website."


class NothingToWithdraw(ConflictError):
    """No web subscription with its 14 days still running."""

    type = problem_type("nothing-to-withdraw")
    detail = "There is no subscription here that you can withdraw from any more."


class TripNotFound(NotFoundError):
    type = problem_type("trip-not-found")
    detail = "Trip not found."


class DraftNotFound(NotFoundError):
    type = problem_type("draft-not-found")
    detail = "This draft is gone. Start a new trip."


class DraftExpired(AppError):
    type = problem_type("draft-expired")
    title = "Gone"
    status_code = status.HTTP_410_GONE
    detail = "This draft has expired. Your saved trips haven't changed."


class DraftConfirmationUsed(ConflictError):
    type = problem_type("draft-confirmation-used")
    detail = "This trip was already confirmed. Open your trips to see it, or confirm it again to start over."


class DuplicateTripName(ConflictError):
    type = problem_type("duplicate-trip-name")
    detail = "Trip name already exists."


class ExcludedOfferNotFound(NotFoundError):
    type = problem_type("excluded-offer-not-found")
    detail = "Removed offer not found."


class OfferNotFound(UnprocessableEntityError):
    type = problem_type("offer-not-found")
    detail = "No recent check of this trip has that offer."


class ComparedFlightsFull(ConflictError):
    type = problem_type("compared-flights-full")
    detail = "The chart holds three sets of flights beside yours. Remove one to add another."


class ExcludedOfferLimitExceeded(UnprocessableEntityError):
    type = problem_type("excluded-offer-limit-exceeded")
    detail = "Too many offers removed from this trip."


class PurchaseNotFound(NotFoundError):
    type = problem_type("purchase-not-found")
    detail = "Purchase not found."


class ExtraCostsOff(ConflictError):
    type = problem_type("extra-costs-off")
    detail = "Adding your own costs is turned off right now."


class ExtraCostsChanged(ConflictError):
    type = problem_type("extra-costs-changed")
    detail = "This trip's added costs were changed somewhere else. Load the trip again and redo your edit."


class CancellationRemindersOff(ConflictError):
    type = problem_type("cancellation-reminders-off")
    detail = "Cancellation reminders are turned off right now."


class CancellationChanged(ConflictError):
    type = problem_type("cancellation-changed")
    detail = "This cancellation deadline was changed somewhere else. Load the trip again and redo your edit."


class CutoffPassed(UnprocessableEntityError):
    type = problem_type("cutoff-passed")
    detail = "That time has already passed where the hotel is."


class LocalTimeSkipped(UnprocessableEntityError):
    type = problem_type("local-time-skipped")
    detail = "That time doesn't exist where the hotel is: the clocks go forward that night. Check the booking."


class LocalTimeRepeated(UnprocessableEntityError):
    type = problem_type("local-time-repeated")
    detail = "That time comes twice where the hotel is: the clocks go back that night. Choose the first or the second."


class PicksDisabled(ConflictError):
    type = problem_type("picks-disabled")
    detail = "Picking flights is turned off right now."


class FlightsBought(ConflictError):
    type = problem_type("flights-bought")
    detail = "These flights are marked as bought."


class MultiCityDisabled(ConflictError):
    type = problem_type("multi-city-disabled")
    detail = "Multi-city trips are turned off right now."


class FlightsNeedNewerApp(UnprocessableEntityError):
    """An edit of a multi-city trip's route from a build that predates legs."""

    type = problem_type("flights-need-newer-app")
    detail = "Update the app to edit this trip's flights."


class OneFlightTrip(UnprocessableEntityError):
    type = problem_type("one-flight-trip")
    detail = "This trip has one flight."


class AlreadyBought(ConflictError):
    type = problem_type("already-bought")
    detail = "That side of the trip is already marked as bought."


class SideBought(ConflictError):
    type = problem_type("side-bought")
    detail = "That side of the trip is bought. Undo the purchase to track it again."


class NothingToTrack(ConflictError):
    type = problem_type("nothing-to-track")
    detail = "Nothing left to track: every side of this trip is bought or untracked."


class SideNotTracked(UnprocessableEntityError):
    type = problem_type("side-not-tracked")
    detail = "This trip doesn't track that side."


class ExternalAPIError(UpstreamServiceError):
    type = problem_type("external-api-error")
    detail = "External API error."


class RefreshInProgress(ConflictError):
    type = problem_type("refresh-in-progress")
    detail = "Refresh already in progress."


class RefreshGroupNotFound(NotFoundError):
    type = problem_type("refresh-group-not-found")
    detail = "Refresh group not found."


class RefreshWorkflowStartFailed(UpstreamServiceError):
    type = problem_type("refresh-workflow-start-failed")
    detail = "Failed to start refresh workflow."


class PriceCheckWorkflowStartFailed(UpstreamServiceError):
    type = problem_type("price-check-start-failed")
    detail = "Trip created, but initial price check failed to start."


class TemporalServiceError(UpstreamServiceError):
    type = problem_type("temporal-service-error")
    detail = "Temporal service error."


class SellersUnavailable(UpstreamServiceError):
    type = problem_type("sellers-unavailable")
    detail = "Couldn't find out who sells this right now. Try again in a few minutes."


class NotPricedYet(ConflictError):
    type = problem_type("not-priced-yet")
    detail = "There is no price to book yet. Refresh the trip first."


class MCPServerUnavailable(ServiceUnavailableError):
    type = problem_type("mcp-server-unavailable")
    detail = "MCP server is unavailable."


class MCPToolError(UpstreamServiceError):
    type = problem_type("mcp-tool-error")
    detail = "MCP tool failed."


class RateLimitExceeded(AppError):
    status_code = status.HTTP_429_TOO_MANY_REQUESTS
    title = "Too Many Requests"
    type = problem_type("rate-limit-exceeded")
    detail = "Rate limit exceeded. Please retry later."

    def __init__(
        self,
        retry_after: int,
        detail: str | None = None,
        *,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(detail, extra=extra)
        self.retry_after = retry_after

    def to_problem_detail(self, instance: str | None = None) -> dict[str, Any]:
        payload = super().to_problem_detail(instance)
        payload["retry_after"] = self.retry_after
        return payload


class GlobalBudgetExceeded(ServiceUnavailableError):
    """Raised when the global daily spend ceiling (circuit breaker) has tripped.

    Distinct from RateLimitExceeded (a per-user quota): this means the service as
    a whole has hit its aggregate daily cost ceiling and is shedding load until
    the counter resets at UTC midnight.
    """

    type = problem_type("global-budget-exceeded")
    detail = "Service temporarily unavailable due to daily cost ceiling. Try again later."

    def __init__(
        self,
        detail: str | None = None,
        *,
        retry_after: int | None = None,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(detail, extra=extra)
        self.retry_after = retry_after

    def to_problem_detail(self, instance: str | None = None) -> dict[str, Any]:
        payload = super().to_problem_detail(instance)
        if self.retry_after is not None:
            payload["retry_after"] = self.retry_after
        return payload


class DailyLimitReached(RateLimitExceeded):
    """A daily allowance of ``limit`` is used up: the user's own, or the whole app's (``app_wide``).

    ``limit`` is ``"assistant"`` (the dollar cap on paid APIs) or
    ``"price_checks"`` (calls to the free flight and hotel providers). Clients
    key their "daily limit reached" state on the problem ``type`` and ``limit``.
    """

    type = problem_type("daily-limit-reached")
    detail = "You've reached today's limit. It resets at midnight UTC."
    #: The internal counter that refused, when a caller needs to tell them apart.
    counter: str | None = None
    #: The app's shared daily limit ran out, not this user's.
    app_wide: bool = False

    def __init__(self, limit: str, retry_after: int, detail: str | None = None) -> None:
        super().__init__(retry_after, detail, extra={"limit": limit})
        self.limit = limit


class AllowanceUsedUp(DailyLimitReached):
    """A plan's allowance for the period is used up, or what is left is kept for the daily checks."""

    type = problem_type("allowance-used-up")


class RefreshCooldown(RateLimitExceeded):
    """This trip's prices were checked too recently to check again."""

    type = problem_type("refresh-cooldown")
    detail = "This trip was refreshed recently. Try again later."


class MeterUnavailable(ServiceUnavailableError):
    """The usage meter (Redis) cannot be reached, so metered work is refused."""

    type = problem_type("meter-unavailable")
    detail = "Usage metering is unavailable. Try again shortly."


class FeatureDisabled(ServiceUnavailableError):
    """An operator kill switch (a ``feature_flags`` row) is off."""

    type = problem_type("feature-disabled")
    detail = "This feature is turned off right now."


def problem_details_response(exc: AppError, request: Request) -> JSONResponse:
    headers = {}
    if isinstance(exc, RateLimitExceeded):
        headers["Retry-After"] = str(exc.retry_after)
    elif isinstance(exc, GlobalBudgetExceeded) and exc.retry_after is not None:
        headers["Retry-After"] = str(exc.retry_after)
    return JSONResponse(
        status_code=exc.status_code,
        content=exc.to_problem_detail(request.url.path),
        media_type=PROBLEM_JSON_MEDIA_TYPE,
        headers=headers if headers else None,
    )


def http_exception_response(exc: HTTPException, request: Request) -> JSONResponse:
    detail = exc.detail
    detail_text = detail if isinstance(detail, str) else str(detail)
    payload = {
        "type": problem_type("http-exception"),
        "title": "HTTP Exception",
        "status": exc.status_code,
        "detail": detail_text,
        "instance": request.url.path,
    }
    return JSONResponse(
        status_code=exc.status_code,
        content=payload,
        media_type=PROBLEM_JSON_MEDIA_TYPE,
    )


def validation_exception_response(exc: RequestValidationError, request: Request) -> JSONResponse:
    # Without what was sent: it can be a password, and this is logged.
    errors = jsonable_encoder([{k: v for k, v in error.items() if k != "input"} for error in exc.errors()])
    logger.warning(
        "Validation error at %s %s: %s",
        request.method,
        request.url.path,
        errors,
        extra={
            "event": "exception.validation_error",
            "method": request.method,
            "route": request.url.path,
        },
    )
    payload = {
        "type": problem_type("validation-error"),
        "title": "Validation Error",
        "status": status.HTTP_422_UNPROCESSABLE_CONTENT,
        "detail": "Request validation failed.",
        "instance": request.url.path,
        "errors": errors,
    }
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content=payload,
        media_type=PROBLEM_JSON_MEDIA_TYPE,
    )


def unhandled_exception_response(request: Request) -> JSONResponse:
    payload = {
        "type": problem_type("internal-error"),
        "title": "Internal Server Error",
        "status": status.HTTP_500_INTERNAL_SERVER_ERROR,
        "detail": "An unexpected error occurred.",
        "instance": request.url.path,
    }
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content=payload,
        media_type=PROBLEM_JSON_MEDIA_TYPE,
    )
