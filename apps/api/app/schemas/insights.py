"""Response models for the home page's price insights.

Every string here is user-facing copy written by the API and rendered verbatim
by the web and mobile clients.
"""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel


class SparkPoint(BaseModel):
    """One priced day of a side's sparkline. ``price`` only drives geometry."""

    day: date
    price: float


class RouteBand(BaseModel):
    """Google's route fare band for the trip's flights search."""

    price_level: str | None
    typical_low: int | None
    typical_high: int | None


class SideInsight(BaseModel):
    """The buy-now-or-wait verdict for a trip's total, or for one side of it."""

    kind: Literal["flight", "hotel", "trip"]
    # The hotel the user picked, not the cheapest one.
    picked: bool = False
    action: Literal["booked", "learning", "buy_now", "good_price", "wait", "above_low", "typical"]
    chip: str | None
    line: str
    detail: str | None
    current: Decimal | None
    low: Decimal | None
    high: Decimal | None
    paid: Decimal | None
    low_on: date | None
    counted_days: int
    days_tracked: int
    trend: Literal["up", "down", "flat"] | None
    trend_since: date | None
    stale: bool
    last_priced_at: datetime | None
    points: list[SparkPoint]
    spark_label: str | None
    route: RouteBand | None
    # The first check with a price in this series; clients show its day on the viewer's clock.
    since: datetime | None = None


class TripInsight(BaseModel):
    """One active trip's card. A side is None when the trip neither tracks nor bought it."""

    trip_id: uuid.UUID
    name: str
    origin_airport: str
    destination_code: str
    depart_date: date
    return_date: date | None
    all_booked: bool
    cheapest_now: Decimal | None
    paid_total: Decimal | None
    headline: str
    # The one verdict the trips list and the trip page both show; None once everything is booked.
    verdict: SideInsight | None = None
    flights: SideInsight | None
    hotels: SideInsight | None


class InsightsResponse(BaseModel):
    trips: list[TripInsight]
    generated_at: datetime


class InsightsSummary(BaseModel):
    """A short summary across the user's trips: the assistant's text, or a plain fallback."""

    text: str
    source: Literal["ai", "fallback"]
    generated_at: datetime
