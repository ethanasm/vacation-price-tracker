"""Trip detail's ticket side: each leg's board, each ticket's price and status.

Read from a handful of narrow rows: the trip's snapshot times and basis keys,
the newest board per live leg, and the ticket rows of the newest check that
priced the current flights.
"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket
from app.schemas.trip import (
    FlightItinerary,
    FlightOffer,
    LegBoard,
    LegOptionOut,
    TicketFare,
    TripLegDetail,
    TripTicketOut,
)
from app.services.offers import flight_offer_key
from app.services.ticket_fares import CurrentFares, current_fares, fares_since, join_picks
from app.services.trip_legs import TripShape, earlier_basis_keys, flight_basis_key, picks_key

# A change this recent is still being priced: its ticket reads "Pricing". Used when Temporal can't say.
PRICING_GRACE_SECONDS = 180
# A change reads "Pricing" this long even with no check running: one may be about to start.
CHECK_START_SECONDS = 15
# The longest a check of a change is waited for.
CHECK_LIMIT_SECONDS = 600
# How long a looked-up fare stands on a list. The sweep looks up most of them once a day, minutes
# after the daily check; the spare hours cover the gap until the next one, which is an hour longer when the clocks go back.
KNOWN_FARE_AGE = timedelta(hours=26)

_KNOWN_STATUSES = frozenset({"ok", "pick_not_found", "no_fare", "failed", "paused"})


def label_from_key(key: str) -> str:
    """``2027-05-04:UA1,UA2`` -> ``UA1 + UA2``: a label when no board names the flight."""
    return " + ".join(part for part in key.partition(":")[2].split(",") if part) or key


def _aware(dt: datetime) -> datetime:
    """SQLite returns naive datetimes; they were written in UTC."""
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def parse_board(raw: Any) -> list[LegOptionOut]:
    """A stored board's options; malformed options are dropped, never raised."""
    if not isinstance(raw, list):
        return []
    options: list[LegOptionOut] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        try:
            options.append(LegOptionOut.model_validate(item))
        except ValidationError:
            continue
    return options


def _assumed_key(raw: Any, index: int) -> str | None:
    """The key a stored board's options assumed for the ticket's leg ``index``, if they agree."""
    if not isinstance(raw, list):
        return None
    keys = {
        item["assumes"].get(str(index))
        for item in raw
        if isinstance(item, dict) and isinstance(item.get("assumes"), dict)
    }
    keys.discard(None)
    return next(iter(keys)) if len(keys) == 1 and all(isinstance(k, str) for k in keys) else None


def _itinerary(direction: str, option: LegOptionOut) -> FlightItinerary:
    return FlightItinerary(
        direction=direction,
        segments=option.segments,
        total_duration_minutes=option.duration_minutes,
        stops=option.stops,
    )


def _return_payload(option: LegOptionOut) -> dict:
    return {
        "flight_number": option.segments[0].flight_number if option.segments else None,
        "departure_time": option.departure_time,
        "arrival_time": option.arrival_time,
        "duration_minutes": option.duration_minutes,
        "stops": option.stops,
    }


def legacy_flight_offers(
    shape: TripShape,
    boards: dict[uuid.UUID, list[LegOptionOut]],
    assumed: dict[uuid.UUID, str | None] | None = None,
) -> list[FlightOffer]:
    """The first leg's options as old-style flight offers, for app builds without boards.

    One offer per option at the option's price. On a round-trip ticket each is
    a round-trip total; the return itinerary goes only on the outbound the
    return board was priced with (its picked return, else its cheapest).
    """
    if not shape.legs:
        return []
    first = shape.legs[0]
    ticket = next((t for t in shape.tickets if t.id == first.ticket_id), None)
    round_trip = ticket is not None and ticket.kind == "round_trip"
    second = shape.legs[1] if round_trip and len(shape.legs) > 1 else None
    returns = boards.get(second.id, []) if second is not None else []
    ret = None
    if returns:
        picked = second.picked_key if second is not None else None
        ret = next((o for o in returns if o.key == picked), returns[0])
    ret_outbound = (assumed or {}).get(second.id) if second is not None else None
    offers: list[FlightOffer] = []
    for index, option in enumerate(boards.get(first.id, [])):
        itineraries = [_itinerary("outbound", option)]
        return_flight = None
        if ret is not None and option.key == ret_outbound:
            itineraries.append(_itinerary("return", ret))
            return_flight = _return_payload(ret)
        lead = option.segments[0] if option.segments else None
        offer = FlightOffer(
            id=f"board-{index}",
            airline_code=lead.carrier_code if lead else None,
            flight_number=lead.flight_number if lead else None,
            price=option.price,
            departure_time=option.departure_time,
            arrival_time=option.arrival_time,
            duration_minutes=option.duration_minutes,
            stops=max(option.stops, ret.stops if return_flight and ret else 0),
            return_flight=return_flight,
            itineraries=itineraries,
            round_trip_total=round_trip,
        )
        offer.stable_key = flight_offer_key(offer)
        offers.append(offer)
    return offers


