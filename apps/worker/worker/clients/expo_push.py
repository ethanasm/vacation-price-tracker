"""Expo push-notification client.

A thin async wrapper over Expo's push API
(https://docs.expo.dev/push-notifications/sending-notifications/) built on
``httpx`` — the same transport the API's Resend client uses. Expo's endpoint is
unauthenticated for tokens minted by the project; it accepts a JSON array of
messages and returns a ``data`` array of per-message tickets.
"""

import asyncio
import logging
from typing import NotRequired, TypedDict

import httpx

logger = logging.getLogger(__name__)

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
DEFAULT_TIMEOUT_SECONDS = 15.0


class ExpoPushError(Exception):
    """Expo refused the send, or never got it. Nothing went out."""


class ExpoPushUnanswered(ExpoPushError):
    """The send reached Expo, or may have, and no readable answer came back. It may have gone out."""


class ExpoPushMessage(TypedDict):
    to: str
    title: str
    body: str
    data: dict
    # iOS is silent when sound is omitted.
    sound: NotRequired[str]
    priority: NotRequired[str]
    # Android only. Expo drops a push naming a channel the device doesn't have.
    channelId: NotRequired[str]
    categoryId: NotRequired[str]


class ExpoPushClient:
    """Sends push notifications via the Expo push service."""

    def __init__(self, timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS) -> None:
        self._seconds = timeout_seconds
        # Connecting gives up well before the whole send does, so an unreachable Expo reads as not sent.
        self._steps = httpx.Timeout(timeout_seconds, connect=timeout_seconds / 3)

    async def send(self, messages: list[ExpoPushMessage]) -> list[dict]:
        """POST a batch of push messages. Returns Expo's per-message tickets.

        An empty list is a no-op (returns ``[]`` without a network call). Raises
        ``ExpoPushError`` when nothing went out and ``ExpoPushUnanswered`` when that
        can't be known. Takes at most the client's timeout, all steps together.
        """
        if not messages:
            return []
        try:
            async with asyncio.timeout(self._seconds), httpx.AsyncClient(timeout=self._steps) as client:
                response = await client.post(
                    EXPO_PUSH_URL,
                    json=list(messages),
                    headers={
                        "Accept": "application/json",
                        "Content-Type": "application/json",
                    },
                )
                response.raise_for_status()
                payload = response.json()
        except (httpx.HTTPStatusError, httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as exc:
            if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in (502, 504):
                # A gateway gave up on Expo, which may have taken the messages.
                raise ExpoPushUnanswered(f"Expo push got no answer: {exc}") from exc
            raise ExpoPushError(f"Expo push request failed: {exc}") from exc
        except (httpx.HTTPError, TimeoutError, ValueError) as exc:
            raise ExpoPushUnanswered(f"Expo push got no answer: {type(exc).__name__}") from exc
        tickets = payload.get("data", []) if isinstance(payload, dict) else []
        return tickets
