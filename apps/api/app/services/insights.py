"""The buy-now-or-wait verdict, for a trip and for each of its sides.

Everything here is pure: no database, Redis or clock. A price is read against
the trip's own history and, for flights, Google's usual range for the route.
This is the only place a verdict is worded: the trips list, the trip page, the
summary and the assistant all show these words, rendered verbatim by both
clients. A verdict describes the past, never a forecast.
"""

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal, Protocol

from pydantic import ValidationError

from app.core.constants import MOCK_SOURCE, SEARCHAPI
from app.schemas.trip import FlightOffer, RouteInsights
from app.services.excluded_offers import BoughtSide, OfferKind
from app.services.purchases import format_money

# With fewer days than this, only Google's usual range can say whether a price is good:
# the lowest of a week says little about a fare for next August.
VERDICT_MIN_DAYS = 14
NEAR_LOW_PCT = Decimal("0.03")
NEAR_LOW_FLOOR = Decimal(25)
STALE = timedelta(hours=36)
INSIGHTS_MAX_AGE = timedelta(hours=48)

# Home-only.
HISTORY_SNAPSHOTS = 100
SPARK_DAYS = 30
NEAR_DEPARTURE_DAYS = 14
TREND_MIN_PCT = Decimal("0.01")
TREND_MIN_ABS = Decimal(5)

# Caching (used by the loader and card builder).
MEMO_TTL = timedelta(days=35)
CARD_TTL = timedelta(hours=26)
SUMMARY_TTL = timedelta(hours=48)
FALLBACK_TTL = timedelta(minutes=15)
INSIGHTS_VERSION = 8

# Summary.
SUMMARY_TIMEOUT = timedelta(seconds=10)
SUMMARY_MAX_CHARS = 400
SUMMARY_MAX_TOKENS = 800

Action = Literal["booked", "learning", "buy_now", "good_price", "wait", "above_low", "typical"]
VerdictKind = Literal["flight", "hotel", "trip"]

_CHIPS: dict[str, str] = {
    "buy_now": "Buy now",
    "good_price": "Good price",
    "wait": "Wait",
    "above_low": "Above its low",
    "learning": "Still learning",
    "typical": "Usual price",
}
_ROW_LABELS = {"flight": "Cheapest flights", "hotel": "Cheapest hotel", "trip": "Trip total"}


def as_utc(dt: datetime) -> datetime:
    """``dt`` as an aware UTC datetime; a naive one (SQLite's) is taken as UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


# --- Search signatures ------------------------------------------------------


# ``Signature.return_`` for a search with no return leg: a one-way trip, or a
# snapshot whose flight offers are all one-way. A known value, unlike None.
NO_RETURN = date.min


@dataclass(frozen=True)
class Signature:
    """The search a snapshot answered.

    On a snapshot, None means unknown, which matches anything. ``return_`` is
    ``NO_RETURN`` for a one-way search.
    """

    origin: str | None
    destination: str | None
    depart: date | None
    return_: date | None
    # The flights priced (``price_snapshots.flight_basis_key``); None before tickets.
    basis_key: str | None = None
    # The hotel stay. On a snapshot, the nights it priced (None: not recorded, and
    # the hotel side reads the flight dates instead); on a trip, its stay dates.
    check_in: date | None = None
    check_out: date | None = None
    # On a trip only: its last flight's date, which ``return_`` hides on a multi-city trip.
    last_date: date | None = None
    # On a snapshot only: ``SEARCHAPI`` when its hotels came from there, else None.
    hotel_source: str | None = None
    # The hotel question, hashed (``services/hotel_search``); None when not recorded.
    hotel_search: str | None = None


class _TripShape(Protocol):
    origin_airport: str
    destination_code: str
    depart_date: date
    return_date: date | None
    is_round_trip: bool


_FLIGHTS_URL = re.compile(r"/flights/([A-Za-z]{3})/([A-Za-z]{3})/(\d{4}-\d{2}-\d{2})(?:[/?#]|$)")
_HOTELS_URL = re.compile(r"/hotels/[^/?#]+/(\d{4}-\d{2}-\d{2})/(\d{4}-\d{2}-\d{2})(?:[/?#]|$)")


def _iso_date(value: object) -> date | None:
    """The date part of an ISO date or timestamp string, or None."""
    if not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def _airport(value: object) -> str | None:
    return value.strip().upper() or None if isinstance(value, str) else None


def _search_url(raw_data: object, section: str) -> str | None:
    if not isinstance(raw_data, dict):
        return None
    data = raw_data.get(section)
    url = data.get("searchUrl") if isinstance(data, dict) else None
    return url if isinstance(url, str) else None


def recorded_stay(raw_data: object) -> tuple[date | None, date | None]:
    """The nights a snapshot's hotels were priced for: saved with it, else from its search URL."""
    hotels = raw_data.get("hotels") if isinstance(raw_data, dict) else None
    if isinstance(hotels, dict) and (check_in := _iso_date(hotels.get("check_in"))) is not None:
        return check_in, _iso_date(hotels.get("check_out"))
    url = _HOTELS_URL.search(_search_url(raw_data, "hotels") or "")
    return (_iso_date(url.group(1)), _iso_date(url.group(2))) if url else (None, None)


