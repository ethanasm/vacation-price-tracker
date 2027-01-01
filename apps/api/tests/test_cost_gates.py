"""The gates around the two expensive features, end to end over HTTP.

Covers what a user (or a leaked session) can reach: the assistant's daily
dollar cap and kill switch, manual refresh's search budget, cooldown and kill
switch, the refresh-all lock, the trip cap, and who gets an account at all.
The meter itself is proven in `test_spend.py`.
"""

from __future__ import annotations

import json
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from app.core import admission, spend
from app.core.cache_keys import CacheKeys, CacheTTL
from app.core.config import settings
from app.core.constants import SEARCHAPI, CookieNames, JWTClaims
from app.core.errors import AllowanceUsedUp, DailyLimitReached, FeatureDisabled, GlobalBudgetExceeded, MeterUnavailable
from app.core.feature_flags import FeatureFlags, is_feature_enabled, set_feature_flag
from app.core.security import create_access_token
from app.models.user import User
from app.routers import auth as auth_module
from app.routers import trips as trips_module
from app.schemas.chat import ChatChunk, ChatChunkType
from app.services import guards
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlmodel import select

from tests.test_models import set_test_timestamps
from tests.test_trips import _build_trip_payload, _create_trip

PROBLEMS = "https://vacation-price-tracker.dev/problems/"


class FakeRedis:
    """An in-memory Redis with the commands the gates use, including NX and TTL."""

    def __init__(self) -> None:
        self.values: dict[str, str] = {}
        self.ttls: dict[str, int] = {}

    async def set(self, key, value, ex=None, nx=False):
        if nx and key in self.values:
            return None
        self.values[key] = value
        if ex is not None:
            self.ttls[key] = ex
        return True

    async def get(self, key):
        return self.values.get(key)

    async def ttl(self, key):
        return self.ttls.get(key, -2)

    async def delete(self, key):
        self.ttls.pop(key, None)
        return 1 if self.values.pop(key, None) is not None else 0

    async def ping(self):
        return True

    async def eval(self, script, _numkeys, *args):
        if "redis.call('DEL'" in script:  # the owner-checked lock release
            key, owner = args
            if self.values.get(key) == owner:
                return await self.delete(key)
            return 0
        return [1, 99, 0]  # the per-minute rate limiter: allowed


@pytest.fixture
def redis(mock_redis, monkeypatch) -> FakeRedis:
    fake = FakeRedis()
    monkeypatch.setattr(trips_module, "redis_client", fake)
    return fake


@pytest.fixture
def workflows(monkeypatch) -> MagicMock:
    """Record workflow starts instead of talking to Temporal."""
    started = MagicMock()
    started.price_check = AsyncMock()
    started.refresh_all = AsyncMock()
    monkeypatch.setattr(trips_module, "trigger_price_check_workflow", started.price_check)
    monkeypatch.setattr(trips_module, "start_refresh_all_workflow", started.refresh_all)
    return started


async def _user(test_session, email: str) -> User:
    user = User(google_sub=str(uuid.uuid4()), email=email, ai_sharing_allowed=True)
    set_test_timestamps(user)
    test_session.add(user)
    await test_session.commit()
    await test_session.refresh(user)
    return user


def _sign_in(client, user: User) -> spend.Subject:
    client.cookies.set(CookieNames.ACCESS_TOKEN, create_access_token(data={JWTClaims.SUBJECT: str(user.id)}))
    return spend.subject_for(user.id, user.email)


async def _use_up_dollars(subject: spend.Subject) -> None:
    with spend.bill_to(subject):
        await spend.reserve_paid("groq", settings.user_daily_usd_cap_micros)


async def _use_up_searches(subject: spend.Subject, leave: int = 0) -> None:
    """Spend the user's day down to what ``leave`` SearchApi searches cost."""
    price = spend.usd(spend.FLAT_CALL_PRICES[SEARCHAPI])
    with spend.bill_to(subject):
        await spend.reserve_paid(SEARCHAPI, settings.user_daily_usd_cap_micros - leave * price)


def _new_trip(client, name: str) -> str:
    response = _create_trip(client, _build_trip_payload(name=name), f"key-{uuid.uuid4()}")
    assert response.status_code == 201, response.text
    return response.json()["data"]["id"]


# --- The assistant -----------------------------------------------------------


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/v1/chat/messages", {"message": "hi"}),
        (
            "/v1/chat/elicitation/call-1",
            {"thread_id": str(uuid.uuid4()), "tool_name": "create_trip", "data": {}},
        ),
    ],
)
async def test_chat_is_refused_with_daily_limit_reached_once_the_user_is_at_the_cap(
    client_with_csrf, test_session, path, body, monkeypatch
):
    """429 with the problem type and `limit` both clients key their limit state on."""
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 10.0)  # only the per-user cap is under test
    subject = _sign_in(client_with_csrf, await _user(test_session, "capped@example.com"))
    await _use_up_dollars(subject)

    with patch("app.routers.chat.chat_service") as service:
        response = client_with_csrf.post(path, json=body)

    assert response.status_code == 429
    problem = response.json()
    assert problem["type"] == PROBLEMS + "daily-limit-reached"
    assert problem["limit"] == "assistant"
    assert 0 < problem["retry_after"] <= 86400
    assert int(response.headers["Retry-After"]) == problem["retry_after"]
    assert service.mock_calls == []


