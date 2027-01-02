"""Notification activities: threshold detection + daily digest delivery.

Detection (``evaluate_notifications_activity``) runs after each price snapshot is
saved. It is **retriable and idempotent** (keyed on ``snapshot_id`` via a unique
constraint), so it does not need to share the snapshot's transaction.

Delivery (``get_pending_digest_user_ids`` + ``send_user_digest_activity``) drains
the outbox once per day, sending one Resend email per user. It is chained onto the
end of the scheduled refresh so every snapshot is written before it runs.
"""

import asyncio
import hashlib
import logging
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from app.clients.email import EmailError, ResendClient
from app.core.config import settings
from app.core.constants import NotificationStatus, ThresholdType
from app.core.feature_flags import FeatureFlags, is_feature_enabled
from app.core.review_access import is_review_email
from app.core.security import make_unsubscribe_token
from app.db.session import AsyncSessionLocal
from app.models.device_token import DeviceToken
from app.models.notification_outbox import NotificationOutbox
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.user import User
from app.services.email_render import DigestTrip, render_daily_digest
from app.services.excluded_offers import Exclusions, load_trip_exclusions
from app.services.insights import hotel_source, priced_nights, recorded_hotel_search, recorded_stay
from app.services.purchases import effective_alert
from app.services.snapshot_prices import snapshot_prices
from app.services.ticket_fares import current_fares, repriced_since, same_search
from app.services.trip_legs import flight_basis_key, load_live
from sqlalchemy import and_, delete, or_, update
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select
from temporalio import activity
from temporalio.exceptions import ApplicationError

from worker.clients.expo_push import ExpoPushClient, ExpoPushError, ExpoPushMessage, ExpoPushUnanswered

logger = logging.getLogger(__name__)

_THRESHOLD_LABELS = {
    ThresholdType.TRIP_TOTAL: "Trip total",
    ThresholdType.FLIGHT_TOTAL: "Flight",
    ThresholdType.HOTEL_TOTAL: "Hotel",
}


def _price_for(snapshot: PriceSnapshot, threshold_type: ThresholdType, exclusions: Exclusions) -> Decimal | None:
    # Read through snapshot_prices, not the stored columns: older snapshots can
    # hold a hotel priced at one night, and comparing against that would hide
    # real drops (app/services/snapshot_prices.py). Offers the user removed from
    # tracking are left out, so a cheapest fare they dismissed cannot trigger
    # or mask an alert.
    flight, hotel, total = snapshot_prices(snapshot, exclusions)
    if threshold_type == ThresholdType.FLIGHT_TOTAL:
        return flight
    if threshold_type == ThresholdType.HOTEL_TOTAL:
        return hotel
    return total


def _is_partial_total(snapshot: PriceSnapshot, trip: Trip, exclusions: Exclusions) -> bool:
    """True when the trip tracks both sides but only one of them has a price.

    The worker stores the priced side alone as the total (e.g. every hotel
    detail call failed), which is not a trip total: compared with a full one it
    reads as a drop the size of the missing side. Snapshots with neither side
    broken out (only a total) are not judged partial.
    """
    if not (trip.track_flights and trip.track_hotels):
        return False
    flight, hotel, _ = snapshot_prices(snapshot, exclusions)
    return (flight is None) != (hotel is None)


def _is_partial_trip_total(
    snapshot: PriceSnapshot, trip: Trip, threshold_type: ThresholdType, exclusions: Exclusions
) -> bool:
    """A trip-total rule never judges a total that is missing a tracked side."""
    if threshold_type != ThresholdType.TRIP_TOTAL or not _is_partial_total(snapshot, trip, exclusions):
        return False
    logger.info(
        "Skipping notification on a partial trip total",
        extra={"event": "notifications.evaluate.partial_total", "trip_id": str(snapshot.trip_id)},
    )
    return True


