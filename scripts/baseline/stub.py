"""Stand-ins for SearchApi, Groq, Resend and Expo on one local port, with fixed answers.

Every request is kept, so a run can compare what was asked with what was charged.
Nothing here reaches the internet.
"""

from __future__ import annotations

import asyncio
import json
from datetime import date
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

#: route -> [(flight number, airline, departs, arrives, days later, minutes)]
FLIGHTS = {
    ("SFO", "MUC"): [("UA 194", "United", "19:05", "15:10", 1, 665), ("LH 459", "Lufthansa", "21:00", "17:15", 1, 675)],
    ("MUC", "SFO"): [("UA 195", "United", "12:30", "15:25", 0, 715), ("LH 458", "Lufthansa", "15:55", "18:45", 0, 710)],
    ("SFO", "JFK"): [("B6 916", "JetBlue", "08:00", "16:35", 0, 335), ("DL 669", "Delta", "09:00", "17:30", 0, 330)],
    ("MUC", "VIE"): [
        ("LH 2326", "Lufthansa", "09:10", "10:10", 0, 60),
        ("OS 112", "Austrian", "11:00", "12:00", 0, 60),
    ],
    ("VIE", "BOS"): [
        ("OS 49", "Austrian", "10:20", "14:05", 0, 585),
        ("LH 1235", "Lufthansa", "09:00", "15:30", 0, 750),
    ],
}
#: The party's total for one ticket when the first flight of each list is taken; each later choice adds $90.
FARES = {"round_trip": 1820, "one_way": 410, "multi_city": 2960}
DEARER = 90
#: Nights of the stay -> what the hotel costs for it, taxes in.
STAYS = {7: 1850, 8: 2110, 9: 2370}
HOTELS = [("Hotel Torbraeu", 0), ("Hotel Isar", 140), ("Hotel Lehel", 260)]


class Provider:
    def __init__(self) -> None:
        self.reset()

    def reset(self) -> None:
        self.requests: list[dict[str, str]] = []
        self.emails: list[dict[str, Any]] = []
        self.pushes: list[dict[str, Any]] = []
        self.fare_change = 0
        self.stay_change = 0
        #: Answers "no results" to this many searches first.
        self.empty = 0
        #: Check-in date -> seconds its hotel answers take.
        self.slow: dict[str, float] = {}
        self.missing_hotels: set[str] = set()
        #: Hotels listed without a price for the stay, as SearchApi does when it has no offer for the dates.
        self.undated_hotels: set[str] = set()


CALENDARS = {"google_flights_calendar": "flight_calendar", "google_hotels_price_calendar": "hotel_calendar"}


def step_of(params: dict[str, str]) -> str:
    if params["engine"] in CALENDARS:
        return CALENDARS[params["engine"]]
    if params["engine"] != "google_flights":
        return {"google_hotels": "hotel_list", "google_hotels_property": "hotel_rooms"}[params["engine"]]
    if "booking_token" in params:
        return "sellers"
    if "departure_token" in params:
        return "next_flights"
    return "first_flights" if "separate_tickets" in params else "price_level"


def legs_of(params: dict[str, str]) -> list[tuple[str, str, str]]:
    if params["flight_type"] == "multi_city":
        return [(s["departure_id"], s["arrival_id"], s["outbound_date"]) for s in json.loads(params["multi_city_json"])]
    start, end = params["departure_id"], params["arrival_id"]
    legs = [(start, end, params["outbound_date"])]
    return [*legs, (end, start, params["return_date"])] if params["flight_type"] == "round_trip" else legs


def flight(leg: tuple[str, str, str], index: int) -> dict[str, Any]:
    start, end, day = leg
    number, airline, departs, arrives, later, minutes = FLIGHTS[start, end][index]
    lands = date.fromordinal(date.fromisoformat(day).toordinal() + later).isoformat()
    return {
        "flight_number": number,
        "airline": airline,
        "duration": minutes,
        "departure_airport": {"id": start, "date": day, "time": departs},
        "arrival_airport": {"id": end, "date": lands, "time": arrives},
    }


