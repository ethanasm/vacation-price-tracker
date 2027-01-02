"""Parse stored snapshot offers and give each one a stable identity.

``price_snapshots.raw_data`` persists provider payloads as-is. Flights are read
only from checks made before SearchApi (Skiplagged, Kiwi, fast-flights), whose
prices stay in a trip's history; newer checks save theirs as boards. This module turns them into the provider-agnostic
``FlightOffer`` / ``HotelOffer`` schemas, and keys each offer so a user's
choice to stop tracking it survives across refreshes. It lives in services,
not the trips router, because the price aggregation in ``snapshot_prices``
(which the worker also imports) has to read the same offers and keys. The
per-item price helpers come from the leaf ``offer_prices`` module, never from
``snapshot_prices``, so the two can import each other's names without a cycle.
"""

import logging
import re
from collections.abc import Callable
from datetime import date
from functools import partial
from typing import Literal

from app.core.airlines import airline_display_name
from app.schemas.trip import FlightItinerary, FlightOffer, FlightSegment, HotelOffer
from app.services.hotel_identity import SEARCHAPI, hotel_name_key, property_key
from app.services.offer_prices import coerce_positive_price as _coerce_positive_price
from app.services.offer_prices import extract_price as _extract_price
from app.services.offer_prices import is_nightly_only_hotel as _is_nightly_only_hotel

logger = logging.getLogger(__name__)

OfferKind = Literal["flight", "hotel"]

# A two-character airline code, then the flight number.
_SEGMENT_ID = re.compile(r"^([A-Z0-9]{2})(\d{1,4})$")


def _parse_skiplagged_trip_segments(flight_id: str) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    """(carrier, number) of each flight out and back in a Skiplagged flight ID.

    ``SFO-CDG-2026-06-15-2026-06-22-trip=AC744-LH6825,TS251-AC401`` flies out on
    AC744 and LH6825 and back on TS251 and AC401. A trailing ``~`` marked a
    hidden-city fare. Both are empty when the ID names no flights.
    """
    _, found, trip = flight_id.partition("trip=")
    outbound, _, ret = trip.partition(",")
    return (_parse_leg_id(outbound), _parse_leg_id(ret)) if found else ([], [])


def _parse_leg_id(leg: str) -> list[tuple[str, str]]:
    matches = (_SEGMENT_ID.match(raw.strip().rstrip("~")) for raw in leg.split("-"))
    return [(match.group(1), match.group(2)) for match in matches if match]


def _opt_str(value: object) -> str | None:
    """Coerce a provider-native value to str, preserving None.

    Kiwi raw payloads are stored in snapshots as-is; a field that arrives as a
    number (e.g. a bare flight number) must not fail FlightSegment's str-typed
    validation and 500 the whole trip-detail response.
    """
    return None if value is None else str(value)


def _flight_designator(carrier: object, number: object) -> str | None:
    """Normalize a provider flight number to the full designator ("AS3361").

    `flight_number` is contractually the carrier-prefixed designator on every
    provider path: Skiplagged ids parse into f"{code}{num}", and Kiwi usually
    sends "AS3361" but has been observed sending a bare number. Provider
    quirks are normalized here at the source so clients render flight_number
    as-is and never concatenate carrier_code themselves (which double-prefixes
    to "AS AS3361"). A bare number is only prefixed when the carrier looks
    like a real IATA designator (2-3 chars, at least one letter).
    """
    num = (_opt_str(number) or "").strip()
    if not num:
        return None
    code = (_opt_str(carrier) or "").strip().upper()
    looks_iata = 2 <= len(code) <= 3 and any(ch.isalpha() for ch in code)
    if num[0].isdigit() and looks_iata:
        return f"{code}{num}"
    return num


