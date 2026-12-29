"""Add ``snapshot_ticket_fares``.

Every combination of flights one price check found a fare for, per ticket:
``fares`` maps the ticket's picks key (its legs' pick keys joined by ``|``) to
the fare. A check stores a price for the picked flights only in
``snapshot_ticket_prices``; this table is what lets a new pick show the prices
earlier checks already found for it. Kept as long as the snapshot.

Deploy-ahead rule: the deploy starts new images before running migrations, so
this revision ships on its own, ahead of any code that reads or writes the
table. Nothing in app code may touch it until this revision has been applied
everywhere.

Revision ID: 020_snapshot_ticket_fares
Revises: 019_user_approved
Create Date: 2026-12-29 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "020_snapshot_ticket_fares"
down_revision: str | None = "019_user_approved"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "snapshot_ticket_fares",
        sa.Column("snapshot_id", sa.UUID(), nullable=False),
        sa.Column("ticket_id", sa.UUID(), nullable=False),
        sa.Column("trip_id", sa.UUID(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("fares", _JSON, nullable=False),
        sa.ForeignKeyConstraint(["snapshot_id"], ["price_snapshots.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["ticket_id"], ["trip_tickets.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["trip_id"], ["trips.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("snapshot_id", "ticket_id"),
    )
    op.create_index("ix_snapshot_ticket_fares_ticket_created", "snapshot_ticket_fares", ["ticket_id", "created_at"])
    op.create_index("ix_snapshot_ticket_fares_trip_id", "snapshot_ticket_fares", ["trip_id"])


def downgrade() -> None:
    op.drop_table("snapshot_ticket_fares")
