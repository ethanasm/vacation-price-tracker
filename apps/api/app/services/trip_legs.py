"""A trip's legs and tickets: kinds, keys, creating, syncing and grouping.

A leg is one flight of a trip as the user enters it (from, to, date). A ticket
is the legs bought together for one price. Every trip has exactly one shared
ticket, marked by ``position == 0``; a leg booked separately sits alone on a
ticket with a higher position. The screens offer only "all flights together,
or this one on its own", so that is all this module builds.

Legs and tickets are retired (``retired_at``), never deleted, because price
history points at them. A leg whose from, to and date survive an edit keeps
its row, pick and boards; a ticket whose set of legs survives keeps its row
and history. Anything else is retired and replaced.
"""

from __future__ import annotations

import hashlib
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Literal, Protocol

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.app_settings import SEARCHAPI, price_source
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket

TicketKind = Literal["one_way", "round_trip", "multi_city"]
MAX_LEGS_PER_TRIP = 6
SHARED_TICKET_POSITION = 0
# Kept legs move to their final positions in two steps, through this offset,
# so the live-position unique index never sees two legs at one position.
_POSITION_SHUFFLE_OFFSET = 1000


class _HasRoute(Protocol):
    origin: str
    destination: str
    depart_date: date


@dataclass(frozen=True)
class LegSpec:
    origin: str
    destination: str
    depart_date: date


@dataclass(frozen=True)
class TripShape:
    """A trip's live legs and tickets, each in position order."""

    legs: list[TripLeg]
    tickets: list[TripTicket]
    # ``SEARCHAPI`` when it prices the trip now, else None.
    source: str | None = None

    def legs_of(self, ticket_id: uuid.UUID) -> list[TripLeg]:
        return [leg for leg in self.legs if leg.ticket_id == ticket_id]

    @property
    def shared_ticket(self) -> TripTicket | None:
        return next((t for t in self.tickets if t.position == SHARED_TICKET_POSITION), None)


@dataclass(frozen=True)
class LegSync:
    shape: TripShape
    changed_positions: frozenset[int]


def _now() -> datetime:
    return datetime.now(UTC)


def _spec(leg: _HasRoute) -> LegSpec:
    return LegSpec(leg.origin, leg.destination, leg.depart_date)


def ticket_kind(legs: Sequence[_HasRoute]) -> TicketKind:
    """One leg is a one-way; two where the second reverses the first, a round trip."""
    if len(legs) == 1:
        return "one_way"
    if len(legs) == 2 and legs[1].origin == legs[0].destination and legs[1].destination == legs[0].origin:
        return "round_trip"
    return "multi_city"


def is_plain(legs: Sequence[_HasRoute]) -> bool:
    """A round trip or a one-way: the shapes the summary columns can describe."""
    return ticket_kind(legs) != "multi_city"


def write_summary_columns(trip: Trip, specs: Sequence[LegSpec]) -> None:
    """Describe ``specs`` in the trip's route and date columns.

    Origin, destination and departure are the first leg's; ``return_date`` is
    the last leg's date (none for one leg); a round trip is one whose last leg
    lands where the first left.
    """
    first, last = specs[0], specs[-1]
    trip.origin_airport = first.origin
    trip.destination_code = first.destination
    trip.depart_date = first.depart_date
    trip.return_date = last.depart_date if len(specs) > 1 else None
    trip.is_round_trip = len(specs) > 1 and last.destination == first.origin


class _HasStay(Protocol):
    check_in: date | None
    check_out: date | None


def stay_dates(trip: Trip, hotel_prefs: _HasStay | None) -> tuple[date, date | None]:
    """The hotel stay: the prefs' own dates, else the trip's first and last dates."""
    check_in = hotel_prefs.check_in if hotel_prefs is not None else None
    check_out = hotel_prefs.check_out if hotel_prefs is not None else None
    return check_in or trip.depart_date, check_out or trip.return_date


