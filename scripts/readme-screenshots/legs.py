"""Give the seeded round trips the saved flights and prices of today's checks.

``seed.py`` writes each day's flights as whole round trips. A trip checked today
also has a list for each flight and one price for the ticket, which the trip page
reads: its flights are picked one by one. Run after ``seed.py``, against the same
throwaway database: ``python legs.py <output-json>``.
"""

from __future__ import annotations

import asyncio
import json
import sys
import uuid
from datetime import timedelta
from decimal import Decimal

import app.models  # noqa: F401  (registers every table on the metadata)
from app.db.session import AsyncSessionLocal, async_engine
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs
from app.schemas.trip import FlightItinerary
from app.services.offers import _keyed_flight_offer
from app.services.searchapi_sweep import flight_facts
from app.services.ticket_fares import SEARCH, _prefs, search_digest, ticket_search
from app.services.ticket_pricing import _leg_key, _option, build_board
from app.services.trip_legs import ensure_trip_legs, flight_basis_key, picks_key
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

# Trips where the traveler picked the first round trip seed.py lists; the others have no pick.
PICKED = {"lisbon": True, "tokyo": False, "chicago": True, "maui": False}

Pair = tuple[FlightItinerary, FlightItinerary, Decimal]


def round_trips(snapshot: PriceSnapshot) -> list[Pair]:
    offers = [_keyed_flight_offer(raw, i, {}) for i, raw in enumerate(snapshot.raw_data["flights"]["data"])]
    return [(o.itineraries[0], o.itineraries[1], o.price) for o in offers if o is not None]


def found(outbound: int, inbound: int, day: int) -> bool:
    """Whether the day's sweep got to these flights: some are first found later, some miss a few days."""
    if outbound == inbound == 1:
        return day >= 5
    return not (outbound == inbound == 2 and 9 <= day <= 11)


async def add_legs(session: AsyncSession, trip: Trip, picked: bool) -> None:
    shape = await ensure_trip_legs(session, trip)
    [ticket], (out, back) = shape.tickets, shape.legs
    prefs = (await session.execute(select(TripFlightPrefs).where(TripFlightPrefs.trip_id == trip.id))).scalars().first()
    question = ticket_search(search_digest(trip.adults, _prefs(prefs)))
    snapshots = (
        (
            await session.execute(
                select(PriceSnapshot).where(PriceSnapshot.trip_id == trip.id).order_by(PriceSnapshot.created_at)
            )
        )
        .scalars()
        .all()
    )
    first_check = snapshots[0].created_at
    if picked:
        outbound, inbound, _ = round_trips(snapshots[-1])[0]
        for leg, flights in ((out, outbound), (back, inbound)):
            leg.picked_key = _leg_key(flights)
            leg.picked_label = " + ".join(str(segment.flight_number) for segment in flights.segments)
            leg.picked_at = first_check
    ticket.created_at = first_check - timedelta(hours=1)
    basis = flight_basis_key(shape)

    for day, snapshot in enumerate(snapshots):
        rows = round_trips(snapshot)
        outbounds = build_board([_option(o, p, "from", {}) for o, _, p in rows], keep=None, excluded=frozenset())
        chosen = out.picked_key or outbounds[0]["key"]
        own_return, price = next((r, p) for o, r, p in rows if _leg_key(o) == chosen)
        returns = build_board(
            [
                _option(r, price if r is own_return else price + 40 + 35 * i, "total", {"0": chosen})
                for i, (_, r, _) in enumerate(rows)
            ],
            keep=None,
            excluded=frozenset(),
        )
        for board, key in ((outbounds, chosen), (returns, _leg_key(own_return))):
            next(option for option in board if option["key"] == key)["priced"] = True
        snapshot.flight_basis_key = basis
        snapshot.flight_price = price
        snapshot.total_price = price + (snapshot.hotel_price or 0)
        ids = {"snapshot_id": snapshot.id, "trip_id": trip.id, "created_at": snapshot.created_at}
        picks = picks_key([out, back])
        mixed = {
            f"{_leg_key(a)}|{_leg_key(b)}": str((p + q) / 2 + (0 if i == j else 55))
            for i, (a, _, p) in enumerate(rows)
            for j, (_, b, q) in enumerate(rows)
            if found(i, j, day)
        }
        session.add(
            SnapshotTicketPrice(
                **ids,
                ticket_id=ticket.id,
                price=price,
                basis="picked" if picked else "cheapest",
                picks_key=picks,
                cheapest_price=Decimal(outbounds[0]["price"]),
                provider="searchapi",
                status="ok",
            )
        )
        session.add(
            SnapshotTicketFares(
                **ids,
                ticket_id=ticket.id,
                flights={option["key"]: flight_facts(option) for option in (*outbounds, *returns)},
                fares={
                    **mixed,
                    SEARCH: question,
                    **{f"{chosen}|{option['key']}": option["price"] for option in returns},
                    picks: str(price),
                    **{f"{option['key']}|-": option["price"] for option in outbounds},
                },
            )
        )
    newest = {"snapshot_id": snapshots[-1].id, "trip_id": trip.id, "created_at": snapshots[-1].created_at}
    session.add(SnapshotLegOffers(**newest, leg_id=out.id, offers=outbounds))
    session.add(SnapshotLegOffers(**newest, leg_id=back.id, offers=returns))


async def main(seed_path: str) -> None:
    if async_engine.url.database != "vpt_readme":
        raise SystemExit("legs.py only writes to the vpt_readme database")
    with open(seed_path, encoding="utf-8") as handle:
        ids = json.load(handle)["ids"]
    async with AsyncSessionLocal() as session:
        for key, picked in PICKED.items():
            trip = await session.get(Trip, uuid.UUID(ids[key]))
            assert trip is not None
            await add_legs(session, trip, picked)
        # The page asks for its trips twice at once, and both would make the legs a trip has none of.
        for trip in (await session.execute(select(Trip))).scalars().all():
            await ensure_trip_legs(session, trip)
        await session.commit()
    await async_engine.dispose()


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
