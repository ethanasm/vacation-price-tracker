"""Price a trip, pick its flights and hotel, and only then track it (``journeys_v2`` flag, off)."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import TripStatus
from app.core.errors import (
    ConflictError,
    DraftExpired,
    DraftNotFound,
    NotFoundError,
    PriceCheckWorkflowStartFailed,
    RefreshCooldown,
)
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.db.deps import get_db
from app.db.redis import redis_client
from app.models.notification_rule import NotificationRule
from app.models.trip import Trip
from app.models.trip_draft import TripDraft
from app.models.trip_prefs import TripHotelPrefs
from app.routers.auth import UserResponse, get_current_user
from app.routers.comparisons import _free_name
from app.routers.trips import (
    _leg_specs,
    _refuse_multi_city_when_off,
    _start_check_quietly,
    _start_cooldown_quietly,
    add_trip_rows,
    apply_edit,
)
from app.schemas.base import APIResponse
from app.schemas.trip import LegIn, NotificationPrefs, TripCreate, TripUpdate
from app.schemas.trip_draft import DraftCreate, DraftOut, DraftTrack, DraftTracked, PausedTrip
from app.services import accounts, capacity, guards, trip_drafts
from app.services.hotel_search import hotel_search_key
from app.services.temporal import cancel_workflows, trigger_price_check_workflow, trip_workflow_ids
from app.services.ticket_fares import current_searches

logger = logging.getLogger(__name__)


async def _switched_on(db: AsyncSession = Depends(get_db)) -> None:
    if not await is_feature_enabled(db, FeatureFlags.JOURNEYS_V2):
        raise NotFoundError()


router = APIRouter(prefix="/v1/trip-drafts", tags=["trips"], dependencies=[Depends(_switched_on)])


async def _describe(db: AsyncSession, trip: Trip, draft: TripDraft) -> DraftOut:
    return DraftOut(
        trip_id=trip.id,
        name=draft.name,
        source=draft.source,  # type: ignore[arg-type]
        origin_airport=trip.origin_airport,
        destination_code=trip.destination_code,
        depart_date=trip.depart_date,
        return_date=trip.return_date,
        track_flights=trip.track_flights,
        track_hotels=trip.track_hotels,
        created_at=trip_drafts.aware(draft.created_at),
        expires_at=trip_drafts.aware(draft.expires_at),
        check=await trip_drafts.check_state(db, draft, datetime.now(UTC)),
    )


async def _find(db: AsyncSession, user_id: uuid.UUID, trip_id: uuid.UUID) -> tuple[Trip, TripDraft]:
    """The user's draft.

    Raises:
        DraftNotFound: there is none, or it was tracked or replaced.
        DraftExpired: it is past its end.
    """
    query = select(Trip, TripDraft).join(TripDraft, TripDraft.trip_id == Trip.id)
    row = (await db.execute(query.where(Trip.id == trip_id, Trip.user_id == user_id))).first()
    if row is None:
        raise DraftNotFound()
    if trip_drafts.aware(row[1].expires_at) <= datetime.now(UTC):
        raise DraftExpired()
    return row[0], row[1]


async def _start_check(db: AsyncSession, trip: Trip, draft: TripDraft) -> None:
    """Ask for the draft's prices and commit. Without searches left for it today, it stays ``not_started``."""
    may_start = await accounts.may_start_check(db, trip.user_id)
    draft.searched_at = datetime.now(UTC) if may_start else None
    draft.start_failed = False
    await db.commit()
    if not may_start:
        return
    try:
        # One still running asks for the draft as it was.
        await trigger_price_check_workflow(trip.id, replace=True)
    except PriceCheckWorkflowStartFailed:
        draft.start_failed = True
        await db.commit()


