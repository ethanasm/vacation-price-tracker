"""Trip detail's ticket side: legs with their boards, per-ticket prices and status."""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_leg import TripLeg, TripTicket
from app.models.trip_purchase import TripPurchase
from app.services import leg_boards
from app.services.ticket_fares import search_digest, ticket_search
from app.services.trip_legs import TripShape, _basis_key, flight_basis_key, load_live
from sqlmodel import select

from tests.routers.test_trip_legs import _group, _pick, _trip, api  # noqa: F401 - api is a fixture

OUT = "2027-05-04"
RET = "2027-05-18"


def _seg(number: str, day: str, origin: str, dest: str) -> dict:
    return {
        "carrier_code": number[:2],
        "flight_number": number,
        "departure_airport": origin,
        "arrival_airport": dest,
        "departure_time": f"{day}T10:00:00",
        "arrival_time": f"{day}T18:00:00",
        "duration_minutes": 480,
    }


def _opt(number: str, day: str, price: str, *, kind="from", assumes=None, origin="SFO", dest="NRT") -> dict:
    return {
        "key": f"{day}:{number}",
        "label": number,
        "price": price,
        "price_kind": kind,
        "assumes": assumes or {},
        "departure_time": f"{day}T10:00:00",
        "arrival_time": f"{day}T18:00:00",
        "duration_minutes": 480,
        "stops": 0,
        "stop_airports": [],
        "carriers": [number[:2]],
        "segments": [_seg(number, day, origin, dest)],
    }


OUT_BOARD = [_opt("UA837", OUT, "1446.00"), _opt("NH7", OUT, "1510.00")]
RET_BOARD = [_opt("UA838", RET, "1446.00", kind="total", assumes={"0": f"{OUT}:UA837"}, origin="NRT", dest="SFO")]


async def _shape(test_session, trip: dict):
    test_session.expire_all()
    return (await load_live(test_session, [uuid.UUID(trip["id"])]))[uuid.UUID(trip["id"])]


async def _check(
    test_session,
    trip: dict,
    *,
    at: datetime | None = None,
    key: str | None = "current",
    status: str = "ok",
    price: str | None = "1446.00",
    boards: tuple | None = (OUT_BOARD, RET_BOARD),
) -> PriceSnapshot:
    """A saved ticket-path check: snapshot, the shared ticket's row and both legs' boards."""
    shape = await _shape(test_session, trip)
    trip_id = uuid.UUID(trip["id"])
    at = at or datetime.now(UTC)
    snapshot = PriceSnapshot(
        trip_id=trip_id,
        created_at=at,
        flight_price=Decimal(price) if price else None,
        flight_basis_key=flight_basis_key(shape) if key == "current" else key,
        provider="fast_flights",
        raw_data={"flights": {"provider": "fast_flights"}, "hotels": {"data": []}},
    )
    test_session.add(snapshot)
    await test_session.flush()
    ticket = shape.tickets[0]
    test_session.add(
        SnapshotTicketPrice(
            snapshot_id=snapshot.id,
            ticket_id=ticket.id,
            trip_id=trip_id,
            created_at=at,
            price=Decimal(price) if price else None,
            basis="cheapest",
            picks_key="",
            cheapest_price=Decimal(price) if price else None,
            provider="fast_flights",
            status=status,
        )
    )
    for leg, offers in zip(shape.legs, boards or (), strict=False):
        test_session.add(
            SnapshotLegOffers(snapshot_id=snapshot.id, leg_id=leg.id, trip_id=trip_id, created_at=at, offers=offers)
        )
    await test_session.commit()
    return snapshot


