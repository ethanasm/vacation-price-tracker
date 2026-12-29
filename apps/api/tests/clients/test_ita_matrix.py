"""Tests for the ITA Matrix client (multi-city fares)."""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from app.clients.ita_matrix import (
    MATRIX_DETAILS_MAX,
    ItaMatrixClient,
    MatrixError,
    MatrixRef,
    MatrixSlice,
    build_details_body,
    build_search_body,
    parse_booking_details,
    parse_solutions,
    route_code,
    split_batch,
)
from app.core.config import settings
from app.core.errors import DailyLimitReached, GlobalBudgetExceeded

FIXTURE = Path(__file__).parent / "fixtures" / "matrix_open_return.json"
# One SFO-BER search and, from the same session, one batch asking the booking
# details of all eight of its solutions (recorded 2026-12-12).
BER_SEARCH = Path(__file__).parent / "fixtures" / "matrix_sfo_ber_search.json"
BER_DETAILS = Path(__file__).parent / "fixtures" / "matrix_sfo_ber_details.txt"
BER_SLICES = [MatrixSlice("SFO", "BER", "2027-08-20")]
KEY = "AIza" + "B" * 35
OTHER_KEY = "AIza" + "C" * 35
HOME = '<html><script src="//www.gstatic.com/alkali/abc123.js"></script></html>'
SLICES = [MatrixSlice("SFO", "NRT", "2027-05-04", "UA837"), MatrixSlice("KIX", "SFO", "2027-05-18")]


def _bundle(key: str) -> str:
    return f'x.other="AIza{"D" * 35}";x.matrix="{key}";'


def _envelope(payload: dict) -> str:
    return (
        "--batch_abc\r\nContent-Type: application/http\r\n\r\nHTTP/1.1 200 OK\r\n"
        "Content-Type: application/json\r\n\r\n" + json.dumps(payload) + "\r\n--batch_abc--\r\n"
    )


class FakeRedis:
    def __init__(self, value: str | None = None) -> None:
        self.store: dict[str, str] = {}
        if value is not None:
            self.store["matrix:api_key"] = value
        self.set_calls: list[tuple[str, str, int | None]] = []

    async def get(self, key: str) -> str | None:
        return self.store.get(key)

    async def set(self, key: str, value: str, ex: int | None = None) -> None:
        self.store[key] = value
        self.set_calls.append((key, value, ex))

    async def delete(self, key: str) -> None:
        self.store.pop(key, None)


def _budget(ok: bool = True) -> AsyncMock:
    return AsyncMock(return_value=(ok, 1))


def test_parse_solutions_from_the_recorded_search():
    sols = parse_solutions(json.loads(FIXTURE.read_text()))
    assert len(sols) == 6 and sols[0].total == Decimal("1476.59")
    assert sols[0].legs[0].key == "2027-05-04:UA837" and sols[0].legs[1].key == "2027-05-18:UA34"
    assert sols[1].legs[1].flights == ("UA802", "UA1945") and sols[1].legs[1].stop_airports == ("LAX",)
    assert sols[1].total == Decimal("1486.69")


def test_parsed_leg_carries_times_carriers_and_duration():
    leg = parse_solutions(json.loads(FIXTURE.read_text()))[1].legs[1]
    assert (leg.origin, leg.destination) == ("KIX", "SFO")
    assert leg.departure.isoformat() == "2027-05-18T20:50:00+09:00"
    assert leg.arrival.isoformat() == "2027-05-18T19:02:00-07:00"
    assert leg.carriers == ("UA",) and leg.duration_minutes == 852
    assert route_code(leg.key) == "UA802 UA1945"


def test_route_code():
    assert route_code("2027-05-04:UA837") == "UA837"
    assert route_code("2027-05-18:UA802,UA1945") == "UA802 UA1945"


def test_body_pins_only_picked_legs():
    body = build_search_body(
        [MatrixSlice("SFO", "NRT", "2027-05-04", "UA837"), MatrixSlice("KIX", "SFO", "2027-05-18")],
        adults=2,
        cabin="economy",
    )
    s = body["inputs"]["slices"]
    assert s[0]["routeLanguage"] == "UA837" and "routeLanguage" not in s[1]
    assert body["inputs"]["pax"] == {"adults": 2} and body["inputs"]["cabin"] == "COACH"
    assert s[1]["origins"] == ["KIX"] and s[1]["destinations"] == ["SFO"] and s[1]["date"] == "2027-05-18"
    assert body["inputs"]["page"] == {"current": 1, "size": 100}
    assert body["name"] == "specificDatesSlice" and body["summarizerSet"] == "wholeTrip"
    # Matrix answers 400 to a field it does not know; it stopped knowing this one between 2026-12-16 and 12-17.
    assert "internalUser" not in body["inputs"]


