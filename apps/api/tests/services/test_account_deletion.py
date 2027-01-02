"""Tests for account deletion: the row cascade, Redis cleanup, workflow cancellation, and the endpoint."""

import asyncio
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from app.core import spend
from app.core.constants import CookieNames, HeaderNames, JWTClaims, ThresholdType
from app.core.security import create_access_token
from app.models import (
    CancellationReminder,
    Conversation,
    DeviceToken,
    FeatureFlag,
    HotelCancellation,
    Message,
    NotificationOutbox,
    NotificationRule,
    PriceSnapshot,
    SnapshotLegOffers,
    SnapshotTicketFares,
    SnapshotTicketPrice,
    Subscription,
    Trip,
    TripComparedFlights,
    TripDraft,
    TripDraftConfirmation,
    TripExcludedOffer,
    TripExtraCosts,
    TripFlightPrefs,
    TripHotelPrefs,
    TripLeg,
    TripPurchase,
    TripTicket,
    User,
    UserActivityDay,
)
from app.models.week_comparison import WeekComparison
from app.services import account_deletion, temporal
from app.tools.delete_trip import DeleteTripTool
from sqlalchemy import delete, func, select
from sqlmodel import SQLModel

USER_OWNED_MODELS = (
    NotificationOutbox,
    SnapshotTicketFares,
    SnapshotTicketPrice,
    SnapshotLegOffers,
    TripLeg,
    TripTicket,
    PriceSnapshot,
    NotificationRule,
    TripFlightPrefs,
    TripHotelPrefs,
    TripExcludedOffer,
    TripComparedFlights,
    TripExtraCosts,
    TripDraft,
    TripDraftConfirmation,
    CancellationReminder,
    HotelCancellation,
    TripPurchase,
    Trip,
    Message,
    Conversation,
    DeviceToken,
    UserActivityDay,
    WeekComparison,
    Subscription,
    User,
)


def _stamp(row):
    """SQLite has no RETURNING for server defaults; set the timestamps by hand."""
    now = datetime.now(UTC)
    for field in ("created_at", "updated_at"):
        if hasattr(row, field):
            setattr(row, field, now)
    return row


