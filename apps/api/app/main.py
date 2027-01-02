"""FastAPI application entry point."""

import logging
import os
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import SQLModel
from starlette.middleware.sessions import SessionMiddleware

from app import models  # noqa: F401 - Import to register models
from app.core.config import settings
from app.core.errors import (
    AppError,
    http_exception_response,
    problem_details_response,
    unhandled_exception_response,
    validation_exception_response,
)
from app.core.feature_flags import ensure_feature_flags
from app.core.observability import flush as flush_observability
from app.core.observability import init_observability
from app.core.telemetry import flush as flush_telemetry
from app.db.deps import get_db
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal, async_engine
from app.db.temporal import close_temporal_client, get_temporal_client, init_temporal_client
from app.metrics.reporter import start_metrics, stop_metrics
from app.middleware.csrf import csrf_middleware
from app.middleware.idempotency import idempotency_middleware
from app.middleware.rate_limit import rate_limit_middleware
from app.middleware.request_log import RequestLogMiddleware
from app.middleware.security_headers import security_headers_middleware
from app.routers import (
    account,
    admin,
    apple_auth,
    auth,
    billing,
    booking,
    bundle,
    chat,
    compared_flights,
    comparisons,
    device_tokens,
    extra_costs,
    feature_flags,
    features,
    hotel_cancellation,
    insights,
    notifications,
    review_sign_in,
    sse,
    telemetry,
    trip_drafts,
    trip_legs,
    trips,
    user_access,
    users,
)
from app.services.hotel_identity import adopt_named_picks

init_observability("vpt-api")
logger = logging.getLogger(__name__)

# Remote debugging: set DEBUG=1 and start PyCharm's debug server first
if os.getenv("DEBUG") == "1":
    try:
        import pydevd_pycharm

        pydevd_pycharm.settrace(
            "host.docker.internal",
            port=5678,
            suspend=False,
        )
        logger.info("Connected to PyCharm debug server on host:5678")
    except Exception as e:
        logger.warning(f"PyCharm debug connection failed: {e}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize resources on startup, cleanup on shutdown."""
    # Create database tables only where the schema is throwaway (local dev,
    # unit tests). Production AND the e2e stack are Alembic-owned
    # (`pnpm prod:db:migrate` / `pnpm e2e:db:migrate`); auto-creating there
    # races migrations and leaves the DB with tables but no alembic_version
    # stamp. That is exactly how the vpt-e2e database drifted: born from
    # create_all (which never adds columns to existing tables), every
    # subsequent `alembic upgrade head` failed at 001_initial on
    # "users already exists", and new-column schema never arrived.
    if settings.environment not in ("production", "e2e"):
        async with async_engine.begin() as conn:
            await conn.run_sync(SQLModel.metadata.create_all)

    # Seed any missing feature flags / app settings (idempotent). The tables
    # exist via create_all in dev and via Alembic in prod; guarded so a
    # pre-migration boot doesn't crash.
    try:
        async with AsyncSessionLocal() as session:
            await ensure_feature_flags(session)
    except Exception as exc:
        logger.warning(
            "Feature-flag seeding skipped",
            exc_info=exc,
            extra={"event": "feature_flags.seed.skip"},
        )

    try:
        async with AsyncSessionLocal() as session:
            await adopt_named_picks(session)
    except Exception as exc:
        logger.warning(
            "Hotel picks saved by name have no price: giving them their property failed",
            exc_info=exc,
            extra={"event": "hotels.picks_adopted.failed", "alert": "action"},
        )

    # Initialize Temporal client
    await init_temporal_client()

    metrics = start_metrics("vpt-api", database=True)
    logger.info("API starting", extra={"event": "api.start", "revision": settings.revision[:7]})

    yield

    # Cleanup
    await stop_metrics(metrics)
    close_temporal_client()
    # Logs first: Langfuse can block for seconds when it is unreachable, and Docker stops us after ten.
    flush_observability()
    flush_telemetry()


app = FastAPI(
    title=settings.project_name,
    version="0.1.0",
    docs_url="/docs" if not settings.is_production else None,
    redoc_url="/redoc" if not settings.is_production else None,
    lifespan=lifespan,
)

app.middleware("http")(idempotency_middleware)
# Outside idempotency, so a refused request never touches its key.
app.middleware("http")(csrf_middleware)
app.middleware("http")(rate_limit_middleware)

# CORS middleware
allowed_origins = settings.cors_allowed_origins_list or [settings.frontend_url]
if settings.is_production:
    if "*" in allowed_origins or len(allowed_origins) != 1:
        raise RuntimeError(
            "CORS_ALLOWED_ORIGINS must be a single, explicit origin in production."
        )
# Pin explicit method/header allowlists. The wildcard ("*") form is invalid
# alongside allow_credentials=True per the Fetch spec (browsers reject a wildcard
# ACAO/ACAH on credentialed requests), so we enumerate exactly what the frontend
# sends: JSON bodies, the CSRF double-submit header, and the idempotency key.
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-CSRF-Token", "X-Idempotency-Key", "Authorization"],
)
# Authlib's OAuth `state`/`nonce` store. Starlette's defaults are wrong for this
# use: `https_only=False` (so no Secure flag, unlike our own auth cookies, which
# set it via get_cookie_params) and a 14-day lifetime for something that only has
# to survive one redirect. Sign it with a dedicated key when one is configured so
# the OAuth store isn't sharing SECRET_KEY with the access/refresh/unsubscribe
# JWTs.
app.add_middleware(
    SessionMiddleware,
    secret_key=settings.oauth_session_secret,
    session_cookie="vpt_oauth_session",
    max_age=settings.oauth_session_max_age_seconds,
    same_site="lax",
    https_only=settings.is_production,
)