@pytest.mark.parametrize(
    ("cabin", "code"),
    [(None, "COACH"), ("premium_economy", "PREMIUM-COACH"), ("business", "BUSINESS"), ("first", "FIRST")],
)
def test_body_maps_cabins(cabin, code):
    assert build_search_body(SLICES, adults=1, cabin=cabin)["inputs"]["cabin"] == code


def test_parse_rejects_a_non_usd_total():
    payload = json.loads(FIXTURE.read_text())
    payload["solutionList"]["solutions"][0]["displayTotal"] = "EUR1300.00"
    with pytest.raises(MatrixError):
        parse_solutions(payload)


@pytest.mark.parametrize("payload", [{}, {"solutionList": {"solutions": [{"displayTotal": "USD1"}]}}])
def test_parse_rejects_a_malformed_payload(payload):
    with pytest.raises(MatrixError):
        parse_solutions(payload)


async def test_a_refused_search_raises_with_matrix_own_reason():
    """The batch is a 200 around a 400 part: the error must say what Matrix said."""
    reason = "Invalid JSON payload received.\nUnknown name \"internalUser\" at 'inputs': Cannot find field."
    refused = _envelope({"error": {"code": 400, "message": reason, "status": "INVALID_ARGUMENT"}})
    client = ItaMatrixClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, text=refused)), redis=FakeRedis(KEY)
    )
    with (
        patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()),
        pytest.raises(MatrixError) as caught,
    ):
        await client.search(SLICES)
    assert str(caught.value) == (
        "Matrix refused the request (400): Invalid JSON payload received. "
        "Unknown name \"internalUser\" at 'inputs': Cannot find field."
    )


def test_a_long_or_missing_reason_stays_one_short_line():
    with pytest.raises(MatrixError) as caught:
        parse_solutions({"error": {"code": 400, "message": "x" * 5000}})
    assert len(str(caught.value)) < 400
    with pytest.raises(MatrixError, match=r"^Matrix refused the request: no message$"):
        parse_solutions({"error": {"code": None}})


def test_parse_reads_no_solutions_as_an_empty_list():
    assert parse_solutions({"solutionList": {"solutions": []}}) == []
    assert parse_solutions({"solutionList": {}}) == []


class Recorder:
    """An httpx transport that answers home, bundle and search requests."""

    def __init__(self, search_statuses: list[int], bundle_keys: list[str] | None = None) -> None:
        self.search_statuses = list(search_statuses)
        self.bundle_keys = list(bundle_keys or [KEY])
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        host = request.url.host
        if host == "matrix.itasoftware.com":
            return httpx.Response(200, text=HOME)
        if host == "www.gstatic.com":
            key = self.bundle_keys.pop(0) if len(self.bundle_keys) > 1 else self.bundle_keys[0]
            return httpx.Response(200, text=_bundle(key))
        status = self.search_statuses.pop(0)
        if status != 200:
            return httpx.Response(status, text="denied")
        return httpx.Response(200, text=_envelope(json.loads(FIXTURE.read_text())))

    def count(self, host: str) -> int:
        return sum(1 for r in self.requests if r.url.host == host)


SEARCH_HOST = "content-alkalimatrix-pa.googleapis.com"


async def test_search_fetches_and_caches_the_key_then_parses():
    rec = Recorder([200])
    redis = FakeRedis()
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=redis)
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        sols = await client.search(SLICES, adults=1, cabin="economy")
    assert len(sols) == 6
    assert redis.set_calls == [("matrix:api_key", KEY, 86400)]
    search = next(r for r in rec.requests if r.url.host == SEARCH_HOST)
    assert search.method == "POST" and search.url.path == "/batch"
    assert search.headers["content-type"] == "text/plain; charset=UTF-8"
    assert "cookie" not in search.headers and "origin" not in search.headers
    body = search.content.decode()
    assert f"POST /v1/search?key={KEY}&alt=json" in body
    assert "x-alkali-application-key: applications/matrix" in body
    assert '"routeLanguage": "UA837"' in body


async def test_search_uses_a_cached_key_without_fetching_it():
    rec = Recorder([200])
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        await client.search(SLICES)
    assert rec.count("matrix.itasoftware.com") == 0 and rec.count(SEARCH_HOST) == 1


