"""Which property a hotel is, so a namesake never stands in for it.

Two hotels can share a name, so a hotel from SearchApi is told apart by Google's number for the property.
Its ``property_token`` carries that number but is not an identity by itself: the same hotel comes with a
shorter or a longer token from one search to the next (measured 2026-12-29: 156 properties in 9 searches, 8 of
them under two tokens, one number each).

The key goes wherever a hotel's ``stable_key`` does: picks, removed hotels and purchases.
"""

import base64
import binascii
import logging
from functools import lru_cache

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.price_snapshot import PriceSnapshot
from app.models.trip_prefs import TripHotelPrefs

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
def _property_numbers(token: str) -> str | None:
    """The numbers inside a token, or None when it isn't built as the ones we know."""
    try:
        outer = _fields(base64.b64decode(token + "=" * (-len(token) % 4), altchars=b"-_", validate=True))
        [inner] = [value for field, value in outer if field == 1 and isinstance(value, bytes)]
        numbers = [f"{field}.{value}" for field, value in _fields(inner) if isinstance(value, int)]
    except (binascii.Error, ValueError, IndexError):
        return None
    return "-".join(numbers) or None


def property_key(token: str) -> str:
    """The property's key. A token that can't be read is its own, so a pick may go missing but never change."""
    return f"{PROPERTY}{_property_numbers(token) or token}"[:300]


def readable(token: str) -> bool:
    return _property_numbers(token) is not None


def same_hotel(stable_key: str | None, key: str, name: str) -> bool:
    """Whether an offer is the hotel saved as ``key`` and ``name``.

    Checks from before SearchApi know a hotel by its name alone, so those go by name. A hotel saved by name
    alone is none of the properties we can tell apart: which one was meant isn't known.
    """
    if stable_key is None:
        return False
    return stable_key == key or (stable_key.startswith(NAME) and stable_key == hotel_name_key(name))


def _listed(raw: object) -> list[dict]:
    """The hotels from SearchApi in a saved check."""
    section = raw.get("hotels") if isinstance(raw, dict) else None
    items = section.get("data") if isinstance(section, dict) else None
    hotels = [item for item in items or [] if isinstance(item, dict)] if isinstance(items, list) else []
    return [item for item in hotels if item.get("provider") == SEARCHAPI and item.get("id")]


async def adopt_named_picks(session: AsyncSession) -> int:
    """Give each pick saved by name its property, when every check of the trip listed just one by that name. Commits.

    Runs when the API starts. One left by name has no price until the user picks again.
    """
    picks = (
        await session.execute(
            select(TripHotelPrefs.trip_id, TripHotelPrefs.picked_hotel_key).where(
                TripHotelPrefs.picked_hotel_key.startswith(NAME)  # type: ignore[union-attr]
            )
        )
    ).all()
    adopted = 0
    for trip_id, name_key in picks:
        checks = await session.scalars(
            select(PriceSnapshot.raw_data)
            .where(PriceSnapshot.trip_id == trip_id)
            .order_by(PriceSnapshot.created_at.desc())
            .limit(_CHECKS_READ)
        )
        keys = {
            property_key(str(item["id"]))
            for raw in checks
            for item in _listed(raw)
            if hotel_name_key(str(item.get("name") or "")) == name_key
        }
        if len(keys) != 1:
            continue
        await session.execute(
            update(TripHotelPrefs)
            .where(TripHotelPrefs.trip_id == trip_id, TripHotelPrefs.picked_hotel_key == name_key)
            .values(picked_hotel_key=keys.pop())
        )
        adopted += 1
    await session.commit()
    if picks:
        logger.info(
            "Gave hotel picks their property",
            extra={"event": "hotels.picks_adopted", "count": adopted, "left": len(picks) - adopted},
        )
    return adopted