async def test_chat_at_the_cap_does_not_block_another_user(client_with_csrf, test_session, monkeypatch):
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 10.0)  # only the per-user cap is under test
    capped = _sign_in(client_with_csrf, await _user(test_session, "capped2@example.com"))
    await _use_up_dollars(capped)
    other = await _user(test_session, "other@example.com")

    await guards.require_chat(test_session, spend.subject_for(other.id, other.email))
    with pytest.raises(DailyLimitReached):
        await guards.require_chat(test_session, capped)


async def test_an_exempt_email_is_let_through_the_chat_gate_at_any_spend(test_session, monkeypatch):
    """The owner's address on COST_CAP_EXEMPT_EMAILS: no per-user cap, same code path."""
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 10.0)  # only the per-user cap is under test
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", "owner@example.com")
    owner = await _user(test_session, "Owner@Example.com")
    subject = spend.subject_for(owner.id, owner.email)
    assert subject.exempt is True
    with spend.bill_to(subject):
        for _ in range(5):
            await spend.reserve_paid("groq", settings.user_daily_usd_cap_micros)

    await guards.require_chat(test_session, subject)

    # The same spend by a user who is not on the list is refused.
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", "")
    stranger = spend.subject_for(owner.id, owner.email)
    await _use_up_dollars(stranger)
    with pytest.raises(DailyLimitReached):
        await guards.require_chat(test_session, stranger)


async def test_the_chat_kill_switch_refuses_chat_with_a_503(client_with_csrf, test_session):
    _sign_in(client_with_csrf, await _user(test_session, "switch@example.com"))
    await set_feature_flag(test_session, FeatureFlags.CHAT, False)

    with patch("app.routers.chat.chat_service") as service:
        response = client_with_csrf.post("/v1/chat/messages", json={"message": "hi"})

    assert response.status_code == 503
    assert response.json()["type"] == PROBLEMS + "feature-disabled"
    assert service.mock_calls == []


@pytest.mark.parametrize("answer", [None, False])
@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/v1/chat/messages", {"message": "hi"}),
        ("/v1/chat/elicitation/call-1", {"thread_id": str(uuid.uuid4()), "tool_name": "create_trip", "data": {}}),
    ],
)
async def test_chat_is_refused_until_the_user_allows_ai_sharing(client_with_csrf, test_session, path, body, answer):
    """Not asked and said no are the same to the server: nothing runs, so nothing is sent."""
    user = await _user(test_session, "unasked@example.com")
    user.ai_sharing_allowed = answer
    await test_session.commit()
    _sign_in(client_with_csrf, user)

    with patch("app.routers.chat.chat_service") as service:
        response = client_with_csrf.post(path, json=body)

    assert response.status_code == 403
    assert response.json()["type"] == PROBLEMS + "ai-permission-needed"
    assert service.mock_calls == []


async def test_kill_switches_default_to_on_with_no_database_row(test_session):
    """No migration: a missing row reads as the registry default."""
    assert await is_feature_enabled(test_session, FeatureFlags.CHAT) is True
    assert await is_feature_enabled(test_session, FeatureFlags.MANUAL_REFRESH) is True


async def test_chat_gate_fails_closed_when_the_meter_is_down(test_session, monkeypatch):
    async def down(_subject):
        raise MeterUnavailable()

    monkeypatch.setattr(spend, "ensure_paid_budget", down)

    with pytest.raises(MeterUnavailable):
        await guards.require_chat(test_session, spend.Subject(user_id="u"))


async def test_chat_gate_passes_the_backstop_refusal_through(test_session, monkeypatch):
    monkeypatch.setattr(settings, "max_users", 0)

    with pytest.raises(GlobalBudgetExceeded):
        await guards.require_chat(test_session, spend.Subject(user_id="u"))


async def test_chat_is_paused_for_everyone_once_the_apps_groq_limit_is_used_up(
    client_with_csrf, test_session, monkeypatch
):
    """The clients' existing daily-limit problem, with a sentence that is not about this user."""
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 0.001)
    with spend.bill_to(spend.Subject(user_id="someone-else")):
        await spend.settle_paid(await spend.reserve_paid("groq", 1000), 1000)
    _sign_in(client_with_csrf, await _user(test_session, "bystander@example.com"))

    response = client_with_csrf.post("/v1/chat/messages", json={"message": "hi"})

    assert response.status_code == 429
    body = response.json()
    assert body["type"].endswith("/daily-limit-reached")
    assert body["limit"] == "assistant"
    assert "paused for everyone" in body["detail"]
    assert body["retry_after"] == int(response.headers["Retry-After"]) > 0


