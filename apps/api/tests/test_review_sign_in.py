"""App Review's sign-in: closed by default, and what its two accounts find."""

from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import pytest
from app.core.admission import is_admitted
from app.core.config import settings
from app.core.constants import MOCK_SOURCE, SEARCHAPI
from app.core.errors import PriceCheckWorkflowStartFailed
from app.core.review_access import EXAMPLES_EMAIL, MIN_PASSWORD_LENGTH, SUBSCRIBE_EMAIL
from app.models import FeatureFlag, PriceSnapshot, Trip, User
from app.services import review_accounts
from app.services.account_deletion import delete_user_rows
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

PASSWORD = "p" * MIN_PASSWORD_LENGTH


@pytest.fixture
def checks(monkeypatch):
    """The price checks it starts."""
    start = AsyncMock()
    monkeypatch.setattr(review_accounts, "trigger_price_check_workflow", start)
    monkeypatch.setattr(review_accounts, "cancel_workflows", AsyncMock())
    return start


@pytest.fixture
async def review(test_session, monkeypatch, checks):
    """Switched on, on a server with an allowlist and subscriptions, like production."""
    monkeypatch.setattr(settings, "review_sign_in_password", PASSWORD)
    monkeypatch.setattr(settings, "auth_allowed_emails", "owner@example.com")
    test_session.add(FeatureFlag(name="subscriptions", description="", enabled=True))
    test_session.add(FeatureFlag(name="multi_city_trips", description="", enabled=True))
    await test_session.commit()


def _sign_in(client, username="reviewer", password=PASSWORD):
    return client.post("/v1/auth/review", json={"username": username, "password": password})


def _bearer(response):
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.mark.parametrize("password", ["", "x" * (MIN_PASSWORD_LENGTH - 1)])
def test_closed_without_a_long_password(client, monkeypatch, password):
    monkeypatch.setattr(settings, "review_sign_in_password", password)
    assert _sign_in(client, password=password).status_code == 404
    assert client.get("/v1/auth/options").json()["review"] is False
    # Also with open sign-up, where everyone else may come in.
    assert not is_admitted(EXAMPLES_EMAIL)


@pytest.mark.parametrize("username,password", [("reviewer", "wrong"), ("reviewer", "é"), ("owner@example.com", PASSWORD)])
async def test_refuses_a_wrong_name_or_password(client, review, test_session, username, password):
    assert _sign_in(client, username, password).status_code == 401
    assert (await test_session.execute(select(func.count()).select_from(User))).scalar_one() == 0


async def test_the_first_account_has_trips_with_weeks_of_prices(client, review, checks):
    assert client.get("/v1/auth/options").json()["review"] is True
    signed_in = _sign_in(client, " Reviewer ")
    assert signed_in.status_code == 200
    assert signed_in.json()["user"]["email"] == EXAMPLES_EMAIL
    headers = _bearer(signed_in)
    assert client.get("/v1/auth/me", headers=headers).json()["locked"] is False

    trips = client.get("/v1/trips", headers=headers).json()["data"]
    assert [trip["name"] for trip in trips] and all(trip["name"].startswith("Example: ") for trip in trips)
    assert {call.args[0].hex for call in checks.await_args_list} == {trip["id"].replace("-", "") for trip in trips}
    for trip in trips:
        body = client.get(f"/v1/trips/{trip['id']}?limit=100", headers=headers).json()["data"]
        history, detail = body["price_history"], body["trip"]
        assert len(history) == 45
        # One series: the chart and the verdict count every day of it.
        assert {item["flight_basis_key"] for item in history} == {detail["flight_basis_key"]}
        assert {item["provider"] for item in history} == {MOCK_SOURCE}
        assert Decimal(history[0]["total_price"]) == min(Decimal(item["total_price"]) for item in history)
        assert (detail["verdict"]["counted_days"], detail["verdict"]["line"]) == (45, "Lowest in 45 days")
        assert all(len(leg["board"]["options"]) == 3 for leg in detail["legs"])
        assert len(history[0]["hotel_offers"]) == 4
        assert date.fromisoformat(detail["depart_date"]) > date.today() + timedelta(days=60)


async def test_a_real_check_goes_on_from_the_example_prices(client, review, test_session):
    headers = _bearer(_sign_in(client))
    trip = (await test_session.execute(select(Trip).order_by(Trip.name).limit(1))).scalar_one()
    newest = select(PriceSnapshot).where(PriceSnapshot.trip_id == trip.id).order_by(PriceSnapshot.created_at.desc())
    last = (await test_session.execute(newest.limit(1))).scalar_one()
    prices = {"flight_price": last.flight_price - 10, "hotel_price": last.hotel_price, "total_price": last.total_price - 10}
    raw = {**last.raw_data, "hotels": {**last.raw_data["hotels"], "provider": SEARCHAPI}}
    test_session.add(
        PriceSnapshot(
            **prices,
            trip_id=trip.id,
            created_at=last.created_at + timedelta(days=1),
            provider=SEARCHAPI,
            flight_basis_key=last.flight_basis_key,
            raw_data=raw,
        )
    )
    await test_session.commit()
    verdict = client.get(f"/v1/trips/{trip.id}", headers=headers).json()["data"]["trip"]["verdict"]
    assert (verdict["counted_days"], Decimal(verdict["low"])) == (46, last.total_price - 10)


async def test_the_second_account_has_to_subscribe(client, review, checks):
    signed_in = _sign_in(client, "reviewer-subscribe")
    headers = _bearer(signed_in)
    assert signed_in.json()["user"]["email"] == SUBSCRIBE_EMAIL
    assert client.get("/v1/auth/me", headers=headers).json()["locked"] is True
    assert client.get("/v1/trips", headers=headers).status_code == 403
    assert client.get("/v1/account/plan", headers=headers).json()["state"] == "new"
    checks.assert_not_awaited()


