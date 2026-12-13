"""ITA Matrix client: whole-trip fares for multi-city tickets.

Matrix prices an itinerary of several slices as one ticket, which is how a
multi-city trip is booked. Its search API is the one the matrix.itasoftware.com
page calls: a Google batch endpoint wrapping ``POST /v1/search``, keyed by a
public browser key embedded in the page's script bundle. No cookies, no
``Origin`` and no bot-check token are sent.

A leg the user has picked is pinned with Matrix's routing language (the flight
numbers, space-separated); an open leg is left unpinned so the search lists its
options. Every Matrix failure (HTTP, timeout, key, bad payload, non-USD total)
raises :class:`MatrixError`, so a caller can mark the ticket failed rather than
price it from anything else.

Each search is charged to the current billing subject's daily provider-call
budget (``app.core.spend``), then to the global ``matrix_calls`` backstop sized
at ``MAX_USERS`` x that budget, both before anything is sent. A refusal raises
the spend error (``DailyLimitReached``, ``MeterUnavailable`` or
``GlobalBudgetExceeded``), not :class:`MatrixError`, so a caller stops instead
of marking the ticket failed.

The key is cached in Redis for 24 hours. A 403 means the key rotated: the
client refetches it once and retries once.
"""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

from app.core.cache_keys import CacheKeys
from app.core.config import settings
from app.core.errors import GlobalBudgetExceeded
from app.core.quota import incr_and_check_global_budget
from app.core.spend import charge_provider_call

logger = logging.getLogger(__name__)

MATRIX_TIMEOUT_SECONDS = 90.0
MATRIX_PAGE_SIZE = 100
MATRIX_KEY_TTL_SECONDS = 24 * 60 * 60
MATRIX_HOME_URL = "https://matrix.itasoftware.com/"
MATRIX_BATCH_URL = "https://content-alkalimatrix-pa.googleapis.com/batch"
BUDGET_METRIC = "matrix_calls"

_BUNDLE_SRC = re.compile(r"""<script[^>]+src=["']([^"']*gstatic\.com/alkali[^"']*)["']""")
_MATRIX_KEY = re.compile(r'\.matrix="(AIza[0-9A-Za-z_-]{35})"')

CABIN_CODES = {
    "economy": "COACH",
    "premium_economy": "PREMIUM-COACH",
    "business": "BUSINESS",
    "first": "FIRST",
}


class MatrixError(Exception):
    """Any Matrix failure: HTTP, timeout, key, budget, bad payload."""


@dataclass(frozen=True)
class MatrixSlice:
    origin: str
    destination: str
    date: str
    route: str | None = None


@dataclass(frozen=True)
class MatrixLeg:
    origin: str
    destination: str
    departure: datetime
    arrival: datetime
    flights: tuple[str, ...]
    stop_airports: tuple[str, ...]
    carriers: tuple[str, ...]
    duration_minutes: int | None

    @property
    def key(self) -> str:
        """The pick key: local departure date, then the flights."""
        return f"{self.departure.date().isoformat()}:{','.join(self.flights)}"


@dataclass(frozen=True)
class MatrixSolution:
    total: Decimal
    legs: tuple[MatrixLeg, ...]


def route_code(pick_key: str) -> str:
    """Matrix routing language for a pick key: its flights, space-separated."""
    _, _, flights = pick_key.partition(":")
    return " ".join(f for f in flights.split(",") if f)


def build_search_body(slices: Sequence[MatrixSlice], *, adults: int, cabin: str | None) -> dict:
    """The JSON ``/v1/search`` takes. Only picked slices carry a route."""
    out = []
    for s in slices:
        item: dict[str, Any] = {
            "origins": [s.origin],
            "destinations": [s.destination],
            "date": s.date,
            "dateModifier": {"minus": 0, "plus": 0},
            "isArrivalDate": False,
            "filter": {"warnings": {"values": []}},
            "selected": False,
        }
        if s.route:
            item["routeLanguage"] = s.route
        out.append(item)
    return {
        "summarizers": ["carrierStopMatrix", "currencyNotice", "solutionList"],
        "inputs": {
            "filter": {},
            "page": {"current": 1, "size": MATRIX_PAGE_SIZE},
            "pax": {"adults": adults},
            "slices": out,
            "firstDayOfWeek": "SUNDAY",
            "internalUser": False,
            "sliceIndex": 0,
            "sorts": "default",
            "cabin": CABIN_CODES.get(str(cabin or "economy"), "COACH"),
            "maxLegsRelativeToMin": 1,
            "changeOfAirport": True,
            "checkAvailability": True,
        },
        "summarizerSet": "wholeTrip",
        "name": "specificDatesSlice",
    }


def _parse_total(value: Any) -> Decimal:
    if not isinstance(value, str) or not value.startswith("USD"):
        raise MatrixError(f"total is not in USD: {value!r}")
    try:
        return Decimal(value[3:])
    except InvalidOperation as exc:
        raise MatrixError(f"unreadable total: {value!r}") from exc


def _parse_leg(raw: dict) -> MatrixLeg:
    flights = tuple(str(f) for f in raw["flights"])
    carriers: list[str] = []
    for f in flights:
        code = f[:2]
        if code not in carriers:
            carriers.append(code)
    duration = raw.get("duration")
    return MatrixLeg(
        origin=raw["origin"]["code"],
        destination=raw["destination"]["code"],
        departure=datetime.fromisoformat(raw["departure"]),
        arrival=datetime.fromisoformat(raw["arrival"]),
        flights=flights,
        stop_airports=tuple(s["code"] for s in raw.get("stops") or []),
        carriers=tuple(carriers),
        duration_minutes=int(duration) if isinstance(duration, int | float) else None,
    )


