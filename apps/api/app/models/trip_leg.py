import uuid
from datetime import UTC, date, datetime

from sqlalchemy import Column, Date, ForeignKey, Index, Integer, String, text
from sqlalchemy.sql import func
from sqlmodel import DateTime, Field, SQLModel


def _now() -> datetime:
    return datetime.now(UTC)


class TripTicket(SQLModel, table=True):
    """Legs of a trip that are bought together for one price.

    ``kind`` ("one_way" / "round_trip" / "multi_city") is derived from the
    ticket's legs and stored for cheap dispatch; it is recomputed whenever the
    trip's legs change. Retired, never deleted, because price history points
    at it.
    """

    __tablename__ = "trip_tickets"

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), index=True, nullable=False))
    position: int = Field(sa_column=Column(Integer, nullable=False))
    kind: str = Field(sa_column=Column(String(12), nullable=False))
    retired_at: datetime | None = Field(default=None, sa_column=Column(DateTime(timezone=True), nullable=True))
    created_at: datetime = Field(
        default_factory=_now,
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False),
    )


class TripLeg(SQLModel, table=True):
    """One flight of a trip as the user entered it (from, to, date).

    ``picked_key`` is the user's pick for the leg: the leg part of the ``f1``
    offer key (``<local departure date>:<flight numbers>``). A leg whose from,
    to and date change is retired and replaced, which drops its pick. One live
    leg per position (partial unique index on rows that are not retired).
    """

    __tablename__ = "trip_legs"
    __table_args__ = (
        Index(
            "uq_trip_legs_live_position",
            "trip_id",
            "position",
            unique=True,
            postgresql_where=text("retired_at IS NULL"),
            sqlite_where=text("retired_at IS NULL"),
        ),
    )

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), index=True, nullable=False))
    ticket_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trip_tickets.id", ondelete="CASCADE"), nullable=False))
    position: int = Field(sa_column=Column(Integer, nullable=False))
    origin: str = Field(sa_column=Column(String(3), nullable=False))
    destination: str = Field(sa_column=Column(String(3), nullable=False))
    depart_date: date = Field(sa_column=Column(Date, nullable=False))
    picked_key: str | None = Field(default=None, sa_column=Column(String(128), nullable=True))
    picked_label: str | None = Field(default=None, sa_column=Column(String(200), nullable=True))
    picked_at: datetime | None = Field(default=None, sa_column=Column(DateTime(timezone=True), nullable=True))
    retired_at: datetime | None = Field(default=None, sa_column=Column(DateTime(timezone=True), nullable=True))
    created_at: datetime = Field(
        default_factory=_now,
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False),
    )
