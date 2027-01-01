import uuid
from datetime import datetime

from sqlalchemy import Column, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.sql import func
from sqlmodel import DateTime, Field, SQLModel


class TripExcludedOffer(SQLModel, table=True):
    """A flight combination or hotel the user removed from a trip's tracking.

    ``offer_key`` is the stable, versioned key (``f1:...`` / ``h1:...`` or ``h2:...``) the
    offer is matched by at read time; ``label`` is a human-readable summary so
    the "Removed from tracking" list renders without re-fetching the offer.
    ``kind`` is a plain VARCHAR ("flight" / "hotel"), never a native enum.
    """

    __tablename__ = "trip_excluded_offers"
    __table_args__ = (UniqueConstraint("trip_id", "kind", "offer_key", name="uq_trip_excluded_offers_trip_kind_key"),)

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(
        sa_column=Column(
            ForeignKey("trips.id", ondelete="CASCADE"),
            nullable=False,
        )
    )
    kind: str = Field(sa_column=Column(String(8), nullable=False))
    offer_key: str = Field(sa_column=Column(Text, nullable=False))
    label: str = Field(sa_column=Column(Text, nullable=False))
    created_at: datetime = Field(
        sa_column=Column(
            DateTime(timezone=True),
            server_default=func.now(),
            nullable=False,
        )
    )