def recorded_hotel_search(raw_data: object) -> str | None:
    """The hash of what a snapshot's hotels were asked for, when it was saved with it."""
    hotels = raw_data.get("hotels") if isinstance(raw_data, dict) else None
    search = hotels.get("search") if isinstance(hotels, dict) else None
    return search if isinstance(search, str) and search else None


def hotel_source(raw_data: object) -> str | None:
    """``SEARCHAPI`` when a snapshot's hotel prices came from it, else None.

    It lists other hotels, at other sellers' prices, than checks before it
    did, so their prices are never compared.
    """
    hotels = raw_data.get("hotels") if isinstance(raw_data, dict) else None
    return SEARCHAPI if isinstance(hotels, dict) and hotels.get("provider") in (SEARCHAPI, MOCK_SOURCE) else None


def priced_nights(raw_data: object, trip: _TripShape) -> tuple[date | None, date | None]:
    """``recorded_stay``, else the trip's flight dates when hotels were priced.

    Snapshots where hotels were skipped or errored priced no stay at all.
    Earlier snapshots that recorded no stay were priced for the flight dates
    until the worker began stamping the stay (2026-12-29).
    """
    stay = recorded_stay(raw_data)
    if stay[0] is not None:
        return stay
    hotels = raw_data.get("hotels") if isinstance(raw_data, dict) else None
    if isinstance(hotels, dict) and hotels.get("status") in ("skipped", "error"):
        return None, None
    return trip.depart_date, trip.return_date


def _first_known(*values: Any) -> Any:
    return next((v for v in values if v is not None), None)


def snapshot_signature(
    raw_data: dict | None, parsed_flights: Iterable[FlightOffer], basis_key: str | None = None
) -> Signature:
    """The search a snapshot answered, from its parsed itineraries, then its search URLs.

    Each field is taken from the first source that knows it. A shape that
    isn't recognised is unknown, never an error. Flight offers with a parsed
    outbound itinerary, no return itinerary and no round-trip total answered a
    one-way search (``NO_RETURN``); offers whose itineraries didn't parse are
    not evidence either way.
    """
    origin = destination = depart = return_ = None
    offers = list(parsed_flights)
    # Only offers with a parsed outbound itinerary are evidence of a one-way search;
    # an offer whose itineraries didn't parse says nothing about the return.
    evidence = [o for o in offers if any(itinerary.direction == "outbound" for itinerary in o.itineraries)]
    one_way = bool(evidence) and not any(
        offer.round_trip_total or any(itinerary.direction == "return" for itinerary in offer.itineraries)
        for offer in evidence
    )
    for offer in offers:
        for itinerary in offer.itineraries:
            if not itinerary.segments:
                continue
            first, last = itinerary.segments[0], itinerary.segments[-1]
            if itinerary.direction == "outbound":
                origin = origin or _airport(first.departure_airport)
                destination = destination or _airport(last.arrival_airport)
                depart = depart or _iso_date(first.departure_time)
            elif itinerary.direction == "return":
                return_ = return_ or _iso_date(first.departure_time)

    flights_url = _FLIGHTS_URL.search(_search_url(raw_data, "flights") or "")
    hotels_url = _HOTELS_URL.search(_search_url(raw_data, "hotels") or "")
    check_in, check_out = recorded_stay(raw_data)
    return Signature(
        origin=_first_known(origin, flights_url and flights_url.group(1).upper()),
        destination=_first_known(destination, flights_url and flights_url.group(2).upper()),
        depart=_first_known(
            depart, flights_url and _iso_date(flights_url.group(3)), hotels_url and _iso_date(hotels_url.group(1))
        ),
        return_=_first_known(return_, NO_RETURN if one_way else None, hotels_url and _iso_date(hotels_url.group(2))),
        basis_key=basis_key,
        check_in=check_in,
        check_out=check_out,
        hotel_source=hotel_source(raw_data),
        hotel_search=recorded_hotel_search(raw_data),
    )


