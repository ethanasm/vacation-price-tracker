"""Operator-level feature flags, backed by the ``feature_flags`` table.

A code registry (`KNOWN_FLAGS`) defines each flag's name, human description, and
default; the table stores the live ``enabled`` value. Reads fall back to the
registry default when a row is missing, so callers (including the worker) behave
correctly even before the rows are seeded.
"""

from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.models.feature_flag import FeatureFlag
from app.models.notification_rule import NotificationRule


class FeatureFlags:
    """Known feature-flag names (namespace only)."""

    EMAIL_NOTIFICATIONS = "email_notifications"
    PUSH_NOTIFICATIONS = "push_notifications"
    BETA_OPTIMIZER = "beta_optimizer"
    MULTI_CITY_TRIPS = "multi_city_trips"
    # Kill switches: on by default, turned off to stop a cost or abuse problem
    # without a deploy.
    CHAT = "chat"
    MANUAL_REFRESH = "manual_refresh"
    SUBSCRIPTIONS = "subscriptions"
    SPACED_CHECKS = "spaced_checks"
    HOTEL_CANCELLATION_REMINDERS = "hotel_cancellation_reminders"
    COMPARE_WEEKS = "compare_weeks"
    TRIP_RECEIPT = "trip_receipt"
    TRIP_DETAIL_V2 = "trip_detail_v2"
    JOURNEYS_V2 = "journeys_v2"


@dataclass(frozen=True)
class FeatureFlagSpec:
    name: str
    description: str
    default: bool


KNOWN_FLAGS: tuple[FeatureFlagSpec, ...] = (
    FeatureFlagSpec(
        FeatureFlags.EMAIL_NOTIFICATIONS,
        "Send daily price-drop email digests to users.",
        False,
    ),
    FeatureFlagSpec(
        FeatureFlags.PUSH_NOTIFICATIONS,
        "Send Expo push notifications to mobile devices on price drops.",
        False,
    ),
    FeatureFlagSpec(
        FeatureFlags.BETA_OPTIMIZER,
        "Enable the flexible-date optimizer (beta).",
        False,
    ),
    FeatureFlagSpec(
        FeatureFlags.MULTI_CITY_TRIPS,
        "Multi-city trips and a flight picked per leg.",
        True,
    ),
    FeatureFlagSpec(
        FeatureFlags.CHAT,
        "Kill switch: the assistant and the AI insights summary. Off stops all Groq calls.",
        True,
    ),
    FeatureFlagSpec(
        FeatureFlags.MANUAL_REFRESH,
        "Kill switch: user-triggered price refreshes. The daily check still runs.",
        True,
    ),
    FeatureFlagSpec(
        FeatureFlags.SUBSCRIPTIONS,
        "Trials, subscriptions and their limits for accounts created from now on. Accounts from before stay free.",
        False,
    ),
    FeatureFlagSpec(
        FeatureFlags.SPACED_CHECKS,
        "Check a trip every third day until 90 days before departure, then daily. Off checks every trip daily.",
        False,
    ),
    FeatureFlagSpec(
        FeatureFlags.HOTEL_CANCELLATION_REMINDERS,
        "Save a booked hotel's free cancellation deadline and remind before it. Off adds no new ones; saved ones still remind.",
        False,
    ),
    FeatureFlagSpec(
        FeatureFlags.COMPARE_WEEKS,
        "Find the cheapest dates for a round trip (/v1/comparisons). Off starts none; saved trips stay.",
        False,
    ),
    FeatureFlagSpec(
        FeatureFlags.TRIP_RECEIPT,
        "A trip's receipt with the user's own added costs. Off hides both and keeps what was saved.",
        False,
    ),
    FeatureFlagSpec(
        FeatureFlags.TRIP_DETAIL_V2,
        "The redesigned trip page on the website and in the app. Off shows the old one.",
        False,
    ),
    FeatureFlagSpec(
        FeatureFlags.JOURNEYS_V2,
        "The redesigned trips list, new trip, price review, plan and settings screens. Off shows the old ones.",
        False,
    ),
)

# Flags every signed-in client may read (``GET /v1/features``). The rest stay
# admin-only. The server enforces each flag regardless of what a client reads.
CLIENT_VISIBLE_FLAGS: tuple[str, ...] = (
    FeatureFlags.MULTI_CITY_TRIPS,
    FeatureFlags.HOTEL_CANCELLATION_REMINDERS,
    FeatureFlags.TRIP_RECEIPT,
    FeatureFlags.TRIP_DETAIL_V2,
    FeatureFlags.COMPARE_WEEKS,
    FeatureFlags.JOURNEYS_V2,
)

# Flags that change which flight prices a trip is compared against. Flipping one
# starts a new price series, so every alert's last-notified marker is cleared
# rather than let the next check read the switch as a price move.
_SERIES_RESET_FLAGS: frozenset[str] = frozenset({FeatureFlags.MULTI_CITY_TRIPS})

_SPECS: dict[str, FeatureFlagSpec] = {spec.name: spec for spec in KNOWN_FLAGS}


def canonical_flag_name(name: str) -> str | None:
    """Resolve ``name`` to the registry's own name constant, or ``None`` if unknown.

    Handlers log/echo the returned registry constant instead of the raw request
    value, so client-controlled text never reaches the logs (CWE-117).
    """
    spec = _SPECS.get(name)
    return spec.name if spec else None


async def is_feature_enabled(session: AsyncSession, name: str) -> bool:
    """Return a flag's live state, falling back to its registry default."""
    row = await session.get(FeatureFlag, name)
    if row is not None:
        return row.enabled
    spec = _SPECS.get(name)
    return spec.default if spec else False


async def list_feature_flags(session: AsyncSession) -> list[dict]:
    """List every known flag (merging registry metadata with the live state)."""
    rows = {row.name: row for row in (await session.execute(select(FeatureFlag))).scalars().all()}
    return [
        {
            "name": spec.name,
            "description": spec.description,
            "enabled": rows[spec.name].enabled if spec.name in rows else spec.default,
        }
        for spec in KNOWN_FLAGS
    ]


async def client_features(session: AsyncSession) -> dict[str, bool]:
    """The client-visible flags and their live state."""
    return {name: await is_feature_enabled(session, name) for name in CLIENT_VISIBLE_FLAGS}


async def set_feature_flag(session: AsyncSession, name: str, enabled: bool) -> None:
    """Upsert a flag's enabled state.

    Flipping a series-reset flag (see ``_SERIES_RESET_FLAGS``) also clears every
    notification rule's last-notified marker, in the same transaction.
    """
    if name in _SERIES_RESET_FLAGS and await is_feature_enabled(session, name) != enabled:
        await session.execute(update(NotificationRule).values(last_notified_price=None, last_notified_at=None))
    row = await session.get(FeatureFlag, name)
    if row is None:
        spec = _SPECS.get(name)
        row = FeatureFlag(
            name=name,
            description=spec.description if spec else name,
            enabled=enabled,
        )
    else:
        row.enabled = enabled
    row.updated_at = datetime.now(UTC)
    session.add(row)
    await session.commit()


async def ensure_feature_flags(session: AsyncSession) -> None:
    """Idempotently seed any missing known flags with their defaults."""
    existing = {name for (name,) in (await session.execute(select(FeatureFlag.name))).all()}
    created = False
    for spec in KNOWN_FLAGS:
        if spec.name not in existing:
            session.add(FeatureFlag(name=spec.name, description=spec.description, enabled=spec.default))
            created = True
    if created:
        await session.commit()
