"""Sign in with Apple, and one account per person across Google and Apple. Apple is a fake here."""

from __future__ import annotations

import base64
import time
import uuid
from dataclasses import replace
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlparse

import app.routers.auth as auth_module
import httpx
import jwt
import pytest
from app.core import apple_auth
from app.core.config import settings
from app.core.constants import CookieNames
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.core.google_verify import GoogleIdentity
from app.models.feature_flag import FeatureFlag
from app.models.subscription import UsedTrial
from app.models.user import User
from app.routers import apple_auth as apple_router
from app.services import account_deletion, accounts, sign_in
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat
from sqlalchemy import func, select

from tests.test_models import set_test_timestamps

KEY = ec.generate_private_key(ec.SECP256R1())
PEM = KEY.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()).decode()
HIDDEN = "abc123@privaterelay.appleid.com"


@pytest.fixture
def apple(monkeypatch):
    """Apple's servers: hand out ``claims`` for any code, and record what was asked."""
    monkeypatch.setattr(settings, "apple_team_id", "TEAM")
    monkeypatch.setattr(settings, "apple_key_id", "KEYID")
    monkeypatch.setattr(settings, "apple_private_key", base64.b64encode(PEM.encode()).decode())
    fake = SimpleNamespace(claims={"sub": "apple-1", "email": HIDDEN, "email_verified": "true"}, asked=[], answer=None)

    def answer(request: httpx.Request) -> httpx.Response:
        form = {key: value[0] for key, value in parse_qs(request.content.decode()).items()}
        fake.asked.append((request.url.path, form))
        if fake.answer is not None:
            return fake.answer
        base = {"iss": apple_auth.ISSUER, "aud": form["client_id"], "exp": int(time.time()) + 60}
        token = jwt.encode(base | fake.claims, "x" * 32, algorithm="HS256")
        return httpx.Response(200, json={"id_token": token, "refresh_token": f"refresh-{form['client_id']}"})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        apple_auth.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(answer), **kw)
    )
    return fake


@pytest.fixture
def web(client):
    """The browser. Apple's state cookie is Secure, so it needs https."""
    client.base_url = "https://testserver"
    return client


async def _user(session, **fields) -> User:
    user = User(**({"email": "me@example.com"} | fields))
    set_test_timestamps(user)
    session.add(user)
    await session.commit()
    return user


async def _users(session) -> int:
    return (await session.execute(select(func.count()).select_from(User))).scalar_one()


def _google(monkeypatch, sub: str, email: str, hd: str | None = None) -> None:
    """Google's answer, on the website and in the app. ``hd`` marks a work or school account."""
    info = {"sub": sub, "email": email, "email_verified": True} | ({"hd": hd} if hd else {})
    monkeypatch.setattr(
        auth_module.oauth.google, "authorize_access_token", AsyncMock(return_value={"userinfo": info})
    )

    async def redirect(_request, _uri):
        return auth_module.RedirectResponse("https://accounts.google.com/")

    monkeypatch.setattr(auth_module.oauth.google, "authorize_redirect", redirect)
    monkeypatch.setattr(settings, "google_oauth_mobile_audiences", "ios")
    monkeypatch.setattr(auth_module, "verify_google_id_token", lambda _token, _aud: GoogleIdentity(sub, email, True, bool(hd)))


def _web_apple(web, apple, **form):
    """Go to Apple and come back."""
    start = web.get("/v1/auth/apple/start", follow_redirects=False)
    sent = {key: value[0] for key, value in parse_qs(urlparse(start.headers["location"]).query).items()}
    apple.claims["nonce"] = sent["nonce"]
    # Browsers leave Lax cookies out of Apple's cross-site post.
    held = [cookie for cookie in web.cookies.jar if cookie.name != apple_router.STATE_COOKIE]
    for cookie in held:
        web.cookies.delete(cookie.name, domain=cookie.domain, path=cookie.path)
    answer = web.post(
        "/v1/auth/apple/callback", data={"state": sent["state"], "code": "c"} | form, follow_redirects=False
    )
    set_now = {cookie.name for cookie in web.cookies.jar}
    for cookie in held:
        if cookie.name not in set_now:
            web.cookies.jar.set_cookie(cookie)
    return answer


# --- Set up or not -------------------------------------------------------------------


def test_everything_is_off_without_a_key(client, monkeypatch):
    assert client.get("/v1/auth/options").json() == {"apple": False, "review": False, "journeys_v2": False}
    assert client.get("/v1/auth/apple/start").status_code == 404
    monkeypatch.setattr(settings, "apple_team_id", "TEAM")
    monkeypatch.setattr(settings, "apple_key_id", "KEYID")
    monkeypatch.setattr(settings, "apple_private_key", "not a key")
    assert client.get("/v1/auth/options").json() == {"apple": False, "review": False, "journeys_v2": False}
    with pytest.raises(apple_auth.AppleSignInError):
        apple_auth.client_secret("client")


