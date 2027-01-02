"""A trip's receipt: today's quotes, what was paid, and the costs the user added.

Worked out from what is stored, in one place, so the trips list and the trip page have the same one.
A quote counts only when the newest check found it for what the trip tracks now: a fare for other
flights, dates or travelers is no price. Added costs are kept apart: no price, no history and no
alert reads them.
"""

import uuid
from collections.abc import Sequence
from datetime import datetime
from decimal import Decimal
from typing import Literal

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import ThresholdType
from app.core.errors import ExtraCostsChanged, ExtraCostsOff
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_extra_costs import TripExtraCosts
from app.schemas.receipt import ExtraCost, ExtraCostsUpdate, ReceiptSide, TripReceipt
from app.schemas.trip import ActiveAlert, TripResponse
from app.services.checks_due import next_checks
from app.services.excluded_offers import EMPTY_EXCLUSIONS, Exclusions, load_exclusions
from app.services.hotel_search import current_prices, hotel_prefs_by_trip, tracks_priceable_hotel
from app.services.ticket_fares import current_searches, fares_of_checks
from app.services.trip_legs import flight_basis_key, load_live


def _side(
    kind: Literal["flight", "hotel"],
    tracked: bool,
    price: Decimal | None,
    exclusions: Exclusions,
    *,
    rooms: int = 1,
    can_price: bool = True,
) -> ReceiptSide | None:
    bought = exclusions.bought_kind(kind)
    if bought is not None:
        return ReceiptSide(kind=kind, state="bought", amount=bought.price)
    if not tracked:
        return None
    if not can_price:
        return ReceiptSide(kind=kind, state="incomplete")
    if price is None:
        return ReceiptSide(kind=kind, state="no_price")
    return ReceiptSide(kind=kind, state="tracked", amount=price, rooms=rooms if rooms > 1 else None)


def _alert_price(
    alert: ActiveAlert | None, sides: Sequence[ReceiptSide], tracked_total: Decimal | None
) -> Decimal | None:
    """The price the worker judges the alert by (``evaluate_notifications_activity``)."""
    if alert is None:
        return None
    wanted = {ThresholdType.FLIGHT_TOTAL: "flight", ThresholdType.HOTEL_TOTAL: "hotel"}.get(alert.threshold_type)
    if wanted is None:
        return tracked_total
    return next((side.amount for side in sides if side.kind == wanted and side.state == "tracked"), None)


def build_receipt(
    sides: list[ReceiptSide],
    alert: ActiveAlert | None,
    extra_costs: TripExtraCosts | None,
    next_check_at: datetime | None,
) -> TripReceipt:
    quotes = [side.amount for side in sides if side.state == "tracked" and side.amount is not None]
    paid = [side.amount for side in sides if side.state == "bought" and side.amount is not None]
    missing = any(side.state in ("no_price", "incomplete") for side in sides)
    tracked = None if missing or not quotes else sum(quotes, Decimal(0))
    items = [ExtraCost.model_validate(item) for item in extra_costs.items] if extra_costs else []
    added = sum((item.amount for item in items), Decimal(0))
    return TripReceipt(
        sides=sides,
        extra_costs=items,
        extra_costs_revision=extra_costs.revision if extra_costs else None,
        tracked_total=tracked,
        paid_total=sum(paid, Decimal(0)),
        extra_costs_total=added,
        estimated_total=None if missing else sum([*quotes, *paid], added),
        alert_price=_alert_price(alert, sides, tracked),
        next_check_at=next_check_at,
    )


async def _flight_prices(
    db: AsyncSession,
    newest: dict[uuid.UUID, PriceSnapshot],
    priced: dict[uuid.UUID, Decimal | None],
) -> dict[uuid.UUID, Decimal | None]:
    """Each trip's flight price from its newest check, when that check found one for the trip's flights of now.

    ``priced`` is what each check priced, whichever flights it was made for.
    """
    if not newest:
        return {}
    shapes = await load_live(db, list(newest))
    searches = await current_searches(db, list(newest))
    asked = {newest[trip_id].id: (shape, searches[trip_id]) for trip_id, shape in shapes.items()}
    found = await fares_of_checks(db, asked)
    prices: dict[uuid.UUID, Decimal | None] = {}
    for trip_id, shape in shapes.items():
        answer = found[newest[trip_id].id]
        if answer.same_search and newest[trip_id].flight_basis_key == flight_basis_key(shape):
            prices[trip_id] = priced[trip_id]
        else:
            prices[trip_id] = answer.fare
    return prices


