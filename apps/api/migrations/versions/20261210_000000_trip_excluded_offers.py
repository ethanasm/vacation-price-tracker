"""Add ``trip_excluded_offers`` for removing flights and hotels from tracking.

A user can remove one specific flight combination or hotel from a trip. Each
removal is a row keyed by a stable, versioned ``offer_key`` (``f1:...`` for
flights, ``h1:...`` for hotels) plus a human-readable ``label`` so the
"Removed from tracking" list can render without re-fetching the offer. The
unique constraint makes removing the same offer twice idempotent. Rows go away
with their trip (``ON DELETE CASCADE``). ``kind`` is a plain VARCHAR, never a
native enum.

Deploy-ahead rule: the deploy starts new images before running migrations, so
this revision ships on its own, ahead of any code that reads or writes the
table. Nothing in app code may touch ``trip_excluded_offers`` until this
revision has been applied everywhere.

Revision ID: 016_trip_excluded_offers
Revises: 015_snapshot_route_insights
Create Date: 2026-12-10 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "016_trip_excluded_offers"
down_revision: str | None = "015_snapshot_route_insights"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "trip_excluded_offers",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("trip_id", sa.UUID(), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("offer_key", sa.Text(), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["trip_id"], ["trips.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("trip_id", "kind", "offer_key", name="uq_trip_excluded_offers_trip_kind_key"),
    )


def downgrade() -> None:
    op.drop_table("trip_excluded_offers")
