"""Trips whose prices are being reviewed before they are tracked.

A new table that the code from before doesn't know, so it runs on this schema too.

Revision ID: 035_trip_drafts
Revises: 034_verified_email
Create Date: 2027-01-02 01:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "035_trip_drafts"
down_revision: str | None = "034_verified_email"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "trip_drafts",
        sa.Column("trip_id", sa.Uuid(), sa.ForeignKey("trips.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("notification", sa.JSON(), nullable=False),
        sa.Column("searched_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("start_failed", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_trip_drafts_expires_at", "trip_drafts", ["expires_at"])


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # Without its row a draft would be listed as a paused trip nobody made.
    op.execute(
        "DELETE FROM trips WHERE status IN ('paused', 'expired') AND id IN (SELECT trip_id FROM trip_drafts)"
    )
    op.drop_table("trip_drafts")
