"""A round trip's flights as two one-way tickets."""

import uuid
from decimal import Decimal
from types import SimpleNamespace

import pytest
from app.schemas.trip import TripTicketOut
from app.services.two_tickets import one_ticket_insights, one_way_list, two_ticket_fare

TICKET, OUT, RET = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()


def _row(key, price, departs, arrives, carrier="BA"):
    return {
        "key": key,
        "label": key.split(":")[1],
        "price": price,
        "carriers": [carrier],
        "departure_time": departs,
        "arrival_time": arrives,
    }


BA284 = _row("2027-06-10:BA284", "563", "2027-06-10T16:35:00-07:00", "2027-06-11T11:05:00+01:00")
VS20 = _row("2027-06-10:VS20", "677", "2027-06-10T15:40:00-07:00", "2027-06-11T10:00:00+01:00", "VS")
BA285 = _row("2027-06-20:BA285", "599", "2027-06-20T10:45:00+01:00", "2027-06-20T13:50:00-07:00")
SAVED = {str(TICKET): {"search": "s", "provider": "skiplagged", "outbound": [BA284, VS20], "return": [BA285]}}


def _fare(price="1353", status="ok", out=None, ret=None, saved=SAVED, kind="round_trip", search="s", removed=()):
    legs = [SimpleNamespace(id=OUT, picked_key=out), SimpleNamespace(id=RET, picked_key=ret)]
    ticket = TripTicketOut(id=TICKET, position=0, kind=kind, price=price, status=status)
    return two_ticket_fare(saved, legs, ticket, search, frozenset(removed))


def test_the_cheapest_two_tickets_name_both_flights_and_the_savings():
    two = _fare()
    assert (two.total, two.savings) == (Decimal("1162"), Decimal("191"))
    assert [(f.leg_id, f.label, f.price) for f in two.flights] == [
        (OUT, "BA284", Decimal("563")),
        (RET, "BA285", Decimal("599")),
    ]


def test_a_pick_is_priced_as_itself():
    assert _fare(out=VS20["key"]).total == Decimal("1276")
    assert _fare(out="2027-06-10:ZZ1") is None


def test_removed_flights_and_pairs_are_not_offered_unless_picked():
    pair = f"f1:{BA284['key']}|{BA285['key']}"
    for removed in (pair, f"f1:{BA284['key']}|rt", f"f1:{BA284['key']}"):
        assert _fare(removed=[removed]).flights[0].label == "VS20"
    assert _fare(removed=[f"f1:{BA285['key']}"]) is None
    assert _fare(removed=[pair], out=BA284["key"], ret=BA285["key"]).total == Decimal("1162")


def test_only_shown_when_cheaper_or_when_one_ticket_has_no_fare():
    assert _fare(price="1162") is None and _fare(price="1162.40") is None
    assert _fare(price=None, status="failed") is None and _fare(price=None, status="pricing") is None
    unsold = _fare(price=None, status="pick_not_found", out=VS20["key"], ret=BA285["key"])
    assert unsold.total == Decimal("1276") and unsold.savings is None


@pytest.mark.parametrize("change", [{"saved": None}, {"saved": {}}, {"kind": "multi_city"}, {"search": "other"}])
def test_nothing_for_another_ticket_or_search(change):
    assert _fare(**change) is None


def test_the_return_leaves_after_the_outbound_lands():
    early = _row("2027-06-11:BA287", "300", "2027-06-11T09:00:00+01:00", "2027-06-11T12:00:00-07:00")
    saved = {str(TICKET): {**SAVED[str(TICKET)], "return": [early]}}
    assert _fare(saved=saved) is None


def test_one_way_list_keeps_each_flight_once_cheapest_first():
    options = [
        {**VS20, "segments": []},
        {**BA284, "price": "700", "segments": []},
        {**BA284, "segments": []},
    ]
    listed = one_way_list(options)
    assert [(o["key"], o["price"]) for o in listed] == [(BA284["key"], "563"), (VS20["key"], "677")]
    assert "segments" not in listed[0]


def test_googles_low_counts_only_when_one_ticket_reaches_it():
    low = {"price_level": "low", "price_level_code": 1, "typical_low": 1200}
    assert one_ticket_insights(low, Decimal("1200")) is low
    for cheapest in (Decimal("1353"), None):
        assert one_ticket_insights(low, cheapest) == {"price_level": None, "price_level_code": None, "typical_low": 1200}
    high = {"price_level": "high"}
    assert one_ticket_insights(high, None) is high and one_ticket_insights(None, None) is None
