from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

# Disable Langfuse telemetry for tests — must happen BEFORE any `app.*` import.
os.environ["LANGFUSE_PUBLIC_KEY"] = ""
os.environ["LANGFUSE_SECRET_KEY"] = ""

WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))


@pytest.fixture(autouse=True)
def _real_skiplagged_by_default(monkeypatch):
    """Pin ``mock_skiplagged_api`` off so the activity tests are deterministic
    regardless of the ambient ``MOCK_SKIPLAGGED_API``.

    The dev ``.env`` sets ``MOCK_SKIPLAGGED_API=true``, and Nx's ``run-commands``
    auto-loads ``.env`` — so ``pnpm verify`` / ``pnpm nx run worker:test:coverage``
    ran the activities down the *mock* branch, where the tests' patched
    ``SkiplaggedClient`` is never called (CI was green only because its fresh
    checkout has no ``.env``). Defaulting the flag off here makes the suite pass
    whether or not a ``.env`` is present; tests that exercise mock mode opt back
    in with their own ``monkeypatch.setattr(..., "mock_skiplagged_api", True)``,
    which runs after this fixture and wins.
    """
    from app.core.config import settings

    monkeypatch.setattr(settings, "mock_skiplagged_api", False)


@pytest.fixture
async def worker_db(monkeypatch, tmp_path):
    """A real SQLite database behind the price-check activities' AsyncSessionLocal."""
    import app.models  # noqa: F401 - registers every table
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
    from sqlalchemy.pool import NullPool
    from sqlmodel import SQLModel
    from sqlmodel.ext.asyncio.session import AsyncSession
    from worker.activities import price_check as pc

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'worker.db'}", poolclass=NullPool)
    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(pc, "AsyncSessionLocal", factory)
    yield factory
    await engine.dispose()


#: The user metered calls are billed to in tests that bind no subject of their own.
TEST_BILLING_USER_ID = "test-billing-user"


@pytest.fixture(autouse=True)
def spend_backend(monkeypatch):
    """Run the per-user meter on an in-memory backend, billed to a default user.

    Same fixture as the API suite's: the library's `MemoryBackend` does the
    real limit arithmetic from zero per test, and the default subject covers
    code that calls a provider client without going through an activity.
    """
    from contextvars import ContextVar

    import app.core.spend as spend_module
    from mcp_budget_governor import MemoryBackend

    backend = MemoryBackend()
    monkeypatch.setattr(spend_module, "_backend", backend)
    monkeypatch.setattr(spend_module, "_ledger", spend_module.MemoryLedger())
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


@pytest.fixture(autouse=True)
def _owner_lookup_without_db(monkeypatch):
    """Resolve a trip's owner without a database for payloads that carry no ``user_id``.

    Most activity tests build a `TripDetails` by hand and patch the provider
    client, with no database behind them. Tests of the lookup itself call
    `_load_owner_subject` through its original, which this fixture leaves
    reachable as ``price_check._load_owner_subject.__wrapped__``.
    """
    import app.core.spend as spend_module
    from worker.activities import price_check

    original = price_check._load_owner_subject

    async def _owner(_trip_id: str):
        return spend_module.Subject(user_id=TEST_BILLING_USER_ID)

    _owner.__wrapped__ = original
    monkeypatch.setattr(price_check, "_load_owner_subject", _owner)


@pytest.fixture(autouse=True)
def _no_route_insights_cache(monkeypatch):
    """Give the route-insights cache an empty in-memory Redis stand-in."""
    from unittest.mock import AsyncMock, MagicMock

    from worker.activities import price_check

    store: dict[str, str] = {}

    async def _get(key):
        return store.get(key)

    async def _set(key, value, ex=None):
        store[key] = value
        return True

    fake = MagicMock()
    fake.get = AsyncMock(side_effect=_get)
    fake.set = AsyncMock(side_effect=_set)
    fake.store = store
    monkeypatch.setattr(price_check, "redis_client", fake)
    return fake
