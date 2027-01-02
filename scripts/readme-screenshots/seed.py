"""Seed a throwaway database with one made-up traveler for the README screenshots.

Run by scripts/readme-screenshots.sh against its own database (never the dev
one). Writes a user, five trips from SFO with their preferences and alert
rules, and one price snapshot per trip per day, so the real API computes the
trip list, insights, charts and verdicts the screenshots show. The trip list
sorts newest first, so history lengths also set the order (Lisbon on top).

Snapshots store payloads the API can read: flights in the structured shape saved
before SearchApi (Kiwi's), hotels in the worker's shape (with a stay total).
Prices follow a seeded random walk shaped per trip, so reruns show the same
prices; trip dates are offsets from today, so they never go stale. Usage: ``python seed.py <output-json>``; it writes the user id and
trip ids there for the capture specs.
"""

from __future__ import annotations

import asyncio
import json
import random
import sys
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal

import app.models  # noqa: F401  (registers every table on the metadata)
from app.core.constants import CabinClass, RoomSelectionMode, StopsMode, ThresholdType, TripStatus
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.db.session import AsyncSessionLocal, async_engine
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.models.user import User
from sqlalchemy import text
from sqlmodel import SQLModel

USER_EMAIL = "jordan.reyes@example.com"
# Fixed ids, so a rerun keeps the user id baked into the mobile bundle's token.
NAMESPACE = uuid.UUID("6f1c2d0e-4b7a-4e43-9a51-2f0d7c3b8e11")


def fixed_id(name: str) -> uuid.UUID:
    return uuid.uuid5(NAMESPACE, name)


# Switched on in production but off in a new database, so the pictures show what people see.
LIVE_FLAGS = (
    FeatureFlags.TRIP_DETAIL_V2,
    FeatureFlags.JOURNEYS_V2,
    FeatureFlags.COMPARE_WEEKS,
    FeatureFlags.TRIP_RECEIPT,
    FeatureFlags.HOTEL_CANCELLATION_REMINDERS,
)

# The latest snapshot is an hour old; each earlier one is a day before it.
LATEST = datetime.now(UTC).replace(minute=0, second=0, microsecond=0) - timedelta(hours=1)
TODAY = LATEST.date()


@dataclass
class Leg:
    """One direction of an itinerary: (carrier, number, from, to, depart 'HH:MM', minutes)."""

    segments: list[tuple[str, str, str, str, str, int]]


@dataclass
class Flight:
    carrier: str
    name: str
    outbound: Leg
    inbound: Leg | None
    base: int  # whole-party round-trip fare on an average day


@dataclass
class Hotel:
    name: str
    stars: int
    address: str
    rooms: list[str]
    base: int  # stay total, all rooms, taxes and fees


@dataclass
class TripSpec:
    key: str
    name: str
    origin: str
    destination: str
    depart: date
    ret: date | None
    adults: int
    days: int  # days of history
    flights: list[Flight] = field(default_factory=list)
    hotels: list[Hotel] = field(default_factory=list)
    hotel_city: str | None = None
    rooms: int = 1
    adults_per_room: int = 2
    stops_mode: StopsMode = StopsMode.ANY
    threshold: tuple[ThresholdType, int] | None = None
    # Price shape over the window, as multipliers at start / middle / end.
    flight_curve: tuple[float, float, float] = (1.0, 1.0, 1.0)
    hotel_curve: tuple[float, float, float] = (1.0, 1.0, 1.0)
    flight_final: float = 1.0  # extra multiplier on the latest day's fares (a fresh drop)
    route_level: tuple[str, int, int, int] | None = None  # level, code, typical low, typical high
    bought_flight: tuple[int, str, int] | None = None  # price, label, days ago
    status: TripStatus = TripStatus.ACTIVE


def leg(*segments: tuple[str, str, str, str, str, int]) -> Leg:
    return Leg(list(segments))


