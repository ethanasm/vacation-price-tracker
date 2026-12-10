"""Extended parser for Google Flights pages fetched via the fast-flights library.

The upstream ``fast_flights.parser`` reads only the "best flights" section
(``payload[3][0]``) and skips per-segment airline identity. This parser — a
sibling of ``skiplagged_parser.py`` in spirit — reads the same embedded JS
payload but extracts everything the tracker needs (verified empirically
against live pages, 2026-07):

- **both** itinerary sections: "best" (``payload[3][0]``) and the additional
  departing options (``payload[2][0]``) that the library drops — the cheapest
  fare regularly hides in the second section;
- per-segment **carrier code and flight number** (``segment[22]`` =
  ``[carrier, number, ..., airline name]``), which the library ignores
  entirely;
- the page's airline code->name metadata (``payload[7][1][1]``);
- Google's **price insights** block (``payload[5]``, verified 2026-12 against
  the page's own "Prices are currently typical ... usually cost between $90-210"
  panel): price level, current lowest price, typical range, and a daily price
  history for the exact search. The library only exposes this through its
  paid SearchAPI integration.

Payload indexes are Google's obfuscated structure and can drift; every read is
guarded so a shape change degrades to missing fields, not a crash.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any

from fast_flights import FlightsNotFound
from selectolax.lexbor import LexborHTMLParser

logger = logging.getLogger(__name__)


@dataclass
class ParsedSegment:
    """One flight segment with full identity and local timestamps."""

    from_code: str | None = None
    from_name: str | None = None
    to_code: str | None = None
    to_name: str | None = None
    departure: datetime | None = None
    arrival: datetime | None = None
    duration_minutes: int | None = None
    plane_type: str | None = None
    carrier: str | None = None
    flight_number: str | None = None
    airline_name: str | None = None

    @property
    def designator(self) -> str | None:
        """Full carrier-prefixed flight designator, e.g. ``"AS943"``."""
        if self.carrier and self.flight_number:
            return f"{self.carrier}{self.flight_number}"
        return None


@dataclass
class ParsedItinerary:
    """One itinerary (price + segments) from either page section."""

    price: int | None = None
    airline_names: list[str] = field(default_factory=list)
    segments: list[ParsedSegment] = field(default_factory=list)
    is_best: bool = False


# ``payload[5][0]`` codes matched to the page's wording. Google uses more than
# one code for "typical": 3 (first probe) and 4 (2026-12-09, SFO-JFK round
# trip, whose page read "$317 is typical", usual $200–340). "high" has not
# been observed yet, so its code (and any other) maps to None, not a guess.
PRICE_LEVEL_CODES: dict[int, str] = {1: "low", 3: "typical", 4: "typical"}


@dataclass
class ParsedPriceInsights:
    """Google's price insights for one search (``payload[5]``).

    ``payload[5][2]`` / ``[3]`` are left out: they are not decoded yet.
    """

    price_level: str | None = None
    price_level_code: int | None = None
    """Raw ``payload[5][0]``, kept so unmapped codes (e.g. "high") can be read later."""
    lowest_price: int | None = None
    typical_low: int | None = None
    typical_high: int | None = None
    history: list[tuple[date, int]] = field(default_factory=list)
    """Daily ``(date, price)`` points for this exact search, sorted oldest first."""


def price_insights_to_json(insights: ParsedPriceInsights) -> dict[str, Any]:
    """JSON-safe form of the insights (history dates as ISO strings)."""
    return {
        "price_level": insights.price_level,
        "price_level_code": insights.price_level_code,
        "lowest_price": insights.lowest_price,
        "typical_low": insights.typical_low,
        "typical_high": insights.typical_high,
        "history": [[day.isoformat(), price] for day, price in insights.history],
    }


@dataclass
class ParsedPage:
    itineraries: list[ParsedItinerary] = field(default_factory=list)
    airline_code_to_name: dict[str, str] = field(default_factory=dict)
    price_insights: ParsedPriceInsights | None = None


def _extract_payload(html: str) -> Any:
    parser = LexborHTMLParser(html)
    script = parser.css_first(r"script.ds\:1")
    if script is None:
        raise ValueError("Google Flights payload script not found (blocked or changed page)")
    data = script.text().split("data:", 1)[1].rsplit(",", 1)[0]
    if data.endswith("errorHasStatus: true"):
        raise FlightsNotFound("no flights found; received error")
    return json.loads(data)


def _at(node: Any, *indexes: int) -> Any:
    """Nested list access returning None on any shape mismatch."""
    for i in indexes:
        if not isinstance(node, list) or i >= len(node):
            return None
        node = node[i]
    return node


def _to_datetime(date_part: Any, time_part: Any) -> datetime | None:
    """Combine ``[y, m, d]`` + ``[h]``/``[h, m]`` payload arrays (local time).

    Google omits trailing zero components: a 2:00 PM departure arrives as
    ``[14]``, midnight as ``None``/``[]``.
    """
    if not isinstance(date_part, list) or len(date_part) != 3:
        return None
    time_part = time_part if isinstance(time_part, list) else []
    hour = time_part[0] if len(time_part) >= 1 and isinstance(time_part[0], int) else 0
    minute = time_part[1] if len(time_part) >= 2 and isinstance(time_part[1], int) else 0
    try:
        return datetime(date_part[0], date_part[1], date_part[2], hour, minute)
    except (TypeError, ValueError):
        return None


def _int_or_none(value: Any) -> int | None:
    # bool is an int subclass; a stray True/False is not a price.
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _price_or_none(value: Any) -> int | None:
    price = _int_or_none(value)
    return price if price is not None and price > 0 else None


# History stamps outside this window are a unit or index drift (seconds,
# microseconds), not a date: skipped rather than parsed into 1970 or year 58910.
_HISTORY_MS_MIN = int(datetime(2000, 1, 1, tzinfo=UTC).timestamp() * 1000)
_HISTORY_MS_MAX = int(datetime(2100, 1, 1, tzinfo=UTC).timestamp() * 1000)

# Each point is midnight in the *origin airport's* zone (verified live
# 2026-12: SFO 07:00Z, LHR 00:00Z, AKL 11:00Z). Shifting by 13h before taking
# the UTC date recovers that local date for any origin from UTC-10 (Hawaii)
# through UTC+13 (New Zealand summer, Tonga, Samoa). Origins at UTC-11
# (American Samoa, Niue) or UTC+14 (Kiribati Line Islands) land a day late or
# early; exact handling would need an airport time-zone table.
_ORIGIN_MIDNIGHT_SHIFT = timedelta(hours=13)


def _history_date(epoch_ms: int) -> date | None:
    """Origin-local calendar date of a history point, or None if implausible."""
    if not _HISTORY_MS_MIN <= epoch_ms < _HISTORY_MS_MAX:
        return None
    return (datetime.fromtimestamp(epoch_ms / 1000, UTC) + _ORIGIN_MIDNIGHT_SHIFT).date()


def _parse_price_insights(block: Any) -> ParsedPriceInsights | None:
    if not isinstance(block, list):
        return None
    level_code = _int_or_none(_at(block, 0))
    series = _at(block, 10, 0)
    history: list[tuple[date, int]] = []
    for point in series if isinstance(series, list) else []:
        stamp, price = _int_or_none(_at(point, 0)), _price_or_none(_at(point, 1))
        day = _history_date(stamp) if stamp is not None else None
        if day is not None and price is not None:
            history.append((day, price))
    history.sort(key=lambda point: point[0])
    typical_low = _price_or_none(_at(block, 4, 1))
    typical_high = _price_or_none(_at(block, 5, 1))
    if typical_low is not None and typical_high is not None and typical_low > typical_high:
        # An inverted range means the indexes moved, not a real range.
        typical_low = typical_high = None
    insights = ParsedPriceInsights(
        price_level=PRICE_LEVEL_CODES.get(level_code) if level_code is not None else None,
        price_level_code=level_code,
        lowest_price=_price_or_none(_at(block, 1, 1)),
        typical_low=typical_low,
        typical_high=typical_high,
        history=history,
    )
    if insights == ParsedPriceInsights():
        return None
    return insights


def _safe_price_insights(block: Any) -> ParsedPriceInsights | None:
    """Optional extra: a failure here must never cost the page its fares."""
    try:
        return _parse_price_insights(block)
    except Exception as exc:  # noqa: BLE001 - payload drift comes in many shapes
        logger.warning(
            "Google price insights unparseable; fares kept",
            exc_info=exc,
            extra={"event": "fast_flights.price_insights_unparsed"},
        )
        return None


def _parse_segment(seg: Any) -> ParsedSegment | None:
    if not isinstance(seg, list) or len(seg) < 22:
        return None
    identity = _at(seg, 22) or []
    carrier = _at(identity, 0)
    number = _at(identity, 1)
    duration = _at(seg, 11)
    return ParsedSegment(
        from_code=_at(seg, 3) if isinstance(_at(seg, 3), str) else None,
        from_name=_at(seg, 4) if isinstance(_at(seg, 4), str) else None,
        to_code=_at(seg, 6) if isinstance(_at(seg, 6), str) else None,
        to_name=_at(seg, 5) if isinstance(_at(seg, 5), str) else None,
        departure=_to_datetime(_at(seg, 20), _at(seg, 8)),
        arrival=_to_datetime(_at(seg, 21), _at(seg, 10)),
        duration_minutes=duration if isinstance(duration, int) else None,
        plane_type=_at(seg, 17) if isinstance(_at(seg, 17), str) else None,
        carrier=str(carrier) if isinstance(carrier, str) and carrier else None,
        flight_number=str(number) if isinstance(number, (str, int)) and number else None,
        airline_name=_at(identity, 3) if isinstance(_at(identity, 3), str) else None,
    )


def _parse_itinerary(item: Any, is_best: bool) -> ParsedItinerary | None:
    flight = _at(item, 0)
    if not isinstance(flight, list):
        return None
    price = _at(item, 1, 0, 1)
    names = _at(flight, 1)
    segments = []
    for seg in _at(flight, 2) or []:
        parsed = _parse_segment(seg)
        if parsed is not None:
            segments.append(parsed)
    if not segments:
        return None
    return ParsedItinerary(
        price=price if isinstance(price, int) else None,
        airline_names=[str(n) for n in names if isinstance(n, str)] if isinstance(names, list) else [],
        segments=segments,
        is_best=is_best,
    )


def parse_flights_page(html: str) -> ParsedPage:
    """Parse a Google Flights results page into itineraries + airline metadata.

    Returns best-section itineraries first (Google's own ranking), then the
    additional departing options. Raises ``FlightsNotFound`` on Google's
    explicit no-flights answer and ``ValueError`` when the payload script is
    absent (blocked/unparseable page — callers treat that as transient).
    """
    payload = _extract_payload(html)

    code_to_name: dict[str, str] = {}
    for entry in _at(payload, 7, 1, 1) or []:
        code, name = _at(entry, 0), _at(entry, 1)
        if isinstance(code, str) and isinstance(name, str) and code:
            code_to_name[code.upper()] = name

    itineraries: list[ParsedItinerary] = []
    for section_index, is_best in ((3, True), (2, False)):
        for item in _at(payload, section_index, 0) or []:
            parsed = _parse_itinerary(item, is_best)
            if parsed is not None:
                itineraries.append(parsed)

    return ParsedPage(
        itineraries=itineraries,
        airline_code_to_name=code_to_name,
        price_insights=_safe_price_insights(_at(payload, 5)),
    )
