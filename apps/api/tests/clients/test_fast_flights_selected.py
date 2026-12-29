"""Google's return list for a selected outbound (field 4 of the outbound leg)."""

from base64 import b64decode
from datetime import datetime

import pytest
from app.clients.fast_flights import (
    FastFlightsClient,
    FastFlightsTransientError,
    SelectedFlight,
    selected_from_segments,
    selected_outbound_tfs,
)
from app.clients.fast_flights_parser import ParsedSegment
from fast_flights.pb.flights_pb2 import Info

from tests.clients.ff_fixtures import itin_array, page_html, seg_array

VERIFYING_HTML = "<html><body><p>Verifying...</p></body></html>"


def _query():
    return FastFlightsClient()._build_query("SMF", "NRT", "2027-05-04", "2027-05-18", 1, None, None)


SELECTED = [
    SelectedFlight("SMF", "SEA", "2027-05-04", "AS", "3030"),
    SelectedFlight("SEA", "NRT", "2027-05-04", "JL", "65"),
]


def test_tfs_appends_one_field_4_entry_per_flight():
    query = _query()
    raw = b64decode(selected_outbound_tfs(query, SELECTED))
    info = Info.FromString(raw)
    assert len(info.data) == 2 and info.trip == query.trip
    assert raw.count(b"\x2a\x02AS") == 1 and raw.count(b"\x2a\x02JL") == 1
    rest = Info(
        seat=query.seat, trip=query.trip, passengers=query.passengers, hide_separate_and_self_transfer=True
    )
    assert raw.endswith(rest.SerializeToString())


def test_a_round_trip_and_its_returns_leave_out_separate_tickets():
    query = _query()
    assert query.pb().hide_separate_and_self_transfer
    assert Info.FromString(b64decode(selected_outbound_tfs(query, SELECTED))).hide_separate_and_self_transfer
    client = FastFlightsClient()
    one_way = client._build_query("SMF", "NRT", "2027-05-04", None, 1, None, None)
    insights = client._build_query("SMF", "NRT", "2027-05-04", "2027-05-18", 1, None, None, one_ticket=False)
    assert not one_way.pb().hide_separate_and_self_transfer
    assert not insights.pb().hide_separate_and_self_transfer


def test_second_leg_bytes_are_untouched():
    query = _query()
    raw = b64decode(selected_outbound_tfs(query, SELECTED))
    assert query.flight_data[1].SerializeToString() in raw
    assert query.flight_data[0].SerializeToString() in raw


def test_selected_flight_bytes_are_in_field_order():
    raw = b64decode(selected_outbound_tfs(_query(), SELECTED[:1]))
    entry = b"\x0a\x03SMF\x12\x0a2027-05-04\x1a\x03SEA\x2a\x02AS\x32\x043030"
    assert b"\x22" + bytes([len(entry)]) + entry in raw


def test_selected_from_segments_uses_each_segments_own_local_date():
    segments = [
        ParsedSegment(
            from_code="SFO", to_code="SEA", departure=datetime(2027, 5, 4, 22, 5), carrier="AS", flight_number="1"
        ),
        ParsedSegment(
            from_code="SEA", to_code="NRT", departure=datetime(2027, 5, 5, 0, 40), carrier="JL", flight_number="67"
        ),
    ]
    assert selected_from_segments(segments) == [
        SelectedFlight("SFO", "SEA", "2027-05-04", "AS", "1"),
        SelectedFlight("SEA", "NRT", "2027-05-05", "JL", "67"),
    ]


def test_selected_from_segments_is_empty_when_a_segment_lacks_identity():
    segments = [ParsedSegment(from_code="SFO", to_code="SEA", departure=datetime(2027, 5, 4, 8), carrier="AS")]
    assert selected_from_segments(segments) == []
    assert selected_from_segments([]) == []


@pytest.fixture
def no_budget(monkeypatch):
    async def ok():
        return None

    monkeypatch.setattr(FastFlightsClient, "_enforce_global_budget", staticmethod(ok))
    monkeypatch.setattr("app.clients.fast_flights.BASE_BACKOFF_SECONDS", 0.0)


@pytest.mark.asyncio
async def test_return_page_raises_transient_on_a_verifying_page(monkeypatch, no_budget):
    calls = []

    def fake(query, *, proxy, tfs=None):
        calls.append(tfs)
        return VERIFYING_HTML

    monkeypatch.setattr("app.clients.fast_flights._fetch_page_html", fake)
    with pytest.raises(FastFlightsTransientError):
        await FastFlightsClient().fetch_return_page("SMF", "NRT", "2027-05-04", "2027-05-18", SELECTED)
    assert len(calls) == 2
    assert all(tfs == selected_outbound_tfs(_query(), SELECTED) for tfs in calls)


@pytest.mark.asyncio
async def test_outbound_page_sends_the_plain_round_trip_query(monkeypatch, no_budget):
    calls = []
    html = page_html([itin_array(1446, [seg_array("SFO", "NRT", carrier="UA", number="837")])])

    def fake(query, *, proxy, tfs=None):
        calls.append(tfs)
        return html

    monkeypatch.setattr("app.clients.fast_flights._fetch_page_html", fake)
    page = await FastFlightsClient().fetch_outbound_page("SFO", "NRT", "2027-05-04", "2027-05-18")
    assert calls == [None]
    assert len(page.itineraries) == 1