@dataclass(frozen=True)
class TicketView:
    legs: list[TripLegDetail]
    tickets: list[TripTicketOut]
    flight_basis_key: str | None
    flight_series_since: datetime | None
    separated_from_price: Decimal | None
    legacy_offers: list[FlightOffer]
    # Earlier checks' flight price for the current picks, by snapshot.
    fares: CurrentFares = field(default_factory=CurrentFares)


async def _newest_boards(session: AsyncSession, leg_ids: list[uuid.UUID]) -> dict[uuid.UUID, SnapshotLegOffers]:
    if not leg_ids:
        return {}
    newest = (
        select(SnapshotLegOffers.leg_id, func.max(SnapshotLegOffers.created_at).label("at"))
        .where(SnapshotLegOffers.leg_id.in_(leg_ids))  # type: ignore[attr-defined]
        .group_by(SnapshotLegOffers.leg_id)
        .subquery()
    )
    rows = await session.execute(
        select(SnapshotLegOffers).join(
            newest, (newest.c.leg_id == SnapshotLegOffers.leg_id) & (newest.c.at == SnapshotLegOffers.created_at)
        )
    )
    return {row.leg_id: row for row in rows.scalars().all()}


def _series(
    history: list[Any], key: str, fares: CurrentFares
) -> tuple[uuid.UUID | None, datetime | None]:
    """The newest snapshot that priced ``key``, and when the first check that found its flights ran.

    ``fares`` tells which checks made for other picks found these flights too, and
    which were made for these picks but another search: those do not count.

    The instant, not its UTC date: the client shows it in the viewer's own day.
    """
    current = next((row.id for row in history if row.flight_basis_key == key), None)
    found = [_aware(row.created_at) for row in history if fares.key_of(row.id, row.flight_basis_key) == key or row.id in fares.found]
    return current, min(found, default=None)


def _changed_at(shape: TripShape) -> datetime | None:
    """When the trip's flights last changed: a pick, or how they are booked."""
    picked = [_aware(leg.picked_at) for leg in shape.legs if leg.picked_at is not None]
    return max([*picked, *(_aware(ticket.created_at) for ticket in shape.tickets)], default=None)


def recently_changed(shape: TripShape, now: datetime) -> bool:
    """Whether a change may still wait for its check, so it is worth asking if one runs."""
    changed = _changed_at(shape)
    return changed is not None and now - changed <= timedelta(seconds=CHECK_LIMIT_SECONDS)


def _being_priced(shape: TripShape, checked_at: datetime | None, now: datetime, running: bool | None) -> bool:
    """Whether a recent change still waits for its check.

    ``running`` says if a check was running before the snapshots were read, None
    when unknown. One that ended without a snapshot failed, so the wait is over.

    A check prices every ticket together, so the whole trip waits at once.
    ``checked_at`` is the newest check of the current flights. One from before
    the last pick (the trip went back to flights it had earlier) does not count.
    """
    picked = [_aware(leg.picked_at) for leg in shape.legs if leg.picked_at is not None]
    limit = {True: CHECK_LIMIT_SECONDS, False: CHECK_START_SECONDS, None: PRICING_GRACE_SECONDS}[running]
    changed = _changed_at(shape)
    if changed is None or now - changed > timedelta(seconds=limit):
        return False
    return checked_at is None or (bool(picked) and checked_at < max(picked))


def _fare(raw: Any) -> TicketFare | None:
    """A ticket's stored fare; None when there is none or its shape isn't recognised."""
    if raw is None:
        return None
    try:
        return TicketFare.model_validate(raw)
    except ValidationError:
        return None


def _status(
    ticket: TripTicket,
    row: SnapshotTicketPrice | None,
    shape: TripShape,
    *,
    unpriced: str,
    pricing: bool,
) -> TripTicketOut:
    leg_ids = [leg.id for leg in shape.legs_of(ticket.id)]
    base = {"id": ticket.id, "position": ticket.position, "kind": ticket.kind, "leg_ids": leg_ids}
    if pricing:
        return TripTicketOut(**base, status="pricing")
    if row is not None:
        return TripTicketOut(
            **base,
            price=row.price,
            cheapest_price=row.cheapest_price,
            basis=row.basis,
            provider=row.provider,
            priced_at=row.created_at,
            status=row.status if row.status in _KNOWN_STATUSES else "failed",  # type: ignore[arg-type]
            fare=_fare(row.fare),
        )
    return TripTicketOut(**base, status=unpriced)  # type: ignore[arg-type]