async def _seed_user(session, email: str) -> tuple[User, Trip]:
    """One user with a row in every table that hangs off a user or a trip."""
    user = _stamp(User(google_sub=str(uuid.uuid4()), email=email))
    trip = _stamp(
        Trip(
            user_id=user.id,
            name="Paris",
            origin_airport="SFO",
            destination_code="CDG",
            depart_date=date(2027, 6, 1),
            return_date=date(2027, 6, 8),
        )
    )
    snapshot = _stamp(PriceSnapshot(trip_id=trip.id, total_price=Decimal("900.00"), raw_data={}))
    ticket = _stamp(TripTicket(trip_id=trip.id, position=0, kind="round_trip"))
    leg = _stamp(
        TripLeg(
            trip_id=trip.id,
            ticket_id=ticket.id,
            position=0,
            origin="SFO",
            destination="CDG",
            depart_date=date(2027, 6, 1),
        )
    )
    conversation = _stamp(Conversation(user_id=user.id, title="Planning"))
    hotel = _stamp(
        TripPurchase(trip_id=trip.id, kind="hotel", price=Decimal("500"), purchased_on=date(2027, 1, 2), label="Inn")
    )
    deadline = _stamp(
        HotelCancellation(
            trip_id=trip.id,
            purchase_id=hotel.id,
            cutoff_local=datetime(2027, 5, 1, 18),
            time_zone="Europe/Paris",
            cutoff_at=datetime(2027, 5, 1, 16, tzinfo=UTC),
            remind=True,
        )
    )
    rows = [
        user,
        trip,
        snapshot,
        ticket,
        leg,
        conversation,
        hotel,
        deadline,
        _stamp(
            CancellationReminder(
                trip_id=trip.id,
                cancellation_id=deadline.id,
                hours_before=24,
                due_at=datetime(2027, 4, 30, 16, tzinfo=UTC),
            )
        ),
        _stamp(TripComparedFlights(trip_id=trip.id, slot=0, flights=[])),
        _stamp(TripExtraCosts(trip_id=trip.id, items=[{"kind": "other", "label": "Taxi", "amount": "40"}])),
        TripDraft(
            trip_id=trip.id, user_id=user.id, name="Denver", notification={},
            created_at=datetime(2027, 1, 2, tzinfo=UTC), expires_at=datetime(2027, 1, 3, tzinfo=UTC),
        ),  # fmt: skip
        TripDraftConfirmation(user_id=user.id, key=f"confirmed-{user.id}", trip_id=trip.id, created_at=datetime(2027, 1, 2, tzinfo=UTC)),
        _stamp(TripFlightPrefs(trip_id=trip.id)),
        _stamp(TripHotelPrefs(trip_id=trip.id)),
        _stamp(
            SnapshotTicketPrice(
                snapshot_id=snapshot.id, ticket_id=ticket.id, trip_id=trip.id, basis="cheapest", status="ok"
            )
        ),
        _stamp(SnapshotTicketFares(snapshot_id=snapshot.id, ticket_id=ticket.id, trip_id=trip.id, fares={"": "1"})),
        _stamp(SnapshotLegOffers(snapshot_id=snapshot.id, leg_id=leg.id, trip_id=trip.id, offers=[])),
        _stamp(TripExcludedOffer(trip_id=trip.id, kind="flight", offer_key="AS1", label="AS 1")),
        _stamp(
            NotificationRule(
                trip_id=trip.id, threshold_type=ThresholdType.TRIP_TOTAL, threshold_value=Decimal("800.00")
            )
        ),
        _stamp(
            NotificationOutbox(
                user_id=user.id,
                trip_id=trip.id,
                snapshot_id=snapshot.id,
                threshold_type=ThresholdType.TRIP_TOTAL,
                new_price=Decimal("790.00"),
            )
        ),
        _stamp(Message(conversation_id=conversation.id, role="user", content="Find me a flight")),
        _stamp(DeviceToken(user_id=user.id, expo_push_token=f"ExponentPushToken[{uuid.uuid4().hex}]", platform="ios")),
        UserActivityDay(user_id=user.id, day=date(2026, 12, 29)),
        _stamp(WeekComparison(user_id=user.id, search_key="k", search={}, trips={str(date(2027, 5, 1)): str(trip.id)})),
        Subscription(
            user_id=user.id,
            store="stripe",
            product_id="monthly",
            is_trial=False,
            period_started_at=datetime.now(UTC),
            expires_at=datetime.now(UTC),
            last_event_at=datetime.now(UTC),
        ),
    ]
    session.add_all(rows)
    await session.commit()
    return user, trip


async def _counts(session) -> dict[str, int]:
    return {
        model.__tablename__: (await session.execute(select(func.count()).select_from(model))).scalar_one()
        for model in USER_OWNED_MODELS
    }


def _fake_redis(keys: list[str] | None = None, lock: str | bytes | None = None) -> MagicMock:
    """A Redis double whose scan_iter filters ``keys`` by the requested prefix pattern."""
    store = list(keys or [])

    def scan_iter(match: str, count: int = 0):
        prefix = match.removesuffix("*")

        async def gen():
            for key in store:
                if key.startswith(prefix):
                    yield key

        return gen()

    redis = MagicMock()
    redis.get = AsyncMock(return_value=lock)
    redis.delete = AsyncMock(return_value=1)
    redis.scan_iter = MagicMock(side_effect=scan_iter)
    return redis


@pytest.fixture
def fake_redis(monkeypatch):
    redis = _fake_redis()
    monkeypatch.setattr(account_deletion, "redis_client", redis)
    return redis


def test_every_user_linked_table_is_covered():
    """A new table with a foreign key into a user-owned table must be added to the deletion list."""
    owned = {User.__tablename__}
    tables = SQLModel.metadata.tables
    grew = True
    while grew:
        grew = False
        for name, table in tables.items():
            if name in owned:
                continue
            if any(fk.column.table.name in owned for fk in table.foreign_keys):
                owned.add(name)
                grew = True

    assert owned == set(account_deletion.USER_OWNED_TABLES)
    assert {model.__tablename__ for model in USER_OWNED_MODELS} == owned
    # The operator table holds no user data and is never touched.
    assert FeatureFlag.__tablename__ not in owned


