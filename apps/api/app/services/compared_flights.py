"""The flights a trip's chart compares with the tracked ones.

A set names one flight for every leg of the trip. Its history is what the saved checks found for exactly
those flights (``snapshot_ticket_fares``), for the trip's present search alone: a check that did not find
them leaves a gap, and with several tickets a check counts only when it found a fare for each.
"""

from __future__ import annotations

import heapq
import uuid
from collections.abc import Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ComparedFlightsFull, OfferNotFound
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares
from app.models.trip_compared_flights import TripComparedFlights
from app.models.trip_leg import TripLeg
from app.schemas.trip import (
    ComparedFlight,
    ComparedFlightsLeg,
    ComparedFlightsOption,
    ComparedFlightsOptions,
    ComparedFlightsOut,
)
from app.services.leg_boards import KNOWN_FARE_AGE, label_from_key
from app.services.searchapi_sweep import flight_facts
from app.services.ticket_fares import OPEN, SEARCH, current_searches, fares_of, join_picks, ticket_search
from app.services.ticket_pricing import excluded_leg_keys
from app.services.trip_legs import TripShape

MAX_SETS = 3
MAX_OPTIONS = 100
# How far back a fare is offered from. One older than a day is listed after the newer ones, with its date.
OFFERED_FOR = timedelta(days=7)
# The checks read for when a flight flies.
_FACT_ROWS = 20

Picks = dict[str, str]  # leg id -> pick key


async def compared_rows(session: AsyncSession, trip_id: uuid.UUID) -> Sequence[TripComparedFlights]:
    rows = await session.execute(
        select(TripComparedFlights).where(TripComparedFlights.trip_id == trip_id).order_by(TripComparedFlights.slot)  # type: ignore[arg-type]
    )
    return rows.scalars().all()


def picks_of(row: TripComparedFlights) -> Picks:
    return {flight["leg_id"]: flight["key"] for flight in row.flights}


def _tracked(shape: TripShape) -> dict[str, str | None]:
    return {str(leg.id): leg.picked_key for leg in shape.legs}


def _off_ticket(legs: Sequence[TripLeg], keys: Sequence[str], excluded: frozenset[str]) -> bool:
    """Whether the user took one of a ticket's flights off the trip, as the sweep reads it."""
    return any(
        key in excluded_leg_keys(excluded, leg.position, keys[0] if index == 1 else None)
        for index, (leg, key) in enumerate(zip(legs, keys, strict=True))
    )


def _removed(shape: TripShape, picks: Mapping[str, str], excluded: frozenset[str]) -> bool:
    tickets = (shape.legs_of(ticket.id) for ticket in shape.tickets)
    return any(_off_ticket(legs, [picks[str(leg.id)] for leg in legs], excluded) for legs in tickets)


def is_drawn(row: TripComparedFlights, shape: TripShape, excluded: frozenset[str]) -> bool:
    """Whether a saved set still is one of this trip's, and not the tracked flights themselves."""
    picks, tracked = picks_of(row), _tracked(shape)
    return picks.keys() == tracked.keys() and picks != tracked and not _removed(shape, picks, excluded)


def _ticket_keys(shape: TripShape, picks: Mapping[str, str]) -> dict[uuid.UUID, str]:
    return {t.id: join_picks([picks[str(leg.id)] for leg in shape.legs_of(t.id)]) for t in shape.tickets}


# --- When a flight flies --------------------------------------------------------------