def _comparable_previous_price(
    snapshot: PriceSnapshot,
    previous: PriceSnapshot | None,
    threshold_type: ThresholdType,
    exclusions: Exclusions,
    same_flights: Decimal | None = None,
) -> Decimal | None:
    """The previous price, but only when it answers the same question.

    Sources list different sellers' prices, so a difference across a change of
    source (checks from before SearchApi) measures the source, not the market,
    and a ``notify_without_threshold`` rule would read it as a drop.

    Returning ``None`` suppresses the comparison rather than reaching back for
    the last same-provider snapshot. A missed alert is recovered on the next
    refresh; a false "huge drop" email teaches the user to ignore the alerts
    that matter. Only a *known* mismatch suppresses — rows predating the
    ``provider`` column would otherwise silence everything.
    """
    if previous is None:
        return None

    # The same rule for the flights asked about: a changed pick, a regroup or an
    # edited leg prices other flights. None equals None (both pre-tickets). A
    # check made for other picks may still have found these flights' fare
    # (``same_flights``), and is then read at that fare.
    other_flights = (
        threshold_type != ThresholdType.HOTEL_TOTAL and previous.flight_basis_key != snapshot.flight_basis_key
    )
    if other_flights and same_flights is None:
        logger.info(
            "Skipping drop comparison across a flight basis change",
            extra={"event": "notifications.evaluate.basis_changed", "trip_id": str(snapshot.trip_id)},
        )
        return None

    changed = previous.provider is not None and snapshot.provider is not None and previous.provider != snapshot.provider
    if changed:
        logger.info(
            "Skipping drop comparison across a provider change",
            extra={
                "event": "notifications.evaluate.provider_changed",
                "trip_id": str(snapshot.trip_id),
                "previous_provider": previous.provider,
                "provider": snapshot.provider,
            },
        )
        return None

    if other_flights and same_flights is not None:
        return _price_at_fare(previous, threshold_type, exclusions, same_flights)
    return _price_for(previous, threshold_type, exclusions)


def _needs_picked_hotel(threshold_type: ThresholdType, exclusions: Exclusions) -> bool:
    """Whether the price is one picked hotel's, alone or in a total."""
    return (
        threshold_type != ThresholdType.FLIGHT_TOTAL
        and exclusions.picked_hotel is not None
        and exclusions.bought_kind("hotel") is None
    )


def _price_at_fare(
    previous: PriceSnapshot, threshold_type: ThresholdType, exclusions: Exclusions, fare: Decimal
) -> Decimal | None:
    """The previous check's price with its flights at ``fare``; none for flights since bought.

    None too for a total without the picked hotel.
    """
    _, hotel, _ = snapshot_prices(previous, exclusions)
    flight = None if exclusions.bought_kind("flight") is not None else fare
    if threshold_type == ThresholdType.FLIGHT_TOTAL:
        return flight
    if hotel is None:
        return None if _needs_picked_hotel(threshold_type, exclusions) else flight
    return hotel if flight is None else flight + hotel


def _stay_changed(snapshot: PriceSnapshot, previous: PriceSnapshot, trip: Trip) -> bool:
    """Whether the two checks asked for different hotels: other nights, or another city, room or filter.

    A check without hotels: no. One from before the question was saved is judged by its nights.
    """
    asked, before = recorded_hotel_search(snapshot.raw_data), recorded_hotel_search(previous.raw_data)
    if asked is not None and before is not None:
        return asked != before
    if priced_nights(previous.raw_data, trip)[0] is None:
        return False  # Its hotels failed or were off, so it says nothing about another stay.
    stay = recorded_stay(snapshot.raw_data)
    return stay[0] is not None and stay != priced_nights(previous.raw_data, trip)


def _hotel_source_changed(snapshot: PriceSnapshot, previous: PriceSnapshot) -> bool:
    """Whether the two checks priced hotels from different sources (a check without a hotel price: no).

    A picked hotel's own page is another source than the city list, which can price it differently on the same day.
    """

    def source(check: PriceSnapshot) -> tuple[str | None, object]:
        return hotel_source(check.raw_data), ((check.raw_data or {}).get("hotels") or {}).get("picked")

    return (
        snapshot.hotel_price is not None and previous.hotel_price is not None and source(snapshot) != source(previous)
    )


# How many checks back to look for one that lists the picked hotel.
_PICK_LOOKBACK = 14


async def _last_check(
    session, snapshot: PriceSnapshot, threshold_type: ThresholdType, exclusions: Exclusions
) -> PriceSnapshot | None:
    """The check before this one. With a hotel picked, the last that lists it, so a drop spanning a gap counts."""
    needs_pick = _needs_picked_hotel(threshold_type, exclusions)
    earlier = (
        (
            await session.execute(
                select(PriceSnapshot)
                .where(PriceSnapshot.trip_id == snapshot.trip_id, PriceSnapshot.created_at < snapshot.created_at)
                .order_by(PriceSnapshot.created_at.desc())
                .limit(_PICK_LOOKBACK if needs_pick else 1)
            )
        )
        .scalars()
        .all()
    )
    if needs_pick:
        return next((check for check in earlier if snapshot_prices(check, exclusions)[1] is not None), None)
    return earlier[0] if earlier else None