def test_deletion_order_removes_children_before_parents():
    """No table is deleted before a table that references it."""
    order = {name: index for index, name in enumerate(account_deletion.USER_OWNED_TABLES)}
    for name in account_deletion.USER_OWNED_TABLES:
        for fk in SQLModel.metadata.tables[name].foreign_keys:
            parent = fk.column.table.name
            assert order[name] < order[parent], f"{name} must be deleted before {parent}"


@pytest.mark.asyncio
async def test_delete_user_rows_removes_everything_for_that_user_only(test_session):
    doomed, doomed_trip = await _seed_user(test_session, "doomed@example.com")
    keeper, keeper_trip = await _seed_user(test_session, "keeper@example.com")
    assert all(count == 2 for count in (await _counts(test_session)).values())

    trip_ids = await account_deletion.delete_user_rows(test_session, doomed.id)

    assert trip_ids == [doomed_trip.id]
    counts = await _counts(test_session)
    assert counts == {model.__tablename__: 1 for model in USER_OWNED_MODELS}
    remaining_user = (await test_session.execute(select(User.id))).scalar_one()
    remaining_trip = (await test_session.execute(select(Trip.id))).scalar_one()
    assert remaining_user == keeper.id
    assert remaining_trip == keeper_trip.id
    for model in (PriceSnapshot, TripLeg, TripTicket, NotificationRule, TripPurchase, TripExtraCosts, TripDraft, HotelCancellation):
        assert (await test_session.execute(select(model.trip_id))).scalar_one() == keeper_trip.id
    assert (await test_session.execute(select(Conversation.user_id))).scalar_one() == keeper.id
    assert (await test_session.execute(select(DeviceToken.user_id))).scalar_one() == keeper.id


@pytest.mark.asyncio
async def test_delete_user_rows_with_no_trips(test_session):
    user = _stamp(User(google_sub="solo", email="solo@example.com"))
    test_session.add(user)
    await test_session.commit()

    assert await account_deletion.delete_user_rows(test_session, user.id) == []
    assert (await _counts(test_session))["users"] == 0


@pytest.mark.asyncio
async def test_purge_user_redis_revokes_every_session_and_cache(monkeypatch):
    user_id, other_id, trip_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    mine = [
        f"refresh_token:{user_id}",
        f"refresh_token:{user_id}:jti-web",
        f"refresh_token:{user_id}:jti-phone",
        f"refresh_token_grace:{user_id}:jti-web",
        f"insights:summary:{user_id}:abc",
        f"insights:memo:{trip_id}:d1",
        f"insights:memo:v2:{trip_id}:d1",
        f"insights:card:{trip_id}:f1",
        f"rate_limit:user:{user_id}:api",
    ]
    theirs = [f"refresh_token:{other_id}:jti", f"refresh_token_grace:{other_id}", f"insights:summary:{other_id}:x"]
    redis = _fake_redis(mine + theirs, lock=b"refresh-123")
    monkeypatch.setattr(account_deletion, "redis_client", redis)

    refresh_group_id = await account_deletion.purge_user_redis(user_id, [trip_id])

    assert refresh_group_id == "refresh-123"
    deleted = set(redis.delete.await_args.args)
    assert deleted == {*mine, f"refresh:lock:{user_id}", f"refresh:trip_lock:{trip_id}"}
    assert deleted.isdisjoint(theirs)


@pytest.mark.asyncio
async def test_purge_user_redis_without_a_refresh_lock(monkeypatch):
    redis = _fake_redis(lock=None)
    monkeypatch.setattr(account_deletion, "redis_client", redis)

    assert await account_deletion.purge_user_redis(uuid.uuid4(), []) is None
    redis.delete.assert_awaited_once()


