"""Add what the 14-day right to withdraw needs to know about a web subscription.

- ``currency``: what it is charged in, so Settings shows that price.
- ``country``: from the billing address. People in the EU and the UK can
  withdraw, wherever they happen to be when they open Settings.
- ``withdraw_until``: the end of the 14 days, which run from subscribing and
  again from the first payment.

All empty for subscriptions made with Apple, which handles its own.

Deploy-ahead rule: the deploy starts new images before running migrations, so
this revision ships ahead of any code that reads or writes the columns.

Revision ID: 025_withdrawal
Revises: 024_plans
Create Date: 2026-12-30 02:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "025_withdrawal"
down_revision: str | None = "024_plans"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("subscriptions", sa.Column("currency", sa.String(3), nullable=True))
    op.add_column("subscriptions", sa.Column("country", sa.String(2), nullable=True))
    op.add_column("subscriptions", sa.Column("withdraw_until", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("subscriptions", "withdraw_until")
    op.drop_column("subscriptions", "country")
    op.drop_column("subscriptions", "currency")