async def test_the_sign_in_screens_learn_which_design_is_on(client, test_session):
    await set_feature_flag(test_session, FeatureFlags.JOURNEYS_V2, True)
    assert client.get("/v1/auth/options").json()["journeys_v2"] is True


def test_the_key_can_be_pasted_with_escaped_newlines(client, apple, monkeypatch):
    monkeypatch.setattr(settings, "apple_private_key", PEM.replace("\n", "\\n"))
    assert client.get("/v1/auth/options").json() == {"apple": True, "review": False, "journeys_v2": False}
    secret = apple_auth.client_secret("client")
    claims = jwt.decode(secret, KEY.public_key(), algorithms=["ES256"], audience=apple_auth.ISSUER)
    assert (claims["iss"], claims["sub"], jwt.get_unverified_header(secret)["kid"]) == ("TEAM", "client", "KEYID")


# --- Website -------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_apple_account_signs_in_and_keeps_its_token(web, apple, test_session):
    user = await _user(test_session, apple_sub="apple-1")
    response = _web_apple(web, apple)
    assert response.status_code == 303
    assert response.headers["location"].endswith("/trips")
    assert CookieNames.ACCESS_TOKEN in response.headers["set-cookie"]
    path, form = apple.asked[0]
    assert (path, form["client_id"]) == ("/auth/token", settings.apple_web_client_id)
    assert form["redirect_uri"].endswith("/v1/auth/apple/callback")
    await test_session.refresh(user)
    assert user.apple_tokens and "refresh" not in user.apple_tokens


@pytest.mark.asyncio
async def test_the_same_verified_email_is_the_same_account(web, apple, test_session, monkeypatch):
    google_first = await _user(test_session, google_sub="g-1")
    apple.claims |= {"email": "Me@Example.com"}
    assert _web_apple(web, apple).headers["location"].endswith("/trips")
    await test_session.refresh(google_first)
    assert google_first.apple_sub == "apple-1"

    apple_first = await _user(test_session, email="two@gmail.com", apple_sub="apple-2")
    _google(monkeypatch, "g-2", "Two@Gmail.com")
    assert web.get("/v1/auth/google/callback", follow_redirects=False).headers["location"].endswith("/trips")
    await test_session.refresh(apple_first)
    assert apple_first.google_sub == "g-2"
    assert await _users(test_session) == 2


GOOGLE_ADDRESSES = [
    ("me@gmail.com", None, True),
    ("me@work.example", "work.example", True),
    ("me@yahoo.com", None, False),
    ("me@gmail.com.example", None, False),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("email", "hd", "opens"), GOOGLE_ADDRESSES)
@pytest.mark.parametrize("surface", ["web", "app", "old app"])
async def test_google_opens_an_account_by_email_only_for_addresses_it_hosts(
    web, apple, test_session, monkeypatch, email, hd, opens, surface
):
    user = await _user(test_session, email=email, apple_sub="apple-1")
    _google(monkeypatch, "g-1", email, hd)
    if surface == "web":
        response = web.get("/v1/auth/google/callback", follow_redirects=False)
        assert response.headers["location"].endswith("/trips" if opens else "/access-denied?reason=in-use")
        assert (CookieNames.ACCESS_TOKEN in response.headers.get("set-cookie", "")) is opens
    else:
        response = web.post("/v1/auth/mobile-token", json={"id_token": "t", "ask_new": surface == "app"})
        assert response.status_code == (200 if opens else 403)
        assert opens or response.json()["detail"] == "sign_in_in_use"
    await test_session.refresh(user)
    assert (user.google_sub, user.apple_sub) == ("g-1" if opens else None, "apple-1")
    assert await _users(test_session) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("email", ["me@gmail.com", "me@yahoo.com"])
async def test_an_account_with_both_sign_ins_opens_with_either(web, apple, test_session, monkeypatch, email):
    """Known accounts are found by Google's and Apple's own ids, whatever the address."""
    user = await _user(test_session, email=email, google_sub="g-1", apple_sub="apple-1")
    _google(monkeypatch, "g-1", email)
    assert web.get("/v1/auth/google/callback", follow_redirects=False).headers["location"].endswith("/trips")
    assert _web_apple(web, apple).headers["location"].endswith("/trips")
    for path, body in (("mobile-token", {"id_token": "t", "ask_new": True}), ("apple/mobile-token", {"code": "c"})):
        assert web.post(f"/v1/auth/{path}", json=body).json()["user"]["id"] == str(user.id)
    await test_session.refresh(user)
    assert (user.google_sub, user.apple_sub) == ("g-1", "apple-1")
    assert await _users(test_session) == 1


