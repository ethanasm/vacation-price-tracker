"""Tests for the excluded-offers loader."""

import uuid

import pytest
from app.models.trip_excluded_offer import TripExcludedOffer
from app.services.excluded_offers import (
    EMPTY_EXCLUSIONS,
    MAX_EXCLUSIONS_PER_TRIP,
    Exclusions,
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

    assert result[trip_a] == Exclusions(flights=frozenset({"f1:a", "f1:b"}), hotels=frozenset({"h1:x"}))
    assert result[trip_b] == Exclusions(hotels=frozenset({"h1:y"}))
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