async def test_the_global_backstop_stops_a_search_before_any_request():
    rec = Recorder([200])
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget(False)) as budget:
        with pytest.raises(GlobalBudgetExceeded):
            await client.search(SLICES)
    assert rec.requests == []
    assert budget.await_args.args == ("matrix_calls", 1, settings.global_daily_provider_call_budget)


async def test_each_search_is_charged_to_the_owner_before_any_request():
    rec = Recorder([200])
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    charged: list[str] = []

    async def charge(provider: str) -> None:
        charged.append(provider)
        assert rec.requests == []

    with (
        patch("app.clients.ita_matrix.charge_provider_call", new=charge),
        patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()),
    ):
        await client.search(SLICES)
    assert charged == ["matrix"]


async def test_an_owner_out_of_calls_is_refused_without_a_request(monkeypatch):
    monkeypatch.setattr(settings, "provider_daily_calls_per_user", 0)
    rec = Recorder([200])
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(DailyLimitReached):
            await client.search(SLICES)
    assert rec.requests == []


async def test_a_403_refetches_the_key_once():
    rec = Recorder([403, 403], bundle_keys=[KEY, OTHER_KEY])
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis())
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.search(SLICES)
    assert rec.count("www.gstatic.com") == 2 and rec.count(SEARCH_HOST) == 2


async def test_a_403_then_success_uses_the_fresh_key():
    rec = Recorder([403, 200], bundle_keys=[KEY, OTHER_KEY])
    redis = FakeRedis()
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=redis)
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        sols = await client.search(SLICES)
    assert len(sols) == 6 and redis.store["matrix:api_key"] == OTHER_KEY
    last = [r for r in rec.requests if r.url.host == SEARCH_HOST][-1]
    assert f"key={OTHER_KEY}" in last.content.decode()


@pytest.mark.parametrize(
    "error",
    [
        # Recorded 2026-12-29 with a made-up key: the batch itself is a 200.
        {
            "code": 400,
            "message": "API key not valid. Please pass a valid API key.",
            "status": "INVALID_ARGUMENT",
            "details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID"}],
        },
        {"code": 403, "message": "denied", "status": "PERMISSION_DENIED"},
    ],
)
async def test_a_key_refused_inside_a_200_batch_is_refetched_once(error):
    rec = Recorder([200], [OTHER_KEY])

    def answer(request: httpx.Request) -> httpx.Response:
        if f"key={KEY}&" in request.content.decode():
            return httpx.Response(200, text=_envelope({"error": error}))
        return rec(request)

    redis = FakeRedis(KEY)
    client = ItaMatrixClient(transport=httpx.MockTransport(answer), redis=redis)
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()) as budget:
        assert len(await client.search(SLICES)) == 6
    assert redis.store["matrix:api_key"] == OTHER_KEY and budget.await_count == 2


async def test_timeout_and_malformed_payload_raise_matrix_error():
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    client = ItaMatrixClient(transport=httpx.MockTransport(timeout), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.search(SLICES)

    def garbage(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="--batch\r\nnot json at all\r\n--batch--")

    client = ItaMatrixClient(transport=httpx.MockTransport(garbage), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.search(SLICES)


async def test_a_server_error_raises_matrix_error_without_a_retry():
    rec = Recorder([500])
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.search(SLICES)
    assert rec.count(SEARCH_HOST) == 1


async def test_a_home_page_without_the_bundle_raises_matrix_error():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html></html>")

    client = ItaMatrixClient(transport=httpx.MockTransport(handler), redis=FakeRedis())
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.search(SLICES)


async def test_a_bundle_without_the_matrix_key_raises_matrix_error():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "matrix.itasoftware.com":
            return httpx.Response(200, text=HOME)
        return httpx.Response(200, text='x.other="nope";')

    client = ItaMatrixClient(transport=httpx.MockTransport(handler), redis=FakeRedis())
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.search(SLICES)


async def test_a_redis_failure_falls_back_to_fetching_the_key():
    class BrokenRedis(FakeRedis):
        async def get(self, key: str) -> str | None:
            raise ConnectionError("down")

        async def set(self, key: str, value: str, ex: int | None = None) -> None:
            raise ConnectionError("down")

    rec = Recorder([200])
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=BrokenRedis())
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        assert len(await client.search(SLICES)) == 6


async def test_the_retry_after_a_403_is_charged_as_a_second_search():
    rec = Recorder([403, 200], bundle_keys=[KEY, OTHER_KEY])
    charged: list[str] = []

    async def charge(provider: str) -> None:
        charged.append(provider)

    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis())
    with (
        patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()),
        patch("app.clients.ita_matrix.charge_provider_call", new=charge),
    ):
        await client.search(SLICES)
    assert charged == ["matrix", "matrix"] and rec.count(SEARCH_HOST) == 2