def leg_facts(trip: Trip, shape: TripShape | None) -> list[dict[str, str]]:
    """The trip's flights for the assistant: live legs, else what the summary describes."""
    legs: Sequence[_HasRoute] = shape.legs if shape is not None and shape.legs else summary_leg_specs(trip)
    return [{"origin": leg.origin, "destination": leg.destination, "date": str(leg.depart_date)} for leg in legs]


def route_text(trip: Trip, shape: TripShape | None) -> str:
    """Every airport in order, "SFO → BER → MUC → SFO"; a comma where the next flight leaves from elsewhere."""
    legs = leg_facts(trip, shape)
    text = legs[0]["origin"]
    for i, leg in enumerate(legs):
        if i > 0 and leg["origin"] != legs[i - 1]["destination"]:
            text += f", {leg['origin']}"
        text += f" → {leg['destination']}"
    return text


def summary_leg_specs(trip: Trip) -> list[LegSpec]:
    """The legs a trip's summary columns describe (a round trip or a one-way)."""
    specs = [LegSpec(trip.origin_airport, trip.destination_code, trip.depart_date)]
    if trip.is_round_trip and trip.return_date is not None:
        specs.append(LegSpec(trip.destination_code, trip.origin_airport, trip.return_date))
    return specs


def picks_key(legs: Sequence[TripLeg]) -> str:
    """The legs' picks joined in position order ("-" for no pick); "" when none."""
    ordered = sorted(legs, key=lambda leg: leg.position)
    if not any(leg.picked_key for leg in ordered):
        return ""
    return "|".join(leg.picked_key or "-" for leg in ordered)


# Round trips were first priced from a Google page that mixes in two one-way
# tickets; since 2026-12-29 they are priced as one ticket. The mark on their
# basis key and on their fares' search keeps the two kinds of price apart.
ONE_TICKET_MARK = ":one-ticket"


# SearchApi prices the fare a trip's settings ask for, not the lowest one any
# seller lists, so its prices are a series of their own for every ticket.
SEARCHAPI_MARK = f":{SEARCHAPI}"


def pricing_mark(kind: str, source: str | None = None) -> str:
    if source == SEARCHAPI:
        return SEARCHAPI_MARK
    return ONE_TICKET_MARK if kind == "round_trip" else ""


def _basis_key(shape: TripShape, mark: Callable[[str], str]) -> str:
    lines = [f"{ticket.id}:{picks_key(shape.legs_of(ticket.id))}{mark(ticket.kind)}" for ticket in shape.tickets]
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()


def flight_basis_key(shape: TripShape) -> str:
    """Hash of the live tickets and their picks: the flights question a check prices now."""
    return _basis_key(shape, lambda kind: pricing_mark(kind, shape.source))


def earlier_basis_keys(shape: TripShape) -> set[str]:
    """The keys checks of these same flights had when they were priced another way."""
    earlier = {_basis_key(shape, lambda _: ""), _basis_key(shape, pricing_mark)}
    return earlier - {flight_basis_key(shape)}


async def load_live(session: AsyncSession, trip_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, TripShape]:
    """Live legs and tickets for each trip that has any, in position order."""
    if not trip_ids:
        return {}
    legs = (
        (
            await session.execute(
                select(TripLeg)
                .where(TripLeg.trip_id.in_(trip_ids), TripLeg.retired_at.is_(None))  # type: ignore[attr-defined]
                .order_by(TripLeg.position)
            )
        )
        .scalars()
        .all()
    )
    tickets = (
        (
            await session.execute(
                select(TripTicket)
                .where(TripTicket.trip_id.in_(trip_ids), TripTicket.retired_at.is_(None))  # type: ignore[attr-defined]
                .order_by(TripTicket.position)
            )
        )
        .scalars()
        .all()
    )
    source = await price_source(session)
    shapes: dict[uuid.UUID, TripShape] = {}
    for trip_id in {leg.trip_id for leg in legs}:
        shapes[trip_id] = TripShape(
            legs=[leg for leg in legs if leg.trip_id == trip_id],
            tickets=[t for t in tickets if t.trip_id == trip_id],
            source=source,
        )
    return shapes