async def _comparable_check(
    session,
    snapshot: PriceSnapshot,
    rule: NotificationRule,
    threshold_type: ThresholdType,
    trip: Trip,
    exclusions: Exclusions,
) -> PriceSnapshot | None:
    """The check before this one, unless it answers another question.

    That is a hotel priced for other nights or by another source, or a fare for other travelers,
    another cabin, stops or airlines. Each only matters to a rule that counts it.
    After a change of nights the last alert was about other nights too, so its
    marker is cleared and the new price can alert.
    """
    previous = await _last_check(session, snapshot, threshold_type, exclusions)
    if previous is None:
        return None
    if threshold_type != ThresholdType.FLIGHT_TOTAL and _stay_changed(snapshot, previous, trip):
        logger.info(
            "Skipping drop comparison across a hotel stay change",
            extra={"event": "notifications.evaluate.stay_changed", "trip_id": str(snapshot.trip_id)},
        )
        rule.last_notified_price = None
        rule.last_notified_at = None
        session.add(rule)
        await session.commit()
        return None
    if threshold_type != ThresholdType.FLIGHT_TOTAL and _hotel_source_changed(snapshot, previous):
        return None  # ``_restate_last_alert`` carries the alert over.
    if threshold_type == ThresholdType.HOTEL_TOTAL:
        return previous
    return previous if await same_search(session, previous.id, snapshot.id) else None


async def _fare_for_same_flights(
    session, snapshot: PriceSnapshot, previous: PriceSnapshot | None
) -> Decimal | None:
    """What ``previous``, made for other picks, found for the flights ``snapshot`` priced."""
    if previous is None or previous.flight_basis_key == snapshot.flight_basis_key:
        return None
    shape = (await load_live(session, [snapshot.trip_id])).get(snapshot.trip_id)
    if shape is None or flight_basis_key(shape) != snapshot.flight_basis_key:
        return None  # The picks changed again since this check.
    checks = await current_fares(session, shape)
    return None if snapshot.id in checks.other_search else checks.found.get(previous.id)


async def _restate_last_alert(
    session, snapshot: PriceSnapshot, rule: NotificationRule, threshold_type: ThresholdType, price: Decimal
) -> None:
    """Restate the last alert at today's price when tickets or hotels were priced another way then.

    The alert may have named two tickets' lower total, or a fare without a seat.
    Left alone, no price would alert until it beat that; cleared, today's would alert again
    although nothing moved. The check the alert was about decides, not the last
    one, so a check without a price in between changes nothing.
    """
    if rule.last_notified_price is None:
        return
    query = select(PriceSnapshot).where(
        PriceSnapshot.trip_id == snapshot.trip_id, PriceSnapshot.created_at < snapshot.created_at
    )
    if rule.last_notified_at is not None:
        query = query.where(PriceSnapshot.created_at <= rule.last_notified_at)
    alerted = (await session.execute(query.order_by(PriceSnapshot.created_at.desc()).limit(1))).scalar_one_or_none()
    if alerted is None:
        return
    hotels_repriced = threshold_type != ThresholdType.FLIGHT_TOTAL and _hotel_source_changed(snapshot, alerted)
    if not hotels_repriced and (
        threshold_type == ThresholdType.HOTEL_TOTAL or not await repriced_since(session, alerted.id, snapshot.id)
    ):
        return
    rule.last_notified_price = max(price, rule.last_notified_price)
    rule.last_notified_at = snapshot.created_at
    session.add(rule)
    await session.commit()


async def _crossed_threshold(session, rule: NotificationRule, price: Decimal, threshold_value: Decimal) -> bool:
    """Threshold mode: at or under the threshold, deduped against the last alert.

    Re-arm first: once the price climbs back above the threshold, clear the
    dedup marker so a later drop alerts again. ``threshold_value`` is the one in
    force, which for a converted alert is the budget minus what was paid.
    """
    if rule.last_notified_price is not None and price > threshold_value:
        rule.last_notified_price = None
        rule.last_notified_at = None
        session.add(rule)
        await session.commit()
        return False
    # Alert at/below the threshold, deduped so we only re-alert when the
    # price drops further than the last alert.
    return price <= threshold_value and (rule.last_notified_price is None or price < rule.last_notified_price)


async def _outbox_status(session, user_id: uuid.UUID) -> NotificationStatus | None:
    """The status a new alert's outbox row starts in, or None when nothing can deliver it.

    With email on it waits for the daily digest. With push alone it is born sent:
    left pending, it would go out as a stale email the day email is turned on.
    A user push can't reach gets no row at all, because a row marks the rule and
    so would use up an alert nobody received.
    """
    if await is_feature_enabled(session, FeatureFlags.EMAIL_NOTIFICATIONS):
        return NotificationStatus.PENDING
    if not await is_feature_enabled(session, FeatureFlags.PUSH_NOTIFICATIONS):
        return None
    user = await session.get(User, user_id)
    if user is None or not user.push_notifications_enabled:
        return None
    device = (await session.execute(select(DeviceToken.id).where(DeviceToken.user_id == user_id).limit(1))).first()
    return NotificationStatus.SENT if device is not None else None


