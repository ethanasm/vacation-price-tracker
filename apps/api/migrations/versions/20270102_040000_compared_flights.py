"""The flights a trip's chart compares with the tracked ones, and when the flights of a saved fare fly.

A new table, and an empty column on ``snapshot_ticket_fares``, that the code from before doesn't know, so it runs on
this schema too.

Revision ID: 038_compared_flights
Revises: 037_drop_beta_optimizer_flag
Create Date: 2027-01-02 04:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "038_compared_flights"
down_revision: str | None = "037_drop_beta_optimizer_flag"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "trip_compared_flights",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("trip_id", sa.Uuid(), sa.ForeignKey("trips.id", ondelete="CASCADE"), nullable=False),
        sa.Column("slot", sa.Integer(), nullable=False),
        sa.Column("flights", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("trip_id", "slot", name="uq_trip_compared_flights_slot"),
    )
    op.add_column(
        "snapshot_ticket_fares",
        sa.Column("flights", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=True),
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("snapshot_ticket_fares", "flights")
    op.drop_table("trip_compared_flights")