def trip_signature(
    trip: _TripShape,
    basis_key: str | None = None,
    stay: tuple[date, date | None] | None = None,
    hotel_search: str | None = None,
) -> Signature:
    """The search a trip asks for now (``NO_RETURN`` on a one-way trip).

    ``stay`` is the hotel's check-in and check-out (``stay_dates``); without
    it the hotel side compares the trip's depart and return dates.
    ``hotel_search`` is everything the hotels are asked for (``hotel_search_key``).
    """
    return Signature(
        origin=trip.origin_airport.upper(),
        destination=trip.destination_code.upper(),
        depart=trip.depart_date,
        return_=trip.return_date if trip.is_round_trip and trip.return_date else NO_RETURN,
        basis_key=basis_key,
        check_in=stay[0] if stay else None,
        check_out=stay[1] if stay else None,
        last_date=trip.return_date,
        hotel_search=hotel_search,
    )


def _same(snap: object, trip: object) -> bool:
    """The trip's signature is complete; only the snapshot's unknowns match anything."""
    return snap is None or snap == trip


def matches(snapshot_sig: Signature, trip_sig: Signature, kind: OfferKind) -> bool:
    """Whether a snapshot answered the trip's current search, for one side.

    Hotels ignore the origin (it doesn't change a hotel price), and on a
    one-way trip the checkout, which the trip doesn't set. A field the
    snapshot doesn't know matches anything.
    """
    if kind == "flight" and not _same(snapshot_sig.origin, trip_sig.origin):
        return False
    # Flights priced for other picks are another series, whichever side is keyed.
    has_basis = snapshot_sig.basis_key is not None or trip_sig.basis_key is not None
    if kind == "flight" and has_basis and snapshot_sig.basis_key != trip_sig.basis_key:
        return False
    if kind == "hotel" and None not in (snapshot_sig.hotel_search, trip_sig.hotel_search):
        return snapshot_sig.hotel_search == trip_sig.hotel_search
    if kind == "hotel" and trip_sig.check_in is not None:
        return _same(snapshot_sig.destination, trip_sig.destination) and _same_stay(snapshot_sig, trip_sig)
    check_return = kind == "flight" or trip_sig.return_ != NO_RETURN
    return (
        _same(snapshot_sig.destination, trip_sig.destination)
        and _same(snapshot_sig.depart, trip_sig.depart)
        and (not check_return or _same(snapshot_sig.return_, trip_sig.return_))
    )


def _same_stay(snapshot_sig: Signature, trip_sig: Signature) -> bool:
    """The snapshot's hotel stay against the trip's.

    A snapshot that recorded none was priced for the flight dates, whatever the
    trip's stay was (see ``priced_nights``): its own when known, else the trip's.
    """
    flown_back = snapshot_sig.return_ if snapshot_sig.return_ != NO_RETURN else None
    check_in = snapshot_sig.check_in or snapshot_sig.depart or trip_sig.depart
    check_out = snapshot_sig.check_out or flown_back or trip_sig.last_date
    if not _same(check_in, trip_sig.check_in):
        return False
    return trip_sig.check_out is None or _same(check_out, trip_sig.check_out)


# --- Series -----------------------------------------------------------------

SidePoint = tuple[datetime, Decimal | None, Signature]


def current_run(points: Sequence[SidePoint], trip_sig: Signature, kind: OfferKind) -> list[SidePoint]:
    """The newest points that answer the trip's current search, in time order.

    Walks newest first and stops at the first point whose known fields differ.
    A check that recorded no stay and priced no hotel is a gap in the hotel
    series, not its end. A hotel price from another source is its end.
    """
    run: list[SidePoint] = []
    source: str | None = None
    priced = False
    for point in sorted(points, key=lambda p: as_utc(p[0]), reverse=True):
        asked = point[2].hotel_search
        no_hotels = (
            kind == "hotel"
            and point[1] is None
            and point[2].check_in is None
            and (None in (asked, trip_sig.hotel_search) or asked == trip_sig.hotel_search)
        )
        if not no_hotels and not matches(point[2], trip_sig, kind):
            break
        if kind == "hotel" and point[1] is not None:
            if priced and point[2].hotel_source != source:
                break
            source, priced = point[2].hotel_source, True
        run.append(point)
    run.reverse()
    return run