def _parse_kiwi_itinerary(direction: str, leg: dict) -> FlightItinerary:
    """Build a FlightItinerary from a Kiwi structured leg (outbound/inbound).

    Kiwi exposes full per-segment detail (carrier, flight number, airports,
    times, durations), so unlike Skiplagged every segment gets real timestamps.
    """
    segments: list[FlightSegment] = []
    for seg in leg.get("segments") or []:
        if not isinstance(seg, dict):
            continue
        duration_seconds = seg.get("durationSeconds")
        segments.append(FlightSegment(
            carrier_code=_opt_str(seg.get("carrier")),
            flight_number=_flight_designator(seg.get("carrier"), seg.get("flightNumber")),
            departure_airport=_opt_str(seg.get("from")),
            arrival_airport=_opt_str(seg.get("to")),
            departure_time=_opt_str(seg.get("departureTime")),
            arrival_time=_opt_str(seg.get("arrivalTime")),
            duration_minutes=int(duration_seconds) // 60
            if isinstance(duration_seconds, (int, float))
            else None,
        ))
    total_seconds = leg.get("durationSeconds")
    stops = leg.get("stops")
    return FlightItinerary(
        direction=direction,
        segments=segments,
        total_duration_minutes=int(total_seconds) // 60
        if isinstance(total_seconds, (int, float))
        else None,
        stops=stops if isinstance(stops, int) else max(0, len(segments) - 1),
    )


