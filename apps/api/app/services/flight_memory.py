"""Remember what SearchApi already answered, so a check asks less and waits less.

A walk (``searchapi_pricing``) asks one thing after another, because each list
carries the tokens the next search needs. Two facts make most of that waiting
unnecessary:

- **A token stays usable.** Tokens 18 hours old gave live prices when tried on
  2026-12-30: they name flights, and SearchApi prices them when asked. So the
  tokens of every flight listed are kept, and a check of picked flights asks for
  its lists and its sellers at the same time (:meth:`FlightMemory.look_ahead`).
- **An answer minutes old can be used again** where that is allowed: by the sweep
  that follows a check, and for the lists of a check that only follows a new pick.

``FlightMemory`` stands in for the client. It never makes a price up: an answer
is SearchApi's, asked now, or no older than the caller allows. When a kept token
does not work, or Redis cannot answer, the walk asks as it did without it.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from pydantic import TypeAdapter

from app.clients.searchapi import (
    FlightList,
    FlightQuery,
    SearchApiError,
    SearchApiNotConfigured,
    SearchApiRateLimitError,
    SellerList,
    flies,
)
from app.core.cache_keys import CacheKeys, CacheTTL
from app.services.searchapi_pricing import FlightSource, itinerary_key, names_flights

logger = logging.getLogger(__name__)

NEVER = timedelta(0)
#: How old an answer may be when it may be used again at all.
RECENT = timedelta(seconds=CacheTTL.FLIGHT_ANSWER)

#: The pick keys of a ticket's first flights, in order.
Path = tuple[str, ...]
_LISTS: TypeAdapter[FlightList] = TypeAdapter(FlightList)
_SELLERS: TypeAdapter[SellerList] = TypeAdapter(SellerList)


class TokenOutOfDate(SearchApiError):
    """A kept token brought nothing, or an answer about other flights."""


def _worth_a_new_token(exc: SearchApiError) -> bool:
    """Whether the kept token may be at fault. It is not when nothing got through or no searches are left."""
    return not isinstance(exc, SearchApiRateLimitError | SearchApiNotConfigured) and not isinstance(
        exc.__cause__, httpx.HTTPError
    )


def _digest(path: Path) -> str:
    return hashlib.sha256("|".join(path).encode()).hexdigest()[:32]


class FlightMemory:
    """One ticket's searches. ``lists`` and ``sellers`` say how old an answer may be; by default none is reused."""

    def __init__(
        self,
        client: FlightSource,
        redis: Any,
        query: FlightQuery,
        *,
        lists: timedelta = NEVER,
        sellers: timedelta = NEVER,
    ) -> None:
        self._client, self._redis, self._query = client, redis, query
        self._lists_age, self._sellers_age = lists, sellers
        params = json.dumps(query.params(), sort_keys=True)
        self._search = hashlib.sha256(params.encode()).hexdigest()[:32]
        #: The flights each token stands for.
        self._paths: dict[str, Path] = {}
        self._ahead: dict[tuple[str, Path], asyncio.Task[Any]] = {}
        self._asked: set[tuple[str, Path]] = set()
        #: Searches not made because a recent answer was used.
        self.reused = 0

    # -- the client's interface ---------------------------------------------

    async def list_flights(self, query: FlightQuery, token: str | None = None) -> FlightList:
        path = self._paths.get(token) if token else ()
        if path is None:
            return await self._client.list_flights(query, token)
        return await self._answer("list", path, token)

    async def list_sellers(self, query: FlightQuery, token: str) -> SellerList:
        path = self._paths.get(token)
        if path is None:
            return await self._client.list_sellers(query, token)
        return await self._answer("sellers", path, token)

    async def _answer(self, kind: str, path: Path, token: str | None) -> Any:
        """The answer, from the search already under way when there is one.

        Asking the same thing a second time means the first answer was not
        believed (a contradiction), so that always goes to SearchApi.
        """
        again = (kind, path) in self._asked
        self._asked.add((kind, path))
        ahead = self._ahead.pop((kind, path), None)
        if ahead is not None and not again:
            try:
                return await ahead
            except SearchApiError as exc:
                if not _worth_a_new_token(exc):
                    raise
                logger.info(
                    "A search with a kept token failed; asking with a new one",
                    extra={"event": "searchapi.look_ahead.failed", "kind": kind, "error_type": type(exc).__name__},
                )
        if not again:
            known = await self._recall(kind, path)
            if known is not None:
                return known
        return await self._ask(kind, path, token)

    async def _ask(self, kind: str, path: Path, token: str | None) -> Any:
        found: FlightList | SellerList
        if kind == "list":
            found = await self._client.list_flights(self._query, token)
            if self._answers(path, found):
                await self._keep(kind, path, _LISTS.dump_json(found).decode(), self._learn(path, found))
        else:
            assert token is not None
            found = await self._client.list_sellers(self._query, token)
            if self._answers(path, found):
                await self._keep(kind, path, _SELLERS.dump_json(found).decode(), {})
        return found

    def _answers(self, path: Path, found: FlightList | SellerList) -> bool:
        """Whether an answer is about the flights asked for, by the checks the walk makes, and not empty."""
        if isinstance(found, SellerList):
            return bool(found.fares) and names_flights(found, path, self._query.slices)
        leg = self._query.slices[len(path)]
        return any((itinerary_key(i) or "").startswith(leg.depart_date) and flies(i, leg) for i in found.itineraries)

    # -- asking ahead -------------------------------------------------------

    async def look_ahead(self, picks: Sequence[str | None]) -> None:
        """Start the searches the picks will need, where an earlier check left their tokens.

        They run beside the first list. Call :meth:`close` when the walk ends.
        """
        picked: list[str] = []
        for pick in picks:
            if pick is None:
                break
            picked.append(pick)
        paths = [tuple(picked[: n + 1]) for n in range(len(picked))]
        if not paths:
            return
        try:
            lists = await self._redis.mget([CacheKeys.flight_tokens(self._search, _digest(path[:-1])) for path in paths])
            kept = [json.loads(tokens).get(path[-1]) if tokens else None for path, tokens in zip(paths, lists, strict=True)]
        except Exception as exc:  # noqa: BLE001 - the memory is an optimization
            self._log_redis("read", exc)
            return
        for path, token in zip(paths, kept, strict=True):
            if token:
                kind = "sellers" if len(path) == len(picks) else "list"
                self._ahead[kind, path] = asyncio.create_task(self._ask_ahead(kind, path, token))

    async def _ask_ahead(self, kind: str, path: Path, token: str) -> Any:
        known = await self._recall(kind, path)
        if known is not None:
            return known
        found = await self._ask(kind, path, token)
        if not self._answers(path, found):
            raise TokenOutOfDate("A kept token did not bring the flights asked for")
        return found

    async def close(self) -> None:
        """Stop what was asked ahead and not needed: an earlier pick is no longer listed."""
        tasks = list(self._ahead.values())
        self._ahead.clear()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    # -- Redis --------------------------------------------------------------

    def _learn(self, path: Path, found: FlightList) -> dict[str, str]:
        """Note which flights each listed token stands for; returns the tokens by the flight they add."""
        tokens: dict[str, str] = {}
        # Lowest price last: a flight listed twice keeps its cheaper token, as the walk does.
        for itinerary in sorted(found.itineraries, key=lambda i: (i.price is None, i.price or 0), reverse=True):
            key = itinerary_key(itinerary)
            if key is not None and itinerary.token is not None:
                self._paths[itinerary.token] = (*path, key)
                tokens[key] = itinerary.token
        return tokens

    def _key(self, kind: str, path: Path) -> str:
        return CacheKeys.flight_answer(self._search, kind, _digest(path))

    async def _recall(self, kind: str, path: Path) -> Any | None:
        age = self._lists_age if kind == "list" else self._sellers_age
        if not age:
            return None
        try:
            saved = await self._redis.get(self._key(kind, path))
            if not saved:
                return None
            entry = json.loads(saved)
            if datetime.now(UTC) - datetime.fromisoformat(entry["at"]) > age:
                return None
            found: Any = (_LISTS if kind == "list" else _SELLERS).validate_json(entry["answer"])
        except Exception as exc:  # noqa: BLE001 - the memory is an optimization
            self._log_redis("read", exc)
            return None
        if kind == "list":
            self._learn(path, found)
        self.reused += 1
        return found

    async def _keep(self, kind: str, path: Path, answer: str, tokens: dict[str, str]) -> None:
        entry = json.dumps({"at": datetime.now(UTC).isoformat(), "answer": answer})
        try:
            await self._redis.set(self._key(kind, path), entry, ex=CacheTTL.FLIGHT_ANSWER)
            if tokens:
                name = CacheKeys.flight_tokens(self._search, _digest(path))
                await self._redis.set(name, json.dumps(tokens), ex=CacheTTL.FLIGHT_TOKENS)
        except Exception as exc:  # noqa: BLE001 - the memory is an optimization
            self._log_redis("write", exc)

    @staticmethod
    def _log_redis(op: str, exc: Exception) -> None:
        logger.warning(
            "Remembered flight searches are unavailable",
            exc_info=exc,
            extra={"event": "searchapi.memory.unavailable", "op": op},
        )
