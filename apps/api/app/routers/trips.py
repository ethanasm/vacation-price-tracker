import logging
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from temporalio import client as temporal_client
from temporalio import exceptions as temporal_exceptions

from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.constants import SEARCHAPI, NotificationStatus, ThresholdType, TripStatus
from app.core.errors import (
    AlreadyBought,
    AppError,
    ConflictError,
    DuplicateTripName,
    ExcludedOfferLimitExceeded,
    ExcludedOfferNotFound,
    FlightsNeedNewerApp,
    MeterUnavailable,
    MultiCityDisabled,
    NothingToTrack,
    OfferNotFound,
    PriceCheckWorkflowStartFailed,
    PurchaseNotFound,
    RefreshCooldown,
    RefreshGroupNotFound,
    RefreshInProgress,
    RefreshWorkflowStartFailed,
    SideBought,
    SideNotTracked,
    TemporalServiceError,
    TripNotFound,
)
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.db.deps import get_db
from app.db.redis import redis_client
from app.models.notification_outbox import NotificationOutbox
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_draft import TripDraft
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_leg import TripLeg
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.routers.auth import UserResponse, get_current_user
from app.schemas.base import APIResponse, PaginationMeta
from app.schemas.trip import (
    ActiveAlert,
    AlertAdjustment,
    BulkDeleteResponse,
    ComparedFlightsOut,
    ExcludedOffer,
    ExcludedOfferCreate,
    FlightPrefs,
    HotelPickUpdate,
    HotelPrefs,
    NotificationPrefs,
    PickedHotel,
    PriceSnapshotResponse,
    Purchase,
    PurchaseCreate,
    RefreshStartResponse,
    RefreshStatusResponse,
    RouteInsights,
    TripCreate,
    TripDetail,
    TripDetailResponse,
    TripLegOut,
    TripResponse,
    TripStatusUpdate,
    TripUpdate,
)
from app.services import accounts, capacity, guards
from app.services.alert_reach import alert_blocked_reason, open_channels
from app.services.compared_flights import compared_sets
from app.services.excluded_offers import (
    EMPTY_EXCLUSIONS,
    MAX_EXCLUSIONS_PER_TRIP,
    Exclusions,
    exclusions_from_rows,
    load_exclusions,
    load_trip_exclusions,
)
from app.services.hotel_cancellation import trip_cancellation, write_cancellation
from app.services.hotel_search import (
    asked_other_hotels,
    awaits_hotel_check,
    current_prices,
    hotel_check_state,
    hotel_prefs_by_trip,
    hotel_search_key,
)
from app.services.insights import hotel_source
from app.services.insights_loader import insight_cards
from app.services.leg_boards import TicketView, load_ticket_view, recently_changed
from app.services.offers import (  # noqa: F401 - private names re-exported for tests/test_trips.py
    OfferKind,
    _coerce_positive_price,
    _extract_price,
    _parse_flight_offer,
    _parse_hotel_offer,
    _parse_skiplagged_trip_segments,
    _round_trip_stops,
    flight_offer_label,
    hotel_offer_label,
    parse_snapshot_offers,
)
from app.services.purchases import effective_alert, has_side_to_track, rearm_if_changed
from app.services.receipts import add_receipts
from app.services.snapshot_prices import filter_hotels, filter_offers, snapshot_prices
from app.services.temporal import (
    cancel_workflows,
    get_refresh_progress,
    price_check_running,
    start_refresh_all_workflow,
    trigger_price_check_workflow,
    trip_workflow_ids,
)
from app.services.ticket_fares import FARE_SETTINGS
from app.services.trip_drafts import NOT_A_DRAFT, answer
from app.services.trip_legs import (
    LegSpec,
    LegSync,
    TripShape,
    ensure_trip_legs,
    is_plain,
    load_live,
    summary_leg_specs,
    sync_legs,
    ticket_kind,
    write_summary_columns,
)

logger = logging.getLogger(__name__)

router = APIRouter()

# A removed offer must appear in a check at most this much older than the
# trip's newest check: the window trip detail picks offers from
# (OFFER_SNAPSHOT_MAX_AGE_MS in apps/web/src/lib/offer-snapshot.ts and its
# mobile twin).
_OFFER_WINDOW = timedelta(hours=48)
_OFFER_KINDS = ("flight", "hotel")
# How many checks the clients read (TRIP_HISTORY_LIMIT in both). The answer to a
# pick replaces what they show, so a shorter one would cut the chart.
CLIENT_HISTORY_LIMIT = 100
# The trip flag that turns tracking of each side on or off.
_TRACK_FIELD: dict[OfferKind, str] = {"flight": "track_flights", "hotel": "track_hotels"}


def _pagination_meta(page: int, limit: int, total: int) -> dict:
    total_pages = (total + limit - 1) // limit if total else 0
    return PaginationMeta(page=page, limit=limit, total=total, total_pages=total_pages).model_dump()


def _flight_prefs_to_schema(prefs: TripFlightPrefs | None) -> FlightPrefs | None:
    if not prefs:
        return None
    return FlightPrefs(
        airlines=prefs.airlines,
        stops_mode=prefs.stops_mode,
        max_stops=prefs.max_stops,
        cabin=prefs.cabin,
        include_basic_fares=prefs.include_basic_fares,
        include_agency_fares=prefs.include_agency_fares,
    )


def _hotel_prefs_to_schema(prefs: TripHotelPrefs | None) -> HotelPrefs | None:
    if not prefs:
        return None
    return HotelPrefs(
        rooms=prefs.rooms,
        adults_per_room=prefs.adults_per_room,
        city=prefs.city,
        room_selection_mode=prefs.room_selection_mode,
        preferred_room_types=prefs.preferred_room_types,
        preferred_views=prefs.preferred_views,
        min_star_rating=prefs.min_star_rating,
        check_in=prefs.check_in,
        check_out=prefs.check_out,
    )


def _notification_prefs_to_schema(prefs: NotificationRule | None) -> NotificationPrefs | None:
    if not prefs:
        return None
    return NotificationPrefs(
        threshold_type=prefs.threshold_type,
        threshold_value=prefs.threshold_value,
        notify_without_threshold=prefs.notify_without_threshold,
        email_enabled=prefs.email_enabled,
    )


def _active_alert(rule: NotificationRule | None, trip: Trip, exclusions: Exclusions) -> ActiveAlert | None:
    effective = effective_alert(rule, trip, exclusions.bought)
    if effective is None or effective.threshold_type is None:
        return None
    value = effective.threshold_value
    # No price can fall to $0: a value of 0 means no price was set.
    any_drop = effective.notify_without_threshold or value is None or value <= 0
    return ActiveAlert(threshold_type=effective.threshold_type, threshold_value=None if any_drop else value)


def _build_trip_response(
    trip: Trip,
    snapshot: PriceSnapshot | None,
    exclusions: Exclusions = EMPTY_EXCLUSIONS,
    legs: Sequence[TripLeg] = (),
    alert_rule: NotificationRule | None = None,
    hotel_prefs: TripHotelPrefs | None = None,
) -> TripResponse:
    flight_price, hotel_price, total_price = current_prices(trip, snapshot, exclusions, hotel_prefs)
    return TripResponse(
        id=trip.id,
        name=trip.name,
        origin_airport=trip.origin_airport,
        destination_code=trip.destination_code,
        depart_date=trip.depart_date,
        return_date=trip.return_date,
        status=trip.status,
        track_flights=trip.track_flights,
        track_hotels=trip.track_hotels,
        current_flight_price=flight_price,
        current_hotel_price=hotel_price,
        total_price=total_price,
        last_refreshed=snapshot.created_at if snapshot else None,
        purchases=[Purchase.model_validate(side) for side in exclusions.bought],
        alert=_active_alert(alert_rule, trip, exclusions),
        picked_hotel=PickedHotel.model_validate(exclusions.picked_hotel) if exclusions.picked_hotel else None,
        legs=[TripLegOut.model_validate(leg) for leg in legs],
    )


