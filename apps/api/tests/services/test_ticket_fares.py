"""Fares by picks key: what each source's list adds, and nothing it did not list."""

from datetime import datetime
from decimal import Decimal

from app.clients.fast_flights import SelectedFlight, selected_from_option
from app.clients.ita_matrix import MatrixLeg, MatrixSolution
from app.services import ticket_fares as tf
from app.services.ticket_pricing import TicketPrice


def _option(key: str, price: str) -> dict:
    return {"key": key, "price": price}


def _solution(total: str, *flights: str) -> MatrixSolution:
    legs = tuple(
        MatrixLeg("AAA", "BBB", datetime(2027, 5, day, 9), datetime(2027, 5, day, 12), (f,), (), (f[:2],), 180)
        for day, f in enumerate(flights, start=1)
    )
    return MatrixSolution(Decimal(total), legs)


A, B, C = "2027-05-01:UA1", "2027-05-02:UA2", "2027-05-03:UA3"


def test_merge_keeps_the_lowest_fare():
    assert tf.merge_fares({"a": "100", "b": "9"}, {"a": "99.50", "b": "10"}) == {"a": "99.50", "b": "9"}


def test_return_fares_price_the_pair_and_the_open_return():
    fares = tf.return_fares("O", [_option("R1", "500"), _option("R2", "450")], {})
    assert fares == {"O|R1": "500", "O|R2": "450", "O|-": "450"}
    # A removed return never sets the open price, but its own fare is a fact.
    removed = tf.removed_returns(["f1:O|R2", "f1:X|rt", "f1:Y", "h1:z"])
    assert removed == {"O": {"R2"}}
    assert tf.return_fares("O", [_option("R1", "500"), _option("R2", "450")], removed)["O|-"] == "500"


def test_outbound_fares_leave_out_an_outbound_with_a_removed_return():
    options = [_option("O", "450"), _option("P", "470")]
    assert tf.outbound_fares(options, {"O": {"R2"}}) == {"P|-": "470"}


def test_one_open_search_prices_every_pair_of_two_flights():
    solutions = [_solution("900", "UA1", "UA2"), _solution("950", "UA1", "UA2"), _solution("800", "UA9", "UA2")]
    fares = tf.solution_fares(solutions, [None, None])
    assert fares[f"{A}|{B}"] == "900" and fares[f"{A}|-"] == "900"
    assert fares[f"-|{B}"] == "800" and fares[""] == "800"


def test_three_flights_keep_combinations_only_with_at_most_one_open():
    solutions = [_solution("900", "UA1", "UA2", "UA3"), _solution("950", "UA1", "UA2", "UA8")]
    assert tf.solution_fares(solutions, [None, None, None]) == {"": "900"}
    assert tf.solution_fares(solutions, [A, None, None]) == {f"{A}|-|-": "900"}
    assert tf.solution_fares(solutions, [A, B, None]) == {
        f"{A}|{B}|-": "900",
        f"{A}|{B}|{C}": "900",
        f"{A}|{B}|2027-05-03:UA8": "950",
    }
    # A solution that does not fly the pinned leg is not an answer.
    assert tf.solution_fares(solutions, ["2027-05-01:LH1", B, None]) == {}


def test_the_checks_own_price_wins():
    price = TicketPrice(Decimal("510"), "picked", "O|R", Decimal("450"), "fast_flights", "ok")
    # Not its cheapest price: that may be a removed return's, or another airline's.
    assert tf.with_ticket_price({"O|R": "500"}, price) == {"O|R": "510"}


def test_a_row_only_takes_fares_of_its_own_search():
    one, two = tf.search_digest(1, {}), tf.search_digest(2, {"cabin": "economy"})
    assert one != two and one == tf.search_digest(1, {"cabin": "economy", "stops_mode": "any", "airlines": []})
    assert tf.add_fares({"search": one, "a": "5"}, {"a": "4"}, one) == {"search": one, "a": "4"}
    assert tf.add_fares({"search": one, "a": "5"}, {"a": "4"}, two) is None
    assert tf.add_fares({}, {"a": "4"}, two) == {"search": two, "a": "4"}


def test_selected_from_a_saved_option():
    segment = {
        "carrier_code": "UA",
        "flight_number": "UA837",
        "departure_airport": "SFO",
        "arrival_airport": "NRT",
        "departure_time": "2027-05-04T11:00:00",
    }
    assert selected_from_option([segment]) == [SelectedFlight("SFO", "NRT", "2027-05-04", "UA", "837")]
    assert selected_from_option([{**segment, "departure_time": None}]) == []
    assert selected_from_option([{**segment, "flight_number": "NH7"}]) == []
    assert selected_from_option([{**segment, "flight_number": "UA"}]) == []
