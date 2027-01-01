"""Remember on the alert itself that its push went out, and which check is sending it.

Works with the code from before it running: the columns are new and may be empty.

Revision ID: 029_push_sent_once
Revises: 028_ai_sharing
Create Date: 2027-01-01 01:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "029_push_sent_once"
down_revision: str | None = "028_ai_sharing"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("notification_outbox", sa.Column("push_claimed_by", sa.Text(), nullable=True))
    op.add_column("notification_outbox", sa.Column("push_claimed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("notification_outbox", sa.Column("push_sent_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("notification_outbox", "push_sent_at")
    op.drop_column("notification_outbox", "push_claimed_at")
    op.drop_column("notification_outbox", "push_claimed_by")