def _build_trip_detail(
    trip: Trip,
    snapshot: PriceSnapshot | None,
    flight_prefs: TripFlightPrefs | None,
    hotel_prefs: TripHotelPrefs | None,
    notification_rule: NotificationRule | None,
    exclusions: Exclusions = EMPTY_EXCLUSIONS,
    excluded_offers: Sequence[ExcludedOffer] = (),
    legs: Sequence[TripLeg] = (),
) -> TripDetail:
    alert = effective_alert(notification_rule, trip, exclusions.bought)
    return TripDetail(
        **_build_trip_response(trip, snapshot, exclusions, legs, notification_rule, hotel_prefs).model_dump(),
        is_round_trip=trip.is_round_trip,
        adults=trip.adults,
        flight_prefs=_flight_prefs_to_schema(flight_prefs),
        hotel_prefs=_hotel_prefs_to_schema(hotel_prefs),
        notification_prefs=_notification_prefs_to_schema(notification_rule),
        created_at=trip.created_at,
        updated_at=trip.updated_at,
        excluded_offers=list(excluded_offers),
        alert_adjustment=(
            AlertAdjustment(
                threshold_type=alert.threshold_type,
                threshold_value=alert.threshold_value,
                notify_without_threshold=alert.notify_without_threshold,
                reason=alert.reason,
            )
            if alert is not None and alert.reason is not None
            else None
        ),
    )


async def _alert_rules(db: AsyncSession, trip_ids: list[uuid.UUID]) -> dict[uuid.UUID, NotificationRule]:
    if not trip_ids:
        return {}
    rules = await db.execute(select(NotificationRule).where(NotificationRule.trip_id.in_(trip_ids)))
    return {rule.trip_id: rule for rule in rules.scalars().all()}


def _hotel_open(detail: TripDetail) -> bool:
    """``tracks_priceable_hotel``, from the response."""
    prefs = detail.hotel_prefs
    if not detail.track_hotels or prefs is None or (prefs.check_out or detail.return_date) is None:
        return False
    return not any(purchase.kind == "hotel" for purchase in detail.purchases)


def _total_current_flights(detail: TripDetail, newest_key: str | None) -> None:
    """Total the tickets' own prices when the newest snapshot priced other flights.

    That is so while a changed pick is checked, and after its check failed.
    Left alone when any ticket has no price.
    """
    checking = any(ticket.status == "pricing" for ticket in detail.tickets)
    prices = [ticket.price for ticket in detail.tickets if ticket.price is not None]
    if not prices or len(prices) != len(detail.tickets):
        return
    if not checking and newest_key == detail.flight_basis_key:
        return
    detail.current_flight_price = sum(prices, Decimal(0))
    if _hotel_open(detail) and detail.current_hotel_price is None:
        return  # The flights alone are not the trip's price (see ``current_prices``).
    detail.total_price = detail.current_flight_price + (detail.current_hotel_price or Decimal(0))


async def _get_latest_snapshot(db: AsyncSession, trip_id: uuid.UUID) -> PriceSnapshot | None:
    result = await db.execute(
        select(PriceSnapshot)
        .where(PriceSnapshot.trip_id == trip_id)
        .order_by(PriceSnapshot.created_at.desc())
        .limit(1)
    )
    return result.scalars().first()


async def _excluded_offer_rows(db: AsyncSession, trip_id: uuid.UUID) -> list[TripExcludedOffer]:
    """The trip's removed offers, newest first (rows of an unknown kind skipped)."""
    result = await db.execute(
        select(TripExcludedOffer)
        .where(TripExcludedOffer.trip_id == trip_id)
        .order_by(TripExcludedOffer.created_at.desc())  # type: ignore[attr-defined]
    )
    return [row for row in result.scalars().all() if row.kind in _OFFER_KINDS]


def _excluded_offers(rows: Sequence[TripExcludedOffer]) -> list[ExcludedOffer]:
    return [ExcludedOffer.model_validate(row) for row in rows]


async def _add_cancellation(
    db: AsyncSession, detail: TripDetail, user_id: uuid.UUID, purchase_rows: list[TripPurchase]
) -> None:
    """The booked hotel's cancellation deadline, and how its reminders would arrive."""
    detail.hotel_cancellation = await trip_cancellation(db, purchase_rows)
    if detail.hotel_cancellation or await is_feature_enabled(db, FeatureFlags.HOTEL_CANCELLATION_REMINDERS):
        detail.reminder_channels = await open_channels(db, user_id)


async def _purchase_rows(db: AsyncSession, trip_id: uuid.UUID) -> list[TripPurchase]:
    result = await db.execute(select(TripPurchase).where(TripPurchase.trip_id == trip_id))
    return list(result.scalars().all())


def _snapshot_to_response(snapshot: PriceSnapshot, exclusions: Exclusions | None = None) -> PriceSnapshotResponse:
    """Convert a snapshot to response, extracting offers from raw_data.

    With ``exclusions``, the removed offers are left out of the offer lists and
    the prices are those of the offers that remain. A bought side has no
    offers and no price.
    """
    raw = snapshot.raw_data or {}
    parsed = parse_snapshot_offers(snapshot.raw_data)
    flight_offers, hotel_offers = parsed
    if exclusions:
        flight_offers = filter_offers(flight_offers, exclusions.flights)
        hotel_offers = filter_hotels(hotel_offers, exclusions)
        if exclusions.bought_kind("flight") is not None:
            flight_offers = []
        if exclusions.bought_kind("hotel") is not None:
            hotel_offers = []
    flights_data = raw.get("flights", {})

    # Rows predating the provider column fall back to the marker the worker
    # has always stamped into raw_data["flights"]["provider"].
    provider = snapshot.provider
    if provider is None and isinstance(flights_data, dict):
        raw_provider = flights_data.get("provider")
        provider = raw_provider if isinstance(raw_provider, str) else None

    # Route insights are Google's flight-route prices: once flights are bought
    # they must not show. A malformed stored blob must not 500 the trip page.
    route_insights: RouteInsights | None = None
    flights_bought = exclusions is not None and exclusions.bought_kind("flight") is not None
    if snapshot.route_insights is not None and not flights_bought:
        try:
            route_insights = RouteInsights.model_validate(snapshot.route_insights)
        except ValidationError:
            logger.warning(
                "Dropping malformed route_insights on a snapshot",
                extra={"event": "trips.route_insights.malformed", "snapshot_id": str(snapshot.id)},
            )

    flight_price, hotel_price, total_price = snapshot_prices(snapshot, exclusions, parsed=parsed)
    return PriceSnapshotResponse(
        id=snapshot.id,
        flight_price=flight_price,
        hotel_price=hotel_price,
        total_price=total_price,
        created_at=snapshot.created_at,
        provider=provider,
        flight_offers=flight_offers,
        hotel_offers=hotel_offers,
        route_insights=route_insights,
        flight_basis_key=snapshot.flight_basis_key,
    )


async def _load_shapes(db: AsyncSession, trips: Sequence[Trip]) -> dict[uuid.UUID, TripShape]:
    """Each trip's live legs and tickets, creating them for any trip that has none.

    A trip created before legs existed (or between the migration and the code
    deploy) gets its legs on first read, so no reader ever sees a trip without.
    """
    shapes = await load_live(db, [trip.id for trip in trips])
    missing = [trip for trip in trips if trip.id not in shapes]
    for trip in missing:
        shapes[trip.id] = await ensure_trip_legs(db, trip)
    if missing:
        await db.commit()
    return shapes


def _is_two_leg_flight_key(offer_key: str) -> bool:
    """``f1:<out>|<ret>``: a removal that names a return (not ``|rt``, not a one-way)."""
    _, sep, tail = offer_key.partition("|")
    return bool(sep) and tail != "rt"


async def _clear_flight_removals(db: AsyncSession, trip_id: uuid.UUID, changed_positions: frozenset[int]) -> None:
    """Drop the flight removals an edit made meaningless, per changed leg.

    A new outbound changes every option, so every flight removal goes. A new
    return only changes the removals that name a return; removals of an
    outbound (``|rt``) or of a one-way still identify the same flight.
    """
    if not changed_positions:
        return
    rows = (
        await db.execute(
            select(TripExcludedOffer).where(TripExcludedOffer.trip_id == trip_id, TripExcludedOffer.kind == "flight")
        )
    ).scalars().all()
    doomed = [
        row.id for row in rows if 0 in changed_positions or _is_two_leg_flight_key(row.offer_key)
    ]
    if doomed:
        await db.execute(delete(TripExcludedOffer).where(TripExcludedOffer.id.in_(doomed)))  # type: ignore[attr-defined]