# ---------------------------------------------------------------------------
# Booking details: each flight's airports and times
# ---------------------------------------------------------------------------


def _ber_solutions():
    return parse_solutions(json.loads(BER_SEARCH.read_text()))


def test_parsed_solutions_keep_where_their_details_are():
    sols = _ber_solutions()
    assert len(sols) == 8
    assert sols[0].ref == MatrixRef("08Res2y3eZBRPvGBAEe2s06", "ehA0lgTZM0KLnaSIerbiPz9YC", "UHfTiixkkjSQeY6J1Nmab2001")
    assert all(s.ref is not None for s in sols)
    # The search itself lists only the slice's two ends.
    assert sols[0].legs[0].flights == ("LH459", "LH1952") and sols[0].legs[0].segments == ()


def test_solutions_without_a_session_have_no_ref():
    payload = json.loads(BER_SEARCH.read_text())
    del payload["session"]
    assert all(s.ref is None for s in parse_solutions(payload))


def test_the_recorded_details_batch_lists_every_flight_with_its_own_times():
    parts = split_batch(BER_DETAILS.read_text())
    assert len(parts) == 8
    solution_id, slices = parse_booking_details(parts[0])
    assert solution_id.endswith("001") and len(slices) == 1
    first, second = slices[0]
    assert (first.flight, first.origin, first.destination) == ("LH459", "SFO", "MUC")
    assert first.departure.isoformat() == "2027-08-20T20:40:00-07:00"
    assert first.arrival.isoformat() == "2027-08-21T16:45:00+02:00"
    assert first.duration_minutes == 665
    assert (second.flight, second.origin, second.destination) == ("LH1952", "MUC", "BER")
    assert (second.departure.isoformat(), second.arrival.isoformat()) == (
        "2027-08-21T18:00:00+02:00",
        "2027-08-21T19:05:00+02:00",
    )


def test_details_ids_match_the_search_solutions():
    ids = {parse_booking_details(p)[0] for p in split_batch(BER_DETAILS.read_text())}
    assert ids == {s.ref.solution_id for s in _ber_solutions()}


@pytest.mark.parametrize(
    "payload",
    [{}, {"bookingDetails": {}}, {"bookingDetails": {"id": "x", "itinerary": {"slices": [{"segments": [{}]}]}}}],
)
def test_malformed_booking_details_raise(payload):
    with pytest.raises(MatrixError):
        parse_booking_details(payload)


def test_split_batch_reads_a_plain_body_and_skips_an_unreadable_part(caplog):
    assert split_batch('{"a": 1}') == [{"a": 1}]
    assert split_batch('--b\r\n\r\n{not json}\r\n--b\r\n\r\n{"a": 2}\r\n--b--') == [{"a": 2}]
    assert any(getattr(rec, "event", None) == "matrix.batch.part_unreadable" for rec in caplog.records)


def test_details_body_is_the_search_plus_the_solution():
    search = build_search_body(BER_SLICES, adults=2, cabin="business")
    body = build_details_body(search, MatrixRef("SET", "SESSION", "ID1"))
    assert body["summarizers"] == ["bookingDetails"] and body["summarizerSet"] == "viewDetails"
    assert (body["solutionSet"], body["session"], body["inputs"]["solution"]) == ("SET", "SESSION", "SET/ID1")
    assert body["inputs"]["slices"] == search["inputs"]["slices"] and body["inputs"]["pax"] == {"adults": 2}
    assert "solution" not in search["inputs"]


class DetailsRecorder:
    """An httpx transport answering the batch endpoint with one fixed response."""

    def __init__(self, status: int = 200, text: str | None = None) -> None:
        self.status = status
        self.text = BER_DETAILS.read_text() if text is None else text
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.host == "matrix.itasoftware.com":
            return httpx.Response(200, text=HOME)
        if request.url.host == "www.gstatic.com":
            return httpx.Response(200, text=_bundle(KEY))
        return httpx.Response(self.status, text=self.text)


