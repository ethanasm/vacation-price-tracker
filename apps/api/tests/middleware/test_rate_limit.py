"""Tests for rate limiting middleware with chat-specific limits."""

from __future__ import annotations

import json
import logging
from unittest.mock import AsyncMock, MagicMock

import pytest
from app.core.cache_keys import CacheKeys
from app.core.constants import CookieNames
from app.core.security import create_access_token
from app.middleware import rate_limit as rate_limit_module
from app.middleware.rate_limit import (
    EXEMPT_PATHS,
    _check_daily_ceilings,
    _check_rate_limit,
    _extract_user_id_from_token,
    _get_client_ip,
    _get_rate_limit_identifier,
    _is_chat_message_path,
    _is_chat_path,
    _is_refresh_trigger,
    _rate_limit_response,
    rate_limit_middleware,
)
from fastapi import Request


def _make_request(
    method: str = "GET",
    path: str = "/v1/trips",
    headers: dict | None = None,
    cookies: dict | None = None,
    client_host: str = "127.0.0.1",
) -> Request:
    """Create a mock Request object for testing."""
    scope = {
        "type": "http",
        "method": method,
        "path": path,
        "headers": [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()],
        "query_string": b"",
        "root_path": "",
        "server": ("localhost", 8000),
    }
    if client_host:
        scope["client"] = (client_host, 12345)

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    request = Request(scope, receive)
    if cookies:
        request._cookies = cookies
    return request


# =============================================================================
# Tests for _is_chat_path
# =============================================================================


def test_is_chat_path_matches_exact():
    """Exact chat path should match."""
    assert _is_chat_path("/v1/chat/messages") is True
    assert _is_chat_path("/v1/chat") is True


def test_is_chat_path_matches_subpaths():
    """Subpaths of chat endpoints should match."""
    assert _is_chat_path("/v1/chat/messages/123") is True
    assert _is_chat_path("/v1/chat/conversations") is True


def test_is_chat_path_no_match():
    """Non-chat paths should not match."""
    assert _is_chat_path("/v1/trips") is False
    assert _is_chat_path("/v1/auth/login") is False
    assert _is_chat_path("/health") is False


# =============================================================================
# Tests for _get_client_ip
# =============================================================================


def test_get_client_ip_takes_rightmost_trusted_hop():
    """With 1 trusted proxy hop (the default), the client IP is the rightmost
    X-Forwarded-For entry (proxy-observed), NOT the spoofable leftmost entry."""
    request = _make_request(headers={"X-Forwarded-For": "203.0.113.1, 198.51.100.2"})
    assert _get_client_ip(request) == "198.51.100.2"


def test_get_client_ip_ignores_spoofed_leftmost_entry():
    """A forged leftmost XFF entry can't move the client's rate-limit bucket."""
    spoofed = _make_request(headers={"X-Forwarded-For": "1.2.3.4, 198.51.100.2"})
    rotated = _make_request(headers={"X-Forwarded-For": "9.9.9.9, 198.51.100.2"})
    assert _get_client_ip(spoofed) == "198.51.100.2"
    assert _get_client_ip(rotated) == "198.51.100.2"


def test_get_client_ip_from_x_forwarded_for_single():
    """X-Forwarded-For with a single IP (1 hop) is used directly."""
    request = _make_request(headers={"X-Forwarded-For": "203.0.113.1"})
    assert _get_client_ip(request) == "203.0.113.1"


def test_get_client_ip_malformed_forwarded_for_falls_back_to_peer():
    """A non-IP X-Forwarded-For value is rejected and the socket peer is used."""
    request = _make_request(
        headers={"X-Forwarded-For": "not-an-ip"}, client_host="192.168.1.100"
    )
    assert _get_client_ip(request) == "192.168.1.100"


