"""A write without a CSRF token is refused with a 403, never a 500."""

import re

import pytest
from app.core.constants import CookieNames, HeaderNames
from app.main import app
from app.middleware import idempotency
from app.middleware.csrf import SAFE_METHODS, _is_csrf_exempt


def _writes() -> list[tuple[str, str]]:
    """Every write a browser makes, from the published API."""
    return [
        (method.upper(), re.sub(r"{[^}]+}", "x", path))
        for path, operations in app.openapi()["paths"].items()
        for method in operations
        if method.upper() not in SAFE_METHODS and not _is_csrf_exempt(path)
    ]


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
    monkeypatch.setattr(idempotency, "redis_client", mock_redis)
    headers = {"X-Idempotency-Key": "key-1"}
    assert client.post("/v1/trips", json={}, headers=headers).status_code == 403
    client.cookies.set(CookieNames.CSRF_TOKEN, "real")
    again = client.post("/v1/trips", json={}, headers=headers | {HeaderNames.CSRF_TOKEN: "real"})
    assert again.status_code == 401