async def test_segment_details_asks_for_every_solution_in_one_charged_batch():
    rec = DetailsRecorder()
    charged: list[str] = []

    async def charge(provider: str) -> None:
        charged.append(provider)

    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    sols = _ber_solutions()
    with (
        patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()),
        patch("app.clients.ita_matrix.charge_provider_call", new=charge),
    ):
        details = await client.segment_details(BER_SLICES, sols, adults=1, cabin="economy")
    assert charged == ["matrix"] and len(rec.requests) == 1
    body = rec.requests[0].content.decode()
    assert body.count(f"POST /v1/summarize?key={KEY}&alt=json") == 8
    assert f'"solution": "{sols[3].ref.solution_set}/{sols[3].ref.solution_id}"' in body
    assert f'"session": "{sols[0].ref.session}"' in body
    assert set(details) == {s.ref.solution_id for s in sols}
    lhr = details[sols[3].ref.solution_id][0]
    assert [(seg.flight, seg.origin, seg.destination) for seg in lhr] == [
        ("AA6995", "SFO", "LHR"),
        ("AA6888", "LHR", "BER"),
    ]


async def test_segment_details_without_refs_sends_and_charges_nothing():
    rec = DetailsRecorder()
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    plain = parse_solutions(json.loads(FIXTURE.read_text()) | {"session": None})
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()) as budget:
        assert await client.segment_details(SLICES, plain) == {}
    assert rec.requests == [] and budget.await_count == 0


async def test_segment_details_asks_for_at_most_the_cap():
    rec = DetailsRecorder()
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    many = _ber_solutions() * 6
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        await client.segment_details(BER_SLICES, many)
    assert rec.requests[0].content.decode().count("POST /v1/summarize") == MATRIX_DETAILS_MAX


async def test_details_matrix_refused_entirely_raise_with_its_reason():
    text = _envelope({"error": {"code": 400, "message": "Unknown name", "details": "none"}})
    client = ItaMatrixClient(transport=httpx.MockTransport(DetailsRecorder(text=text)), redis=FakeRedis(KEY))
    with (
        patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()),
        pytest.raises(MatrixError, match=r"\(400\): Unknown name"),
    ):
        await client.segment_details(BER_SLICES, _ber_solutions())


async def test_a_part_matrix_refused_is_left_out(caplog):
    good = split_batch(BER_DETAILS.read_text())[0]
    text = (
        "--batch_x\r\nContent-Type: application/http\r\n\r\nHTTP/1.1 200 OK\r\n\r\n"
        + json.dumps({"error": {"message": "x.solution is required", "type": "input"}})
        + "\r\n--batch_x\r\nContent-Type: application/http\r\n\r\nHTTP/1.1 200 OK\r\n\r\n"
        + json.dumps({"bookingDetails": {"id": "broken"}})
        + "\r\n--batch_x\r\nContent-Type: application/http\r\n\r\nHTTP/1.1 200 OK\r\n\r\n"
        + json.dumps(good)
        + "\r\n--batch_x--\r\n"
    )
    rec = DetailsRecorder(text=text)
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        details = await client.segment_details(BER_SLICES, _ber_solutions()[:3])
    assert list(details) == [good["bookingDetails"]["id"]]
    [refused] = [r for r in caplog.records if getattr(r, "event", None) == "matrix.details.refused"]
    assert refused.refused_count == 1 and "x.solution is required" in refused.reason


async def test_segment_details_fetches_a_key_when_none_is_cached():
    rec = DetailsRecorder()
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis())
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        assert len(await client.segment_details(BER_SLICES, _ber_solutions())) == 8
    assert [r.url.host for r in rec.requests] == ["matrix.itasoftware.com", "www.gstatic.com", SEARCH_HOST]


async def test_a_refused_key_for_details_is_a_matrix_error_without_a_refetch():
    rec = DetailsRecorder(status=403)
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.segment_details(BER_SLICES, _ber_solutions())
    assert len(rec.requests) == 1


async def test_details_over_budget_send_nothing():
    rec = DetailsRecorder()
    client = ItaMatrixClient(transport=httpx.MockTransport(rec), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget(False)):
        with pytest.raises(GlobalBudgetExceeded):
            await client.segment_details(BER_SLICES, _ber_solutions())
    assert rec.requests == []


async def test_a_details_timeout_or_server_error_is_a_matrix_error():
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    client = ItaMatrixClient(transport=httpx.MockTransport(timeout), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.segment_details(BER_SLICES, _ber_solutions())
    client = ItaMatrixClient(transport=httpx.MockTransport(DetailsRecorder(status=500)), redis=FakeRedis(KEY))
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.segment_details(BER_SLICES, _ber_solutions())


async def test_an_empty_batch_response_is_a_matrix_error():
    client = ItaMatrixClient(
        transport=httpx.MockTransport(DetailsRecorder(text="--b\r\nnothing\r\n--b--")), redis=FakeRedis(KEY)
    )
    with patch("app.clients.ita_matrix.incr_and_check_global_budget", new=_budget()):
        with pytest.raises(MatrixError):
            await client.segment_details(BER_SLICES, _ber_solutions())