TRIPS: list[TripSpec] = [
    TripSpec(
        key="lisbon",
        name="Lisbon & Porto",
        origin="SFO",
        destination="LIS",
        depart=TODAY + timedelta(days=147),
        ret=TODAY + timedelta(days=157),
        adults=2,
        days=21,
        hotel_city="Lisbon",
        threshold=(ThresholdType.TRIP_TOTAL, 3600),
        flight_curve=(1.12, 1.04, 0.94),
        flight_final=0.92,
        hotel_curve=(1.0, 1.02, 0.98),
        route_level=("low", 1, 1480, 1900),
        flights=[
            Flight("TP", "TAP Air Portugal", leg(("TP", "238", "SFO", "LIS", "15:30", 670)),
                   leg(("TP", "237", "LIS", "SFO", "10:55", 735)), 1540),
            Flight("UA", "United Airlines", leg(("UA", "1925", "SFO", "EWR", "07:00", 330), ("UA", "64", "EWR", "LIS", "18:15", 420)),
                   leg(("UA", "65", "LIS", "EWR", "11:30", 495), ("UA", "1488", "EWR", "SFO", "17:40", 395)), 1610),
            Flight("LH", "Lufthansa", leg(("LH", "455", "SFO", "FRA", "15:40", 650), ("LH", "1172", "FRA", "LIS", "14:05", 185)),
                   leg(("LH", "1173", "LIS", "FRA", "06:10", 180), ("LH", "454", "FRA", "SFO", "10:15", 685)), 1720),
            Flight("AF", "Air France", leg(("AF", "83", "SFO", "CDG", "15:25", 650), ("AF", "1024", "CDG", "LIS", "13:40", 150)),
                   leg(("AF", "1125", "LIS", "CDG", "06:45", 145), ("AF", "84", "CDG", "SFO", "10:30", 690)), 1790),
        ],
        hotels=[
            Hotel("Memmo Alfama", 4, "Travessa das Merceeiras 27, Lisbon", ["Superior Double Room", "Deluxe Room with Terrace"], 2240),
            Hotel("Lumiares Hotel & Spa", 5, "Rua do Diário de Notícias 142, Lisbon", ["One Bedroom Apartment", "Deluxe Suite"], 2780),
            Hotel("Casa do Príncipe", 4, "Praça do Príncipe Real 23, Lisbon", ["Classic Double Room"], 1960),
            Hotel("Hotel Avenida Palace", 5, "Rua 1º de Dezembro 123, Lisbon", ["Deluxe Double Room", "Junior Suite"], 3150),
        ],
    ),
    TripSpec(
        key="tokyo",
        name="Tokyo in the spring",
        origin="SFO",
        destination="HND",
        depart=TODAY + timedelta(days=105),
        ret=TODAY + timedelta(days=115),
        adults=2,
        days=41,
        hotel_city="Tokyo",
        threshold=(ThresholdType.TRIP_TOTAL, 5200),
        stops_mode=StopsMode.NONSTOP,
        flight_curve=(0.92, 0.98, 1.1),
        hotel_curve=(0.95, 1.0, 1.08),
        route_level=("high", 3, 1900, 2500),
        flights=[
            Flight("JL", "Japan Airlines", leg(("JL", "1", "SFO", "HND", "13:55", 690)),
                   leg(("JL", "2", "HND", "SFO", "17:20", 600)), 2480),
            Flight("UA", "United Airlines", leg(("UA", "875", "SFO", "HND", "11:20", 695)),
                   leg(("UA", "876", "HND", "SFO", "16:25", 605)), 2310),
            Flight("NH", "ANA", leg(("NH", "107", "SFO", "HND", "16:50", 700)),
                   leg(("NH", "108", "HND", "SFO", "20:00", 595)), 2560),
        ],
        hotels=[
            Hotel("Hotel Gracery Shinjuku", 3, "1-19-1 Kabukicho, Shinjuku, Tokyo", ["Standard Double Room", "Superior Twin Room"], 1980),
            Hotel("Mitsui Garden Hotel Ginza Premier", 4, "8-13-1 Ginza, Chuo, Tokyo", ["Moderate Double Room", "Superior Twin Room"], 2620),
            Hotel("The Gate Hotel Kaminarimon", 4, "2-16-11 Kaminarimon, Taito, Tokyo", ["Standard Double Room"], 2410),
            Hotel("Park Hotel Tokyo", 4, "1-7-1 Higashi Shimbashi, Minato, Tokyo", ["Park Double Room", "Artist Room"], 2890),
        ],
    ),
    TripSpec(
        key="maui",
        name="Maui with the family",
        origin="SFO",
        destination="OGG",
        depart=TODAY + timedelta(days=189),
        ret=TODAY + timedelta(days=196),
        adults=4,
        days=27,
        hotel_city="Maui",
        rooms=2,
        adults_per_room=2,
        threshold=(ThresholdType.HOTEL_TOTAL, 4800),
        flight_curve=(1.0, 0.97, 1.0),
        hotel_curve=(1.08, 1.0, 0.94),
        route_level=("typical", 3, 1450, 1900),
        flights=[
            Flight("HA", "Hawaiian Airlines", leg(("HA", "11", "SFO", "OGG", "08:50", 335)),
                   leg(("HA", "16", "OGG", "SFO", "13:45", 300)), 1640),
            Flight("UA", "United Airlines", leg(("UA", "1175", "SFO", "OGG", "09:30", 340)),
                   leg(("UA", "1734", "OGG", "SFO", "22:15", 295)), 1720),
            Flight("AS", "Alaska Airlines", leg(("AS", "873", "SFO", "OGG", "10:15", 345)),
                   leg(("AS", "876", "OGG", "SFO", "14:20", 300)), 1580),
            Flight("WN", "Southwest Airlines", leg(("WN", "2861", "SFO", "OGG", "07:45", 350)),
                   leg(("WN", "2850", "OGG", "SFO", "12:55", 305)), 1510),
        ],
        hotels=[
            Hotel("Kaanapali Beach Hotel", 3, "2525 Kaanapali Pkwy, Lahaina", ["Garden View Room", "Ocean View Room"], 4420),
            Hotel("Wailea Beach Resort - Marriott, Maui", 4, "3700 Wailea Alanui Dr, Wailea", ["Resort View Room", "Ocean View Room"], 6180),
            Hotel("Hyatt Regency Maui Resort & Spa", 4, "200 Nohea Kai Dr, Lahaina", ["Golf View Room", "Ocean View Room"], 5560),
            Hotel("Royal Lahaina Resort & Bungalows", 3, "2780 Kekaa Dr, Lahaina", ["Garden Room", "Bungalow"], 4790),
        ],
    ),
    TripSpec(
        key="cdmx",
        name="Mexico City long weekend",
        origin="SFO",
        destination="MEX",
        depart=TODAY + timedelta(days=60),
        ret=TODAY + timedelta(days=64),
        adults=2,
        days=24,
        hotel_city="Mexico City",
        threshold=(ThresholdType.HOTEL_TOTAL, 900),
        flight_curve=(1.0, 1.0, 1.02),
        hotel_curve=(1.04, 0.99, 0.96),
        bought_flight=(612, "Aeroméxico AM669", 9),
        flights=[
            Flight("AM", "Aeroméxico", leg(("AM", "669", "SFO", "MEX", "00:50", 270)),
                   leg(("AM", "668", "MEX", "SFO", "19:05", 290)), 640),
            Flight("UA", "United Airlines", leg(("UA", "1599", "SFO", "MEX", "08:05", 275)),
                   leg(("UA", "1600", "MEX", "SFO", "13:30", 295)), 690),
        ],
        hotels=[
            Hotel("Condesa DF", 4, "Av. Veracruz 102, Condesa, Mexico City", ["Standard Room", "Balcony Room"], 980),
            Hotel("Hotel Carlota", 4, "Río Guadiana 3, Cuauhtémoc, Mexico City", ["Carlota Room"], 760),
            Hotel("Ignacia Guest House", 4, "Jalapa 208, Roma Norte, Mexico City", ["Green Room", "Blue Room"], 1120),
            Hotel("Casa Polanco", 5, "Luis G. Urbina 84, Polanco, Mexico City", ["Deluxe Room"], 1640),
        ],
    ),
    TripSpec(
        key="chicago",
        name="Chicago to see family",
        origin="SFO",
        destination="ORD",
        depart=TODAY + timedelta(days=12),
        ret=TODAY + timedelta(days=17),
        adults=2,
        days=30,
        threshold=(ThresholdType.FLIGHT_TOTAL, 700),
        flight_curve=(0.88, 0.97, 1.08),
        route_level=("high", 3, 560, 760),
        flights=[
            Flight("UA", "United Airlines", leg(("UA", "1450", "SFO", "ORD", "07:15", 260)),
                   leg(("UA", "2147", "ORD", "SFO", "18:20", 285)), 780),
            Flight("AA", "American Airlines", leg(("AA", "2386", "SFO", "ORD", "09:40", 265)),
                   leg(("AA", "1231", "ORD", "SFO", "16:05", 290)), 820),
            Flight("AS", "Alaska Airlines", leg(("AS", "516", "SFO", "ORD", "12:30", 255)),
                   leg(("AS", "517", "ORD", "SFO", "17:50", 290)), 760),
        ],
    ),
]


