"""Add ``trip_purchases`` and ``notification_outbox.threshold_note``.

A user can mark a trip's flights or hotel as bought. Each purchase is one row
(price paid, date, a human-readable ``label`` and the optional ``offer_key`` of
the pick it came from), kept as a record while that side stops being tracked.
The unique constraint on (``trip_id``, ``kind``) allows one purchase per side
per trip and leads with ``trip_id``, so no separate index on it is needed. Rows
go away with their trip (``ON DELETE CASCADE``). ``kind`` is a plain VARCHAR,
never a native enum.

``notification_outbox.threshold_note`` carries the reason a converted alert
threshold applies ("Watching hotels under ...") so the alert email can render
it verbatim. It is nullable, so existing rows are untouched.

Deploy-ahead rule: the deploy starts new images before running migrations, so
this revision ships on its own, ahead of any code that reads or writes the
table or the column. Nothing in app code may touch ``trip_purchases`` or
``threshold_note`` until this revision has been applied everywhere.

Revision ID: 017_trip_purchases
Revises: 016_trip_excluded_offers
Create Date: 2026-12-10 01:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "017_trip_purchases"
down_revision: str | None = "016_trip_excluded_offers"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "trip_purchases",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("trip_id", sa.UUID(), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("price", sa.Numeric(precision=10, scale=2), nullable=False),
        sa.Column("purchased_on", sa.Date(), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("offer_key", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["trip_id"], ["trips.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("trip_id", "kind", name="uq_trip_purchases_trip_kind"),
    )
    op.add_column("notification_outbox", sa.Column("threshold_note", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("notification_outbox", "threshold_note")
    op.drop_table("trip_purchases")
