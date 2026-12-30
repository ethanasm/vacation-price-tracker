"""Alembic environment configuration for async migrations."""

# ruff: noqa: E402
# We intentionally load dotenv before other imports to ensure env vars are available

import asyncio
from logging.config import fileConfig

from dotenv import load_dotenv

# Load .env from current working directory (project root)
# Run alembic from project root: uv run alembic upgrade head
load_dotenv()

from alembic import context
from app.core.config import settings
from app.models import (  # noqa: F401
    Conversation,
    Message,
    NotificationRule,
    PriceSnapshot,
    SnapshotLegOffers,
    SnapshotTicketFares,
    SnapshotTicketPrice,
    Trip,
    TripFlightPrefs,
    TripHotelPrefs,
    TripLeg,
    TripTicket,
    User,
)
from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config
from sqlmodel import SQLModel

# Alembic Config object
config = context.config

# Set sqlalchemy.url from settings
config.set_main_option("sqlalchemy.url", settings.database_url)

# Interpret the config file for Python logging
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# Target metadata for autogenerate
target_metadata = SQLModel.metadata

# Kept in the database without a model, until a migration of its own drops it.
UNUSED_TABLES = {"app_settings"}


def include_object(_object, name, type_, reflected, _compare_to) -> bool:
    """Stop autogenerate from proposing to drop the unused tables."""
    return not (type_ == "table" and reflected and name in UNUSED_TABLES)


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    This configures the context with just a URL and not an Engine,
    though an Engine is acceptable here as well. By skipping the Engine
    creation we don't even need a DBAPI to be available.

    Calls to context.execute() here emit the given string to the
    script output.
    """
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        include_object=include_object,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    """Run migrations using the provided connection."""
    context.configure(connection=connection, target_metadata=target_metadata, include_object=include_object)

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """Run migrations in 'online' mode with async engine."""
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode."""
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