async def _start_check_quietly(trip_id: uuid.UUID) -> None:
    """Start the trip's price check; a failed start is logged, never raised."""
    try:
        await trigger_price_check_workflow(trip_id)
    except PriceCheckWorkflowStartFailed:
        logger.warning(
            "Price check did not start after a trip change",
            extra={"event": "trips.price_check.start_failed", "trip_id": str(trip_id)},
        )


@router.get("/v1/trips", response_model=APIResponse[list[TripResponse]])
async def list_trips(
    page: int = Query(1, ge=1),
    limit: int = Query(10, ge=1, le=100),
    status_filter: TripStatus | None = Query(default=None, alias="status"),
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """List trips for the current user with latest snapshot prices."""
    user_id = uuid.UUID(current_user.id)

    count_stmt = select(func.count()).select_from(Trip).where(Trip.user_id == user_id, NOT_A_DRAFT)
    if status_filter:
        count_stmt = count_stmt.where(Trip.status == status_filter)
    total = (await db.execute(count_stmt)).scalar_one()

    latest_snapshot_at = (
        select(
            PriceSnapshot.trip_id,
            func.max(PriceSnapshot.created_at).label("latest_created_at"),
        )
        .group_by(PriceSnapshot.trip_id)
        .subquery()
    )
    latest_snapshot = aliased(PriceSnapshot)

    stmt = (
        select(Trip, latest_snapshot)
        .outerjoin(latest_snapshot_at, latest_snapshot_at.c.trip_id == Trip.id)
        .outerjoin(
            latest_snapshot,
            (latest_snapshot.trip_id == Trip.id)
            & (latest_snapshot.created_at == latest_snapshot_at.c.latest_created_at),
        )
        .where(Trip.user_id == user_id, NOT_A_DRAFT)
        .order_by(Trip.created_at.desc())
        .offset((page - 1) * limit)
        .limit(limit)
    )
    if status_filter:
        stmt = stmt.where(Trip.status == status_filter)

    rows = (await db.execute(stmt)).all()
    trip_ids = [trip.id for trip, _ in rows]
    exclusions = await load_exclusions(db, trip_ids)
    shapes = await _load_shapes(db, [trip for trip, _ in rows])
    rules = await _alert_rules(db, trip_ids)
    hotel_prefs = await hotel_prefs_by_trip(db, trip_ids)
    trips = [
        _build_trip_response(
            trip,
            snapshot,
            exclusions.get(trip.id, EMPTY_EXCLUSIONS),
            shapes[trip.id].legs,
            rules.get(trip.id),
            hotel_prefs.get(trip.id),
        )
        for trip, snapshot in rows
    ]
    await add_receipts(db, user_id, [(*row, shown) for row, shown in zip(rows, trips, strict=True)], datetime.now(UTC))

    return APIResponse(
        data=trips,
        meta=_pagination_meta(page, limit, total),
    )


async def _start_cooldown_quietly(trip_id: uuid.UUID) -> bool:
    """Claim the trip's refresh cooldown for a check the app starts itself.

    Returns whether the cooldown was free. Never raises: these checks follow a
    change that has already been saved, so a cooldown problem must not fail it.
    """
    try:
        return await guards.claim_trip_cooldown(redis_client, trip_id) is None
    except MeterUnavailable:
        return False


@router.post("/v1/trips", status_code=status.HTTP_201_CREATED, response_model=APIResponse[TripDetail])
async def create_trip(
    payload: TripCreate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Create a new trip for the current user."""
    return APIResponse(data=await add_trip(db, uuid.UUID(current_user.id), payload))


async def add_trip(
    db: AsyncSession,
    user_id: uuid.UUID,
    payload: TripCreate,
    before_save: Callable[[Trip, TripShape, TripHotelPrefs | None], None] | None = None,
) -> TripDetail:
    """Save a trip and start its first check. ``before_save`` may add to it before it is measured and committed."""
    specs = _leg_specs(payload.legs)
    await _refuse_multi_city_when_off(db, specs)

    await accounts.hold_room_for_trip(db, user_id, new=True)
    room = await capacity.measure(db, user_id)

    existing = await db.execute(
        select(Trip.id).where(Trip.user_id == user_id, Trip.name == payload.name)
    )
    if existing.first():
        raise DuplicateTripName()

    trip, flight_prefs, hotel_prefs, shape = await add_trip_rows(db, user_id, payload, specs)
    notification_rule = NotificationRule(trip_id=trip.id, **payload.notification_prefs.model_dump())
    db.add(notification_rule)
    if before_save is not None:
        before_save(trip, shape, hotel_prefs)

    try:
        await room.check()
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ConflictError("Trip could not be created.") from exc

    await db.refresh(trip)
    # The worker charges the first check to this user's daily spend cap and skips
    # it when that is used up. A plan's searches kept for daily checks are not for
    # it either: without this, delete-and-recreate would use them.
    if await accounts.may_start_check(db, user_id):
        try:
            await trigger_price_check_workflow(trip.id)
        except PriceCheckWorkflowStartFailed:
            trip.status = TripStatus.ERROR
            await db.commit()
            raise
        await _start_cooldown_quietly(trip.id)

    detail = _build_trip_detail(trip, None, flight_prefs, hotel_prefs, notification_rule, legs=shape.legs)
    await add_receipts(db, user_id, [(trip, None, detail)], datetime.now(UTC))
    return detail


async def add_trip_rows(
    db: AsyncSession, user_id: uuid.UUID, payload: TripCreate, specs: list[LegSpec] | None
) -> tuple[Trip, TripFlightPrefs | None, TripHotelPrefs | None, TripShape]:
    """Put a trip, its settings and its flights in the session. It gets no alert, and nothing is committed."""
    trip = Trip(
        user_id=user_id,
        name=payload.name,
        origin_airport=payload.origin_airport,
        destination_code=payload.destination_code,
        is_round_trip=payload.is_round_trip,
        depart_date=payload.depart_date,
        return_date=payload.return_date,
        adults=payload.adults,
        track_flights=payload.track_flights,
        track_hotels=payload.track_hotels,
    )
    db.add(trip)
    await db.flush()

    flight_prefs = None
    if payload.track_flights and payload.flight_prefs:
        flight_prefs = TripFlightPrefs(trip_id=trip.id, **payload.flight_prefs.model_dump())
        db.add(flight_prefs)

    hotel_prefs = None
    if payload.track_hotels and payload.hotel_prefs:
        hotel_prefs = TripHotelPrefs(trip_id=trip.id, **payload.hotel_prefs.model_dump())
        db.add(hotel_prefs)

    if specs is not None:
        write_summary_columns(trip, specs)
        shape = (await sync_legs(db, trip, specs)).shape
    else:
        shape = await ensure_trip_legs(db, trip)
    return trip, flight_prefs, hotel_prefs, shape


async def _fare_settings(db: AsyncSession, trip_id: uuid.UUID) -> tuple[bool, ...]:
    row = (await db.execute(select(TripFlightPrefs).where(TripFlightPrefs.trip_id == trip_id))).scalars().first()
    return tuple(bool(getattr(row, name, False)) for name in FARE_SETTINGS)


async def _upsert_prefs(db: AsyncSession, model_cls, trip_id: uuid.UUID, payload_prefs):
    """Load existing prefs row and upsert with new data, or create if missing."""
    row = (
        await db.execute(select(model_cls).where(model_cls.trip_id == trip_id))
    ).scalars().first()
    if payload_prefs is None:
        return row
    prefs_data = payload_prefs.model_dump()
    if row:
        for k, v in prefs_data.items():
            # A client from before the fare settings doesn't send them; it must not turn them off.
            if k in FARE_SETTINGS and k not in payload_prefs.model_fields_set:
                continue
            setattr(row, k, v)
    else:
        row = model_cls(trip_id=trip_id, **prefs_data)
        db.add(row)
    return row


async def _rearm_alert(db: AsyncSession, trip_id: uuid.UUID, prefs: NotificationPrefs) -> None:
    """Forget the saved alert's last price when ``prefs`` make it a different alert."""
    rule = (
        await db.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))
    ).scalars().first()
    if rule is not None:
        rearm_if_changed(rule, prefs.threshold_type, prefs.threshold_value, prefs.notify_without_threshold)


_TRIP_UPDATE_FIELDS = {
    "name", "origin_airport", "destination_code", "is_round_trip",
    "depart_date", "return_date", "adults", "track_flights", "track_hotels",
}
# Ignored when an update sends legs: the legs decide them.
_ROUTE_FIELDS = {"origin_airport", "destination_code", "is_round_trip", "depart_date", "return_date"}


