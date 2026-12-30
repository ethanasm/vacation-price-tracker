"""The admin user list: who has an account, today's spend against the cap, and the approve switch."""

from __future__ import annotations

import uuid

import pytest
from app.core import spend
from app.core.config import settings
from app.core.constants import CookieNames, JWTClaims
from app.core.security import create_access_token
from app.middleware.csrf import CsrfTokenInvalid
from app.models.user import User

from tests.test_models import set_test_timestamps

ADMIN = "admin@example.com"


@pytest.fixture(autouse=True)
def _admins(monkeypatch):
    monkeypatch.setattr(settings, "admin_emails", ADMIN)


async def _user(test_session, email: str, *, approved: bool = True) -> User:
    user = User(google_sub=str(uuid.uuid4()), email=email, approved=approved)
    set_test_timestamps(user)
    test_session.add(user)
    await test_session.commit()
    await test_session.refresh(user)
    return user


def _sign_in(client, user: User) -> None:
    client.cookies.set(CookieNames.ACCESS_TOKEN, create_access_token(data={JWTClaims.SUBJECT: str(user.id)}))


async def _spend(user: User, micros: int, *, exempt: bool = False) -> None:
    with spend.bill_to(spend.Subject(user_id=str(user.id), exempt=exempt)):
        await spend.settle_paid(await spend.reserve_paid("groq", micros), micros)


async def test_lists_every_account_with_todays_spend_against_the_cap(client, test_session, monkeypatch):
    monkeypatch.setattr(settings, "groq_daily_usd_limit", 10.0)
    monkeypatch.setattr(settings, "user_daily_usd_cap", 0.5)
    monkeypatch.setattr(settings, "max_users", 10)
    monkeypatch.setattr(settings, "cost_cap_exempt_emails", ADMIN)
    monkeypatch.setattr(settings, "auth_blocked_emails", "blocked@example.com")
    admin = await _user(test_session, ADMIN)
    heavy = await _user(test_session, "heavy@example.com")
    await _user(test_session, "quiet@example.com")
    await _user(test_session, "off@example.com", approved=False)
    await _user(test_session, "blocked@example.com")
    await _spend(admin, 1_250_000, exempt=True)
    await _spend(heavy, 500_000)
    with pytest.raises(spend.DailyLimitReached):
        await spend.ensure_paid_budget(spend.Subject(user_id=str(heavy.id)))
    _sign_in(client, admin)

    response = client.get("/v1/user-access")

    assert response.status_code == 200
    body = response.json()
    assert (body["cap_usd"], body["max_users"], body["signup_requires_approval"]) == (0.5, 10, False)
    # Approved and admitted: admin, heavy, quiet. Not the one turned off or the blocked one.
    assert body["seats_used"] == 3
    assert body["spent_today_usd"] == 1.75
    rows = {row["email"]: row for row in body["users"]}
    assert list(rows) == [ADMIN, "heavy@example.com", "quiet@example.com", "off@example.com", "blocked@example.com"]
    assert rows[ADMIN] | {"id": 0, "created_at": 0} == {
        "id": 0,
        "created_at": 0,
        "email": ADMIN,
        "approved": True,
        "admitted": True,
        "exempt": True,
        "is_admin": True,
        "spent_today_usd": 1.25,
        "hit_cap_today": False,
    }
    assert (rows["heavy@example.com"]["spent_today_usd"], rows["heavy@example.com"]["hit_cap_today"]) == (0.5, True)
    assert (rows["quiet@example.com"]["spent_today_usd"], rows["quiet@example.com"]["exempt"]) == (0.0, False)
    assert rows["off@example.com"]["approved"] is False
    assert (rows["blocked@example.com"]["approved"], rows["blocked@example.com"]["admitted"]) == (True, False)


async def test_the_list_still_loads_when_the_ledger_cannot_be_read(client, test_session, monkeypatch, caplog):
    class Broken:
        async def by_user(self, _day):
            raise ConnectionError("redis down")

    monkeypatch.setattr(spend, "_ledger", Broken())
    _sign_in(client, await _user(test_session, ADMIN))

    with caplog.at_level("WARNING", logger="app.routers.user_access"):
        body = client.get("/v1/user-access").json()

    assert body["spent_today_usd"] is None
    assert [(row["spent_today_usd"], row["hit_cap_today"]) for row in body["users"]] == [(None, False)]
    assert [r.event for r in caplog.records if r.name == "app.routers.user_access"] == [
        "user_access.spend_unavailable"
    ]


@pytest.mark.parametrize("method", ["get", "patch"])
async def test_only_admins_may_use_it(client_with_csrf, test_session, method):
    other = await _user(test_session, "other@example.com")
    _sign_in(client_with_csrf, await _user(test_session, "member@example.com"))

    if method == "get":
        response = client_with_csrf.get("/v1/user-access")
    else:
        response = client_with_csrf.patch(f"/v1/user-access/{other.id}", json={"approved": False})

    assert response.status_code == 403
    await test_session.refresh(other)
    assert other.approved is True


async def test_it_needs_a_session(client):
    assert client.get("/v1/user-access").status_code == 401


