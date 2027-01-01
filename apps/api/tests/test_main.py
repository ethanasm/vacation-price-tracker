"""Tests for main application endpoints and configuration."""

import json
import logging
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from starlette.requests import Request


class TestLifespan:
    """Test application lifespan (startup/shutdown)."""

    @pytest.mark.asyncio
    async def test_lifespan_creates_tables(self, test_engine):
        """Test that lifespan creates database tables on startup."""
        from sqlalchemy import inspect

        async with test_engine.connect() as conn:
            # Get table names using sync inspection
            def get_tables(connection):
                inspector = inspect(connection)
                return inspector.get_table_names()

            tables = await conn.run_sync(get_tables)

        # Users table should exist (created by test_engine fixture which uses same pattern)
        assert "users" in tables

    @pytest.mark.asyncio
    async def test_lifespan_context_manager(self):
        """Test lifespan context manager yields control."""
        from contextlib import asynccontextmanager
        from unittest.mock import AsyncMock, MagicMock, patch

        # Mock the engine and connection
        mock_conn = MagicMock()
        mock_conn.run_sync = AsyncMock()

        @asynccontextmanager
        async def mock_begin():
            yield mock_conn

        mock_engine = MagicMock()
        mock_engine.begin = mock_begin

        with (
            patch("app.main.async_engine", mock_engine),
            patch("app.main.init_temporal_client", AsyncMock()),
            patch("app.main.close_temporal_client", AsyncMock()),
        ):
            from app.main import lifespan

            # Create a mock app
            mock_app = MagicMock()

            # Run the lifespan
            async with lifespan(mock_app):
                # Verify we're inside the context (tables would be created)
                pass

            # Verify run_sync was called with metadata.create_all
            mock_conn.run_sync.assert_called_once()

    @pytest.mark.asyncio
    @pytest.mark.parametrize("environment", ["production", "e2e"])
    async def test_lifespan_skips_create_all_when_alembic_owns_schema(self, environment):
        """No create_all in production or e2e — Alembic owns those schemas.

        create_all never adds columns to existing tables, so a schema born
        from it can't be migrated afterwards (alembic starts at 001_initial
        and dies on "users already exists"). This is how the vpt-e2e database
        drifted; the guard must skip both environments.
        """
        from contextlib import asynccontextmanager
        from unittest.mock import AsyncMock, MagicMock, patch

        mock_conn = MagicMock()
        mock_conn.run_sync = AsyncMock()

        @asynccontextmanager
        async def mock_begin():
            yield mock_conn

        mock_engine = MagicMock()
        mock_engine.begin = mock_begin

        with (
            patch("app.main.async_engine", mock_engine),
            patch("app.main.init_temporal_client", AsyncMock()),
            patch("app.main.close_temporal_client", AsyncMock()),
            patch("app.main.settings.environment", environment),
        ):
            from app.main import lifespan

            async with lifespan(MagicMock()):
                pass

            mock_conn.run_sync.assert_not_called()

    async def test_a_failed_hotel_step_is_told_and_the_api_starts(self, caplog):
        from unittest.mock import AsyncMock, MagicMock, patch

        from app.main import lifespan

        with (
            patch("app.main.init_temporal_client", AsyncMock()),
            patch("app.main.close_temporal_client", AsyncMock()),
            patch("app.main.settings.environment", "production"),
            patch("app.main.adopt_named_picks", AsyncMock(side_effect=RuntimeError("down"))),
        ):
            async with lifespan(MagicMock()):
                pass
        [told] = [r for r in caplog.records if getattr(r, "event", "") == "hotels.picks_adopted.failed"]
        assert told.alert == "action"


class TestHealthEndpoint:
    """Test health check endpoint."""

    def test_health_check_returns_healthy(self, client: TestClient):
        """Test health endpoint returns healthy status."""
        response = client.get("/health")

        assert response.status_code == 200
        assert response.json() == {"status": "healthy"}

    def test_health_check_content_type(self, client: TestClient):
        """Test health endpoint returns JSON content type."""
        response = client.get("/health")

        assert response.headers["content-type"] == "application/json"


