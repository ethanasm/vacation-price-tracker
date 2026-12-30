"""A write without a CSRF token is refused with a 403, never a 500."""

import re

import pytest
from app.core.constants import CookieNames, HeaderNames
from app.main import app
from app.middleware import idempotency
from app.middleware.csrf import SAFE_METHODS, _is_csrf_exempt

EXEMPT = {
    "/v1/admin/flags/{name}",
    "/v1/admin/sql",
    "/v1/auth/apple/callback",
    "/v1/auth/apple/mobile-token",
    "/v1/auth/mobile-token",
    "/v1/auth/new-account/mobile",
    "/v1/auth/refresh",
    "/v1/e2e/mint-token",
    "/v1/notifications/device-token",
    "/v1/notifications/unsubscribe",
    "/v1/telemetry/client",
}


def _writes() -> list[tuple[str, str]]:
    """Every write a browser makes, from the published API."""
    return [
        (method.upper(), re.sub(r"{[^}]+}", "x", path))
        for path, operations in app.openapi()["paths"].items()
        for method in operations
        if method.upper() not in SAFE_METHODS and not _is_csrf_exempt(path)
    ]


def test_only_these_writes_go_without_a_token():
    """A new one needs its own proof of who is asking, so it is listed here on purpose."""
    exempt = {
        path
        for path, operations in app.openapi()["paths"].items()
        if _is_csrf_exempt(path) and any(method.upper() not in SAFE_METHODS for method in operations)
    }
    assert exempt == EXEMPT


@pytest.mark.parametrize(("method", "path"), _writes())
def test_every_write_without_a_token_is_a_403(client, method, path):
    response = client.request(method, path)
    assert response.status_code == 403
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json()["type"].endswith("/csrf-invalid")


def test_a_token_that_does_not_match_the_cookie_is_a_403(client):
    client.cookies.set(CookieNames.CSRF_TOKEN, "real")
    assert client.post("/v1/auth/logout", headers={HeaderNames.CSRF_TOKEN: "forged"}).status_code == 403


def test_a_refusal_is_not_kept_for_the_idempotency_key(client, mock_redis, monkeypatch):
    """Otherwise trying again with a token would get the same 403 for a day."""
    kept: dict[str, str] = {}

    async def keep(key, value, ex=None, nx=False):
        if nx and key in kept:
            return None
        kept[key] = value
        return True

    mock_redis.get.side_effect = kept.get
    mock_redis.set.side_effect = keep
    monkeypatch.setattr(idempotency, "redis_client", mock_redis)
    headers = {"X-Idempotency-Key": "key-1"}
    assert client.post("/v1/trips", json={}, headers=headers).status_code == 403
    client.cookies.set(CookieNames.CSRF_TOKEN, "real")
    again = client.post("/v1/trips", json={}, headers=headers | {HeaderNames.CSRF_TOKEN: "real"})
    assert again.status_code == 401
