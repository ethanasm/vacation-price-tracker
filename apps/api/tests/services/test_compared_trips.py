"""A trip saved from a comparison is checked against the week it was: urgent for a bug, quiet for a price that moved."""

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotTicketPrice
from app.models.trip import Trip
from app.models.trip_leg import TripLeg
from app.models.trip_prefs import TripHotelPrefs
from app.models.week_comparison import WeekComparison
from app.services import compared_trips
from app.services.hotel_search import hotel_search_key
from app.services.trip_legs import flight_basis_key, load_live
from sqlalchemy import select, update

from tests.routers.test_comparisons import _ran, _track, api  # noqa: F401

NOW = datetime.now(UTC)


def _logged(caplog, event: str) -> list:
    return [record for record in caplog.records if getattr(record, "event", None) == event]


@pytest.fixture
async def made(api, test_session, caplog):  # noqa: F811
    """A week saved as a trip, and a maker of price checks for it."""
    caplog.set_level("INFO")
    comparison = await _ran(api, test_session)
    week = comparison["result"]["weeks"][0]
    response = _track(api, comparison)
    assert response.status_code == 200, response.text
    trip_id = uuid.UUID(response.json()["data"]["trip_id"])

    async def check(*, flights=1, hotel=1, picks=None, nights=None, fare=None, status="ok", age=timedelta(0)) -> None:
        test_session.expire_all()
        trip = await test_session.get(Trip, trip_id)
        prefs = (await test_session.execute(select(TripHotelPrefs))).scalar_one()
        shape = (await load_live(test_session, [trip_id]))[trip_id]
        price = None if status != "ok" else Decimal(week["flights"]) * Decimal(flights)
        stay = nights or (week["hotel"]["check_in"], week["hotel"]["check_out"])
        room = {"id": week["hotel"]["token"], "name": week["hotel"]["name"], "provider": "searchapi"}
        room["price"] = str(Decimal(week["hotel"]["total"]) * Decimal(hotel))
        snapshot = PriceSnapshot(
            trip_id=trip_id,
            created_at=datetime.now(UTC) + age,
            flight_price=price,
            hotel_price=Decimal(room["price"]),
            total_price=None,
            flight_basis_key=flight_basis_key(shape),
            raw_data={
                "hotels": {
                    "provider": "searchapi", "check_in": stay[0], "check_out": stay[1], "data": [room],
                    "search": hotel_search_key(trip, prefs),
                }
            },
        )  # fmt: skip
        test_session.add(snapshot)
        await test_session.flush()
        test_session.add(
            SnapshotTicketPrice(
                snapshot_id=snapshot.id, ticket_id=shape.tickets[0].id, trip_id=trip_id, price=price, basis="picked",
                picks_key=picks or "|".join(week["picks"]), status=status, fare={**week["fare"], **(fare or {})},
            )
        )  # fmt: skip
        await test_session.commit()
        caplog.clear()
        await compared_trips.check_priced(test_session, snapshot.id)

    check.trip_id, check.week, check.session = trip_id, week, test_session
    return check


async def test_a_week_saved_as_it_was_raises_nothing(made, caplog):
    assert not _logged(caplog, "comparison.mismatch") and not _logged(caplog, "comparison.match_unread")
    await made()
    [record] = _logged(caplog, "comparison.matched")
    assert (record.flight_times, record.hotel_times) == (1.0, 1.0)


@pytest.mark.parametrize(
    "change",
    [
        {"flights": "1.6", "hotel": "0.6"},  # It moved.
        {"flights": "2", "hotel": "2", "age": timedelta(hours=2)},  # It moved a lot, later.
        {"flights": "2", "fare": {"seller": "Another"}},  # The cheap fare is gone.
        {"status": "pick_not_found"},
    ],
)
async def test_what_the_market_does_is_no_mismatch(made, caplog, change):
    await made(**change)
    assert not _logged(caplog, "comparison.mismatch") and len(_logged(caplog, "comparison.matched")) == 1


@pytest.mark.parametrize(
    ("change", "differs"),
    [
        ({"picks": "2027-01-01:XX1|2027-01-08:XX2"}, "flights"),
        ({"flights": "0.5"}, "flight_price"),
        ({"hotel": "2"}, "hotel_price"),
        ({"nights": ("2027-01-01", "2027-01-08"), "flights": "2"}, "flight_price,nights"),
    ],
)
async def test_another_week_than_the_compared_one_is_urgent(made, caplog, change, differs):
    await made(**change)
    [record] = _logged(caplog, "comparison.mismatch")
    assert (record.levelname, record.alert, record.stage, record.differs) == ("ERROR", "urgent", "priced", differs)
    assert record.trip_id == str(made.trip_id)
    assert not _logged(caplog, "comparison.matched")


async def test_a_trip_its_owner_changed_is_its_own(made, caplog):
    await made.session.execute(update(TripLeg).where(TripLeg.position == 0).values(picked_key="2027-01-01:XX1"))
    await made(picks="2027-01-01:XX1|-")
    assert not _logged(caplog, "comparison.mismatch") and not _logged(caplog, "comparison.matched")


@pytest.mark.parametrize("model", [Trip, WeekComparison])
async def test_after_a_day_nothing_is_compared(made, caplog, model):
    await made.session.execute(update(model).values(created_at=NOW - timedelta(days=2)))
    await made(flights="2")
    assert not _logged(caplog, "comparison.mismatch") and not _logged(caplog, "comparison.match_unread")


async def test_a_trip_made_by_hand_has_nothing_to_match(made, caplog):
    await made.session.execute(update(WeekComparison).values(trips={}))
    await made(flights="2")
    await compared_trips.check_priced(made.session, uuid.uuid4())
    assert not _logged(caplog, "comparison.mismatch") and not _logged(caplog, "comparison.match_unread")


@pytest.mark.parametrize(
    ("model", "values", "differs"),
    [
        (Trip, {"return_date": date(2027, 1, 1)}, "dates"),
        (Trip, {"adults": 1}, "travelers"),
        (TripLeg, {"picked_key": "2027-01-01:XX1"}, "flights"),
        (TripHotelPrefs, {"picked_hotel_key": "h1:another"}, "hotel"),
        (TripHotelPrefs, {"check_in": date(2027, 1, 1)}, "nights"),
        (TripHotelPrefs, {"rooms": 3}, "rooms"),
    ],
)
async def test_a_trip_saved_as_something_else_is_urgent(made, caplog, model, values, differs):
    session = made.session
    await session.execute(update(model).values(values))
    await session.commit()
    row = (await session.execute(select(WeekComparison))).scalar_one()
    week = compared_trips.result_of(row).verified[0]
    await compared_trips.check_saved(session, row, week, made.trip_id)
    [record] = _logged(caplog, "comparison.mismatch")
    assert (record.alert, record.stage, record.differs) == ("urgent", "saved", differs)


async def test_a_comparison_that_cannot_be_read_stops_nothing(made, caplog, monkeypatch):
    def broken(*_):
        raise RuntimeError("broken")

    monkeypatch.setattr(compared_trips, "result_of", broken)
    await made()
    await compared_trips.check_saved(made.session, WeekComparison(search={}), None, made.trip_id)
    assert [record.stage for record in _logged(caplog, "comparison.match_unread")] == ["priced", "saved"]
