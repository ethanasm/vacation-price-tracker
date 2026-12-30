"""Remember whether a user lets AI companies receive their messages and trips.

Works with the code from before it running: both columns are new and may be
empty. Empty means the user has not been asked, so existing accounts are asked too.

Revision ID: 028_ai_sharing
Revises: 027_refunds_and_reports
Create Date: 2026-12-30 05:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "028_ai_sharing"
down_revision: str | None = "027_refunds_and_reports"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("users", sa.Column("ai_sharing_allowed", sa.Boolean(), nullable=True))
    op.add_column("users", sa.Column("ai_sharing_decided_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("users", "ai_sharing_decided_at")
    op.drop_column("users", "ai_sharing_allowed")
