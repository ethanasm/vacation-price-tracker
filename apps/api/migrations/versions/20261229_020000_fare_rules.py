"""Add the fare settings of a trip and the fare a ticket was priced at.

``trip_flight_prefs.include_basic_fares`` and ``include_agency_fares`` say which
fares may price a picked flight; both are off unless the user turns them on.
``snapshot_ticket_prices.fare`` keeps who sells the priced fare, its name and
what it includes.

Deploy-ahead rule: the deploy starts new images before running migrations, so
this revision ships on its own, ahead of any code that reads or writes the
columns. Every column has a default, so the code already running keeps working.

Revision ID: 022_fare_rules
Revises: 021_metrics
Create Date: 2026-12-29 02:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "022_fare_rules"
down_revision: str | None = "021_metrics"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    for name in ("include_basic_fares", "include_agency_fares"):
        op.add_column("trip_flight_prefs", sa.Column(name, sa.Boolean(), server_default=sa.false(), nullable=False))
    op.add_column("snapshot_ticket_prices", sa.Column("fare", _JSON, nullable=True))


def downgrade() -> None:
    op.drop_column("snapshot_ticket_prices", "fare")
    for name in ("include_agency_fares", "include_basic_fares"):
        op.drop_column("trip_flight_prefs", name)