def curve(points: tuple[float, float, float], frac: float) -> float:
    start, mid, end = points
    if frac <= 0.5:
        return start + (mid - start) * (frac / 0.5)
    return mid + (end - mid) * ((frac - 0.5) / 0.5)


def iso(day: date, hhmm: str, plus_minutes: int = 0) -> str:
    hour, minute = map(int, hhmm.split(":"))
    moment = datetime.combine(day, time(hour, minute)) + timedelta(minutes=plus_minutes)
    return moment.strftime("%Y-%m-%dT%H:%M:%S")


def kiwi_leg(day: date, spec: Leg) -> dict:
    segments = []
    cursor_day = day
    first_departure = last_arrival = None
    total = 0
    for i, (carrier, number, frm, to, hhmm, minutes) in enumerate(spec.segments):
        departure = iso(cursor_day, hhmm)
        # Long-haul overnight legs land the next calendar day in local time.
        arrival_dt = datetime.fromisoformat(departure) + timedelta(minutes=minutes)
        arrival = arrival_dt.strftime("%Y-%m-%dT%H:%M:%S")
        segments.append({
            "carrier": carrier,
            "flightNumber": number,
            "from": frm,
            "to": to,
            "departureTime": departure,
            "arrivalTime": arrival,
            "durationSeconds": minutes * 60,
        })
        first_departure = first_departure or departure
        last_arrival = arrival
        total += minutes
        if i + 1 < len(spec.segments):
            next_hhmm = spec.segments[i + 1][4]
            if iso(arrival_dt.date(), next_hhmm) < arrival:
                cursor_day = arrival_dt.date() + timedelta(days=1)
            else:
                cursor_day = arrival_dt.date()
            gap = datetime.fromisoformat(iso(cursor_day, next_hhmm)) - arrival_dt
            total += int(gap.total_seconds() // 60)
    return {
        "segments": segments,
        "departureTime": first_departure,
        "arrivalTime": last_arrival,
        "durationSeconds": total * 60,
        "stops": len(segments) - 1,
    }


def flight_payload(trip: TripSpec, flight: Flight, price: int, index: int) -> dict:
    outbound = kiwi_leg(trip.depart, flight.outbound)
    inbound = kiwi_leg(trip.ret, flight.inbound) if trip.ret and flight.inbound else None
    # Kiwi's itinerary shape (flat price, structured legs), which names its parser,
    # plus the normalized stop counts.
    return_stops = inbound["stops"] if inbound else None
    return {
        "id": f"{trip.key}-{flight.carrier}{flight.outbound.segments[0][1]}-{index}",
        "provider": "kiwi",
        "price": price,
        "priceFormatted": f"${price:,}",
        "outbound": outbound,
        "inbound": inbound,
        "stops": max(outbound["stops"], return_stops or 0),
        "outbound_stops": outbound["stops"],
        "return_stops": return_stops,
    }


def hotel_payload(hotel: Hotel, price: int, index: int) -> dict:
    return {
        "id": f"hotel-{index}",
        "provider": "searchapi",
        "name": hotel.name,
        "rating": {"stars": hotel.stars, "text": f"{hotel.stars} stars"},
        "address": hotel.address,
        "total_price": price,
        "rooms": [{"title": title, "price_total": price + 140 * i} for i, title in enumerate(hotel.rooms)],
    }


def route_insights(trip: TripSpec, day: date, cheapest: int) -> dict | None:
    if trip.route_level is None:
        return None
    level, code, low, high = trip.route_level
    rng = random.Random(f"{trip.key}-insights-{day}")
    history = []
    for weeks in range(8, 0, -1):
        point = day - timedelta(days=7 * weeks)
        history.append([point.isoformat(), int((low + high) / 2 * rng.uniform(0.9, 1.1))])
    return {
        "price_level": level,
        "price_level_code": code,
        "lowest_price": cheapest,
        "typical_low": low,
        "typical_high": high,
        "history": history,
    }


def snapshots_for(trip: TripSpec, trip_id: uuid.UUID) -> list[PriceSnapshot]:
    rng = random.Random(trip.key)
    rows = []
    flight_drift = hotel_drift = 0.0
    for n in range(trip.days):
        day = TODAY - timedelta(days=trip.days - 1 - n)
        frac = n / max(1, trip.days - 1)
        flight_drift = max(-0.05, min(0.05, flight_drift + rng.uniform(-0.018, 0.018)))
        hotel_drift = max(-0.03, min(0.03, hotel_drift + rng.uniform(-0.01, 0.01)))
        f_factor = curve(trip.flight_curve, frac) + flight_drift
        if n == trip.days - 1:
            f_factor *= trip.flight_final
        h_factor = curve(trip.hotel_curve, frac) + hotel_drift

        flights = []
        for i, flight in enumerate(trip.flights):
            if trip.stops_mode == StopsMode.NONSTOP and len(flight.outbound.segments) > 1:
                continue
            price = int(round(flight.base * f_factor * rng.uniform(0.97, 1.03)))
            flights.append(flight_payload(trip, flight, price, i))
        hotels = [
            hotel_payload(hotel, int(round(hotel.base * h_factor * rng.uniform(0.98, 1.02))), i)
            for i, hotel in enumerate(trip.hotels)
        ]

        flight_min = min((f["price"] for f in flights), default=None)
        hotel_min = min((h["total_price"] for h in hotels), default=None)
        total = (flight_min or 0) + (hotel_min or 0)
        raw: dict = {}
        if flights:
            raw["flights"] = {"provider": "kiwi", "data": flights}
        if hotels:
            raw["hotels"] = {
                "provider": "searchapi",
                "data": hotels,
            }
        taken_at = LATEST - timedelta(days=trip.days - 1 - n)
        rows.append(PriceSnapshot(
            trip_id=trip_id,
            flight_price=Decimal(flight_min) if flight_min is not None else None,
            hotel_price=Decimal(hotel_min) if hotel_min is not None else None,
            total_price=Decimal(total) if total else None,
            raw_data=raw,
            route_insights=route_insights(trip, day, flight_min) if flight_min else None,
            provider="searchapi",
            created_at=taken_at,
        ))
    return rows


async def main(out_path: str) -> None:
    # drop_all below wipes every table, so only ever run against vpt_readme.
    database = async_engine.url.database
    if database != "vpt_readme":
        raise SystemExit(f"Refusing to seed {database!r}: this script only writes to vpt_readme")
    async with async_engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.drop_all)
        await conn.run_sync(SQLModel.metadata.create_all)

    ids: dict[str, str] = {}
    async with AsyncSessionLocal() as session:
        for flag in LIVE_FLAGS:
            await set_feature_flag(session, flag, True)
        user = User(
            id=fixed_id("user"),
            email=USER_EMAIL,
            google_sub="readme-screenshots",
            email_notifications_enabled=True,
            ai_sharing_allowed=True,
            created_at=LATEST - timedelta(days=60),
        )
        session.add(user)
        await session.flush()
        ids["user"] = str(user.id)

        for trip_spec in TRIPS:
            created = LATEST - timedelta(days=trip_spec.days - 1, hours=2)
            trip = Trip(
                id=fixed_id(trip_spec.key),
                user_id=user.id,
                name=trip_spec.name,
                origin_airport=trip_spec.origin,
                destination_code=trip_spec.destination,
                is_round_trip=trip_spec.ret is not None,
                depart_date=trip_spec.depart,
                return_date=trip_spec.ret,
                adults=trip_spec.adults,
                track_flights=bool(trip_spec.flights),
                track_hotels=bool(trip_spec.hotels),
                status=trip_spec.status,
                created_at=created,
                updated_at=created,
            )
            session.add(trip)
            await session.flush()
            ids[trip_spec.key] = str(trip.id)

            session.add(TripFlightPrefs(
                trip_id=trip.id, airlines=[], stops_mode=trip_spec.stops_mode, cabin=CabinClass.ECONOMY,
            ))
            session.add(TripHotelPrefs(
                trip_id=trip.id,
                rooms=trip_spec.rooms,
                adults_per_room=trip_spec.adults_per_room,
                city=trip_spec.hotel_city,
                room_selection_mode=RoomSelectionMode.CHEAPEST,
                preferred_room_types=[],
                preferred_views=[],
            ))
            if trip_spec.threshold:
                kind, value = trip_spec.threshold
                session.add(NotificationRule(
                    trip_id=trip.id, threshold_type=kind, threshold_value=Decimal(value), email_enabled=True,
                ))
            if trip_spec.bought_flight:
                price, label, days_ago = trip_spec.bought_flight
                bought_on = TODAY - timedelta(days=days_ago)
                session.add(TripPurchase(
                    trip_id=trip.id,
                    kind="flight",
                    price=Decimal(price),
                    purchased_on=bought_on,
                    label=label,
                    created_at=datetime.combine(bought_on, time(18, 0, tzinfo=UTC)),
                ))
            for snapshot in snapshots_for(trip_spec, trip.id):
                session.add(snapshot)
            trip.updated_at = LATEST
        await session.commit()

        counts = (await session.execute(text("SELECT count(*) FROM price_snapshots"))).scalar_one()
    await async_engine.dispose()

    with open(out_path, "w", encoding="utf-8") as handle:
        json.dump({"ids": ids, "email": USER_EMAIL, "snapshots": counts}, handle, indent=2)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
