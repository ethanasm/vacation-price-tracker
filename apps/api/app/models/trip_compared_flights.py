import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, Column, DateTime, ForeignKey, UniqueConstraint
from sqlalchemy.sql import func
from sqlmodel import Field, SQLModel


class TripComparedFlights(SQLModel, table=True):
    """One set of flights drawn on a trip's chart beside the tracked ones.

    It only chooses what the chart shows and what the daily sweep looks up first: no total, alert or
    verdict reads it. A set whose flights are not the trip's legs any more is left out, then deleted
    with the next one added.
    """

    __tablename__ = "trip_compared_flights"
    __table_args__ = (UniqueConstraint("trip_id", "slot", name="uq_trip_compared_flights_slot"),)

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), nullable=False))
    #: 0, 1 or 2: the line's letter and color, which stay its own while others come and go.
    slot: int = Field(nullable=False)
    #: One flight for each of the trip's legs: ``leg_id``, its pick ``key``, and what is known of when it flies.
    flights: list[dict[str, Any]] = Field(sa_column=Column(JSON, nullable=False))
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False),
    )
