"""The costs a user adds to a trip's estimate.

A new table that the code from before doesn't know, so it runs on this schema too.

Revision ID: 033_trip_extra_costs
Revises: 032_cancellation_revision
Create Date: 2027-01-01 05:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "033_trip_extra_costs"
down_revision: str | None = "032_cancellation_revision"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "trip_extra_costs",
        sa.Column("trip_id", sa.Uuid(), sa.ForeignKey("trips.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("revision", sa.Uuid(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_table("trip_extra_costs")
