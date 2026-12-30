"""Remember refunded web subscriptions, and which ones RevenueCat still has to hear about.

Works with the code from before it running: every column is new and may be empty.

Revision ID: 027_refunds_and_reports
Revises: 026_payment_failed
Create Date: 2026-12-30 04:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "027_refunds_and_reports"
down_revision: str | None = "026_payment_failed"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DATES = ("refunded_at", "untold_since", "telling_until")


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("subscriptions", sa.Column("subscription_id", sa.String(255), nullable=True))
    for name in DATES:
        op.add_column("subscriptions", sa.Column(name, sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    for name in (*DATES, "subscription_id"):
        op.drop_column("subscriptions", name)
