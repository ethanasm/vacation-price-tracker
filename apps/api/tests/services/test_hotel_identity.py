"""A picked or removed hotel stays the same property, also beside a cheaper one of the same name."""

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from app.models.price_snapshot import PriceSnapshot
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_prefs import TripHotelPrefs
from app.models.week_comparison import WeekComparison
from app.services import hotel_identity as identity
from app.services.excluded_offers import Exclusions, PickedHotel, load_trip_exclusions
from app.services.snapshot_prices import snapshot_prices
from sqlmodel import select

# One hotel as SearchApi named it in two searches two hours apart, then another hotel.
SHORT, LONG = "CgsItMyQ59D7n6KSARAB", "ChoItMyQ59D7n6KSARoNL2cvMTFxcHo3NzY5YxAB"
TWO_NUMBERS = "CgQIBRAGEAE"  # As a holiday home has, which is never a hotel.
OTHER = "ChkQu7a6x9L_z4VdGg0vZy8xMW1reXM2OHBfEAI"
NAME = "Test Hyatt Denver"
PICK = PickedHotel(key=identity.property_key(SHORT), name=NAME)


def _hotel(token: str, price: int, name: str = NAME, provider: str = "searchapi") -> dict:
    return {"id": token, "name": name, "price": price, "total_price": price, "rooms": [], "provider": provider}


def _check(*hotels: dict, trip_id: uuid.UUID | None = None, hours_ago: int = 0) -> PriceSnapshot:
    lowest = min(Decimal(hotel["price"]) for hotel in hotels)
    return PriceSnapshot(
        trip_id=trip_id or uuid.uuid4(),
        flight_price=Decimal(2000),
        hotel_price=lowest,
        total_price=2000 + lowest,
        created_at=datetime.now(UTC) - timedelta(hours=hours_ago),
        raw_data={"flights": {"data": []}, "hotels": {"data": list(hotels)}},
    )


def test_a_property_keeps_its_key_when_its_token_changes():
    assert identity.property_key(SHORT) == identity.property_key(LONG) == "h2:1.10539689615334581812"
    assert identity.property_key(OTHER) != identity.property_key(SHORT)


@pytest.mark.parametrize("token", ["H1", "", "abc def", "é", "CgsI", "//8=", "EAI", "CgA", TWO_NUMBERS])
def test_a_token_that_cannot_be_read_is_its_own_key(token):
    assert not identity.readable(token)
    assert identity.property_key(token) == f"h2:{token}"


@pytest.mark.parametrize(
    ("hotels", "stay"),
    [
        ([_hotel(SHORT, 770)], 770),
        ([_hotel(LONG, 770)], 770),
        ([_hotel(SHORT, 770, name="Renamed Denver")], 770),
        ([_hotel(OTHER, 490, name="Other hotel")], None),
        ([_hotel(LONG, 770), _hotel(OTHER, 490)], 770),
        ([_hotel(OTHER, 490)], None),
        ([_hotel(OTHER, 490, name="  test  HYATT denver ")], None),
        ([_hotel("12", 800, provider="skiplagged")], 800),
    ],
    ids=["alone", "longer token", "renamed", "another", "with a namesake", "namesake alone", "other spelling", "old source"],
)
def test_the_pick_is_priced_as_itself_or_not_at_all(hotels, stay):
    """Travel r3's cases (X01, X06), and the two ways the same hotel may look different."""
    expected = (Decimal(2000), None, None) if stay is None else (Decimal(2000), Decimal(stay), Decimal(2000 + stay))
    assert snapshot_prices(_check(*hotels), Exclusions(picked_hotel=PICK)) == expected


def test_a_pick_known_by_name_alone_has_no_price():
    pick = PickedHotel(key="h1:test hyatt denver", name=NAME)
    assert snapshot_prices(_check(_hotel(SHORT, 770)), Exclusions(picked_hotel=pick))[1:] == (None, None)


@pytest.mark.parametrize(
    ("key", "left"),
    [(identity.property_key(OTHER), 770), ("h1:test hyatt denver", None)],
    ids=["one property", "removed by name before"],
)
async def test_a_removed_hotel_leaves_its_namesake(test_session, key, left):
    trip_id = uuid.uuid4()
    test_session.add(TripExcludedOffer(trip_id=trip_id, kind="hotel", offer_key=key, label=NAME))
    await test_session.commit()
    removed = await load_trip_exclusions(test_session, trip_id)
    assert snapshot_prices(_check(_hotel(SHORT, 770), _hotel(OTHER, 490)), removed)[1] == left
    # A source from before knew it by name.
    assert snapshot_prices(_check(_hotel("12", 400, provider="skiplagged")), removed)[1] is None


async def test_the_hotel_of_a_date_comparison_is_not_guessed(test_session):
    """It was never picked from a check, and the one check so far lists only its namesake."""
    trip_id = uuid.uuid4()
    test_session.add(TripHotelPrefs(trip_id=trip_id, picked_hotel_key="h1:test hyatt denver", picked_hotel_name=NAME))
    compared = {"user_id": uuid.uuid4(), "search_key": "k", "status": "done", "created_at": datetime.now(UTC)}
    test_session.add(WeekComparison(**compared, trips={"2027-04-01": str(trip_id)}))
    test_session.add(_check(_hotel(OTHER, 490), trip_id=trip_id))
    await test_session.commit()
    assert await identity.adopt_named_picks(test_session) == 0


def test_two_long_tokens_keep_apart():
    assert identity.property_key("x" * 299 + "a") != identity.property_key("x" * 299 + "b")
    assert len(identity.property_key("x" * 5000)) < 300


@pytest.mark.parametrize(
    ("checks", "key"),
    [
        ([[_hotel(SHORT, 770)], [_hotel(LONG, 760), _hotel(OTHER, 400, name="Else")]], identity.property_key(SHORT)),
        ([[_hotel(SHORT, 770)], [_hotel(OTHER, 490)]], "h1:test hyatt denver"),
        ([[_hotel("12", 700, provider="skiplagged")]], "h1:test hyatt denver"),
        ([], "h1:test hyatt denver"),
    ],
    ids=["one property", "two of the name", "only an old source", "no check"],
)
async def test_a_pick_saved_by_name_gets_its_property_when_only_one_is_meant(test_session, checks, key):
    trip_id = uuid.uuid4()
    test_session.add(
        TripHotelPrefs(trip_id=trip_id, picked_hotel_key="h1:test hyatt denver", picked_hotel_name=NAME)
    )
    test_session.add_all(_check(*hotels, trip_id=trip_id, hours_ago=n) for n, hotels in enumerate(checks))
    await test_session.commit()
    assert await identity.adopt_named_picks(test_session) == (key.startswith("h2:"))
    test_session.expire_all()
    assert (await test_session.scalars(select(TripHotelPrefs.picked_hotel_key))).one() == key
    assert await identity.adopt_named_picks(test_session) == 0


@pytest.mark.parametrize(
    ("key", "token"),
    [
        ("h2:1.17297527124201436190", "CgsInujXld-oyobwARAB"),
        (identity.property_key("CgoI-qzGouz9wdVREAE"), "CgoI-qzGouz9wdVREAE"),
        ("h2:not a token we know", "not a token we know"),
        (identity.property_key("x" * 201), None),
        ("h2:2.55", None),
        ("h2:", None),
        ("h1:park", None),
    ],
)
def test_a_token_is_written_again_from_the_key(key, token):
    assert identity.property_token(key) == token