def test_get_client_ip_zero_trusted_hops_ignores_forwarded_for(monkeypatch):
    """trusted_proxy_count=0 (direct-bind) ignores a client-supplied XFF."""
    monkeypatch.setattr(rate_limit_module.settings, "trusted_proxy_count", 0)
    request = _make_request(
        headers={"X-Forwarded-For": "203.0.113.1"}, client_host="192.168.1.100"
    )
    assert _get_client_ip(request) == "192.168.1.100"


def test_get_client_ip_multi_hop(monkeypatch):
    """With N trusted hops the client is the Nth entry from the right."""
    monkeypatch.setattr(rate_limit_module.settings, "trusted_proxy_count", 2)
    request = _make_request(
        headers={"X-Forwarded-For": "1.1.1.1, 203.0.113.7, 10.0.0.1"}
    )
    assert _get_client_ip(request) == "203.0.113.7"


def test_get_client_ip_from_direct_client():
    """Direct client address should be used when no proxy headers."""
    request = _make_request(client_host="192.168.1.100")
    assert _get_client_ip(request) == "192.168.1.100"


def test_get_client_ip_unknown_when_no_client():
    """Returns 'unknown' when no client information available."""
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/test",
        "headers": [],
        "query_string": b"",
        "root_path": "",
        "server": ("localhost", 8000),
    }

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    request = Request(scope, receive)
    assert _get_client_ip(request) == "unknown"


# =============================================================================
# Tests for _extract_user_id_from_token
# =============================================================================


def test_extract_user_id_from_valid_token():
    """Valid JWT should return user ID."""
    user_id = "test-user-123"
    token = create_access_token(data={"sub": user_id})
    request = _make_request(cookies={CookieNames.ACCESS_TOKEN: token})
    assert _extract_user_id_from_token(request) == user_id


def test_extract_user_id_from_bearer_header():
    """Mobile clients authenticate with Authorization: Bearer, not the cookie —
    the identifier must resolve from the header so mobile requests key on the
    user (not a spoofable IP) and can't escape the per-user daily quota."""
    user_id = "mobile-user-9"
    token = create_access_token(data={"sub": user_id})
    request = _make_request(headers={"Authorization": f"Bearer {token}"})
    assert _extract_user_id_from_token(request) == user_id


def test_extract_user_id_rejects_refresh_token_in_bearer():
    """A refresh token in the bearer slot must not identify a user for quota
    purposes (it can't call these endpoints anyway)."""
    from app.core.security import create_refresh_token

    token = create_refresh_token(data={"sub": "user-x"})
    request = _make_request(headers={"Authorization": f"Bearer {token}"})
    assert _extract_user_id_from_token(request) is None


def test_extract_user_id_no_token():
    """No token should return None."""
    request = _make_request()
    assert _extract_user_id_from_token(request) is None


def test_extract_user_id_invalid_token():
    """Invalid token should return None."""
    request = _make_request(cookies={CookieNames.ACCESS_TOKEN: "invalid.token.here"})
    assert _extract_user_id_from_token(request) is None


def test_extract_user_id_expired_token():
    """Expired token should return None (JWT decode fails)."""
    request = _make_request(
        cookies={
            CookieNames.ACCESS_TOKEN: "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0IiwiZXhwIjoxfQ.invalid"
        }
    )
    assert _extract_user_id_from_token(request) is None


# =============================================================================
# Tests for _get_rate_limit_identifier
# =============================================================================


def test_get_rate_limit_identifier_authenticated_user():
    """Authenticated users should be identified by user ID."""
    user_id = "user-abc-123"
    token = create_access_token(data={"sub": user_id})
    request = _make_request(cookies={CookieNames.ACCESS_TOKEN: token})
    assert _get_rate_limit_identifier(request) == f"user:{user_id}"


def test_get_rate_limit_identifier_unauthenticated_user():
    """Unauthenticated users should be identified by IP."""
    request = _make_request(client_host="10.0.0.5")
    assert _get_rate_limit_identifier(request) == "ip:10.0.0.5"


