"""The signature Stripe and RevenueCat both put on what they send: ``t=<time>,v1=<hmac>``."""

from __future__ import annotations

import hashlib
import hmac
import time

#: Both sign every attempt anew, so this only covers clocks that differ and a slow request.
TOLERANCE_SECONDS = 300


def timestamped_signature_ok(body: bytes, header: str, secret: str) -> bool:
    """Whether ``header`` signs these exact bytes, recently. Several ``v1`` are sent while a secret is replaced."""
    parts = [part.strip().partition("=") for part in header.split(",")]
    sent_at = next((value for name, _, value in parts if name == "t"), "")
    if not secret or not sent_at.isascii() or not sent_at.isdigit():
        return False
    expected = hmac.new(secret.encode(), sent_at.encode() + b"." + body, hashlib.sha256).hexdigest().encode()
    genuine = any(hmac.compare_digest(value.encode(), expected) for name, _, value in parts if name == "v1")
    return genuine and abs(time.time() - int(sent_at)) <= TOLERANCE_SECONDS