async def trip_sides(
    db: AsyncSession, shown: Sequence[tuple[Trip, PriceSnapshot | None]]
) -> dict[uuid.UUID, list[ReceiptSide]]:
    """The flights and hotel of each trip, given with its newest check, and what they cost now."""
    trip_ids = [trip.id for trip, _ in shown]
    hotel_prefs = await hotel_prefs_by_trip(db, trip_ids)
    exclusions = await load_exclusions(db, trip_ids)
    flights: dict[uuid.UUID, Decimal | None] = {}
    hotels: dict[uuid.UUID, Decimal | None] = {}
    for trip, snapshot in shown:
        flights[trip.id], hotels[trip.id], _ = current_prices(
            trip, snapshot, exclusions.get(trip.id, EMPTY_EXCLUSIONS), hotel_prefs.get(trip.id)
        )
    flights = await _flight_prices(db, {trip.id: check for trip, check in shown if check is not None}, flights)
    sides: dict[uuid.UUID, list[ReceiptSide]] = {}
    for trip, _ in shown:
        prefs, out = hotel_prefs.get(trip.id), exclusions.get(trip.id, EMPTY_EXCLUSIONS)
        both = (
            _side("flight", trip.track_flights, flights.get(trip.id), out),
            _side(
                "hotel",
                trip.track_hotels,
                hotels[trip.id],
                out,
                rooms=prefs.rooms if prefs else 1,
                can_price=tracks_priceable_hotel(trip, out, prefs),
            ),
        )
        sides[trip.id] = [side for side in both if side is not None]
    return sides


async def add_receipts[T: TripResponse](
    db: AsyncSession, user_id: uuid.UUID, shown: Sequence[tuple[Trip, PriceSnapshot | None, T]], now: datetime
) -> None:
    """Put a receipt on each of one user's trips, given with its newest check. Nothing with the flag off."""
    if not shown or not await is_feature_enabled(db, FeatureFlags.TRIP_RECEIPT):
        return
    trip_ids = [trip.id for trip, _, _ in shown]
    rows = await db.execute(select(TripExtraCosts).where(TripExtraCosts.trip_id.in_(trip_ids)))  # type: ignore[attr-defined]
    extra_costs = {row.trip_id: row for row in rows.scalars()}
    sides = await trip_sides(db, [(trip, snapshot) for trip, snapshot, _ in shown])
    checked = [trip for trip, _, _ in shown if any(side.state in ("tracked", "no_price") for side in sides[trip.id])]
    checks = await next_checks(db, user_id, checked, now)
    for trip, _, response in shown:
        response.receipt = build_receipt(
            sides[trip.id], response.alert, extra_costs.get(trip.id), checks.get(trip.id)
        )


async def _saved_costs(db: AsyncSession, trip_id: uuid.UUID) -> tuple[list[ExtraCost], uuid.UUID | None]:
    row = (
        await db.execute(
            select(TripExtraCosts.items, TripExtraCosts.revision).where(TripExtraCosts.trip_id == trip_id)  # type: ignore[call-overload]
        )
    ).one_or_none()
    return ([ExtraCost.model_validate(item) for item in row.items], row.revision) if row else ([], None)


async def _write(db: AsyncSession, trip_id: uuid.UUID, wanted: ExtraCostsUpdate) -> bool:
    """Save ``wanted`` over the revision it was made from, in one statement. Whether that one was still there."""
    values = {"items": [item.model_dump(mode="json") for item in wanted.items], "revision": uuid.uuid4()}
    if wanted.revision is None:
        db.add(TripExtraCosts(trip_id=trip_id, **values))
        try:
            await db.commit()
        except IntegrityError:  # Another first save won, or the trip was deleted.
            await db.rollback()
            return False
        return True
    written = await db.execute(
        update(TripExtraCosts)
        .where(TripExtraCosts.trip_id == trip_id, TripExtraCosts.revision == wanted.revision)  # type: ignore[arg-type]
        .values(**values)
        .execution_options(synchronize_session="fetch")
    )
    await db.commit()
    return written.rowcount == 1  # type: ignore[attr-defined]


async def save_extra_costs(db: AsyncSession, trip_id: uuid.UUID, wanted: ExtraCostsUpdate) -> bool:
    """Replace the trip's added costs. Commits. Whether anything changed.

    Sending the same list twice is fine, at the same moment too. Any other edit needs the revision the client
    last read, and an emptied list keeps its row, so a request that arrives late can't bring back or remove
    what came after it.
    """
    if not await is_feature_enabled(db, FeatureFlags.TRIP_RECEIPT):
        raise ExtraCostsOff()
    asked = [ExtraCost.model_validate(item.model_dump()) for item in wanted.items]
    saved, revision = await _saved_costs(db, trip_id)
    if saved == asked:
        return False
    if wanted.revision == revision and await _write(db, trip_id, wanted):
        return True
    if (await _saved_costs(db, trip_id))[0] == asked:
        return False
    raise ExtraCostsChanged()
