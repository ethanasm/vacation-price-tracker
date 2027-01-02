import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Column, ForeignKey, String
from sqlmodel import DateTime, Field, SQLModel


class TripDraft(SQLModel, table=True):
    """Marks a trip whose prices are being reviewed and that is not tracked yet (``services.trip_drafts``).

    The trip itself is an ordinary, paused one, so every route that prices it or
    saves a pick works on it. This row going away is what makes it a saved trip.
    """

    __tablename__ = "trip_drafts"

    trip_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), primary_key=True))
    #: One at a time.
    user_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True)
    )
    #: The name it gets once it is tracked. Until then the trip's own is a placeholder, which can't clash.
    name: str = Field(sa_column=Column(String(100), nullable=False))
    #: ``vpt``, ``pinpoints`` or ``pinpoints_ios``.
    source: str = Field(default="vpt", sa_column=Column(String(16), nullable=False))
    #: The alert it gets once it is tracked. Kept here because a trip with an alert sends it.
    notification: dict[str, Any] = Field(sa_column=Column(JSON, nullable=False))
    #: When prices were last asked for. Empty when they could not be.
    searched_at: datetime | None = Field(default=None, sa_column=Column(DateTime(timezone=True), nullable=True))
    #: The check asked for then never started.
    start_failed: bool = Field(default=False, nullable=False)
    #: Picks an edit let go: ``{"leg": "<leg id>", "label": "Lufthansa 459", …}``, or leg None for the hotel.
    #: The trip can't be tracked until each is answered for (``services.trip_drafts.undecided``).
    dropped_picks: list[dict[str, Any]] | None = Field(default=None, sa_column=Column(JSON, nullable=True))
    created_at: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False))
    expires_at: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False, index=True))


class TripDraftConfirmation(SQLModel, table=True):
    """A confirmed "See prices" that made a draft. Sent again, it may not make another."""

    __tablename__ = "trip_draft_confirmations"

    user_id: uuid.UUID = Field(sa_column=Column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True))
    key: str = Field(sa_column=Column(String(128), primary_key=True))
    #: Not a foreign key: the draft may have been replaced since.
    trip_id: uuid.UUID = Field(nullable=False)
    created_at: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False, index=True))