@activity.defn
async def evaluate_notifications_activity(snapshot_id: str) -> bool:
    """Evaluate a trip's notification rule against a new snapshot.

    Enqueues a ``notification_outbox`` row when the trip has crossed its
    threshold (or dropped, for ``notify_without_threshold`` rules). Returns True
    when a row was enqueued. Idempotent on ``snapshot_id``.
    """
    snapshot_uuid = uuid.UUID(snapshot_id)
    async with AsyncSessionLocal() as session:
        snapshot = await session.get(PriceSnapshot, snapshot_uuid)
        if snapshot is None:
            logger.warning(
                "evaluate_notifications: snapshot %s not found",
                snapshot_id,
                extra={"event": "notifications.evaluate.snapshot_missing"},
            )
            return False

        rule = (
            await session.execute(select(NotificationRule).where(NotificationRule.trip_id == snapshot.trip_id))
        ).scalar_one_or_none()
        if rule is None or not rule.email_enabled:
            return False

        # Idempotency: never enqueue twice for the same snapshot.
        existing = (
            await session.execute(select(NotificationOutbox.id).where(NotificationOutbox.snapshot_id == snapshot_uuid))
        ).first()
        if existing is not None:
            return False

        trip = await session.get(Trip, snapshot.trip_id)
        if trip is None:  # pragma: no cover - FK guarantees the trip exists
            return False

        status = await _outbox_status(session, trip.user_id)
        if status is None:
            logger.info(
                "Alert not judged: email and push are off, or push has no device",
                extra={"event": "notifications.evaluate.no_channel", "trip_id": str(snapshot.trip_id)},
            )
            return False

        # The alert in force is judged against what's left to buy: a trip-total
        # budget becomes a budget for the remaining side, and an alert on a
        # bought side (or on a trip with nothing left) is off.
        exclusions = await load_trip_exclusions(session, snapshot.trip_id)
        effective = effective_alert(rule, trip, exclusions.bought)
        if effective is None or effective.threshold_type is None or effective.threshold_value is None:
            logger.info(
                "Alert is off for a trip with sides bought",
                extra={"event": "notifications.evaluate.alert_off", "trip_id": str(snapshot.trip_id)},
            )
            return False
        threshold_type = effective.threshold_type
        threshold_value = effective.threshold_value

        price = _price_for(snapshot, threshold_type, exclusions)
        if price is None or _is_partial_trip_total(snapshot, trip, threshold_type, exclusions):
            return False

        previous = await _comparable_check(session, snapshot, rule, threshold_type, trip, exclusions)
        # The previous snapshot is read with today's purchases too, so buying
        # a side never reads as a drop in what's left.
        same_flights = await _fare_for_same_flights(session, snapshot, previous)
        previous_price = _comparable_previous_price(snapshot, previous, threshold_type, exclusions, same_flights)

        await _restate_last_alert(session, snapshot, rule, threshold_type, price)
        if effective.notify_without_threshold:
            # "Notify on any drop" — alert whenever the price falls vs the
            # previous snapshot, independent of the threshold. The daily digest
            # bounds this to at most one alert per trip per scheduled run.
            should_notify = previous_price is not None and price < previous_price
        else:
            should_notify = await _crossed_threshold(session, rule, price, threshold_value)

        if not should_notify:
            logger.info(
                "Price has not set off the alert",
                extra={
                    "event": "notifications.evaluate.not_reached",
                    "trip_id": str(trip.id),
                    "price": str(price),
                    "threshold_type": threshold_type.value,
                    "threshold_value": None if effective.notify_without_threshold else str(threshold_value),
                },
            )
            return False

        # A total says what moved, unless the check before is not comparable
        # (another provider or cabin). After a purchase the note is why the side
        # left is watched.
        note = effective.reason or _what_moved(
            snapshot, previous if previous_price is not None else None, threshold_type, exclusions, same_flights
        )
        session.add(
            NotificationOutbox(
                user_id=trip.user_id,
                trip_id=trip.id,
                snapshot_id=snapshot.id,
                threshold_type=threshold_type,
                old_price=previous_price,
                new_price=price,
                # An any-drop alert has no target, whatever price the rule still stores.
                threshold_value=None if effective.notify_without_threshold else threshold_value,
                threshold_note=note,
                status=status,
                sent_at=datetime.now(UTC) if status == NotificationStatus.SENT else None,
            )
        )
        rule.last_notified_price = price
        rule.last_notified_at = datetime.now(UTC)
        session.add(rule)
        await session.commit()
        logger.info(
            "Enqueued price-drop notification for trip_id=%s new_price=%s",
            trip.id,
            price,
            extra={
                "event": "notifications.price_drop.enqueued",
                "trip_id": str(trip.id),
                "user_id": str(trip.user_id),
                "new_price": str(price),
                "old_price": str(previous_price) if previous_price is not None else None,
                "threshold_type": threshold_type.value,
                "adjusted": effective.reason is not None,
            },
        )
        return True