@pytest.mark.asyncio
async def test_purge_user_redis_survives_a_redis_outage(monkeypatch):
    redis = _fake_redis()
    redis.get = AsyncMock(side_effect=ConnectionError("redis down"))
    monkeypatch.setattr(account_deletion, "redis_client", redis)

    assert await account_deletion.purge_user_redis(uuid.uuid4(), [uuid.uuid4()]) is None
    redis.delete.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_trips_checks_and_sweeps_are_cancelled(test_session, monkeypatch):
    _, trip = await _seed_user(test_session, "sweeping@example.com")
    ticket_id = (await test_session.execute(select(TripTicket.id))).scalar_one()
    handles: dict[str, MagicMock] = {}

    def get_handle(workflow_id: str) -> MagicMock:
        handle = MagicMock()
        # The price check already finished: Temporal rejects the cancel.
        handle.cancel = AsyncMock(side_effect=RuntimeError("not found") if "price-check" in workflow_id else None)
        handles[workflow_id] = handle
        return handle

    client = MagicMock()
    client.get_workflow_handle = MagicMock(side_effect=get_handle)
    monkeypatch.setattr(temporal, "get_temporal_client", lambda: client)

    workflow_ids = await temporal.trip_workflow_ids(test_session, [trip.id])

    assert workflow_ids == [f"price-check-{trip.id}", f"fare-sweep-{ticket_id}"]
    assert await temporal.cancel_workflows(workflow_ids) == 1
    assert set(handles) == set(workflow_ids)


@pytest.mark.asyncio
async def test_nothing_is_cancelled_without_trips(test_session, monkeypatch):
    def boom():  # pragma: no cover - must not be reached
        raise AssertionError("Temporal should not be touched")

    monkeypatch.setattr(temporal, "get_temporal_client", boom)

    assert await temporal.trip_workflow_ids(test_session, []) == []
    assert await temporal.cancel_workflows([]) == 0


@pytest.mark.asyncio
async def test_cancelling_survives_temporal_being_down_or_silent(monkeypatch):
    def not_initialized():
        raise RuntimeError("Temporal client not initialized")

    monkeypatch.setattr(temporal, "get_temporal_client", not_initialized)
    assert await temporal.cancel_workflows(["price-check-1"]) == 0

    client = MagicMock()
    client.get_workflow_handle.return_value.cancel = lambda: asyncio.sleep(60)
    monkeypatch.setattr(temporal, "get_temporal_client", lambda: client)
    monkeypatch.setattr(temporal, "CANCEL_TIMEOUT_SECONDS", 0.01)
    assert await temporal.cancel_workflows(["price-check-1"]) == 0


@pytest.mark.asyncio
async def test_deleting_an_account_keeps_its_spend_only_in_the_totals(test_session, fake_redis, mock_temporal_client, app):
    doomed, _ = await _seed_user(test_session, "spender@example.com")
    with spend.bill_to(spend.Subject(str(doomed.id))):
        await spend.settle_paid(await spend.reserve_paid("groq", 900), 900)

    await account_deletion.delete_account(test_session, doomed.id)

    assert (await spend.spend_report()).by_user == {spend.DELETED_ACCOUNT: 900}
    report = await spend._governor(*spend._paid_limits()).status(spend.Context(user=str(doomed.id)))
    assert report[spend.GLOBAL_USD]["total"] == report[spend.GROQ_USD]["total"] == 900


@pytest.mark.asyncio
async def test_an_account_is_deleted_even_when_its_counters_cannot_be(monkeypatch, caplog):
    monkeypatch.setattr(spend, "forget_user", AsyncMock(side_effect=ConnectionError("redis down")))
    await account_deletion.forget_spend(uuid.uuid4())
    assert "users.delete.redis_failed" in [getattr(record, "event", None) for record in caplog.records]


