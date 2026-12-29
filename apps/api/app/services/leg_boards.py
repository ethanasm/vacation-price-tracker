"""Trip detail's ticket side: each leg's board, each ticket's price and status.

Read from a handful of narrow rows: the trip's snapshot times and basis keys,
the newest board per live leg, and the ticket rows of the newest check that
priced the current flights.
"""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_settings import SEARCHAPI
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
from app.services.ticket_fares import CurrentFares, current_fares
from app.services.trip_legs import TripShape, earlier_basis_keys, flight_basis_key
from app.services.two_tickets import two_ticket_fare

# A change this recent is still being priced: its ticket reads "Pricing".
PRICING_GRACE_SECONDS = 180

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


def _being_priced(shape: TripShape, checked_at: datetime | None, now: datetime) -> bool:
    """Whether a recent change still waits for its check.

    A check prices every ticket together, so the whole trip waits at once.
    ``checked_at`` is the newest check of the current flights. One from before
    the last pick (the trip went back to flights it had earlier) does not count.
    """
    picked = [_aware(leg.picked_at) for leg in shape.legs if leg.picked_at is not None]
    changes = picked + [_aware(ticket.created_at) for ticket in shape.tickets]
    if not changes or now - max(changes) > timedelta(seconds=PRICING_GRACE_SECONDS):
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

    A trip whose newest check priced the same flights another way (two tickets
    mixed in, or another source) has not failed; its next check prices them
    the current way.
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
    if row is None or (newest_snapshot_at is not None and _aware(row.created_at) < newest_snapshot_at):
        return None
    if shape.source == SEARCHAPI:
        return _searchapi_board(row, leg, shape, boards)
    stale, assumes_label = False, None
    ticket = next((t for t in shape.tickets if t.id == leg.ticket_id), None)
    ticket_legs = shape.legs_of(leg.ticket_id)
    if ticket is not None and ticket.kind == "round_trip" and len(ticket_legs) == 2 and ticket_legs[1].id == leg.id:
        outbound = ticket_legs[0]
        assumed = _assumed_key(row.offers, 0)
        if assumed is not None:
            named = next(
                (o.label for o in parse_board(getattr(boards.get(outbound.id), "offers", None)) if o.key == assumed),
                None,
            )
            assumes_label = named or label_from_key(assumed)
            stale = outbound.picked_key is not None and outbound.picked_key != assumed
    options = parse_board(row.offers)
    return LegBoard(
        created_at=row.created_at,
        stale=stale,
        assumes_label=assumes_label,
        partial=bool(row.partial),
        one_way_listed=any(o.price_kind == "one_way" or o.one_way_price is not None for o in options),
        options=options,
    )


def _searchapi_board(
    row: SnapshotLegOffers, leg: TripLeg, shape: TripShape, boards: dict[uuid.UUID, SnapshotLegOffers]
) -> LegBoard:
    """A leg's list from SearchApi: the flights that can follow the earlier ones on its ticket.

    ``stale`` when an earlier flight has been picked since that the list was not
    made for. Complete unless an earlier source left it partial, and flights are not listed on tickets of their own.
    """
    ticket_legs = shape.legs_of(leg.ticket_id)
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
        partial=bool(row.partial),
        one_way_listed=True,
        options=parse_board(row.offers),
    )


def _amount(option: Mapping[str, Any]) -> Decimal | None:
    try:
        amount = Decimal(str(option.get("price")))
    except InvalidOperation:
        return None
    return amount if amount.is_finite() and amount > 0 else None


def _listed_price(
    ticket: TripTicket,
    shape: TripShape,
    stored: Mapping[uuid.UUID, SnapshotLegOffers],
    newest_snapshot_at: datetime | None,
) -> Decimal | None:
    """The fare the newest boards already list for exactly the ticket's current picks.

    A picked option's price is the ticket's price when the option was priced
    with the other legs' picks as they are now (``assumes``): a round trip's
    return is the total with its outbound, and an outbound with no return
    picked is the round trip from it. With nothing picked it is the first
    leg's cheapest. None when no board lists that fare: it is never estimated.
    """
    legs = shape.legs_of(ticket.id)
    picks = {str(index): leg.picked_key for index, leg in enumerate(legs) if leg.picked_key}
    listed: list[tuple[datetime, Decimal]] = []
    for index, leg in enumerate(legs):
        if picks and leg.picked_key is None:
            continue
        if not picks and index > 0:
            break
        row = stored.get(leg.id)
        # A board from before the ticket existed prices the legs grouped another way.
        since = max(_aware(ticket.created_at), newest_snapshot_at or _aware(ticket.created_at))
        if row is None or not isinstance(row.offers, list) or _aware(row.created_at) < since:
            continue
        others = {other: key for other, key in picks.items() if other != str(index)}
        for option in row.offers:
            if not isinstance(option, dict) or (leg.picked_key and option.get("key") != leg.picked_key):
                continue
            # On a multi-city ticket a "one_way" row is the flight sold on its own, not this ticket.
            if ticket.kind == "multi_city" and option.get("price_kind") == "one_way":
                continue
            amount = _amount(option)
            if amount is not None and (option.get("assumes") or {}) == others:
                listed.append((_aware(row.created_at), amount))
    if not listed:
        return None
    newest = max(at for at, _ in listed)
    return min(amount for at, amount in listed if at == newest)