def _marks(caplog) -> dict[tuple[str, str | None], bool | None]:
    """Each finished sign-in's log line, and its ``free`` mark."""
    lines = [r for r in caplog.records if getattr(r, "event", "").endswith(".success")]
    assert not any("@" in str(vars(line)) for line in lines)
    return {(line.event, getattr(line, "provider", None)): getattr(line, "free", None) for line in lines}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("setting", "free_access", "mark"),
    [
        (None, False, None),
        (None, True, True),
        ("free_access_emails", False, True),
        ("cost_cap_exempt_emails", False, True),
        ("test_account_emails", False, True),
    ],
)
async def test_sign_ins_that_are_not_a_customers_are_marked_in_the_logs(
    web, apple, test_session, monkeypatch, caplog, setting, free_access, mark
):
    caplog.set_level("INFO")
    await _user(test_session, email="Me@gmail.com", google_sub="g-1", apple_sub="apple-1", free_access=free_access)
    if setting:
        monkeypatch.setattr(settings, setting, "other@example.com, ME@Gmail.com")
    _google(monkeypatch, "g-1", "me@gmail.com")
    web.get("/v1/auth/google/callback", follow_redirects=False)
    _web_apple(web, apple)
    web.post("/v1/auth/mobile-token", json={"id_token": "t", "ask_new": True})
    web.post("/v1/auth/apple/mobile-token", json={"code": "c"})
    assert _marks(caplog) == {
        ("auth.google.success", None): mark,
        ("auth.apple.success", None): mark,
        ("auth.mobile.success", "google"): mark,
        ("auth.mobile.success", "apple"): mark,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(("listed", "mark"), [("", None), ("me@example.com", True)])
async def test_a_new_test_account_is_marked_and_still_has_to_pay(web, apple, test_session, monkeypatch, caplog, listed, mark):
    test_session.add(FeatureFlag(name="subscriptions", description="", enabled=True))
    await test_session.commit()
    monkeypatch.setattr(settings, "test_account_emails", listed)
    caplog.set_level("INFO")
    apple.claims |= {"email": "me@example.com"}
    assert web.post("/v1/auth/apple/mobile-token", json={"code": "c"}).status_code == 200
    assert _marks(caplog) == {("auth.mobile.success", "apple"): mark}
    user = (await test_session.execute(select(User))).scalar_one()
    assert (await accounts.load_account(test_session, user.id)).state == "new"


@pytest.mark.asyncio
async def test_a_hidden_apple_address_makes_its_own_account(web, apple, test_session, monkeypatch):
    user = await _user(test_session, google_sub="g-1")
    assert _web_apple(web, apple).headers["location"].endswith("/trips")
    _google(monkeypatch, "g-1", "me@example.com")
    assert web.get("/v1/auth/google/callback", follow_redirects=False).headers["location"].endswith("/trips")
    await test_session.refresh(user)
    assert user.apple_sub is None
    assert await _users(test_session) == 2


@pytest.mark.asyncio
async def test_an_unverified_email_opens_nothing(web, apple, test_session):
    await _user(test_session, google_sub="g-1")
    apple.claims |= {"email": "me@example.com", "email_verified": False}
    refused = _web_apple(web, apple)
    assert "/access-denied" in refused.headers["location"]
    assert CookieNames.ACCESS_TOKEN not in refused.headers.get("set-cookie", "")
    assert await _users(test_session) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "email", "hosted", "comes_in"),
    [
        ("apple", "me@example.com", False, True),
        ("google", "me@gmail.com", False, True),
        ("google", "me@example.com", True, True),
        ("google", "me@example.com", False, False),
    ],
)
async def test_an_email_that_never_pays_must_be_proven(test_session, monkeypatch, provider, email, hosted, comes_in):
    monkeypatch.setattr(settings, "free_access_emails", email)
    identity = sign_in.Identity(provider, "sub-1", email, True, google_hosted=hosted)
    if comes_in:
        assert (await sign_in.sign_in(test_session, identity)).email == email
    else:
        with pytest.raises(sign_in.SignInRefused, match="denied"):
            await sign_in.sign_in(test_session, identity)


@pytest.mark.asyncio
async def test_an_address_with_another_apple_sign_in_is_refused(web, apple, test_session):
    await _user(test_session, apple_sub="someone-else")
    apple.claims |= {"email": "me@example.com"}
    assert _web_apple(web, apple).headers["location"].endswith("/access-denied?reason=in-use")


