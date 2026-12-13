"""Add trip legs and tickets, per-ticket snapshot prices and per-leg boards.

A trip becomes an ordered list of legs (one flight each, as the user enters
it). Legs bought together for one price form a ticket; a ticket's ``kind``
(``one_way`` / ``round_trip`` / ``multi_city``) is derived from its legs and
stored for cheap dispatch. Legs and tickets are retired (``retired_at``), never
deleted, because price history points at them. A partial unique index keeps
one live leg per position.

Each price check then writes one narrow ``snapshot_ticket_prices`` row per
ticket and one ``snapshot_leg_offers`` row per leg holding that leg's option
board as JSON (JSONB on Postgres). ``price_snapshots.flight_basis_key`` names
the tickets and picks a snapshot priced, so only snapshots that answered the
same question are compared. ``trip_hotel_prefs.check_in`` / ``check_out`` let a
multi-city trip's hotel stay differ from its first and last flight dates; null
means today's behavior.

Backfill (Postgres only): every existing trip gets one ticket and its legs. A
round trip gets two legs on a ``round_trip`` ticket; anything else one leg on
a ``one_way`` ticket. Picks were never stored, so none are written.

Kinds, bases and statuses are plain VARCHARs, never native enums.

Deploy-ahead rule: the deploy starts new images before running migrations, so
this revision ships on its own, ahead of any code that reads or writes these
tables or columns.

Revision ID: 018_trip_legs_tickets
Revises: 017_trip_purchases
Create Date: 2026-12-12 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "018_trip_legs_tickets"
down_revision: str | None = "017_trip_purchases"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _created_at() -> sa.Column:
    return sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)


def upgrade() -> None:
    op.create_table(
        "trip_tickets",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("trip_id", sa.UUID(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True),
        _created_at(),
        sa.ForeignKeyConstraint(["trip_id"], ["trips.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_trip_tickets_trip_id", "trip_tickets", ["trip_id"])

    op.create_table(
        "trip_legs",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("trip_id", sa.UUID(), nullable=False),
        sa.Column("ticket_id", sa.UUID(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("origin", sa.String(length=3), nullable=False),
        sa.Column("destination", sa.String(length=3), nullable=False),
        sa.Column("depart_date", sa.Date(), nullable=False),
        sa.Column("picked_key", sa.String(length=128), nullable=True),
        sa.Column("picked_label", sa.String(length=200), nullable=True),
        sa.Column("picked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True),
        _created_at(),
        sa.ForeignKeyConstraint(["trip_id"], ["trips.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["ticket_id"], ["trip_tickets.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_trip_legs_trip_id", "trip_legs", ["trip_id"])
    op.create_index(
        "uq_trip_legs_live_position",
        "trip_legs",
        ["trip_id", "position"],
        unique=True,
        postgresql_where=sa.text("retired_at IS NULL"),
        sqlite_where=sa.text("retired_at IS NULL"),
    )

    op.create_table(
        "snapshot_ticket_prices",
        sa.Column("snapshot_id", sa.UUID(), nullable=False),
        sa.Column("ticket_id", sa.UUID(), nullable=False),
        sa.Column("trip_id", sa.UUID(), nullable=False),
        _created_at(),
        sa.Column("price", sa.Numeric(precision=10, scale=2), nullable=True),
        sa.Column("basis", sa.String(length=8), nullable=False),
        sa.Column("picks_key", sa.String(length=512), server_default="", nullable=False),
        sa.Column("cheapest_price", sa.Numeric(precision=10, scale=2), nullable=True),
        sa.Column("provider", sa.String(length=32), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.ForeignKeyConstraint(["snapshot_id"], ["price_snapshots.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["ticket_id"], ["trip_tickets.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["trip_id"], ["trips.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("snapshot_id", "ticket_id"),
    )
    op.create_index("ix_snapshot_ticket_prices_ticket_created", "snapshot_ticket_prices", ["ticket_id", "created_at"])

    op.create_table(
        "snapshot_leg_offers",
        sa.Column("snapshot_id", sa.UUID(), nullable=False),
        sa.Column("leg_id", sa.UUID(), nullable=False),
        sa.Column("trip_id", sa.UUID(), nullable=False),
        _created_at(),
        sa.Column("offers", _JSON, nullable=False),
        sa.Column("partial", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.ForeignKeyConstraint(["snapshot_id"], ["price_snapshots.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["leg_id"], ["trip_legs.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["trip_id"], ["trips.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("snapshot_id", "leg_id"),
    )
    op.create_index("ix_snapshot_leg_offers_leg_created", "snapshot_leg_offers", ["leg_id", "created_at"])
    op.create_index("ix_snapshot_leg_offers_created", "snapshot_leg_offers", ["created_at"])

    op.add_column("price_snapshots", sa.Column("flight_basis_key", sa.String(length=64), nullable=True))
    op.add_column("trip_hotel_prefs", sa.Column("check_in", sa.Date(), nullable=True))
    op.add_column("trip_hotel_prefs", sa.Column("check_out", sa.Date(), nullable=True))

    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            """
            INSERT INTO trip_tickets (id, trip_id, position, kind)
            SELECT gen_random_uuid(), t.id, 0,
                   CASE WHEN t.is_round_trip AND t.return_date IS NOT NULL
                        THEN 'round_trip' ELSE 'one_way' END
            FROM trips t
            """
        )
        op.execute(
            """
            INSERT INTO trip_legs (id, trip_id, ticket_id, position, origin, destination, depart_date)
            SELECT gen_random_uuid(), t.id, k.id, 0, t.origin_airport, t.destination_code, t.depart_date
            FROM trips t JOIN trip_tickets k ON k.trip_id = t.id
            """
        )
        op.execute(
            """
            INSERT INTO trip_legs (id, trip_id, ticket_id, position, origin, destination, depart_date)
            SELECT gen_random_uuid(), t.id, k.id, 1, t.destination_code, t.origin_airport, t.return_date
            FROM trips t JOIN trip_tickets k ON k.trip_id = t.id
            WHERE t.is_round_trip AND t.return_date IS NOT NULL
            """
        )


def downgrade() -> None:
    op.drop_column("trip_hotel_prefs", "check_out")
    op.drop_column("trip_hotel_prefs", "check_in")
    op.drop_column("price_snapshots", "flight_basis_key")
    op.drop_table("snapshot_leg_offers")
    op.drop_table("snapshot_ticket_prices")
    op.drop_table("trip_legs")
    op.drop_table("trip_tickets")