@pytest.mark.asyncio
@pytest.mark.parametrize("way", ["one", "all", "chat"])
async def test_deleting_a_trip_cancels_its_work_only(client_with_csrf, test_session, mock_temporal_client, way):
    user, trip = await _seed_user(test_session, "mine@example.com")
    ticket_id = (await test_session.execute(select(TripTicket.id))).scalar_one()
    await _seed_user(test_session, "theirs@example.com")
    cancel = mock_temporal_client.get_workflow_handle.return_value.cancel = AsyncMock()
    trip_id, user_id = trip.id, user.id
    _authorize(client_with_csrf, user)

    if way == "chat":
        # The assistant doesn't touch a trip that is still being reviewed.
        await test_session.execute(delete(TripDraft).where(TripDraft.trip_id == trip_id))
        assert (await DeleteTripTool().execute({"trip_id": str(trip_id)}, str(user_id), test_session)).success
    else:
        path = f"/v1/trips/{trip_id}" if way == "one" else "/v1/trips"
        assert client_with_csrf.delete(path).is_success

    asked = [call.args[0] for call in mock_temporal_client.get_workflow_handle.call_args_list]
    assert asked == [f"price-check-{trip_id}", f"fare-sweep-{ticket_id}"] and cancel.await_count == 2


def _authorize(client, user: User) -> None:
    client.cookies.set(CookieNames.ACCESS_TOKEN, create_access_token(data={JWTClaims.SUBJECT: str(user.id)}))


@pytest.mark.asyncio
async def test_delete_me_deletes_only_the_caller(client_with_csrf, test_session, fake_redis, mock_temporal_client):
    doomed, doomed_trip = await _seed_user(test_session, "doomed@example.com")
    keeper, _ = await _seed_user(test_session, "keeper@example.com")
    handle = MagicMock()
    handle.cancel = AsyncMock()
    mock_temporal_client.get_workflow_handle.return_value = handle
    _authorize(client_with_csrf, doomed)

    response = client_with_csrf.delete("/v1/users/me")

    assert response.status_code == 204
    assert response.content == b""
    cleared = response.headers.get_list("set-cookie")
    assert any(c.startswith(f"{CookieNames.ACCESS_TOKEN}=") and "Max-Age=0" in c for c in cleared)
    assert any(c.startswith(f"{CookieNames.REFRESH_TOKEN}=") and "Max-Age=0" in c for c in cleared)
    assert await _counts(test_session) == {model.__tablename__: 1 for model in USER_OWNED_MODELS}
    assert (await test_session.execute(select(User.id))).scalar_one() == keeper.id
    cancelled = [call.args[0] for call in mock_temporal_client.get_workflow_handle.call_args_list]
    assert cancelled[0] == f"price-check-{doomed_trip.id}" and cancelled[1].startswith("fare-sweep-")
    assert cancelled[2].startswith("compare-weeks-")
    assert handle.cancel.await_count == len(cancelled) == 3
    assert f"refresh:lock:{doomed.id}" in fake_redis.delete.await_args.args

    # The deleted account's access token no longer authenticates anything.
    assert client_with_csrf.get("/v1/auth/me").status_code == 401


@pytest.mark.asyncio
async def test_delete_me_works_with_a_bearer_token(client, test_session, fake_redis):
    user, _ = await _seed_user(test_session, "mobile@example.com")
    token = create_access_token(data={JWTClaims.SUBJECT: str(user.id)})

    response = client.delete("/v1/users/me", headers={"Authorization": f"Bearer {token}"})

    assert response.status_code == 204
    assert (await _counts(test_session))["users"] == 0


@pytest.mark.asyncio
async def test_delete_me_requires_auth(client_with_csrf, test_session, fake_redis):
    await _seed_user(test_session, "bystander@example.com")

    response = client_with_csrf.delete("/v1/users/me")

    assert response.status_code == 401
    assert (await _counts(test_session))["users"] == 1


@pytest.mark.asyncio
async def test_delete_me_requires_csrf_for_cookie_sessions(client, test_session, fake_redis):
    user, _ = await _seed_user(test_session, "csrf@example.com")
    _authorize(client, user)
    client.cookies.set(CookieNames.CSRF_TOKEN, "real-token")

    assert client.delete("/v1/users/me", headers={HeaderNames.CSRF_TOKEN: "forged"}).json()["type"].endswith("/csrf-invalid")
    assert client.delete("/v1/users/me").json()["type"].endswith("/csrf-invalid")

    assert (await _counts(test_session))["users"] == 1