def _fare(provider: Provider, kind: str, choices: list[int]) -> int:
    return FARES[kind] + provider.fare_change + DEARER * sum(choices)


def flights_answer(provider: Provider, params: dict[str, str]) -> dict[str, Any]:
    legs, kind = legs_of(params), params["flight_type"]
    if "booking_token" in params:
        choices = [int(c) for c in params["booking_token"].split("-")[1:]]
        price = _fare(provider, kind, choices)
        airline = FLIGHTS[legs[0][:2]][choices[0]][1]
        return {
            "selected_flights": [{"flights": [flight(leg, c)]} for leg, c in zip(legs, choices, strict=True)],
            "booking_options": [
                # The cheap basic fare and the agency are left out by the trip's settings.
                {
                    "book_with": airline,
                    "price": price - 200,
                    "option_title": "Economy Basic",
                    "extensions": ["Seat selection for a fee"],
                },
                {"book_with": "Cheap Agency", "price": price - 120},
                {
                    "book_with": airline,
                    "price": price,
                    "option_title": "Economy Flex",
                    "extensions": ["Free seat selection"],
                },
            ],
        }
    chosen = [int(c) for c in params.get("departure_token", "t").split("-")[1:]]
    at = len(chosen)
    rows = []
    for index in range(2):
        picked = [*chosen, index]
        token = "-".join(["t", *map(str, picked)])
        rows.append(
            {
                "flights": [flight(legs[at], index)],
                "price": _fare(provider, kind, picked),
                "total_duration": FLIGHTS[legs[at][:2]][index][5],
                "booking_token" if len(picked) == len(legs) else "departure_token": token,
            }
        )
    usual = {"price_level": "low", "lowest_price": 1800, "typical_price_range": {"low_price": 1900, "high_price": 2600}}
    return {"best_flights": rows, "price_insights": usual}


def hotels_answer(provider: Provider, params: dict[str, str]) -> dict[str, Any]:
    nights = (date.fromisoformat(params["check_out_date"]) - date.fromisoformat(params["check_in_date"])).days
    stay = STAYS[nights] + provider.stay_change
    if params["engine"] == "google_hotels_property":
        name = params["property_token"]
        if name in provider.missing_hotels | provider.undated_hotels:
            return {"property": {"type": "hotel", "property_token": name, "name": name}}
        total = {"extracted_price": stay + dict(HOTELS)[name]}
        offer = {"source": "Booking.com", "link": "https://hotel.example/book", "num_guests": 2, "total_price": total}
        return {
            "property": {"type": "hotel", "property_token": name, "name": name, "total_price": total, "all_offers": [offer]}
        }
    rows = []
    # One hotel a page, so a check that reads three pages asks three times.
    page = int(params.get("next_page_token", 0))
    for name, extra in HOTELS[page : page + 1]:
        if name in provider.missing_hotels:
            continue
        row = {"type": "hotel", "property_token": name, "name": name, "extracted_hotel_class": 4, "rating": 4.5}
        if name not in provider.undated_hotels:
            row["total_price"] = {"extracted_price": stay + extra}
            row["price_per_night"] = {"extracted_price": round((stay + extra) / nights, 2)}
        rows.append(row)
    more = {"next_page_token": str(page + 1)} if page + 1 < len(HOTELS) else {}
    return {"properties": rows, "pagination": more}


def _days(first: str, last: str) -> list[date]:
    start, end = date.fromisoformat(first), date.fromisoformat(last)
    return [date.fromordinal(day) for day in range(start.toordinal(), end.toordinal() + 1)]


