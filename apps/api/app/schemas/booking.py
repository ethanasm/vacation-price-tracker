"""The Book step: who sells a trip's flights or hotel right now."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field

BookingKind = Literal["flight", "hotel"]


class BookingRequest(BaseModel):
    kind: BookingKind


class BookingOption(BaseModel):
    """One seller's price for the whole ticket or stay, for every traveler."""

    seller: str
    name: str | None = None
    price: Decimal
    # What the seller says is included or costs extra, as display copy.
    includes: list[str] = Field(default_factory=list)
    # The last day a hotel can be cancelled for free, as the listing words it ("Jun 15"). A hint: it has no time.
    free_cancellation_until: str | None = None
    sold_by_airline: bool = False
    # The fare the trip's price is, by the trip's fare settings.
    tracked: bool = False
    # False for a fare the trip's settings leave out (a basic fare, a travel site's).
    fits: bool = True
    # A path on this API that sends a browser to the seller. It stops working after an hour.
    link: str | None = None


class BookingTicket(BaseModel):
    """What one booking covers: a ticket's flights, or the hotel stay."""

    ticket_id: uuid.UUID | None = None
    # "SFO → LIS → SFO", or the hotel's name.
    title: str
    # "TP238 + TP237", or the stay's dates and nights.
    detail: str
    # What the trip shows for it, from the last check.
    last_price: Decimal | None = None
    options: list[BookingOption] = Field(default_factory=list)
    # Why there are none, as display copy.
    problem: str | None = None
    # What to know about the prices, as display copy.
    note: str | None = None


class BookingOptions(BaseModel):
    kind: BookingKind
    checked_at: datetime
    travelers: int
    tickets: list[BookingTicket]
