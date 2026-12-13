"""Add ``users.approved``.

Whether an account may use the app. The owner turns it off for one user from
the admin Settings page, and with ``SIGNUP_REQUIRES_APPROVAL`` a new account
starts with it off until the owner turns it on. NOT NULL with a server default
of true, so every existing account stays approved and rows inserted by code
that does not know the column are approved too.

Deploy-ahead rule: the deploy starts new images before running migrations, so
this revision ships on its own, ahead of any code that reads or writes the
column. Nothing in app code may touch ``users.approved`` until this revision
has been applied everywhere.

Revision ID: 019_user_approved
Revises: 018_trip_legs_tickets
Create Date: 2026-12-13 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "019_user_approved"
down_revision: str | None = "018_trip_legs_tickets"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("approved", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("users", "approved")