# Registered outside everything above: baseline security headers land on every
# response, including CORS preflight and error responses.
app.middleware("http")(security_headers_middleware)

# Registered last so it is the outermost layer: it times the whole request and
# also sees the ones another middleware refuses.
app.add_middleware(RequestLogMiddleware)

# Include routers
app.include_router(auth.router, tags=["auth"])
# Locked once a trial or subscription has ended (booking locks its one signed-in route itself).
_LOCKED = [Depends(account.require_open_account)]
app.include_router(chat.router, tags=["chat"], dependencies=_LOCKED)
app.include_router(sse.router, tags=["sse"], dependencies=_LOCKED)
app.include_router(trips.router, tags=["trips"], dependencies=_LOCKED)
app.include_router(trip_legs.router, dependencies=_LOCKED)
app.include_router(compared_flights.router, dependencies=_LOCKED)
app.include_router(extra_costs.router, dependencies=_LOCKED)
app.include_router(hotel_cancellation.router, dependencies=_LOCKED)
app.include_router(comparisons.router, tags=["comparisons"], dependencies=_LOCKED)
app.include_router(trip_drafts.router, dependencies=_LOCKED)
app.include_router(booking.router)
app.include_router(insights.router, tags=["insights"], dependencies=_LOCKED)
app.include_router(notifications.router)
app.include_router(device_tokens.router)
app.include_router(users.router)
app.include_router(account.router)
app.include_router(billing.router)
app.include_router(bundle.router)
app.include_router(apple_auth.router)
app.include_router(review_sign_in.router)
app.include_router(telemetry.router)
app.include_router(admin.router)
app.include_router(feature_flags.router)
app.include_router(features.router)
app.include_router(user_access.router)


@app.exception_handler(AppError)
async def app_error_handler(request: Request, exc: AppError):
    return problem_details_response(exc, request)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    return validation_exception_response(exc, request)


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    return http_exception_response(exc, request)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    logger.exception(
        "Unhandled exception",
        exc_info=exc,
        extra={"event": "exception.unhandled", "route": request.url.path},
    )
    return unhandled_exception_response(request)


@app.get("/health")
async def health_check():
    """Health check endpoint."""
    return {"status": "healthy"}


@app.get("/ready")
@app.get("/v1/ready", include_in_schema=False)
async def readiness_check(session: AsyncSession = Depends(get_db)):
    """Readiness probe endpoint.

    Served at ``/ready`` for the compose healthcheck and the deploy gate (both
    on the host), and at ``/v1/ready`` for the outside uptime check: the public
    ingress routes only ``/v1/*`` to the API, so ``/ready`` is not reachable
    from the internet.
    """
    checks: dict[str, str] = {}
    status_code = 200

    try:
        await session.execute(text("SELECT 1"))
        checks["database"] = "ok"
    except Exception as exc:
        logger.warning(
            "Readiness check failed for database", exc_info=exc, extra={"event": "ready.check.database.fail"}
        )
        checks["database"] = "error"
        status_code = 503

    try:
        await redis_client.ping()
        checks["redis"] = "ok"
    except Exception as exc:
        logger.warning("Readiness check failed for redis", exc_info=exc, extra={"event": "ready.check.redis.fail"})
        checks["redis"] = "error"
        status_code = 503

    try:
        get_temporal_client()
        checks["temporal"] = "ok"
    except Exception as exc:
        logger.warning(
            "Readiness check failed for temporal", exc_info=exc, extra={"event": "ready.check.temporal.fail"}
        )
        checks["temporal"] = "error"
        status_code = 503

    status_label = "ready" if status_code == 200 else "degraded"
    return JSONResponse(
        {"status": status_label, "checks": checks, "revision": settings.revision[:7]}, status_code=status_code
    )
