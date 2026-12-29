"""Add ``user_activity_days`` and the ``pg_stat_statements`` extension.

Both feed the metrics log lines (``app/metrics``). The app tolerates either one
missing, so it may start before this revision has run. The extension can be
created on any server, but its view only answers where the library is preloaded
(the ``db`` command in ``infra/docker-compose.prod.yml``).

Revision ID: 021_metrics
Revises: 020_snapshot_ticket_fares
Create Date: 2026-12-29 01:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "021_metrics"
down_revision: str | None = "020_snapshot_ticket_fares"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "user_activity_days",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "day"),
    )
    op.create_index("ix_user_activity_days_day", "user_activity_days", ["day"])
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_stat_statements")


def downgrade() -> None:
    op.execute("DROP EXTENSION IF EXISTS pg_stat_statements")
    op.drop_table("user_activity_days")
