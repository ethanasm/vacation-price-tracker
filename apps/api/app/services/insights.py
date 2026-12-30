"""Per-side buy-now/wait reads for the home page's insight cards.

Everything here is pure: no database, Redis or clock. A side (flights or
hotels) is read against the trip's own price history, with the trip page's rule
(``apps/web/src/lib/pair-verdict.ts``, mirrored in ``apps/mobile/lib``). The
constants below are copied from that file and pinned by a parity test. The
read describes a trend, never a forecast. The copy it returns is user-facing,
rendered verbatim by both clients.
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

# Copied from lib/pair-verdict.ts; tests/services/test_insights_parity.py fails on drift.
VERDICT_MIN_DAYS = 5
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
INSIGHTS_VERSION = 4

# Summary.
SUMMARY_TIMEOUT = timedelta(seconds=10)
SUMMARY_MAX_CHARS = 400
SUMMARY_MAX_TOKENS = 800

Action = Literal["booked", "learning", "buy_now", "good_price", "wait", "above_low"]

_CHIPS: dict[str, str] = {
    "buy_now": "Buy now",
    "good_price": "Good price",
    "wait": "Wait",
    "above_low": "Above its low",
    "learning": "Still learning",
}
_ROW_LABELS = {"flight": "Cheapest flights", "hotel": "Cheapest hotel"}
_ROUTE_LEVELS = {"low", "typical", "high"}
_ROUTE_SENTENCES = {"low": "Route fares are low right now", "high": "Route fares are high right now"}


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


def hotel_source(raw_data: object) -> str | None:
    """``SEARCHAPI`` when a snapshot's hotel prices came from it, else None.

    It lists other hotels, at other sellers' prices, than checks before it
    did, so their prices are never compared.
    """
    hotels = raw_data.get("hotels") if isinstance(raw_data, dict) else None
    return SEARCHAPI if isinstance(hotels, dict) and hotels.get("provider") in (SEARCHAPI, MOCK_SOURCE) else None


def priced_nights(raw_data: object, trip: _TripShape) -> tuple[date | None, date | None]:
    """``recorded_stay``, else the trip's flight dates.

    The worker priced hotels for the flight dates, whatever the trip's hotel
    dates were, until it recorded the stay (2026-12-29).
    """
    stay = recorded_stay(raw_data)
    return stay if stay[0] is not None else (trip.depart_date, trip.return_date)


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
    )


def trip_signature(
    trip: _TripShape, basis_key: str | None = None, stay: tuple[date, date | None] | None = None
) -> Signature:
    """The search a trip asks for now (``NO_RETURN`` on a one-way trip).

    ``stay`` is the hotel's check-in and check-out (``stay_dates``); without
    it the hotel side compares the trip's depart and return dates.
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
        no_hotels = kind == "hotel" and point[1] is None and point[2].check_in is None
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
    """One side's read, mirroring ``SideInsight`` (points are ``(day, price)``)."""

    kind: OfferKind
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


def row_label(kind: OfferKind, *, picked: bool = False) -> str:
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


def _route_parts(route: RouteBandValue, *, line_is_route: bool) -> list[str]:
    parts: list[str] = []
    if not line_is_route and route.price_level in _ROUTE_LEVELS:
        parts.append(f"Route fares {route.price_level}")
    if route.typical_low is not None and route.typical_high is not None:
        parts.append(f"usually {format_money(Decimal(route.typical_low))}–{format_money(Decimal(route.typical_high))}")
    parts.append("via Google")
    return parts


def _wait_or_above_low(days_to_departure: int) -> Action:
    """``Wait`` stops making sense close to departure: it reads ``Above its low`` instead."""
    return "above_low" if days_to_departure <= NEAR_DEPARTURE_DAYS else "wait"


def _verdict(
    *,
    current: Decimal | None,
    low: Decimal | None,
    low_on: date | None,
    counted: int,
    days_tracked: int,
    route: RouteBandValue | None,
    days_to_departure: int,
) -> tuple[Action, str, bool]:
    """The action and line for a side, and whether the line is Google's route sentence."""
    if current is None or low is None or low_on is None:
        return "learning", "Waiting for the first check", False
    if counted < VERDICT_MIN_DAYS:
        level = route.price_level if route else None
        if level == "low":
            return "good_price", _ROUTE_SENTENCES[level], True
        if level == "high":
            # Near departure "Above its low" could be false (today may be the low), so it stays learning.
            action: Action = "learning" if days_to_departure <= NEAR_DEPARTURE_DAYS else "wait"
            return action, _ROUTE_SENTENCES[level], True
        return "learning", f"Tracking for {counted} day{'' if counted == 1 else 's'}", False
    if current <= low:
        return "buy_now", f"Lowest in {days_tracked} days", False
    above = format_money(current - low)
    if current - low <= max(low * NEAR_LOW_PCT, NEAR_LOW_FLOOR):
        return "good_price", f"{above} above its low of {format_money(low)}", False
    return (
        _wait_or_above_low(days_to_departure),
        f"{above} above the {low_on:%b} {low_on.day} low of {format_money(low)}",
        False,
    )


def side_read(
    kind: OfferKind,
    run: Sequence[SidePoint],
    *,
    bought: BoughtSide | None,
    route: RouteBandValue | None,
    depart_date: date,
    newest_at: datetime | None,
    now: datetime,
    picked: bool = False,
) -> SideRead:
    """Read one side of a trip: where its cheapest price today sits in its own run.

    ``run`` is the side's points for the trip's current search (see
    :func:`current_run`). ``newest_at`` is the trip's newest snapshot, priced
    or not; ``route`` is ignored for hotels. ``picked`` says the run is one
    picked hotel's: when the newest check has no price for it, the side has no
    price now and no verdict, and its last price is only history.
    """
    if bought is not None:
        return _booked(kind, bought)

    today = as_utc(now).date()
    route = route if kind == "flight" else None
    series = daily_series(run)
    stale = newest_at is not None and as_utc(now) - as_utc(newest_at) > STALE
    priced = [p for p in run if p[1] is not None]
    newest_priced = max(priced, key=lambda p: as_utc(p[0]), default=None)

    unlisted = picked and bool(run) and max(run, key=lambda p: as_utc(p[0]))[1] is None
    current = newest_priced[1] if newest_priced and not unlisted else None
    low = min((price for _, price in series), default=None)
    high = max((price for _, price in series), default=None)
    low_on = max((day for day, price in series if price == low), default=None)
    counted = len(series)
    days_tracked = (series[-1][0] - series[0][0]).days + 1 if series else 0
    run_trend = trend(series)

    action, line, line_is_route = _verdict(
        current=current,
        low=low,
        low_on=low_on,
        counted=counted,
        days_tracked=days_tracked,
        route=route,
        days_to_departure=(depart_date - today).days,
    )
    chip = _CHIPS[action]

    parts: list[str] = []
    if unlisted:
        action, chip, line, run_trend = "learning", None, "Not in the last check", None
        if newest_priced is not None:
            seen = as_utc(newest_priced[0])
            parts.append(f"Last price {format_money(newest_priced[1])}, {seen:%b} {seen.day}")
    if run_trend is not None:
        word = {"up": "Rising", "down": "Falling", "flat": "Steady"}[run_trend.direction]
        parts.append(f"{word} since {day_word(run_trend.since, today)}")
    if route is not None:
        parts.extend(_route_parts(route, line_is_route=line_is_route))
    if stale and newest_at is not None:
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
