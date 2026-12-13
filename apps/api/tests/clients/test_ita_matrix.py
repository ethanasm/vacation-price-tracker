"""Tests for the ITA Matrix client (multi-city fares)."""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from app.clients.ita_matrix import (
    ItaMatrixClient,
    MatrixError,
    MatrixSlice,
    build_search_body,
    parse_solutions,
    route_code,
)
from app.core.config import settings
from app.core.errors import DailyLimitReached, GlobalBudgetExceeded

FIXTURE = Path(__file__).parent / "fixtures" / "matrix_open_return.json"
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