async def _apply_trip_fields(db: AsyncSession, trip: Trip, payload: TripUpdate, specs: list[LegSpec] | None) -> None:
    """Copy the update's trip fields onto ``trip``; with legs, they decide the route and dates."""
    if specs is None and _changes_route(trip, payload):
        await _refuse_route_edit_of_multi_city(db, trip)
    fields = _TRIP_UPDATE_FIELDS - _ROUTE_FIELDS if specs is not None else _TRIP_UPDATE_FIELDS
    for field in fields:
        value = getattr(payload, field, None)
        if value is not None:
            setattr(trip, field, value)
    if specs is not None:
        write_summary_columns(trip, specs)
    elif payload.is_round_trip is False:
        trip.return_date = None


def _changes_route(trip: Trip, payload: TripUpdate) -> bool:
    """Whether ``payload``'s route and date fields differ from the trip's."""
    for field in _ROUTE_FIELDS:
        value = getattr(payload, field, None)
        if value is not None and value != getattr(trip, field):
            return True
    return payload.is_round_trip is False and trip.return_date is not None


async def _refuse_route_edit_of_multi_city(db: AsyncSession, trip: Trip) -> None:
    """Raise ``FlightsNeedNewerApp`` when a route edit without legs targets a multi-city trip.

    Builds that predate legs send only the summary columns, which cannot
    describe a multi-city trip; applying them would replace its flights.
    """
    shape = (await load_live(db, [trip.id])).get(trip.id)
    if shape is not None and shape.legs and not is_plain(shape.legs):
        raise FlightsNeedNewerApp()


def _leg_specs(legs) -> list[LegSpec] | None:
    """The payload's legs as specs, or None when the payload lists none."""
    if legs is None:
        return None
    return [LegSpec(leg.origin, leg.destination, leg.depart_date) for leg in legs]


async def _refuse_multi_city_when_off(db: AsyncSession, specs: list[LegSpec] | None) -> None:
    """Raise ``MultiCityDisabled`` for multi-city legs while the flag is off.

    Legs that make a plain round trip or one-way are allowed either way.
    """
    if specs is None or ticket_kind(specs) != "multi_city":
        return
    if not await is_feature_enabled(db, FeatureFlags.MULTI_CITY_TRIPS):
        raise MultiCityDisabled()


def _flight_search_fields(trip: Trip) -> tuple:
    """The trip fields a flight offer's identity depends on."""
    return (trip.origin_airport, trip.destination_code, trip.depart_date, trip.return_date, trip.is_round_trip)


async def _hotel_search_changed(
    db: AsyncSession, trip: Trip, hotel_prefs: TripHotelPrefs | None, before: str | None
) -> bool:
    """Whether an edit asks for other hotels, or for hotels again. A bought hotel is not asked about."""
    if not trip.track_hotels or hotel_search_key(trip, hotel_prefs) == before:
        return False
    return (await load_trip_exclusions(db, trip.id)).bought_kind("hotel") is None


async def _apply_recheck_changes(
    db: AsyncSession,
    trip: Trip,
    changed_positions: frozenset[int],
    refared: bool,
    rehotel: bool,
) -> bool:
    """Clear stale alert state for changed search inputs and return whether a recheck is needed."""
    if refared or rehotel:
        await clear_alert_marker(db, trip.id)
    if rehotel:
        await _drain_pending_alerts(db, trip.id, "hotel")
        trip.updated_at = datetime.now(UTC)  # The settings are another row; ``hotel_check_state`` counts from here.
    return bool(changed_positions) or refared or rehotel


def _search_changed_kinds(
    trip: Trip,
    hotel_prefs: TripHotelPrefs | None,
    flight_fields_before: tuple,
    hotel_city_before: str | None,
) -> list[OfferKind]:
    """The offer kinds whose removed offers an update made meaningless.

    A removed offer is identified within one search: a new route, dates or
    trip type make every flight a different one, and a new destination or
    hotel city every hotel. A missing and an empty city are the same.
    """
    kinds: list[OfferKind] = []
    if _flight_search_fields(trip) != flight_fields_before:
        kinds.append("flight")
    hotel_city_after = (hotel_prefs.city if hotel_prefs else None) or None
    if trip.destination_code != flight_fields_before[1] or hotel_city_after != hotel_city_before:
        kinds.append("hotel")
    return kinds


async def _refuse_tracking_a_bought_side(db: AsyncSession, trip_id: uuid.UUID, payload: TripUpdate) -> None:
    """Raise ``SideBought`` when ``payload`` turns tracking on for a bought side.

    Undo is the only way back to tracking a bought side. Turning it off (what
    an edit form re-sends) is a no-op.
    """
    turning_on = [kind for kind, field in _TRACK_FIELD.items() if getattr(payload, field) is True]
    if not turning_on:
        return
    bought = (
        await db.execute(
            select(TripPurchase.kind).where(
                TripPurchase.trip_id == trip_id,
                TripPurchase.kind.in_(turning_on),  # type: ignore[attr-defined]
            )
        )
    ).scalars().first()
    if bought is not None:
        raise SideBought()


async def _apply_search_change(
    db: AsyncSession,
    trip: Trip,
    hotel_prefs: TripHotelPrefs | None,
    flight_fields_before: tuple,
    hotel_city_before: str | None,
    specs: list[LegSpec] | None,
) -> tuple[LegSync, list[OfferKind]]:
    """Bring the legs in line with an edited trip and drop what the edit invalidated.

    ``specs`` are the legs the edit sent, else None: the summary columns then
    describe the legs, and only a change to them touches the legs at all.
    A changed leg clears the alert marker (its price series starts again) and
    the removals that named it; a new destination or hotel city clears hotel
    removals, as before.
    """
    if specs is None and _flight_search_fields(trip) != flight_fields_before:
        specs = summary_leg_specs(trip)
    if specs is None:
        legs_synced = LegSync(shape=await ensure_trip_legs(db, trip), changed_positions=frozenset())
    else:
        legs_synced = await sync_legs(db, trip, specs)
    if legs_synced.changed_positions:
        await clear_alert_marker(db, trip.id)
    cleared_kinds = _search_changed_kinds(trip, hotel_prefs, flight_fields_before, hotel_city_before)
    if "hotel" in cleared_kinds:
        await db.execute(
            delete(TripExcludedOffer).where(TripExcludedOffer.trip_id == trip.id, TripExcludedOffer.kind == "hotel")
        )
        await _clear_hotel_pick(db, trip.id)
    if not is_plain(legs_synced.shape.legs):
        # A multi-city ticket is priced as one fare: any changed leg can move
        # every option, so it clears like a new outbound.
        if legs_synced.changed_positions:
            await _clear_flight_removals(db, trip.id, frozenset({0}))
    elif "flight" in cleared_kinds:
        # A new trip type re-prices the outbound too (round-trip totals vs one-way
        # fares), so it clears like a new outbound.
        type_changed = trip.is_round_trip != flight_fields_before[4]
        positions = legs_synced.changed_positions | ({0} if type_changed else set())
        await _clear_flight_removals(db, trip.id, positions)
    return legs_synced, cleared_kinds


@dataclass(frozen=True)
class TripEdit:
    """An edit that is in the session and not committed yet."""

    flight_prefs: TripFlightPrefs | None
    hotel_prefs: TripHotelPrefs | None
    notification: NotificationRule | None
    legs: LegSync
    cleared_kinds: list[OfferKind]
    #: It asks for other flights, fares or hotels than before.
    needs_recheck: bool


