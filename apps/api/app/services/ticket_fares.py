"""The fares a price check found for every combination of a ticket's flights.

A check prices the picked flights, but its searches list many more. Their
fares are saved by picks key (``trip_legs.picks_key``: leg pick keys joined by
``|``, ``-`` for an open leg, "" for no picks), so when the picks change, the
earlier checks can be priced for the new ones (:func:`current_fares`).

Every fare is one a provider listed for exactly those flights, or, with a leg
open, the cheapest it listed with the picked ones. A combination no search
listed has no entry: nothing is estimated.
"""

from __future__ import annotations

import hashlib
import json
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.snapshot_ticket import SnapshotTicketFares
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs
from app.services.ticket_pricing import TicketPrice
from app.services.trip_legs import ONE_TICKET_MARK, SEARCHAPI_MARK, TripShape, picks_key

Fares = dict[str, str]
OPEN = "-"
PRICING_MARKS = (ONE_TICKET_MARK, SEARCHAPI_MARK)
# The entry that names the search a saved row answers; no picks key looks like it.
SEARCH = "search"
# The flight settings that decide which fare prices a ticket.
FARE_SETTINGS = ("include_basic_fares", "include_agency_fares")
_CENTS = Decimal("0.01")


def join_picks(picks: Sequence[str | None]) -> str:
    return "|".join(pick or OPEN for pick in picks) if any(picks) else ""


def merge_fares(*parts: Mapping[str, str]) -> Fares:
    """All the entries, each at the lowest fare listed for it."""
    merged: Fares = {}
    for part in parts:
        for key, fare in part.items():
            if key not in merged or Decimal(fare) < Decimal(merged[key]):
                merged[key] = fare
    return merged


def with_ticket_price(fares: Mapping[str, str], price: TicketPrice) -> Fares:
    """The fares, with the check's own answer for its picks."""
    return dict(fares) if price.price is None else {**fares, price.picks_key: str(price.price)}


# --- One row, one search -------------------------------------------------------------


def search_digest(adults: int, prefs: Mapping[str, Any]) -> str:
    """What the fares were asked for besides the flights: the party, cabin, stops and airlines.

    An edit to any of them keeps the ticket and its picks, so the fares carry
    this and are read, and added to, only for the same search.
    """
    search = {
        "adults": adults,
        "cabin": prefs.get("cabin") or "economy",
        "stops": [prefs.get("stops_mode") or "any", prefs.get("max_stops")],
        "airlines": sorted(str(code).upper() for code in prefs.get("airlines") or []),
        # Named only when on, so searches saved before these settings existed still match.
        **{name: True for name in FARE_SETTINGS if prefs.get(name)},
    }
    return hashlib.sha256(json.dumps(search, sort_keys=True).encode()).hexdigest()[:16]


def ticket_search(search: str) -> str:
    """The search a ticket's fares answer: the trip's, marked with the source of its prices."""
    return f"{search}{SEARCHAPI_MARK}"


def add_fares(row: Mapping[str, str], fares: Mapping[str, str], search: str) -> Fares | None:
    """A saved row with more fares, or None when the row answers another search."""
    if row.get(SEARCH, search) != search:
        return None
    known = {key: fare for key, fare in row.items() if key != SEARCH}
    return {**merge_fares(known, fares), SEARCH: search}


async def current_searches(session: AsyncSession, trip_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, str]:
    """Each trip's search as it is now, as the worker's ``load_trip_details`` reads it."""
    if not trip_ids:
        return {}
    rows = await session.execute(
        select(Trip.id, Trip.adults, TripFlightPrefs)
        .outerjoin(TripFlightPrefs, TripFlightPrefs.trip_id == Trip.id)  # type: ignore[arg-type]
        .where(Trip.id.in_(trip_ids))  # type: ignore[attr-defined]
    )
    return {trip_id: search_digest(adults, _prefs(prefs)) for trip_id, adults, prefs in rows.all()}


def _prefs(prefs: TripFlightPrefs | None) -> dict[str, Any]:
    if prefs is None:
        return {}
    return {
        "cabin": prefs.cabin.value,
        "stops_mode": prefs.stops_mode.value,
        "max_stops": prefs.max_stops,
        "airlines": prefs.airlines,
        **{name: getattr(prefs, name) for name in FARE_SETTINGS},
    }


@dataclass(frozen=True)
class CurrentFares:
    """What the earlier checks found for the trip's current picks.

    ``fares`` is snapshot id -> flight price, None for a check that priced
    these tickets and did not find the picks. ``other_search`` names the checks
    of these tickets that answered another search (fewer travelers, another
    cabin), whatever picks they were made for. A check in neither priced other
    tickets, or is older than the saved fares.
    """

    fares: Mapping[uuid.UUID, Decimal | None] = field(default_factory=dict)
    other_search: Mapping[uuid.UUID, str] = field(default_factory=dict)
    # The trip's search as it is now (``search_digest``).
    search: str | None = None

    @property
    def found(self) -> dict[uuid.UUID, Decimal]:
        return {sid: fare for sid, fare in self.fares.items() if fare is not None}

    def key_of(self, snapshot_id: uuid.UUID, basis_key: str | None) -> str | None:
        """The check's basis key, told apart when it answered another search for the same flights."""
        other = self.other_search.get(snapshot_id)
        return basis_key if other is None or basis_key is None else f"{basis_key}:{other}"


async def current_fares(session: AsyncSession, shape: TripShape) -> CurrentFares:
    if not shape.tickets:
        return CurrentFares()
    trip_id = shape.tickets[0].trip_id
    search = (await current_searches(session, [trip_id]))[trip_id]
    return await fares_of(session, {t.id: picks_key(shape.legs_of(t.id)) for t in shape.tickets}, search)