def _side_move(name: str, now: Decimal, before: Decimal) -> str:
    # Whole dollars, as the prices beside it.
    change = round(now - before)
    if change == 0:
        return f"{name} unchanged"
    return f"{name} {'down' if change < 0 else 'up'} {_whole(Decimal(abs(change)))}"


def _what_moved(
    snapshot: PriceSnapshot,
    previous: PriceSnapshot | None,
    threshold_type: ThresholdType,
    exclusions: Exclusions,
    same_flights: Decimal | None,
) -> str | None:
    """``Flights down $240, hotel unchanged.``: what moved a trip total since the check before.

    None for an alert on one side, when either check lacks a side, or when
    nothing moved (the alert price was changed, not the market).
    """
    if previous is None or threshold_type != ThresholdType.TRIP_TOTAL:
        return None
    flight, hotel, _ = snapshot_prices(snapshot, exclusions)
    flight_before, hotel_before, _ = snapshot_prices(previous, exclusions)
    flight_before = same_flights if same_flights is not None else flight_before
    if flight is None or hotel is None or flight_before is None or hotel_before is None:
        return None
    if round(flight - flight_before) == 0 and round(hotel - hotel_before) == 0:
        return None
    hotel_name = "hotel" if exclusions.picked_hotel is not None else "cheapest hotel"
    return f"{_side_move('Flights', flight, flight_before)}, {_side_move(hotel_name, hotel, hotel_before)}."


async def _load_push_context(session, snapshot_uuid: uuid.UUID):
    """Return (outbox_row, trip, device_tokens) for a snapshot, or (None, None, []).

    Push fires for exactly the snapshots that ``evaluate_notifications_activity``
    enqueued an outbox row for — so this is a pure read of the decision that
    activity already committed, keeping push idempotent on snapshot_id without
    advancing any dedup state.
    """
    outbox = (
        await session.execute(select(NotificationOutbox).where(NotificationOutbox.snapshot_id == snapshot_uuid))
    ).scalar_one_or_none()
    if outbox is None:
        return None, None, []
    # Respect the user's per-user push opt-out (parallels the email digest's
    # email_notifications_enabled gate). Missing user or opted-out → no push.
    user = await session.get(User, outbox.user_id)
    if user is None or not user.push_notifications_enabled:
        return None, None, []
    trip = await session.get(Trip, outbox.trip_id)
    devices = (await session.execute(select(DeviceToken).where(DeviceToken.user_id == outbox.user_id))).scalars().all()
    return outbox, trip, list(devices)


_PUSH_SIDES = {ThresholdType.FLIGHT_TOTAL: "Flights", ThresholdType.HOTEL_TOTAL: "Hotels"}


def _format_push(
    trip_name: str,
    new_price: Decimal,
    threshold_type: ThresholdType,
    threshold_value: Decimal | None = None,
    note: str | None = None,
) -> tuple[str, str]:
    """Build the push title + body. Mirrors the digest's 'price dropped' framing.

    An alert on one side names it, so a hotel price isn't read as the trip's.
    ``threshold_value`` is the price the user set, and ``note`` what moved. Prices are
    whole dollars, except one less than a dollar below the alert: rounded, it could read as above it.
    """
    title = "Price drop"
    price, against = _whole(new_price), ""
    if threshold_value is not None and new_price <= threshold_value:
        gap = threshold_value - new_price
        if gap < 1:
            price = _exact(new_price)
        below = f"{_whole(gap)} below" if gap >= 1 else "below"
        against = f", {below if gap else 'at'} your {_exact(threshold_value)} alert"
    side = _PUSH_SIDES.get(threshold_type)
    if side is None:
        body = f"{trip_name} is now {price}"
    else:
        body = f"{side} for {trip_name} are now {price}"
    return title, f"{body}{against}. {note or 'Tap to see the latest prices.'}"


def _whole(value: Decimal) -> str:
    return f"${value:,.0f}"


def _exact(value: Decimal) -> str:
    """The price with its cents when it has any."""
    return f"${value:,.2f}".removesuffix(".00")