def _unpriced_status(shape: TripShape, history: list[Any]) -> str:
    """What a ticket without a price reads as: "pending" until a check asks today's question.

    A trip whose newest check priced the same flights before SearchApi did has not
    failed; its next check prices them again.
    """
    keyed = [row.flight_basis_key for row in history if row.flight_basis_key is not None]
    return "failed" if keyed and keyed[0] not in earlier_basis_keys(shape) else "pending"


def _board(
    row: SnapshotLegOffers | None,
    leg: TripLeg,
    shape: TripShape,
    boards: dict[uuid.UUID, SnapshotLegOffers],
    newest_snapshot_at: datetime | None,
) -> LegBoard | None:
    """A leg's list: the flights that can follow the earlier ones on its ticket.

    ``stale`` when an earlier flight has been picked since that the list was not
    made for.
    """
    if row is None or (newest_snapshot_at is not None and _aware(row.created_at) < newest_snapshot_at):
        return None
    ticket_legs = shape.legs_of(leg.ticket_id)
    listed = parse_board(row.offers)
    if len(ticket_legs) > 1:
        # Checks from before SearchApi also listed fares for the flight on a ticket of its own.
        listed = [option for option in listed if option.price_kind != "one_way"]
    earlier = ticket_legs[: next((i for i, item in enumerate(ticket_legs) if item.id == leg.id), 0)]
    labels: list[str] = []
    stale = False
    for index, before in enumerate(earlier):
        assumed = _assumed_key(row.offers, index)
        if assumed is None:
            continue
        options = parse_board(getattr(boards.get(before.id), "offers", None))
        labels.append(next((o.label for o in options if o.key == assumed), None) or label_from_key(assumed))
        stale = stale or (before.picked_key is not None and before.picked_key != assumed)
    return LegBoard(
        created_at=row.created_at,
        stale=stale,
        assumes_label=", ".join(labels) or None,
        options=listed,
    )


def _with_known_fares(
    board: LegBoard, raw: Any, leg: TripLeg, ticket_legs: list[TripLeg], known: dict[str, Decimal]
) -> list[LegOptionOut]:
    """The board's options, each with the ticket's fare if it was looked up with the other legs as they are.

    An open earlier leg counts as the flight the list was made for. A fare under
    the option's listed price is older than the list, so it is not used.
    """
    if board.stale:
        return board.options
    index = next(i for i, item in enumerate(ticket_legs) if item.id == leg.id)
    picks = [item.picked_key or (_assumed_key(raw, i) if i < index else None) for i, item in enumerate(ticket_legs)]
    options: list[LegOptionOut] = []
    for option in board.options:
        fare = known.get(join_picks([*picks[:index], option.key, *picks[index + 1 :]]))
        current = fare is not None and fare >= option.price
        options.append(option.model_copy(update={"fare_price": fare}) if current else option)
    return options


def _fare_on_row(legs: list[TripLegDetail], ticket_legs: list[TripLeg], known: dict[str, Decimal]) -> Decimal | None:
    """The fare looked up for a ticket's picks, when the newest lists still allow it.

    Every list made for these flights must have the pick at no more than the fare:
    one that asks more, or no longer has it, says the fare is out of date. At least one row must
    show the fare, so the ticket's price and its picked rows agree.
    """
    fare = known.get(picks_key(ticket_legs))
    if fare is None:
        return None
    ids = {leg.id for leg in ticket_legs}
    shown = False
    for leg in legs:
        if leg.id not in ids or not leg.picked_key or leg.board is None or leg.board.stale:
            continue
        option = next((option for option in leg.board.options if option.key == leg.picked_key), None)
        if option is None or option.price > fare:
            return None
        shown = shown or option.fare_price == fare
    return fare if shown else None


def _price_from_rows(
    tickets: list[TripTicketOut],
    legs: list[TripLegDetail],
    shape: TripShape,
    known: dict[uuid.UUID, dict[str, Decimal]],
) -> None:
    """Price a waiting pick the newest check missed at the fare an earlier one looked up in the last day."""
    for out in tickets:
        if out.status == "pricing" and out.price is None:
            out.price = _fare_on_row(legs, shape.legs_of(out.id), known.get(out.id, {}))