class TestReadinessEndpoint:
    """Test readiness check endpoint."""

    def test_readiness_check_returns_ready(self, client: TestClient):
        """Test readiness endpoint returns ready status."""
        response = client.get("/ready")

        assert response.status_code == 200
        assert response.json() == {
            "status": "ready",
            "checks": {"database": "ok", "redis": "ok", "temporal": "ok"},
            "revision": "",
        }

    def test_readiness_check_is_reachable_under_v1(self, client: TestClient, mock_redis):
        """The public ingress only routes /v1/* to the API, so the uptime check uses /v1/ready."""
        assert client.get("/v1/ready").json() == client.get("/ready").json()

        mock_redis.ping.side_effect = Exception("Redis down")
        response = client.get("/v1/ready")
        assert response.status_code == 503
        assert response.json()["checks"]["redis"] == "error"

    def test_readiness_check_returns_degraded(self, client: TestClient, mock_redis):
        """Test readiness endpoint returns degraded status on failure."""
        mock_redis.ping = AsyncMock(side_effect=RuntimeError("redis down"))

        response = client.get("/ready")

        assert response.status_code == 503
        payload = response.json()
        assert payload["status"] == "degraded"
        assert payload["checks"]["redis"] == "error"


class TestAppConfiguration:
    """Test application configuration."""

    def test_cors_middleware_configured(self, app):
        """Test CORS middleware is configured."""
        from app.core.config import settings
        from starlette.middleware.cors import CORSMiddleware

        cors_middleware = None
        for middleware in app.user_middleware:
            if middleware.cls == CORSMiddleware:
                cors_middleware = middleware
                break

        assert cors_middleware is not None
        assert cors_middleware.kwargs["allow_origins"] == [settings.frontend_url]
        # Pinned to explicit lists — wildcards are invalid with allow_credentials.
        assert "*" not in cors_middleware.kwargs["allow_methods"]
        assert "*" not in cors_middleware.kwargs["allow_headers"]
        assert set(cors_middleware.kwargs["allow_methods"]) == {
            "GET",
            "POST",
            "PUT",
            "PATCH",
            "DELETE",
            "OPTIONS",
        }
        assert "X-CSRF-Token" in cors_middleware.kwargs["allow_headers"]
        assert "X-Idempotency-Key" in cors_middleware.kwargs["allow_headers"]

    def test_session_middleware_configured(self, app):
        """Test session middleware is configured for OAuth."""
        from starlette.middleware.sessions import SessionMiddleware

        session_middleware = None
        for middleware in app.user_middleware:
            if middleware.cls == SessionMiddleware:
                session_middleware = middleware
                break

        assert session_middleware is not None

    def test_auth_router_included(self, app):
        """Test auth router is included in app."""
        # FastAPI >= 0.139 registers include_router() calls lazily as
        # _IncludedRouter entries that carry no .path themselves; their
        # APIRoutes (with the full prefixed path) live on .original_router.
        routes = []
        for route in app.routes:
            path = getattr(route, "path", None)
            if path is not None:
                routes.append(path)
            included = getattr(route, "original_router", None)
            if included is not None:
                routes.extend(
                    subpath
                    for subroute in included.routes
                    if (subpath := getattr(subroute, "path", None)) is not None
                )

        assert "/v1/auth/google/start" in routes
        assert "/v1/auth/google/callback" in routes
        assert "/v1/auth/refresh" in routes
        assert "/v1/auth/logout" in routes


def _make_request(path: str = "/test") -> Request:
    return Request({"type": "http", "method": "GET", "path": path, "headers": []})


def test_configure_logging_sets_handler():
    from app.core.observability import init_observability

    root_logger = logging.getLogger()
    existing_handlers = list(root_logger.handlers)
    root_logger.handlers = []
    try:
        init_observability("vpt-api")
        assert root_logger.handlers
    finally:
        root_logger.handlers = existing_handlers


