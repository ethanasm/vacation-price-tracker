"""The ``http.request`` line behind the traffic charts."""

from __future__ import annotations

import uuid
from unittest.mock import AsyncMock

import pytest
from app.core.constants import CookieNames
from app.core.security import create_access_token
from app.middleware import rate_limit
from app.middleware.request_log import RequestLogMiddleware
from fastapi import FastAPI
from fastapi.testclient import TestClient


@pytest.fixture(autouse=True)
def _info_logs(caplog):
    caplog.set_level("INFO")


def _requests(caplog):
    return [record for record in caplog.records if getattr(record, "event", None) == "http.request"]


def test_logs_the_template_status_duration_and_user(client, caplog):
    user_id = str(uuid.uuid4())
    client.cookies.set(CookieNames.ACCESS_TOKEN, create_access_token({"sub": user_id}))
    trip_id = uuid.uuid4()

    response = client.get(f"/v1/trips/{trip_id}?secret=1")

    [line] = _requests(caplog)
    assert (line.method, line.route, line.status) == ("GET", "/v1/trips/{trip_id}", response.status_code)
    assert isinstance(line.duration_ms, int)
    assert line.user_id == user_id
    assert str(trip_id) not in line.getMessage()


def test_a_request_refused_before_routing_still_names_its_route(client, caplog, monkeypatch):
    """The per-minute limiter answers in a middleware, so the router never ran."""
    monkeypatch.setattr(rate_limit, "_check_rate_limit", AsyncMock(return_value=(False, 0, 30)))
    assert client.get(f"/v1/trips/{uuid.uuid4()}").status_code == 429
    [line] = _requests(caplog)
    assert (line.route, line.status) == ("/v1/trips/{trip_id}", 429)
    assert not hasattr(line, "user_id")


def test_a_path_no_route_matches_is_not_logged_raw(client, caplog):
    client.get("/wp-login.php")
    [line] = _requests(caplog)
    assert (line.route, line.status) == ("unmatched", 404)


def test_probes_and_preflights_are_skipped(client, caplog):
    client.get("/health")
    client.get("/v1/ready")
    client.options("/v1/trips", headers={"Origin": "https://x.test", "Access-Control-Request-Method": "GET"})
    assert _requests(caplog) == []


def test_an_unhandled_exception_is_a_500_and_a_wrong_method_keeps_its_route(caplog):
    app = FastAPI()
    app.add_middleware(RequestLogMiddleware)

    @app.get("/boom/{item}")
    async def boom(item: str):
        raise RuntimeError(item)

    client = TestClient(app, raise_server_exceptions=False)
    assert client.get("/boom/1").status_code == 500
    assert client.put("/boom/1").status_code == 405
    assert [(line.route, line.status) for line in _requests(caplog)] == [("/boom/{item}", 500), ("/boom/{item}", 405)]