@router.get("", response_model=APIResponse[DraftOut | None])
async def get_draft(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """The trip being reviewed, for a page opened again or on another device."""
    user_id = uuid.UUID(current_user.id)
    draft = (await db.execute(select(TripDraft).where(TripDraft.user_id == user_id))).scalars().first()
    if draft is None or trip_drafts.aware(draft.expires_at) <= datetime.now(UTC):
        return APIResponse(data=None)
    trip = await db.get(Trip, draft.trip_id)
    return APIResponse(data=None if trip is None else await _describe(db, trip, draft))


@router.post("", status_code=status.HTTP_201_CREATED, response_model=APIResponse[DraftOut])
async def create_draft(
    payload: DraftCreate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Save a trip for review and ask for its prices. It replaces the user's earlier draft and tracks nothing."""
    user_id = uuid.UUID(current_user.id)
    now = datetime.now(UTC)
    expires_at = trip_drafts.ends_at(payload.source, now, payload.expires_at)
    if expires_at <= now:
        raise DraftExpired()
    specs = _leg_specs(payload.legs)
    await _refuse_multi_city_when_off(db, specs)
    await accounts.hold_room_for_draft(db, user_id)

    earlier = (await db.execute(select(TripDraft.trip_id).where(TripDraft.user_id == user_id))).scalars().first()
    running = await trip_workflow_ids(db, [earlier]) if earlier is not None else []
    if earlier is not None:
        await _delete(db, earlier)

    named = payload.model_copy(update={"name": trip_drafts.placeholder_name()})
    trip, *_ = await add_trip_rows(db, user_id, named, specs)
    trip.status = TripStatus.PAUSED
    draft = TripDraft(
        trip_id=trip.id,
        user_id=user_id,
        name=payload.name,
        source=payload.source,
        notification=payload.notification_prefs.model_dump(mode="json"),
        created_at=now,
        expires_at=expires_at,
    )
    db.add(draft)
    await _start_check(db, trip, draft)
    await cancel_workflows(running)
    logger.info(
        "Saved a trip for review",
        extra={
            "event": "trip_draft.created", "user_id": str(user_id), "trip_id": str(trip.id), "source": payload.source,
        },
    )  # fmt: skip
    return APIResponse(data=await _describe(db, trip, draft))


async def _delete(db: AsyncSession, trip_id: uuid.UUID) -> None:
    trip = await db.get(Trip, trip_id)
    draft = await db.get(TripDraft, trip_id)
    if draft is not None:
        await db.delete(draft)
        await db.flush()
    if trip is not None:
        await db.delete(trip)
        await db.flush()


async def _question(db: AsyncSession, trip: Trip) -> tuple[object, ...]:
    """What a check of the trip asks, its picks left out. Equal before and after an edit that changed nothing."""
    hotel = (await db.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip.id))).scalars().first()
    flights = (await current_searches(db, [trip.id])).get(trip.id) if trip.track_flights else None
    return flights, hotel_search_key(trip, hotel) if trip.track_hotels else None


def _as_edit(payload: TripCreate) -> TripUpdate:
    """The whole form as an edit. Always with its flights, so that any kind of trip can become any other."""
    legs = payload.legs
    if legs is None:
        legs = [LegIn(origin=payload.origin_airport, destination=payload.destination_code, depart_date=payload.depart_date)]
        if payload.return_date is not None:
            back = LegIn(
                origin=payload.destination_code, destination=payload.origin_airport, depart_date=payload.return_date
            )
            legs.append(back)
    return TripUpdate(
        adults=payload.adults,
        track_flights=payload.track_flights,
        track_hotels=payload.track_hotels,
        flight_prefs=payload.flight_prefs,
        hotel_prefs=payload.hotel_prefs,
        legs=legs,
    )


