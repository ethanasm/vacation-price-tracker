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

import uuid
from collections.abc import Iterable, Mapping, Sequence
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.ita_matrix import MatrixSolution
from app.models.snapshot_ticket import SnapshotTicketFares
from app.schemas.trip import FlightOffer
from app.services.ticket_pricing import LegOption, TicketPrice, honors_picks, round_trip_pairs
from app.services.trip_legs import TripShape, picks_key

Fares = dict[str, str]
OPEN = "-"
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


def _lowest(pairs: Iterable[tuple[str, Decimal]]) -> Fares:
    return merge_fares(*({key: str(fare)} for key, fare in pairs))


def one_way_fares(options: Iterable[LegOption]) -> Fares:
    return _lowest((o["key"], Decimal(o["price"])) for o in options)


def removed_returns(excluded_flight_keys: Iterable[str]) -> dict[str, set[str]]:
    """Outbound key -> the returns the user removed with it (``f1:<out>|<ret>``)."""
    removed: dict[str, set[str]] = {}
    for key in excluded_flight_keys:
        out, sep, ret = key.removeprefix("f1:").partition("|")
        if key.startswith("f1:") and sep and ret != "rt":
            removed.setdefault(out, set()).add(ret)
    return removed


def outbound_fares(options: Iterable[LegOption], removed: Mapping[str, set[str]]) -> Fares:
    """Each outbound with the return open, from Google's outbound list.

    That price is the cheapest return's, whichever it is, so an outbound with a
    removed return is left out. So is every outbound of a trip that filters by
    airline: the caller passes no options then.
    """
    return _lowest((f"{o['key']}|{OPEN}", Decimal(o["price"])) for o in options if o["key"] not in removed)


def return_fares(outbound: str, returns: Iterable[LegOption], removed: Mapping[str, set[str]]) -> Fares:
    """One outbound with each return listed for it, and with the return open."""
    gone = removed.get(outbound, set())
    pairs: list[tuple[str, Decimal]] = []
    for option in returns:
        pairs.append((f"{outbound}|{option['key']}", Decimal(option["price"])))
        if option["key"] not in gone:
            pairs.append((f"{outbound}|{OPEN}", Decimal(option["price"])))
    return _lowest(pairs)


def combination_fares(offers: Sequence[FlightOffer], removed: Mapping[str, set[str]]) -> Fares:
    """Every pair Skiplagged or Kiwi priced, and each outbound with the return open."""
    pairs: list[tuple[str, Decimal]] = []
    for _, _, price, out, ret in round_trip_pairs(offers):
        pairs.append((f"{out}|{ret}", price))
        if ret not in removed.get(out, set()):
            pairs.append((f"{out}|{OPEN}", price))
    return _lowest(pairs)


def solution_fares(solutions: Sequence[MatrixSolution], picks: Sequence[str | None]) -> Fares:
    """The fares of one Matrix search made with ``picks`` pinned.

    A search with two or more legs open on a trip of three or more can list a
    combination well above what Matrix asks for it directly ($4,585 against
    $3,462 on SFO-FCO-ATH-SFO, 2026-12-29), so only the searched question's own
    price is kept from those. Two-flight trips, and searches with at most one
    leg open, matched in every combination compared.
    """
    counted = [s for s in solutions if honors_picks(s, picks)]
    pairs = [(join_picks(picks), s.total) for s in counted]
    open_legs = sum(1 for pick in picks if pick is None)
    if open_legs <= 1 or len(picks) == 2:
        for solution in counted:
            keys = [leg.key for leg in solution.legs]
            pairs.append((join_picks(keys), solution.total))
            if len(picks) == 2 and open_legs == 2:
                pairs += [(f"{keys[0]}|{OPEN}", solution.total), (f"{OPEN}|{keys[1]}", solution.total)]
    return _lowest(pairs)


def with_ticket_price(fares: Mapping[str, str], price: TicketPrice) -> Fares:
    """The fares, with the check's own answer for its picks, and its cheapest price for no picks."""
    own = dict(fares)
    if price.cheapest_price is not None:
        own[""] = str(price.cheapest_price)
    if price.price is not None:
        own[price.picks_key] = str(price.price)
    return own


async def current_fares(session: AsyncSession, shape: TripShape) -> dict[uuid.UUID, Decimal]:
    """What each earlier check found for the trip's current picks: snapshot id -> flight price.

    A snapshot is listed only when it holds a fare for every live ticket.
    """
    total: dict[uuid.UUID, Decimal] | None = None
    for ticket in shape.tickets:
        fare = SnapshotTicketFares.fares[picks_key(shape.legs_of(ticket.id))].as_string()  # type: ignore[index]
        rows = await session.execute(
            select(SnapshotTicketFares.snapshot_id, fare).where(  # type: ignore[call-overload]
                SnapshotTicketFares.ticket_id == ticket.id, fare.is_not(None)
            )
        )
        found = {snapshot_id: Decimal(value).quantize(_CENTS) for snapshot_id, value in rows.all()}
        total = (
            found if total is None else {sid: total[sid] + price for sid, price in found.items() if sid in total}
        )
    return total or {}