async def fares_of(session: AsyncSession, picks: Mapping[uuid.UUID, str], search: str) -> CurrentFares:
    """What every check found for one picks key on each of a trip's tickets, added up."""
    total: dict[uuid.UUID, Decimal | None] | None = None
    other: dict[uuid.UUID, str] = {}
    for ticket_id, key in picks.items():
        fare = SnapshotTicketFares.fares[key].as_string()  # type: ignore[index]
        asked = SnapshotTicketFares.fares[SEARCH].as_string()  # type: ignore[index]
        rows = await session.execute(
            select(SnapshotTicketFares.snapshot_id, fare, asked).where(  # type: ignore[call-overload]
                SnapshotTicketFares.ticket_id == ticket_id
            )
        )
        found: dict[uuid.UUID, Decimal | None] = {}
        for sid, value, answered in rows.all():
            # A ticket that failed outright names no search, and found nothing.
            if answered not in (None, ticket_search(search)):
                other[sid] = answered
            else:
                found[sid] = None if value is None else Decimal(value).quantize(_CENTS)
        if total is None:
            total = found
        else:
            total = {sid: _plus(total[sid], price) for sid, price in found.items() if sid in total}
    return CurrentFares({sid: fare for sid, fare in (total or {}).items() if sid not in other}, other, search)


@dataclass(frozen=True)
class CheckAnswer:
    """What one check says about a trip's flights as they are now."""

    #: It asked for the trip's travelers, cabin, stops, airlines and fares, as far as is known.
    same_search: bool
    #: The flight price it found for the current picks. None when it didn't look all of them up.
    fare: Decimal | None


async def fares_of_checks(
    session: AsyncSession, asked: Mapping[uuid.UUID, tuple[TripShape, str]]
) -> dict[uuid.UUID, CheckAnswer]:
    """:func:`current_fares` for one check of each of many trips: snapshot id -> the trip's tickets and search."""
    rows = await session.execute(
        select(SnapshotTicketFares.snapshot_id, SnapshotTicketFares.ticket_id, SnapshotTicketFares.fares).where(  # type: ignore[call-overload]
            SnapshotTicketFares.snapshot_id.in_(asked)
        )
    )
    saved = {(snapshot_id, ticket_id): fares for snapshot_id, ticket_id, fares in rows.all()}
    answers: dict[uuid.UUID, CheckAnswer] = {}
    for snapshot_id, (shape, search) in asked.items():
        tickets = [(saved.get((snapshot_id, ticket.id), {}), ticket) for ticket in shape.tickets]
        same = all(fares.get(SEARCH) in (None, ticket_search(search)) for fares, _ in tickets)
        found = [fares.get(picks_key(shape.legs_of(ticket.id))) for fares, ticket in tickets]
        whole = same and bool(found) and None not in found
        fare = sum((Decimal(each) for each in found if each), Decimal(0)).quantize(_CENTS) if whole else None
        answers[snapshot_id] = CheckAnswer(same, fare)
    return answers


async def fares_since(
    session: AsyncSession, ticket_id: uuid.UUID, search: str | None, since: datetime
) -> dict[str, Decimal]:
    """Every fare looked up for a ticket since then, each at its newest, for the trip's ``search`` alone."""
    if search is None:
        return {}
    rows = await session.execute(
        select(SnapshotTicketFares.fares)  # type: ignore[call-overload]
        .where(SnapshotTicketFares.ticket_id == ticket_id, SnapshotTicketFares.created_at >= since)
        .order_by(SnapshotTicketFares.created_at)  # type: ignore[arg-type]
    )
    known: dict[str, Decimal] = {}
    for fares in rows.scalars().all():
        if fares.get(SEARCH) == ticket_search(search):
            known |= {key: Decimal(fare).quantize(_CENTS) for key, fare in fares.items() if key != SEARCH}
    return known


def _plus(a: Decimal | None, b: Decimal | None) -> Decimal | None:
    return None if a is None or b is None else a + b


async def _searches(session: AsyncSession, snapshot_id: uuid.UUID) -> dict[uuid.UUID, str]:
    """Each ticket's search in one check, where it is known."""
    rows = await session.execute(
        select(SnapshotTicketFares.ticket_id, SnapshotTicketFares.fares[SEARCH].as_string()).where(  # type: ignore[index]
            SnapshotTicketFares.snapshot_id == snapshot_id
        )
    )
    return {ticket_id: value for ticket_id, value in rows.all() if value is not None}


async def same_search(session: AsyncSession, first: uuid.UUID, second: uuid.UUID) -> bool:
    """Whether two checks asked for the same travelers, cabin, stops and airlines, as far as is known.

    And priced each ticket the same way: before and after a change of how
    tickets are priced (``PRICING_MARKS``) are two different questions.
    """
    before, after = await _searches(session, first), await _searches(session, second)
    if len({value.removesuffix(ONE_TICKET_MARK) for value in (*before.values(), *after.values())}) > 1:
        return False
    return all(before[ticket] == after[ticket] for ticket in before.keys() & after.keys())


async def repriced_since(session: AsyncSession, before: uuid.UUID, now: uuid.UUID) -> bool:
    """Whether ``now`` prices tickets another way than ``before``, an earlier check, did.

    That is a round trip priced as one ticket, or any ticket priced through
    SearchApi. A ``before`` without saved fares is older than they are, so
    older than both.
    """
    old, new = await _searches(session, before), await _searches(session, now)
    marks = {mark for mark in PRICING_MARKS if any(v.endswith(mark) for v in new.values())}
    return bool(marks) and not any(v.endswith(mark) for mark in marks for v in old.values())