async def apply_edit(db: AsyncSession, trip: Trip, payload: TripUpdate) -> TripEdit:
    """Copy an edit onto the trip. What it leaves as it was keeps its picks. The caller commits."""
    await _refuse_tracking_a_bought_side(db, trip.id, payload)
    specs = _leg_specs(payload.legs)
    await _refuse_multi_city_when_off(db, specs)

    flight_fields_before = _flight_search_fields(trip)
    hotel_prefs_before = (
        await db.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip.id))
    ).scalars().first()
    hotel_city_before = (hotel_prefs_before.city if hotel_prefs_before else None) or None
    hotel_search_before = hotel_search_key(trip, hotel_prefs_before) if trip.track_hotels else None
    fare_settings_before = await _fare_settings(db, trip.id)

    await _apply_trip_fields(db, trip, payload, specs)

    flight_prefs_row = await _upsert_prefs(db, TripFlightPrefs, trip.id, payload.flight_prefs)
    hotel_prefs_row = await _upsert_prefs(db, TripHotelPrefs, trip.id, payload.hotel_prefs)
    if payload.notification_prefs is not None:
        await _rearm_alert(db, trip.id, payload.notification_prefs)
    notification_row = await _upsert_prefs(db, NotificationRule, trip.id, payload.notification_prefs)

    legs_synced, cleared_kinds = await _apply_search_change(
        db, trip, hotel_prefs_row, flight_fields_before, hotel_city_before, specs
    )
    refared = trip.track_flights and await _fare_settings(db, trip.id) != fare_settings_before
    rehotel = await _hotel_search_changed(db, trip, hotel_prefs_row, hotel_search_before)
    needs_recheck = await _apply_recheck_changes(db, trip, legs_synced.changed_positions, refared, rehotel)
    return TripEdit(flight_prefs_row, hotel_prefs_row, notification_row, legs_synced, cleared_kinds, needs_recheck)


async def _refuse_draft(db: AsyncSession, trip_id: uuid.UUID) -> None:
    """A draft is edited and tracked by its own routes, so that no trip is saved half-way."""
    if await db.get(TripDraft, trip_id) is not None:
        raise TripNotFound()


@router.patch("/v1/trips/{trip_id}", response_model=APIResponse[TripDetail])
async def update_trip(
    trip_id: uuid.UUID,
    payload: TripUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Update an existing trip's details, preferences, and notifications."""
    user_id = uuid.UUID(current_user.id)
    result = await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_id))
    trip = result.scalars().first()
    if not trip:
        raise TripNotFound()
    await _refuse_draft(db, trip.id)

    if payload.name is not None and payload.name != trip.name:
        existing = await db.execute(
            select(Trip.id).where(Trip.user_id == user_id, Trip.name == payload.name)
        )
        if existing.first():
            raise DuplicateTripName()

    room = await capacity.measure(db, user_id)
    edit = await apply_edit(db, trip, payload)

    try:
        await room.check()
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ConflictError("Trip could not be updated.") from exc

    await db.refresh(trip)
    if edit.needs_recheck and trip.status in accounts.CHECKED and await accounts.may_start_check(db, trip.user_id):
        await _start_check_quietly(trip.id)
    if edit.cleared_kinds:
        logger.info(
            "Cleared removed offers after a trip search change",
            extra={"event": "trips.excluded_offers.cleared", "trip_id": str(trip.id), "kinds": edit.cleared_kinds},
        )

    snapshot = await _get_latest_snapshot(db, trip.id)
    excluded_rows = await _excluded_offer_rows(db, trip.id)
    purchase_rows = await _purchase_rows(db, trip.id)
    detail = _build_trip_detail(
        trip,
        snapshot,
        edit.flight_prefs,
        edit.hotel_prefs,
        edit.notification,
        exclusions=exclusions_from_rows(
            excluded_rows, purchase_rows, edit.hotel_prefs if trip.track_hotels else None
        ),
        excluded_offers=_excluded_offers(excluded_rows),
        legs=edit.legs.shape.legs,
    )
    if detail.alert is not None:
        detail.alert_blocked = await alert_blocked_reason(db, trip.user_id)
    await _add_cancellation(db, detail, trip.user_id, purchase_rows)
    await add_receipts(db, trip.user_id, [(trip, snapshot, detail)], datetime.now(UTC))
    return APIResponse(data=detail)


@router.post("/v1/trips/refresh-all", response_model=APIResponse[RefreshStartResponse])
async def refresh_all_trips(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Trigger a manual refresh for all active trips."""
    user_id = uuid.UUID(current_user.id)
    # Kill switch, then room for at least one check in the caller's daily
    # spend cap, and for every trip's in their plan. The worker gates each trip's
    # check after that.
    subject = await accounts.billing_subject(db, current_user.id, current_user.email)
    await guards.require_manual_refresh(db, subject, searches=await accounts.refresh_searches(db, user_id))
    refresh_group_id = f"refresh-{uuid.uuid4()}"
    lock_key = CacheKeys.refresh_lock(str(user_id))

    lock_set = await redis_client.set(
        lock_key,
        refresh_group_id,
        ex=CacheTTL.REFRESH_LOCK,
        nx=True,
    )
    if not lock_set:
        existing = await redis_client.get(lock_key)
        if isinstance(existing, (bytes, bytearray)):
            existing = existing.decode("utf-8")
        detail = "Refresh already in progress."
        if existing:
            detail = f"{detail} (refresh_group_id={existing})"
        raise RefreshInProgress(detail, extra={"refresh_group_id": existing})

    try:
        await start_refresh_all_workflow(user_id, refresh_group_id)
    except temporal_exceptions.WorkflowAlreadyStartedError as exc:
        await redis_client.delete(lock_key)
        raise RefreshInProgress("Refresh workflow already started.") from exc
    except Exception as exc:
        await redis_client.delete(lock_key)
        raise RefreshWorkflowStartFailed() from exc

    return APIResponse(data=RefreshStartResponse(refresh_group_id=refresh_group_id))


@router.get("/v1/trips/refresh-status", response_model=APIResponse[RefreshStatusResponse])
async def refresh_status(
    refresh_group_id: str = Query(..., min_length=1),
    current_user: UserResponse = Depends(get_current_user),
):
    """Check refresh workflow progress."""
    user_id = uuid.UUID(current_user.id)

    try:
        progress = await get_refresh_progress(refresh_group_id)
    except temporal_client.RPCError as exc:
        if exc.status == temporal_client.RPCStatusCode.NOT_FOUND:
            raise RefreshGroupNotFound() from exc
        raise TemporalServiceError("Failed to fetch refresh status.") from exc

    if progress["status"] in {"completed", "failed", "canceled", "terminated", "timed_out"}:
        # Only the run that holds the lock may clear it. Any finished id used to,
        # so polling an old run released a refresh-all that was still going.
        await guards.release_refresh_lock_if_owner(redis_client, user_id, refresh_group_id)

    return APIResponse(data=RefreshStatusResponse(refresh_group_id=refresh_group_id, **progress))


@router.get("/v1/trips/{trip_id}", response_model=APIResponse[TripDetailResponse])
async def get_trip_details(
    trip_id: uuid.UUID,
    page: int = Query(1, ge=1),
    limit: int = Query(10, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Get trip details including prefs, notification rules, and price history."""
    user_id = uuid.UUID(current_user.id)
    result = await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_id))
    trip = result.scalars().first()
    if not trip:
        raise TripNotFound()
    data, total_snapshots = await trip_detail_response(db, trip, page=page, limit=limit)
    return APIResponse(
        data=data,
        meta=_pagination_meta(page, limit, total_snapshots),
    )


async def _last_flight_price(db: AsyncSession, trip_id: uuid.UUID) -> tuple[Decimal | None, datetime | None]:
    """The newest flight price any check found, and when."""
    row = (
        await db.execute(
            select(PriceSnapshot.flight_price, PriceSnapshot.created_at)
            .where(PriceSnapshot.trip_id == trip_id, PriceSnapshot.flight_price.is_not(None))  # type: ignore[union-attr]
            .order_by(PriceSnapshot.created_at.desc())  # type: ignore[attr-defined]
            .limit(1)
        )
    ).first()
    return (row[0], row[1]) if row is not None else (None, None)


def _price_for_current_picks(history: list[PriceSnapshotResponse], view: TicketView, exclusions: Exclusions) -> None:
    """Show each check made for other picks at the fare it found for the current ones.

    Such a check then carries the current basis key, so the clients count it in
    the current flights' history. One that found no fare for them is left as it
    is. One made for these flights by another search (other travelers, another
    cabin) gets a key of its own, so it never counts.
    """
    flights_bought = exclusions.bought_kind("flight") is not None
    # With a hotel picked, a check that does not list it has no total.
    needs_hotel = exclusions.picked_hotel is not None and exclusions.bought_kind("hotel") is None
    found = view.fares.found
    for item in history:
        item.flight_basis_key = view.fares.key_of(item.id, item.flight_basis_key)
        fare = found.get(item.id)
        if fare is None or item.flight_basis_key == view.flight_basis_key:
            continue
        item.flight_basis_key = view.flight_basis_key
        if not flights_bought:
            item.flight_price = fare
            unlisted = needs_hotel and item.hotel_price is None
            item.total_price = None if unlisted else fare + (item.hotel_price or Decimal(0))