async def _reload(session: AsyncSession, trip_id: uuid.UUID) -> TripShape:
    return (await load_live(session, [trip_id])).get(trip_id, TripShape(legs=[], tickets=[]))


def _new_ticket(trip_id: uuid.UUID, position: int, legs: Sequence[_HasRoute]) -> TripTicket:
    return TripTicket(trip_id=trip_id, position=position, kind=ticket_kind(legs))


async def ensure_trip_legs(session: AsyncSession, trip: Trip) -> TripShape:
    """The trip's live legs, creating them from the summary columns if it has none.

    Two requests can both find no legs and both insert; the loser hits the
    live-position unique index, rolls back and reads the winner's rows. Only
    reads race (list, detail, the worker), so the rollback drops nothing else.
    """
    shape = (await load_live(session, [trip.id])).get(trip.id)
    if shape is not None and shape.legs:
        return shape
    trip_id = trip.id
    specs = summary_leg_specs(trip)
    ticket = _new_ticket(trip_id, SHARED_TICKET_POSITION, specs)
    session.add(ticket)
    try:
        await session.flush()
    except IntegrityError:  # pragma: no cover - a ticket insert has no unique key to race on
        await session.rollback()
        raise
    for position, spec in enumerate(specs):
        session.add(
            TripLeg(
                trip_id=trip_id,
                ticket_id=ticket.id,
                position=position,
                origin=spec.origin,
                destination=spec.destination,
                depart_date=spec.depart_date,
            )
        )
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        await session.refresh(trip)
        return await _reload(session, trip_id)
    return await _reload(session, trip_id)


def _match_legs(old: Sequence[TripLeg], specs: Sequence[LegSpec]) -> list[TripLeg | None]:
    """For each new spec, the old leg it keeps: the same route and date, same position first."""
    used: set[uuid.UUID] = set()
    matched: list[TripLeg | None] = []
    for position, spec in enumerate(specs):
        candidates = [leg for leg in old if leg.id not in used and _spec(leg) == spec]
        candidates.sort(key=lambda leg: (leg.position != position, leg.position))
        keep = candidates[0] if candidates else None
        if keep is not None:
            used.add(keep.id)
        matched.append(keep)
    return matched


async def sync_legs(session: AsyncSession, trip: Trip, specs: Sequence[LegSpec]) -> LegSync:
    """Make the trip's live legs match ``specs``, keeping what an edit left alone."""
    shape = await ensure_trip_legs(session, trip)
    trip_id = trip.id
    old_by_position = {leg.position: leg for leg in shape.legs}
    shared = shape.shared_ticket
    shared_id = shared.id if shared else None
    separate_old = {leg.id for leg in shape.legs if leg.ticket_id != shared_id}
    matched = _match_legs(shape.legs, specs)
    kept_ids = {leg.id for leg in matched if leg is not None}

    now = _now()
    for leg in shape.legs:
        if leg.id not in kept_ids:
            leg.retired_at = now
    for leg in matched:
        if leg is not None:
            leg.position += _POSITION_SHUFFLE_OFFSET
    await session.flush()

    new_legs: list[TripLeg] = []
    added: list[TripLeg] = []
    separate_new: set[uuid.UUID] = set()
    changed: set[int] = set()
    for position, (spec, keep) in enumerate(zip(specs, matched, strict=True)):
        if keep is not None:
            keep.position = position
            leg = keep
            was_separate = keep.id in separate_old
        else:
            replaced = old_by_position.get(position)
            was_separate = replaced is not None and replaced.id in separate_old
            # Added to the session only after _regroup has inserted its ticket.
            leg = TripLeg(
                trip_id=trip_id,
                ticket_id=shared_id or uuid.uuid4(),
                position=position,
                origin=spec.origin,
                destination=spec.destination,
                depart_date=spec.depart_date,
            )
            added.append(leg)
            changed.add(position)
        if was_separate:
            separate_new.add(leg.id)
        new_legs.append(leg)
    changed |= {p for p in old_by_position if p >= len(specs)}
    for position, keep in enumerate(matched):
        if keep is not None and old_by_position.get(position) is not keep:
            changed.add(position)

    await _regroup(session, trip_id, shape, new_legs, separate_new)
    session.add_all(added)
    await session.flush()
    return LegSync(shape=await _reload(session, trip_id), changed_positions=frozenset(changed))


