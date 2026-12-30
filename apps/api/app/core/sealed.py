"""Small values encrypted with a key derived from ``SECRET_KEY``.

``purpose`` is part of the key, so a value sealed for one use opens for no other.
"""

from __future__ import annotations

import base64
import hashlib
import json
from typing import Any

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings


def _box(purpose: str) -> Fernet:
    digest = hashlib.sha256(f"sealed:{purpose}:{settings.secret_key}".encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def seal(purpose: str, value: dict[str, Any]) -> str:
    return _box(purpose).encrypt(json.dumps(value).encode()).decode()


def unseal(purpose: str, sealed: str | None, *, max_age: int | None = None) -> dict[str, Any] | None:
    """The value, or None when it was changed, is older than ``max_age`` seconds, or the key changed."""
    if not sealed:
        return None
    try:
        return json.loads(_box(purpose).decrypt(sealed.encode(), ttl=max_age))
    except (InvalidToken, ValueError):
        return None
