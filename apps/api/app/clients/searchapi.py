"""SearchApi client: Google Flights and Google Hotels results as JSON.

SearchApi (https://www.searchapi.io) is VPT's one price source and is paid per
search, so every request is metered twice before it is sent: against the
app's own daily search limit (``SEARCHAPI_DAILY_SEARCHES``, which keeps the
month inside the plan) and against the user's daily dollar cap
(``spend.paid_call``).

A ticket is searched one flight at a time. The first search lists the first
flights; each carries a ``departure_token`` that lists the flights that can
follow it, and the last flight a ``booking_token`` that lists who sells the
whole ticket and at which fares. Prices are for the whole party and the whole
ticket.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

import httpx
from mcp_budget_governor import BackendUnavailable

from app.clients.price_mock import mock_flight_result, mock_hotel_result
from app.core import spend
from app.core.config import settings
from app.core.errors import GlobalBudgetExceeded, MeterUnavailable
from app.core.quota import incr_and_check_global_budget
from app.schemas.flight_search import FlightSearchFlight, FlightSearchResult, leg_stops
from app.schemas.hotel_search import HotelRoom, HotelSearchHotel, HotelSearchResult
from app.services.hotel_identity import property_key, property_token

logger = logging.getLogger(__name__)

PROVIDER_NAME = spend.SEARCHAPI
BASE_URL = "https://www.searchapi.io/api/v1/search"
#: What the account has used. Free: it is not a search.
ACCOUNT_URL = "https://www.searchapi.io/api/v1/me"

# The slowest answer in testing took 43 s.
REQUEST_TIMEOUT_SECONDS = 60.0
MAX_TRANSIENT_RETRIES = 2
RETRY_BACKOFF_SECONDS = 1.5
# Most answers take 2 to 18 s, and some never come (seen 2026-12-30: twice in a row for one search).
# After this long the search is sent again beside the first, and the first answer counts.
SLOW_ANSWER_SECONDS = 20.0
# "No results" is sometimes wrong: seen 2026-12-29 for a trip that listed 13 flights a minute later.
EMPTY_RETRY_SECONDS = 4.0

TicketKind = Literal["one_way", "round_trip", "multi_city"]

CABINS = {
    "economy": "economy",
    "premium_economy": "premium_economy",
    "business": "business",
    "first": "first_class",
}
STOPS = {"none": "nonstop", "one": "one_stop_or_fewer"}

_NO_RESULTS = "didn't return any results"
_DESIGNATOR = re.compile(r"^([A-Z0-9]{2,3})\s+(\d{1,4}[A-Z]?)$")


class SearchApiError(Exception):
    """SearchApi could not answer."""


class SearchApiNotConfigured(SearchApiError):
    """``SEARCHAPI_KEY`` is not set."""


class SearchApiRequestError(SearchApiError):
    """SearchApi refused the request; asking again gives the same answer."""


class SearchApiTransientError(SearchApiError):
    """A timeout, a dropped connection or a server error."""


class SearchApiRateLimitError(SearchApiTransientError):
    """Too many searches this hour, or none left in the plan."""


class SearchLimitReached(SearchApiError):
    """The work this client is for has sent all the searches it may."""


class Searches:
    """How many requests some work may send, repeats included. One made from a ``whole`` uses that one's too."""

    def __init__(self, limit: int, whole: Searches | None = None) -> None:
        self._limit, self._whole = limit, whole
        self.used = 0

    @property
    def left(self) -> int:
        left = self._limit - self.used
        return left if self._whole is None else min(left, self._whole.left)

    def take(self) -> None:
        if self.left <= 0:
            raise SearchLimitReached("No searches are left for this")
        self.used += 1
        if self._whole is not None:
            self._whole.take()

    def give_back(self) -> None:
        """One that was taken was never sent."""
        self.used -= 1
        if self._whole is not None:
            self._whole.give_back()


# --------------------------------------------------------------------------- #
# What the pricing code reads
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Slice:
    origin: str
    destination: str
    depart_date: str


@dataclass(frozen=True)
class Block:
    """One flight calendar search: every outbound day with every return day."""

    depart_from: date
    depart_to: date
    return_from: date
    return_to: date

    @property
    def pairs(self) -> int:
        return ((self.depart_to - self.depart_from).days + 1) * ((self.return_to - self.return_from).days + 1)


