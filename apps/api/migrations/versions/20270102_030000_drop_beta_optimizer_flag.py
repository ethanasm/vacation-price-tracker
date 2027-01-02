"""Delete the ``beta_optimizer`` flag, which nothing ever read.

The code from before shows a flag without a row at its default, off, so it runs on this schema too.
If that code starts again it adds the row back, which is harmless: the new code lists only the flags it knows.

Revision ID: 037_drop_beta_optimizer_flag
Revises: 036_draft_dropped_picks
Create Date: 2027-01-02 03:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "037_drop_beta_optimizer_flag"
down_revision: str | None = "036_draft_dropped_picks"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("DELETE FROM feature_flags WHERE name = 'beta_optimizer'")


def downgrade() -> None:
    """Nothing to put back: the code that knows the flag adds its row at startup."""