def test_get_rate_limit_identifier_uses_proxy_ip_for_unauthenticated():
    """Unauthenticated users behind proxy should use forwarded IP."""
    request = _make_request(headers={"X-Forwarded-For": "203.0.113.50"})
    assert _get_rate_limit_identifier(request) == "ip:203.0.113.50"


# =============================================================================
# Tests for _check_rate_limit
# =============================================================================


@pytest.mark.asyncio
async def test_check_rate_limit_allowed(monkeypatch):
    """Request within limit should be allowed."""

    async def mock_eval(*args):
        return [1, 99, 0]

    monkeypatch.setattr(rate_limit_module.redis_client, "eval", mock_eval)

    allowed, remaining, retry_after = await _check_rate_limit("user:test")

    assert allowed is True
    assert remaining == 99
    assert retry_after == 0


@pytest.mark.asyncio
async def test_check_rate_limit_exceeded(monkeypatch):
    """Request exceeding limit should be blocked."""

    async def mock_eval(*args):
        return [0, 0, 45]

    monkeypatch.setattr(rate_limit_module.redis_client, "eval", mock_eval)

    allowed, remaining, retry_after = await _check_rate_limit("user:test")

    assert allowed is False
    assert remaining == 0
    assert retry_after == 45


@pytest.mark.asyncio
async def test_check_rate_limit_chat_uses_different_resource(monkeypatch):
    """Chat rate limiting should use 'chat' resource key."""
    captured_args = []

    async def mock_eval(*args):
        captured_args.extend(args)
        return [1, 9, 0]

    monkeypatch.setattr(rate_limit_module.redis_client, "eval", mock_eval)

    await _check_rate_limit("user:test", is_chat=True)

    # The cache key is at index 2 (lua_script, 1, cache_key, ...)
    cache_key = captured_args[2]
    assert "chat" in cache_key


@pytest.mark.asyncio
async def test_check_rate_limit_api_uses_api_resource(monkeypatch):
    """API rate limiting should use 'api' resource key."""
    captured_args = []

    async def mock_eval(*args):
        captured_args.extend(args)
        return [1, 99, 0]

    monkeypatch.setattr(rate_limit_module.redis_client, "eval", mock_eval)

    await _check_rate_limit("user:test", is_chat=False)

    # The cache key is at index 2 (lua_script, 1, cache_key, ...)
    cache_key = captured_args[2]
    assert "api" in cache_key


@pytest.mark.asyncio
async def test_check_rate_limit_redis_error_fails_open(monkeypatch, caplog):
    """Redis errors should fail open (allow request)."""

    async def mock_eval(*args):
        raise Exception("Redis connection failed")

    monkeypatch.setattr(rate_limit_module.redis_client, "eval", mock_eval)

    with caplog.at_level(logging.WARNING):
        allowed, remaining, retry_after = await _check_rate_limit("user:test")

    assert allowed is True
    assert "Rate limit check failed" in caplog.text


# =============================================================================
# Tests for _rate_limit_response
# =============================================================================


def test_rate_limit_response_format():
    """Rate limit response should follow RFC 9457 Problem Details format."""
    response = _rate_limit_response(retry_after=30, path="/v1/trips")

    assert response.status_code == 429
    assert response.headers.get("Retry-After") == "30"
    assert response.media_type == "application/problem+json"

    body = json.loads(response.body)
    assert body["type"] == "https://vacation-price-tracker.dev/problems/rate-limit-exceeded"
    assert body["title"] == "Too Many Requests"
    assert body["status"] == 429
    assert body["instance"] == "/v1/trips"
    assert body["retry_after"] == 30


# =============================================================================
# Tests for rate_limit_middleware
# =============================================================================