def parse_solutions(payload: dict) -> list[MatrixSolution]:
    """Read ``solutionList.solutions`` into solutions, cheapest order kept."""
    if not isinstance(payload, dict) or "solutionList" not in payload:
        raise MatrixError("payload has no solutionList")
    raw_solutions = (payload["solutionList"] or {}).get("solutions") or []
    out = []
    try:
        for raw in raw_solutions:
            total = _parse_total(raw.get("displayTotal"))
            legs = tuple(_parse_leg(s) for s in raw["itinerary"]["slices"])
            out.append(MatrixSolution(total=total, legs=legs))
    except MatrixError:
        raise
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise MatrixError(f"malformed solution: {exc!r}") from exc
    return out


def _batch_body(boundary: str, key: str, search: dict) -> str:
    lines = [
        f"--{boundary}",
        "Content-Type: application/http",
        "Content-Transfer-Encoding: binary",
        f"Content-ID: <{boundary}+gapiRequest@googleapis.com>",
        "",
        f"POST /v1/search?key={key}&alt=json",
        "x-alkali-application-key: applications/matrix",
        "x-alkali-auth-apps-namespace: alkali_v2",
        "x-alkali-auth-entities-namespace: alkali_v2",
        "X-Requested-With: XMLHttpRequest",
        "Content-Type: application/json",
        "",
        json.dumps(search),
        f"--{boundary}--",
    ]
    return "\r\n".join(lines)


def _unwrap(text: str) -> dict:
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise MatrixError("response has no JSON body")
    try:
        return json.loads(text[start : end + 1])
    except json.JSONDecodeError as exc:
        raise MatrixError("response JSON is unreadable") from exc


class _KeyRejected(Exception):
    pass


class ItaMatrixClient:
    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None, redis: Any = None) -> None:
        self._transport = transport
        if redis is None:
            from app.db.redis import redis_client

            redis = redis_client
        self._redis = redis

    async def search(
        self, slices: Sequence[MatrixSlice], *, adults: int = 1, cabin: str | None = None
    ) -> list[MatrixSolution]:
        started = time.monotonic()
        outcome = "error"
        solutions: list[MatrixSolution] = []
        try:
            outcome = "over_budget"
            await self._charge()
            outcome = "error"
            body = build_search_body(slices, adults=adults, cabin=cabin)
            async with httpx.AsyncClient(transport=self._transport, timeout=MATRIX_TIMEOUT_SECONDS) as http:
                key = await self._cached_key()
                if key is None:
                    key = await self._fetch_key(http)
                try:
                    payload = await self._post(http, key, body)
                except _KeyRejected:
                    key = await self._fetch_key(http)
                    # The retry is a second search: charged like the first, before it is sent.
                    outcome = "over_budget"
                    await self._charge()
                    outcome = "error"
                    try:
                        payload = await self._post(http, key, body)
                    except _KeyRejected as exc:
                        raise MatrixError("Matrix refused a freshly fetched key") from exc
            solutions = parse_solutions(payload)
            outcome = "ok"
            return solutions
        except httpx.HTTPError as exc:
            outcome = "timeout" if isinstance(exc, httpx.TimeoutException) else "http_error"
            raise MatrixError(f"Matrix request failed: {exc!r}") from exc
        finally:
            logger.info(
                "Matrix search",
                extra={
                    "event": "matrix.search",
                    "duration_ms": int((time.monotonic() - started) * 1000),
                    "slice_count": len(slices),
                    "solution_count": len(solutions),
                    "outcome": outcome,
                },
            )

    @staticmethod
    async def _charge() -> None:
        await charge_provider_call("matrix")
        within, _ = await incr_and_check_global_budget(BUDGET_METRIC, 1, settings.global_daily_provider_call_budget)
        if not within:
            raise GlobalBudgetExceeded(
                "The fare search service has reached its daily ceiling. Please try again tomorrow."
            )

    async def _cached_key(self) -> str | None:
        try:
            return await self._redis.get(CacheKeys.matrix_api_key())
        except Exception:  # noqa: BLE001 - a cache miss is fine; fetch the key
            return None

    async def _fetch_key(self, http: httpx.AsyncClient) -> str:
        home = await http.get(MATRIX_HOME_URL)
        home.raise_for_status()
        match = _BUNDLE_SRC.search(home.text)
        if not match:
            raise MatrixError("Matrix page has no alkali bundle")
        src = match.group(1)
        if src.startswith("//"):
            src = "https:" + src
        bundle = await http.get(src)
        bundle.raise_for_status()
        key_match = _MATRIX_KEY.search(bundle.text)
        if not key_match:
            raise MatrixError("Matrix bundle has no matrix key")
        key = key_match.group(1)
        try:
            await self._redis.set(CacheKeys.matrix_api_key(), key, ex=MATRIX_KEY_TTL_SECONDS)
        except Exception:  # noqa: BLE001 - an uncached key still works for this call
            logger.warning("Matrix key not cached", extra={"event": "matrix.key_cache_failed"})
        return key

    async def _post(self, http: httpx.AsyncClient, key: str, search: dict) -> dict:
        boundary = f"batch{uuid.uuid4().hex}"
        response = await http.post(
            MATRIX_BATCH_URL,
            params={"$ct": f"multipart/mixed; boundary={boundary}"},
            headers={"Content-Type": "text/plain; charset=UTF-8"},
            content=_batch_body(boundary, key, search),
        )
        if response.status_code == 403:
            raise _KeyRejected()
        if response.status_code != 200:
            raise MatrixError(f"Matrix answered {response.status_code}")
        return _unwrap(response.text)