@router.put("/{trip_id}", response_model=APIResponse[DraftOut])
async def edit_draft(
    trip_id: uuid.UUID,
    payload: TripCreate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Save the form again. What it leaves as it was keeps its picks.

    An unchanged form asks for no prices, unless the last ones are old or never came.
    """
    user_id = uuid.UUID(current_user.id)
    await accounts.hold_room_for_draft(db, user_id)
    trip, draft = await _find(db, user_id, trip_id)
    flights_before, hotel_before = await _question(db, trip)
    edit = await apply_edit(db, trip, _as_edit(payload))
    await db.flush()
    flights_after, hotel_after = await _question(db, trip)

    draft.name = payload.name
    draft.notification = payload.notification_prefs.model_dump(mode="json")
    if draft.source == "vpt":
        draft.expires_at = trip_drafts.ends_at(draft.source, datetime.now(UTC), None)
    if flights_after != flights_before and flights_before is not None:
        await trip_drafts.drop_prices(db, trip.id)
    changed = edit.needs_recheck or (flights_before, hotel_before) != (flights_after, hotel_after)
    if changed or not await _is_priced(db, draft):
        await _start_check(db, trip, draft)
    else:
        await db.commit()
    return APIResponse(data=await _describe(db, trip, draft))


async def _is_priced(db: AsyncSession, draft: TripDraft) -> bool:
    """Whether the draft as it is now has new enough prices, or is getting them."""
    now = datetime.now(UTC)
    if await trip_drafts.check_state(db, draft, now) == "running":
        return True
    priced = await trip_drafts.answered_at(db, draft)
    return priced is not None and now - priced < trip_drafts.FRESH


@router.post("/{trip_id}/check", response_model=APIResponse[DraftOut])
async def check_again(
    trip_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Ask for the draft's prices again after a check that failed or found none."""
    user_id = uuid.UUID(current_user.id)
    await accounts.hold_owner(db, user_id)
    trip, draft = await _find(db, user_id, trip_id)
    state = await trip_drafts.check_state(db, draft, datetime.now(UTC))
    if state != "running":
        await guards.require_manual_refresh(db, await accounts.billing_subject(db, user_id, current_user.email))
        # One that ended found what there was to find, so the next has to wait like any trip's.
        wait = await guards.claim_trip_cooldown(redis_client, trip_id) if state == "done" else None
        if wait is not None:
            raise RefreshCooldown(wait)
        await _start_check(db, trip, draft)
    return APIResponse(data=await _describe(db, trip, draft))


@router.delete("/{trip_id}", status_code=status.HTTP_204_NO_CONTENT)
async def discard_draft(
    trip_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Forget the draft. Saved trips stay as they are."""
    user_id = uuid.UUID(current_user.id)
    # Once another device has tracked it, there is no draft to forget.
    await accounts.hold_owner(db, user_id)
    owned = select(TripDraft.trip_id).where(TripDraft.trip_id == trip_id, TripDraft.user_id == user_id)
    if (await db.execute(owned)).first() is None:
        raise DraftNotFound()
    running = await trip_workflow_ids(db, [trip_id])
    await _delete(db, trip_id)
    await db.commit()
    await cancel_workflows(running)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{trip_id}/track", response_model=APIResponse[DraftTracked])
async def track_draft(
    trip_id: uuid.UUID,
    payload: DraftTrack,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Track the draft as a trip, pausing another one in the same step when asked. Asking twice makes one trip.

    The draft is checked first and everything is saved at once, so a refusal (it expired, or there is still no
    room) leaves the other trip tracked.
    """
    user_id = uuid.UUID(current_user.id)
    await accounts.hold_owner(db, user_id)
    trip = await _owned(db, user_id, trip_id)
    if trip is None:
        raise DraftNotFound()
    other = await _owned(db, user_id, payload.pause_trip_id) if payload.pause_trip_id else None
    if await db.get(TripDraft, trip_id) is None:
        if trip.status not in accounts.CHECKED:
            raise DraftNotFound()
        return APIResponse(data=_tracked(trip, other, created=False))
    _, draft = await _find(db, user_id, trip_id)

    priced = await _is_priced(db, draft)
    room = await capacity.measure(db, user_id)
    if other is not None and other.id != trip.id and other.status in accounts.CHECKED:
        other.status = TripStatus.PAUSED
        await db.flush()
    await accounts.hold_room_for_trip(db, user_id, new=True)
    trip.name = await _free_name(db, user_id, draft.name)
    trip.status = TripStatus.ACTIVE
    alert = NotificationPrefs.model_validate(draft.notification)
    db.add(NotificationRule(trip_id=trip.id, **alert.model_dump()))
    source = draft.source
    await db.delete(draft)
    try:
        await room.check()
        await db.commit()
    except IntegrityError as exc:
        # Another trip took the name meanwhile.
        await db.rollback()
        raise ConflictError("The trip could not be saved. Try again.") from exc

    if not priced and await accounts.may_start_check(db, trip.user_id):
        await _start_check_quietly(trip.id)
        await _start_cooldown_quietly(trip.id)
    logger.info(
        "Tracked a reviewed trip",
        extra={
            "event": "trip_draft.tracked", "user_id": str(user_id), "trip_id": str(trip.id), "source": source,
            "replaced": other is not None,
        },
    )  # fmt: skip
    return APIResponse(data=_tracked(trip, other, created=True))


async def _owned(db: AsyncSession, user_id: uuid.UUID, trip_id: uuid.UUID) -> Trip | None:
    return (await db.execute(select(Trip).where(Trip.id == trip_id, Trip.user_id == user_id))).scalars().first()


def _tracked(trip: Trip, other: Trip | None, *, created: bool) -> DraftTracked:
    paused = PausedTrip(id=other.id, name=other.name) if other is not None and other.status == TripStatus.PAUSED else None
    return DraftTracked(trip_id=trip.id, name=trip.name, created=created, paused=paused)
