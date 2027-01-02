"""Adding the fares a later search found to a price check that is already saved."""

import uuid
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

from app.db.session import AsyncSessionLocal
from app.models.snapshot_ticket import SnapshotTicketFares
from app.services.ticket_fares import Fares, add_fares
from sqlalchemy import select

# A fare found later than this after a check is not that check's price.
SAME_CHECK = timedelta(hours=6)


async def save_fares(
    snapshot_id: uuid.UUID, ticket_id: uuid.UUID, fares: Fares, search: str, flights: Mapping[str, dict[str, Any]] | None = None
) -> None:
    """Add fares, and when their flights fly, to the check's row under a row lock.

    Nothing is added when there is no row (a check before this table), when the
    check is hours old, or when the trip was edited and the row answers another
    ``search``: the next check saves its own.
    """
    if not fares:
        return
    async with AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(SnapshotTicketFares)
                .where(
                    SnapshotTicketFares.snapshot_id == snapshot_id,
                    SnapshotTicketFares.ticket_id == ticket_id,
                    SnapshotTicketFares.created_at >= datetime.now(UTC) - SAME_CHECK,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        merged = add_fares(row.fares, fares, search) if row is not None else None
        if row is None or merged is None:
            return
        row.fares = merged
        if flights:
            row.flights = {**(row.flights or {}), **flights}
        session.add(row)
        await session.commit()