async def _facts(session: AsyncSession, shape: TripShape) -> dict[str, dict[str, Any]]:
    """What the newest lists and sweeps say of each flight, by leg id and pick key."""
    facts: dict[str, dict[str, Any]] = {str(leg.id): {} for leg in shape.legs}
    for ticket in shape.tickets:
        rows = await session.execute(
            select(SnapshotTicketFares.flights)  # type: ignore[call-overload]
            .where(SnapshotTicketFares.ticket_id == ticket.id, SnapshotTicketFares.flights.is_not(None))  # type: ignore[union-attr]
            .order_by(SnapshotTicketFares.created_at.desc())  # type: ignore[attr-defined]
            .limit(_FACT_ROWS)
        )
        for flights in rows.scalars().all():
            for leg in shape.legs_of(ticket.id):
                facts[str(leg.id)] = {**flights, **facts[str(leg.id)]}
    for leg in shape.legs:
        rows = await session.execute(
            select(SnapshotLegOffers.offers)  # type: ignore[call-overload]
            .where(SnapshotLegOffers.leg_id == leg.id)
            .order_by(SnapshotLegOffers.created_at.desc())  # type: ignore[attr-defined]
            .limit(_FACT_ROWS)
        )
        known = facts[str(leg.id)]
        for offers in rows.scalars().all():
            for option in offers if isinstance(offers, list) else []:
                if isinstance(option, dict) and isinstance(option.get("key"), str):
                    known.setdefault(option["key"], flight_facts(option))
    return facts


def _flight(leg_id: str, key: str, facts: Mapping[str, Any] | None) -> ComparedFlight:
    known = facts or {}
    return ComparedFlight(
        leg_id=uuid.UUID(leg_id),
        key=key,
        label=known.get("label") or label_from_key(key),
        departure_time=known.get("departure_time") or None,
        arrival_time=known.get("arrival_time") or None,
        duration_minutes=known.get("duration_minutes"),
        stops=known.get("stops"),
        carriers=known.get("carriers") or [],
    )


# --- The lines on the chart -------------------------------------------------------------


async def compared_sets(
    session: AsyncSession, trip_id: uuid.UUID, shape: TripShape, excluded: frozenset[str], search: str | None
) -> list[ComparedFlightsOut]:
    """The saved sets with the price each check found for them."""
    rows = [row for row in await compared_rows(session, trip_id) if is_drawn(row, shape, excluded)]
    if not rows or search is None:
        return []
    saved = {row.id: {flight["leg_id"]: flight for flight in row.flights} for row in rows}
    # Added before any list said when the flight flies: a later one may.
    timeless = any(not flight.get("departure_time") for flights in saved.values() for flight in flights.values())
    facts = await _facts(session, shape) if timeless else {}
    sets: list[ComparedFlightsOut] = []
    for row in rows:
        picks = picks_of(row)
        flights = []
        for leg in shape.legs:
            leg_id = str(leg.id)
            flight = saved[row.id][leg_id]
            known = flight if flight.get("departure_time") else facts[leg_id].get(flight["key"], flight)
            flights.append(_flight(leg_id, flight["key"], known))
        found = (await fares_of(session, _ticket_keys(shape, picks), search)).found
        sets.append(ComparedFlightsOut(id=row.id, slot=row.slot, flights=flights, prices=found))
    return sets


# --- What can be added --------------------------------------------------------------------


@dataclass(frozen=True)
class _Check:
    """What one check found for every ticket: picks key -> fare, for whole sets of flights only."""

    id: uuid.UUID
    at: datetime
    fares: dict[uuid.UUID, dict[str, Decimal]]

    def price(self, keys: Mapping[uuid.UUID, str]) -> Decimal | None:
        found = [self.fares[ticket].get(key) for ticket, key in keys.items()]
        return None if None in found else sum((fare for fare in found if fare is not None), Decimal(0))


def _whole(key: str, legs: int) -> bool:
    parts = key.split("|")
    return len(parts) == legs and OPEN not in parts and key not in ("", SEARCH)


async def _checks(session: AsyncSession, shape: TripShape, search: str) -> list[_Check]:
    """The checks that answered the trip's search on every ticket, newest first."""
    legs = {ticket.id: len(shape.legs_of(ticket.id)) for ticket in shape.tickets}
    rows = await session.execute(
        select(  # type: ignore[call-overload]
            SnapshotTicketFares.snapshot_id,
            SnapshotTicketFares.ticket_id,
            SnapshotTicketFares.created_at,
            SnapshotTicketFares.fares,
        )
        .where(SnapshotTicketFares.ticket_id.in_(legs))  # type: ignore[attr-defined]
        .order_by(SnapshotTicketFares.created_at.desc())  # type: ignore[attr-defined]
    )
    found: dict[uuid.UUID, _Check] = {}
    for snapshot_id, ticket_id, created_at, fares in rows.all():
        if fares.get(SEARCH) != ticket_search(search):
            continue
        at = created_at if created_at.tzinfo is not None else created_at.replace(tzinfo=UTC)
        check = found.setdefault(snapshot_id, _Check(snapshot_id, at, {}))
        check.fares[ticket_id] = {key: Decimal(fare) for key, fare in fares.items() if _whole(key, legs[ticket_id])}
    return [check for check in found.values() if check.fares.keys() == legs.keys()]


