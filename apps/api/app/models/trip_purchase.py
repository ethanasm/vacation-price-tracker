import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Column, Date, ForeignKey, Numeric, String, Text, UniqueConstraint
from sqlalchemy.sql import func
from sqlmodel import DateTime, Field, SQLModel


class TripPurchase(SQLModel, table=True):
    """The flights or hotel a user bought for a trip, kept as a record.

    Once a side is bought it stops being tracked: every price reader treats it
    as absent (see ``snapshot_prices``). ``price`` is what was paid for the
    whole party; ``label`` is a human-readable summary of what was bought, and
    ``offer_key`` the stable key of the pick it came from, when there was one.
    One purchase per side per trip. ``kind`` is a plain VARCHAR ("flight" /
    "hotel"), never a native enum.
    """

    __tablename__ = "trip_purchases"
    __table_args__ = (UniqueConstraint("trip_id", "kind", name="uq_trip_purchases_trip_kind"),)

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(
        sa_column=Column(
            ForeignKey("trips.id", ondelete="CASCADE"),
            nullable=False,
        )
    )
    kind: str = Field(sa_column=Column(String(8), nullable=False))
    price: Decimal = Field(sa_column=Column(Numeric(10, 2), nullable=False))
    purchased_on: date = Field(sa_column=Column(Date, nullable=False))
    label: str = Field(sa_column=Column(Text, nullable=False))
    offer_key: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    #: The last revision of the hotel's cancellation deadline, kept after it is removed (``services/hotel_cancellation.py``).
    cancellation_revision: uuid.UUID | None = Field(default=None, nullable=True)
    created_at: datetime = Field(
        sa_column=Column(
            DateTime(timezone=True),
            server_default=func.now(),
            nullable=False,
        )
    )