def daily_series(points: Iterable[SidePoint]) -> list[tuple[date, Decimal]]:
    """The cheapest price per UTC day, ascending; days with no price are skipped."""
    by_day: dict[date, Decimal] = {}
    for created_at, price, _ in points:
        if price is None:
            continue
        day = as_utc(created_at).date()
        if day not in by_day or price < by_day[day]:
            by_day[day] = price
    return sorted(by_day.items())


@dataclass(frozen=True)
class Trend:
    direction: Literal["up", "down", "flat"]
    since: date


def trend(series: Sequence[tuple[date, Decimal]]) -> Trend | None:
    """Where the newest run of day-to-day moves points, and the day it began.

    A move counts when it is at least max(1% of the earlier day, $5); smaller
    ones are steady. The run is the newest move's direction extended back
    while earlier moves agree; ``since`` is the day before its first move.
    """
    if len(series) < 2:
        return None
    moves: list[Literal["up", "down", "flat"]] = []
    for (_, before), (_, after) in zip(series, series[1:], strict=False):
        change = after - before
        if abs(change) < max(before * TREND_MIN_PCT, TREND_MIN_ABS):
            moves.append("flat")
        else:
            moves.append("up" if change > 0 else "down")
    newest = len(moves) - 1
    start = newest
    while start > 0 and moves[start - 1] == moves[newest]:
        start -= 1
    return Trend(direction=moves[newest], since=series[start][0])


# --- Google's route band ----------------------------------------------------


@dataclass(frozen=True)
class RouteBandValue:
    price_level: str | None
    typical_low: int | None
    typical_high: int | None


def latest_route_band(snapshots: Sequence[tuple[datetime, dict | None]], newest_at: datetime) -> RouteBandValue | None:
    """Google's band from the newest snapshot that has one (``latestRouteInsights``).

    Dropped when that snapshot is more than 48h older than ``newest_at``, the
    trip's newest snapshot. A malformed blob is skipped.
    """
    for created_at, blob in sorted(snapshots, key=lambda s: as_utc(s[0]), reverse=True):
        if blob is None:
            continue
        try:
            insights = RouteInsights.model_validate(blob)
        except ValidationError:
            continue
        if as_utc(newest_at) - as_utc(created_at) > INSIGHTS_MAX_AGE:
            return None
        return RouteBandValue(insights.price_level, insights.typical_low, insights.typical_high)
    return None


# --- The read ---------------------------------------------------------------


def day_word(day: date, today: date) -> str:
    """``Tue`` within the last 6 days of ``today``, else ``Nov 28``."""
    if 0 <= (today - day).days <= 6:
        return f"{day:%a}"
    return f"{day:%b} {day.day}"


@dataclass(frozen=True)
class SideRead:
    """One read, mirroring ``SideInsight`` (points are ``(day, price)``)."""

    kind: VerdictKind
    action: Action
    chip: str | None
    line: str
    detail: str | None
    current: Decimal | None
    low: Decimal | None
    high: Decimal | None
    paid: Decimal | None
    low_on: date | None
    counted_days: int
    days_tracked: int
    trend: Literal["up", "down", "flat"] | None
    trend_since: date | None
    stale: bool
    last_priced_at: datetime | None
    points: list[tuple[date, float]]
    spark_label: str | None
    route: RouteBandValue | None
    # The first day with a price, for "since Dec 4".
    since: datetime | None = None


def row_label(kind: VerdictKind, *, picked: bool = False) -> str:
    """What a side's prices are of: the cheapest, or the hotel the user picked."""
    return "Your hotel" if picked else _ROW_LABELS[kind]


def _booked(kind: OfferKind, bought: BoughtSide) -> SideRead:
    return SideRead(
        kind=kind,
        action="booked",
        chip=None,
        line=f"Booked · {format_money(bought.price)}",
        detail=None,
        current=None,
        low=None,
        high=None,
        paid=bought.price,
        low_on=None,
        counted_days=0,
        days_tracked=0,
        trend=None,
        trend_since=None,
        stale=False,
        last_priced_at=None,
        points=[],
        spark_label=None,
        route=None,
    )



