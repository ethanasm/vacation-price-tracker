"""Which seller's fare prices a ticket, on real seller lists."""

import json
from decimal import Decimal
from pathlib import Path

import pytest
from app.clients.searchapi import Segment, SellerFare, SellerList, parse_sellers
from app.services.fare_rules import FareRule, choose_fare

FIXTURES = Path(__file__).parents[1] / "fixtures" / "searchapi"
BASIC, AGENCIES, ALL = FareRule(True), FareRule(False, True), FareRule(True, True)


def sellers(name: str) -> SellerList:
    return parse_sellers(json.loads((FIXTURES / f"{name}.json").read_text()))


@pytest.mark.parametrize(
    ("rule", "price", "seller", "name", "seat"),
    [
        (FareRule(), 12313, "United", "Business", "free"),
        (BASIC, 11513, "United", "Base Business", "fee"),
        (ALL, 10758, "business-class.com", None, "unknown"),
    ],
)
def test_a_business_trip_defaults_to_the_airline_fare_with_a_seat(rule, price, seller, name, seat):
    choice = choose_fare(sellers("muc-vie-business-book"), rule, cabin="business", listed=Decimal(10758))
    assert choice.price == price and choice.fare is not None
    assert (choice.fare["seller"], choice.fare["name"], choice.fare["seat"]) == (seller, name, seat)
    assert choice.fare["basic"] is (seat == "fee")
    # A cheaper fare the settings leave out is told, so the price can be squared with Google's.
    assert choice.left_out_price == (None if rule == ALL else 10758)
    assert (choice.left_out and choice.left_out["seller"]) == (None if rule == ALL else "business-class.com")


@pytest.mark.parametrize(
    ("listing", "default", "with_basic"),
    [("rt0-o2-book", 1575, 1335), ("rt1-o0-book", 936, 696)],
)
def test_basic_economy_counts_only_when_the_trip_allows_it(listing, default, with_basic):
    assert choose_fare(sellers(listing), FareRule()).price == default
    assert choose_fare(sellers(listing), BASIC).price == with_basic


def test_a_seller_that_says_nothing_about_seats_is_used_and_marked_unknown():
    choice = choose_fare(sellers("mc2-CX-book"), FareRule())
    assert choice.price == 1057 and choice.fare is not None
    assert (choice.fare["seller"], choice.fare["seat"], choice.fare["basic"]) == ("Cathay Pacific", "unknown", False)


def test_flights_only_agencies_sell_have_no_fare_until_agencies_are_allowed():
    choice = choose_fare(sellers("mc3-book"), FareRule())
    assert choice.price is None and choice.fare is None
    assert choice.left_out_price == 1490 and choice.left_out is not None and not choice.left_out["sold_by_airline"]
    assert choose_fare(sellers("mc3-book"), AGENCIES).price == 1490


def _list(*fares: SellerFare) -> SellerList:
    return SellerList((Segment("UA", "UA1", "United", "SFO", "MUC", None, None, None, ("Lufthansa",)),), fares)


def _fare(price: int, name: str | None = None, *perks: str, seller: str = "United", split: bool = False) -> SellerFare:
    return SellerFare(seller, Decimal(price), name, perks, split)


def test_split_bookings_never_count():
    choice = choose_fare(_list(_fare(100, split=True)), ALL)
    assert choice.price is None and choice.left_out is None


def test_a_codeshare_partner_and_an_airline_named_on_the_page_count_as_airlines():
    listing = _list(_fare(100, seller="Lufthansa"), _fare(90, seller="SWISS"))
    assert choose_fare(listing, FareRule()).price == 100
    assert choose_fare(listing, FareRule(), airline_names={"Swiss"}).price == 90


def test_a_lower_cabin_never_prices_a_higher_one():
    listing = _list(_fare(700, "Premium Economy"), _fare(500, "Saver"), _fare(1195, "Flex"), _fare(2000, "First"))
    assert choose_fare(listing, FareRule(), cabin="business", listed=Decimal(1200)).price == 1195
    assert choose_fare(listing, FareRule(), cabin="economy", listed=Decimal(1200)).price == 500


def test_a_known_seat_beats_a_cheaper_unknown_one_and_details_are_kept():
    listing = _list(
        _fare(100), _fare(120, "Economy", "Free seat selection", "Free change, possible fare difference", "No refunds")
    )
    fare = choose_fare(listing, FareRule()).fare
    assert fare is not None and fare["changes"] == "Free change, possible fare difference"
    assert fare["refunds"] == "No refunds"
    assert choose_fare(listing, BASIC).price == 100
    assert choose_fare(_list(), FareRule()).price is None