async def test_chat_stream_bills_the_caller(client_with_csrf, test_session, monkeypatch):
    """Inside the stream, metered calls see the signed-in user as the billing subject."""
    monkeypatch.setattr(spend, "_subject", __import__("contextvars").ContextVar("unbound", default=None))
    user = await _user(test_session, "billed@example.com")
    _sign_in(client_with_csrf, user)
    seen: list = []

    class Service:
        async def send_message(self, **_kwargs):
            seen.append(spend.current_subject())
            yield ChatChunk.text("hello")

    monkeypatch.setattr("app.routers.chat.chat_service", Service())

    response = client_with_csrf.post("/v1/chat/messages", json={"message": "hi"})

    assert response.status_code == 200
    assert seen == [spend.Subject(user_id=str(user.id), exempt=False)]


def test_the_stream_error_chunk_carries_the_limit_code_and_reset():
    chunk = ChatChunk.error_chunk("You've reached today's assistant limit.", code="daily_limit_reached", retry_after=3600)
    payload = json.loads(chunk.model_dump_json())

    assert payload["type"] == ChatChunkType.ERROR.value
    assert (payload["code"], payload["retry_after"]) == ("daily_limit_reached", 3600)
    plain = json.loads(ChatChunk.error_chunk("boom").model_dump_json())
    assert plain["code"] is None and plain["retry_after"] is None


async def test_insights_summary_makes_no_model_call_when_chat_is_switched_off(
    client, test_session, monkeypatch
):
    user = await _user(test_session, "summary-off@example.com")
    _sign_in(client, user)
    await set_feature_flag(test_session, FeatureFlags.CHAT, False)
    seen: dict = {}

    async def fake_summary(_user_id, _insights, *, ai_enabled=True, **_kwargs):
        from datetime import UTC, datetime

        from app.schemas.insights import InsightsSummary

        seen["ai_enabled"] = ai_enabled
        seen["subject"] = spend.current_subject()
        return InsightsSummary(text="Nothing is at a good price right now.", source="fallback", generated_at=datetime.now(UTC))

    monkeypatch.setattr("app.routers.insights.get_summary", fake_summary)
    monkeypatch.setattr("app.routers.insights.build_insights", AsyncMock(return_value=MagicMock()))

    response = client.get("/v1/insights/summary")

    assert response.status_code == 200
    assert seen == {"ai_enabled": False, "subject": spend.Subject(user_id=str(user.id))}


# --- Manual refresh: budget, cooldown, kill switch ---------------------------


async def test_refresh_trip_is_limited_to_one_check_per_cooldown(client_with_csrf, test_session, redis, workflows):
    """Creating a trip starts its first check and its cooldown; a refresh inside it is a 429."""
    _sign_in(client_with_csrf, await _user(test_session, "cooldown@example.com"))
    trip_id = _new_trip(client_with_csrf, "Cooldown Trip")
    assert workflows.price_check.await_count == 1
    assert redis.ttls[CacheKeys.trip_refresh_lock(trip_id)] == CacheTTL.REFRESH_LOCK == 1800

    response = client_with_csrf.post(f"/v1/trips/{trip_id}/refresh")

    assert response.status_code == 429
    problem = response.json()
    assert problem["type"] == PROBLEMS + "refresh-cooldown"
    assert problem["retry_after"] == 1800
    assert workflows.price_check.await_count == 1

    # Once the cooldown lapses the refresh runs, and starts the next cooldown.
    await redis.delete(CacheKeys.trip_refresh_lock(trip_id))
    assert client_with_csrf.post(f"/v1/trips/{trip_id}/refresh").status_code == 200
    assert workflows.price_check.await_count == 2
    assert client_with_csrf.post(f"/v1/trips/{trip_id}/refresh").status_code == 429


async def test_refresh_trip_gives_the_cooldown_back_when_the_workflow_does_not_start(
    client_with_csrf, test_session, redis, workflows
):
    from app.core.errors import PriceCheckWorkflowStartFailed

    _sign_in(client_with_csrf, await _user(test_session, "nostart@example.com"))
    trip_id = _new_trip(client_with_csrf, "No Start Trip")
    await redis.delete(CacheKeys.trip_refresh_lock(trip_id))
    workflows.price_check.side_effect = PriceCheckWorkflowStartFailed()

    response = client_with_csrf.post(f"/v1/trips/{trip_id}/refresh")

    assert response.status_code >= 500
    assert CacheKeys.trip_refresh_lock(trip_id) not in redis.values