BandPosition = Literal["below", "within", "above"]


def _band_position(price: Decimal | None, route: RouteBandValue | None) -> BandPosition | None:
    """Where a flight price sits against Google's usual range; its level word when there is no range.

    The range is compared with this trip's own price: Google's level is for its
    cheapest fare, which may be a basic fare or an agency's.
    """
    if route is None:
        return None
    if route.typical_low is not None and route.typical_high is not None:
        if price is None:
            return None
        if price < route.typical_low:
            return "below"
        return "above" if price > route.typical_high else "within"
    return {"low": "below", "typical": "within", "high": "above"}.get(route.price_level or "")  # type: ignore[return-value]


def _band_words(route: RouteBandValue) -> str:
    """``the usual $1,480 to $1,900``."""
    if route.typical_low is None or route.typical_high is None:
        return "the usual fares"
    return f"the usual {format_money(Decimal(route.typical_low))} to {format_money(Decimal(route.typical_high))}"


def _early_verdict(
    current: Decimal, low: Decimal, counted: int, position: BandPosition | None, band: str | None, near_departure: bool
) -> tuple[Action, str]:
    """The verdict before there is enough history: Google's range, or how little is known."""
    if band is None or position is None:
        tracked = f"only {counted} day{'' if counted == 1 else 's'} tracked"
        if current <= low:
            return "learning", f"Lowest so far, {tracked}"
        return "learning", f"{format_money(current - low)} above its low so far, {tracked}"
    line = band[0].upper() + band[1:]
    if position == "below":
        return "good_price", line
    if position == "within":
        return "typical", line
    # Close to departure a high fare is no reason to wait.
    return ("learning" if near_departure else "wait"), line


def _verdict(
    *,
    current: Decimal | None,
    low: Decimal | None,
    low_on: date | None,
    counted: int,
    days_tracked: int,
    route: RouteBandValue | None,
    position: BandPosition | None,
    days_to_departure: int,
    band_subject: str = "",
) -> tuple[Action, str]:
    """The action and its line, which states what it is based on.

    ``position`` is where the flights sit in Google's usual range, None when
    unknown. ``band_subject`` names the flights when the price holds more.
    """
    if current is None or low is None or low_on is None:
        return "learning", "Waiting for the first check"
    near_departure = days_to_departure <= NEAR_DEPARTURE_DAYS
    # "flights are below the usual $480 to $720"
    band = f"{band_subject}{position} {_band_words(route)}" if route is not None and position is not None else None
    if counted < VERDICT_MIN_DAYS:
        return _early_verdict(current, low, counted, position, band, near_departure)

    action: Action
    above = format_money(current - low)
    # A price that is low for this trip can still be high for the route, and the reverse.
    against = position == "above"
    if current <= low:
        line, action = f"Lowest in {days_tracked} days", "buy_now"
    elif current - low <= max(low * NEAR_LOW_PCT, NEAR_LOW_FLOOR):
        line, action = f"{above} above its low of {format_money(low)}", "good_price"
    else:
        line = f"{above} above the {low_on:%b} {low_on.day} low of {format_money(low)}"
        # ``Wait`` stops making sense close to departure.
        action = "above_low" if near_departure else "wait"
        against = position == "below"
    if against:
        action = "good_price" if position == "below" or near_departure else "wait"
    if band is None:
        return action, line
    return action, f"{line}, {'but' if against else 'and'} {band}"