def _detail(api, trip: dict) -> dict:  # noqa: F811
    response = api.get(f"/v1/trips/{trip['id']}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


@pytest.mark.asyncio
async def test_detail_returns_tickets_and_boards(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    at = datetime(2026, 12, 14, 1, 20, tzinfo=UTC)
    await _check(test_session, trip, at=at)

    body = _detail(api, trip)

    t = body["trip"]["tickets"][0]
    assert (t["kind"], t["status"], t["price"], t["basis"]) == ("round_trip", "ok", "1446.00", "cheapest")
    assert t["leg_ids"] == [leg["id"] for leg in body["trip"]["legs"]]
    assert [o["key"] for o in body["trip"]["legs"][0]["board"]["options"]] == [f"{OUT}:UA837", f"{OUT}:NH7"]
    assert body["trip"]["legs"][1]["board"]["stale"] is False
    assert body["price_history"][0]["flight_basis_key"] == body["trip"]["flight_basis_key"]
    # The exact instant with its offset, so a client in California reads Dec 13, not Dec 14.
    since = datetime.fromisoformat(body["trip"]["flight_series_since"])
    assert since.tzinfo is not None
    assert since == at


@pytest.mark.asyncio
async def test_status_is_pricing_just_after_a_pick_then_failed(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    await _check(test_session, trip, at=datetime.now(UTC) - timedelta(hours=1))
    assert _pick(api, trip, 0, f"{OUT}:UA837").status_code == 200

    [ticket] = _detail(api, trip)["trip"]["tickets"]
    assert (ticket["status"], ticket["price"]) == ("pricing", None)

    leg = (await test_session.execute(select(TripLeg).where(TripLeg.position == 0))).scalars().one()
    leg.picked_at = datetime.now(UTC) - timedelta(minutes=10)
    ticket = (await test_session.execute(select(TripTicket))).scalars().one()
    ticket.created_at = datetime.now(UTC) - timedelta(hours=1)
    await test_session.commit()
    assert _detail(api, trip)["trip"]["tickets"][0]["status"] == "failed"


@pytest.mark.asyncio
async def test_status_is_pending_before_the_first_new_path_check(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    ticket = (await test_session.execute(select(TripTicket))).scalars().one()
    ticket.created_at = datetime.now(UTC) - timedelta(hours=1)
    test_session.add(
        PriceSnapshot(trip_id=uuid.UUID(trip["id"]), created_at=datetime.now(UTC), flight_price=Decimal("900"))
    )
    await test_session.commit()

    body = _detail(api, trip)
    assert body["trip"]["tickets"][0]["status"] == "pending"
    assert body["trip"]["legs"][0]["board"] is None
    assert body["trip"]["flight_series_since"] is None


@pytest.mark.asyncio
async def test_malformed_board_never_errors(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    valid = _opt("UA837", OUT, "1446.00")
    await _check(test_session, trip, boards=({"x": 1}, [{"label": "no key"}, valid, "junk"]))

    legs = _detail(api, trip)["trip"]["legs"]
    assert legs[0]["board"]["options"] == []
    assert [o["key"] for o in legs[1]["board"]["options"]] == [valid["key"]]


@pytest.mark.asyncio
async def test_return_board_is_stale_after_the_outbound_pick_changes(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    await _check(test_session, trip)
    assert _pick(api, trip, 0, f"{OUT}:NH7").status_code == 200

    board = _detail(api, trip)["trip"]["legs"][1]["board"]
    assert (board["stale"], board["assumes_label"]) == (True, "UA837")


@pytest.mark.asyncio
async def test_board_older_than_a_newer_snapshot_is_dropped(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    await _check(test_session, trip, at=datetime.now(UTC) - timedelta(hours=2))
    await _check(test_session, trip, boards=(OUT_BOARD,))

    legs = _detail(api, trip)["trip"]["legs"]
    assert legs[0]["board"] is not None
    assert legs[1]["board"] is None


@pytest.mark.asyncio
async def test_newest_snapshot_carries_legacy_offers(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    await _check(test_session, trip, at=datetime.now(UTC) - timedelta(hours=2))
    await _check(test_session, trip)

    history = _detail(api, trip)["price_history"]
    offers = history[0]["flight_offers"]
    assert offers[0]["stable_key"] == f"f1:{OUT}:UA837|rt" and offers[0]["round_trip_total"] is True
    assert offers[0]["return_flight"] is not None and offers[1]["return_flight"] is None
    assert Decimal(offers[1]["price"]) == Decimal("1510.00")
    assert history[1]["flight_offers"] == []


@pytest.mark.asyncio
async def test_flag_off_returns_legs_without_boards_or_tickets(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    await _check(test_session, trip)
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)

    body = _detail(api, trip)
    assert [leg["board"] for leg in body["trip"]["legs"]] == [None, None]
    assert body["trip"]["tickets"] == []
    assert body["trip"]["flight_basis_key"] is None
    assert body["price_history"][0]["flight_offers"] == []


@pytest.mark.asyncio
async def test_separated_from_price_after_a_split(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    await _check(test_session, trip, at=datetime.now(UTC) - timedelta(hours=2))
    assert _group(api, trip, 1, True).status_code == 200
    assert _detail(api, trip)["trip"]["separated_from_price"] is None  # new tickets not priced yet

    shape = await _shape(test_session, trip)
    trip_id = uuid.UUID(trip["id"])
    snapshot = PriceSnapshot(trip_id=trip_id, created_at=datetime.now(UTC), flight_basis_key=flight_basis_key(shape))
    test_session.add(snapshot)
    await test_session.flush()
    for ticket in shape.tickets:
        test_session.add(
            SnapshotTicketPrice(
                snapshot_id=snapshot.id,
                ticket_id=ticket.id,
                trip_id=trip_id,
                created_at=snapshot.created_at,
                price=Decimal("700"),
                basis="cheapest",
                picks_key="",
                status="ok",
            )
        )
    await test_session.commit()

    body = _detail(api, trip)
    assert [t["kind"] for t in body["trip"]["tickets"]] == ["one_way", "one_way"]
    assert body["trip"]["separated_from_price"] == "1446.00"


async def _set_picks(test_session, trip: dict, out: str | None, ret: str | None) -> None:
    shape = await _shape(test_session, trip)
    for leg, key in zip(shape.legs, (out, ret), strict=True):
        leg.picked_key = key
        test_session.add(leg)
    await test_session.commit()


async def _fares(test_session, trip: dict, snapshot: PriceSnapshot, fares: dict[str, str]) -> None:
    await test_session.refresh(snapshot)
    snapshot_id = snapshot.id
    shape = await _shape(test_session, trip)
    test_session.add(
        SnapshotTicketFares(
            snapshot_id=snapshot_id,
            ticket_id=shape.tickets[0].id,
            trip_id=uuid.UUID(trip["id"]),
            fares={"search": ticket_search(search_digest(1, {}), "round_trip"), **fares},
        )
    )
    await test_session.commit()


@pytest.mark.asyncio
async def test_a_new_pick_shows_the_prices_earlier_checks_found_for_it(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    now = datetime.now(UTC)
    out, ret = f"{OUT}:NH7", f"{RET}:UA876"
    first = await _check(test_session, trip, at=now - timedelta(days=3))
    first.hotel_price = Decimal("300")
    await test_session.commit()
    gap = await _check(test_session, trip, at=now - timedelta(days=2))
    last = await _check(test_session, trip, at=now - timedelta(days=1))
    await _fares(test_session, trip, first, {"": "1446", f"{out}|{ret}": "1512"})
    await _fares(test_session, trip, gap, {"": "1446", f"{out}|-": "1490"})
    await _fares(test_session, trip, last, {"": "1446", f"{out}|{ret}": "1530.5"})

    ids = []
    for snapshot in (first, gap, last):
        await test_session.refresh(snapshot)
        ids.append(str(snapshot.id))
    first_id, gap_id, last_id = ids

    await _set_picks(test_session, trip, out, ret)
    body = _detail(api, trip)

    key = body["trip"]["flight_basis_key"]
    rows = {row["id"]: row for row in body["price_history"]}
    assert (rows[first_id]["flight_price"], rows[first_id]["total_price"]) == ("1512.00", "1812.00")
    assert rows[last_id]["flight_price"] == "1530.50"
    assert rows[first_id]["flight_basis_key"] == rows[last_id]["flight_basis_key"] == key
    # That check never listed the pair: it keeps its own price under its own key.
    assert rows[gap_id]["flight_basis_key"] != key and rows[gap_id]["flight_price"] == "1446.00"
    assert datetime.fromisoformat(body["trip"]["flight_series_since"]) == now - timedelta(days=3)
    # The ticket itself still waits for its own check.
    assert body["trip"]["tickets"][0]["price"] is None

    # An outbound alone has its own history, and dropping the picks goes back to the cheapest.
    await _set_picks(test_session, trip, out, None)
    history = {row["id"]: row for row in _detail(api, trip)["price_history"]}
    assert history[gap_id]["flight_price"] == "1490.00"
    await _set_picks(test_session, trip, None, None)
    assert {row["flight_price"] for row in _detail(api, trip)["price_history"]} == {"1446.00"}


@pytest.mark.asyncio
async def test_checks_for_other_travelers_do_not_price_a_new_pick(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    snapshot = await _check(test_session, trip)
    out = f"{OUT}:NH7"
    await _fares(test_session, trip, snapshot, {f"{out}|-": "3000"})
    (await test_session.get(Trip, uuid.UUID(trip["id"]))).adults = 2
    await test_session.commit()
    await _set_picks(test_session, trip, out, None)
    body = _detail(api, trip)
    assert body["price_history"][0]["flight_price"] == "1446.00"
    assert body["trip"]["flight_series_since"] is None


@pytest.mark.asyncio
async def test_a_check_of_the_same_picks_for_other_travelers_does_not_count(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    now, out = datetime.now(UTC), f"{OUT}:NH7"
    await _set_picks(test_session, trip, out, None)
    one = await _check(test_session, trip, at=now - timedelta(days=2), price="700.00")
    await _fares(test_session, trip, one, {f"{out}|-": "700"})
    (await test_session.get(Trip, uuid.UUID(trip["id"]))).adults = 2
    await test_session.commit()
    two = await _check(test_session, trip, at=now - timedelta(days=1), price="1400.00")
    await _fares(test_session, trip, two, {"search": ticket_search(search_digest(2, {}), "round_trip"), f"{out}|-": "1400"})

    body = _detail(api, trip)

    key = body["trip"]["flight_basis_key"]
    assert [(row["flight_price"], row["flight_basis_key"] == key) for row in body["price_history"]] == [
        ("1400.00", True),
        ("700.00", False),
    ]
    assert datetime.fromisoformat(body["trip"]["flight_series_since"]) == now - timedelta(days=1)


@pytest.mark.asyncio
async def test_bought_flights_stay_out_of_a_repriced_check(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    snapshot = await _check(test_session, trip)
    out, ret = f"{OUT}:NH7", f"{RET}:UA876"
    await _fares(test_session, trip, snapshot, {f"{out}|{ret}": "1512"})
    await _set_picks(test_session, trip, out, ret)
    test_session.add(
        TripPurchase(
            trip_id=uuid.UUID(trip["id"]),
            kind="flight",
            price=Decimal("1400"),
            purchased_on=date(2026, 12, 1),
            label="UA",
        )
    )
    await test_session.commit()
    (row,) = _detail(api, trip)["price_history"]
    assert row["flight_price"] is None and row["total_price"] is None


@pytest.mark.asyncio
async def test_a_new_pick_shows_its_listed_price_while_it_is_checked(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    await _check(test_session, trip)

    # An outbound with no return picked: the round trip from it.
    detail = _pick(api, trip, 0, f"{OUT}:NH7").json()["data"]["trip"]
    assert (detail["tickets"][0]["status"], detail["tickets"][0]["price"]) == ("pricing", "1510.00")
    assert (detail["current_flight_price"], detail["total_price"]) == ("1510.00", "1510.00")

    # A return listed for another outbound says nothing about this pair: no price is made up.
    detail = _pick(api, trip, 1, f"{RET}:UA838").json()["data"]["trip"]
    assert (detail["tickets"][0]["status"], detail["tickets"][0]["price"]) == ("pricing", None)
    assert detail["current_flight_price"] == "1446.00"


@pytest.mark.asyncio
async def test_picking_a_return_shows_the_pairs_listed_total(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    ret = [_opt("UA838", RET, "1446.00", kind="total", assumes={"0": f"{OUT}:UA837"}),
           _opt("UA900", RET, "1620.00", kind="total", assumes={"0": f"{OUT}:UA837"})]
    await _check(test_session, trip, boards=(OUT_BOARD, ret))

    detail = _pick(api, trip, 1, f"{RET}:UA900").json()["data"]["trip"]

    assert detail["tickets"][0]["price"] == "1620.00"
    assert detail["current_flight_price"] == "1620.00"

    # Back to the cheapest return: the outbound's own round trip price.
    detail = _pick(api, trip, 1, None).json()["data"]["trip"]
    assert detail["current_flight_price"] == "1446.00"


@pytest.mark.asyncio
async def test_a_regrouped_ticket_shows_no_price_from_its_old_boards(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    await _check(test_session, trip)

    detail = _group(api, trip, 1, True).json()["data"]["trip"]

    assert [(t["status"], t["price"]) for t in detail["tickets"]] == [("pricing", None)] * 2


def _listed(kind, picks, *boards):
    at = datetime(2027, 5, 1, tzinfo=UTC)
    ticket = TripTicket(trip_id=uuid.uuid4(), position=0, kind=kind, created_at=at)
    legs = [
        TripLeg(trip_id=ticket.trip_id, ticket_id=ticket.id, position=i, origin="SFO", destination="NRT",
                depart_date=at.date(), picked_key=pick)
        for i, pick in enumerate(picks)
    ]
    stored = {
        leg.id: SnapshotLegOffers(snapshot_id=uuid.uuid4(), leg_id=leg.id, trip_id=ticket.trip_id, created_at=at, offers=offers)
        for leg, offers in zip(legs, boards, strict=False)
    }
    return leg_boards._listed_price(ticket, TripShape(legs=legs, tickets=[ticket]), stored, None)


def test_listed_price_uses_only_fares_listed_for_these_picks():
    a, b = _opt("UA1", OUT, "800.00", kind="total"), _opt("UA2", RET, "900.00", kind="total", assumes={"0": f"{OUT}:UA1"})
    # Nothing picked: the first leg's cheapest.
    assert _listed("round_trip", [None, None], [_opt("UA5", OUT, "950.00"), a], [b]) == Decimal("800.00")
    assert _listed("multi_city", [f"{OUT}:UA1", f"{RET}:UA2"], [a], [b]) == Decimal("900.00")
    # A flight sold on its own is not the shared ticket's price; on a one-way ticket it is.
    alone = _opt("UA1", OUT, "300.00", kind="one_way")
    assert _listed("multi_city", [f"{OUT}:UA1", None], [alone], [b]) is None
    assert _listed("one_way", [f"{OUT}:UA1"], [alone]) == Decimal("300.00")
    # Rows that cannot be read are skipped.
    assert _listed("one_way", [None], ["junk", _opt("UA1", OUT, "x"), _opt("UA1", OUT, "0")]) is None
    assert _listed("one_way", [None]) is None


@pytest.mark.asyncio
async def test_a_pick_on_one_of_two_tickets_totals_both(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    _group(api, trip, 1, True)
    out = [_opt("UA837", OUT, "500.00"), _opt("NH7", OUT, "550.00")]
    await _check(test_session, trip, price="1100.00", boards=(out, [_opt("UA838", RET, "600.00")]))

    detail = _pick(api, trip, 0, f"{OUT}:NH7").json()["data"]["trip"]

    assert [(t["status"], t["price"]) for t in detail["tickets"]] == [("pricing", "550.00"), ("pricing", "600.00")]
    assert detail["current_flight_price"] == "1150.00"


@pytest.mark.asyncio
async def test_going_back_to_an_earlier_pick_is_priced_again(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    await _check(test_session, trip)
    _pick(api, trip, 0, f"{OUT}:UA837")
    await _check(test_session, trip)
    _pick(api, trip, 0, f"{OUT}:NH7")
    await _check(test_session, trip, price="1510.00")

    detail = _pick(api, trip, 0, f"{OUT}:UA837").json()["data"]["trip"]
    assert (detail["tickets"][0]["status"], detail["tickets"][0]["price"]) == ("pricing", "1446.00")
    assert detail["current_flight_price"] == "1446.00"

    # Its check never lands: the earlier check of these flights stands, in the total too.
    leg = (await test_session.execute(select(TripLeg).where(TripLeg.position == 0))).scalars().one()
    leg.picked_at = datetime.now(UTC) - timedelta(minutes=10)
    ticket = (await test_session.execute(select(TripTicket))).scalars().one()
    ticket.created_at = datetime.now(UTC) - timedelta(hours=1)
    await test_session.commit()
    detail = _detail(api, trip)["trip"]
    assert (detail["tickets"][0]["status"], detail["current_flight_price"]) == ("ok", "1446.00")


@pytest.mark.asyncio
async def test_checks_from_before_one_ticket_pricing_are_history_of_their_own(api, test_session):  # noqa: F811
    """Their round trip could be two tickets: not comparable, and the ticket has not failed, it waits for its check."""
    trip = await _trip(api, test_session)
    now = datetime.now(UTC)
    shape = await _shape(test_session, trip)
    old_key = _basis_key(shape, lambda _: "")
    shape.tickets[0].created_at = now - timedelta(days=2)
    test_session.add(shape.tickets[0])
    await test_session.commit()
    old = await _check(test_session, trip, at=now - timedelta(days=1), key=old_key, price="1162.00")
    await _fares(test_session, trip, old, {"search": search_digest(1, {}), "": "1162"})
    body = _detail(api, trip)
    assert body["trip"]["tickets"][0]["status"] == "pending" and body["trip"]["flight_series_since"] is None
    # A pick made now is not given the old list's price either.
    assert _pick(api, trip, 0, f"{OUT}:UA837").status_code == 200
    [ticket] = _detail(api, trip)["trip"]["tickets"]
    assert (ticket["status"], ticket["price"], ticket["two_tickets"]) == ("pricing", None, None)
    assert _pick(api, trip, 0, None).status_code == 200

    new = await _check(test_session, trip, at=now, price="1353.00")
    await _fares(test_session, trip, new, {"": "1353"})
    body = _detail(api, trip)
    key = body["trip"]["flight_basis_key"]
    assert [(r["flight_price"], r["flight_basis_key"] == key) for r in body["price_history"]] == [
        ("1353.00", True),
        ("1162.00", False),
    ]
    assert datetime.fromisoformat(body["trip"]["flight_series_since"]) == now


@pytest.mark.asyncio
async def test_a_round_trip_shows_what_two_tickets_cost(api, test_session):  # noqa: F811
    trip = await _trip(api, test_session)
    snapshot = await _check(test_session, trip, price="1353.00")
    ticket = (await _shape(test_session, trip)).tickets[0]
    await test_session.refresh(snapshot)
    times = {"departure_time": f"{OUT}T11:00:00", "arrival_time": f"{OUT}T22:00:00"}
    back = {"departure_time": f"{RET}T11:00:00", "arrival_time": f"{RET}T22:00:00"}
    snapshot.raw_data = {
        **snapshot.raw_data,
        "two_tickets": {
            str(ticket.id): {
                "search": search_digest(1, {}),
                "outbound": [{"key": f"{OUT}:UA837", "label": "UA837", "price": "563", "carriers": ["UA"], **times}],
                "return": [{"key": f"{RET}:NH8", "label": "NH8", "price": "599", "carriers": ["NH"], **back}],
            }
        },
    }
    await test_session.commit()
    (out,) = _detail(api, trip)["trip"]["tickets"]
    assert (out["price"], out["two_tickets"]["total"], out["two_tickets"]["savings"]) == ("1353.00", "1162", "191.00")
    assert [f["label"] for f in out["two_tickets"]["flights"]] == ["UA837", "NH8"]