def _drop_other_hotels(
    history: list[PriceSnapshotResponse],
    snapshots: Sequence[PriceSnapshot],
    trip: Trip,
    hotel_prefs: TripHotelPrefs | None,
    *,
    keep_newest_legacy_source: bool = False,
    hotel_stale: bool = False,
) -> None:
    """Leave out the hotels of checks that asked for others, and of checks before SearchApi.

    A price for other nights, on any check, would be divided by the trip's nights
    of now; one for another city or room would read as a price move. Read newest
    first, the first such check ends the run (as in ``insights.current_run``), so
    clients can't fall back to an older check behind it. The newest check may
    predate SearchApi: its hotels are all there is to show. The checks' prices
    stay: the charts count a missing hotel as $0.
    """
    search_ended = hotel_stale
    for index, (item, snapshot) in enumerate(zip(history, snapshots, strict=True)):
        if asked_other_hotels(snapshot.raw_data, trip, hotel_prefs):
            search_ended = True
        old_source = not (keep_newest_legacy_source and index == 0) and hotel_source(snapshot.raw_data) != SEARCHAPI
        if search_ended or old_source:
            item.hotel_offers = []


async def _compared_flights(
    db: AsyncSession, trip: Trip, shape: TripShape, view: TicketView, exclusions: Exclusions
) -> list[ComparedFlightsOut]:
    """The chart's other lines. None while the flights aren't priced: not tracked, bought, or picks turned off."""
    if view.flight_basis_key is None or not trip.track_flights or exclusions.bought_kind("flight"):
        return []
    return await compared_sets(db, trip.id, shape, exclusions.flights, view.fares.search)


async def trip_detail_response(
    db: AsyncSession, trip: Trip, *, page: int = 1, limit: int = CLIENT_HISTORY_LIMIT
) -> tuple[TripDetailResponse, int]:
    """The trip detail body (trip plus one page of price history) and the snapshot count."""
    trip_id = trip.id
    shape = (await _load_shapes(db, [trip]))[trip_id]
    flag_on = await is_feature_enabled(db, FeatureFlags.MULTI_CITY_TRIPS)
    flight_prefs = (
        await db.execute(select(TripFlightPrefs).where(TripFlightPrefs.trip_id == trip_id))
    ).scalars().first()
    hotel_prefs = (
        await db.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip_id))
    ).scalars().first()
    excluded_rows = await _excluded_offer_rows(db, trip_id)
    purchase_rows = await _purchase_rows(db, trip_id)
    exclusions = exclusions_from_rows(excluded_rows, purchase_rows, hotel_prefs if trip.track_hotels else None)
    # Asked before the snapshots are read: a check that has ended by now has saved its own.
    waiting = (flag_on and recently_changed(shape, datetime.now(UTC))) or awaits_hotel_check(
        trip, await _get_latest_snapshot(db, trip_id), exclusions, hotel_prefs
    )
    check_running = await price_check_running(trip_id) if waiting else None
    notification_rule = (
        await db.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))
    ).scalars().first()

    total_snapshots = (
        await db.execute(
            select(func.count()).select_from(PriceSnapshot).where(PriceSnapshot.trip_id == trip_id)
        )
    ).scalar_one()
    snapshots = (
        await db.execute(
            select(PriceSnapshot)
            .where(PriceSnapshot.trip_id == trip_id)
            .order_by(PriceSnapshot.created_at.desc())
            .offset((page - 1) * limit)
            .limit(limit)
        )
    ).scalars().all()

    latest_snapshot = await _get_latest_snapshot(db, trip_id)
    view = await load_ticket_view(
        db, trip, shape, flag_on=flag_on, now=datetime.now(UTC), check_running=check_running
    )
    detail = _build_trip_detail(
        trip,
        latest_snapshot,
        flight_prefs,
        hotel_prefs,
        notification_rule,
        exclusions=exclusions,
        excluded_offers=_excluded_offers(excluded_rows),
        legs=shape.legs,
    )
    draft = await db.get(TripDraft, trip_id)
    if draft is not None:
        detail.name = draft.name
    if detail.alert is not None:
        detail.alert_blocked = await alert_blocked_reason(db, trip.user_id)
    await _add_cancellation(db, detail, trip.user_id, purchase_rows)
    [card] = await insight_cards(db, [trip], now=datetime.now(UTC))
    detail.verdict = card.verdict
    detail.legs = view.legs
    detail.tickets = view.tickets
    hotel_stale = awaits_hotel_check(trip, latest_snapshot, exclusions, hotel_prefs)
    if hotel_stale:
        detail.hotel_check = hotel_check_state(trip, check_running, datetime.now(UTC))
    if trip.track_flights and not exclusions.bought_kind("flight"):
        _total_current_flights(detail, latest_snapshot.flight_basis_key if latest_snapshot else None)
    await add_receipts(db, trip.user_id, [(trip, latest_snapshot, detail)], datetime.now(UTC))
    detail.flight_basis_key = view.flight_basis_key
    detail.flight_series_since = view.flight_series_since
    detail.compared_flights = await _compared_flights(db, trip, shape, view, exclusions)
    detail.separated_from_price = view.separated_from_price
    # The legs decide, not the tickets: multi-city legs on separate tickets are still multi-city.
    multi_city = bool(shape.legs) and not is_plain(shape.legs)
    detail.flights_paused = multi_city and not flag_on
    detail.last_flight_price, detail.last_flight_price_at = await _last_flight_price(db, trip_id)
    history = [_snapshot_to_response(snapshot, exclusions) for snapshot in snapshots]
    _drop_other_hotels(
        history,
        snapshots,
        trip,
        hotel_prefs,
        keep_newest_legacy_source=(page == 1),
        hotel_stale=hotel_stale,
    )
    _price_for_current_picks(history, view, exclusions)
    if multi_city:
        # Builds that predate legs would show these as round-trip fares.
        for item in history:
            item.flight_offers = []
    elif flag_on and latest_snapshot is not None and latest_snapshot.flight_basis_key is not None:
        # Builds that predate boards read the newest check's offers.
        legacy = [] if exclusions.bought_kind("flight") else filter_offers(view.legacy_offers, exclusions.flights)
        for item in history:
            if item.id == latest_snapshot.id:
                item.flight_offers = legacy
    data = TripDetailResponse(trip=detail, price_history=history)
    return data, total_snapshots


@router.delete("/v1/trips/{trip_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_trip(
    trip_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Delete a trip and all associated records."""
    user_id = uuid.UUID(current_user.id)
    result = await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_id))
    trip = result.scalars().first()
    if not trip:
        raise TripNotFound()

    running = await trip_workflow_ids(db, [trip.id])
    await db.delete(trip)
    await db.commit()
    await cancel_workflows(running)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/v1/trips", response_model=APIResponse[BulkDeleteResponse])
async def delete_all_trips(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Delete all trips for the current user."""
    user_id = uuid.UUID(current_user.id)
    result = await db.execute(select(Trip).where(Trip.user_id == user_id))
    trips = result.scalars().all()

    running = await trip_workflow_ids(db, [trip.id for trip in trips])
    drafts = set((await db.execute(select(TripDraft.trip_id).where(TripDraft.user_id == user_id))).scalars())
    for trip in trips:
        await db.delete(trip)

    await db.commit()
    await cancel_workflows(running)
    return APIResponse(data=BulkDeleteResponse(deleted_count=len({trip.id for trip in trips} - drafts)))


async def _pause_for_room(db: AsyncSession, user_id: uuid.UUID, trip_id: uuid.UUID) -> None:
    """Pause another trip, in the same commit as the one that takes its place."""
    other = (await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_id))).scalars().first()
    if other is None:
        raise TripNotFound()
    if other.status in accounts.CHECKED:
        other.status = TripStatus.PAUSED
        await db.flush()


