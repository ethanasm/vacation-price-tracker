"""A trip's receipt: today's quotes, what was paid, and the costs the user added.

Built from the prices the trips list and the trip page already show, so the two can't
disagree with them. Added costs are kept apart: no price, no history and no alert reads them.
"""

import uuid
from collections.abc import Sequence
from datetime import datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import ThresholdType
from app.core.errors import ExtraCostsChanged, ExtraCostsOff
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.models.trip import Trip
from app.models.trip_extra_costs import TripExtraCosts
from app.models.trip_prefs import TripHotelPrefs
from app.schemas.receipt import ExtraCost, ExtraCostsUpdate, ReceiptSide, TripReceipt
from app.schemas.trip import TripResponse
from app.services.checks_due import next_checks
from app.services.hotel_search import hotel_prefs_by_trip
from app.services.trip_legs import stay_dates


def _side(
    kind: str, tracked: bool, price: Decimal | None, shown: TripResponse, *, rooms: int = 1, can_price: bool = True
) -> ReceiptSide | None:
    paid = next((purchase.price for purchase in shown.purchases if purchase.kind == kind), None)
    if paid is not None:
        return ReceiptSide(kind=kind, state="bought", amount=paid)  # type: ignore[arg-type]
    if not tracked:
        return None
    if price is not None:
        return ReceiptSide(kind=kind, state="tracked", amount=price, rooms=rooms if rooms > 1 else None)  # type: ignore[arg-type]
    return ReceiptSide(kind=kind, state="no_price" if can_price else "no_dates")  # type: ignore[arg-type]


def _alert_price(shown: TripResponse, sides: Sequence[ReceiptSide], tracked_total: Decimal | None) -> Decimal | None:
    """The price the worker judges the alert by (``evaluate_notifications_activity``)."""
    if shown.alert is None:
        return None
    wanted = {ThresholdType.FLIGHT_TOTAL: "flight", ThresholdType.HOTEL_TOTAL: "hotel"}.get(shown.alert.threshold_type)
    if wanted is not None:
        return next((side.amount for side in sides if side.kind == wanted and side.state == "tracked"), None)
    # A total without one of its sides is never judged, not even when that side can't be priced.
    return None if any(side.state == "no_dates" for side in sides) else tracked_total


def build_receipt(
    trip: Trip,
    shown: TripResponse,
    hotel_prefs: TripHotelPrefs | None,
    extra_costs: TripExtraCosts | None,
    next_check_at: datetime | None,
) -> TripReceipt:
    """The receipt of a trip as ``shown``, which already has today's prices."""
    hotel = _side(
        "hotel",
        trip.track_hotels,
        shown.current_hotel_price,
        shown,
        rooms=hotel_prefs.rooms if hotel_prefs else 1,
        can_price=hotel_prefs is not None and stay_dates(trip, hotel_prefs)[1] is not None,
    )
    flight = _side("flight", trip.track_flights, shown.current_flight_price, shown)
    sides = [side for side in (flight, hotel) if side is not None]
    quotes = [side.amount for side in sides if side.state == "tracked" and side.amount is not None]
    missing = any(side.state == "no_price" for side in sides)
    tracked = None if missing or not quotes else sum(quotes, Decimal(0))
    paid = sum((side.amount for side in sides if side.state == "bought" and side.amount), Decimal(0))
    items = [ExtraCost.model_validate(item) for item in extra_costs.items] if extra_costs else []
    added = sum((item.amount for item in items), Decimal(0))
    nothing_known = tracked is None and not any(side.state == "bought" for side in sides)
    return TripReceipt(
        sides=sides,
        extra_costs=items,
        extra_costs_revision=extra_costs.revision if extra_costs else None,
        tracked_total=tracked,
        paid_total=paid,
        extra_costs_total=added,
        estimated_total=None if missing or nothing_known else (tracked or Decimal(0)) + paid + added,
        alert_price=_alert_price(shown, sides, tracked),
        next_check_at=next_check_at,
    )


async def add_receipts[T: TripResponse](
    db: AsyncSession, user_id: uuid.UUID, shown: Sequence[tuple[Trip, T]], now: datetime
) -> None:
    """Put a receipt on each of one user's trips, once their prices are final. Nothing with the flag off."""
    if not shown or not await is_feature_enabled(db, FeatureFlags.TRIP_RECEIPT):
        return
    trip_ids = [trip.id for trip, _ in shown]
    rows = await db.execute(select(TripExtraCosts).where(TripExtraCosts.trip_id.in_(trip_ids)))  # type: ignore[attr-defined]
    extra_costs = {row.trip_id: row for row in rows.scalars()}
    hotel_prefs = await hotel_prefs_by_trip(db, trip_ids)
    checks = await next_checks(db, user_id, [trip for trip, _ in shown if trip.track_flights or trip.track_hotels], now)
    for trip, response in shown:
        response.receipt = build_receipt(
            trip, response, hotel_prefs.get(trip.id), extra_costs.get(trip.id), checks.get(trip.id)
        )


async def save_extra_costs(db: AsyncSession, trip_id: uuid.UUID, wanted: ExtraCostsUpdate) -> bool:
    """Replace the trip's added costs. Commits. Whether anything changed.

    Sending the same list twice is fine. Any other edit needs the revision the client last read, and an
    emptied list keeps its row, so a request that arrives late can't bring back or remove what came after it.
    """
    if not await is_feature_enabled(db, FeatureFlags.TRIP_RECEIPT):
        raise ExtraCostsOff()
    row = (
        await db.execute(select(TripExtraCosts).where(TripExtraCosts.trip_id == trip_id).with_for_update())
    ).scalar_one_or_none()
    saved = [ExtraCost.model_validate(item) for item in row.items] if row else []
    if saved == wanted.items:
        return False
    if wanted.revision != (row.revision if row else None):
        raise ExtraCostsChanged()
    row = row or TripExtraCosts(trip_id=trip_id)
    row.items = [item.model_dump(mode="json") for item in wanted.items]
    row.revision = uuid.uuid4()
    db.add(row)
    try:
        await db.commit()
    except IntegrityError as exc:
        # Another first save won, or the trip was deleted.
        await db.rollback()
        raise ExtraCostsChanged() from exc
    return True
