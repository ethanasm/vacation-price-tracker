"""V01 to V03, and the hotel reminders of V24 and V25: what VPT does today, seen from the API, the database and the providers. Run by run.sh.

The API and the worker run here, in one process whose clock starts at
2027-03-01 12:00 UTC and is moved by hand. Requests go over HTTP.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import socket
import sys
import uuid
from collections import Counter
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

import time_machine

#: Real prices need the real date.
LIVE = bool(os.environ.get("BASELINE_LIVE"))
START = datetime.now(UTC) if LIVE else datetime(2027, 3, 1, 12, tzinfo=UTC)
CLOCK = Path(os.environ["BASELINE_CLOCK"])


class Clock:
    """This process and Postgres, at the same moment."""

    def __init__(self) -> None:
        self._travel: Any = None

    def set(self, moment: datetime) -> None:
        if self._travel is not None:
            self._travel.stop()
        ahead = (moment - datetime.now(UTC)).total_seconds()
        CLOCK.write_text(f"+{ahead:.0f}\n")
        self._travel = time_machine.travel(moment, tick=True)
        self._travel.start()


clock = Clock()
clock.set(START)

# After the clock, and after run.sh's settings.
import httpx  # noqa: E402
import uvicorn  # noqa: E402
import worker.activities.fare_history as fare_history  # noqa: E402
import worker.activities.price_check as price_check  # noqa: E402
import worker.clients.expo_push as expo_push  # noqa: E402
from app.clients import email, searchapi  # noqa: E402
from app.core import spend  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.feature_flags import set_feature_flag  # noqa: E402
from app.core.security import create_access_token  # noqa: E402
from app.db.session import AsyncSessionLocal, async_engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.device_token import DeviceToken  # noqa: E402
from app.models.subscription import Subscription  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services import capacity  # noqa: E402
from app.services.accounts import allowance_of, load_account  # noqa: E402
from app.services.checks_due import tracked_trips  # noqa: E402
from sqlalchemy import text  # noqa: E402
from stub import Provider, step_of, stub_app  # noqa: E402
from temporalio import activity  # noqa: E402
from temporalio.client import Client, WorkflowExecutionStatus  # noqa: E402
from worker.__main__ import _worker  # noqa: E402
from worker.schedule_bootstrap import (  # noqa: E402
    REMINDERS_SCHEDULE_ID,
    SCHEDULE_ID,
    ensure_daily_refresh_schedule,
    ensure_reminders_schedule,
)

async_engine.echo = False
logging.getLogger().setLevel(logging.ERROR)


class Comparisons(logging.Handler):
    """What was logged about trips saved from a comparison."""

    said: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.said.append(" ".join([record.event, *([record.differs] if hasattr(record, "differs") else [])]))


logging.getLogger("app.services.compared_trips").addHandler(Comparisons())
logging.getLogger("app.services.compared_trips").setLevel(logging.INFO)

provider = Provider()
seen: dict[str, Any] = {}


def expect(name: str, actual: Any, wanted: Any) -> None:
    """Keep a fact, and stop at the first wrong one."""
    seen[name] = actual
    if actual != wanted:
        raise AssertionError(f"{name}: expected {wanted!r}, got {actual!r}")
    print(f"  ok  {name}: {actual}")


def dollars(value: Any) -> int | None:
    return None if value is None else int(Decimal(str(value)))


async def rows(query: str, **values: Any) -> list[Any]:
    async with async_engine.connect() as connection:
        return list((await connection.execute(text(query), values)).all())


async def serve(application: Any) -> tuple[uvicorn.Server, str]:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(application, host="127.0.0.1", port=port, log_level="warning"))
    server.task = asyncio.create_task(server.serve())  # type: ignore[attr-defined]
    while not server.started:
        await asyncio.sleep(0.05)
    return server, f"http://127.0.0.1:{port}"


class Traveler:
    """One signed-in client. Two of these are two devices of one account."""

    def __init__(self, url: str, user_id: uuid.UUID, temporal: Client) -> None:
        token = create_access_token({"sub": str(user_id)})
        self.http = httpx.AsyncClient(base_url=url, timeout=60, headers={"Authorization": f"Bearer {token}"})
        self.temporal = temporal

    async def call(self, method: str, path: str, **body: Any) -> Any:
        headers = {"X-Idempotency-Key": str(uuid.uuid4())} if method == "POST" else {}
        answer = await self.http.request(method, f"/v1{path}", json=body or None, headers=headers)
        if answer.status_code >= 400:
            raise AssertionError(f"{method} {path}: {answer.status_code} {answer.text}")
        return answer.json()["data"] if answer.content else None

    async def checked(self, trip_id: str) -> None:
        """Wait for the trip's check, and for the one an edit may have asked for meanwhile."""
        handle = self.temporal.get_workflow_handle(f"price-check-{trip_id}")
        minutes = 6 if LIVE else 1
        for _ in range(minutes * 600):
            if (await handle.describe()).status != WorkflowExecutionStatus.RUNNING:
                return
            await asyncio.sleep(0.1)
        raise AssertionError(f"The price check did not end in {minutes} minutes")

    async def trip(self, trip_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        found = await self.call("GET", f"/trips/{trip_id}")
        return found["trip"], found["price_history"]


def prices(trip: dict[str, Any]) -> dict[str, int | None]:
    return {side: dollars(trip[key]) for side, key in PRICES.items()}


PRICES = {"flights": "current_flight_price", "hotel": "current_hotel_price", "total": "total_price"}
STAY = {"city": "Munich", "rooms": 1, "adults_per_room": 2, "check_in": "2027-09-19"}


#: (activity, question) of every search the client sent. The stand-in counts them too, on its side.
sent: list[tuple[str, str]] = []
search_limit: int | None = None
#: With --live: what SearchApi said it searched, and the prices in its answer.
answers: list[dict[str, Any]] = []
SWEEP = "price_more_combinations_activity"
_real_send = searchapi.SearchApiClient._send


async def _noted_send(self: Any, params: Any) -> Any:
    if search_limit is not None and len(sent) >= search_limit:
        raise searchapi.SearchApiRequestError("The run's own search limit is used up")
    step = step_of(dict(params))
    sent.append((activity.info().activity_type, step))
    answer = await _real_send(self, params)
    if LIVE:
        answers.append({"step": step, "asked": answer.get("search_parameters"), "answer": answer})
    return answer


searchapi.SearchApiClient._send = _noted_send  # type: ignore[method-assign]

# The sweep answers some of a check's questions first when it wins the race, so it waits for normal_day().
sweeping = False
_real_may_sweep = fare_history._may_sweep


async def _gated_may_sweep(*args: Any) -> bool:
    return sweeping and await _real_may_sweep(*args)


fare_history._may_sweep = _gated_may_sweep  # type: ignore[assignment]


def asked(since: int = 0) -> dict[str, int]:
    """What checks asked since search number ``since``, without the sweeps of other combinations."""
    return dict(sorted(Counter(step for source, step in sent[since:] if source != SWEEP).items()))


async def paid_account() -> uuid.UUID:
    async with AsyncSessionLocal() as session:
        user = User(email="traveler@baseline.test", google_sub="baseline", free_access=False, ai_sharing_allowed=True)
        session.add(user)
        await session.flush()
        # Ten days of the month are gone, so their checks are no longer set aside. See full_month().
        month = {"period_started_at": START - timedelta(hours=1), "expires_at": START + timedelta(days=21)}
        session.add(Subscription(user_id=user.id, store="stripe", product_id="vpt_monthly", is_trial=False, **month))
        session.add(DeviceToken(user_id=user.id, expo_push_token="ExponentPushToken[baseline]", platform="ios"))
        for flag in ("subscriptions", "email_notifications", "push_notifications"):
            await set_feature_flag(session, flag, True)
        await session.commit()
        return user.id


async def planned(trip_id: str) -> int:
    async with AsyncSessionLocal() as session:
        return next(need.searches for need in await tracked_trips(session) if str(need.trip_id) == trip_id)


async def v01(web: Traveler, phone: Traveler) -> tuple[str, str, str]:
    print("V01 create, pick, leave out, reopen")
    alert = {"threshold_type": "trip_total", "threshold_value": "3600"}
    any_drop = {"threshold_type": "trip_total", "threshold_value": "0", "notify_without_threshold": True}
    first = len(sent)
    munich = await web.call(
        "POST", "/trips", name="Munich", origin_airport="SFO", destination_code="MUC", depart_date="2027-09-18",
        return_date="2027-09-26", hotel_prefs={**STAY, "check_out": "2027-09-26"}, adults=2, notification_prefs=alert,
    )  # fmt: skip
    munich_id = munich["id"]
    expect("munich planned searches, nothing picked", await planned(munich_id), 8)
    await web.checked(munich_id)
    expect(
        "munich searches sent, nothing picked",
        asked(first),
        {"first_flights": 1, "hotel_list": 3, "next_flights": 1, "price_level": 1, "sellers": 1},
    )
    trip, history = await web.trip(munich_id)
    expect("munich first price", prices(trip), {"flights": 1820, "hotel": 1850, "total": 3670})
    expect("one-point chart", [dollars(point["total_price"]) for point in history], [3670])
    expect("munich fare", trip["tickets"][0]["fare"]["name"], "Economy Flex")

    first = len(sent)
    one_way = await web.call(
        "POST", "/trips", name="One way", origin_airport="SFO", destination_code="JFK", depart_date="2027-09-18",
        is_round_trip=False, track_hotels=False, adults=2, notification_prefs=any_drop,
    )  # fmt: skip
    await web.checked(one_way["id"])
    trip, _ = await web.trip(one_way["id"])
    expect("one way price", prices(trip), {"flights": 410, "hotel": None, "total": 410})
    expect("one way searches sent", asked(first), {"first_flights": 1, "price_level": 1, "sellers": 1})

    first = len(sent)
    route = [("SFO", "MUC", "2027-09-18"), ("MUC", "VIE", "2027-09-22"), ("VIE", "BOS", "2027-09-26")]
    legs = [dict(zip(("origin", "destination", "depart_date"), leg, strict=True)) for leg in route]
    multi = await web.call(
        "POST", "/trips", name="Three cities", legs=legs, track_hotels=False, adults=2, notification_prefs=any_drop
    )
    await web.checked(multi["id"])
    trip, _ = await web.trip(multi["id"])
    expect("multi-city price", prices(trip), {"flights": 2960, "hotel": None, "total": 2960})
    expect("multi-city searches sent", asked(first), {"first_flights": 1, "next_flights": 2, "sellers": 1})

    # Pick the dearer way out on the multi-city trip; its later flights are picked with it.
    option = trip["legs"][0]["board"]["options"][1]
    first = len(sent)
    await web.call("PATCH", f"/trips/{multi['id']}/legs/{trip['legs'][0]['id']}/pick", key=option["key"])
    await web.checked(multi["id"])
    trip, _ = await web.trip(multi["id"])
    expect("multi-city price after a pick", prices(trip)["total"], 3050)
    expect("multi-city searches sent after a pick", asked(first), {"next_flights": 2, "sellers": 1})

    trip, history = await web.trip(munich_id)
    for leg in trip["legs"]:
        now, _ = await web.trip(munich_id)
        board = next(item for item in now["legs"] if item["id"] == leg["id"])["board"]
        await web.call("PATCH", f"/trips/{munich_id}/legs/{leg['id']}/pick", key=board["options"][0]["key"])
        await web.checked(munich_id)
    hotels = {hotel["name"]: hotel["stable_key"] for hotel in history[0]["hotel_offers"]}
    await web.call("PUT", f"/trips/{munich_id}/hotel-pick", key=hotels["Hotel Torbraeu"])
    await web.call("POST", f"/trips/{munich_id}/excluded-offers", kind="hotel", offer_key=hotels["Hotel Isar"])

    on_web, _ = await web.trip(munich_id)
    on_phone, _ = await phone.trip(munich_id)
    expect("the phone reads what the web saved", on_phone == on_web, True)
    expect("munich picks", [leg["picked_label"] for leg in on_phone["legs"]], ["UA194", "UA195"])
    expect("munich hotel", on_phone["picked_hotel"]["name"], "Hotel Torbraeu")
    expect("munich left out", [offer["label"] for offer in on_phone["excluded_offers"]], ["Hotel Isar"])
    listed = {item["name"]: dollars(item["total_price"]) for item in await phone.call("GET", "/trips")}
    expect("the list's totals", listed, {"Munich": 3670, "One way": 410, "Three cities": 3050})
    stored = await rows(
        "select t.name, k.kind, count(l.id) from trips t join trip_tickets k on k.trip_id = t.id "
        "join trip_legs l on l.ticket_id = k.id where k.retired_at is null and l.retired_at is null "
        "group by 1, 2 order by 1"
    )
    expect(
        "stored tickets and flights",
        [list(row) for row in stored],
        [["Munich", "round_trip", 2], ["One way", "one_way", 1], ["Three cities", "multi_city", 3]],
    )
    plan = {
        name: await planned(trip_id)
        for name, trip_id in (("munich", munich_id), ("one way", one_way["id"]), ("three cities", multi["id"]))
    }
    expect("planned searches a day once picked", plan, {"munich": 7, "one way": 4, "three cities": 6})
    return munich_id, one_way["id"], multi["id"]


async def v02(web: Traveler, trip_id: str) -> None:
    print("V02 change the hotel stay")

    async def stay(check_out: str) -> dict[str, Any]:
        return await web.call("PATCH", f"/trips/{trip_id}", hotel_prefs={**STAY, "check_out": check_out})

    def shown(trip: dict[str, Any]) -> dict[str, Any]:
        return {
            **prices(trip),
            "picks": [leg["picked_label"] for leg in trip["legs"]],
            "picked": (trip["picked_hotel"] or {}).get("name"),
        }

    kept = {"picks": ["UA194", "UA195"], "picked": "Hotel Torbraeu"}
    first = len(sent)
    expect(
        "right after 8 nights", shown(await stay("2027-09-27")), {"flights": 1820, "hotel": None, "total": None, **kept}
    )
    await web.checked(trip_id)
    expect("8 nights", shown((await web.trip(trip_id))[0]), {"flights": 1820, "hotel": 2110, "total": 3930, **kept})
    expect(
        "searches sent for a stay change",
        asked(first),
        {"first_flights": 1, "hotel_list": 2, "hotel_rooms": 1, "next_flights": 1, "sellers": 1},
    )

    # The answer for 9 nights comes after the trip has gone back to 7.
    provider.slow["2027-09-19"] = 3
    await stay("2027-09-28")
    for _ in range(100):
        if provider.requests[-1].get("check_out_date") == "2027-09-28":
            break
        await asyncio.sleep(0.05)
    await stay("2027-09-26")
    trip, _ = await web.trip(trip_id)
    expect("while the old answer is on its way", [prices(trip)["hotel"], trip["hotel_check"]], [None, "checking"])
    await web.checked(trip_id)
    provider.slow.clear()
    expect(
        "after the late answer",
        shown((await web.trip(trip_id))[0]),
        {"flights": 1820, "hotel": 1850, "total": 3670, **kept},
    )

    provider.undated_hotels = {"Hotel Torbraeu"}
    await stay("2027-09-27")
    await web.checked(trip_id)
    expect(
        "picked hotel listed without a price",
        shown((await web.trip(trip_id))[0]),
        {"flights": 1820, "hotel": None, "total": None, **kept},
    )
    provider.undated_hotels, provider.missing_hotels = set(), {"Hotel Torbraeu"}
    await stay("2027-09-28")
    await web.checked(trip_id)
    expect(
        "picked hotel not listed",
        shown((await web.trip(trip_id))[0]),
        {"flights": 1820, "hotel": None, "total": None, **kept},
    )
    provider.missing_hotels = set()
    await stay("2027-09-26")
    await web.checked(trip_id)
    expect(
        "back to 7 nights", shown((await web.trip(trip_id))[0]), {"flights": 1820, "hotel": 1850, "total": 3670, **kept}
    )


async def daily_run(temporal: Client) -> dict[str, Any]:
    """The 5 AM Pacific run, started through its own schedule."""
    before = {run.id async for run in temporal.list_workflows("WorkflowType='ScheduledRefreshAllUsersWorkflow'")}
    await temporal.get_schedule_handle(SCHEDULE_ID).trigger()
    for _ in range(300):
        async for run in temporal.list_workflows("WorkflowType='ScheduledRefreshAllUsersWorkflow'"):
            if run.id not in before:
                return await temporal.get_workflow_handle(run.id).result()
        await asyncio.sleep(0.1)
    raise AssertionError("The daily run did not start")


def receipt_of(trip: dict[str, Any]) -> dict[str, int | None]:
    names = ("tracked_total", "paid_total", "extra_costs_total", "estimated_total", "alert_price")
    return {name: dollars(trip["receipt"][name]) for name in names}


def receipt(*amounts: int | None) -> dict[str, int | None]:
    return dict(
        zip(("tracked_total", "paid_total", "extra_costs_total", "estimated_total", "alert_price"), amounts, strict=True)
    )


async def v19(web: Traveler, phone: Traveler, trip_id: str) -> None:
    print("V19 added costs move the estimate, not the quote")
    async with AsyncSessionLocal() as session:
        await set_feature_flag(session, "trip_receipt", True)
    before, history = await web.trip(trip_id)
    searches, checks = len(sent), len(await rows("select id from price_snapshots"))
    revision = None
    for amount, wanted in (("80", 3750), ("0", 3670), ("80", 3750)):
        item = {"kind": "other", "label": "Airport transfer", "amount": amount}
        saved = await web.call("PUT", f"/trips/{trip_id}/extra-costs", items=[item], revision=revision)
        revision = saved["trip"]["receipt"]["extra_costs_revision"]
        expect(
            f"receipt with ${amount} added", receipt_of(saved["trip"]), receipt(3670, 0, int(amount), wanted, 3670)
        )
    after, history_after = await phone.trip(trip_id)
    expect("price history untouched by added costs", history_after == history, True)
    expect("prices untouched by added costs", prices(after), prices(before))
    [listed] = [trip for trip in await phone.call("GET", "/trips") if trip["id"] == trip_id]
    expect("the list and the trip page have one receipt", listed["receipt"] == after["receipt"], True)
    expect("next check", after["receipt"]["next_check_at"], "2027-03-01T13:00:00Z")
    expect("searches for added costs", len(sent) - searches, 0)
    expect("checks for added costs", len(await rows("select id from price_snapshots")) - checks, 0)
    expect("alerts for added costs", [len(provider.emails), len(provider.pushes)], [0, 0])


async def v03(web: Traveler, temporal: Client, munich_id: str, one_way_id: str) -> None:
    print("V03 chat, alerts, the quiet period, bought and undone")
    await web.call("DELETE", f"/trips/{one_way_id}")
    async with web.http.stream("POST", "/v1/chat/messages", json={"message": "Track two of us to Munich"}) as answer:
        body = "".join([part async for part in answer.aiter_text()])
    expect("chat answered", "I made the trip." in body, True)
    made = [trip for trip in await web.call("GET", "/trips") if trip["name"] == "From chat"]
    expect(
        "chat made one trip",
        [(trip["depart_date"], trip["return_date"], len(trip["legs"])) for trip in made],
        [("2027-09-18", "2027-09-26", 2)],
    )

    expect("nothing sent on day one", [len(provider.emails), len(provider.pushes)], [0, 0])
    clock.set(datetime(2027, 3, 2, 13, tzinfo=UTC))
    provider.fare_change = -120
    result = await daily_run(temporal)
    expect(
        "daily run",
        {key: result[key] for key in ("trips_total", "trips_priced", "trips_failed")},
        {"trips_total": 3, "trips_priced": 3, "trips_failed": 0},
    )
    trip, _ = await web.trip(munich_id)
    expect("munich on day two", prices(trip), {"flights": 1700, "hotel": 1850, "total": 3550})
    expect("receipt on day two", receipt_of(trip), receipt(3550, 0, 80, 3630, 3550))
    expect("next check on day two", trip["receipt"]["next_check_at"], "2027-03-03T13:00:00Z")

    def about_munich() -> list[str]:
        return [push["body"] for push in provider.pushes if "Munich" in push["body"]]

    expect(
        "one push",
        about_munich(),
        ["Munich is now $3,550, $50 below your $3,600 alert. Flights down $120, hotel unchanged."],
    )
    expect("one email", len(provider.emails), 1)

    # A second check at the same moment, under another name, as the daily run and a refresh can be.
    # Counted in the database, because the chart shows one point a day.
    async def saved() -> int:
        return (await rows("select count(*) from price_snapshots where trip_id = :trip", trip=uuid.UUID(munich_id)))[0][
            0
        ]

    checks = await saved()
    await asyncio.gather(
        *(
            temporal.execute_workflow(
                "PriceCheckWorkflow", munich_id, id=f"again-{n}", task_queue=settings.temporal_task_queue
            )
            for n in range(2)
        )
    )
    expect("checks saved after two more in the same minute", await saved() - checks, 0)
    clock.set(datetime(2027, 3, 2, 18, tzinfo=UTC))
    await temporal.execute_workflow(
        "PriceCheckWorkflow", munich_id, id="later", task_queue=settings.temporal_task_queue
    )
    expect("no second alert at the same price", len(about_munich()), 1)

    bought = await web.call(
        "POST",
        f"/trips/{munich_id}/purchases",
        kind="flight",
        price="1700",
        purchased_on="2027-03-02",
        label="UA194 / UA195",
    )
    trip, _ = await web.trip(munich_id)
    expect(
        "flights bought",
        [prices(trip), trip["track_flights"], dollars(trip["alert"]["threshold_value"])],
        [{"flights": None, "hotel": 1850, "total": 1850}, False, 1900],
    )
    expect("receipt with flights bought", receipt_of(trip), receipt(1850, 1700, 80, 3630, 1850))
    await web.call("DELETE", f"/trips/{munich_id}/purchases/{bought['id']}")
    with suppress(AssertionError):
        await web.checked(munich_id)
    trip, _ = await web.trip(munich_id)
    expect(
        "bought undone",
        [prices(trip), trip["track_flights"], len(trip["purchases"])],
        [{"flights": 1700, "hotel": 1850, "total": 3550}, True, 0],
    )
    expect("receipt with the purchase undone", receipt_of(trip), receipt(3550, 0, 80, 3630, 3550))


async def normal_day(web: Traveler, temporal: Client, trip_id: str) -> None:
    print("What one ordinary day costs: three trips, sweeps included")
    global sweeping
    await settle(temporal)
    sweeping, first = True, len(sent)
    clock.set(datetime(2027, 3, 3, 13, tzinfo=UTC))
    result = await daily_run(temporal)
    expect("trips priced", result["trips_priced"], 3)
    expect(
        "the trip the next morning",
        prices((await web.trip(trip_id))[0]),
        {"flights": 1700, "hotel": 2110, "total": 3810},
    )
    await settle(temporal)
    sweeping = False
    expect("searches by checks", asked(first), {"first_flights": 3, "hotel_list": 2, "hotel_rooms": 1, "next_flights": 4, "sellers": 3})
    expect("searches by sweeps", sum(source == SWEEP for source, _ in sent[first:]), 4)


async def full_month(web: Traveler, user_id: uuid.UUID, trip_id: str) -> None:
    print("A whole month ahead: what the coming checks leave for edits")

    async def ends(days: int) -> Any:
        async with AsyncSessionLocal() as session:
            await session.execute(
                text("update subscriptions set expires_at = :ends"), {"ends": START + timedelta(days=days)}
            )
            await session.commit()
            return await allowance_of(session, await load_account(session, user_id))

    allowance = await ends(31)
    assert allowance is not None
    price = spend.usd(spend.FLAT_CALL_PRICES[spend.SEARCHAPI])
    expect("searches the plan buys", allowance.searches_micros // price, 900)
    expect(
        "searches set aside for the checks to come", allowance.checks_micros // price, 549
    )  # 29 days of 7, 6 and 5, and a twentieth more.
    expect("searches used before the edit", len(sent), 89)
    for check_out in ("2027-09-27", "2027-09-28", "2027-09-27", "2027-09-28", "2027-09-27"):
        await web.call("PATCH", f"/trips/{trip_id}", hotel_prefs={**STAY, "check_out": check_out})
        await web.checked(trip_id)
        trip, _ = await web.trip(trip_id)
        if prices(trip)["hotel"] is None:
            break
    # Until 2027-01-01 every check kept nine searches, and this fifth change waited for the next morning.
    expect("the fifth stay change is priced too", prices(trip), {"flights": 1700, "hotel": 2110, "total": 3810})
    await ends(21)


async def compared(web: Traveler, phone: Traveler, temporal: Client, old_trip: str) -> None:
    print("V2 compare dates, leave, open on the phone, and track a week twice")
    async with AsyncSessionLocal() as session:
        await set_feature_flag(session, "compare_weeks", True)
        await session.commit()
    first = len(sent)
    wanted = {
        "origin": "SFO", "destination": "MUC", "first_day": "2027-09-14", "last_day": "2027-09-27", "nights": 8,
        "adults": 2, "hotel": {"city": "Munich", "rooms": 1},
    }  # fmt: skip
    cost = await web.call("POST", "/comparisons/cost", **wanted)
    expect("asking what it costs", [cost["days"], cost["repeat"], cost["blocked"], len(sent) - first], [14, None, None, 0])
    started, again = await asyncio.gather(
        *(client.call("POST", "/comparisons", **wanted) for client in (web, phone)), return_exceptions=True
    )
    ids = {answer["id"] for answer in (started, again) if isinstance(answer, dict)}
    expect("two devices at once start one", len(ids), 1)
    [comparison_id] = ids
    await temporal.get_workflow_handle(f"compare-weeks-{comparison_id}").result()
    found = await phone.call("GET", "/comparisons/newest")
    result = found["result"]
    expect("the phone opens the same one, done", [found["id"] == comparison_id, found["status"]], [True, "done"])
    weeks = [[week["depart"], week["status"], dollars(week["total"])] for week in result["weeks"]]
    expect("weeks with a real price", weeks, [[f"2027-09-{day}", "verified", 3550] for day in (17, 20, 23)])
    days = {day["depart"]: day["status"] for day in result["days"]}
    expect("days nothing flies", [day for day, status in days.items() if status == "no_flights"], ["2027-09-21"])
    expect("searches it says it sent", result["searches"] == len(sent) - first, True)
    expect(
        "searches by kind",
        asked(first),
        {"first_flights": 3, "flight_calendar": 1, "hotel_calendar": 1, "hotel_list": 1, "hotel_rooms": 3, "next_flights": 3, "sellers": 3},
    )
    expect("what it used of the plan", found["comparisons"]["used"], 1)

    alert = {"threshold_type": "trip_total", "threshold_value": "0", "notify_without_threshold": True}
    week = {"depart": "2027-09-20", "name": "Best week", "notification_prefs": alert}
    try:
        await web.call("POST", f"/comparisons/{comparison_id}/trips", **week)
        refused = False
    except AssertionError as exc:
        refused = "400" in str(exc)
    expect("a fourth trip is refused", refused, True)
    await web.call("PATCH", f"/trips/{old_trip}/status", status="paused")
    made = await asyncio.gather(
        *(client.call("POST", f"/comparisons/{comparison_id}/trips", **week) for client in (web, phone))
    )
    expect("two taps make one trip", [len({item["trip_id"] for item in made}), sum(item["created"] for item in made)], [1, 1])
    trip_id = made[0]["trip_id"]
    await web.checked(trip_id)
    trip, _ = await web.trip(trip_id)
    picks = next(item["picks"] for item in result["weeks"] if item["depart"] == "2027-09-20")
    expect("the trip has the compared flights", [leg["picked_key"] for leg in trip["legs"]] == picks, True)
    expect("the trip's first price is the compared one", prices(trip)["total"], 3550)
    expect("the trip matches its comparison, without an alert", set(Comparisons.said), {"comparison.matched"})
    near = await phone.call("GET", f"/comparisons/nearby/{trip_id}")
    search = near["search"]
    expect("nearby dates keep the trip", [search["nights"], search["adults"], search["hotel"]["name"] is not None], [8, 2, True])
    expect("nearby dates look a week either side", [search["first_day"], search["last_day"]], ["2027-09-13", "2027-09-27"])
    expect("nearby dates start from the tracked price", [dollars(near["tracked"]["total"]), near["tracked"]["nights"]], [3550, 7])
    repeat = await web.call("POST", "/comparisons/cost", **wanted)
    expect("the same request again is called free", repeat["repeat"], comparison_id)
    expect("the same request again costs nothing", (await web.call("POST", "/comparisons", **wanted))["id"] == comparison_id, True)


async def reviewed(web: Traveler, phone: Traveler, old_trip: str) -> None:
    print("V18, V28, V29 review prices, edit nothing, and replace a trip with the plan full")
    async with AsyncSessionLocal() as session:
        await set_feature_flag(session, "journeys_v2", True)
        await session.commit()
    form = {
        "name": "Alps", "origin_airport": "SFO", "destination_code": "MUC", "depart_date": "2027-09-18",
        "return_date": "2027-09-26", "adults": 2, "hotel_prefs": {**STAY, "check_out": "2027-09-26"},
        "notification_prefs": {"threshold_type": "trip_total", "threshold_value": "0", "notify_without_threshold": True},
    }  # fmt: skip

    async def statuses() -> dict[str, str]:
        return {trip["name"]: trip["status"] for trip in await phone.call("GET", "/trips")}

    async def refused(path: str, **body: Any) -> str:
        try:
            await web.call("POST", path, **body)
        except AssertionError as exc:
            return str(exc).split(": ")[1][:3]
        return "no"

    before = await statuses()
    draft = await web.call("POST", "/trip-drafts", **form)
    trip_id = draft["trip_id"]
    expect("a review starts with a check", draft["check"], "running")
    await web.checked(trip_id)
    expect("the review is open on the phone", (await phone.call("GET", "/trip-drafts"))["check"], "done")
    expect("a review is not a trip yet", await statuses(), before)
    trip, history = await web.trip(trip_id)
    expect("the review's first price", prices(trip)["total"], 3550)

    hotels = {hotel["name"]: hotel["stable_key"] for hotel in history[0]["hotel_offers"]}
    option = trip["legs"][0]["board"]["options"][1]
    await web.call("PATCH", f"/trips/{trip_id}/legs/{trip['legs'][0]['id']}/pick", key=option["key"])
    await web.checked(trip_id)
    await web.call("PUT", f"/trips/{trip_id}/hotel-pick", key=hotels["Hotel Isar"])
    await web.checked(trip_id)
    picked, _ = await web.trip(trip_id)

    def chosen(trip: dict[str, Any]) -> list[Any]:
        return [trip["legs"][0]["picked_key"], trip["picked_hotel"]["name"], prices(trip)["total"]]

    expect("the review's picks", chosen(picked)[:2], [option["key"], "Hotel Isar"])
    first = len(sent)
    same = await web.call("PUT", f"/trip-drafts/{trip_id}", **form)
    expect("an unchanged edit asks nothing", [same["check"], len(sent) - first], ["done", 0])
    expect("and keeps the picks", chosen((await web.trip(trip_id))[0]) == chosen(picked), True)
    expect("also on the phone", chosen((await phone.trip(trip_id))[0]) == chosen(picked), True)

    first = len(sent)
    wider = {**form, "hotel_prefs": {**STAY, "check_out": "2027-09-27"}}
    await web.call("PUT", f"/trip-drafts/{trip_id}", **wider)
    await web.checked(trip_id)
    expect("another stay keeps both picks", chosen((await web.trip(trip_id))[0])[:2], chosen(picked)[:2])
    expect("and is priced once", len(sent) - first > 0, True)

    track = f"/trip-drafts/{trip_id}/track"
    expect("no room without a pause", await refused(track, pause_trip_id=None), "400")
    expect("so nothing changed", await statuses(), before)
    real_check = capacity.Room.check

    async def broken(_room: Any) -> None:
        raise capacity.TripLimitExceeded("The save failed.")

    capacity.Room.check = broken  # type: ignore[method-assign]
    expect("a save that fails", await refused(track, pause_trip_id=old_trip), "400")
    capacity.Room.check = real_check  # type: ignore[method-assign]
    expect("leaves every trip tracked", await statuses(), before)
    async with async_engine.begin() as connection:
        await connection.execute(text("update trip_drafts set expires_at = expires_at - interval '2 days'"))
    expect("a review that ended while deciding", await refused(track, pause_trip_id=old_trip), "410")
    expect("leaves every trip tracked too", await statuses(), before)
    async with async_engine.begin() as connection:
        await connection.execute(text("update trip_drafts set expires_at = expires_at + interval '2 days'"))

    both = await asyncio.gather(*(client.call("POST", track, pause_trip_id=old_trip) for client in (web, phone)))
    expect("two taps track it once", sorted(item["created"] for item in both), [False, True])
    expect("both say what was paused", len({item["paused"]["name"] for item in both}), 1)
    expect("one trip for the other", await statuses(), {**before, both[0]["paused"]["name"]: "paused", "Alps": "active"})
    expect("its picks are still there", chosen((await phone.trip(trip_id))[0])[:2], chosen(picked)[:2])
    await web.call("PATCH", f"/trips/{trip_id}/status", status="paused")
    await web.call("PATCH", f"/trips/{old_trip}/status", status="active")

    rest = await statuses()
    short = {**{key: form[key] for key in form if key not in ("return_date", "hotel_prefs")}, "is_round_trip": False}
    for _ in range(3):
        spare = (await web.call("POST", "/trip-drafts", **{**short, "name": "Race", "track_hotels": False}))["trip_id"]
        track = web.call("POST", f"/trip-drafts/{spare}/track", pause_trip_id=old_trip)
        answers = await asyncio.gather(
            track, phone.call("DELETE", f"/trip-drafts/{spare}"), return_exceptions=True
        )
        if isinstance(answers[0], BaseException):
            if ": 404" not in str(answers[0]) or await statuses() != rest:
                raise AssertionError(f"Discarding first broke something: {answers}")
            continue
        names = {trip["id"]: trip["status"] for trip in await phone.call("GET", "/trips")}
        if [names.get(spare), names[old_trip]] != ["active", "paused"]:
            raise AssertionError(f"Discarding lost the trip just tracked: {answers} {names}")
        await web.call("DELETE", f"/trips/{spare}")
        await web.call("PATCH", f"/trips/{old_trip}/status", status="active")
    expect("discarding while another device tracks loses nothing", await statuses(), rest)


async def reminders(temporal: Client) -> None:
    """Fire the five-minute schedule once and wait for its run."""
    kind = "WorkflowType='SendCancellationRemindersWorkflow'"
    before = {run.run_id async for run in temporal.list_workflows(kind)}
    await temporal.get_schedule_handle(REMINDERS_SCHEDULE_ID).trigger()
    for _ in range(300):
        async for run in temporal.list_workflows(kind):
            if run.run_id not in before:
                await temporal.get_workflow_handle(run.id).result()
                return
        await asyncio.sleep(0.1)
    raise AssertionError("The reminder run did not start")


async def hotel_deadline(api_url: str, user_id: uuid.UUID, temporal: Client, trip_id: str) -> None:
    print("V24, V25 a booked hotel's free cancellation deadline")
    web, searches = Traveler(api_url, user_id, temporal), len(sent)
    hotel = await web.call(
        "POST", f"/trips/{trip_id}/purchases", kind="hotel", price="2110", purchased_on="2027-03-03", label="Torbräu"
    )
    path = f"/trips/{trip_id}/purchases/{hotel['id']}/cancellation"
    expect("reminders from buying alone", len(await rows("select id from cancellation_reminders")), 0)
    async with AsyncSessionLocal() as session:
        await set_feature_flag(session, "hotel_cancellation_reminders", True)
    berlin = {"date": "2027-09-18", "time": "18:00", "time_zone": "Europe/Berlin", "remind": True}
    wrong = await web.call("PUT", path, **{**berlin, "date": "2027-09-20"})
    saved = await web.call("PUT", path, **berlin, revision=wrong["revision"])
    expect(
        "reminders due",
        [each["due_at"] for each in saved["reminders"]],
        ["2027-09-15T16:00:00Z", "2027-09-17T16:00:00Z"],
    )

    def told() -> list[int]:
        return [
            sum("Torbräu" in message[part] for message in box)
            for box, part in ((provider.emails, "html"), (provider.pushes, "body"))
        ]

    for name, moment, wanted in (
        ("a minute early", datetime(2027, 9, 15, 15, 59, tzinfo=UTC), [0, 0]),
        ("72 hours before", datetime(2027, 9, 15, 16, 0, 1, tzinfo=UTC), [1, 1]),
        ("24 hours before", datetime(2027, 9, 17, 16, 0, 1, tzinfo=UTC), [2, 2]),
        ("after the deadline", datetime(2027, 9, 18, 16, 0, 1, tzinfo=UTC), [2, 2]),
    ):
        clock.set(moment)
        await reminders(temporal)
        await reminders(temporal)
        expect(f"emails and pushes {name}, after two runs", told(), wanted)
    expect("the push opens the trip", provider.pushes[-1]["data"], {"trip_id": trip_id})
    expect("searches for reminders", len(sent) - searches, 0)

    async with AsyncSessionLocal() as session:
        # The plan ended in March. Its reminders still went out, and only a plan opens the trip.
        await set_feature_flag(session, "subscriptions", False)
    web = Traveler(api_url, user_id, temporal)
    await web.call("DELETE", f"/trips/{trip_id}/purchases/{hotel['id']}")
    left = await rows("select id from cancellation_reminders union all select id from hotel_cancellations")
    expect("deadlines and reminders after undoing the purchase", len(left), 0)

    # The form saves both as one: a deadline that can't be saved leaves the hotel tracked.
    receipt_words = {"kind": "hotel", "price": "2110.25", "purchased_on": "2027-09-18", "label": "Torbräu"}
    refused = None
    try:
        await web.call("POST", f"/trips/{trip_id}/purchases", **receipt_words, cancellation=berlin)
    except AssertionError as error:
        refused = "cutoff-passed" in str(error)
    trip, _ = await web.trip(trip_id)
    expect("a passed deadline refuses the purchase too", [refused, trip["purchases"], trip["track_hotels"]], [True, [], True])
    later = {**berlin, "date": "2027-09-30"}
    hotel = await web.call("POST", f"/trips/{trip_id}/purchases", **receipt_words, cancellation=later)
    trip, _ = await web.trip(trip_id)
    expect(
        "hotel and deadline saved as one",
        [trip["purchases"][0]["price"], trip["hotel_cancellation"]["cutoff_at"], trip["reminder_channels"]],
        ["2110.25", "2027-09-30T16:00:00Z", ["email", "push"]],
    )
    await web.call("DELETE", f"/trips/{trip_id}/purchases/{hotel['id']}")


async def settle(temporal: Client) -> None:
    """Let the sweeps end: the searches of other combinations come after the checks."""
    for _ in range(300):
        # Day one's sweeps wait for that day's 5 AM run, for up to an hour of real time.
        open_ids = [run.id async for run in temporal.list_workflows("ExecutionStatus='Running'")]
        if not [run_id for run_id in open_ids if not run_id.startswith("fare-sweep-")]:
            break
        await asyncio.sleep(0.1)
    last = -1
    while last != len(provider.requests):
        last = len(provider.requests)
        await asyncio.sleep(3)


async def costs(user_id: uuid.UUID) -> None:
    print("Searches sent against searches charged")
    micros = spend.usd(spend.FLAT_CALL_PRICES[spend.SEARCHAPI])
    days = [await spend.spend_report(day) for day in ("20270301", "20270302", "20270303")]
    # The chat's fraction of a cent is less than one search.
    charged = [day.by_user.get(str(user_id), 0) // micros for day in days]
    expect("every search was charged to the traveler", sum(charged), len(provider.requests))
    seen["searches charged by day"] = charged
    expect("searches the client counted", len(sent), len(provider.requests))


async def account_searches() -> int:
    """SearchApi's own count for the month. Asking is free."""
    async with httpx.AsyncClient(timeout=30) as client:
        headers = {"Authorization": f"Bearer {settings.searchapi_key}"}
        found = (await client.get("https://www.searchapi.io/api/v1/me", headers=headers)).raise_for_status().json()
    return int(found["account"]["current_month_usage"])


async def live(web: Traveler) -> None:
    """One real trip of each kind and one changed stay. Prices move, so only their sums are checked."""
    before = await account_searches()
    out, middle, back = (f"{START + timedelta(days=days):%Y-%m-%d}" for days in (120, 123, 127))
    stay = {"city": "Munich", "rooms": 1, "adults_per_room": 2, "check_in": out}
    trips = {
        "round trip and hotel": {"origin_airport": "SFO", "destination_code": "MUC", "depart_date": out, "return_date": back, "hotel_prefs": {**stay, "check_out": back}},
        "one way": {"origin_airport": "SFO", "destination_code": "JFK", "depart_date": out, "is_round_trip": False, "track_hotels": False},
        "three cities": {"track_hotels": False, "legs": [
            {"origin": "SFO", "destination": "MUC", "depart_date": out},
            {"origin": "MUC", "destination": "VIE", "depart_date": middle},
            {"origin": "VIE", "destination": "BOS", "depart_date": back},
        ]},
    }  # fmt: skip

    async def report(name: str, trip_id: str, first: int) -> None:
        await web.checked(trip_id)
        trip, _ = await web.trip(trip_id)
        found = {side: trip[key] and str(trip[key]) for side, key in PRICES.items()}
        fares = [(ticket["fare"] or {}).get("name") for ticket in trip["tickets"]]
        seen[name] = {"prices": found, "fares": fares, "searches": asked(first)}
        print(f"  {name}: {seen[name]}")
        parts = [Decimal(found[side]) for side in ("flights", "hotel") if found[side]]
        if found["total"]:
            expect(f"{name}: the total is the sum of its parts", Decimal(found["total"]) == sum(parts), True)

    for name, body in trips.items():
        first = len(sent)
        trip = await web.call(
            "POST",
            "/trips",
            name=name,
            adults=2,
            notification_prefs={"threshold_type": "trip_total", "threshold_value": "1"},
            **body,
        )
        await report(name, trip["id"], first)
        if "hotel_prefs" in body:
            first = len(sent)
            await web.call("PATCH", f"/trips/{trip['id']}", hotel_prefs={**stay, "check_out": middle})
            await report("the stay cut to three nights", trip["id"], first)
    await asyncio.sleep(5)
    seen["searches SearchApi counted"] = await account_searches() - before


async def main(options: argparse.Namespace) -> None:
    stub_server, stub_url = await serve(stub_app(provider))
    global search_limit
    search_limit = options.live
    if not LIVE:
        searchapi.BASE_URL = f"{stub_url}/search"
        searchapi.ACCOUNT_URL = f"{stub_url}/me"
    email.RESEND_API_URL = f"{stub_url}/emails"
    expo_push.EXPO_PUSH_URL = f"{stub_url}/push"
    os.environ["GROQ_BASE_URL"] = stub_url
    searchapi.EMPTY_RETRY_SECONDS = 0.2
    if options.broken == "stay-total":
        provider.stay_change = 100
    if options.broken == "duplicate-job":
        price_check.SNAPSHOT_DEDUP_WINDOW_SECONDS = -60

    for _ in range(100):
        with suppress(RuntimeError):
            temporal = await Client.connect(settings.temporal_address)
            break
        await asyncio.sleep(0.2)
    await ensure_daily_refresh_schedule(temporal)
    await ensure_reminders_schedule(temporal)
    api_server, api_url = await serve(app)
    worker = _worker(temporal)
    running = asyncio.create_task(worker.run())
    try:
        user_id = await paid_account()
        web, phone = Traveler(api_url, user_id, temporal), Traveler(api_url, user_id, temporal)
        if LIVE:
            await live(web)
            return
        munich_id, one_way_id, multi_id = await v01(web, phone)
        await v02(web, munich_id)
        await v19(web, phone, munich_id)
        await v03(web, temporal, munich_id, one_way_id)
        await full_month(web, user_id, munich_id)
        await normal_day(web, temporal, munich_id)
        await compared(web, phone, temporal, multi_id)
        await reviewed(web, phone, munich_id)
        await costs(user_id)
        await hotel_deadline(api_url, user_id, temporal, munich_id)
    finally:
        if LIVE:
            seen["searches sent"], seen["searches answered"] = len(sent), len(answers)
            print({name: seen[name] for name in seen if name.startswith("searches ")})
        if options.out:
            options.out.write_text(json.dumps(seen, indent=2, sort_keys=True) + "\n")
        if options.raw:
            options.raw.write_text(json.dumps(answers))
        await asyncio.wait_for(worker.shutdown(), 40)
        running.cancel()
        api_server.should_exit = stub_server.should_exit = True
        await asyncio.gather(running, api_server.task, stub_server.task, return_exceptions=True)  # type: ignore[attr-defined]


def writable(name: str) -> Path:
    """A bad path stops the run before it spends anything."""
    path = Path(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("")
    return path


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--break", dest="broken", choices=["stay-total", "duplicate-job"])
    parser.add_argument(
        "--live", type=int, metavar="SEARCHES", help="paid: real SearchApi prices, this many searches at most"
    )
    parser.add_argument("--raw", type=writable, help="with --live: keep SearchApi's answers in this file")
    parser.add_argument("--out", type=writable)
    try:
        asyncio.run(main(parser.parse_args()))
    except AssertionError as exc:
        sys.exit(f"FAILED  {exc}")
    print("Baseline passed")
