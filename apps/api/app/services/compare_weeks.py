"""Find the cheapest dates for a round trip in a window, then price the best few for real.

Two steps. Price calendars give a rough price for every departure day, each
marked as an estimate. Then the cheapest few are priced the way a tracked trip
is: real flights, who sells them under the trip's fare rules
(``searchapi_pricing``), and the hotel for the nights those flights leave.
Only these can be tracked, and they are ranked again by what they really cost.

``compare`` never spends past its limit, which counts every request sent,
repeats included. What goes wrong with one date or one search leaves the
others standing. At most eight searches run at once: five flight calendars
beside three hotel calendars.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal, Protocol

from pydantic import BaseModel, Field

from app.clients.searchapi import (
    PROVIDER_NAME,
    FlightList,
    FlightQuery,
    HotelSeller,
    SearchApiError,
    Searches,
    SellerList,
    ticket_query,
)
from app.core.errors import AppError
from app.schemas.hotel_search import HotelSearchResult
from app.services.compare_dates import Block, Stay, Window
from app.services.fare_rules import Fare, FareRule
from app.services.offers import hotel_name_key
from app.services.searchapi_pricing import PricedTicket, price_ticket

logger = logging.getLogger(__name__)

#: Weeks priced for real.
WEEKS = 3
#: Hotels sampled for the estimate when the traveler names none.
SAMPLE_HOTELS = 3
#: Requests one comparison may send, repeats included. A 60-day window takes 9 for the calendars with a
#: hotel, then 4 or 5 a week.
SEARCHES_WITH_HOTEL = 25
SEARCHES_FLIGHTS_ONLY = 18
#: The fewest a week can be priced with: two flight lists and the sellers, then the hotel.
FLIGHT_SEARCHES = 3
#: Weeks that leave closer together than this are nearly the same one, so they go to the back of the line.
DAYS_APART = 3
SECONDS = 150.0

Estimate = Literal["estimated", "no_flights", "unknown"]
WeekStatus = Literal["checking", "verified", "unavailable"]
Reason = Literal["no_fare", "no_hotel", "impossible_stay", "failed", "timed_out"]
#: Why a comparison ended early: a spending limit, the clock, or a source that did not answer.
Stopped = Literal["limit", "timed_out", "failed"]


class HotelWish(BaseModel):
    """A named hotel (``token``), or any in ``city`` with at least ``min_stars``."""

    city: str
    token: str | None = None
    name: str | None = None
    min_stars: int | None = None
    rooms: int = 1
    adults_per_room: int = 2


class WeekSearch(BaseModel):
    """What the traveler asks for. Two that are equal have the same answer."""

    origin: str
    destination: str
    first_day: date
    last_day: date
    nights: int
    adults: int = 1
    cabin: str = "economy"
    max_stops: str | None = None
    airlines: list[str] = Field(default_factory=list)
    include_basic: bool = False
    include_agencies: bool = False
    hotel: HotelWish | None = None

    @property
    def window(self) -> Window:
        return Window(self.first_day, self.last_day, self.nights)

    @property
    def searches(self) -> int:
        return SEARCHES_WITH_HOTEL if self.hotel else SEARCHES_FLIGHTS_ONLY

    def query(self, stay: Stay) -> FlightQuery:
        legs = [(self.origin, self.destination, stay.depart), (self.destination, self.origin, stay.back)]
        return ticket_query(
            "round_trip",
            legs,
            adults=self.adults,
            cabin=self.cabin,
            max_stops=self.max_stops,
            airlines=self.airlines,
            exclude_basic=not self.include_basic,
        )


class Day(BaseModel):
    """A departure day's rough price for the whole party. An unknown price stays None, never a guess."""

    depart: date
    back: date
    flights: Decimal | None = None
    hotel: Decimal | None = None
    total: Decimal | None = None
    status: Estimate = "unknown"


class SampledHotel(BaseModel):
    token: str
    name: str