def calendar_answer(provider: Provider, params: dict[str, str]) -> dict[str, Any]:
    """Rough prices by day. Flights look cheapest on September 20, and nothing flies on the 21st."""
    if params["engine"] == "google_hotels_price_calendar":
        nights = int(params["nights"])
        extra = dict(HOTELS)[params["property_token"]]
        days = _days(params["check_in_date_start"], params["check_in_date_end"])
        return {
            "calendar": [
                {
                    "check_in_date": str(day),
                    "check_out_date": str(date.fromordinal(day.toordinal() + nights)),
                    "total_price": {"extracted_price": STAYS[nights] + extra},
                }
                for day in days
            ]
        }
    rows: list[dict[str, Any]] = []
    for out in _days(params["outbound_date_start"], params["outbound_date_end"]):
        for back in _days(params["return_date_start"], params["return_date_end"]):
            row: dict[str, Any] = {"departure": str(out), "return": str(back)}
            row |= {"has_no_flights": True} if out.day == 21 else {"price": 1500 + 10 * abs(out.day - 20)}
            rows.append(row)
    return {"calendar": rows}


def chat_answer(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A tool call that makes a trip, then, once the tool has answered, a sentence."""
    if messages[-1]["role"] == "tool":
        delta: dict[str, Any] = {"role": "assistant", "content": "I made the trip."}
        reason = "stop"
    else:
        arguments = json.dumps(
            {
                "name": "From chat",
                "origin_airport": "SFO",
                "destination_code": "MUC",
                "depart_date": "2027-09-18",
                "return_date": "2027-09-26",
                "adults": 2,
                "track_hotels": False,
                "threshold_type": "trip_total",
                "threshold_value": 1700,
            }
        )
        call = {
            "index": 0,
            "id": "call_1",
            "type": "function",
            "function": {"name": "create_trip", "arguments": arguments},
        }
        delta, reason = {"role": "assistant", "tool_calls": [call]}, "tool_calls"
    base = {"id": "chat-1", "object": "chat.completion.chunk", "created": 0, "model": "stub"}
    return [
        {**base, "choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
        {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": reason}]},
        {**base, "choices": [], "usage": {"prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120}},
    ]


def stub_app(provider: Provider) -> FastAPI:
    app = FastAPI()

    @app.get("/me")
    async def account() -> dict[str, Any]:
        return {
            "account": {"current_month_usage": len(provider.requests), "monthly_allowance": 10_000},
            "subscription": {"period_start": "2026-12-29T22:21:28Z", "period_end": "2027-01-29T22:21:28Z"},
        }

    @app.get("/search")
    async def search(request: Request) -> dict[str, Any]:
        params = dict(request.query_params)
        provider.requests.append(params)
        if provider.empty > 0:
            provider.empty -= 1
            return {"error": "Google Flights didn't return any results for this query."}
        if params["engine"] == "google_flights":
            return flights_answer(provider, params)
        if params["engine"] in CALENDARS:
            return calendar_answer(provider, params)
        # Worked out before the wait: a slow answer is an old one.
        answer = hotels_answer(provider, params)
        await asyncio.sleep(provider.slow.get(params["check_in_date"], 0))
        return answer

    @app.post("/emails")
    async def email(request: Request) -> dict[str, str]:
        provider.emails.append({**await request.json(), "key": request.headers.get("Idempotency-Key")})
        return {"id": str(len(provider.emails))}

    @app.post("/push")
    async def push(request: Request) -> dict[str, Any]:
        messages = await request.json()
        provider.pushes.extend(messages)
        return {"data": [{"status": "ok", "id": "1"} for _ in messages]}

    @app.post("/openai/v1/chat/completions")
    async def chat(request: Request):
        body = await request.json()
        if not body.get("stream"):
            return JSONResponse(
                {
                    "id": "chat-1",
                    "object": "chat.completion",
                    "created": 0,
                    "model": "stub",
                    "choices": [
                        {"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "New trip"}}
                    ],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12},
                }
            )
        lines = [f"data: {json.dumps(chunk)}\n\n" for chunk in chat_answer(body["messages"])]
        return StreamingResponse(iter([*lines, "data: [DONE]\n\n"]), media_type="text/event-stream")

    return app