@dataclass(frozen=True)
class FlightQuery:
    """One ticket's search: its flights in order and the trip's preferences."""

    kind: TicketKind
    slices: tuple[Slice, ...]
    adults: int = 1
    cabin: str = "economy"
    max_stops: str | None = None
    airlines: tuple[str, ...] = ()
    #: Google can leave basic economy out of the lists only within the US and Canada; elsewhere it changes nothing.
    exclude_basic: bool = False
    #: One ticket only: separate tickets added together are hidden.
    one_ticket: bool = True

    def params(self) -> dict[str, str]:
        params = {
            "engine": "google_flights",
            "flight_type": self.kind,
            "currency": "USD",
            "adults": str(self.adults),
            "travel_class": CABINS.get(self.cabin, "economy"),
            "sort_by": "price",
        }
        if self.kind == "multi_city":
            params["multi_city_json"] = json.dumps(
                [
                    {"departure_id": s.origin, "arrival_id": s.destination, "outbound_date": s.depart_date}
                    for s in self.slices
                ]
            )
        else:
            first = self.slices[0]
            params |= {"departure_id": first.origin, "arrival_id": first.destination, "outbound_date": first.depart_date}
            if self.kind == "round_trip":
                params["return_date"] = self.slices[1].depart_date
        if self.one_ticket:
            params["separate_tickets"] = "1"
        if self.max_stops in STOPS:
            params["stops"] = STOPS[self.max_stops]
        if self.airlines:
            params["included_airlines"] = ",".join(self.airlines)
        if self.exclude_basic and params["travel_class"] == "economy":
            params["exclude_basic_economy"] = "true"
        return params


@dataclass(frozen=True)
class Segment:
    carrier: str | None
    designator: str | None
    airline: str
    origin: str | None
    destination: str | None
    departure: str | None
    arrival: str | None
    duration_minutes: int | None
    sold_by: tuple[str, ...] = ()


@dataclass(frozen=True)
class Itinerary:
    """One leg's flights. ``price`` is the whole ticket's; None when Google lists the flight without one."""

    segments: tuple[Segment, ...]
    price: Decimal | None
    duration_minutes: int | None
    token: str | None
    """Lists the next flights, or, on the last one, who sells the ticket."""


def flies(itinerary: Itinerary, leg: Slice) -> bool:
    """Whether the flights go from the asked airport to the asked airport, wherever they stop on the way."""
    return itinerary.segments[0].origin == leg.origin and itinerary.segments[-1].destination == leg.destination


def note_left_out(count: int, kept: int) -> None:
    if count:
        logger.warning(
            "Left out flights between other airports than the ones asked about",
            extra={"event": "searchapi.airports_mismatch", "left_out": count, "kept": kept},
        )


@dataclass(frozen=True)
class FlightList:
    itineraries: tuple[Itinerary, ...]
    airline_names: frozenset[str] = frozenset()
    insights: Mapping[str, Any] | None = None
    page_url: str | None = None

    @property
    def lowest(self) -> Decimal | None:
        return min((i.price for i in self.itineraries if i.price is not None), default=None)


@dataclass(frozen=True)
class BookingLink:
    """Where a seller's fare is bought. With ``form`` Google wants a POST of it, which passes on to the seller."""

    url: str
    form: str | None = None


@dataclass(frozen=True)
class SellerFare:
    """One fare one seller offers for the whole ticket."""

    seller: str
    price: Decimal
    name: str | None = None
    perks: tuple[str, ...] = ()
    split: bool = False
    """The seller books it as more than one ticket."""
    bags: tuple[str, ...] = ()
    link: BookingLink | None = None


@dataclass(frozen=True)
class HotelSeller:
    """One site's price for the whole stay at a hotel, one room, taxes and fees in."""

    seller: str
    price: Decimal
    link: BookingLink | None = None
    free_cancellation_until: str | None = None
    guests: int | None = None
    """How many guests the price is for, which can be fewer than asked."""
    hotel: str | None = None
    """The hotel's name, as Google gives it for the property asked about."""

    def too_small(self, adults: int) -> bool:
        return self.guests is not None and self.guests < adults


@dataclass(frozen=True)
class SellerList:
    segments: tuple[Segment, ...] = ()
    fares: tuple[SellerFare, ...] = field(default=())


# --------------------------------------------------------------------------- #
# Parsing
# --------------------------------------------------------------------------- #


def _amount(value: Any) -> Decimal | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        amount = Decimal(str(value))
    except InvalidOperation:
        return None
    return amount if amount.is_finite() and amount > 0 else None


