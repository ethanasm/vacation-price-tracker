"""Pinpoints' server, told when a VPT plan that included Pinpoints Pro ends early, or will now end sooner. Off with the link (``core.pinpoints``)."""

from __future__ import annotations

import asyncio
import logging

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

PATH = "/internal/v1/vpt-entitlement-revoked"
TIMEOUT_SECONDS = 10.0
#: Seconds to wait before each try. A restart loses the rest, and Pinpoints asks by itself within a day.
TRIES_AFTER = (0, 5, 60, 300)

#: The event loop keeps no reference to a task, so a running one is held here.
_sending: set[asyncio.Task[None]] = set()


def tell_ended(email_hash: str, revoked_at: int, access_until: int | None = None) -> None:
    """``access_until`` is the sooner end of what still runs, and None when nothing does.

    Send it in the background, so that no webhook, sign-in or deletion waits for it or fails with it.
    """
    body: dict[str, str | int] = {"email_hash": email_hash, "revoked_at": revoked_at}
    if access_until is not None:
        body["access_until"] = access_until
    task = asyncio.create_task(_send(body))
    _sending.add(task)
    task.add_done_callback(_sending.discard)


async def _send(body: dict[str, str | int]) -> None:
    status, still_runs = None, "access_until" in body
    for wait in TRIES_AFTER:
        await asyncio.sleep(wait)
        status = await _post(body)
        if status == 200:
            logger.info("Told Pinpoints that a plan ended early", extra={"event": "bundle.revoked.sent", "still_runs": still_runs})
            return
        if status is not None and status < 500 and status not in (408, 429):
            break
    # Never the hash: it stands for an address.
    logger.warning("Pinpoints was not told that a plan ended early", extra={"event": "bundle.revoked.failed", "status": status, "still_runs": still_runs})


async def _post(body: dict[str, str | int]) -> int | None:
    """The answer's status, or None without an answer."""
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            answer = await client.post(
                f"{settings.pinpoints_url.rstrip('/')}{PATH}",
                headers={"Authorization": f"Bearer {settings.pinpoints_token}"},
                json=body,
            )
    except (httpx.HTTPError, httpx.InvalidURL):
        return None
    return answer.status_code