@pytest.mark.parametrize("route", ["one", "all"])
async def test_manual_refresh_is_refused_when_the_user_cannot_afford_a_check(
    client_with_csrf, test_session, redis, workflows, route
):
    """Fewer searches left today than a check needs: 429, no workflow, no lock or cooldown taken."""
    subject = _sign_in(client_with_csrf, await _user(test_session, f"broke-{route}@example.com"))
    trip_id = _new_trip(client_with_csrf, "Broke Trip")
    await redis.delete(CacheKeys.trip_refresh_lock(trip_id))
    await _use_up_searches(subject, leave=spend.PRICE_CHECK_SEARCHES - 1)
    path = f"/v1/trips/{trip_id}/refresh" if route == "one" else "/v1/trips/refresh-all"

    response = client_with_csrf.post(path)

    assert response.status_code == 429
    problem = response.json()
    assert problem["type"] == PROBLEMS + "daily-limit-reached"
    assert problem["limit"] == "price_checks"
    assert workflows.price_check.await_count == 1  # the create's own check only
    workflows.refresh_all.assert_not_awaited()
    assert redis.values == {}


async def test_a_plan_short_of_searches_saves_a_new_trip_without_a_check(
    client_with_csrf, test_session, redis, workflows, monkeypatch
):
    """What is kept for daily checks is not spent on a first check, so delete-and-recreate cannot use it."""
    monkeypatch.setattr(trips_module.accounts, "may_start_check", AsyncMock(return_value=False))
    _sign_in(client_with_csrf, await _user(test_session, "short@example.com"))
    _new_trip(client_with_csrf, "Waits For The Daily Check")
    workflows.price_check.assert_not_awaited()


async def test_refresh_all_needs_room_in_the_plan_for_every_trip(
    client_with_csrf, test_session, redis, workflows, monkeypatch
):
    ensure = AsyncMock(side_effect=AllowanceUsedUp("price_checks", 60))
    _sign_in(client_with_csrf, await _user(test_session, "three@example.com"))
    for number in range(3):
        _new_trip(client_with_csrf, f"Trip {number}")
    monkeypatch.setattr(spend, "ensure_allowance", ensure)
    subject = spend.Subject("u", allowance=spend.Allowance("p", 0, 0, 0, 0))
    monkeypatch.setattr(trips_module.accounts, "billing_subject", AsyncMock(return_value=subject))
    monkeypatch.setattr(trips_module.accounts, "refresh_searches", AsyncMock(return_value=14))
    refused = client_with_csrf.post("/v1/trips/refresh-all")
    assert (refused.status_code, refused.json()["type"]) == (429, PROBLEMS + "allowance-used-up")
    assert ensure.await_args.args[1] == 14
    workflows.refresh_all.assert_not_awaited()


@pytest.mark.parametrize("route", ["one", "all"])
async def test_manual_refresh_kill_switch_refuses_with_a_503(
    client_with_csrf, test_session, redis, workflows, route
):
    _sign_in(client_with_csrf, await _user(test_session, f"off-{route}@example.com"))
    trip_id = _new_trip(client_with_csrf, "Off Trip")
    await redis.delete(CacheKeys.trip_refresh_lock(trip_id))
    await set_feature_flag(test_session, FeatureFlags.MANUAL_REFRESH, False)
    path = f"/v1/trips/{trip_id}/refresh" if route == "one" else "/v1/trips/refresh-all"

    response = client_with_csrf.post(path)

    assert response.status_code == 503
    assert response.json()["type"] == PROBLEMS + "feature-disabled"
    workflows.refresh_all.assert_not_awaited()
    assert workflows.price_check.await_count == 1


async def test_refresh_trip_fails_closed_when_redis_is_down(client_with_csrf, test_session, redis, workflows):
    """A cooldown that cannot be read must not let an unguarded refresh start."""
    _sign_in(client_with_csrf, await _user(test_session, "redis-down@example.com"))
    trip_id = _new_trip(client_with_csrf, "Down Trip")
    redis.set = AsyncMock(side_effect=RedisConnectionError("down"))

    response = client_with_csrf.post(f"/v1/trips/{trip_id}/refresh")

    assert response.status_code == 503
    assert response.json()["type"] == PROBLEMS + "meter-unavailable"
    assert workflows.price_check.await_count == 1


async def test_creating_a_trip_survives_a_cooldown_that_cannot_be_written(
    client_with_csrf, test_session, redis, workflows
):
    """The trip is already saved and its check started; a Redis error must not fail the create."""
    _sign_in(client_with_csrf, await _user(test_session, "create-down@example.com"))
    redis.set = AsyncMock(side_effect=RedisConnectionError("down"))

    _new_trip(client_with_csrf, "Created Anyway")

    assert workflows.price_check.await_count == 1