async def test_clearing_the_password_signs_the_reviewer_out(client, review, monkeypatch):
    signed_in = _sign_in(client)
    monkeypatch.setattr(settings, "review_sign_in_password", "")
    assert client.get("/v1/auth/me", headers=_bearer(signed_in)).status_code == 401
    refreshed = client.post("/v1/auth/refresh", json={"refresh_token": signed_in.json()["refresh_token"]})
    assert refreshed.status_code == 401


def test_a_malformed_request_does_not_log_the_password(client, review, caplog):
    response = client.post("/v1/auth/review", json={"password": PASSWORD})
    assert response.status_code == 422
    assert "Validation error" in caplog.text
    assert PASSWORD not in caplog.text + response.text


async def test_signing_in_again_changes_nothing(client, review, test_session, checks):
    first, second = _sign_in(client), _sign_in(client)
    assert first.json()["user"]["id"] == second.json()["user"]["id"]
    assert checks.await_count == 2
    assert (await test_session.execute(select(func.count()).select_from(Trip))).scalar_one() == 2


async def test_a_deleted_account_comes_back_whole(client, review, test_session):
    first = _sign_in(client).json()["user"]["id"]
    user = (await test_session.execute(select(User))).scalar_one()
    old_sub = user.google_sub
    await delete_user_rows(test_session, user.id)
    again = _sign_in(client)
    assert again.json()["user"]["id"] != first
    assert len(client.get("/v1/trips", headers=_bearer(again)).json()["data"]) == 2
    # A new identity, so the trial the deleted one used is not held against it.
    assert (await test_session.execute(select(User.google_sub))).scalar_one() != old_sub


async def test_examples_about_to_leave_are_replaced_and_the_reviewers_own_trips_kept(client, review, test_session):
    _sign_in(client)
    trips = (await test_session.execute(select(Trip))).scalars().all()
    for trip in trips:
        trip.depart_date = date.today() + timedelta(days=5)
    trips[0].name = "Example: my own trip"
    await test_session.commit()
    _sign_in(client)
    names = sorted((await test_session.execute(select(Trip.name))).scalars())
    assert names == ["Example: New York weekend", "Example: Week on Maui", "Example: my own trip"]


@pytest.mark.parametrize("gone", ["departed", "deleted"])
async def test_one_example_is_replaced_and_the_other_kept(client, review, test_session, checks, gone):
    _sign_in(client)
    trips = {trip.name: trip for trip in (await test_session.execute(select(Trip))).scalars()}
    new_york, maui = trips["Example: New York weekend"], trips["Example: Week on Maui"].id
    old = new_york.id
    if gone == "departed":
        new_york.depart_date = date.today() - timedelta(days=2)
    else:
        await test_session.delete(new_york)
    await test_session.commit()
    checks.reset_mock()
    _sign_in(client)
    now = {trip.name: trip for trip in (await test_session.execute(select(Trip))).scalars()}
    assert now["Example: Week on Maui"].id == maui
    assert now["Example: New York weekend"].id != old
    assert now["Example: New York weekend"].depart_date > date.today() + timedelta(days=21)
    assert checks.await_count == 1


async def test_an_admin_or_the_block_list_can_still_refuse(client, review, test_session, monkeypatch):
    _sign_in(client)
    user = (await test_session.execute(select(User))).scalar_one()
    user.approved = False
    await test_session.commit()
    refused = _sign_in(client)
    assert (refused.status_code, refused.json()["detail"]) == (403, "not_approved")
    monkeypatch.setattr(settings, "auth_blocked_emails", SUBSCRIBE_EMAIL)
    assert _sign_in(client, "reviewer-subscribe").status_code == 403


async def test_a_check_that_does_not_start_is_no_failure(client, review, checks):
    checks.side_effect = PriceCheckWorkflowStartFailed()
    assert _sign_in(client).status_code == 200


async def test_no_check_without_searches_left(client, review, checks, monkeypatch):
    monkeypatch.setattr(review_accounts, "may_start_check", AsyncMock(return_value=False))
    assert _sign_in(client).status_code == 200
    checks.assert_not_awaited()


async def test_two_first_sign_ins_at_once(client, review, test_session, monkeypatch):
    """The slower one finds the account, or the trips, made in the meantime."""
    first = _sign_in(client).json()["user"]["id"]
    find, asked = review_accounts._find, []

    async def late(db, email):
        asked.append(email)
        return None if len(asked) == 1 else await find(db, email)

    monkeypatch.setattr(review_accounts, "_find", late)
    assert _sign_in(client).json()["user"]["id"] == first

    # An account that is in the way but can't be found is a real error.
    monkeypatch.setattr(review_accounts, "_find", AsyncMock(return_value=None))
    with pytest.raises(IntegrityError):
        await review_accounts.open_review_account(test_session, EXAMPLES_EMAIL)
    await test_session.rollback()

    monkeypatch.setattr(review_accounts, "_find", find)
    for trip in (await test_session.execute(select(Trip))).scalars():
        trip.depart_date = date.today()
    await test_session.commit()
    before = (await test_session.execute(select(func.count()).select_from(PriceSnapshot))).scalar_one()
    monkeypatch.setattr(
        review_accounts, "add_example_trips", AsyncMock(side_effect=IntegrityError("trips", {}, Exception()))
    )
    assert _sign_in(client).status_code == 200
    assert (await test_session.execute(select(func.count()).select_from(PriceSnapshot))).scalar_one() == before