# Must match PRICE_DROP_CHANNEL_ID / PRICE_DROP_CATEGORY_ID in
# apps/mobile/lib/notifications.ts, which creates both on the device.
_ANDROID_CHANNEL_ID = "price-drops"
_ANDROID_CATEGORY_ID = "price-drop"
#: The most each database step around a push may take, in seconds.
_PUSH_CLAIM_TAKES = 3.0
_PUSH_CLOSE_TAKES = 5.0
#: Longer than claiming, sending (``DEFAULT_TIMEOUT_SECONDS`` of ``ExpoPushClient``) and saving the result take
#: together, so a claim this old was cut off. Shorter than ``PUSH_ACTIVITY_SECONDS``, when the next attempt may start.
_PUSH_ATTEMPT_TAKES = timedelta(seconds=25)
PUSH_ACTIVITY_SECONDS = 30
PUSH_ATTEMPTS = 5


def _push_message(device: DeviceToken, title: str, body: str, trip_id: uuid.UUID) -> ExpoPushMessage:
    """One device's message. ``data.trip_id`` is what a tap opens in the app."""
    message: ExpoPushMessage = {
        "to": device.expo_push_token,
        "title": title,
        "body": body,
        "data": {"trip_id": str(trip_id)},
        "sound": "default",
        "priority": "high",
    }
    if device.platform == "android":
        message["channelId"] = _ANDROID_CHANNEL_ID
        message["categoryId"] = _ANDROID_CATEGORY_ID
    return message


def _ticket_errors(tickets: list[dict]) -> list[str]:
    """Expo's error code for every rejected message."""
    return [
        (ticket.get("details") or {}).get("error") or "unknown"
        for ticket in tickets
        if isinstance(ticket, dict) and ticket.get("status") == "error"
    ]


def _dead_tokens_from_tickets(messages: list[ExpoPushMessage], tickets: list[dict]) -> list[str]:
    """Return the push tokens Expo reported as ``DeviceNotRegistered``.

    Expo returns one ticket per message, in order. A ticket with
    ``status == "error"`` and ``details.error == "DeviceNotRegistered"`` means the
    token is permanently dead (app uninstalled / token rotated) and should be
    pruned so it never gets pushed to again.
    """
    dead: list[str] = []
    for message, ticket in zip(messages, tickets, strict=False):
        if not isinstance(ticket, dict) or ticket.get("status") != "error":
            continue
        details = ticket.get("details") or {}
        if details.get("error") == "DeviceNotRegistered":
            dead.append(message["to"])
    return dead


async def _prune_dead_tokens(dead_tokens: list[str]) -> None:
    """Delete device-token rows Expo reported as unregistered."""
    if not dead_tokens:
        return
    try:
        async with AsyncSessionLocal() as session:
            await session.execute(delete(DeviceToken).where(DeviceToken.expo_push_token.in_(dead_tokens)))
            await session.commit()
    except SQLAlchemyError as exc:
        # The pushes are already out: failing here would make Temporal retry the
        # activity and send them again. The next send prunes instead.
        logger.error(
            "Pruning device tokens failed",
            exc_info=exc,
            extra={"event": "notifications.push.prune_failed", "count": len(dead_tokens)},
        )
        return
    logger.info(
        "Pruned unregistered device tokens",
        extra={"event": "notifications.push.pruned", "count": len(dead_tokens)},
    )


def _push_owner() -> str:
    """Names this activity, the same on each of its retries."""
    if not activity.in_activity():
        return str(uuid.uuid4())
    info = activity.info()
    return f"{info.workflow_run_id}:{info.activity_id}"


async def _claim_push(snapshot_id: uuid.UUID, owner: str) -> bool:
    """Whether this activity sends the alert's push. True for one check, and for its retry when it was cut off.

    Kept in the alert's own row, so it holds without Redis. A database that is down raises, and Temporal retries.
    """
    now = datetime.now(UTC)
    cut_off = and_(
        NotificationOutbox.push_claimed_by == owner, NotificationOutbox.push_claimed_at < now - _PUSH_ATTEMPT_TAKES
    )
    async with asyncio.timeout(_PUSH_CLAIM_TAKES), AsyncSessionLocal() as session:
        claimed = await session.execute(
            update(NotificationOutbox)
            .where(
                NotificationOutbox.snapshot_id == snapshot_id,
                NotificationOutbox.push_sent_at.is_(None),
                or_(NotificationOutbox.push_claimed_by.is_(None), cut_off),
            )
            .values(push_claimed_by=owner, push_claimed_at=now)
        )
        await session.commit()
        if claimed.rowcount:
            return True
        row = (
            await session.execute(select(NotificationOutbox).where(NotificationOutbox.snapshot_id == snapshot_id))
        ).scalar_one_or_none()
    if row is not None and row.push_sent_at is None and row.push_claimed_by == owner:
        # An earlier attempt of this activity may still be sending.
        raise ApplicationError("The push may still be going out", next_retry_delay=_PUSH_ATTEMPT_TAKES)
    return False


