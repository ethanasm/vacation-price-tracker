"""The address that Google and Apple each last vouched for at sign-in, for the link with Pinpoints.

New empty columns that the code from before doesn't know, so it runs on this schema too.

Revision ID: 034_verified_email
Revises: 033_trip_extra_costs
Create Date: 2027-01-01 06:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "034_verified_email"
down_revision: str | None = "033_trip_extra_costs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("users", sa.Column("google_email", sa.String(255), nullable=True))
    op.add_column("users", sa.Column("apple_email", sa.String(255), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("users", "apple_email")
    op.drop_column("users", "google_email")
