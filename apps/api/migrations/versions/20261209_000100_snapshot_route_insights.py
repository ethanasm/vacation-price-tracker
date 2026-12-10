"""Add ``price_snapshots.route_insights`` for Google's route price insights.

Google Flights returns a per-route price verdict (low/typical/high), a typical
price band and a recent price history alongside the fares. The worker stores
that blob next to ``raw_data`` so the pair-verdict UI can read it without
re-fetching. Nullable, no backfill: snapshots taken before this column (and
providers that don't expose insights) simply have no insights.

Revision ID: 015_snapshot_route_insights
Revises: 014_drop_sms_options
Create Date: 2026-12-09 00:01:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "015_snapshot_route_insights"
down_revision: str | None = "014_drop_sms_options"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "price_snapshots",
        sa.Column("route_insights", sa.JSON(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("price_snapshots", "route_insights")