async def _close_push(snapshot_id: uuid.UUID, owner: str, *, sent: bool) -> None:
    """Mark the push sent for good, or let another check send it. Never raises: by then a retry would repeat it."""
    values = {"push_sent_at": datetime.now(UTC)} if sent else {"push_claimed_by": None, "push_claimed_at": None}
    try:
        async with asyncio.timeout(_PUSH_CLOSE_TAKES), AsyncSessionLocal() as session:
            await session.execute(
                update(NotificationOutbox)
                .where(NotificationOutbox.snapshot_id == snapshot_id, NotificationOutbox.push_claimed_by == owner)
                .values(**values)
            )
            await session.commit()
    except (SQLAlchemyError, OSError) as exc:  # OSError: no connection, or too slow (``TimeoutError``).
        # The claim stands, so no other check sends it either.
        logger.error(
            "Could not record what became of a push",
            exc_info=exc,
            extra={"event": "notifications.push.close_failed", "snapshot_id": str(snapshot_id), "sent": sent},
        )


@activity.defn
async def send_push_notification_activity(snapshot_id: str) -> int:
    """Send an Expo push to each of the user's devices when a price-drop outbox
    row exists for this snapshot. Returns the number of messages Expo accepted.

    Sent once per ``snapshot_id``: two checks within a minute share a snapshot, and
    each of them runs this. Only an attempt cut off while it was sending (a stopped
    worker) is repeated, and that one may have gone out already: Expo takes no key to
    tell. A send that surely failed is tried again; after the last attempt it is logged
    and this returns 0, so it never fails the price check.
    """
    snapshot_uuid = uuid.UUID(snapshot_id)
    async with AsyncSessionLocal() as session:
        if not await is_feature_enabled(session, FeatureFlags.PUSH_NOTIFICATIONS):
            return 0

        outbox, trip, devices = await _load_push_context(session, snapshot_uuid)
        if outbox is None or trip is None or not devices:
            return 0

        title, body = _format_push(
            trip.name, outbox.new_price, outbox.threshold_type, outbox.threshold_value, outbox.threshold_note
        )
        messages = [_push_message(device, title, body, trip.id) for device in devices]

    owner = _push_owner()
    if not await _claim_push(snapshot_uuid, owner):
        return 0

    # Network send is outside the DB session (no row writes needed for the send).
    try:
        tickets = await ExpoPushClient().send(messages)
    except ExpoPushError as exc:
        unanswered = isinstance(exc, ExpoPushUnanswered)
        logger.error(
            "Expo push send failed",
            exc_info=exc,
            extra={
                "event": "notifications.push.send_failed",
                "trip_id": str(trip.id),
                "user_id": str(outbox.user_id),
                "device_count": len(messages),
                "unanswered": unanswered,
            },
        )
        # One that may have gone out isn't sent again. Whoever has email alerts on still hears of it that way.
        await _close_push(snapshot_uuid, owner, sent=unanswered)
        if not unanswered and activity.in_activity() and activity.info().attempt < PUSH_ATTEMPTS:
            raise ApplicationError("The push did not go out") from exc
        return 0
    await _close_push(snapshot_uuid, owner, sent=True)

    # Prune tokens Expo reports as unregistered so dead devices don't linger.
    await _prune_dead_tokens(_dead_tokens_from_tickets(messages, tickets))

    rejected = _ticket_errors(tickets)
    # A dead token is routine and already pruned; anything else needs a person.
    errors = [code for code in rejected if code != "DeviceNotRegistered"]
    if errors:
        logger.error(
            "Expo rejected push messages",
            extra={
                "event": "notifications.push.rejected",
                "trip_id": str(trip.id),
                "user_id": str(outbox.user_id),
                "count": len(errors),
                "error_codes": sorted(set(errors)),
            },
        )

    accepted = len(messages) - len(rejected)
    if not accepted:
        return 0
    logger.info(
        "Sent push notifications",
        extra={
            "event": "notifications.push.sent",
            "trip_id": str(trip.id),
            "user_id": str(outbox.user_id),
            "device_count": accepted,
        },
    )
    return accepted


@activity.defn
async def get_pending_digest_user_ids() -> list[str]:
    """Distinct user ids that have at least one pending notification."""
    async with AsyncSessionLocal() as session:
        if not await is_feature_enabled(session, FeatureFlags.EMAIL_NOTIFICATIONS):
            return []
        result = await session.execute(
            select(NotificationOutbox.user_id).where(NotificationOutbox.status == NotificationStatus.PENDING).distinct()
        )
        return [str(user_id) for user_id in result.scalars().all()]


