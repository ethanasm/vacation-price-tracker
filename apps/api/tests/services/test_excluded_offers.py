"""Tests for the excluded-offers and purchases loader."""

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_purchase import TripPurchase
from app.services.excluded_offers import (
    EMPTY_EXCLUSIONS,
    MAX_EXCLUSIONS_PER_TRIP,
    BoughtSide,
    Exclusions,
    bought_side,
    exclusions_from_rows,
    load_exclusions,
    load_trip_exclusions,
)


def _row(trip_id: uuid.UUID, kind: str, key: str) -> TripExcludedOffer:
    return TripExcludedOffer(trip_id=trip_id, kind=kind, offer_key=key, label=key)


@pytest.mark.asyncio
async def test_load_exclusions_groups_by_trip_and_kind(test_session):
    trip_a, trip_b, trip_none = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    test_session.add_all(
        [
            _row(trip_a, "flight", "f1:a"),
            _row(trip_a, "flight", "f1:b"),
            _row(trip_a, "hotel", "h1:x"),
            _row(trip_b, "hotel", "h1:y"),
        ]
    )
    await test_session.commit()

    result = await load_exclusions(test_session, [trip_a, trip_b, trip_none])

    assert result[trip_a] == Exclusions(flights=frozenset({"f1:a", "f1:b"}), hotels=frozenset({"h1:x"}), hotel_names=frozenset({"h1:h1:x"}))
    assert result[trip_b] == Exclusions(hotels=frozenset({"h1:y"}), hotel_names=frozenset({"h1:h1:y"}))
    assert trip_none not in result

    single = await load_trip_exclusions(test_session, trip_a)
    assert single == result[trip_a]
    assert await load_trip_exclusions(test_session, trip_none) is EMPTY_EXCLUSIONS


@pytest.mark.asyncio
async def test_load_exclusions_empty_input_skips_query(test_session):
    class Boom:
        async def execute(self, *_a, **_k):
            raise AssertionError("no query expected")

    assert await load_exclusions(Boom(), []) == {}


def test_exclusions_bool():
    assert not EMPTY_EXCLUSIONS
    assert Exclusions(flights=frozenset({"f1:a"}))
    assert Exclusions(hotels=frozenset({"h1:a"}))
    assert MAX_EXCLUSIONS_PER_TRIP == 200


def _purchase(trip_id: uuid.UUID, kind: str, price: str = "512", **extra) -> TripPurchase:
    return TripPurchase(
        trip_id=trip_id,
        kind=kind,
        price=Decimal(price),
        purchased_on=date(2026, 12, 1),
        label=f"{kind} label",
        **extra,
    )


class _CountingSession:
    def __init__(self, session):
        self._session = session
        self.queries = 0

    async def execute(self, *args, **kwargs):
        self.queries += 1
        return await self._session.execute(*args, **kwargs)


@pytest.mark.asyncio
async def test_load_exclusions_includes_trips_with_only_purchases(test_session):
    trip_removed, trip_bought, trip_both, trip_none = (uuid.uuid4() for _ in range(4))
    test_session.add_all(
        [
            _row(trip_removed, "flight", "f1:a"),
            _purchase(trip_bought, "hotel", "980.50", offer_key="h1:ritz"),
            _row(trip_both, "hotel", "h1:y"),
            _purchase(trip_both, "flight", "512"),
            _purchase(trip_both, "hotel", "700"),
        ]
    )
    await test_session.commit()

    counting = _CountingSession(test_session)
    result = await load_exclusions(counting, [trip_removed, trip_bought, trip_both, trip_none])

    assert counting.queries == 3  # removed offers, purchases, then picked hotels
    assert set(result) == {trip_removed, trip_bought, trip_both}
    assert result[trip_removed] == Exclusions(flights=frozenset({"f1:a"}))

    bought = result[trip_bought]
    assert bought
    assert not bought.flights
    assert not bought.hotels
    assert bought.bought_kind("flight") is None
    hotel = bought.bought_kind("hotel")
    assert hotel is not None
    assert (hotel.kind, hotel.price, hotel.purchased_on, hotel.label, hotel.offer_key) == (
        "hotel", Decimal("980.50"), date(2026, 12, 1), "hotel label", "h1:ritz",
    )
    assert isinstance(hotel.id, uuid.UUID)
    assert hotel.created_at is not None

    both = result[trip_both]
    assert both.hotels == frozenset({"h1:y"})
    assert [side.kind for side in both.bought] == ["flight", "hotel"]
    assert both.bought_kind("flight").price == Decimal("512")

    single = await load_trip_exclusions(test_session, trip_bought)
    assert single == bought


@pytest.mark.asyncio
async def test_load_exclusions_skips_unknown_purchase_kinds(test_session):
    trip = uuid.uuid4()
    test_session.add(_purchase(trip, "train"))
    await test_session.commit()
    assert await load_exclusions(test_session, [trip]) == {}


def test_exclusions_from_rows_builds_removed_and_bought():
    trip = uuid.uuid4()
    purchase = _purchase(trip, "flight", "512")
    purchase.id = uuid.uuid4()
    purchase.created_at = datetime(2026, 12, 1, tzinfo=UTC)
    excl = exclusions_from_rows(
        [_row(trip, "flight", "f1:a"), _row(trip, "hotel", "h1:x")],
        [purchase, _purchase(trip, "train")],
    )
    assert excl.flights == frozenset({"f1:a"})
    assert excl.hotels == frozenset({"h1:x"})
    assert excl.bought == (bought_side(purchase),)
    assert exclusions_from_rows([]) == EMPTY_EXCLUSIONS
    assert exclusions_from_rows([], [purchase]).bought_kind("flight").price == Decimal("512")


def test_exclusions_bool_counts_bought():
    side = BoughtSide(
        id=uuid.uuid4(),
        kind="hotel",
        price=Decimal("1"),
        purchased_on=date(2026, 12, 1),
        label="x",
        offer_key=None,
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
    )
    excl = Exclusions(bought=(side,))
    assert excl
    assert excl.bought_kind("hotel") is side
    assert excl.bought_kind("flight") is None
    assert hash(excl) == hash(Exclusions(bought=(side,)))