def _cheapest(lists: Sequence[Sequence[tuple[Decimal, Picks]]]) -> Iterator[tuple[Decimal, Picks]]:
    """One entry of each list, added up, from the lowest sum. Every list is sorted by price."""
    if not all(lists):
        return
    start = (0,) * len(lists)
    queue = [(sum((each[0][0] for each in lists), Decimal(0)), start)]
    seen = {start}
    while queue:
        price, at = heapq.heappop(queue)
        yield price, {leg: key for each, i in zip(lists, at, strict=True) for leg, key in each[i][1].items()}
        for which, each in enumerate(lists):
            following = (*at[:which], at[which] + 1, *at[which + 1 :])
            if following[which] < len(each) and following not in seen:
                seen.add(following)
                heapq.heappush(queue, (price - each[at[which]][0] + each[following[which]][0], following))


def _lists(
    shape: TripShape, check: _Check, chosen: Mapping[str, str], excluded: frozenset[str]
) -> list[list[tuple[Decimal, Picks]]]:
    """Each ticket's combinations in one check that keep to the flights chosen, cheapest first.

    Removed flights go here, before the tickets are put together: a cheap one would be in very many sums.
    """
    lists = []
    for ticket in shape.tickets:
        legs = shape.legs_of(ticket.id)
        kept = []
        for combination, fare in check.fares[ticket.id].items():
            keys = combination.split("|")
            picks = {str(leg.id): key for leg, key in zip(legs, keys, strict=True)}
            if all(picks.get(leg, key) == key for leg, key in chosen.items()) and not _off_ticket(legs, keys, excluded):
                kept.append((fare, picks))
        lists.append(sorted(kept, key=lambda entry: (entry[0], list(entry[1].values()))))
    return lists


async def options_for(
    session: AsyncSession,
    trip_id: uuid.UUID,
    shape: TripShape,
    excluded: frozenset[str],
    chosen: Mapping[str, str],
    now: datetime,
) -> ComparedFlightsOptions:
    """The sets of flights that have a fare from the last week, each at its newest."""
    search = (await current_searches(session, [trip_id]))[trip_id]
    checks = await _checks(session, shape, search)
    recent = [check for check in checks if check.at >= now - OFFERED_FOR]
    tracked = _tracked(shape)
    offered: dict[tuple[str, ...], tuple[Decimal, _Check]] = {}
    more = False
    for check in recent:
        taken = 0
        for price, picks in _cheapest(_lists(shape, check, chosen, excluded)):
            keys = tuple(picks[leg_id] for leg_id in tracked)
            if picks == tracked or keys in offered:
                continue
            if taken == MAX_OPTIONS:
                more = True
                break
            taken += 1
            offered[keys] = (price, check)
    fresh = now - KNOWN_FARE_AGE
    ranked = sorted(offered.items(), key=lambda item: (item[1][1].at < fresh, item[1][0], item[0]))
    options = []
    for keys, (price, check) in ranked[:MAX_OPTIONS]:
        by_ticket = _ticket_keys(shape, dict(zip(tracked, keys, strict=True)))
        first = min(each.at for each in checks if each.price(by_ticket) is not None)
        options.append(
            ComparedFlightsOption(
                keys=list(keys), price=price, check_id=check.id, priced_at=check.at, first_priced_at=first
            )
        )
    return ComparedFlightsOptions(
        legs=await _choices(session, shape, recent, excluded),
        options=options,
        more=more or len(ranked) > MAX_OPTIONS,
    )