async def test_exempt_user_is_not_held_to_the_dollar_cap_but_keeps_the_cooldown(
    client_with_csrf, test_session, redis, workflows, monkeypatch
):
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", "owner@example.com")
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0)
    _sign_in(client_with_csrf, await _user(test_session, "owner@example.com"))
    trip_id = _new_trip(client_with_csrf, "Owner Trip")

    assert client_with_csrf.post(f"/v1/trips/{trip_id}/refresh").status_code == 429  # cooldown, not budget
    await redis.delete(CacheKeys.trip_refresh_lock(trip_id))
    assert client_with_csrf.post(f"/v1/trips/{trip_id}/refresh").status_code == 200


def _buy_flights(client, trip_id: str) -> str:
    from datetime import date

    bought = client.post(
        f"/v1/trips/{trip_id}/purchases",
        json={"kind": "flight", "price": "400.00", "purchased_on": date.today().isoformat(), "label": "UA 1"},
    )
    assert bought.status_code in (200, 201), bought.text
    return bought.json()["data"]["id"]


async def test_undoing_a_purchase_inside_the_cooldown_starts_no_check(
    client_with_csrf, test_session, redis, workflows, caplog
):
    """Buy, undo, buy, undo must not start a 30-call check each time."""
    _sign_in(client_with_csrf, await _user(test_session, "undo@example.com"))
    trip_id = _new_trip(client_with_csrf, "Undo Trip")
    purchase_id = _buy_flights(client_with_csrf, trip_id)

    with caplog.at_level("INFO", logger=trips_module.logger.name):
        first = client_with_csrf.delete(f"/v1/trips/{trip_id}/purchases/{purchase_id}")
    assert first.status_code == 204
    assert workflows.price_check.await_count == 1  # still only the create's check
    assert [r.event for r in caplog.records if getattr(r, "event", "") == "trips.purchase.refresh_skipped"]

    # Outside the cooldown the undo prices the side again, once.
    purchase_id = _buy_flights(client_with_csrf, trip_id)
    await redis.delete(CacheKeys.trip_refresh_lock(trip_id))
    assert client_with_csrf.delete(f"/v1/trips/{trip_id}/purchases/{purchase_id}").status_code == 204
    assert workflows.price_check.await_count == 2


# --- The refresh-all lock ----------------------------------------------------


async def test_refresh_status_only_clears_the_lock_for_the_run_that_holds_it(
    client_with_csrf, test_session, redis, monkeypatch
):
    """Polling a finished old run (or a single-trip check) used to release a running refresh-all."""
    user = await _user(test_session, "lock@example.com")
    _sign_in(client_with_csrf, user)
    lock_key = CacheKeys.refresh_lock(str(user.id))
    redis.values[lock_key] = "refresh-current"
    done = {"status": "completed", "total": 1, "completed": 1, "failed": 0, "in_progress": 0}
    monkeypatch.setattr(trips_module, "get_refresh_progress", AsyncMock(return_value=done))

    for other in ("refresh-yesterday", f"price-check-{uuid.uuid4()}"):
        response = client_with_csrf.get(f"/v1/trips/refresh-status?refresh_group_id={other}")
        assert response.status_code == 200
        assert redis.values[lock_key] == "refresh-current"

    response = client_with_csrf.get("/v1/trips/refresh-status?refresh_group_id=refresh-current")

    assert response.status_code == 200
    assert lock_key not in redis.values


async def test_a_second_refresh_all_is_refused_while_the_first_holds_the_lock(
    client_with_csrf, test_session, redis, workflows, monkeypatch
):
    user = await _user(test_session, "twice@example.com")
    _sign_in(client_with_csrf, user)
    _new_trip(client_with_csrf, "Twice Trip")

    first = client_with_csrf.post("/v1/trips/refresh-all")
    assert first.status_code == 200
    group = first.json()["data"]["refresh_group_id"]
    assert redis.values[CacheKeys.refresh_lock(str(user.id))] == group

    # A finished single-trip check is polled; the refresh-all is still running.
    done = {"status": "completed", "total": 1, "completed": 1, "failed": 0, "in_progress": 0}
    monkeypatch.setattr(trips_module, "get_refresh_progress", AsyncMock(return_value=done))
    client_with_csrf.get(f"/v1/trips/refresh-status?refresh_group_id=price-check-{uuid.uuid4()}")
    second = client_with_csrf.post("/v1/trips/refresh-all")

    assert second.status_code == 409
    assert workflows.refresh_all.await_count == 1


async def test_release_refresh_lock_if_owner_reports_whether_it_released():
    redis = FakeRedis()
    redis.values[CacheKeys.refresh_lock("u1")] = "run-a"

    assert await guards.release_refresh_lock_if_owner(redis, "u1", "run-b") is False
    assert await guards.release_refresh_lock_if_owner(redis, "u1", "run-a") is True
    assert await guards.release_refresh_lock_if_owner(redis, "u1", "run-a") is False


# --- Cooldown helpers --------------------------------------------------------