class HotelStay(BaseModel):
    """A hotel priced for the nights the flights leave, in local dates."""

    token: str
    name: str
    key: str | None
    check_in: date
    check_out: date
    nights: int
    rooms: int
    seller: str
    #: One room for the whole stay, which SearchApi prices. ``total`` is this times the rooms.
    room_total: Decimal
    total: Decimal


class Week(BaseModel):
    """One of the best dates. Trackable only when ``verified``."""

    depart: date
    back: date
    status: WeekStatus = "checking"
    reason: Reason | None = None
    flights: Decimal | None = None
    fare: Fare | None = None
    #: The outbound and return flights, as a trip's picks name them.
    picks: list[str] = Field(default_factory=list)
    #: The same flights, as the boards show them.
    legs: list[dict[str, Any]] = Field(default_factory=list)
    hotel: HotelStay | None = None
    total: Decimal | None = None
    checked_at: datetime | None = None


class Comparison(BaseModel):
    """What is known so far. Complete in itself at every step, so a page can open on any of them."""

    provider: str = PROVIDER_NAME
    days: list[Day] = Field(default_factory=list)
    #: The hotels behind the estimates: a sample, unless the traveler named one.
    hotels: list[SampledHotel] = Field(default_factory=list)
    weeks: list[Week] = Field(default_factory=list)
    searches: int = 0
    done: bool = False
    stopped: Stopped | None = None

    @property
    def verified(self) -> list[Week]:
        return [week for week in self.weeks if week.status == "verified"]


class Source(Protocol):
    async def list_flights(self, query: FlightQuery, token: str | None = None) -> FlightList: ...

    async def list_sellers(self, query: FlightQuery, token: str) -> SellerList: ...

    async def flight_calendar(self, query: FlightQuery, block: Block) -> dict[tuple[date, date], Decimal | None]: ...

    async def hotel_calendar(
        self, *, hotel_id: str, first: date, last: date, nights: int, adults: int
    ) -> dict[date, Decimal]: ...

    async def search_hotels(
        self, *, city: str, checkin: str, checkout: str, adults: int, min_stars: int | None, sort: str
    ) -> HotelSearchResult: ...

    async def list_hotel_sellers(
        self, *, hotel_id: str, checkin: str, checkout: str, adults: int
    ) -> list[HotelSeller]: ...


OnChange = Callable[[Comparison], Awaitable[None]]


async def _ignore(_: Comparison) -> None:
    return None


def rank_days(days: Sequence[Day], *, hotel: bool) -> list[Day]:
    """The days worth pricing, best first: cheapest, and spread out before neighbours.

    With a hotel, a day whose hotel price is unknown comes after every day whose total is known.
    """
    priced = [day for day in days if day.flights is not None]
    by_price = sorted(priced, key=lambda d: (d.total is None and hotel, d.total or d.flights, d.depart))
    first: list[Day] = []
    for day in by_price:
        if all(abs((day.depart - other.depart).days) >= DAYS_APART for other in first):
            first.append(day)
    return first + [day for day in by_price if day not in first]


def hotel_nights(outbound: dict[str, Any], back: dict[str, Any]) -> tuple[date, date] | None:
    """Check-in on the local day the flight lands, check-out on the local day the return leaves.

    None when that leaves no night, or a time is missing.
    """
    try:
        lands = datetime.fromisoformat(outbound["arrival_time"])
        leaves = datetime.fromisoformat(back["departure_time"])
    except ValueError:
        return None
    return (lands.date(), leaves.date()) if lands.date() < leaves.date() else None