@pytest.mark.asyncio
async def test_rate_limit_middleware_exempt_paths(monkeypatch):
    """Exempt paths should bypass rate limiting."""
    call_next_called = False

    async def call_next(request):
        nonlocal call_next_called
        call_next_called = True
        from fastapi.responses import Response

        return Response(content="OK", status_code=200)

    check_called = False

    async def mock_check(identifier, *, is_chat=False):
        nonlocal check_called
        check_called = True
        return True, 100, 0

    monkeypatch.setattr(rate_limit_module, "_check_rate_limit", mock_check)

    for exempt_path in EXEMPT_PATHS:
        call_next_called = False
        check_called = False
        request = _make_request(path=exempt_path)
        response = await rate_limit_middleware(request, call_next)
        assert call_next_called, f"call_next should be called for {exempt_path}"
        assert not check_called, f"Rate limit should not be checked for {exempt_path}"
        assert response.status_code == 200


@pytest.mark.asyncio
async def test_rate_limit_middleware_allows_request_within_limit(monkeypatch):
    """Requests within rate limit should pass through with headers."""

    async def mock_check(identifier, *, is_chat=False):
        return True, 50, 0

    monkeypatch.setattr(rate_limit_module, "_check_rate_limit", mock_check)

    async def call_next(request):
        from fastapi.responses import Response

        return Response(content="OK", status_code=200)

    request = _make_request(path="/v1/trips")
    response = await rate_limit_middleware(request, call_next)

    assert response.status_code == 200
    assert response.headers.get("X-RateLimit-Limit") == "100"
    assert response.headers.get("X-RateLimit-Remaining") == "50"


@pytest.mark.asyncio
async def test_rate_limit_middleware_blocks_when_exceeded(monkeypatch, caplog):
    """Requests exceeding rate limit should be blocked with 429."""

    async def mock_check(identifier, *, is_chat=False):
        return False, 0, 30

    monkeypatch.setattr(rate_limit_module, "_check_rate_limit", mock_check)

    call_next_called = False

    async def call_next(request):
        nonlocal call_next_called
        call_next_called = True
        from fastapi.responses import Response

        return Response(content="OK", status_code=200)

    with caplog.at_level(logging.INFO):
        request = _make_request(path="/v1/trips", client_host="10.0.0.1")
        response = await rate_limit_middleware(request, call_next)

    assert not call_next_called
    assert response.status_code == 429
    assert response.headers.get("Retry-After") == "30"
    assert "Rate limit exceeded" in caplog.text


@pytest.mark.asyncio
async def test_rate_limit_middleware_chat_uses_chat_limit(monkeypatch):
    """Chat endpoints should use chat-specific rate limit."""
    captured_is_chat = None

    async def mock_check(identifier, *, is_chat=False):
        nonlocal captured_is_chat
        captured_is_chat = is_chat
        return True, 9, 0

    monkeypatch.setattr(rate_limit_module, "_check_rate_limit", mock_check)

    async def call_next(request):
        from fastapi.responses import Response

        return Response(content="OK", status_code=200)

    request = _make_request(path="/v1/chat/messages")
    response = await rate_limit_middleware(request, call_next)

    assert captured_is_chat is True
    assert response.headers.get("X-RateLimit-Limit") == "10"  # Chat limit


@pytest.mark.asyncio
async def test_rate_limit_middleware_api_uses_api_limit(monkeypatch):
    """API endpoints should use standard rate limit."""
    captured_is_chat = None

    async def mock_check(identifier, *, is_chat=False):
        nonlocal captured_is_chat
        captured_is_chat = is_chat
        return True, 99, 0

    monkeypatch.setattr(rate_limit_module, "_check_rate_limit", mock_check)

    async def call_next(request):
        from fastapi.responses import Response

        return Response(content="OK", status_code=200)

    request = _make_request(path="/v1/trips")
    response = await rate_limit_middleware(request, call_next)

    assert captured_is_chat is False
    assert response.headers.get("X-RateLimit-Limit") == "100"


