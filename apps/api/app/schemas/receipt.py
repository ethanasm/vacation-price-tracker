"""What a trip costs, line by line: the quotes, what was paid, and what the user added."""

import datetime as dt
import uuid
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator

MAX_EXTRA_COSTS = 20


class ExtraCost(BaseModel):
    """A cost the user added, in USD for the whole party. ``bags`` is the party's checked bags."""

    kind: Literal["bags", "other"] = "other"
    label: str
    amount: Decimal


class ExtraCostIn(ExtraCost):
    """One as it is sent. The limits are here alone, so a tighter one can't break reading what was saved."""

    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    amount: Decimal = Field(ge=0, le=100000, decimal_places=2, description="In USD, for the whole party")

    @field_validator("amount")
    @classmethod
    def in_cents(cls, amount: Decimal) -> Decimal:
        """Written one way, so a client never gets back "1E+2"."""
        return amount.quantize(Decimal("0.01"))


class ExtraCostsUpdate(BaseModel):
    """All of a trip's added costs. An empty list removes them."""

    items: list[ExtraCostIn] = Field(max_length=MAX_EXTRA_COSTS)
    revision: uuid.UUID | None = Field(
        default=None, description="The receipt's extra_costs_revision this edit was made from. None before the first save"
    )

    @model_validator(mode="after")
    def validate_bags(self) -> "ExtraCostsUpdate":
        if sum(item.kind == "bags" for item in self.items) > 1:
            raise ValueError("Put all checked bags in one line")
        return self


class ReceiptSide(BaseModel):
    """The flights or the hotel.

    ``tracked`` has the newest check's quote. ``bought`` has what was paid. ``no_price`` is tracked, and the
    newest check has no price for it as it is now. ``incomplete`` is a hotel without its settings or a
    check-out day, which no check can price.
    """

    kind: Literal["flight", "hotel"]
    state: Literal["tracked", "bought", "no_price", "incomplete"]
    amount: Decimal | None = None
    rooms: int | None = Field(
        default=None, description="Set when the quote is one room's price times this many, so it is an estimate"
    )


class TripReceipt(BaseModel):
    """A trip's costs for the whole party. Only ``tracked_total`` is a quote, and only quotes move the alert."""

    sides: list[ReceiptSide] = Field(description="Flights before hotel. A side that is not part of the trip is left out")
    extra_costs: list[ExtraCost]
    extra_costs_revision: uuid.UUID | None = None
    tracked_total: Decimal | None = Field(
        default=None, description="Today's quotes for what is left to buy. None when one is missing or all is bought"
    )
    paid_total: Decimal
    extra_costs_total: Decimal
    estimated_total: Decimal | None = Field(
        default=None, description="Quotes, paid and added costs together. None while a tracked side has no price"
    )
    alert_price: Decimal | None = Field(
        default=None, description="What the alert in force compares with its price now. None when it has nothing to judge"
    )
    next_check_at: dt.datetime | None = Field(
        default=None, description="When the next scheduled check is due. None when none is"
    )
