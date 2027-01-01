"""Keep a hotel cancellation deadline's last revision on the purchase, after the deadline is removed.

One nullable column that the code from before doesn't know, so it runs on this schema too.

Revision ID: 032_cancellation_revision
Revises: 031_hotel_cancellations
Create Date: 2027-01-01 04:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "032_cancellation_revision"
down_revision: str | None = "031_hotel_cancellations"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("trip_purchases", sa.Column("cancellation_revision", sa.Uuid(), nullable=True))


def downgrade() -> None:
    op.drop_column("trip_purchases", "cancellation_revision")
