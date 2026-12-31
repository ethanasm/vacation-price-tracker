"""Pytest fixtures for testing."""

import os

# Disable Langfuse telemetry for tests — must happen BEFORE any `app.*` import
# so the cached Settings singleton sees empty credentials and no traces ship.
os.environ["LANGFUSE_PUBLIC_KEY"] = ""
os.environ["LANGFUSE_SECRET_KEY"] = ""
# Whatever the developer's own .env says: tests of paying turn it on themselves, with Stripe faked.
os.environ["BILLING_MODE"] = "off"

import shutil  # noqa: E402
import tempfile  # noqa: E402
import uuid  # noqa: E402
from unittest.mock import AsyncMock, MagicMock  # noqa: E402

import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from app.core.constants import CookieNames, HeaderNames  # noqa: E402
from app.db.deps import get_db  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine  # noqa: E402
from sqlalchemy.pool import NullPool  # noqa: E402
from sqlmodel import SQLModel  # noqa: E402


@pytest.fixture(scope="session")
def anyio_backend():
    """Use asyncio for async tests."""
    return "asyncio"


@pytest.fixture(scope="session")
def schema_template(tmp_path_factory):
    """An empty SQLite database with every table, built once per test process.

    Creating the tables is far slower than copying the finished file, so
    `test_engine` copies this one for each test.
    """
    # Import all models so SQLAlchemy registers them with metadata
    from app.models import (
        Conversation,
        DeviceToken,
        Message,
        NotificationOutbox,
        NotificationRule,
        PriceSnapshot,
        Trip,
        TripFlightPrefs,
        TripHotelPrefs,
        User,
    )

    # Reference models to avoid unused import warnings
    _ = (
        User,
        Trip,
        TripFlightPrefs,
        TripHotelPrefs,
        PriceSnapshot,
        NotificationRule,
        NotificationOutbox,
        Conversation,
        Message,
        DeviceToken,
    )

    template = tmp_path_factory.mktemp("schema") / "template.db"
    engine = create_engine(f"sqlite:///{template}")
    SQLModel.metadata.create_all(engine)
    engine.dispose()
    return template


@pytest_asyncio.fixture(scope="function")
async def test_engine(schema_template):
    """Create a test database engine for each test.

    Uses a unique database file per test to avoid race conditions
    when tests run in parallel.
    """
    # Use unique file per test to avoid race conditions in parallel execution
    test_db_file = os.path.join(tempfile.gettempdir(), f"test_vacation_tracker_{uuid.uuid4().hex}.db")
    shutil.copyfile(schema_template, test_db_file)
    test_database_url = f"sqlite+aiosqlite:///{test_db_file}"

    engine = create_async_engine(
        test_database_url,
        connect_args={"check_same_thread": False},
        poolclass=NullPool,
    )

    yield engine

    await engine.dispose()

    # Clean up test DB after test
    if os.path.exists(test_db_file):
        try:
            os.remove(test_db_file)
        except OSError:
            pass  # Ignore cleanup errors


@pytest_asyncio.fixture(scope="function")
async def test_session(test_engine):
    """Create a test database session for each test."""
    async_session = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )

    async with async_session() as session:
        yield session
        await session.rollback()  # Rollback any uncommitted changes


@pytest.fixture(autouse=True)
def _allow_all_quota_redis():
    """Default the cost-ceiling quota client to allow-all so unit tests that call
    the middleware directly (without the `app` fixture) never touch a real Redis.

    Tests that want specific quota/breaker behavior monkeypatch
    `app.core.quota.redis_client` (or its `.eval`/`.get`) themselves.
    """
    import app.core.quota as quota_module
    from mcp_budget_governor import MemoryBackend

    async def allow_all_eval(script, _numkeys, *args):
        # The budget Lua INCRBYs and returns [within, total]; the daily-quota Lua
        # returns [allowed, remaining, retry_after]. Shape the reply to the script.
        if "INCRBY" in script:
            return [1, 0]
        return [1, 1_000_000, 0]

    mock = MagicMock()
    mock.eval = AsyncMock(side_effect=allow_all_eval)
    mock.get = AsyncMock(return_value=None)  # global budget: never tripped
    original, backend = quota_module.redis_client, quota_module._backend
    quota_module.redis_client = mock
    # The daily counters start each test at zero.
    quota_module._backend = MemoryBackend()
    yield
    quota_module.redis_client, quota_module._backend = original, backend


#: The user metered calls are billed to in tests that bind no subject of their own.
TEST_BILLING_USER_ID = "test-billing-user"