async def _separated_from_price(
    session: AsyncSession, trip: Trip, shape: TripShape, tickets: list[TripTicketOut]
) -> Decimal | None:
    if len(shape.tickets) < 2 or not tickets or any(t.status != "ok" for t in tickets):
        return None
    retired = (
        await session.execute(
            select(TripTicket.id)
            .where(TripTicket.trip_id == trip.id, TripTicket.retired_at.is_not(None))  # type: ignore[union-attr]
            .order_by(TripTicket.retired_at.desc())  # type: ignore[union-attr]
            .limit(1)
        )
    ).scalar_one_or_none()
    if retired is None:
        return None
    return (
        await session.execute(
            select(SnapshotTicketPrice.price)
            .where(SnapshotTicketPrice.ticket_id == retired, SnapshotTicketPrice.status == "ok")
            .order_by(SnapshotTicketPrice.created_at.desc())  # type: ignore[attr-defined]
            .limit(1)
        )
    ).scalar_one_or_none()


async def load_ticket_view(
    session: AsyncSession,
    trip: Trip,
    shape: TripShape,
    *,
    flag_on: bool,
    now: datetime,
    check_running: bool | None = None,
) -> TicketView:
    """The legs, tickets and series facts trip detail shows for ``trip``.

    ``check_running`` must have been read before this is called (see ``_being_priced``).
    """
    legs = [TripLegDetail.model_validate(leg) for leg in shape.legs]
    if not flag_on:
        return TicketView(legs, [], None, None, None, [])

    key = flight_basis_key(shape)
    history = (
        await session.execute(
            select(PriceSnapshot.id, PriceSnapshot.created_at, PriceSnapshot.flight_basis_key, PriceSnapshot.provider)
            .where(PriceSnapshot.trip_id == trip.id)
            .order_by(PriceSnapshot.created_at.desc())  # type: ignore[attr-defined]
        )
    ).all()
    fares = await current_fares(session, shape)
    current_id, since = _series(history, key, fares)
    rows: dict[uuid.UUID, SnapshotTicketPrice] = {}
    if current_id is not None:
        found = await session.execute(select(SnapshotTicketPrice).where(SnapshotTicketPrice.snapshot_id == current_id))
        rows = {row.ticket_id: row for row in found.scalars().all()}
    unpriced = _unpriced_status(shape, history)
    checked_at = next((_aware(row.created_at) for row in history if row.id == current_id), None)
    pricing = _being_priced(shape, checked_at, now, check_running)
    tickets = [_status(t, rows.get(t.id), shape, unpriced=unpriced, pricing=pricing) for t in shape.tickets]

    stored = await _newest_boards(session, [leg.id for leg in shape.legs])
    newest_at = _aware(history[0].created_at) if history else None
    newer = fares.found.get(history[0].id) if history and len(tickets) == 1 else None
    for out in tickets:
        # Lists from another search, or from before SearchApi, are not this ticket's price.
        if not history or history[0].id in fares.other_search:
            continue
        # A ticket without a price of its own still shows the newest check's lists.
        out.provider = out.provider or history[0].provider
        if out.status == "pricing":
            # The lists show the lowest price from any seller, so only a fare already looked up counts.
            out.price = newer
        elif newer is not None and current_id is not None and current_id != history[0].id:
            # Back to flights an older check was made for, and the newest check found them too.
            out.status, out.price, out.priced_at, out.fare = "ok", newer, history[0].created_at, None
    boards: dict[uuid.UUID, list[LegOptionOut]] = {}
    assumed: dict[uuid.UUID, str | None] = {}
    known = {
        ticket.id: await fares_since(session, ticket.id, fares.search, now - KNOWN_FARE_AGE) for ticket in shape.tickets
    }
    for leg, out in zip(shape.legs, legs, strict=True):
        out.board = _board(stored.get(leg.id), leg, shape, stored, newest_at)
        if out.board is not None:
            out.board.options = _with_known_fares(
                out.board, stored[leg.id].offers, leg, shape.legs_of(leg.ticket_id), known.get(leg.ticket_id, {})
            )
            if pricing or not history or current_id != history[0].id:
                # The list's check priced other picks than the ticket's price is for.
                out.board.options = [option.model_copy(update={"priced": None}) for option in out.board.options]
            boards[leg.id] = out.board.options
            assumed[leg.id] = _assumed_key(stored[leg.id].offers, 0)
    _price_from_rows(tickets, legs, shape, known)

    return TicketView(
        legs=legs,
        tickets=tickets,
        flight_basis_key=key,
        flight_series_since=since,
        separated_from_price=await _separated_from_price(session, trip, shape, tickets),
        legacy_offers=legacy_flight_offers(shape, boards, assumed),
        fares=fares,
    )
