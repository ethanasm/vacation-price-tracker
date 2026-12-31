"""Tests for the Resend email client."""

from datetime import UTC, datetime

import httpx
import pytest
from app.clients import email as email_module
from app.clients.email import EmailConfigError, EmailSendError, ResendClient


class _FakeResponse:
    def __init__(self, payload: dict) -> None:
        self._payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict:
        return self._payload


class _FakeAsyncClient:
    """Stands in for httpx.AsyncClient; records the POST it receives."""

    last_call: dict = {}

    def __init__(self, *_args, **_kwargs) -> None:
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return None

    async def post(self, url, json, headers):
        _FakeAsyncClient.last_call = {"url": url, "json": json, "headers": headers}
        return _FakeResponse({"id": "email-123"})


@pytest.mark.asyncio
async def test_dry_run_when_no_api_key():
    client = ResendClient(api_key="", from_address="App <a@verified.com>")
    assert client.dry_run is True
    result = await client.send(to="x@example.com", subject="Hi", html="<p>hi</p>")
    assert result == {"dry_run": True}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("contact", "reply_to"),
    [
        (" help@deploy.test ", "help@deploy.test"),
        ("", None),
        ("  ", None),
        ("help@deploy", None),
        ("help@deploy.test, other@deploy.test", None),
    ],
)
async def test_replies_go_to_the_public_contact(monkeypatch, contact, reply_to):
    monkeypatch.setattr(email_module.httpx, "AsyncClient", _FakeAsyncClient)
    monkeypatch.setattr(email_module.settings, "legal_contact_email", contact)

    await ResendClient(api_key="re_test", from_address="App <a@verified.com>").send(
        to="x@example.com", subject="Hi", html="<p>hi</p>"
    )

    assert _FakeAsyncClient.last_call["json"].get("reply_to") == reply_to


@pytest.mark.asyncio
async def test_send_posts_to_resend(monkeypatch):
    monkeypatch.setattr(email_module.httpx, "AsyncClient", _FakeAsyncClient)
    client = ResendClient(api_key="re_test", from_address="App <a@verified.com>")

    result = await client.send(
        to="x@example.com",
        subject="Hi",
        html="<p>hi</p>",
        cc=["copy@example.com"],
        headers={"List-Unsubscribe": "<https://app.test/u>"},
        idempotency_key="key-1",
    )

    assert result == {"id": "email-123"}
    call = _FakeAsyncClient.last_call
    assert call["url"] == email_module.RESEND_API_URL
    assert call["json"]["from"] == "App <a@verified.com>"
    assert call["json"]["to"] == "x@example.com"
    assert call["json"]["cc"] == ["copy@example.com"]
    assert call["json"]["headers"] == {"List-Unsubscribe": "<https://app.test/u>"}
    assert call["headers"]["Authorization"] == "Bearer re_test"
    assert call["headers"]["Idempotency-Key"] == "key-1"


class _RejectingAsyncClient(_FakeAsyncClient):
    """Resend answering 409 (idempotency-key reuse with a different payload)."""

    async def post(self, url, json, headers):  # noqa: ARG002 - stub signature
        request = httpx.Request("POST", url)
        response = httpx.Response(409, text="conflict: only x@example.com or <Y.z@mail.example> may", request=request)
        raise httpx.HTTPStatusError("conflict", request=request, response=response)


@pytest.mark.asyncio
async def test_send_rejection_carries_status_code(monkeypatch, limit_store):
    monkeypatch.setattr(email_module.httpx, "AsyncClient", _RejectingAsyncClient)
    client = ResendClient(api_key="re_test", from_address="App <a@verified.com>")

    with pytest.raises(EmailSendError) as exc_info:
        await client.send(to="x@example.com", subject="Hi", html="<p>hi</p>")

    assert exc_info.value.status_code == 409
    # Logged and shipped to Axiom, so no address: neither ours nor one Resend quotes.
    assert "@" not in str(exc_info.value)
    assert "409 conflict: only [email] or <[email]> may" in str(exc_info.value)
    assert not await limit_store.totals(f"{datetime.now(UTC):%Y-%m-%d}")


class _UnreachableAsyncClient(_FakeAsyncClient):
    async def post(self, url, json, headers):  # noqa: ARG002 - stub signature
        raise httpx.ConnectTimeout("timed out")


@pytest.mark.asyncio
async def test_unreachable_resend_names_no_recipient(monkeypatch):
    monkeypatch.setattr(email_module.httpx, "AsyncClient", _UnreachableAsyncClient)
    client = ResendClient(api_key="re_test", from_address="App <a@verified.com>")
    with pytest.raises(EmailSendError, match="^Resend request failed: timed out$") as exc_info:
        await client.send(to="x@example.com", subject="Hi", html="<p>hi</p>")
    assert exc_info.value.status_code is None


@pytest.mark.asyncio
async def test_each_recipient_counts_toward_the_resend_limits(monkeypatch, limit_store):
    monkeypatch.setattr(email_module.httpx, "AsyncClient", _FakeAsyncClient)
    client = ResendClient(api_key="re_test", from_address="App <a@verified.com>")
    await client.send(to="x@example.com", subject="Hi", html="<p>hi</p>")
    await client.send(to=["x@example.com"], cc=["y@example.com"], subject="Hi", html="<p>hi</p>")

    now = datetime.now(UTC)
    assert await limit_store.totals(f"{now:%Y-%m-%d}") == {"resend_emails_day": (3, 100)}
    assert await limit_store.totals(f"{now:%Y-%m}") == {"resend_emails_month": (3, 3000)}


@pytest.mark.asyncio
async def test_placeholder_sender_rejected_in_production(monkeypatch):
    monkeypatch.setattr(email_module.settings, "environment", "production")
    client = ResendClient(api_key="re_test", from_address="notifications@yourdomain.com")

    with pytest.raises(EmailConfigError):
        await client.send(to="x@example.com", subject="Hi", html="<p>hi</p>")


@pytest.mark.asyncio
async def test_valid_sender_allowed_in_production_dry_run(monkeypatch):
    monkeypatch.setattr(email_module.settings, "environment", "production")
    client = ResendClient(api_key="", from_address="App <a@verified.com>")
    # Valid sender + no key → dry-run marker, no exception.
    assert await client.send(to="x@example.com", subject="Hi", html="<p>hi</p>") == {
        "dry_run": True
    }


def test_an_address_across_the_cut_is_still_removed():
    text = email_module._without_addresses("x " * 245 + "john.smith@example.com")
    assert "john" not in text
    assert len(text) <= 500
