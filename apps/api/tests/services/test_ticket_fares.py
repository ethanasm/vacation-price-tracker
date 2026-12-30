"""Fares by picks key."""

from decimal import Decimal

from app.services import ticket_fares as tf
from app.services.ticket_pricing import TicketPrice


def test_merge_keeps_the_lowest_fare():
    assert tf.merge_fares({"a": "100", "b": "9"}, {"a": "99.50", "b": "10"}) == {"a": "99.50", "b": "9"}


def test_the_checks_own_price_wins():
    price = TicketPrice(Decimal("510"), "picked", "O|R", Decimal("450"), "searchapi", "ok")
    # Not its cheapest price: that may be a removed return's, or another airline's.
    assert tf.with_ticket_price({"O|R": "500"}, price) == {"O|R": "510"}


def test_a_row_only_takes_fares_of_its_own_search():
    one, two = tf.search_digest(1, {}), tf.search_digest(2, {"cabin": "economy"})
    assert one != two and one == tf.search_digest(1, {"cabin": "economy", "stops_mode": "any", "airlines": []})
    assert tf.add_fares({"search": one, "a": "5"}, {"a": "4"}, one) == {"search": one, "a": "4"}
    assert tf.add_fares({"search": one, "a": "5"}, {"a": "4"}, two) is None
    assert tf.add_fares({}, {"a": "4"}, two) == {"search": two, "a": "4"}