def _digest_idempotency_key(user_id: str) -> str:
    today = datetime.now(UTC).date().isoformat()
    return hashlib.sha256(f"{user_id}:{today}".encode()).hexdigest()


@activity.defn
async def send_user_digest_activity(user_id: str) -> dict:
    """Render and send one daily digest for a user; mark their rows sent.

    Returns ``{"sent": bool, "count": int}``. Per-user email failures are caught
    and recorded (rows stay ``pending`` for the next run) so one bad send never
    fails the batch.
    """
    user_uuid = uuid.UUID(user_id)
    async with AsyncSessionLocal() as session:
        if not await is_feature_enabled(session, FeatureFlags.EMAIL_NOTIFICATIONS):
            return {"sent": False, "count": 0}

        rows = (
            (
                await session.execute(
                    select(NotificationOutbox)
                    .where(
                        NotificationOutbox.user_id == user_uuid,
                        NotificationOutbox.status == NotificationStatus.PENDING,
                    )
                    .order_by(NotificationOutbox.created_at)
                )
            )
            .scalars()
            .all()
        )
        if not rows:
            return {"sent": False, "count": 0}

        user = await session.get(User, user_uuid)
        now = datetime.now(UTC)

        # Unsubscribed or unreachable users: drain their pending rows so they
        # don't accumulate, but send nothing.
        if user is None or not user.email_notifications_enabled or not user.email or is_review_email(user.email):
            for row in rows:
                row.status = NotificationStatus.SENT
                row.sent_at = now
                session.add(row)
            await session.commit()
            logger.info(
                "Digest skipped for user_id=%s (unsubscribed or unreachable); drained %d rows",
                user_id,
                len(rows),
                extra={
                    "event": "notifications.digest.skipped",
                    "user_id": user_id,
                    "reason": "unsubscribed_or_unreachable",
                    "count": len(rows),
                },
            )
            return {"sent": False, "count": 0}

        trip_names = dict(
            (await session.execute(select(Trip.id, Trip.name).where(Trip.id.in_([row.trip_id for row in rows])))).all()
        )

        app_base = settings.frontend_url.rstrip("/")
        api_base = settings.backend_url.rstrip("/")
        token = make_unsubscribe_token(user_id)
        unsubscribe_url = f"{api_base}/v1/notifications/unsubscribe?token={token}"

        # Collapse to one line per trip (a manual refresh can enqueue more than
        # one pending row for the same trip in a day). Rows are ordered by
        # created_at, so the last write wins → the most recent price is shown.
        latest_by_trip: dict[uuid.UUID, NotificationOutbox] = {}
        for row in rows:
            latest_by_trip[row.trip_id] = row

        digest_trips: list[DigestTrip] = [
            {
                "name": trip_names.get(row.trip_id, "Your trip"),
                "old_price": row.old_price,
                "new_price": row.new_price,
                "threshold_value": row.threshold_value,
                "threshold_label": _THRESHOLD_LABELS.get(row.threshold_type, "Trip total"),
                "threshold_note": row.threshold_note,
                "trip_url": f"{app_base}/trips/{row.trip_id}",
            }
            for row in latest_by_trip.values()
        ]

        subject, html = render_daily_digest(
            trips=digest_trips,
            app_url=app_base or "#",
            unsubscribe_url=unsubscribe_url,
            physical_address=settings.email_physical_address,
        )

        try:
            await ResendClient().send(
                to=user.email,
                subject=subject,
                html=html,
                headers={
                    "List-Unsubscribe": f"<{unsubscribe_url}>",
                    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
                },
                idempotency_key=_digest_idempotency_key(user_id),
            )
        except EmailError as exc:
            logger.error(
                "Digest send failed for user_id=%s",
                user_id,
                exc_info=exc,
                extra={
                    "event": "notifications.digest.send_failed",
                    "user_id": user_id,
                    "count": len(rows),
                },
            )
            for row in rows:
                row.attempts += 1
                row.error = str(exc)[:500]
                session.add(row)
            await session.commit()
            return {"sent": False, "count": 0}

        for row in rows:
            row.status = NotificationStatus.SENT
            row.sent_at = now
            session.add(row)
        await session.commit()
        trip_count = len(digest_trips)
        logger.info(
            "Sent digest to user_id=%s covering %d trips",
            user_id,
            trip_count,
            extra={
                "event": "notifications.digest.sent",
                "user_id": user_id,
                "count": trip_count,
            },
        )
        return {"sent": True, "count": trip_count}