def _minutes(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _text(value: Any) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


def _dicts(value: Any) -> list[dict[str, Any]]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _local_time(end: Mapping[str, Any]) -> str | None:
    """``2027-06-10T19:55:00`` from an airport's local date and time, or None."""
    try:
        return datetime.strptime(f"{end.get('date')} {end.get('time')}", "%Y-%m-%d %H:%M").isoformat()
    except ValueError:
        return None


def _segment(raw: Mapping[str, Any]) -> Segment:
    start, end = _dict(raw.get("departure_airport")), _dict(raw.get("arrival_airport"))
    match = _DESIGNATOR.match((_text(raw.get("flight_number")) or "").upper())
    also = raw.get("ticket_also_sold_by")
    return Segment(
        carrier=match[1] if match else None,
        designator=f"{match[1]}{match[2]}" if match else None,
        airline=_text(raw.get("airline")) or "",
        origin=_text(start.get("id")),
        destination=_text(end.get("id")),
        departure=_local_time(start),
        arrival=_local_time(end),
        duration_minutes=_minutes(raw.get("duration")),
        sold_by=tuple(name for name in also if isinstance(name, str)) if isinstance(also, list) else (),
    )


def _itinerary(raw: Mapping[str, Any]) -> Itinerary:
    return Itinerary(
        segments=tuple(_segment(s) for s in _dicts(raw.get("flights"))),
        price=_amount(raw.get("price")),
        duration_minutes=_minutes(raw.get("total_duration")),
        token=_text(raw.get("departure_token")) or _text(raw.get("booking_token")),
    )


def parse_flight_list(data: Mapping[str, Any]) -> FlightList:
    rows = _dicts(data.get("best_flights")) + _dicts(data.get("other_flights"))
    names = {_text(a.get("name")) for a in _dicts(_dict(data.get("airlines")).get("airlines"))}
    url = _text(_dict(data.get("search_metadata")).get("request_url"))
    insights = data.get("price_insights")
    return FlightList(
        itineraries=tuple(i for i in (_itinerary(row) for row in rows) if i.segments),
        airline_names=frozenset(name for name in names if name),
        insights=insights if isinstance(insights, dict) else None,
        page_url=url if url and url.startswith("https://www.google.com/travel/") else None,
    )


def _strings(raw: Any) -> tuple[str, ...]:
    return tuple(item for item in raw if isinstance(item, str)) if isinstance(raw, list) else ()


def _bag_text(raw: str) -> str:
    """``1st checked bag: 262`` with its currency, ``1 free checked bags`` in the singular."""
    named = re.sub(r"^1 (free .*?)s$", r"1 \1", raw)
    return re.sub(r": (\d+)$", r": $\1", named)


def _google_link(request: Mapping[str, Any]) -> BookingLink | None:
    """Google's click-through to the seller; None when it is not Google's, or incomplete."""
    url, form = _text(request.get("url")), _text(request.get("post_data"))
    if url is None or form is None or not url.startswith("https://www.google.com/travel/"):
        return None
    return BookingLink(url, form)


def parse_hotel_sellers(data: Mapping[str, Any], adults: int = 2) -> list[HotelSeller]:
    """The sites that sell one hotel for the stay, each at its cheapest price for enough guests.

    Cheapest first, and a site that only has prices for fewer guests last.
    """

    def rank(offer: HotelSeller) -> tuple[bool, Decimal]:
        return offer.too_small(adults), offer.price

    found: dict[str, HotelSeller] = {}
    listed = _dict(data.get("property"))
    for offer in (*_dicts(listed.get("all_offers")), *_dicts(listed.get("featured_offers"))):
        seller = _text(offer.get("source"))
        price = _amount(_dict(offer.get("total_price")).get("extracted_price"))
        if seller is None or price is None:
            continue
        url = _text(offer.get("link")) or _text(offer.get("tracking_link"))
        offered = HotelSeller(
            seller=seller,
            price=price,
            link=BookingLink(url) if url and url.startswith("https://") else None,
            free_cancellation_until=_text(_dict(offer.get("free_cancellation_until")).get("date")),
            guests=offer.get("num_guests") if isinstance(offer.get("num_guests"), int) else None,
            hotel=_text(listed.get("name")),
        )
        found[seller] = min(found.get(seller, offered), offered, key=rank)
    return sorted(found.values(), key=rank)


def parse_sellers(data: Mapping[str, Any]) -> SellerList:
    segments = [
        _segment(s) for leg in _dicts(data.get("selected_flights")) for s in _dicts(leg.get("flights"))
    ]
    fares = []
    for option in _dicts(data.get("booking_options")):
        seller, price = _text(option.get("book_with")), _amount(option.get("price"))
        if seller is None or price is None:
            continue
        perks = option.get("extensions")
        fares.append(
            SellerFare(
                seller=seller,
                price=price,
                name=_text(option.get("option_title")) or _text(option.get("fare_type")),
                perks=tuple(p for p in perks if isinstance(p, str)) if isinstance(perks, list) else (),
                split=bool(option.get("is_split_booking")),
                bags=tuple(_bag_text(bag) for bag in _strings(option.get("baggage_prices"))),
                link=_google_link(_dict(option.get("booking_request"))),
            )
        )
    return SellerList(segments=tuple(segments), fares=tuple(fares))


def _day(value: Any) -> date | None:
    try:
        return date.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def parse_flight_calendar(data: Mapping[str, Any]) -> dict[tuple[date, date], Decimal | None]:
    found: dict[tuple[date, date], Decimal | None] = {}
    for raw in _dicts(data.get("calendar")):
        depart, back, price = _day(raw.get("departure")), _day(raw.get("return")), _amount(raw.get("price"))
        if depart is not None and back is not None and (price is not None or raw.get("has_no_flights") is True):
            found[depart, back] = price
    return found


def parse_hotel_calendar(data: Mapping[str, Any], nights: int) -> dict[date, Decimal]:
    found: dict[date, Decimal] = {}
    for raw in _dicts(data.get("calendar")):
        check_in, check_out = _day(raw.get("check_in_date")), _day(raw.get("check_out_date"))
        total = _amount(_dict(raw.get("total_price")).get("extracted_price"))
        if check_in is None or check_out is None or total is None or raw.get("currency", "USD") != "USD":
            continue
        if (check_out - check_in).days == nights:
            found[check_in] = total
    return found


def insights_json(raw: Mapping[str, Any] | None) -> dict[str, Any] | None:
    """Google's price level and usual range as the snapshot stores them (``schemas.RouteInsights``)."""
    if not raw:
        return None
    level = raw.get("price_level")
    usual = _dict(raw.get("typical_price_range"))
    found = {
        "price_level": level if level in ("low", "typical", "high") else None,
        "price_level_code": None,
        "lowest_price": _dollars(raw.get("lowest_price")),
        "typical_low": _dollars(usual.get("low_price")),
        "typical_high": _dollars(usual.get("high_price")),
        "history": [],
    }
    return found if any(value for value in found.values()) else None


def _dollars(value: Any) -> int | None:
    amount = _amount(value)
    return None if amount is None else round(amount)


def _stars(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= 5 else None


def _parse_hotel(raw: Mapping[str, Any]) -> HotelSearchHotel | None:
    """A hotel with a price for the whole stay, taxes and fees in; None for anything else."""
    token, name = _text(raw.get("property_token")), _text(raw.get("name"))
    total = _amount(_dict(raw.get("total_price")).get("extracted_price"))
    if raw.get("type") != "hotel" or token is None or name is None or total is None:
        return None
    nightly = _amount(_dict(raw.get("price_per_night")).get("extracted_price"))
    rating, reviews = raw.get("rating"), raw.get("reviews")
    amenities = raw.get("amenities")
    return HotelSearchHotel(
        id=token,
        name=name,
        star_rating=_stars(raw.get("extracted_hotel_class")),
        review_rating=float(rating) if isinstance(rating, int | float) and not isinstance(rating, bool) else None,
        review_count=_minutes(reviews),
        price_per_night=nightly or total,
        price_total=total,
        price_currency="USD",
        address=_text(raw.get("address")) or _text(raw.get("city")),
        amenities=[a for a in amenities if isinstance(a, str)] if isinstance(amenities, list) else [],
        booking_link=_text(raw.get("link")),
        provider=PROVIDER_NAME,
    )


def parse_rooms(data: Mapping[str, Any]) -> list[HotelRoom]:
    """The named rooms a hotel's sellers list with a price for the whole stay, cheapest first."""
    rooms: dict[str, HotelRoom] = {}
    for offer in _dicts(_dict(data.get("property")).get("featured_offers")):
        for raw in _dicts(offer.get("rooms")):
            name = _text(raw.get("name"))
            total = _amount(_dict(raw.get("total_price")).get("extracted_price"))
            if name is None or total is None:
                continue
            title = " ".join(part for part in (name, _text(raw.get("description"))) if part)
            if title in rooms and rooms[title].price_total <= total:
                continue
            free_cancel = bool(raw.get("has_free_cancellation"))
            rooms[title] = HotelRoom(
                title=title,
                occupancy_limit=_minutes(raw.get("num_guests")) or 0,
                price_per_night=_amount(_dict(raw.get("price_per_night")).get("extracted_price")) or total,
                price_total=total,
                taxes_and_fees=Decimal(0),
                currency="USD",
                refundable=free_cancel,
                free_cancellation=free_cancel,
            )
    return sorted(rooms.values(), key=lambda room: room.price_total)


# --------------------------------------------------------------------------- #
# The client
# --------------------------------------------------------------------------- #


def _step(params: Mapping[str, str]) -> str:
    """Which question a search asks, for the timing log."""
    if "booking_token" in params:
        return "sellers"
    return "next_flights" if "departure_token" in params else "first_list"


@dataclass(frozen=True)
class AccountUse:
    """The account's searches this billing month, as SearchApi counts them."""

    used: int
    allowed: int
    starts: datetime
    ends: datetime


async def account_use() -> AccountUse | None:
    """What SearchApi says the account has used. None without a key. Raises on a failed or unreadable answer."""
    if not settings.searchapi_key or settings.mock_prices:
        return None
    async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
        response = await client.get(ACCOUNT_URL, headers={"Authorization": f"Bearer {settings.searchapi_key}"})
    response.raise_for_status()
    data = response.json()
    account, period = data["account"], data["subscription"]
    return AccountUse(
        used=int(account["current_month_usage"]),
        allowed=int(account["monthly_allowance"]),
        starts=datetime.fromisoformat(period["period_start"]),
        ends=datetime.fromisoformat(period["period_end"]),
    )


def _refuse_made_up_prices() -> None:
    """``MOCK_PRICES`` has no calendars yet, and must never send a paid search instead."""
    if settings.mock_prices:
        raise SearchApiNotConfigured("There are no made-up price calendars")


class SearchApiClient:
    def __init__(
        self,
        api_key: str | None = None,
        *,
        timeout: float = REQUEST_TIMEOUT_SECONDS,
        searches: Searches | None = None,
    ) -> None:
        self._api_key = api_key
        self._timeout = timeout
        self._searches = searches

    async def _charge_app(self) -> None:
        subject = spend.current_subject()
        keep = subject.kept.app if subject is not None else 0
        try:
            within, _ = await incr_and_check_global_budget(
                spend.SEARCHAPI_SEARCHES, 1, settings.searchapi_daily_searches, keep=keep
            )
        except BackendUnavailable as exc:
            raise MeterUnavailable(extra={"limit": exc.limit_name}) from exc
        if not within and keep:
            raise GlobalBudgetExceeded("Today's remaining price checks are kept for everyone's daily update. Try again after it.")
        if not within:
            raise GlobalBudgetExceeded("Price checks reached today's search limit. They start again at midnight UTC.")

    async def _send(self, params: Mapping[str, str]) -> dict[str, Any]:
        """One metered request. One that SearchApi refused or failed is given back to the user.

        One that got no answer is not: SearchApi still bills it (measured 2027-01-01).
        """
        key = self._api_key or settings.searchapi_key
        if not key:
            raise SearchApiNotConfigured("SEARCHAPI_KEY is not set")
        if self._searches is not None:
            self._searches.take()
        sent = False
        try:
            async with spend.paid_call(PROVIDER_NAME) as charge:
                charge.sent = False
                await self._charge_app()  # Second, so a user past their own cap uses none of the shared searches.
                charge.sent = sent = True
                return await self._request(params, key, charge)
        finally:
            if not sent and self._searches is not None:
                self._searches.give_back()

    async def _request(self, params: Mapping[str, str], key: str, charge: spend.PaidReservation) -> dict[str, Any]:
        started, answered = time.monotonic(), False
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                response = await client.get(BASE_URL, params=params, headers={"Authorization": f"Bearer {key}"})
            answered = True
        except httpx.HTTPError as exc:
            charge.unanswered = not isinstance(exc, httpx.ConnectError | httpx.ConnectTimeout | httpx.PoolTimeout)
            raise SearchApiTransientError(f"SearchApi did not answer ({type(exc).__name__})") from exc
        finally:
            logger.info(
                "SearchApi search timed",
                extra={
                    "event": "searchapi.request.timed",
                    "engine": params["engine"],
                    "step": _step(params),
                    "duration_ms": round((time.monotonic() - started) * 1000),
                    "answered": answered,
                },
            )
        data = self._read(response)
        try:
            _check_stay(params, _dict(data.get("search_parameters")))
        except SearchApiTransientError:
            charge.unanswered = True  # SearchApi bills an answer, whatever is in it.
            raise
        return data

    @staticmethod
    def _read(response: httpx.Response) -> dict[str, Any]:
        status = response.status_code
        try:
            data = response.json()
        except ValueError:
            data = None
        if status == 429:
            raise SearchApiRateLimitError("SearchApi has no searches left for now")
        if status >= 500:
            raise SearchApiTransientError(f"SearchApi failed with status {status}")
        if status in (401, 403):
            raise SearchApiRequestError(f"SearchApi refused the key (status {status})")
        if status >= 400:
            raise SearchApiRequestError(f"SearchApi refused the search (status {status})")
        if not isinstance(data, dict):
            raise SearchApiTransientError("SearchApi sent an answer that is not JSON")
        error = data.get("error")
        if error and _NO_RESULTS not in str(error):
            raise SearchApiTransientError("SearchApi could not read the results")
        return data

    async def _get(self, params: Mapping[str, str]) -> dict[str, Any]:
        """An answer to one search. "No results" is asked once more before it is believed."""
        data = await self._ask(params)
        if data.get("error"):
            await asyncio.sleep(EMPTY_RETRY_SECONDS)
            try:
                data = await self._ask(params)
            except SearchLimitReached:
                return data
            logger.info(
                "SearchApi found nothing, so it was asked again",
                extra={"event": "searchapi.empty_retry", "engine": params["engine"], "found": not data.get("error")},
            )
        return data

    async def _ask(self, params: Mapping[str, str]) -> dict[str, Any]:
        engine = params["engine"]
        try:
            return await self._first_answer(params)
        except SearchApiRateLimitError:
            self._log_failure(engine, "rate_limited")
            raise
        except SearchApiTransientError as exc:
            self._log_failure(engine, "transient", exc)
            raise
        except SearchApiRequestError as exc:
            logger.error(
                "SearchApi refused a request",
                exc_info=exc,
                extra={"event": "searchapi.request.refused", "engine": engine},
            )
            raise

    async def _first_answer(self, params: Mapping[str, str]) -> dict[str, Any]:
        """The first answer to up to ``MAX_TRANSIENT_RETRIES`` + 1 tries, each metered.

        The next try starts a moment after one fails, or beside the others when
        none has answered in ``SLOW_ANSWER_SECONDS``. Any other error (a refusal, a
        spent budget) stops new tries, and is raised once no try is left to answer.
        """
        waiting: set[asyncio.Task[dict[str, Any]]] = set()
        tries, limit = 0, MAX_TRANSIENT_RETRIES + 1
        error: BaseException | None = None
        failed = False  # Whether the last wait ended with a failure, so the next try is close.
        try:
            while True:
                if not failed and tries < limit:
                    waiting.add(asyncio.create_task(self._send(params)))
                    tries += 1
                pause = RETRY_BACKOFF_SECONDS * tries if failed else SLOW_ANSWER_SECONDS
                done, waiting = await self._wait(waiting, pause if tries < limit else None)
                if not done and not failed:
                    logger.warning(
                        "SearchApi is slow to answer, so the search is sent again",
                        extra={"event": "searchapi.slow_retry", "engine": params["engine"], "attempt": tries},
                    )
                failed = bool(done)
                answer, errors = self._outcomes(done)
                if answer is not None:
                    return answer
                for exc in errors:
                    if not isinstance(exc, SearchApiTransientError) or isinstance(exc, SearchApiRateLimitError):
                        limit, error = 0, exc
                    elif limit:
                        error = exc
                if error is not None and not waiting and tries >= limit:
                    raise error
        finally:
            for task in waiting:
                task.cancel()
            await asyncio.gather(*waiting, return_exceptions=True)

    @staticmethod
    async def _wait(
        waiting: set[asyncio.Task[dict[str, Any]]], seconds: float | None
    ) -> tuple[set[asyncio.Task[dict[str, Any]]], set[asyncio.Task[dict[str, Any]]]]:
        """The tries that finished and the ones still open, after the first finishes or the time is up."""
        if not waiting:
            await asyncio.sleep(seconds or 0)
            return set(), set()
        return await asyncio.wait(waiting, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)

    @staticmethod
    def _outcomes(done: set[asyncio.Task[dict[str, Any]]]) -> tuple[dict[str, Any] | None, list[BaseException]]:
        """An answer among the finished tries, if any, and the errors of the others."""
        errors = {task: exc for task in done if (exc := task.exception()) is not None}
        answer = next((task.result() for task in done if task not in errors), None)
        return answer, list(errors.values())

    @staticmethod
    def _log_failure(engine: str, reason: str, exc: Exception | None = None) -> None:
        logger.warning(
            "SearchApi search failed",
            exc_info=exc,
            extra={"event": "searchapi.request.failed", "engine": engine, "reason": reason},
        )

    # -- flights ------------------------------------------------------------

    async def list_flights(self, query: FlightQuery, token: str | None = None) -> FlightList:
        """The first flights of the ticket, or, with a ``token``, the ones that can follow it."""
        params = query.params()
        if token:
            params["departure_token"] = token
        return parse_flight_list(await self._get(params))

    async def list_sellers(self, query: FlightQuery, token: str) -> SellerList:
        """Who sells the chosen flights as a whole, and each fare they list."""
        return parse_sellers(await self._get({**query.params(), "booking_token": token}))

    async def fetch_insights(self, query: FlightQuery) -> Mapping[str, Any] | None:
        """Google's price level and usual range for the route.

        Google sends them only when separate tickets are allowed in the list.
        """
        return (await self.list_flights(replace(query, one_ticket=False))).insights

    async def flight_calendar(self, query: FlightQuery, block: Block) -> dict[tuple[date, date], Decimal | None]:
        """The lowest price of each pair of days in ``block``; None where nothing flies.

        A pair the calendar has no price for is left out: unknown, which is not the same.
        """
        _refuse_made_up_prices()
        params = query.params()
        del params["sort_by"]
        params |= {
            "engine": "google_flights_calendar",
            "outbound_date": block.depart_from.isoformat(),
            "return_date": block.return_from.isoformat(),
            "outbound_date_start": block.depart_from.isoformat(),
            "outbound_date_end": block.depart_to.isoformat(),
            "return_date_start": block.return_from.isoformat(),
            "return_date_end": block.return_to.isoformat(),
        }
        return parse_flight_calendar(await self._get(params))

    async def search_flights(
        self,
        *,
        origin: str,
        destination: str,
        departure_date: str,
        return_date: str | None = None,
        adults: int = 1,
        max_stops: str | None = None,
        sort: str = "value",
        limit: int = 75,
        offset: int = 0,
        cabin: str | None = None,
    ) -> FlightSearchResult:
        """One search in the shape the assistant and the trip-level fetch read.

        A round trip lists departing flights at the round trip's lowest total;
        the returns are not itemized (``return_stops`` stays unknown). With
        ``MOCK_PRICES`` on, nothing is sent and the flights are made up.
        """
        if settings.mock_prices:
            return mock_flight_result(
                origin=origin,
                destination=destination,
                departure_date=departure_date,
                return_date=return_date,
                adults=adults,
                max_stops=max_stops,
                sort=sort,
                limit=limit,
                offset=offset,
            )
        slices = [Slice(origin, destination, departure_date)]
        if return_date:
            slices.append(Slice(destination, origin, return_date))
        query = FlightQuery(
            kind="round_trip" if return_date else "one_way",
            slices=tuple(slices),
            adults=adults,
            cabin=cabin or "economy",
            max_stops=max_stops,
        )
        found = await self.list_flights(query)
        listed = [i for i in found.itineraries if flies(i, slices[0])]
        note_left_out(len(found.itineraries) - len(listed), len(listed))
        flights = [f for i in listed if (f := _search_flight(i, bool(return_date), found.page_url)) is not None]
        if sort == "duration":
            flights.sort(key=lambda f: f.duration_minutes or 10**6)
        return FlightSearchResult(
            flights=flights[offset : offset + limit],
            origin=origin,
            destination=destination,
            departure_date=departure_date,
            return_date=return_date,
            is_round_trip=bool(return_date),
            provider=PROVIDER_NAME,
            total_results=len(flights),
        )

    # -- hotels -------------------------------------------------------------

    async def _read_hotel_pages(
        self, params: dict[str, str], pages: int, hotels: dict[str, HotelSearchHotel]
    ) -> str | None:
        """Adds each page's hotels to ``hotels``, and returns why a later page failed."""
        token = None
        for page in range(pages):
            try:
                data = await self._get({**params, "next_page_token": token} if token else params)
            except SearchApiError as exc:
                if page == 0:
                    raise
                return str(exc)
            for raw in _dicts(data.get("properties")):
                hotel = _parse_hotel(raw)
                if hotel is not None:
                    hotels.setdefault(hotel.id, hotel)
            token = _text(_dict(data.get("pagination")).get("next_page_token"))
            if token is None:
                break
        return None

    async def _price_pick(
        self, picked: str, token: str, hotels: dict[str, HotelSearchHotel], stay: tuple[str, str, int]
    ) -> str | None:
        """Gives the picked hotel its price from its own page, listed or not, and returns why that failed.

        The list's price can differ from it, so using both would show a drop that never was. Without one of its
        own, the hotel is left out.
        """
        listed = [hotels.pop(hotel_id) for hotel_id in list(hotels) if property_key(hotel_id) == picked]
        try:
            hotel = _parse_hotel(_dict((await self._property(token, *stay)).get("property")))
        except SearchApiRequestError:
            # Logged as searchapi.request.refused. Asking again gives the same answer, so the check counts.
            return None
        except SearchApiError as exc:
            return str(exc)
        if hotel is not None and property_key(hotel.id) == picked:
            prices = {"price_total": hotel.price_total, "price_per_night": hotel.price_per_night}
            hotels[hotel.id] = listed[0].model_copy(update=prices) if listed else hotel
        return None

    async def search_hotels(
        self,
        *,
        city: str,
        checkin: str,
        checkout: str,
        adults: int = 2,
        rooms: int = 1,
        min_stars: int | None = None,
        max_pages: int = 1,
        sort: str = "value",
        limit: int | None = None,
        offset: int = 0,
        picked: str | None = None,
    ) -> HotelSearchResult:
        """Hotels in a city, each at one room's price for the whole stay, taxes and fees in.

        Vacation rentals and places without a price are left out. SearchApi has
        no rooms setting: ``rooms`` is accepted for the shared interface and
        prices are for one room, which callers must say. When a later page fails, the
        pages before it are returned with ``error`` set. A city has thousands of
        hotels, so the one whose key is ``picked`` is asked for by itself, in place
        of the last of several pages. With ``MOCK_PRICES``
        on, nothing is sent and the hotels are made up.
        """
        if settings.mock_prices:
            return mock_hotel_result(
                city=city, checkin=checkin, checkout=checkout, adults=adults, sort=sort, limit=limit, offset=offset
            )
        del rooms
        params = {
            "engine": "google_hotels",
            "q": f"hotels in {city}",
            "check_in_date": checkin,
            "check_out_date": checkout,
            "adults": str(adults),
            "currency": "USD",
            "property_type": "hotel",
        }
        if min_stars and min_stars >= 2:
            params["hotel_class"] = ",".join(str(stars) for stars in range(min_stars, 6))
        hotels: dict[str, HotelSearchHotel] = {}
        pick = property_token(picked) if picked else None
        error = await self._read_hotel_pages(params, max(1, max_pages - 1) if pick else max_pages, hotels)
        if picked and pick:
            error = await self._price_pick(picked, pick, hotels, (checkin, checkout, adults)) or error
        found = list(hotels.values())
        if sort in ("price", "price_low", "cheapest"):
            found.sort(key=lambda h: h.price_total or h.price_per_night)
        return HotelSearchResult(
            hotels=found[offset : None if limit is None else offset + limit],
            city=city,
            checkin=checkin,
            checkout=checkout,
            provider=PROVIDER_NAME,
            total_results=len(found),
            error=error,
        )

    async def list_rooms(self, *, hotel_id: str, checkin: str, checkout: str, adults: int = 2) -> list[HotelRoom]:
        """The named rooms of one hotel with their stay totals. Many hotels list none."""
        return parse_rooms(await self._property(hotel_id, checkin, checkout, adults))

    async def list_hotel_sellers(
        self, *, hotel_id: str, checkin: str, checkout: str, adults: int = 2
    ) -> list[HotelSeller]:
        """Who sells one hotel for the stay."""
        return parse_hotel_sellers(await self._property(hotel_id, checkin, checkout, adults), adults)

    async def hotel_calendar(
        self, *, hotel_id: str, first: date, last: date, nights: int, adults: int = 2
    ) -> dict[date, Decimal]:
        """One room's price for ``nights`` nights, taxes and fees in, by check-in day. Days without one are left out."""
        _refuse_made_up_prices()
        params = {
            "engine": "google_hotels_price_calendar",
            "property_token": hotel_id,
            "check_in_date_start": first.isoformat(),
            "check_in_date_end": last.isoformat(),
            "nights": str(nights),
            "adults": str(adults),
            "currency": "USD",
        }
        return parse_hotel_calendar(await self._get(params), nights)

    async def _property(self, hotel_id: str, checkin: str, checkout: str, adults: int) -> dict[str, Any]:
        params = {
            "engine": "google_hotels_property",
            "property_token": hotel_id,
            "check_in_date": checkin,
            "check_out_date": checkout,
            "adults": str(adults),
            "currency": "USD",
        }
        return await self._get(params)


def _check_stay(params: Mapping[str, str], read_as: Mapping[str, Any]) -> None:
    """Refuse hotel prices for other nights than the ones asked for. SearchApi repeats the dates it used."""
    for name in ("check_in_date", "check_out_date"):
        if name in params and read_as.get(name) not in (None, params[name]):
            raise SearchApiTransientError("SearchApi answered for other hotel nights than asked")


def _search_flight(itinerary: Itinerary, round_trip: bool, page_url: str | None) -> FlightSearchFlight | None:
    first, last = itinerary.segments[0], itinerary.segments[-1]
    if itinerary.price is None or not first.origin or not last.destination:
        return None
    airlines = list(dict.fromkeys(s.airline for s in itinerary.segments if s.airline))
    return FlightSearchFlight(
        departure_airport=first.origin,
        arrival_airport=last.destination,
        departure_time=datetime.fromisoformat(first.departure) if first.departure else None,
        arrival_time=datetime.fromisoformat(last.arrival) if last.arrival else None,
        airline_name=", ".join(airlines) or None,
        carrier_code=first.carrier,
        duration_minutes=itinerary.duration_minutes,
        **leg_stops(len(itinerary.segments) - 1, None, round_trip=round_trip),
        price_amount=itinerary.price,
        price_display=f"${itinerary.price:,}",
        booking_link=page_url,
        provider=PROVIDER_NAME,
        raw_data={
            "provider": PROVIDER_NAME,
            "round_trip_total": round_trip,
            "airline_names": airlines,
            "carrier_codes": list(dict.fromkeys(s.carrier for s in itinerary.segments if s.carrier)),
            "segments": [
                {
                    "carrier": s.carrier,
                    "flightNumber": s.designator,
                    "from": s.origin,
                    "to": s.destination,
                    "departureTime": s.departure,
                    "arrivalTime": s.arrival,
                    "durationMinutes": s.duration_minutes,
                }
                for s in itinerary.segments
            ],
        },
    )


def ticket_query(
    kind: TicketKind,
    legs: Sequence[tuple[str, str, str | date]],
    *,
    adults: int,
    cabin: str | None,
    max_stops: str | None,
    airlines: Sequence[str] = (),
    exclude_basic: bool = True,
) -> FlightQuery:
    """The search for one ticket of a trip."""
    return FlightQuery(
        kind=kind,
        slices=tuple(Slice(origin, destination, str(day)) for origin, destination, day in legs),
        adults=adults,
        cabin=cabin or "economy",
        max_stops=max_stops,
        airlines=tuple(sorted({code.upper() for code in airlines})),
        exclude_basic=exclude_basic,
    )


searchapi_client = SearchApiClient()
