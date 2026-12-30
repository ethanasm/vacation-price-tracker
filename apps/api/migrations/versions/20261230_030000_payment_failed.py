"""Add when a subscription's payment failed.

A failed renewal ends access until it is paid, so there is no grace period to
store any more. ``payment_failed_at`` only tells the owner what to fix.

Works with the code from before it running: the column is new and may be empty.
``grace_until`` is no longer used, and stays until that code is gone.

Revision ID: 026_payment_failed
Revises: 025_withdrawal
Create Date: 2026-12-30 03:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "026_payment_failed"
down_revision: str | None = "025_withdrawal"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("subscriptions", sa.Column("payment_failed_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("subscriptions", "payment_failed_at")
