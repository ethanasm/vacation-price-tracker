import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, Column, ForeignKey, Numeric, String
from sqlalchemy.sql import func
from sqlmodel import DateTime, Field, SQLModel


class PriceSnapshot(SQLModel, table=True):
    """Historical price snapshot for a trip."""

    __tablename__ = "price_snapshots"

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(
        sa_column=Column(
            ForeignKey("trips.id", ondelete="CASCADE"),
            index=True,
            nullable=False,
        )
    )
    flight_price: Decimal | None = Field(
        default=None,
        sa_column=Column(Numeric(10, 2)),
    )
    hotel_price: Decimal | None = Field(
        default=None,
        sa_column=Column(Numeric(10, 2)),
    )
    total_price: Decimal | None = Field(
        default=None,
        sa_column=Column(Numeric(10, 2)),
    )
    # Use JSON type for SQLite/PostgreSQL compatibility
    raw_data: dict = Field(
        default_factory=dict,
        sa_column=Column(JSON, nullable=False, server_default="{}"),
    )
    # Google route price insights (verdict, typical band, history) as produced
    # by price_insights_to_json. Nullable: absent for older rows and for
    # providers that don't expose insights. none_as_null: a missing value is SQL
    # NULL, so ``route_insights IS NULL`` finds it (not a JSON ``null``).
    route_insights: dict[str, Any] | None = Field(
        default=None,
        sa_column=Column(JSON(none_as_null=True), nullable=True),
    )
    # Where the snapshot's flight prices came from: "searchapi", or "skiplagged",
    # "kiwi", "fast_flights" or "ita_matrix" before it. Nullable:
    # rows predating the column are backfilled from raw_data where possible.
    provider: str | None = Field(
        default=None,
        sa_column=Column(String(32), nullable=True),
    )
    # Hash of the trip's live tickets and their leg picks when this check ran
    # (services/trip_legs.flight_basis_key). Two snapshots with the same key
    # priced the same flights question; chart, verdict, insights and alerts only
    # compare like with like. Null for checks on the old flight path.
    flight_basis_key: str | None = Field(
        default=None,
        sa_column=Column(String(64), nullable=True),
    )

    created_at: datetime = Field(
        sa_column=Column(
            DateTime(timezone=True),
            server_default=func.now(),
            nullable=False,
            index=True,
        )
    )