@pytest.mark.asyncio
async def test_rate_limit_middleware_uses_user_id_when_authenticated(monkeypatch):
    """Authenticated users should be rate limited by user ID."""
    captured_identifier = None

    async def mock_check(identifier, *, is_chat=False):
        nonlocal captured_identifier
        captured_identifier = identifier
        return True, 99, 0

    monkeypatch.setattr(rate_limit_module, "_check_rate_limit", mock_check)

    async def call_next(request):
        from fastapi.responses import Response

        return Response(content="OK", status_code=200)

    user_id = "user-xyz-789"
    token = create_access_token(data={"sub": user_id})
    request = _make_request(
        path="/v1/trips",
        cookies={CookieNames.ACCESS_TOKEN: token},
        client_host="10.0.0.1",
    )
    await rate_limit_middleware(request, call_next)

    assert captured_identifier == f"user:{user_id}"


@pytest.mark.asyncio
async def test_rate_limit_middleware_uses_ip_when_unauthenticated(monkeypatch):
    """Unauthenticated users should be rate limited by IP."""
    captured_identifier = None

    async def mock_check(identifier, *, is_chat=False):
        nonlocal captured_identifier
        captured_identifier = identifier
        return True, 99, 0

    monkeypatch.setattr(rate_limit_module, "_check_rate_limit", mock_check)

    async def call_next(request):
        from fastapi.responses import Response

        return Response(content="OK", status_code=200)

    request = _make_request(path="/v1/trips", client_host="192.168.1.50")
    await rate_limit_middleware(request, call_next)

    assert captured_identifier == "ip:192.168.1.50"


# =============================================================================
# Tests for CacheKeys.rate_limit
# =============================================================================


def test_cache_keys_rate_limit():
    """CacheKeys.rate_limit should generate correct key format."""
    key = CacheKeys.rate_limit("user:abc123", "api")
    assert key == "rate_limit:user:abc123:api"

    chat_key = CacheKeys.rate_limit("user:abc123", "chat")
    assert chat_key == "rate_limit:user:abc123:chat"


# =============================================================================
# Tests for RateLimitExceeded error
# =============================================================================


def test_rate_limit_exceeded_error():
    """RateLimitExceeded should include retry_after in problem detail."""
    from app.core.errors import RateLimitExceeded

    exc = RateLimitExceeded(retry_after=60, detail="Custom message")

    assert exc.status_code == 429
    assert exc.retry_after == 60
    assert exc.detail == "Custom message"

    problem = exc.to_problem_detail("/test")
    assert problem["retry_after"] == 60
    assert problem["status"] == 429
    assert problem["instance"] == "/test"


def test_rate_limit_exceeded_default_detail():
    """RateLimitExceeded should use default detail if not provided."""
    from app.core.errors import RateLimitExceeded

    exc = RateLimitExceeded(retry_after=30)
    assert "Rate limit exceeded" in exc.detail


# =============================================================================
# Integration tests
# =============================================================================


def test_rate_limit_integration_with_test_client(monkeypatch):
    """Integration test with full middleware stack."""
    from app.main import app

    async def mock_eval(*args):
        return [1, 50, 0]

    mock_redis = MagicMock()
    mock_redis.eval = AsyncMock(side_effect=mock_eval)
    mock_redis.ping = AsyncMock(return_value=True)
    mock_redis.get = AsyncMock(return_value=None)
    mock_redis.set = AsyncMock(return_value=True)

    monkeypatch.setattr(rate_limit_module, "redis_client", mock_redis)

    import app.main as main_module

    monkeypatch.setattr(main_module, "redis_client", mock_redis)

    from fastapi.testclient import TestClient

    client = TestClient(app, raise_server_exceptions=False)

    response = client.get("/health")
    assert response.status_code == 200


