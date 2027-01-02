"""The picks an edit of a draft let go, and the confirmations that made a draft, each good once.

A new empty column and a new table that the code from before doesn't know, so it runs on this schema too.

Revision ID: 036_draft_dropped_picks
Revises: 035_trip_drafts
Create Date: 2027-01-02 02:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "036_draft_dropped_picks"
down_revision: str | None = "035_trip_drafts"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("trip_drafts", sa.Column("dropped_picks", sa.JSON(), nullable=True))
    op.create_table(
        "trip_draft_confirmations",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("key", sa.String(length=128), primary_key=True),
        sa.Column("trip_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, index=True),
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_table("trip_draft_confirmations")
    op.drop_column("trip_drafts", "dropped_picks")