def _own_fare(board: LegBoard | None, key: str | None) -> Decimal | None:
    """The picked flight on its own: its one-way row's price, or the one-way fare kept on its one-ticket row."""
    option = next((o for o in (board.options if board else []) if o.key == key), None) if key else None
    if option is None:
        return None
    return option.price if option.price_kind == "one_way" else option.one_way_price


def _add_separate_totals(shape: TripShape, legs: list[TripLegDetail]) -> None:
    """Price each flight sold separately on a two-flight multi-city ticket with the other flight on its own.

    Booking one flight apart leaves the other alone on its ticket, so the two
    tickets cost this fare plus the other pick's one-way fare. With three or
    more flights the rest stay on one ticket, which a one-way fare doesn't
    price, so no total is given there.
    """
    by_id = {leg.id: out for leg, out in zip(shape.legs, legs, strict=True)}
    for ticket in shape.tickets:
        pair = shape.legs_of(ticket.id)
        if ticket.kind != "multi_city" or len(pair) != 2:
            continue
        for this, other in ((pair[0], pair[1]), (pair[1], pair[0])):
            board = by_id[this.id].board
            fare = _own_fare(by_id[other.id].board, other.picked_key)
            if board is None or fare is None:
                continue
            for option in board.options:
                if option.price_kind == "one_way":
                    option.separate_total = option.price + fare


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
    session: AsyncSession, trip: Trip, shape: TripShape, *, flag_on: bool, now: datetime, removed: frozenset[str] = frozenset()
) -> TicketView:
    """The legs, tickets and series facts trip detail shows for ``trip``, whose user removed ``removed`` flights."""
    legs = [TripLegDetail.model_validate(leg) for leg in shape.legs]
    if not flag_on:
        return TicketView(legs, [], None, None, None, [])

    key = flight_basis_key(shape)
    history = (
        await session.execute(
            select(PriceSnapshot.id, PriceSnapshot.created_at, PriceSnapshot.flight_basis_key)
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
    pricing = _being_priced(shape, checked_at, now)
    tickets = [_status(t, rows.get(t.id), shape, unpriced=unpriced, pricing=pricing) for t in shape.tickets]

    stored = await _newest_boards(session, [leg.id for leg in shape.legs])
    newest_at = _aware(history[0].created_at) if history else None
    for ticket, out in zip(shape.tickets, tickets, strict=True):
        # Lists from another search, or from before one-ticket pricing, are not this ticket's price.
        if out.status == "pricing" and history and history[0].id not in fares.other_search:
            if shape.source == SEARCHAPI:
                # Its lists show the lowest price from any seller, so only a fare already looked up counts.
                out.price = fares.found.get(history[0].id) if len(tickets) == 1 else None
            else:
                out.price = _listed_price(ticket, shape, stored, newest_at)
    boards: dict[uuid.UUID, list[LegOptionOut]] = {}
    assumed: dict[uuid.UUID, str | None] = {}
    for leg, out in zip(shape.legs, legs, strict=True):
        out.board = _board(stored.get(leg.id), leg, shape, stored, newest_at)
        if out.board is not None:
            boards[leg.id] = out.board.options
            assumed[leg.id] = _assumed_key(stored[leg.id].offers, 0)
    _add_separate_totals(shape, legs)
    if history and any(ticket.kind == "round_trip" for ticket in shape.tickets):
        # From the check that gave the price, so both prices are of one day.
        saved = PriceSnapshot.raw_data["two_tickets"]  # type: ignore[index]
        ids = {history[0].id, current_id or history[0].id}
        found = await session.execute(select(PriceSnapshot.id, saved).where(PriceSnapshot.id.in_(ids)))  # type: ignore[attr-defined]
        by_check = {sid: value for sid, value in found.all()}
        for ticket, out in zip(shape.tickets, tickets, strict=True):
            check = history[0].id if out.status == "pricing" or current_id is None else current_id
            out.two_tickets = two_ticket_fare(by_check[check], shape.legs_of(ticket.id), out, fares.search, removed)

    return TicketView(
        legs=legs,
        tickets=tickets,
        flight_basis_key=key,
        flight_series_since=since,
        separated_from_price=await _separated_from_price(session, trip, shape, tickets),
        legacy_offers=legacy_flight_offers(shape, boards, assumed),
        fares=fares,
    )