def test_rate_limit_integration_blocked(monkeypatch):
    """Integration test when rate limit is exceeded."""
    from app.main import app

    async def mock_eval(*args):
        return [0, 0, 45]

    mock_redis = MagicMock()
    mock_redis.eval = AsyncMock(side_effect=mock_eval)
    mock_redis.ping = AsyncMock(return_value=True)
    mock_redis.get = AsyncMock(return_value=None)
    mock_redis.set = AsyncMock(return_value=True)

    monkeypatch.setattr(rate_limit_module, "redis_client", mock_redis)

    import app.main as main_module
    import app.middleware.idempotency as idempotency_module
    import app.routers.auth as auth_module

    monkeypatch.setattr(main_module, "redis_client", mock_redis)
    monkeypatch.setattr(idempotency_module, "redis_client", mock_redis)
    monkeypatch.setattr(auth_module, "redis_client", mock_redis)

    from fastapi.testclient import TestClient

    client = TestClient(app, raise_server_exceptions=False)

    response = client.get("/v1/auth/me")
    assert response.status_code == 429
    assert response.headers.get("Retry-After") == "45"
    body = response.json()
    assert body["type"] == "https://vacation-price-tracker.dev/problems/rate-limit-exceeded"


# =============================================================================
# Cost / abuse ceilings: path matchers
# =============================================================================


def test_is_chat_message_path():
    assert _is_chat_message_path("/v1/chat/messages") is True
    assert _is_chat_message_path("/v1/chat/elicitation") is True
    # Non-message chat endpoints are NOT message-producing.
    assert _is_chat_message_path("/v1/chat/conversations") is False
    assert _is_chat_message_path("/v1/chat") is False


def test_is_refresh_trigger_matches_refresh_all():
    request = _make_request(method="POST", path="/v1/trips/refresh-all")
    assert _is_refresh_trigger(request) is True


def test_is_refresh_trigger_matches_per_trip_refresh():
    request = _make_request(method="POST", path="/v1/trips/abc-123/refresh")
    assert _is_refresh_trigger(request) is True


def test_is_refresh_trigger_ignores_refresh_status():
    # GET refresh-status must not be gated behind the Skiplagged breaker.
    request = _make_request(method="GET", path="/v1/trips/refresh-status")
    assert _is_refresh_trigger(request) is False


def test_is_refresh_trigger_ignores_non_post():
    request = _make_request(method="GET", path="/v1/trips/abc-123/refresh")
    assert _is_refresh_trigger(request) is False


# =============================================================================
# Cost / abuse ceilings: _check_daily_ceilings
# =============================================================================


@pytest.mark.asyncio
async def test_daily_api_quota_exceeded_returns_429(monkeypatch):
    async def mock_quota(identifier, resource, limit, **kwargs):
        return False, 0, 3600

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", mock_quota)

    request = _make_request(path="/v1/trips")
    result = await _check_daily_ceilings(request, "user:abc")
    assert result is not None
    assert result.status_code == 429
    assert result.headers.get("Retry-After") == "3600"


@pytest.mark.asyncio
async def test_daily_chat_quota_exceeded_returns_429(monkeypatch):
    async def mock_quota(identifier, resource, limit, **kwargs):
        # api cap fine, chat cap exceeded.
        if resource == "chat":
            return False, 0, 1800
        return True, 5, 0

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", mock_quota)

    request = _make_request(method="POST", path="/v1/chat/messages")
    result = await _check_daily_ceilings(request, "user:abc")
    assert result is not None
    assert result.status_code == 429
    assert result.headers.get("Retry-After") == "1800"


@pytest.mark.asyncio
async def test_global_paid_backstop_tripped_returns_503(monkeypatch):
    async def allow_quota(*args, **kwargs):
        return True, 1, 0

    async def tripped():
        return True

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", allow_quota)
    monkeypatch.setattr(rate_limit_module.spend, "paid_backstop_tripped", tripped)

    request = _make_request(method="POST", path="/v1/chat/messages")
    result = await _check_daily_ceilings(request, "user:abc")
    assert result is not None
    assert result.status_code == 503
    body = json.loads(bytes(result.body))
    assert body["type"] == "https://vacation-price-tracker.dev/problems/global-budget-exceeded"


@pytest.mark.asyncio
async def test_global_skiplagged_budget_tripped_returns_503(monkeypatch):
    async def allow_quota(*args, **kwargs):
        return True, 1, 0

    async def tripped(metric, limit, **kwargs):
        return metric == "skiplagged_calls"

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", allow_quota)
    monkeypatch.setattr(rate_limit_module, "is_global_budget_tripped", tripped)

    request = _make_request(method="POST", path="/v1/trips/refresh-all")
    result = await _check_daily_ceilings(request, "user:abc")
    assert result is not None
    assert result.status_code == 503


