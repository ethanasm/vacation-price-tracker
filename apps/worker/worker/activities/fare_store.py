"""Adding the fares a later search found to a price check that is already saved."""

import uuid

from app.db.session import AsyncSessionLocal
from app.models.snapshot_ticket import SnapshotTicketFares
from app.services.ticket_fares import Fares, merge_fares
from sqlalchemy import select


async def save_fares(snapshot_id: uuid.UUID, ticket_id: uuid.UUID, fares: Fares) -> None:
    """Add fares to the check's row under a row lock. No row (a check before this table): nothing to add to."""
    if not fares:
        return
    async with AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(SnapshotTicketFares)
                .where(SnapshotTicketFares.snapshot_id == snapshot_id, SnapshotTicketFares.ticket_id == ticket_id)
                .with_for_update()
            )
        ).scalar_one_or_none()
        if row is None:
            return
        row.fares = merge_fares(row.fares, fares)
        session.add(row)
        await session.commit()