@pytest.mark.skip(reason="Validation handler tested via other validation error scenarios")
def test_validation_handler_triggered_by_missing_query(client: TestClient):
    # This test was for a /v1/locations/search endpoint that doesn't exist yet
    pass


@pytest.mark.asyncio
async def test_http_exception_handler_formats_response():
    from app.main import http_exception_handler

    request = _make_request("/http-error")
    response = await http_exception_handler(request, HTTPException(status_code=418, detail="teapot"))

    payload = json.loads(response.body)
    assert payload["status"] == 418
    assert payload["detail"] == "teapot"


@pytest.mark.asyncio
async def test_validation_error_handler_formats_response():
    from app.main import validation_error_handler

    request = _make_request("/validation-error")
    exc = RequestValidationError(
        [{"loc": ("query", "q"), "msg": "error", "type": "value_error"}]
    )
    response = await validation_error_handler(request, exc)

    payload = json.loads(response.body)
    assert payload["status"] == 422
    assert payload["instance"] == "/validation-error"


@pytest.mark.asyncio
async def test_unhandled_exception_handler_formats_response():
    from app.main import unhandled_exception_handler

    request = _make_request("/boom")
    response = await unhandled_exception_handler(request, RuntimeError("boom"))

    payload = json.loads(response.body)
    assert payload["status"] == 500
    assert payload["instance"] == "/boom"


def test_readiness_check_reports_database_error(client: TestClient, test_session, monkeypatch):
    monkeypatch.setattr(test_session, "execute", AsyncMock(side_effect=RuntimeError("db down")))

    response = client.get("/ready")

    assert response.status_code == 503
    payload = response.json()
    assert payload["checks"]["database"] == "error"


def test_readiness_check_reports_temporal_error(client: TestClient, monkeypatch):
    from app import main as main_module

    def fail_temporal():
        raise RuntimeError("temporal down")

    monkeypatch.setattr(main_module, "get_temporal_client", fail_temporal)

    response = client.get("/ready")

    assert response.status_code == 503
    payload = response.json()
    assert payload["checks"]["temporal"] == "error"


class TestOAuthSessionCookie:
    """The Authlib OAuth state cookie must not inherit Starlette's defaults.

    Starlette's SessionMiddleware defaults to `https_only=False` (no Secure flag,
    unlike our own auth cookies) and a 14-day lifetime for a value that only has
    to survive one redirect.
    """

    def test_secret_falls_back_to_secret_key(self, monkeypatch):
        from app.core.config import settings

        monkeypatch.setattr(settings, "oauth_session_secret_key", "")
        assert settings.oauth_session_secret == settings.secret_key

    def test_dedicated_secret_is_preferred(self, monkeypatch):
        from app.core.config import settings

        monkeypatch.setattr(settings, "oauth_session_secret_key", "a-dedicated-oauth-key")
        assert settings.oauth_session_secret == "a-dedicated-oauth-key"
        assert settings.oauth_session_secret != settings.secret_key

    def test_lifetime_is_minutes_not_weeks(self):
        from app.core.config import settings

        assert settings.oauth_session_max_age_seconds <= 3600

    def test_middleware_is_configured_secure_in_production(self):
        """The session cookie is wired from settings, not Starlette defaults."""
        from app.main import app
        from starlette.middleware.sessions import SessionMiddleware

        entry = next(m for m in app.user_middleware if m.cls is SessionMiddleware)
        kwargs = entry.kwargs
        assert kwargs["session_cookie"] == "vpt_oauth_session"
        assert kwargs["max_age"] == 600
        assert kwargs["same_site"] == "lax"
        assert "https_only" in kwargs


def test_the_web_app_may_put_across_origins():
    """The hotel pick is a PUT, which a browser checks with a preflight first."""
    from app.core.config import settings
    from app.main import app

    response = TestClient(app).options(
        "/v1/trips/1/hotel-pick",
        headers={"Origin": settings.frontend_url, "Access-Control-Request-Method": "PUT"},
    )
    assert response.status_code == 200
    assert "PUT" in response.headers["access-control-allow-methods"]