@pytest.mark.asyncio
async def test_ceilings_allow_when_under_all_limits(monkeypatch):
    async def allow_quota(*args, **kwargs):
        return True, 1, 0

    async def not_tripped(metric, limit, **kwargs):
        return False

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", allow_quota)
    monkeypatch.setattr(rate_limit_module, "is_global_budget_tripped", not_tripped)

    request = _make_request(method="POST", path="/v1/chat/messages")
    assert await _check_daily_ceilings(request, "user:abc") is None


@pytest.mark.asyncio
async def test_chat_quota_rejection_refunds_the_api_quota(monkeypatch):
    """A request rejected by the chat cap must not keep the api quota it took.

    The ceilings are charged in order — api, then chat — so a chat request that
    the chat cap refuses has already incremented the *overall* api counter. Left
    uncorrected, a user parked at their 200/day chat cap burns the 2000/day API
    quota purely on rejected retries, and is eventually locked out of trips,
    settings, and everything else until UTC midnight by requests that never ran.
    """
    charged: list[tuple[str, str]] = []
    refunded: list[tuple[str, str]] = []

    async def mock_quota(identifier, resource, limit, **kwargs):
        charged.append((identifier, resource))
        if resource == "chat":
            return False, 0, 1800
        return True, 5, 0

    async def mock_release(identifier, resource, **kwargs):
        refunded.append((identifier, resource))

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", mock_quota)
    monkeypatch.setattr(rate_limit_module, "release_daily_quota", mock_release)

    request = _make_request(method="POST", path="/v1/chat/messages")
    result = await _check_daily_ceilings(request, "user:abc")

    assert result is not None and result.status_code == 429
    assert charged == [("user:abc", "api"), ("user:abc", "chat")]
    # The api charge is given back; the chat charge is not — the chat counter is
    # the one that did the rejecting and its total is already correct.
    assert refunded == [("user:abc", "api")]


@pytest.mark.asyncio
async def test_breaker_rejection_refunds_every_quota_it_charged(monkeypatch):
    """Same guarantee when the rejection comes from the global breaker.

    The breaker is read-only, so both daily quotas have been charged by the time
    it refuses — and neither of them is the reason the call was rejected.
    """
    refunded: list[tuple[str, str]] = []

    async def allow_quota(*args, **kwargs):
        return True, 1, 0

    async def tripped():
        return True

    async def mock_release(identifier, resource, **kwargs):
        refunded.append((identifier, resource))

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", allow_quota)
    monkeypatch.setattr(rate_limit_module.spend, "paid_backstop_tripped", tripped)
    monkeypatch.setattr(rate_limit_module, "release_daily_quota", mock_release)

    request = _make_request(method="POST", path="/v1/chat/messages")
    result = await _check_daily_ceilings(request, "user:abc")

    assert result is not None and result.status_code == 503
    assert refunded == [("user:abc", "api"), ("user:abc", "chat")]


@pytest.mark.asyncio
async def test_allowed_request_refunds_nothing(monkeypatch):
    """The rollback must not fire on the happy path, or nothing is ever counted."""
    refunded: list[tuple[str, str]] = []

    async def allow_quota(*args, **kwargs):
        return True, 1, 0

    async def not_tripped(metric, limit, **kwargs):
        return False

    async def mock_release(identifier, resource, **kwargs):
        refunded.append((identifier, resource))

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", allow_quota)
    monkeypatch.setattr(rate_limit_module, "is_global_budget_tripped", not_tripped)
    monkeypatch.setattr(rate_limit_module, "release_daily_quota", mock_release)

    request = _make_request(method="POST", path="/v1/chat/messages")
    assert await _check_daily_ceilings(request, "user:abc") is None
    assert refunded == []


