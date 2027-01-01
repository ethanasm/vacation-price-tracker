import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Column, DateTime, ForeignKey
from sqlalchemy.sql import func
from sqlmodel import Field, SQLModel


class TripExtraCosts(SQLModel, table=True):
    """What the user adds to a trip's estimate themselves: bags, a transfer, parking.

    Never part of a quote. Prices, their history and the alert don't read this table.
    """

    __tablename__ = "trip_extra_costs"

    trip_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), primary_key=True, nullable=False)
    )
    #: ``{"kind", "label", "amount"}`` each, the amount as a string.
    items: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(JSON, nullable=False))
    #: New on every save. The row stays when the list is emptied, so that a late copy of an old request
    #: still meets a revision it doesn't know.
    revision: uuid.UUID = Field(default_factory=uuid.uuid4, nullable=False)
    updated_at: datetime = Field(
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)
    )
