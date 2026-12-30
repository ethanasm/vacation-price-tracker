"""price_ticket_activity: one ticket's boards and price."""

from __future__ import annotations

from decimal import Decimal

import pytest
from app.core.config import settings
from worker.activities import ticket_pricing as tp

LEG0, LEG1 = "leg-0", "leg-1"


def _trip(**overrides) -> dict:
    trip = {
        "trip_id": "trip-1",
        "origin_airport": "SFO",
        "destination_code": "NRT",
        "is_round_trip": True,
        "depart_date": "2027-05-04",
        "return_date": "2027-05-18",
        "adults": 1,
        "track_flights": True,
        "track_hotels": False,
        "flight_prefs": {"airlines": [], "stops_mode": "any", "max_stops": None, "cabin": "economy"},
        "hotel_prefs": None,
        "excluded_flight_keys": [],
    }
    trip.update(overrides)
    return trip


def _round_trip(out_pick=None, ret_pick=None) -> dict:
    return {
        "ticket_id": "t-1",
        "kind": "round_trip",
        "legs": [
            {
                "leg_id": LEG1,
                "position": 1,
                "origin": "NRT",
                "destination": "SFO",
                "depart_date": "2027-05-18",
                "picked_key": ret_pick,
            },
            {
                "leg_id": LEG0,
                "position": 0,
                "origin": "SFO",
                "destination": "NRT",
                "depart_date": "2027-05-04",
                "picked_key": out_pick,
            },
        ],
    }


def _one_way(pick=None) -> dict:
    return {
        "ticket_id": "t-2",
        "kind": "one_way",
        "legs": [
            {
                "leg_id": LEG0,
                "position": 0,
                "origin": "SFO",
                "destination": "NRT",
                "depart_date": "2027-05-04",
                "picked_key": pick,
            }
        ],
    }


@pytest.mark.asyncio
async def test_an_unexpected_error_is_failed(monkeypatch):
    def broken():
        raise RuntimeError("boom")

    monkeypatch.setattr(tp, "SearchApiClient", broken)
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (r["status"], r["price"], r["boards"]) == ("failed", None, [])


@pytest.mark.asyncio
async def test_mock_mode_returns_boards_without_network(monkeypatch):
    monkeypatch.setattr(settings, "mock_prices", True)

    def no_network():  # pragma: no cover - must not run
        raise AssertionError("network")

    monkeypatch.setattr(tp, "SearchApiClient", no_network)
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert (r["status"], r["provider"]) == ("ok", "mock")
    out, ret = r["boards"][0]["offers"], r["boards"][1]["offers"]
    assert out and ret and ret[0]["assumes"] == {"0": out[0]["key"]}
    assert r["price"] == f"{Decimal(ret[0]['price']):.2f}" == f"{Decimal(out[0]['price']):.2f}"
    assert Decimal(r["fares"][f"{out[1]['key']}|{ret[1]['key']}"]) > Decimal(r["price"])

    one = await tp.price_ticket_activity({"trip": _trip(), "ticket": _one_way()})
    assert one["status"] == "ok" and one["boards"][0]["offers"][0]["price_kind"] == "one_way"

    unlisted = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip("2027-05-04:ZZ1")})
    assert unlisted["status"] == "pick_not_found"


@pytest.mark.asyncio
async def test_mock_mode_prices_a_multi_city_ticket_leg_by_leg(monkeypatch):
    monkeypatch.setattr(settings, "mock_prices", True)
    ticket = {**_round_trip(), "kind": "multi_city"}
    first = await tp.price_ticket_activity({"trip": _trip(), "ticket": ticket})
    out, ret = (board["offers"] for board in first["boards"])
    legs = [{**leg, "picked_key": (out if leg["position"] == 0 else ret)[1]["key"]} for leg in ticket["legs"]]
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": {**ticket, "legs": legs}})
    assert (r["status"], r["basis"]) == ("ok", "picked")
    assert Decimal(r["price"]) == Decimal(r["fares"][r["picks_key"]]) >= Decimal(r["cheapest_price"])


@pytest.mark.asyncio
async def test_mock_mode_with_no_flights_fails(monkeypatch):
    monkeypatch.setattr(settings, "mock_prices", True)
    monkeypatch.setattr(tp, "mock_flight_search", lambda **_: {"flights": ["junk"]})
    r = await tp.price_ticket_activity({"trip": _trip(), "ticket": _round_trip()})
    assert r["status"] == "failed"


# ---------------------------------------------------------------------------
# load_trip_details: which pricing path, and the tickets to price
# ---------------------------------------------------------------------------


async def _seed(factory, *, flag: bool | None = None, bought_flight: bool = False):
    import uuid
    from datetime import date

    from app.core.feature_flags import FeatureFlags
    from app.models.feature_flag import FeatureFlag
    from app.models.trip import Trip
    from app.models.trip_excluded_offer import TripExcludedOffer
    from app.models.trip_purchase import TripPurchase
    from app.models.user import User

    async with factory() as session:
        user = User(google_sub=str(uuid.uuid4()), email="w@example.com")
        session.add(user)
        await session.flush()
        trip = Trip(
            user_id=user.id,
            name="Tokyo",
            origin_airport="SFO",
            destination_code="NRT",
            depart_date=date(2027, 5, 4),
            return_date=date(2027, 5, 18),
        )
        session.add(trip)
        await session.flush()
        session.add(TripExcludedOffer(trip_id=trip.id, kind="flight", offer_key="f1:2027-05-04:UA837|rt", label="x"))
        session.add(TripExcludedOffer(trip_id=trip.id, kind="hotel", offer_key="h1:ritz", label="Ritz"))
        if flag is not None:
            session.add(FeatureFlag(name=FeatureFlags.MULTI_CITY_TRIPS, description="", enabled=flag))
        if bought_flight:
            session.add(
                TripPurchase(
                    trip_id=trip.id, kind="flight", price=Decimal("1"), purchased_on=date(2026, 12, 1), label="x"
                )
            )
        await session.commit()
        return str(trip.id)


@pytest.mark.asyncio
async def test_load_trip_details_picks_the_path(worker_db):
    from worker.activities import price_check as pc

    trip_id = await _seed(worker_db)
    details = await pc.load_trip_details(trip_id)
    assert details["pricing_path"] == "legs"
    [ticket] = details["tickets"]
    assert ticket["kind"] == "round_trip"
    assert [(leg["position"], leg["origin"], leg["depart_date"], leg["picked_key"]) for leg in ticket["legs"]] == [
        (0, "SFO", "2027-05-04", None),
        (1, "NRT", "2027-05-18", None),
    ]
    assert details["excluded_flight_keys"] == ["f1:2027-05-04:UA837|rt"]
    assert isinstance(details["flight_basis_key"], str) and len(details["flight_basis_key"]) == 64
    # Legs were written once: a second load sees the same ids.
    again = await pc.load_trip_details(trip_id)
    assert again["tickets"] == details["tickets"]


@pytest.mark.asyncio
async def test_load_trip_details_is_legacy_with_the_flag_off(worker_db):
    from worker.activities import price_check as pc

    details = await pc.load_trip_details(await _seed(worker_db, flag=False))
    assert details["pricing_path"] == "legacy" and "tickets" not in details


@pytest.mark.asyncio
async def test_load_trip_details_is_legacy_once_flights_are_bought(worker_db):
    from worker.activities import price_check as pc

    details = await pc.load_trip_details(await _seed(worker_db, bought_flight=True))
    assert details["pricing_path"] == "legacy" and details["track_flights"] is False