async def _choices(
    session: AsyncSession, shape: TripShape, recent: Iterable[_Check], excluded: frozenset[str]
) -> list[ComparedFlightsLeg]:
    """Each leg's flights that are part of some priced set, by departure."""
    keys: dict[str, set[str]] = {str(leg.id): set() for leg in shape.legs}
    for check in recent:
        for ticket in shape.tickets:
            legs = shape.legs_of(ticket.id)
            for combination in check.fares[ticket.id]:
                picks = combination.split("|")
                if not _off_ticket(legs, picks, excluded):
                    for leg, key in zip(legs, picks, strict=True):
                        keys[str(leg.id)].add(key)
    facts = await _facts(session, shape)
    choices = []
    for leg_id, found in keys.items():
        flights = [_flight(leg_id, key, facts[leg_id].get(key)) for key in found]
        flights.sort(key=lambda flight: (flight.departure_time is None, flight.departure_time or "", flight.key))
        choices.append(ComparedFlightsLeg(leg_id=uuid.UUID(leg_id), flights=flights))
    return choices


# --- Changing them ---------------------------------------------------------------------------


async def add_set(
    session: AsyncSession, trip_id: uuid.UUID, shape: TripShape, excluded: frozenset[str], picks: Picks
) -> bool:
    """Draw a set of flights on the chart. False when it is there already. Commits nothing.

    The caller holds the trip's row, so nobody else takes the slot found free here.
    """
    if picks.keys() != _tracked(shape).keys() or picks == _tracked(shape) or _removed(shape, picks, excluded):
        raise OfferNotFound("Those flights can't be compared on this trip.")
    # A fare is also saved under names that are no flight, such as "-" for one not chosen yet.
    if not all(_whole(key, len(shape.legs_of(ticket))) for ticket, key in _ticket_keys(shape, picks).items()):
        raise OfferNotFound("Those flights can't be compared on this trip.")
    kept: list[TripComparedFlights] = []
    for row in await compared_rows(session, trip_id):
        if is_drawn(row, shape, excluded):
            kept.append(row)
        else:
            await session.delete(row)
    if any(picks_of(row) == picks for row in kept):
        return False
    free = _free_slot(row.slot for row in kept)
    search = (await current_searches(session, [trip_id]))[trip_id]
    if not (await fares_of(session, _ticket_keys(shape, picks), search)).found:
        raise OfferNotFound("No check has found a price for those flights together.")
    # The rows that went have to be gone before one takes their slot.
    await session.flush()
    session.add(TripComparedFlights(trip_id=trip_id, slot=free, flights=await _named(session, shape, picks)))
    return True


def _free_slot(taken: Iterable[int]) -> int:
    used: Collection[int] = set(taken)
    free = next((slot for slot in range(MAX_SETS) if slot not in used), None)
    if free is None:
        raise ComparedFlightsFull()
    return free


async def _named(session: AsyncSession, shape: TripShape, picks: Mapping[str, str]) -> list[dict[str, Any]]:
    facts = await _facts(session, shape)
    return [_flight(leg, key, facts[leg].get(key)).model_dump(mode="json") for leg, key in picks.items()]


async def track_set(session: AsyncSession, row: TripComparedFlights, shape: TripShape, now: datetime) -> None:
    """Make a compared set the trip's picks; the flights picked until now take its place on the chart. No commit.

    They are a new set there, so the same request again finds nothing to track instead of swapping back.
    """
    before = _tracked(shape)
    flights = {flight["leg_id"]: flight for flight in row.flights}
    whole = {leg: key for leg, key in before.items() if key is not None}
    others = [picks_of(other) for other in await compared_rows(session, row.trip_id) if other.id != row.id]
    slot, trip_id = row.slot, row.trip_id
    await session.delete(row)
    await session.flush()
    # The cheapest flights of each day are no set of their own, and a hidden line may hold these flights already.
    if len(whole) == len(before) and whole not in others:
        session.add(TripComparedFlights(trip_id=trip_id, slot=slot, flights=await _named(session, shape, whole)))
    for leg in shape.legs:
        flight = flights[str(leg.id)]
        leg.picked_key = flight["key"]
        leg.picked_label = str(flight.get("label") or label_from_key(flight["key"]))[:200]
        leg.picked_at = now
