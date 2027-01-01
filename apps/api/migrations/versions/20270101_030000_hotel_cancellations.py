"""The free cancellation deadline of a booked hotel, and its reminders.

Two new tables that the code from before doesn't know, so it runs on this schema too.

Revision ID: 031_hotel_cancellations
Revises: 030_week_comparisons
Create Date: 2027-01-01 03:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "031_hotel_cancellations"
down_revision: str | None = "030_week_comparisons"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "hotel_cancellations",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("trip_id", sa.Uuid(), sa.ForeignKey("trips.id", ondelete="CASCADE"), nullable=False),
        sa.Column(
            "purchase_id", sa.Uuid(), sa.ForeignKey("trip_purchases.id", ondelete="CASCADE"), nullable=False, unique=True
        ),
        sa.Column("cutoff_local", sa.DateTime(timezone=False), nullable=False),
        sa.Column("time_zone", sa.String(64), nullable=False),
        sa.Column("repeated_time", sa.String(6), nullable=True),
        sa.Column("cutoff_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("remind", sa.Boolean(), nullable=False),
        sa.Column("revision", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_hotel_cancellations_trip_id", "hotel_cancellations", ["trip_id"])
    op.create_table(
        "cancellation_reminders",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("trip_id", sa.Uuid(), sa.ForeignKey("trips.id", ondelete="CASCADE"), nullable=False),
        sa.Column(
            "cancellation_id", sa.Uuid(), sa.ForeignKey("hotel_cancellations.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("hours_before", sa.SmallInteger(), nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(20), server_default="pending", nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("partial_tries", sa.SmallInteger(), server_default="0", nullable=False),
        sa.Column("claimed_by", sa.Uuid(), nullable=True),
        sa.Column("claimed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("email_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("push_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("cancellation_id", "due_at", name="uq_cancellation_reminders_due"),
    )
    op.create_index("ix_cancellation_reminders_trip_id", "cancellation_reminders", ["trip_id"])
    op.create_index("ix_cancellation_reminders_status_due", "cancellation_reminders", ["status", "due_at"])


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_table("cancellation_reminders")
    op.drop_table("hotel_cancellations")