def side_read(
    kind: VerdictKind,
    run: Sequence[SidePoint],
    *,
    bought: BoughtSide | None,
    route: RouteBandValue | None,
    depart_date: date,
    newest_at: datetime | None,
    now: datetime,
    picked: bool = False,
    flight_price: Decimal | None = None,
    missing: str | None = None,
    closed: str | None = None,
) -> SideRead:
    """Read one side of a trip, or its total: where today's price sits in its own run.

    ``run`` is the side's points for the trip's current search (see
    :func:`current_run`). ``newest_at`` is the trip's newest snapshot, priced
    or not; ``route`` is ignored for hotels. ``picked`` says the run is one
    picked hotel's. ``flight_price`` is what the flights are of a ``"trip"``
    total, which is what Google's range is compared with.

    There is no price now, so no advice, when the newest check of the run has
    none (``missing`` says what it lacked) or when the trip isn't being tracked
    (``closed`` says why). The last price is then only history.
    """
    if bought is not None:
        return _booked("flight" if kind == "trip" else kind, bought)

    today = as_utc(now).date()
    route = None if kind == "hotel" else route
    series = daily_series(run)
    stale = newest_at is not None and as_utc(now) - as_utc(newest_at) > STALE
    priced = [p for p in run if p[1] is not None]
    newest_priced = max(priced, key=lambda p: as_utc(p[0]), default=None)

    unpriced = bool(run) and max(run, key=lambda p: as_utc(p[0]))[1] is None
    no_advice = closed or ((missing or ("Not in the last check" if picked else "No price in the last check")) if unpriced else None)
    current = newest_priced[1] if newest_priced and not no_advice else None
    low = min((price for _, price in series), default=None)
    high = max((price for _, price in series), default=None)
    low_on = max((day for day, price in series if price == low), default=None)
    counted = len(series)
    days_tracked = (series[-1][0] - series[0][0]).days + 1 if series else 0
    run_trend = trend(series)

    position = _band_position(flight_price if kind == "trip" else current, route)
    # A trip whose only side is the flights is their price, so they need no name.
    names_flights = kind == "trip" and flight_price is not None and flight_price != current
    action, line = _verdict(
        current=current,
        low=low,
        low_on=low_on,
        counted=counted,
        days_tracked=days_tracked,
        route=route,
        position=position,
        days_to_departure=(depart_date - today).days,
        band_subject="flights are " if names_flights else "",
    )
    chip = _CHIPS[action]
    if low is None and newest_at is not None:
        # Checked before, but for other flights or another search.
        line = "Waiting for the next check"

    parts: list[str] = []
    if no_advice:
        action, chip, line, run_trend = "learning", None, no_advice, None
        if newest_priced is not None:
            seen = as_utc(newest_priced[0])
            parts.append(f"Last {'total' if kind == 'trip' else 'price'} {format_money(newest_priced[1])}, {seen:%b} {seen.day}")
    if run_trend is not None:
        word = {"up": "Rising", "down": "Falling", "flat": "Steady"}[run_trend.direction]
        parts.append(f"{word} since {day_word(run_trend.since, today)}")
    if position is not None and not no_advice:
        ranged = route is not None and route.typical_low is not None and route.typical_high is not None
        parts.append("Usual range from Google" if ranged else "Route level from Google")
    if stale and not closed and newest_at is not None:
        checked = as_utc(newest_at)
        parts.append(f"Last checked {checked:%b} {checked.day}")

    window = series[-SPARK_DAYS:]
    points = [(day, float(price)) for day, price in window] if len(window) >= 2 else []
    spark_label = None
    if points:
        lows = [price for _, price in window]
        span = (window[-1][0] - window[0][0]).days + 1
        spark_label = (
            f"{row_label(kind, picked=picked)}, last {span} days: low {format_money(min(lows))}, "
            f"high {format_money(max(lows))}"
        )
        if current is not None:
            spark_label += f", now {format_money(current)}"

    return SideRead(
        kind=kind,
        action=action,
        chip=chip,
        line=line,
        detail=" · ".join(parts) or None,
        current=current,
        low=low,
        high=high,
        paid=None,
        low_on=low_on,
        counted_days=counted,
        days_tracked=days_tracked,
        trend=run_trend.direction if run_trend else None,
        trend_since=run_trend.since if run_trend else None,
        stale=stale,
        last_priced_at=as_utc(newest_priced[0]) if newest_priced else None,
        points=points,
        spark_label=spark_label,
        route=route,
        since=min((as_utc(at) for at, _, _ in priced), default=None),
    )


def one_ticket_insights(insights: dict[str, Any] | None, cheapest: Decimal | None) -> dict[str, Any] | None:
    """Google's route insights for a round trip priced as one ticket.

    Google's level is for its lowest price, two one-way tickets included, so
    "low" may be a price the one ticket does not reach. It is kept only when
    the cheapest one-ticket price is within the low end of Google's usual range.
    "Typical" and "high" stay: one ticket costs at least as much.
    """
    if insights is None or insights.get("price_level") != "low":
        return insights
    low = insights.get("typical_low")
    if low is not None and cheapest is not None and cheapest <= Decimal(low):
        return insights
    return {**insights, "price_level": None, "price_level_code": None}