def _parse_kiwi_flight_offer(item: dict, index: int) -> FlightOffer | None:
    """Parse a Kiwi-shaped flight offer (structured outbound/inbound legs)."""
    price = _coerce_positive_price(_extract_price(item))
    if price is None:
        return None

    outbound = item.get("outbound") if isinstance(item.get("outbound"), dict) else {}
    inbound = item.get("inbound") if isinstance(item.get("inbound"), dict) else None

    itineraries: list[FlightItinerary] = []
    if outbound.get("segments"):
        itineraries.append(_parse_kiwi_itinerary("outbound", outbound))
    if inbound and inbound.get("segments"):
        itineraries.append(_parse_kiwi_itinerary("return", inbound))

    out_segments = outbound.get("segments") or []
    first_seg = out_segments[0] if isinstance(out_segments, list) and out_segments and isinstance(out_segments[0], dict) else {}
    carrier_code = _opt_str(item.get("carrier_code") or first_seg.get("carrier"))

    return_flight_payload = None
    if inbound:
        in_segments = inbound.get("segments") or []
        in_first = in_segments[0] if isinstance(in_segments, list) and in_segments and isinstance(in_segments[0], dict) else {}
        in_duration = inbound.get("durationSeconds")
        return_flight_payload = {
            "flight_number": _flight_designator(in_first.get("carrier"), in_first.get("flightNumber")),
            "departure_time": _opt_str(inbound.get("departureTime")),
            "arrival_time": _opt_str(inbound.get("arrivalTime")),
            "duration_minutes": int(in_duration) // 60
            if isinstance(in_duration, (int, float))
            else None,
            "stops": inbound.get("stops", 0),
        }

    out_duration = outbound.get("durationSeconds")
    return FlightOffer(
        id=str(item.get("id") or index),
        airline_code=carrier_code,
        flight_number=_flight_designator(
            first_seg.get("carrier") or carrier_code,
            first_seg.get("flightNumber") or item.get("flight_number"),
        ),
        airline_name=_opt_str(item.get("airlines")) or airline_display_name(carrier_code),
        price=price,
        departure_time=_opt_str(item.get("departure_time") or outbound.get("departureTime")),
        arrival_time=_opt_str(item.get("arrival_time") or outbound.get("arrivalTime")),
        duration_minutes=item.get("duration_minutes")
        or (int(out_duration) // 60 if isinstance(out_duration, (int, float)) else None),
        stops=item.get("stops", outbound.get("stops", 0) or 0),
        return_flight=return_flight_payload,
        itineraries=itineraries,
    )


def _parse_kiwi_flight_offer_safe(item: dict, index: int) -> FlightOffer | None:
    """Parse a Kiwi offer, dropping (not raising on) malformed stored data.

    Snapshots persist provider payloads as-is; one bad offer must drop just
    that offer, never 500 the whole trip-detail response.
    """
    try:
        return _parse_kiwi_flight_offer(item, index)
    except Exception:  # noqa: BLE001 - one bad snapshot offer must not sink the response
        logger.warning(
            "Skipping unparseable Kiwi flight offer at index %d",
            index,
            extra={"event": "trips.kiwi_offer.unparseable", "offer_index": index},
        )
        return None


def _parse_fast_flights_itinerary(direction: str, segments: list) -> FlightItinerary:
    """Build a FlightItinerary from fast-flights structured segments.

    Segments carry airports, times, durations, and the full carrier +
    flight-number identity (extracted by our extended page parser)."""
    parsed: list[FlightSegment] = []
    total_minutes = 0
    have_all_durations = True
    for seg in segments:
        if not isinstance(seg, dict):
            continue
        duration = seg.get("durationMinutes")
        if isinstance(duration, int):
            total_minutes += duration
        else:
            have_all_durations = False
        parsed.append(FlightSegment(
            carrier_code=_opt_str(seg.get("carrier")),
            flight_number=_flight_designator(seg.get("carrier"), seg.get("flightNumber")),
            departure_airport=_opt_str(seg.get("from")),
            arrival_airport=_opt_str(seg.get("to")),
            departure_time=_opt_str(seg.get("departureTime")),
            arrival_time=_opt_str(seg.get("arrivalTime")),
            duration_minutes=duration if isinstance(duration, int) else None,
        ))
    return FlightItinerary(
        direction=direction,
        segments=parsed,
        total_duration_minutes=total_minutes if parsed and have_all_durations else None,
        stops=max(0, len(parsed) - 1),
    )


def _parse_fast_flights_return(item: dict) -> tuple[FlightItinerary | None, dict | None]:
    """Build the return itinerary + summary payload from ``return_segments``."""
    return_segments = (
        item.get("return_segments") if isinstance(item.get("return_segments"), list) else []
    )
    if not return_segments:
        return None, None
    return_itinerary = _parse_fast_flights_itinerary("return", return_segments)
    if not return_itinerary.segments:
        return None, None
    ret_first = return_itinerary.segments[0]
    ret_last = return_itinerary.segments[-1]
    ret_duration = item.get("return_duration_minutes")
    return return_itinerary, {
        "flight_number": ret_first.flight_number,
        "departure_time": ret_first.departure_time,
        "arrival_time": ret_last.arrival_time,
        "duration_minutes": ret_duration
        if isinstance(ret_duration, int)
        else return_itinerary.total_duration_minutes,
        "stops": return_itinerary.stops,
    }


def _fast_flights_airline_identity(
    item: dict, outbound_first: FlightSegment | None
) -> tuple[str | None, str | None]:
    """Resolve (airline_code, airline_name) for a fast-flights offer."""
    carrier_codes = item.get("carrier_codes")
    first_code = None
    if isinstance(carrier_codes, list) and carrier_codes:
        first_code = _opt_str(carrier_codes[0])
    airline_names = item.get("airline_names")
    airline_name = (
        ", ".join(str(n) for n in airline_names)
        if isinstance(airline_names, list) and airline_names
        else _opt_str(item.get("airlines")) or airline_display_name(first_code)
    )
    airline_code = (
        (outbound_first.carrier_code if outbound_first else None)
        or first_code
        or _opt_str(item.get("carrier_code"))
    )
    return airline_code, airline_name


def _parse_fast_flights_offer(item: dict, index: int) -> FlightOffer | None:
    """Parse a fast-flights-shaped offer (structured ``segments`` list).

    Round-trip offers are priced at the round-trip total; Google doesn't
    itemize the exact paired return, so the tracking fetch attaches
    same-airline **return options** (``return_segments``) that render as the
    return itinerary, with ``round_trip_total`` qualifying the pairing.
    """
    price = _coerce_positive_price(_extract_price(item))
    if price is None:
        return None

    segments = item.get("segments") if isinstance(item.get("segments"), list) else []
    itinerary = _parse_fast_flights_itinerary("outbound", segments)
    itineraries = [itinerary] if itinerary.segments else []

    return_itinerary, return_flight_payload = _parse_fast_flights_return(item)
    if return_itinerary is not None:
        itineraries.append(return_itinerary)

    outbound_first = itinerary.segments[0] if itinerary.segments else None
    airline_code, airline_name = _fast_flights_airline_identity(item, outbound_first)

    total_duration = item.get("duration_minutes")
    return FlightOffer(
        id=str(item.get("id") or index),
        airline_code=airline_code,
        flight_number=outbound_first.flight_number if outbound_first else None,
        airline_name=airline_name,
        price=price,
        departure_time=_opt_str(item.get("departure_time")),
        arrival_time=_opt_str(item.get("arrival_time")),
        duration_minutes=total_duration
        if isinstance(total_duration, int)
        else itinerary.total_duration_minutes,
        stops=item.get("stops") if isinstance(item.get("stops"), int) else itinerary.stops,
        return_flight=return_flight_payload,
        itineraries=itineraries,
        round_trip_total=bool(item.get("round_trip_total")),
    )


def _parse_fast_flights_offer_safe(item: dict, index: int) -> FlightOffer | None:
    """Parse a fast-flights offer, dropping (not raising on) malformed stored data."""
    try:
        return _parse_fast_flights_offer(item, index)
    except Exception:  # noqa: BLE001 - one bad snapshot offer must not sink the response
        logger.warning(
            "Skipping unparseable fast-flights offer at index %d",
            index,
            extra={"event": "trips.fast_flights_offer.unparseable", "offer_index": index},
        )
        return None


def _round_trip_stops(
    stops: int, itineraries: list[FlightItinerary], return_flight: dict | None
) -> int:
    """The most stops on any known leg of an offer.

    Providers report a top-level ``stops`` for the outbound leg only, so a
    nonstop outbound paired with a connecting return read as nonstop. In VPT
    an offer is nonstop only when *every* leg is, so ``FlightOffer.stops`` is
    the worst known leg's count. A round-trip-priced offer with no itemized
    return (``round_trip_total`` and no return itinerary) can still be 0 here:
    its return is unknown, which clients label rather than call nonstop.
    """
    legs = [stops, *(it.stops for it in itineraries)]
    return_stops = (return_flight or {}).get("stops")
    if isinstance(return_stops, int) and not isinstance(return_stops, bool):
        legs.append(return_stops)
    return max(0, *legs)


def _parse_flight_offer(item: dict, index: int, flights_data: dict) -> FlightOffer | None:
    """Parse one stored flight offer, whichever provider it came from.

    ``stops`` is normalized here, once, for every provider: see
    ``_round_trip_stops``.
    """
    offer = _parse_provider_flight_offer(item, index, flights_data)
    if offer is not None:
        offer.stops = _round_trip_stops(offer.stops, offer.itineraries, offer.return_flight)
    return offer


def _parse_provider_flight_offer(
    item: dict, index: int, flights_data: dict
) -> FlightOffer | None:
    """Parse a single Skiplagged-shaped flight offer from raw data.

    Skiplagged offers have flattened fields:
        id, airlines, carrier_code, departure_airport, arrival_airport,
        departure_time, arrival_time, duration_minutes, stops, price,
        price_currency, booking_link, provider

    Flight numbers are embedded in the id field (e.g., "trip=AC744-LH6825,TS251").
    """
    if not isinstance(item, dict):
        return None

    # fast-flights offers carry a flat structured ``segments`` list.
    if item.get("provider") == "fast_flights":
        return _parse_fast_flights_offer_safe(item, index)

    # Kiwi offers carry structured outbound/inbound legs with full segment
    # data — no flight-id string parsing needed.
    if item.get("provider") == "kiwi" or isinstance(item.get("outbound"), dict):
        return _parse_kiwi_flight_offer_safe(item, index)

    price = _coerce_positive_price(_extract_price(item))
    if price is None:
        return None

    flight_id = item.get("id") or str(index)
    outbound_segs, return_segs = _parse_skiplagged_trip_segments(str(flight_id))

    # Primary flight number from first outbound segment
    first_flight_number = None
    if outbound_segs:
        code, num = outbound_segs[0]
        first_flight_number = f"{code}{num}"

    # Build full itineraries from parsed segments + endpoint data
    itineraries: list[FlightItinerary] = []
    if outbound_segs:
        itineraries.append(_build_skiplagged_itinerary(
            direction="outbound",
            parsed_segs=outbound_segs,
            departure_airport=item.get("departure_airport"),
            arrival_airport=item.get("arrival_airport"),
            departure_time=item.get("departure_time"),
            arrival_time=item.get("arrival_time"),
            duration_minutes=item.get("duration_minutes"),
        ))

    return_flight_payload = None
    if return_segs:
        return_flight_payload, return_itinerary = _build_skiplagged_return(item, return_segs)
        itineraries.append(return_itinerary)

    return FlightOffer(
        id=str(flight_id),
        airline_code=item.get("carrier_code") or (outbound_segs[0][0] if outbound_segs else None),
        flight_number=first_flight_number or item.get("flight_number"),
        airline_name=item.get("airlines") or item.get("airline_name"),
        price=price,
        departure_time=item.get("departure_time"),
        arrival_time=item.get("arrival_time"),
        duration_minutes=item.get("duration_minutes"),
        stops=item.get("stops", 0),
        return_flight=return_flight_payload,
        itineraries=itineraries,
    )


def _build_skiplagged_return(
    item: dict, return_segs: list[tuple[str, str]]
) -> tuple[dict, FlightItinerary]:
    """Build the return-leg payload + itinerary for a Skiplagged-shaped offer."""
    return_raw = item.get("return_flight") or item.get("returnFlight") or {}
    # Copy: the item is the stored snapshot's raw_data, and normalizing below
    # must not write the flattened keys back into it.
    return_raw = dict(return_raw) if isinstance(return_raw, dict) else {}
    # Skiplagged nests times under departure/arrival sub-dicts
    if "departure" in return_raw and isinstance(return_raw["departure"], dict):
        return_raw.setdefault("departure_time", return_raw["departure"].get("dateTime"))
        return_raw.setdefault("departure_airport", return_raw["departure"].get("airport"))
    if "arrival" in return_raw and isinstance(return_raw["arrival"], dict):
        return_raw.setdefault("arrival_time", return_raw["arrival"].get("dateTime"))
        return_raw.setdefault("arrival_airport", return_raw["arrival"].get("airport"))
    return_code, return_num = return_segs[0]
    return_flight_payload = {
        "flight_number": f"{return_code}{return_num}",
        "departure_time": return_raw.get("departure_time"),
        "arrival_time": return_raw.get("arrival_time"),
        "duration_minutes": return_raw.get("duration_minutes"),
        "stops": max(0, len(return_segs) - 1),
    }
    return_itinerary = _build_skiplagged_itinerary(
        direction="return",
        parsed_segs=return_segs,
        departure_airport=return_raw.get("departure_airport"),
        arrival_airport=return_raw.get("arrival_airport"),
        departure_time=return_raw.get("departure_time"),
        arrival_time=return_raw.get("arrival_time"),
        duration_minutes=return_raw.get("duration_minutes"),
    )
    return return_flight_payload, return_itinerary


def _build_skiplagged_itinerary(
    *,
    direction: str,
    parsed_segs: list[tuple[str, str]],
    departure_airport: str | None,
    arrival_airport: str | None,
    departure_time: str | None,
    arrival_time: str | None,
    duration_minutes: int | None,
) -> FlightItinerary:
    """Build a FlightItinerary from parsed segment codes and endpoint data.

    Skiplagged exposes endpoint-level times only; intermediate segments are
    represented without precise timestamps (None) since the API doesn't surface them.
    """
    segments: list[FlightSegment] = []
    n = len(parsed_segs)
    for i, (code, num) in enumerate(parsed_segs):
        is_first = i == 0
        is_last = i == n - 1
        segments.append(FlightSegment(
            carrier_code=code,
            flight_number=f"{code}{num}",
            departure_airport=departure_airport if is_first else None,
            arrival_airport=arrival_airport if is_last else None,
            departure_time=departure_time if is_first else None,
            arrival_time=arrival_time if is_last else None,
            duration_minutes=duration_minutes if n == 1 else None,
        ))
    return FlightItinerary(
        direction=direction,
        segments=segments,
        total_duration_minutes=duration_minutes,
        stops=max(0, n - 1),
    )


_BREAKFAST_INCLUDED = frozenset({"free breakfast", "breakfast included"})
_BREAKFAST_EXTRA = frozenset({"breakfast ($)"})


def _breakfast(amenities: object) -> Literal["included", "extra"] | None:
    """Whether breakfast is free or costs extra. Plain "Breakfast" doesn't say, so it is unknown."""
    if not isinstance(amenities, list):
        return None
    names = {a.strip().lower() for a in amenities if isinstance(a, str)}
    if names & _BREAKFAST_INCLUDED:
        return "included"
    return "extra" if names & _BREAKFAST_EXTRA else None


def _review_rating(value: object) -> float | None:
    """Guests' score out of 5, or None for anything else."""
    if isinstance(value, bool) or not isinstance(value, int | float) or not 0 < value <= 5:
        return None
    return round(float(value), 1)


def _parse_hotel_offer(item: dict, index: int) -> HotelOffer | None:
    """Parse a single Skiplagged-shaped hotel offer from raw data.

    Hotel offers include rooms array with per-room pricing; we take the cheapest
    room total as the representative price.
    """
    if not isinstance(item, dict) or _is_nightly_only_hotel(item):
        return None
    price = _coerce_positive_price(_extract_price(item))
    if price is None:
        return None
    # Description: concatenate room titles if present, else fallback to top-level fields
    description = item.get("description")
    if not description:
        rooms = item.get("rooms")
        if isinstance(rooms, list) and rooms:
            titles = [r.get("title") for r in rooms if isinstance(r, dict) and r.get("title")]
            if titles:
                description = ", ".join(titles[:3])
    # Rating arrives either normalized (star_rating int) or Skiplagged-raw
    # ({"stars": 5, "text": "5 stars"}); coerce both to a plain int. bool is
    # excluded explicitly — isinstance(True, int) holds in Python, and a stray
    # boolean must not become a 1-star rating.
    rating = item.get("rating") or item.get("star_rating")
    if isinstance(rating, dict):
        rating = rating.get("stars")
    if isinstance(rating, bool) or not isinstance(rating, int):
        rating = None
    return HotelOffer(
        id=str(item.get("id") or item.get("hotelId") or index),
        name=item.get("name") or item.get("hotelName", f"Hotel {index + 1}"),
        price=price,
        rating=rating,
        review_rating=_review_rating(item.get("review_rating")),
        breakfast=_breakfast(item.get("amenities")),
        address=item.get("address") or item.get("location"),
        description=description,
    )


def _designator_key(flight_number: str | None) -> str | None:
    """Uppercase a flight designator and drop any whitespace ("ua 670" → "UA670")."""
    if flight_number is None:
        return None
    return "".join(flight_number.split()).upper() or None


def _leg_key(itinerary: FlightItinerary | None) -> str | None:
    """``<first segment departure date>:<comma-joined designators>`` for one leg.

    None when the leg has no segments, any segment lacks a flight number, or
    the first segment has no ISO departure date. Only the first segment's time
    is read, because Skiplagged itineraries carry a time on that segment only.
    """
    if itinerary is None or not itinerary.segments:
        return None
    designators = [_designator_key(seg.flight_number) for seg in itinerary.segments]
    if any(d is None for d in designators):
        return None
    leg_date = (itinerary.segments[0].departure_time or "")[:10]
    try:
        date.fromisoformat(leg_date)
    except ValueError:
        return None
    return f"{leg_date}:{','.join(designators)}"


def _first_leg(offer: FlightOffer, direction: str) -> FlightItinerary | None:
    return next((it for it in offer.itineraries if it.direction == direction), None)


def flight_offer_key(offer: FlightOffer) -> str | None:
    """Provider-agnostic identity of a flight combination (``f1:`` keys).

    ``f1:<outbound leg>[|<return leg>]``. A fast-flights round trip
    (``round_trip_total``) is keyed on its outbound leg plus ``|rt``: the
    attached return is a same-airline option, not the priced pairing, and it
    changes between refreshes. No fallback to ``offer.id``: Kiwi and
    fast-flights ids fall back to the row index, which is not an identity.
    """
    outbound = _leg_key(_first_leg(offer, "outbound"))
    if outbound is None:
        return None
    if offer.round_trip_total:
        return f"f1:{outbound}|rt"
    return_itinerary = _first_leg(offer, "return")
    if return_itinerary is None:
        return f"f1:{outbound}"
    inbound = _leg_key(return_itinerary)
    if inbound is None:
        return None
    return f"f1:{outbound}|{inbound}"


def hotel_offer_key(offer: HotelOffer, provider: object = None) -> str | None:
    """The property for a hotel from SearchApi (``h2:``), the name for any other (``h1:``)."""
    return property_key(offer.id) if provider == SEARCHAPI else hotel_name_key(offer.name)


def _leg_label(itinerary: FlightItinerary | None) -> str:
    if itinerary is None:
        return ""
    return " + ".join(seg.flight_number for seg in itinerary.segments if seg.flight_number)


def flight_offer_label(offer: FlightOffer) -> str:
    """Human label for a flight combination: ``UA2318 + AS1118 / UA1719``."""
    outbound = _leg_label(_first_leg(offer, "outbound"))
    if offer.round_trip_total:
        label = f"{outbound} · return included" if outbound else ""
    else:
        label = " / ".join(
            part for part in (outbound, _leg_label(_first_leg(offer, "return"))) if part
        )
    return label or offer.airline_name or offer.flight_number or "Flight"


def hotel_offer_label(offer: HotelOffer) -> str:
    """Human label for a hotel: its name."""
    return offer.name


def _safe_key(
    key_fn: Callable[..., str | None],
    offer: FlightOffer | HotelOffer,
    kind: OfferKind,
    index: int,
) -> str | None:
    """Compute one offer's key; a malformed offer degrades to "no key"."""
    try:
        return key_fn(offer)
    except Exception:  # noqa: BLE001 - one bad offer must not sink the trip response
        logger.warning(
            "Could not compute a stable key for a %s offer at index %d",
            kind,
            index,
            extra={"event": "offers.stable_key.failed", "kind": kind, "offer_index": index},
        )
        return None


def _offer_items(section: object) -> list:
    """The stored offer list of a ``raw_data`` section, or [] when malformed."""
    if not isinstance(section, dict):
        return []
    items = section.get("data") or section.get("offers") or []
    return items if isinstance(items, list) else []


def _log_parse_failure(kind: OfferKind, index: int) -> None:
    logger.warning(
        "Skipping a %s offer at index %d that failed to parse",
        kind,
        index,
        extra={"event": "offers.parse.failed", "kind": kind, "offer_index": index},
    )


def _has_hotel_name(item: dict) -> bool:
    """True when the stored item names its hotel.

    ``_parse_hotel_offer`` names an unnamed row ``"Hotel <n>"`` after its
    position, which is not an identity: keying it would hide whichever
    unnamed hotel lands in that row on the next refresh.
    """
    name = item.get("name") or item.get("hotelName")
    return isinstance(name, str) and bool(name.strip())


def _keyed_flight_offer(item: object, index: int, flights_data: dict) -> FlightOffer | None:
    try:
        offer = _parse_flight_offer(item, index, flights_data)
    except Exception:  # noqa: BLE001 - one bad stored offer must not sink the caller
        _log_parse_failure("flight", index)
        return None
    if offer is not None:
        offer.stable_key = _safe_key(flight_offer_key, offer, "flight", index)
    return offer


def _keyed_hotel_offer(item: object, index: int) -> HotelOffer | None:
    try:
        offer = _parse_hotel_offer(item, index)
    except Exception:  # noqa: BLE001 - one bad stored offer must not sink the caller
        _log_parse_failure("hotel", index)
        return None
    if offer is not None:
        has_name = isinstance(item, dict) and _has_hotel_name(item)
        provider = item.get("provider") if isinstance(item, dict) and item.get("id") else None
        key_of = partial(hotel_offer_key, provider=provider)
        offer.stable_key = _safe_key(key_of, offer, "hotel", index) if has_name else None
    return offer


def parse_snapshot_offers(
    raw_data: dict | None,
) -> tuple[list[FlightOffer], list[HotelOffer]]:
    """Every parseable flight and hotel offer in a snapshot's ``raw_data``.

    Never raises on stored data: an item a parser rejects is skipped and
    logged as ``offers.parse.failed``. Each offer's ``stable_key`` is set here
    (never in the per-provider parsers), and left None when it can't be
    computed.
    """
    raw = raw_data if isinstance(raw_data, dict) else {}
    flights_data = raw.get("flights")
    flight_offers = [
        offer
        for i, item in enumerate(_offer_items(flights_data))
        if (offer := _keyed_flight_offer(item, i, flights_data)) is not None
    ]
    hotel_offers = [
        offer
        for i, item in enumerate(_offer_items(raw.get("hotels")))
        if (offer := _keyed_hotel_offer(item, i)) is not None
    ]
    return flight_offers, hotel_offers