@router.patch("/v1/trips/{trip_id}/status", response_model=APIResponse[TripResponse])
async def update_trip_status(
    trip_id: uuid.UUID,
    payload: TripStatusUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Pause or resume trip tracking. ``meta.paused_trip_id`` names the trip that is paused in its place."""
    user_id = uuid.UUID(current_user.id)
    # Before the trip is read: two resumes at once must not each pause a trip.
    await accounts.hold_owner(db, user_id)
    result = await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_id))
    trip = result.scalars().first()
    if not trip:
        raise TripNotFound()

    await _refuse_draft(db, trip.id)

    room = None
    if payload.status == TripStatus.ACTIVE and trip.status not in accounts.CHECKED:
        room = await capacity.measure(db, user_id)
        if payload.pause_trip_id is not None and payload.pause_trip_id != trip.id:
            await _pause_for_room(db, user_id, payload.pause_trip_id)
        await accounts.hold_room_for_trip(db, user_id, new=False)
    trip.status = payload.status
    db.add(trip)
    if room is not None:  # A pause always goes through, even when it lets another trip in.
        await room.check()
    await db.commit()
    await db.refresh(trip)

    latest_snapshot = await _get_latest_snapshot(db, trip_id)
    exclusions = await load_trip_exclusions(db, trip_id)
    rules = await _alert_rules(db, [trip.id])
    hotel_prefs = (await hotel_prefs_by_trip(db, [trip.id])).get(trip.id)
    shown = _build_trip_response(
        trip, latest_snapshot, exclusions, alert_rule=rules.get(trip.id), hotel_prefs=hotel_prefs
    )
    await add_receipts(db, user_id, [(trip, latest_snapshot, shown)], datetime.now(UTC))
    asked = await db.get(Trip, payload.pause_trip_id) if payload.pause_trip_id else None
    replaced = asked is not None and asked.user_id == user_id and asked.status == TripStatus.PAUSED
    return APIResponse(data=shown, meta={"paused_trip_id": str(asked.id)} if asked and replaced else None)


@router.post("/v1/trips/{trip_id}/refresh", response_model=APIResponse[RefreshStartResponse])
async def refresh_trip(
    trip_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Trigger a manual price refresh for a single trip."""
    user_id = uuid.UUID(current_user.id)
    result = await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_id))
    trip = result.scalars().first()
    if not trip:
        raise TripNotFound()

    # A bought side counts as untracked whatever its stored flag says.
    exclusions = await load_trip_exclusions(db, trip.id)
    if not has_side_to_track(trip, exclusions.bought):
        raise NothingToTrack()

    await guards.require_manual_refresh(db, await accounts.billing_subject(db, current_user.id, current_user.email))

    # One check is about 12 paid searches, so a trip is refreshed on demand at
    # most once per cooldown window.
    cooldown = await guards.claim_trip_cooldown(redis_client, trip_id)
    if cooldown is not None:
        raise RefreshCooldown(cooldown)

    # Return the real workflow id so the UI can poll `/v1/trips/refresh-status`
    # and see whether the run succeeded, is pending, or failed upstream.
    refresh_group_id = f"price-check-{trip_id}"

    try:
        await trigger_price_check_workflow(trip_id)
    except PriceCheckWorkflowStartFailed:
        await guards.release_trip_cooldown(redis_client, trip_id)
        raise

    return APIResponse(data=RefreshStartResponse(refresh_group_id=refresh_group_id))


async def _owned_trip(db: AsyncSession, trip_id: uuid.UUID, current_user: UserResponse) -> Trip:
    result = await db.execute(
        select(Trip).where(Trip.id == trip_id, Trip.user_id == uuid.UUID(current_user.id))
    )
    trip = result.scalars().first()
    if not trip:
        raise TripNotFound()
    return trip


async def _find_exclusion(
    db: AsyncSession, trip_id: uuid.UUID, kind: OfferKind, offer_key: str
) -> TripExcludedOffer | None:
    result = await db.execute(
        select(TripExcludedOffer).where(
            TripExcludedOffer.trip_id == trip_id,
            TripExcludedOffer.kind == kind,
            TripExcludedOffer.offer_key == offer_key,
        )
    )
    return result.scalars().first()


async def _recent_offer_label(
    db: AsyncSession, trip_id: uuid.UUID, kind: OfferKind, offer_key: str
) -> str | None:
    """The offer's label, from the newest check within the window that has it.

    Only checks within ``_OFFER_WINDOW`` of the trip's newest one are read
    (the offers trip detail can show); None when none of them has the offer.
    """
    newest = (
        await db.execute(select(func.max(PriceSnapshot.created_at)).where(PriceSnapshot.trip_id == trip_id))
    ).scalar_one()
    if newest is None:
        return None
    raw_rows = (
        await db.execute(
            select(PriceSnapshot.raw_data)
            .where(PriceSnapshot.trip_id == trip_id, PriceSnapshot.created_at >= newest - _OFFER_WINDOW)
            .order_by(PriceSnapshot.created_at.desc())
        )
    ).scalars()
    for raw_data in raw_rows:
        flights, hotels = parse_snapshot_offers(raw_data)
        if kind == "flight":
            flight = next((offer for offer in flights if offer.stable_key == offer_key), None)
            if flight is not None:
                return flight_offer_label(flight)
        else:
            hotel = next((offer for offer in hotels if offer.stable_key == offer_key), None)
            if hotel is not None:
                return hotel_offer_label(hotel)
    return None


@router.post(
    "/v1/trips/{trip_id}/excluded-offers",
    status_code=status.HTTP_201_CREATED,
    response_model=APIResponse[ExcludedOffer],
    responses={
        status.HTTP_200_OK: {
            "model": APIResponse[ExcludedOffer],
            "description": "The offer was already removed; the existing row",
        }
    },
)
async def remove_offer(
    trip_id: uuid.UUID,
    payload: ExcludedOfferCreate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Remove a flight combination or hotel from the trip's tracking.

    Idempotent: removing an offer that is already removed returns the existing
    row with 200, before the offer or the cap is checked.
    """
    trip = await _owned_trip(db, trip_id, current_user)
    trip_uuid = trip.id  # held as a plain value: a rollback expires `trip`

    existing = await _find_exclusion(db, trip_uuid, payload.kind, payload.offer_key)
    if existing is not None:
        response.status_code = status.HTTP_200_OK
        return APIResponse(data=ExcludedOffer.model_validate(existing))

    label = await _recent_offer_label(db, trip_uuid, payload.kind, payload.offer_key)
    if label is None:
        raise OfferNotFound()

    count = (
        await db.execute(
            select(func.count()).select_from(TripExcludedOffer).where(TripExcludedOffer.trip_id == trip_uuid)
        )
    ).scalar_one()
    if count >= MAX_EXCLUSIONS_PER_TRIP:
        raise ExcludedOfferLimitExceeded()

    row = TripExcludedOffer(trip_id=trip_uuid, kind=payload.kind, offer_key=payload.offer_key, label=label)
    db.add(row)
    if payload.kind == "hotel":
        await _clear_hotel_pick(db, trip_uuid, payload.offer_key)
    try:
        await db.commit()
    except IntegrityError as exc:
        # A concurrent remove of the same offer won the unique constraint.
        await db.rollback()
        existing = await _find_exclusion(db, trip_uuid, payload.kind, payload.offer_key)
        if existing is None:
            raise ConflictError("The offer could not be removed.") from exc
        response.status_code = status.HTTP_200_OK
        return APIResponse(data=ExcludedOffer.model_validate(existing))

    await db.refresh(row)
    logger.info(
        "Removed an offer from trip tracking",
        extra={"event": "trips.excluded_offer.created", "trip_id": str(trip_uuid), "kind": payload.kind},
    )
    return APIResponse(data=ExcludedOffer.model_validate(row))


@router.delete(
    "/v1/trips/{trip_id}/excluded-offers/{exclusion_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def restore_offer(
    trip_id: uuid.UUID,
    exclusion_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Restore a removed offer to the trip's tracking."""
    trip = await _owned_trip(db, trip_id, current_user)
    trip_uuid = trip.id
    row = (
        await db.execute(
            select(TripExcludedOffer).where(
                TripExcludedOffer.id == exclusion_id,
                TripExcludedOffer.trip_id == trip_uuid,
            )
        )
    ).scalars().first()
    if row is None:
        raise ExcludedOfferNotFound()

    kind = row.kind
    await db.delete(row)
    await db.commit()
    logger.info(
        "Restored an offer to trip tracking",
        extra={"event": "trips.excluded_offer.deleted", "trip_id": str(trip_uuid), "kind": kind},
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _find_purchase(db: AsyncSession, trip_id: uuid.UUID, kind: OfferKind) -> TripPurchase | None:
    result = await db.execute(
        select(TripPurchase).where(TripPurchase.trip_id == trip_id, TripPurchase.kind == kind)
    )
    return result.scalars().first()


_SIDE_THRESHOLD: dict[OfferKind, ThresholdType] = {
    "flight": ThresholdType.FLIGHT_TOTAL,
    "hotel": ThresholdType.HOTEL_TOTAL,
}


async def _drain_pending_alerts(db: AsyncSession, trip_id: uuid.UUID, kind: OfferKind) -> None:
    """Keep alerts enqueued before a purchase or a new hotel pick from going out after it.

    A pending trip-total or same-side row was priced with the side that is now
    bought, or with another hotel, so the digest would report a number that no
    longer applies. The other side's rows still hold. Marked sent, the way the
    digest drains rows it won't send.
    """
    await db.execute(
        update(NotificationOutbox)
        .where(
            NotificationOutbox.trip_id == trip_id,
            NotificationOutbox.status == NotificationStatus.PENDING,
            NotificationOutbox.threshold_type.in_((ThresholdType.TRIP_TOTAL, _SIDE_THRESHOLD[kind])),
        )
        .values(status=NotificationStatus.SENT, sent_at=func.now())
    )


async def _clear_hotel_pick(db: AsyncSession, trip_id: uuid.UUID, key: str | None = None) -> None:
    """Track the cheapest hotel again: when ``key`` was the pick, or whatever it was."""
    prefs = (await db.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip_id))).scalars().first()
    if prefs is None or prefs.picked_hotel_key is None or (key is not None and prefs.picked_hotel_key != key):
        return
    prefs.picked_hotel_key = None
    prefs.picked_hotel_name = None
    await _hotel_pick_changed(db, trip_id)