async def test_claim_trip_cooldown_returns_the_time_left():
    redis = FakeRedis()
    trip_id = uuid.uuid4()

    assert await guards.claim_trip_cooldown(redis, trip_id) is None
    redis.ttls[CacheKeys.trip_refresh_lock(str(trip_id))] = 600
    assert await guards.claim_trip_cooldown(redis, trip_id) == 600
    # A key with no readable TTL still reports a full window, never zero.
    redis.ttls[CacheKeys.trip_refresh_lock(str(trip_id))] = -1
    assert await guards.claim_trip_cooldown(redis, trip_id) == CacheTTL.REFRESH_LOCK


async def test_release_trip_cooldown_swallows_a_redis_error(caplog):
    redis = FakeRedis()
    redis.delete = AsyncMock(side_effect=RedisConnectionError("down"))

    with caplog.at_level("WARNING", logger="app.services.guards"):
        await guards.release_trip_cooldown(redis, uuid.uuid4())

    assert [r.event for r in caplog.records] == ["refresh.cooldown.release_failed"]


async def test_require_manual_refresh_raises_feature_disabled(test_session):
    await set_feature_flag(test_session, FeatureFlags.MANUAL_REFRESH, False)

    with pytest.raises(FeatureDisabled, match="turned off"):
        await guards.require_manual_refresh(test_session, spend.Subject(user_id="u"))


# --- The trip cap ------------------------------------------------------------


async def test_trip_cap_is_checked_under_a_lock_on_the_users_row(test_session, redis, workflows, monkeypatch):
    """The count runs after `SELECT ... FOR NO KEY UPDATE` on the user, so two creates cannot both pass."""
    user = await _user(test_session, "capped-trips@example.com")
    statements: list[str] = []
    real_execute = test_session.execute

    async def recording_execute(statement, *args, **kwargs):
        statements.append(str(statement.compile(dialect=__import__("sqlalchemy.dialects.postgresql", fromlist=["dialect"]).dialect())))
        return await real_execute(statement, *args, **kwargs)

    monkeypatch.setattr(test_session, "execute", recording_execute)
    from app.schemas.trip import TripCreate

    await trips_module.create_trip(
        TripCreate(**_build_trip_payload(name="Locked Create")),
        db=test_session,
        current_user=trips_module.UserResponse(id=str(user.id), email=user.email),
    )

    lock = next(i for i, sql in enumerate(statements) if "FOR NO KEY UPDATE" in sql)
    count = next(i for i, sql in enumerate(statements) if "count(" in sql.lower() and "trips" in sql)
    assert "FROM users" in statements[lock]
    assert lock < count


async def test_delete_and_recreate_cannot_buy_checks_past_the_daily_cap(
    client_with_csrf, test_session, redis, workflows, monkeypatch
):
    """The trip cap counts live trips, so the per-user dollar cap is what bounds this loop.

    Each create starts a check; the worker's admission step (tested in the
    worker suite) skips it once the owner can't pay for a whole check. Here:
    the API never gives the user more than the cap in live trips, and a manual
    refresh of a re-created trip is refused once the budget is spent.
    """
    monkeypatch.setattr(settings, "max_trips_per_user", 1)
    subject = _sign_in(client_with_csrf, await _user(test_session, "churn@example.com"))

    for round_number in range(3):
        trip_id = _new_trip(client_with_csrf, f"Churn {round_number}")
        over_cap = _create_trip(client_with_csrf, _build_trip_payload(name="One Too Many"), f"k-{uuid.uuid4()}")
        assert over_cap.status_code in (400, 409, 422)
        if round_number < 2:
            assert client_with_csrf.delete(f"/v1/trips/{trip_id}").status_code == 204

    await _use_up_searches(subject)
    await redis.delete(CacheKeys.trip_refresh_lock(trip_id))
    refused = client_with_csrf.post(f"/v1/trips/{trip_id}/refresh")

    assert refused.status_code == 429
    assert refused.json()["limit"] == "price_checks"


# --- Who gets an account -----------------------------------------------------


def test_admission_is_the_allowlist_minus_the_block_list(monkeypatch):
    monkeypatch.setattr(settings, "auth_allowed_emails", "a@example.com, b@example.com")
    monkeypatch.setattr(settings, "auth_allowed_domains", "team.example")
    monkeypatch.setattr(settings, "auth_blocked_emails", "B@example.com, x@team.example")

    assert admission.is_admitted("a@example.com") is True
    assert admission.is_admitted("b@example.com") is False
    assert admission.is_admitted("y@team.example") is True
    assert admission.is_admitted("X@team.example") is False
    assert admission.is_admitted("stranger@example.com") is False


def test_block_list_works_under_open_sign_up(monkeypatch):
    monkeypatch.setattr(settings, "auth_allowed_emails", "")
    monkeypatch.setattr(settings, "auth_allowed_domains", "")
    monkeypatch.setattr(settings, "auth_blocked_emails", "abuser@example.com")

    assert admission.is_admitted("anyone@example.com") is True
    assert admission.is_admitted("abuser@example.com") is False