async def test_turning_a_user_off_signs_them_out_and_frees_their_seat(
    client_with_csrf, test_session, monkeypatch, caplog
):
    monkeypatch.setattr(settings, "max_users", 2)
    admin = await _user(test_session, ADMIN)
    member = await _user(test_session, "member@example.com")
    _sign_in(client_with_csrf, member)
    assert client_with_csrf.get("/v1/trips").status_code == 200
    _sign_in(client_with_csrf, admin)

    with caplog.at_level("INFO", logger="app.routers.user_access"):
        response = client_with_csrf.patch(f"/v1/user-access/{member.id}", json={"approved": False})

    assert response.status_code == 200
    assert response.json()["approved"] is False
    [record] = [r for r in caplog.records if getattr(r, "event", None) == "user_access.updated"]
    assert (record.user_id, record.approved, record.admin_id) == (str(member.id), False, str(admin.id))
    assert client_with_csrf.get("/v1/user-access").json()["seats_used"] == 1
    # The member's still-valid token is refused on its next request.
    _sign_in(client_with_csrf, member)
    assert client_with_csrf.get("/v1/trips").status_code == 401

    # And approving them again lets the same token back in.
    _sign_in(client_with_csrf, admin)
    again = client_with_csrf.patch(f"/v1/user-access/{member.id}", json={"approved": True})
    assert again.json()["approved"] is True
    _sign_in(client_with_csrf, member)
    assert client_with_csrf.get("/v1/trips").status_code == 200


async def test_an_admin_cannot_turn_off_their_own_account(client_with_csrf, test_session):
    admin = await _user(test_session, ADMIN)
    _sign_in(client_with_csrf, admin)

    response = client_with_csrf.patch(f"/v1/user-access/{admin.id}", json={"approved": False})

    assert response.status_code == 400
    await test_session.refresh(admin)
    assert admin.approved is True


async def test_approving_respects_the_seat_cap(client_with_csrf, test_session, monkeypatch):
    """The global backstops are sized from MAX_USERS, so approval cannot admit past it."""
    monkeypatch.setattr(settings, "max_users", 1)
    _sign_in(client_with_csrf, await _user(test_session, ADMIN))
    waiting = await _user(test_session, "waiting@example.com", approved=False)

    refused = client_with_csrf.patch(f"/v1/user-access/{waiting.id}", json={"approved": True})

    assert refused.status_code == 409
    assert "MAX_USERS" in refused.json()["detail"]
    monkeypatch.setattr(settings, "max_users", 2)
    assert client_with_csrf.patch(f"/v1/user-access/{waiting.id}", json={"approved": True}).status_code == 200
    await test_session.refresh(waiting)
    assert waiting.approved is True


async def test_setting_the_same_state_changes_nothing(client_with_csrf, test_session, monkeypatch, caplog):
    monkeypatch.setattr(settings, "max_users", 1)  # no free seat: re-approving an approved user still passes
    _sign_in(client_with_csrf, await _user(test_session, ADMIN))
    member = await _user(test_session, "member@example.com")

    with caplog.at_level("INFO", logger="app.routers.user_access"):
        response = client_with_csrf.patch(f"/v1/user-access/{member.id}", json={"approved": True})

    assert response.status_code == 200
    assert [r for r in caplog.records if getattr(r, "event", None) == "user_access.updated"] == []


# Fixed ids only: pytest-xdist needs every worker to collect the same test names.
@pytest.mark.parametrize(
    ("target", "body", "status"),
    [
        ("c6d1bb76-5975-47c9-bcdc-e7e7e77f536a", {"approved": False}, 404),
        ("not-a-uuid", {"approved": False}, 422),
        (None, {"approved": "false"}, 422),
        (None, {}, 422),
    ],
)
async def test_bad_requests_are_rejected(client_with_csrf, test_session, target, body, status):
    _sign_in(client_with_csrf, await _user(test_session, ADMIN))
    member = await _user(test_session, "member@example.com")

    response = client_with_csrf.patch(f"/v1/user-access/{target or member.id}", json=body)

    assert response.status_code == status
    await test_session.refresh(member)
    assert member.approved is True


async def test_the_switch_needs_a_csrf_token(client, test_session):
    """It is a cookie-authenticated write, so it sits outside the CSRF-exempt /v1/admin/ prefix."""
    _sign_in(client, await _user(test_session, ADMIN))
    member = await _user(test_session, "member@example.com")

    with pytest.raises(CsrfTokenInvalid):
        client.patch(f"/v1/user-access/{member.id}", json={"approved": False})

    await test_session.refresh(member)
    assert member.approved is True


async def test_one_admin_cannot_turn_off_another(client_with_csrf, test_session, monkeypatch):
    """Admins are set in ADMIN_EMAILS; the switch cannot lock the owner out."""
    monkeypatch.setattr(settings, "admin_emails", f"{ADMIN},owner@example.com")
    _sign_in(client_with_csrf, await _user(test_session, ADMIN))
    owner = await _user(test_session, "owner@example.com")

    response = client_with_csrf.patch(f"/v1/user-access/{owner.id}", json={"approved": False})

    assert response.status_code == 400
    assert "ADMIN_EMAILS" in response.json()["detail"]
    await test_session.refresh(owner)
    assert owner.approved is True