@pytest.mark.asyncio
async def test_answers_this_browser_did_not_start_are_refused(web, apple, test_session):
    assert _web_apple(web, apple, state="other").headers["location"].endswith("/?error=apple")
    web.cookies.clear()
    lost = web.post("/v1/auth/apple/callback", data={"state": "s", "code": "c"}, follow_redirects=False)
    assert lost.headers["location"].endswith("/?error=apple")
    assert apple.asked == []
    cancelled = _web_apple(web, apple, error="user_cancelled_authorize")
    assert cancelled.headers["location"] == f"{settings.frontend_url}/"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(400, json={"error": "invalid_grant"}),
        httpx.Response(400, json={"error": "invalid_client"}),
        httpx.Response(502, text="<html>"),
        httpx.Response(200, json={}),
    ],
)
async def test_apple_failing_sends_people_back(web, apple, answer):
    apple.answer = answer
    assert _web_apple(web, apple).headers["location"].endswith("/?error=apple")


@pytest.mark.asyncio
@pytest.mark.parametrize("claims", [{"nonce": "another"}, {"sub": ""}, {"iss": "https://example.com"}])
async def test_an_identity_that_does_not_fit_is_refused(apple, claims):
    apple.claims |= {"nonce": "mine"} | claims
    with pytest.raises(apple_auth.AppleSignInError):
        await apple_auth.exchange_code("c", client_id="client", nonce="mine")


# --- First sign-ins --------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["apple", "google"])
async def test_a_first_sign_in_on_the_website_makes_the_account_and_carries_on(
    web, apple, test_session, monkeypatch, provider
):
    if provider == "apple":
        response = _web_apple(web, apple)
    else:
        _google(monkeypatch, "g-1", "new@gmail.com")
        response = web.get("/v1/auth/google/callback", follow_redirects=False)
    assert response.headers["location"].endswith("/trips")
    assert CookieNames.ACCESS_TOKEN in response.headers["set-cookie"]
    user = (await test_session.execute(select(User))).scalar_one()
    if provider == "apple":
        assert (user.apple_sub, user.google_sub, user.email) == ("apple-1", None, HIDDEN)
        assert user.apple_tokens
    else:
        assert (user.apple_sub, user.google_sub, user.email) == (None, "g-1", "new@gmail.com")


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["apple", "google"])
@pytest.mark.parametrize("surface", ["web", "app"])
@pytest.mark.parametrize("closed", ["allowlist", "blocked", "full"])
async def test_a_first_sign_in_that_may_not_come_in_makes_no_account(
    web, apple, test_session, monkeypatch, provider, surface, closed
):
    email = "stranger@gmail.com"
    apple.claims |= {"email": email}
    _google(monkeypatch, "g-9", email)
    if closed == "allowlist":
        monkeypatch.setattr(settings, "auth_allowed_emails", "me@example.com")
    elif closed == "blocked":
        monkeypatch.setattr(settings, "auth_blocked_emails", email)
    else:
        monkeypatch.setattr(settings, "max_users", 0)
    if surface == "web":
        if provider == "apple":
            response = _web_apple(web, apple)
        else:
            response = web.get("/v1/auth/google/callback", follow_redirects=False)
        assert response.headers["location"].endswith("/access-denied" + ("?reason=full" if closed == "full" else ""))
        assert CookieNames.ACCESS_TOKEN not in response.headers.get("set-cookie", "")
    else:
        path, body = ("apple/mobile-token", {"code": "c"}) if provider == "apple" else ("mobile-token", {"id_token": "t"})
        response = web.post(f"/v1/auth/{path}", json=body)
        detail = "signups_full" if closed == "full" else "access_denied"
        assert (response.status_code, response.json()["detail"]) == (403, detail)
    assert await _users(test_session) == 0


@pytest.mark.asyncio
async def test_a_known_person_needs_no_email_from_apple(web, apple, test_session):
    apple.claims = {"sub": "apple-1"}
    assert _web_apple(web, apple).headers["location"].endswith("/access-denied")
    assert await _users(test_session) == 0
    await _user(test_session, apple_sub="apple-1")
    assert _web_apple(web, apple).headers["location"].endswith("/trips")


