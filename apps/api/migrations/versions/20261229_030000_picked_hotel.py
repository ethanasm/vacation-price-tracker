"""Add the hotel a user picked for a trip.

``trip_hotel_prefs.picked_hotel_key`` is the pick, as the hotel's stable key
(``h1:`` and the normalized name), so it survives a change of price source.
``picked_hotel_name`` keeps the name to show when a check no longer lists the
hotel. Both are null until the user picks one.

Deploy-ahead rule: the deploy starts new images before running migrations, so
this revision ships ahead of any code that reads or writes the columns.

Revision ID: 023_picked_hotel
Revises: 022_fare_rules
Create Date: 2026-12-29 03:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "023_picked_hotel"
down_revision: str | None = "022_fare_rules"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("trip_hotel_prefs", sa.Column("picked_hotel_key", sa.String(300), nullable=True))
    op.add_column("trip_hotel_prefs", sa.Column("picked_hotel_name", sa.String(300), nullable=True))


def downgrade() -> None:
    op.drop_column("trip_hotel_prefs", "picked_hotel_name")
    op.drop_column("trip_hotel_prefs", "picked_hotel_key")