@pytest.fixture(autouse=True)
def spend_backend(monkeypatch):
    """Run the per-user meter on an in-memory backend, billed to a default user.

    The backend is the library's `MemoryBackend`, so reservations and caps do
    their real arithmetic and each test starts from zero. The default subject
    stands in for the route or activity that binds one in production; tests of
    unattributed calls put a `ContextVar` with a `None` default back.
    """
    from contextvars import ContextVar

    import app.core.spend as spend_module
    from mcp_budget_governor import MemoryBackend

    backend = MemoryBackend()
    monkeypatch.setattr(spend_module, "_backend", backend)
    monkeypatch.setattr(spend_module, "_ledger", spend_module.MemoryLedger())
    monkeypatch.setattr(spend_module, "_allowances", spend_module.MemoryAllowanceStore())
    monkeypatch.setattr(
        spend_module,
        "_subject",
        # Subject is a frozen dataclass, so sharing one default is safe.
        ContextVar(
            "spend_subject_test",
            default=spend_module.Subject(user_id=TEST_BILLING_USER_ID),  # noqa: B039
        ),
    )
    return backend


@pytest.fixture(autouse=True)
def limit_store(monkeypatch):
    """Keep the outside-limit counts in memory, from zero per test."""
    import app.core.limits as limits_module

    store = limits_module.MemoryUsageStore()
    monkeypatch.setattr(limits_module, "_store", store)
    return store


@pytest.fixture
def mock_redis():
    """Mock Redis client for testing."""
    mock = MagicMock()
    mock.set = AsyncMock(return_value=True)
    mock.get = AsyncMock(return_value=None)
    mock.delete = AsyncMock(return_value=1)
    mock.ttl = AsyncMock(return_value=1800)
    mock.ping = AsyncMock(return_value=True)
    # Rate limiting Lua script returns [allowed, remaining, retry_after]
    mock.eval = AsyncMock(return_value=[1, 99, 0])
    return mock


@pytest.fixture
def idempotency_store(mock_redis, monkeypatch) -> dict[str, str]:
    """What the idempotency middleware keeps, with Redis's real ``nx`` behavior."""
    from app.middleware import idempotency

    kept: dict[str, str] = {}

    async def keep(key, value, ex=None, nx=False):
        if nx and key in kept:
            return None
        kept[key] = value
        return True

    mock_redis.get.side_effect = kept.get
    mock_redis.set.side_effect = keep
    mock_redis.delete.side_effect = lambda *keys: [kept.pop(key, None) for key in keys]
    monkeypatch.setattr(idempotency, "redis_client", mock_redis)
    return kept


@pytest.fixture
def mock_temporal_client():
    """Mock Temporal client for testing."""
    mock = MagicMock()
    mock.start_workflow = AsyncMock()
    mock.get_workflow_handle = MagicMock()
    return mock


@pytest.fixture
def app(test_session, mock_redis, mock_temporal_client):
    """Create FastAPI test application."""
    from app.main import app as fastapi_app

    # Override dependencies
    async def override_get_db():
        yield test_session

    fastapi_app.dependency_overrides[get_db] = override_get_db

    # Mock redis_client globally
    import app.core.quota as quota_module
    import app.main as main_module
    import app.middleware.idempotency as idempotency_module
    import app.middleware.rate_limit as rate_limit_module
    import app.routers.auth as auth_module

    auth_module.redis_client = mock_redis
    idempotency_module.redis_client = mock_redis
    rate_limit_module.redis_client = mock_redis
    quota_module.redis_client = mock_redis
    main_module.redis_client = mock_redis

    # Mock temporal_client globally
    import app.db.temporal as temporal_module

    temporal_module.temporal_client = mock_temporal_client

    yield fastapi_app

    # Clean up
    fastapi_app.dependency_overrides.clear()
    temporal_module.temporal_client = None


@pytest.fixture
def client(app):
    """Create test client."""
    return TestClient(app)


@pytest.fixture
def csrf_token():
    """Provide a deterministic CSRF token for tests."""
    return "test-csrf-token"


@pytest.fixture
def csrf_headers(csrf_token):
    """Standard CSRF headers for unsafe requests."""
    return {HeaderNames.CSRF_TOKEN: csrf_token}


@pytest.fixture
def client_with_csrf(client, csrf_token):
    """Test client preloaded with a CSRF cookie."""
    client.cookies.set(CookieNames.CSRF_TOKEN, csrf_token)
    client.headers.update({HeaderNames.CSRF_TOKEN: csrf_token})
    return client


@pytest.fixture
def mock_oauth_token():
    """Mock Google OAuth token response."""
    return {
        "access_token": "mock_google_access_token",
        "token_type": "Bearer",
        "expires_in": 3600,
        "scope": "openid email profile",
        "userinfo": {
            "sub": "google_user_123",
            "email": "test@example.com",
            "email_verified": True,
            "name": "Test User",
        },
    }


@pytest.fixture
def ai_allowed(monkeypatch):
    """For tests of the chat loop with no user in a database: they allowed the AI companies their data."""
    monkeypatch.setattr("app.services.chat._still_allowed", AsyncMock(return_value=True))