async def _regroup(
    session: AsyncSession,
    trip_id: uuid.UUID,
    old: TripShape,
    legs: Sequence[TripLeg],
    separate: set[uuid.UUID],
) -> None:
    """Put ``legs`` on tickets: the shared one, and one each for ``separate`` legs.

    A ticket whose set of legs is unchanged keeps its row; otherwise it is
    retired and a new one is made with its kind recomputed.
    """
    now = _now()
    old_sets = {t.id: frozenset(leg.id for leg in old.legs_of(t.id)) for t in old.tickets}
    old_shared = old.shared_ticket
    old_shared_id = old_shared.id if old_shared else None
    kept: set[uuid.UUID] = set()
    assign: list[tuple[TripLeg, uuid.UUID]] = []
    new_tickets: list[TripTicket] = []

    shared_legs = [leg for leg in legs if leg.id not in separate]
    if shared_legs:
        wanted = frozenset(leg.id for leg in shared_legs)
        if old_shared is not None and old_sets.get(old_shared.id) == wanted:
            kept.add(old_shared.id)
            ticket_id = old_shared.id
        else:
            ticket = _new_ticket(trip_id, SHARED_TICKET_POSITION, shared_legs)
            new_tickets.append(ticket)
            ticket_id = ticket.id
        assign += [(leg, ticket_id) for leg in shared_legs]

    next_position = max((t.position for t in old.tickets), default=0) + 1
    for leg in legs:
        if leg.id not in separate:
            continue
        own = next((tid for tid, ids in old_sets.items() if ids == {leg.id} and tid != old_shared_id), None)
        if own is not None:
            kept.add(own)
            assign.append((leg, own))
            continue
        ticket = _new_ticket(trip_id, next_position, [leg])
        next_position += 1
        new_tickets.append(ticket)
        assign.append((leg, ticket.id))

    # Tickets go in first: a leg row may only point at a ticket that exists.
    session.add_all(new_tickets)
    await session.flush()
    for leg, ticket_id in assign:
        leg.ticket_id = ticket_id
    for ticket in old.tickets:
        if ticket.id not in kept:
            ticket.retired_at = now


async def set_separate(session: AsyncSession, trip: Trip, leg_id: uuid.UUID, separate: bool) -> TripShape:
    """Book one leg on its own ticket, or back with the other flights.

    Legs keep their rows and picks. The shared ticket's set of legs changes
    either way, so it is retired and remade. A call that changes nothing
    returns the shape as it is.
    """
    shape = await ensure_trip_legs(session, trip)
    leg = next((item for item in shape.legs if item.id == leg_id), None)
    if leg is None:
        raise LookupError("leg not found")
    shared = shape.shared_ticket
    shared_id = shared.id if shared else None
    on_shared = leg.ticket_id == shared_id
    separate_ids = {item.id for item in shape.legs if item.ticket_id != shared_id}
    if separate:
        if not on_shared or len(shape.legs_of(leg.ticket_id)) == 1:
            return shape
        separate_ids.add(leg.id)
    else:
        if on_shared:
            return shape
        separate_ids.discard(leg.id)
    await _regroup(session, trip.id, shape, shape.legs, separate_ids)
    await session.flush()
    return await _reload(session, trip.id)