@pytest.mark.asyncio
async def test_api_quota_rejection_refunds_nothing(monkeypatch):
    """The first ceiling rejecting has nothing earlier to give back."""
    refunded: list[tuple[str, str]] = []

    async def mock_quota(identifier, resource, limit, **kwargs):
        return False, 0, 3600

    async def mock_release(identifier, resource, **kwargs):
        refunded.append((identifier, resource))

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", mock_quota)
    monkeypatch.setattr(rate_limit_module, "release_daily_quota", mock_release)

    request = _make_request(method="POST", path="/v1/chat/messages")
    result = await _check_daily_ceilings(request, "user:abc")

    assert result is not None and result.status_code == 429
    assert refunded == []


@pytest.mark.asyncio
async def test_middleware_blocks_on_daily_ceiling(monkeypatch):
    """Full middleware: per-minute OK but daily ceiling trips -> rejection."""

    async def mock_check(identifier, *, is_chat=False):
        return True, 50, 0

    monkeypatch.setattr(rate_limit_module, "_check_rate_limit", mock_check)

    from fastapi.responses import Response as FastResponse

    async def mock_ceiling(request, identifier):
        return FastResponse(content="blocked", status_code=429)

    monkeypatch.setattr(rate_limit_module, "_check_daily_ceilings", mock_ceiling)

    call_next_called = False

    async def call_next(request):
        nonlocal call_next_called
        call_next_called = True
        return FastResponse(content="OK", status_code=200)

    request = _make_request(path="/v1/trips")
    response = await rate_limit_middleware(request, call_next)
    assert response.status_code == 429
    assert call_next_called is False


@pytest.mark.asyncio
async def test_chat_is_refused_and_refunded_when_the_meter_cannot_be_read(monkeypatch):
    """Redis down for the dollar meter: chat fails closed (503) and the quotas it charged come back."""
    from app.core.errors import MeterUnavailable

    refunded: list[tuple[str, str]] = []

    async def allow_quota(*args, **kwargs):
        return True, 1, 0

    async def meter_down():
        raise MeterUnavailable()

    async def mock_release(identifier, resource, **kwargs):
        refunded.append((identifier, resource))

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", allow_quota)
    monkeypatch.setattr(rate_limit_module.spend, "paid_backstop_tripped", meter_down)
    monkeypatch.setattr(rate_limit_module, "release_daily_quota", mock_release)

    request = _make_request(method="POST", path="/v1/chat/messages")
    result = await _check_daily_ceilings(request, "user:abc")

    assert result is not None and result.status_code == 503
    body = json.loads(bytes(result.body))
    assert body["type"] == "https://vacation-price-tracker.dev/problems/meter-unavailable"
    assert refunded == [("user:abc", "api"), ("user:abc", "chat")]


@pytest.mark.asyncio
async def test_chat_is_paused_and_refunded_when_the_apps_groq_limit_is_used_up(monkeypatch):
    refunded: list[str] = []

    async def allow_quota(*args, **kwargs):
        return True, 1, 0

    async def no():
        return False

    async def paused():
        return rate_limit_module.spend.ai_paused_error()

    async def mock_release(identifier, resource, **kwargs):
        refunded.append(resource)

    monkeypatch.setattr(rate_limit_module, "check_and_incr_daily_quota", allow_quota)
    monkeypatch.setattr(rate_limit_module.spend, "paid_backstop_tripped", no)
    monkeypatch.setattr(rate_limit_module.spend, "groq_limit_error", paused)
    monkeypatch.setattr(rate_limit_module, "release_daily_quota", mock_release)

    result = await _check_daily_ceilings(_make_request(method="POST", path="/v1/chat/messages"), "user:abc")

    assert result is not None and result.status_code == 429
    body = json.loads(bytes(result.body))
    assert body["type"].endswith("/daily-limit-reached")
    assert int(result.headers["Retry-After"]) == body["retry_after"] > 0
    assert refunded == ["api", "chat"]