@pytest.mark.asyncio
async def test_two_sign_ins_at_once_make_one_account(apple, test_session, monkeypatch):
    identity = sign_in.Identity("apple", "apple-1", HIDDEN, True)
    first = await _user(test_session, email=HIDDEN, apple_sub="apple-1")
    await _user(test_session, google_sub="g-1")
    first_id, by_sub, asked = first.id, sign_in._by_sub, []

    async def not_yet(db, who):
        asked.append(who)
        return None if len(asked) == 1 else await by_sub(db, who)

    monkeypatch.setattr(sign_in, "_by_sub", not_yet)
    assert (await sign_in.sign_in(test_session, replace(identity, email="x@example.com"))).id == first_id
    asked.clear()
    with pytest.raises(sign_in.SignInRefused):
        await sign_in.sign_in(test_session, replace(identity, email="me@example.com"))
    asked.clear()
    # An address nobody checked, which an account already has.
    with pytest.raises(sign_in.SignInRefused):
        await sign_in.sign_in(test_session, sign_in.Identity("google", "g-9", "me@example.com", None))


# --- iPhone app ------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_first_apple_sign_in_in_the_app_makes_the_account(client, apple, test_session):
    created = client.post("/v1/auth/apple/mobile-token", json={"code": "c"})
    assert created.status_code == 200
    assert created.json()["user"]["sign_in_methods"] == ["apple"]
    assert apple.asked[0][1]["client_id"] == settings.apple_app_client_id
    again = client.post("/v1/auth/apple/mobile-token", json={"code": "c"})
    assert again.json()["user"]["id"] == created.json()["user"]["id"]
    assert await _users(test_session) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("extra", [{}, {"ask_new": True}])
async def test_a_first_google_sign_in_in_the_app_makes_the_account(client, apple, test_session, monkeypatch, extra):
    """0.9.0 and 0.10.0 send ``ask_new``: they get their session too, never the old question."""
    _google(monkeypatch, "g-1", "new@example.com")
    created = client.post("/v1/auth/mobile-token", json={"id_token": "t"} | extra)
    assert (created.status_code, created.json()["user"]["email"]) == (200, "new@example.com")
    assert await _users(test_session) == 1


@pytest.mark.asyncio
async def test_the_app_hears_what_went_wrong(client, apple, test_session, monkeypatch):
    apple.answer = httpx.Response(400, json={"error": "invalid_grant"})
    assert client.post("/v1/auth/apple/mobile-token", json={"code": "c"}).status_code == 401
    apple.answer = httpx.Response(400, json={"error": "invalid_client"})
    assert client.post("/v1/auth/apple/mobile-token", json={"code": "c"}).status_code == 500
    apple.answer = None
    monkeypatch.setattr(settings, "max_users", 0)
    full = client.post("/v1/auth/apple/mobile-token", json={"code": "c"})
    assert (full.status_code, full.json()["detail"]) == (403, "signups_full")


# --- Trials and deletion -----------------------------------------------------------------


@pytest.mark.asyncio
async def test_linking_marks_the_trial_used_for_both(client, apple, test_session):
    user = await _user(test_session, google_sub="g-1")
    await accounts.remember_trial(test_session, user, datetime.now(UTC))
    await test_session.commit()
    apple.claims |= {"email": "me@example.com"}
    assert client.post("/v1/auth/apple/mobile-token", json={"code": "c"}).status_code == 200
    assert (await test_session.execute(select(func.count()).select_from(UsedTrial))).scalar_one() == 2


@pytest.mark.asyncio
async def test_deleting_an_account_revokes_apple_for_each_client(apple, test_session, monkeypatch):
    monkeypatch.setattr(account_deletion, "purge_user_redis", AsyncMock(return_value=None))
    tokens = apple_auth.keep_token(None, "web", "one")
    tokens = apple_auth.keep_token(tokens, "app", "two")
    assert apple_auth.keep_token(tokens, "app", None) == tokens
    user = await _user(test_session, apple_sub="apple-1", apple_tokens=tokens)
    await account_deletion.delete_account(test_session, user.id)
    revoked = {(form["client_id"], form["token"]) for path, form in apple.asked if path == "/auth/revoke"}
    assert revoked == {("web", "one"), ("app", "two")}


@pytest.mark.asyncio
async def test_a_failed_revoke_never_stops_the_deletion(apple):
    user_id = str(uuid.uuid4())
    assert await apple_auth.revoke(None, user_id) is False
    apple.answer = httpx.Response(500)
    assert await apple_auth.revoke(apple_auth.keep_token(None, "web", "one"), user_id) is False


@pytest.mark.asyncio
@pytest.mark.parametrize(("claim", "private"), [("true", True), (True, True), ("false", False), (None, False)])
async def test_apple_says_whether_the_address_is_hidden(apple, claim, private):
    apple.claims |= {"is_private_email": claim}
    found = await apple_auth.exchange_code("code", client_id=settings.apple_app_client_id)
    assert found.is_private is private
