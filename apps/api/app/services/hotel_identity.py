"""Which property a hotel is, so a namesake never stands in for it.

Two hotels can share a name, so a hotel from SearchApi is told apart by Google's number for the property.
Its ``property_token`` carries that number but is not an identity by itself: the same hotel comes with a
shorter or a longer token from one search to the next (measured 2026-12-29: 156 properties in 9 searches, 8 of
them under two tokens, one number each).

The key goes wherever a hotel's ``stable_key`` does: picks, removed hotels and purchases.
"""

import base64
import binascii
import hashlib
import logging
import re
import uuid
from functools import lru_cache

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.price_snapshot import PriceSnapshot
from app.models.trip_prefs import TripHotelPrefs
from app.models.week_comparison import WeekComparison

logger = logging.getLogger(__name__)

SEARCHAPI = "searchapi"
#: Marks a key made from a property's number. ``h1:`` is a name alone: sources before SearchApi, and made-up prices.
PROPERTY = "h2:"
NAME = "h1:"
#: The newest checks read to learn which property a pick saved by name meant.
_CHECKS_READ = 60


def hotel_name_key(name: str) -> str | None:
    """``h1:`` + the hotel name lowercased, trimmed and whitespace-collapsed."""
    plain = " ".join(name.split()).lower()
    return f"{NAME}{plain}" if plain else None


def _varint(data: bytes, at: int) -> tuple[int, int]:
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, at
        shift += 7


def _as_varint(value: int) -> bytes:
    out = bytearray()
    while value > 0x7F:
        out.append(value & 0x7F | 0x80)
        value >>= 7
    return bytes([*out, value])


def _fields(data: bytes) -> list[tuple[int, int | bytes]]:
    """A protobuf message's fields, for the two kinds a token has: numbers and bytes."""
    found: list[tuple[int, int | bytes]] = []
    at = 0
    while at < len(data):
        tag, at = _varint(data, at)
        value, at = _varint(data, at)
        if tag & 7 == 0:
            found.append((tag >> 3, value))
        elif tag & 7 == 2 and at + value <= len(data):
            found.append((tag >> 3, data[at : at + value]))
            at += value
        else:
            raise ValueError("not a property token")
    return found


@lru_cache(maxsize=4096)
def _property_number(token: str) -> str | None:
    """The one number inside a hotel's token, or None when it isn't built as the ones we know."""
    try:
        outer = _fields(base64.b64decode(token + "=" * (-len(token) % 4), altchars=b"-_", validate=True))
        [inner] = [value for field, value in outer if field == 1 and isinstance(value, bytes)]
        [(field, number)] = [(field, value) for field, value in _fields(inner) if isinstance(value, int)]
    except (binascii.Error, ValueError, IndexError):
        return None
    return f"{field}.{number}"


def property_key(token: str) -> str:
    """The property's key. A token that can't be read is its own, so a pick may go missing but never change."""
    own = token if len(token) <= 200 else hashlib.sha256(token.encode()).hexdigest()
    return f"{PROPERTY}{_property_number(token) or own}"


def property_token(key: str) -> str | None:
    """A token SearchApi takes for the property a key names, or None for a key made from a name.

    A hotel's shorter token holds its number and nothing else, so it can be written again (all 40 seen in 11
    saved searches, and asked for once on 2027-01-01).
    """
    if not key.startswith(PROPERTY):
        return None
    own = key.removeprefix(PROPERTY)
    if re.fullmatch(r"[0-9a-f]{64}", own):
        return None  # Too long a token to keep: only its hash is known.
    if (numbered := re.fullmatch(r"1\.([0-9]+)", own)) is None:
        # Any other number is no hotel's. What isn't a number is a token we couldn't read.
        return None if re.fullmatch(r"[0-9]+\.[0-9]+", own) else own or None
    number = b"\x08" + _as_varint(int(numbered[1]))
    whole = b"\x0a" + _as_varint(len(number)) + number + b"\x10\x01"
    return base64.urlsafe_b64encode(whole).decode().rstrip("=")


def readable(token: str) -> bool:
    return _property_number(token) is not None


def same_hotel(stable_key: str | None, key: str, name: str) -> bool:
    """Whether an offer is the hotel saved as ``key`` and ``name``.

    Checks from before SearchApi know a hotel by its name alone, so those go by name. A hotel saved by name
    alone is none of the properties we can tell apart: which one was meant isn't known.
    """
    if stable_key is None:
        return False
    return stable_key == key or (stable_key.startswith(NAME) and stable_key == hotel_name_key(name))


async def _named_in_checks(session: AsyncSession, trip_id: uuid.UUID, name_key: str) -> set[str]:
    """The properties the trip's newest checks listed under a name. Stops at two."""
    found: set[str] = set()
    # The hotels alone, one check at a time: a whole check is large.
    checks = await session.stream_scalars(
        select(PriceSnapshot.raw_data["hotels"]["data"])  # type: ignore[index]
        .where(PriceSnapshot.trip_id == trip_id)
        .order_by(PriceSnapshot.created_at.desc())
        .limit(_CHECKS_READ)
    )
    async for hotels in checks:
        for item in hotels if isinstance(hotels, list) else []:
            if not isinstance(item, dict) or item.get("provider") != SEARCHAPI or not item.get("id"):
                continue
            if hotel_name_key(str(item.get("name") or "")) == name_key:
                found.add(property_key(str(item["id"])))
        if len(found) > 1:
            break
    await checks.close()
    return found


async def adopt_named_picks(session: AsyncSession) -> int:
    """Give each pick saved by name its property, when the trip's checks listed just one by that name. Commits.

    Runs when the API starts. One left by name has no price until the user picks again. That goes for the hotel of
    a date comparison too: it was never picked from a check, so the one a check lists may be its namesake.

    Checks from before SearchApi can't tell two hotels apart, so they don't count against the one property found.
    A pick made from those could still be a namesake's. Leaving all of them without a price would be worse.
    """
    picks = (
        await session.execute(
            select(TripHotelPrefs.trip_id, TripHotelPrefs.picked_hotel_key)
            .where(TripHotelPrefs.picked_hotel_key.startswith(NAME))  # type: ignore[union-attr]
            .order_by(TripHotelPrefs.trip_id)
        )
    ).all()
    if not picks:
        return 0
    compared = {trip_id for trips in await session.scalars(select(WeekComparison.trips)) for trip_id in trips.values()}
    adopted = 0
    for trip_id, name_key in picks:
        keys = set() if str(trip_id) in compared else await _named_in_checks(session, trip_id, name_key)
        if len(keys) == 1:
            await session.execute(
                update(TripHotelPrefs)
                .where(TripHotelPrefs.trip_id == trip_id, TripHotelPrefs.picked_hotel_key == name_key)
                .values(picked_hotel_key=keys.pop())
            )
            adopted += 1
        await session.commit()
    logger.info(
        "Gave hotel picks their property",
        extra={"event": "hotels.picks_adopted", "count": adopted, "left": len(picks) - adopted},
    )
    return adopted