async def test_seats_count_admitted_accounts_only(test_session, monkeypatch):
    for email in ("one@example.com", "two@example.com", "gone@example.com"):
        await _user(test_session, email)
    monkeypatch.setattr(settings, "auth_blocked_emails", "gone@example.com")
    monkeypatch.setattr(settings, "max_users", 3)

    assert await admission.admitted_user_count(test_session) == 2
    assert await admission.has_free_seat(test_session) is True
    monkeypatch.setattr(settings, "max_users", 2)
    assert await admission.has_free_seat(test_session) is False


def _google_userinfo(monkeypatch, sub: str, email: str) -> None:
    monkeypatch.setattr(
        auth_module.oauth.google,
        "authorize_access_token",
        AsyncMock(return_value={"userinfo": {"sub": sub, "email": email, "email_verified": True}}),
    )


async def test_web_sign_up_is_refused_when_all_seats_are_taken(client, test_session, monkeypatch):
    await _user(test_session, "first@example.com")
    monkeypatch.setattr(settings, "max_users", 1)
    _google_userinfo(monkeypatch, "sub-new", "second@example.com")

    response = client.get("/v1/auth/google/callback", follow_redirects=False)

    assert response.status_code == 307
    assert response.headers["location"].endswith("/access-denied?reason=full")
    created = (await test_session.execute(select(User).where(User.email == "second@example.com"))).scalars().first()
    assert created is None


async def test_an_existing_account_still_signs_in_when_seats_are_full(client, test_session, monkeypatch):
    user = await _user(test_session, "member@example.com")
    monkeypatch.setattr(settings, "max_users", 1)
    _google_userinfo(monkeypatch, user.google_sub, "member@example.com")

    response = client.get("/v1/auth/google/callback", follow_redirects=False)

    assert response.status_code == 307
    assert response.headers["location"].endswith("/trips")


async def test_web_sign_in_is_refused_for_a_blocked_address(client, test_session, monkeypatch):
    user = await _user(test_session, "blocked@example.com")
    monkeypatch.setattr(settings, "auth_blocked_emails", "blocked@example.com")
    _google_userinfo(monkeypatch, user.google_sub, "blocked@example.com")

    response = client.get("/v1/auth/google/callback", follow_redirects=False)

    assert response.status_code == 307
    assert response.headers["location"].endswith("/access-denied")


async def test_a_blocked_account_loses_access_on_its_next_request(client, test_session, monkeypatch):
    user = await _user(test_session, "revoked@example.com")
    _sign_in(client, user)
    assert client.get("/v1/trips").status_code == 200

    monkeypatch.setattr(settings, "auth_blocked_emails", "revoked@example.com")

    assert client.get("/v1/trips").status_code in (401, 403)


def _mobile_identity(sub: str, email: str):
    return patch.object(
        auth_module,
        "verify_google_id_token",
        return_value=auth_module.GoogleIdentity(sub=sub, email=email, email_verified=True),
    )


async def test_mobile_sign_up_is_refused_when_all_seats_are_taken(client, test_session, monkeypatch):
    await _user(test_session, "first-mobile@example.com")
    monkeypatch.setattr(settings, "google_oauth_mobile_audiences", "aud-1")
    monkeypatch.setattr(settings, "max_users", 1)

    with _mobile_identity("sub-mobile-new", "second-mobile@example.com"):
        response = client.post("/v1/auth/mobile-token", json={"id_token": "x" * 30})

    assert response.status_code == 403
    assert "signups_full" in response.text
    rows = (await test_session.execute(select(User).where(User.email == "second-mobile@example.com"))).scalars().all()
    assert rows == []


async def test_mobile_sign_in_is_refused_for_a_blocked_address(client, test_session, monkeypatch):
    user = await _user(test_session, "blocked-mobile@example.com")
    monkeypatch.setattr(settings, "google_oauth_mobile_audiences", "aud-1")
    monkeypatch.setattr(settings, "auth_blocked_emails", "blocked-mobile@example.com")

    with _mobile_identity(user.google_sub, "blocked-mobile@example.com"):
        response = client.post("/v1/auth/mobile-token", json={"id_token": "x" * 30})

    assert response.status_code == 403
    assert "signups_full" not in response.text


async def test_an_existing_mobile_account_still_signs_in_when_seats_are_full(client, test_session, monkeypatch):
    user = await _user(test_session, "member-mobile@example.com")
    monkeypatch.setattr(settings, "google_oauth_mobile_audiences", "aud-1")
    monkeypatch.setattr(settings, "max_users", 1)

    with _mobile_identity(user.google_sub, "member-mobile@example.com"):
        response = client.post("/v1/auth/mobile-token", json={"id_token": "x" * 30})

    assert response.status_code == 200


# --- Approval: the per-account switch ----------------------------------------