async def _hotel_pick_changed(db: AsyncSession, trip_id: uuid.UUID) -> None:
    """The last alert, and any still waiting for the digest, were about another hotel."""
    await clear_alert_marker(db, trip_id)
    await _drain_pending_alerts(db, trip_id, "hotel")


@router.put("/v1/trips/{trip_id}/hotel-pick", response_model=APIResponse[TripDetailResponse])
async def pick_hotel(
    trip_id: uuid.UUID,
    payload: HotelPickUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Save the hotel picked for the trip, or clear it with a null key.

    Every check already lists the hotels it found, so the pick needs no new
    check: the trip's prices, history and alert follow it at once.
    """
    trip = await _owned_trip(db, trip_id, current_user)
    if await _find_purchase(db, trip.id, "hotel") is not None:
        raise ConflictError("This trip's hotel is already booked.")
    room = await capacity.measure(db, trip.user_id)
    await answer(db, trip.id, None)
    if payload.key is None:
        await _clear_hotel_pick(db, trip.id)
    else:
        name = await _recent_offer_label(db, trip.id, "hotel", payload.key)
        if name is None or await _find_exclusion(db, trip.id, "hotel", payload.key) is not None:
            raise OfferNotFound()
        prefs = (await db.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip.id))).scalars().first()
        if prefs is None:
            prefs = TripHotelPrefs(trip_id=trip.id)
            db.add(prefs)
        if prefs.picked_hotel_key != payload.key:
            await _hotel_pick_changed(db, trip.id)
        prefs.picked_hotel_key = payload.key
        prefs.picked_hotel_name = name[:300]
    await room.check()
    await db.commit()
    await db.refresh(trip)
    logger.info(
        "Saved the trip's hotel pick",
        extra={"event": "trips.hotel_pick.saved", "trip_id": str(trip.id), "picked": payload.key is not None},
    )
    data, _ = await trip_detail_response(db, trip)
    return APIResponse(data=data)


async def clear_alert_marker(db: AsyncSession, trip_id: uuid.UUID) -> None:
    """Re-arm the trip's alert against its new number (the price-drop dedup marker)."""
    rule = (
        await db.execute(select(NotificationRule).where(NotificationRule.trip_id == trip_id))
    ).scalars().first()
    if rule is not None:
        rule.last_notified_price = None
        rule.last_notified_at = None


@router.post(
    "/v1/trips/{trip_id}/purchases",
    status_code=status.HTTP_201_CREATED,
    response_model=APIResponse[Purchase],
)
async def mark_bought(
    trip_id: uuid.UUID,
    payload: PurchaseCreate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Mark the trip's flights or hotel as bought.

    That side stops being tracked: its tracking flag turns off and it leaves
    every price. The purchase is kept as a record; undo it to track the side
    again. The alert is adjusted at read time, and its dedup marker cleared so
    it re-arms against the new number. Alerts already waiting for the digest
    were priced with the bought side, so they are dropped. A hotel's
    ``cancellation`` is saved with it: when the deadline is refused, nothing is
    marked as bought.
    """
    trip = await _owned_trip(db, trip_id, current_user)
    await _refuse_draft(db, trip.id)
    trip_uuid = trip.id  # held as a plain value: a rollback expires `trip`

    if await _find_purchase(db, trip_uuid, payload.kind) is not None:
        raise AlreadyBought()
    track_field = _TRACK_FIELD[payload.kind]
    if not getattr(trip, track_field):
        raise SideNotTracked()

    # Cleared before the row is added, so the rule's query can't autoflush the
    # insert outside the IntegrityError handling below.
    await clear_alert_marker(db, trip_uuid)
    await _drain_pending_alerts(db, trip_uuid, payload.kind)
    setattr(trip, track_field, False)
    row = TripPurchase(
        trip_id=trip_uuid,
        kind=payload.kind,
        price=payload.price,
        purchased_on=payload.purchased_on,
        label=payload.label,
        offer_key=payload.offer_key,
    )
    db.add(row)
    try:
        await db.flush()
        if payload.cancellation is not None:
            await write_cancellation(db, row, payload.cancellation, datetime.now(UTC))
        await db.commit()
    except IntegrityError as exc:
        # A concurrent mark of the same side won the unique constraint.
        await db.rollback()
        raise AlreadyBought() from exc
    except AppError:
        # The deadline was refused: the side stays tracked.
        await db.rollback()
        raise

    await db.refresh(row)
    logger.info(
        "Marked a side of a trip as bought",
        extra={"event": "trips.purchase.created", "trip_id": str(trip_uuid), "kind": payload.kind},
    )
    if payload.cancellation is not None:
        logger.info(
            "Saved a hotel's cancellation deadline",
            extra={
                "event": "reminders.cancellation.saved",
                "trip_id": str(trip_uuid),
                "remind": payload.cancellation.remind,
            },
        )
    return APIResponse(data=Purchase.model_validate(row))


@router.delete(
    "/v1/trips/{trip_id}/purchases/{purchase_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def undo_purchase(
    trip_id: uuid.UUID,
    purchase_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Undo a purchase: the side is tracked again and the original alert applies.

    A price check starts so the side is back in the numbers right away.
    """
    trip = await _owned_trip(db, trip_id, current_user)
    trip_uuid = trip.id
    row = (
        await db.execute(
            select(TripPurchase).where(TripPurchase.id == purchase_id, TripPurchase.trip_id == trip_uuid)
        )
    ).scalars().first()
    if row is None or row.kind not in _TRACK_FIELD:
        raise PurchaseNotFound()

    kind = row.kind
    room = await capacity.measure(db, trip.user_id)
    await db.delete(row)
    setattr(trip, _TRACK_FIELD[kind], True)  # type: ignore[index]
    await clear_alert_marker(db, trip_uuid)
    await room.check()
    await db.commit()
    logger.info(
        "Undid a purchase; the side is tracked again",
        extra={"event": "trips.purchase.deleted", "trip_id": str(trip_uuid), "kind": kind},
    )
    # The latest check left the undone side out, so price it again now rather
    # than show the other side as the total until the next scheduled sweep.
    # Best effort: the undo itself has already happened. Inside the trip's
    # refresh cooldown no check starts (buy, undo, buy, undo would otherwise
    # start one each time); the next scheduled check prices the side.
    if not await accounts.may_start_check(db, current_user.id) or not await _start_cooldown_quietly(trip_uuid):
        logger.info(
            "Skipped the price check after undoing a purchase: the trip is in its refresh cooldown or the plan has no extra checks left",
            extra={"event": "trips.purchase.refresh_skipped", "trip_id": str(trip_uuid), "kind": kind},
        )
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    try:
        await trigger_price_check_workflow(trip_uuid)
    except PriceCheckWorkflowStartFailed:
        logger.warning(
            "Could not start a price check after undoing a purchase",
            extra={"event": "trips.purchase.refresh_start_failed", "trip_id": str(trip_uuid), "kind": kind},
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