class _Run:
    def __init__(self, search: WeekSearch, make_source: Callable[[Searches], Source], on_change: OnChange) -> None:
        self.search, self.make_source, self.on_change = search, make_source, on_change
        self.budget = Searches(search.searches)
        self.source = make_source(self.budget)
        self.found = Comparison(days=[Day(depart=s.depart, back=s.back) for s in search.window.stays()])
        #: Each sampled hotel's price for one room, by check-in day.
        self.hotel_prices: dict[str, dict[date, Decimal]] = {}

    async def changed(self) -> None:
        self.found.searches = self.budget.used
        await self.on_change(self.found)

    async def attempt[T](self, search: Awaitable[T]) -> T | None:
        """The answer, or None when it failed. A spending limit also stops what has not started."""
        try:
            return await search
        except SearchApiError as exc:
            logger.info(
                "One search of a comparison failed",
                extra={"event": "comparison.search_failed", "error_type": type(exc).__name__},
            )
        except AppError:
            self.found.stopped = "limit"
        return None

    # -- estimates ------------------------------------------------------------

    async def estimate(self) -> None:
        await asyncio.gather(self._flight_estimates(), self._hotel_estimates())

    async def _flight_estimates(self) -> None:
        async def one(block: Block) -> bool:
            query = self.search.query(Stay(block.depart_from, block.return_from))
            prices = await self.attempt(self.source.flight_calendar(query, block))
            if prices is None:
                return False
            for day in self.found.days:
                if (day.depart, day.back) in prices:
                    day.flights = prices[day.depart, day.back]
                    day.status = "no_flights" if day.flights is None else "estimated"
            self._add_up()
            await self.changed()
            return True

        answered = await asyncio.gather(*(one(block) for block in self.search.window.blocks()))
        if not any(answered) and self.found.stopped is None:
            self.found.stopped = "failed"

    async def _hotel_estimates(self) -> None:
        wish = self.search.hotel
        if wish is None:
            return
        self.found.hotels = await self._sample(wish)

        async def one(hotel: SampledHotel) -> None:
            prices = await self.attempt(
                self.source.hotel_calendar(
                    hotel_id=hotel.token,
                    first=self.search.first_day,
                    last=self.search.last_day,
                    nights=self.search.nights,
                    adults=wish.adults_per_room,
                )
            )
            if prices:
                self.hotel_prices[hotel.token] = prices
                self._add_up()
                await self.changed()

        await asyncio.gather(*(one(hotel) for hotel in self.found.hotels))

    async def _sample(self, wish: HotelWish) -> list[SampledHotel]:
        """The named hotel, or the cheapest few that fit, listed for a stay in the middle of the window."""
        if wish.token is not None:
            return [SampledHotel(token=wish.token, name=wish.name or "")]
        stays = list(self.search.window.stays())
        middle = stays[len(stays) // 2]
        listed = await self.attempt(
            self.source.search_hotels(
                city=wish.city,
                checkin=middle.depart.isoformat(),
                checkout=middle.back.isoformat(),
                adults=wish.adults_per_room,
                min_stars=wish.min_stars,
                sort="price",
            )
        )
        fits = [h for h in listed.hotels if (h.star_rating or 0) >= (wish.min_stars or 0)] if listed else []
        return [SampledHotel(token=h.id, name=h.name) for h in fits[:SAMPLE_HOTELS]]

    def _add_up(self) -> None:
        wish = self.search.hotel
        for day in self.found.days:
            if wish is None:
                day.total = day.flights
                continue
            rooms = [prices[day.depart] for prices in self.hotel_prices.values() if day.depart in prices]
            day.hotel = min(rooms) * wish.rooms if rooms else None
            day.total = day.flights + day.hotel if day.flights is not None and day.hotel is not None else None

    # -- real prices ----------------------------------------------------------

    async def verify(self) -> None:
        line = rank_days(self.found.days, hotel=self.search.hotel is not None)
        least = FLIGHT_SEARCHES + (self.search.hotel is not None)
        while line and self.found.stopped is None:
            missing = WEEKS - len(self.found.verified)
            count = min(missing, len(line), self.budget.left // least)
            if count <= 0:
                break
            batch, line = line[:count], line[count:]
            # An equal share each, so one date that takes many searches cannot use up another's.
            share = self.budget.left // count
            weeks = [Week(depart=day.depart, back=day.back) for day in batch]
            self.found.weeks += weeks
            await self.changed()
            await asyncio.gather(*(self._verify(week, Searches(share, self.budget)) for week in weeks))
        self._order()

    async def _verify(self, week: Week, searches: Searches) -> None:
        source = self.make_source(searches)
        week.reason = await self._price(week, source)
        week.status = "unavailable" if week.reason else "verified"
        week.checked_at = datetime.now(UTC)
        self._order()
        await self.changed()

    async def _price(self, week: Week, source: Source) -> Reason | None:
        """Fill in the week's real prices; returns why not when it has none."""
        rule = FareRule(self.search.include_basic, self.search.include_agencies)
        query = self.search.query(Stay(week.depart, week.back))
        ticket: PricedTicket | None = await self.attempt(
            price_ticket(source, query, [None, None], positions=[0, 1], rule=rule, open_lookups=2)
        )
        if ticket is None:
            return "failed"
        if ticket.price.status != "ok" or ticket.price.price is None:
            return "no_fare" if ticket.price.status == "no_fare" else "failed"
        legs = [next(o for o in board if o["key"] == key) for board, key in zip(ticket.boards, ticket.priced_keys, strict=True)]
        stay = hotel_nights(*legs)
        if stay is None:
            return "impossible_stay"
        if self.search.hotel is not None:
            week.hotel = await self._price_hotel(self.search.hotel, week.depart, stay, source)
            if week.hotel is None:
                return "no_hotel"
        week.flights, week.fare, week.picks, week.legs = ticket.price.price, ticket.fare, list(ticket.priced_keys), legs
        week.total = week.flights + (week.hotel.total if week.hotel else 0)
        return None

    async def _price_hotel(
        self, wish: HotelWish, depart: date, stay: tuple[date, date], source: Source
    ) -> HotelStay | None:
        """The cheapest estimated hotel that someone sells for these nights and guests."""

        def estimated(hotel: SampledHotel) -> tuple[bool, Decimal]:
            price = self.hotel_prices.get(hotel.token, {}).get(depart)
            return price is None, price or Decimal(0)

        check_in, check_out = stay
        for hotel in sorted(self.found.hotels, key=estimated):
            sellers = await self.attempt(
                source.list_hotel_sellers(
                    hotel_id=hotel.token,
                    checkin=check_in.isoformat(),
                    checkout=check_out.isoformat(),
                    adults=wish.adults_per_room,
                )
            )
            offer = next((s for s in sellers or [] if not s.too_small(wish.adults_per_room)), None)
            if offer is not None:
                return HotelStay(
                    token=hotel.token,
                    name=hotel.name,
                    key=hotel_name_key(hotel.name),
                    check_in=check_in,
                    check_out=check_out,
                    nights=(check_out - check_in) // timedelta(days=1),
                    rooms=wish.rooms,
                    seller=offer.seller,
                    room_total=offer.price,
                    total=offer.price * wish.rooms,
                )
        return None

    def _order(self) -> None:
        """Verified weeks first, cheapest first; then those being checked, then the rest."""
        place = {"verified": 0, "checking": 1, "unavailable": 2}
        self.found.weeks.sort(key=lambda w: (place[w.status], w.total or Decimal(0), w.depart))


async def compare(
    search: WeekSearch,
    make_source: Callable[[Searches], Source],
    *,
    on_change: OnChange = _ignore,
    seconds: float = SECONDS,
) -> Comparison:
    """Run a comparison to its end. ``on_change`` gets the result so far after every step.

    ``make_source`` makes a client that sends no more than the searches it is given.

    Raises:
        WindowError: the dates cannot be searched. Nothing was sent.
    """
    search.window.check()
    run = _Run(search, make_source, on_change)
    try:
        async with asyncio.timeout(seconds):
            await run.estimate()
            await run.verify()
    except TimeoutError:
        run.found.stopped = "timed_out"
        for week in run.found.weeks:
            if week.status == "checking":
                week.status, week.reason = "unavailable", "timed_out"
        run._order()
    run.found.done = True
    await run.changed()
    return run.found