async def _set_approved(test_session, user: User, approved: bool) -> None:
    user.approved = approved
    test_session.add(user)
    await test_session.commit()


async def test_turning_an_account_off_ends_its_session_on_the_next_request(client, test_session):
    user = await _user(test_session, "turned-off@example.com")
    _sign_in(client, user)
    assert client.get("/v1/trips").status_code == 200

    await _set_approved(test_session, user, False)

    assert client.get("/v1/trips").status_code == 401
    await _set_approved(test_session, user, True)
    assert client.get("/v1/trips").status_code == 200


async def test_an_unapproved_account_cannot_refresh_its_token(client, test_session, mock_redis):
    """A refresh mints a fresh 30-day token, so it is refused and the stored session dropped."""
    from app.core.security import create_refresh_token

    user = await _user(test_session, "no-refresh@example.com")
    token = create_refresh_token(data={JWTClaims.SUBJECT: str(user.id)})
    mock_redis.get = AsyncMock(return_value=token)
    client.cookies.set(CookieNames.REFRESH_TOKEN, token)
    await _set_approved(test_session, user, False)

    response = client.post("/v1/auth/refresh")

    assert response.status_code == 401
    assert CookieNames.ACCESS_TOKEN not in response.cookies
    mock_redis.delete.assert_awaited()


async def test_web_sign_in_is_refused_for_an_unapproved_account(client, test_session, monkeypatch):
    user = await _user(test_session, "off-web@example.com")
    await _set_approved(test_session, user, False)
    _google_userinfo(monkeypatch, user.google_sub, "off-web@example.com")

    response = client.get("/v1/auth/google/callback", follow_redirects=False)

    assert response.status_code == 307
    assert response.headers["location"].endswith("/access-denied?reason=approval")
    assert CookieNames.ACCESS_TOKEN not in response.cookies


async def test_mobile_sign_in_is_refused_for_an_unapproved_account(client, test_session, monkeypatch):
    user = await _user(test_session, "off-mobile@example.com")
    await _set_approved(test_session, user, False)
    monkeypatch.setattr(settings, "google_oauth_mobile_audiences", "aud-1")

    with _mobile_identity(user.google_sub, "off-mobile@example.com"):
        response = client.post("/v1/auth/mobile-token", json={"id_token": "x" * 30})

    assert response.status_code == 403
    assert "not_approved" in response.text


async def test_new_accounts_are_approved_by_default(client, test_session, monkeypatch):
    _google_userinfo(monkeypatch, "sub-default", "default@example.com")

    response = client.get("/v1/auth/google/callback", follow_redirects=False)

    assert response.headers["location"].endswith("/trips")
    created = (await test_session.execute(select(User).where(User.email == "default@example.com"))).scalars().one()
    assert created.approved is True


async def test_with_signup_approval_on_a_new_account_waits_for_an_admin(client, test_session, monkeypatch):
    """The account is created so the admin has something to approve, and gets no session."""
    monkeypatch.setattr(settings, "signup_requires_approval", True)
    monkeypatch.setattr(settings, "google_oauth_mobile_audiences", "aud-1")
    _google_userinfo(monkeypatch, "sub-waiting", "waiting@example.com")

    web = client.get("/v1/auth/google/callback", follow_redirects=False)
    with _mobile_identity("sub-waiting-mobile", "waiting-mobile@example.com"):
        mobile = client.post("/v1/auth/mobile-token", json={"id_token": "x" * 30})

    assert web.headers["location"].endswith("/access-denied?reason=approval")
    assert CookieNames.ACCESS_TOKEN not in web.cookies
    assert mobile.status_code == 403 and "not_approved" in mobile.text
    rows = (await test_session.execute(select(User.email, User.approved).order_by(User.email))).all()
    assert rows == [("waiting-mobile@example.com", False), ("waiting@example.com", False)]
    # Waiting accounts hold no seat.
    assert await admission.admitted_user_count(test_session) == 0


def test_may_use_app_needs_both_approval_and_admission(monkeypatch):
    monkeypatch.setattr(settings, "auth_blocked_emails", "blocked@example.com")

    assert admission.may_use_app(email="a@example.com", approved=True) is True
    assert admission.may_use_app(email="a@example.com", approved=False) is False
    assert admission.may_use_app(email="blocked@example.com", approved=True) is False


async def test_with_signup_approval_on_an_admin_is_never_left_waiting(client, test_session, monkeypatch):
    """On an empty database there would be nobody to approve the first admin."""
    monkeypatch.setattr(settings, "signup_requires_approval", True)
    monkeypatch.setattr(settings, "admin_emails", "owner@example.com")
    _google_userinfo(monkeypatch, "sub-owner", "owner@example.com")

    web = client.get("/v1/auth/google/callback", follow_redirects=False)

    assert "access-denied" not in web.headers["location"]
    rows = (await test_session.execute(select(User.email, User.approved))).all()
    assert rows == [("owner@example.com", True)]
