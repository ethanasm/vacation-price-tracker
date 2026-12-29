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

The key is cached in Redis for 24 hours. A refused key (a 403, or an
``API_KEY_INVALID`` part inside a 200 batch) means it rotated: the client
refetches it once and retries once.

A search lists each slice's first departure and last arrival only. Every
flight's own airports and times come from Matrix's booking details, which the
page asks for one solution at a time (``POST /v1/summarize`` with the
``bookingDetails`` summarizer, the search's ``solutionSet`` and ``session``).
:meth:`ItaMatrixClient.segment_details` sends those requests for several
solutions as parts of one batch, charged as one call.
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
# Solutions listed by one search. A three-flight trip had 276 (2026-12-29): a page
# of 100 cut whole flights off the boards, and a longer page takes no longer.
MATRIX_PAGE_SIZE = 500
MATRIX_KEY_TTL_SECONDS = 24 * 60 * 60
# Booking details asked for in one batch at most: a board holds up to 40 options.
MATRIX_DETAILS_MAX = 40
# Characters of Matrix's own error message kept in ours, which is logged.
MATRIX_REASON_MAX = 300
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
class MatrixSegment:
    """One flight of a slice, as Matrix's booking details list it (local times)."""

    flight: str
    origin: str
    destination: str
    departure: datetime
    arrival: datetime
    duration_minutes: int | None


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
    # Each flight's airports and times, from the booking details; empty until fetched.
    segments: tuple[MatrixSegment, ...] = ()

    @property
    def key(self) -> str:
        """The pick key: local departure date, then the flights."""
        return f"{self.departure.date().isoformat()}:{','.join(self.flights)}"


@dataclass(frozen=True)
class MatrixRef:
    """Where a solution's booking details are: its search's solution set and session, and its id."""

    solution_set: str
    session: str
    solution_id: str


@dataclass(frozen=True)
class MatrixSolution:
    total: Decimal
    legs: tuple[MatrixLeg, ...]
    ref: MatrixRef | None = None


def route_code(pick_key: str) -> str:
    """Matrix routing language for a pick key: its flights, space-separated."""
    _, _, flights = pick_key.partition(":")
    return " ".join(f for f in flights.split(",") if f)


def build_search_body(slices: Sequence[MatrixSlice], *, adults: int, cabin: str | None) -> dict:
    """The JSON ``/v1/search`` takes. Only picked slices carry a route.

    Matrix refuses the whole request over one field it does not know, so send
    only fields the page sends (``internalUser`` was dropped from both 2026-12).
    """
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


def _refusal(payload: Any) -> str | None:
    """Matrix's own error for a request it refused, on one short line; None when the payload is not an error.

    The batch answers 200 even when a part inside it is a 4xx, so the reason is only in the part's body.
    """
    error = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(error, dict):
        return None
    message = " ".join(str(error.get("message") or "no message").split())
    code = f" ({error['code']})" if isinstance(error.get("code"), int) else ""
    return f"Matrix refused the request{code}: {message[:MATRIX_REASON_MAX]}"


def _refuses_key(payload: Any) -> bool:
    """Whether a batch part is Matrix refusing the browser key: a 403, or a 400 with reason ``API_KEY_INVALID``."""
    error = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(error, dict):
        return False
    details = error.get("details")
    reasons = [d.get("reason") for d in details if isinstance(d, dict)] if isinstance(details, list) else []
    return error.get("code") == 403 or "API_KEY_INVALID" in reasons


def parse_solutions(payload: dict) -> list[MatrixSolution]:
    """Read ``solutionList.solutions`` into solutions, cheapest order kept."""
    refusal = _refusal(payload)
    if refusal:
        raise MatrixError(refusal)
    if not isinstance(payload, dict) or "solutionList" not in payload:
        raise MatrixError("payload has no solutionList")
    raw_solutions = (payload["solutionList"] or {}).get("solutions") or []
    solution_set, session = payload.get("solutionSet"), payload.get("session")
    out = []
    try:
        for raw in raw_solutions:
            total = _parse_total(raw.get("displayTotal"))
            legs = tuple(_parse_leg(s) for s in raw["itinerary"]["slices"])
            ref = None
            if isinstance(solution_set, str) and isinstance(session, str) and isinstance(raw.get("id"), str):
                ref = MatrixRef(solution_set, session, raw["id"])
            out.append(MatrixSolution(total=total, legs=legs, ref=ref))
    except MatrixError:
        raise
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise MatrixError(f"malformed solution: {exc!r}") from exc
    return out


def build_details_body(search: dict, ref: MatrixRef) -> dict:
    """The JSON ``/v1/summarize`` takes for one solution's booking details: the search's inputs plus the solution."""
    inputs = dict(search["inputs"])
    inputs["solution"] = f"{ref.solution_set}/{ref.solution_id}"
    return {
        "summarizers": ["bookingDetails"],
        "inputs": inputs,
        "summarizerSet": "viewDetails",
        "solutionSet": ref.solution_set,
        "session": ref.session,
    }


def _parse_segment(raw: dict) -> MatrixSegment:
    duration = raw.get("duration")
    return MatrixSegment(
        flight=f"{raw['carrier']['code']}{raw['flight']['number']}",
        origin=raw["origin"]["code"],
        destination=raw["destination"]["code"],
        departure=datetime.fromisoformat(raw["departure"]),
        arrival=datetime.fromisoformat(raw["arrival"]),
        duration_minutes=int(duration) if isinstance(duration, int | float) else None,
    )


def parse_booking_details(payload: dict) -> tuple[str, tuple[tuple[MatrixSegment, ...], ...]]:
    """A solution's id and, per slice, its flights from ``bookingDetails``."""
    try:
        details = payload["bookingDetails"]
        slices = tuple(tuple(_parse_segment(seg) for seg in raw["segments"]) for raw in details["itinerary"]["slices"])
        return str(details["id"]), slices
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise MatrixError(f"malformed booking details: {exc!r}") from exc


def _batch_parts(boundary: str, key: str, parts: Sequence[tuple[str, dict]]) -> str:
    lines: list[str] = []
    for index, (path, body) in enumerate(parts):
        lines += [
            f"--{boundary}",
            "Content-Type: application/http",
            "Content-Transfer-Encoding: binary",
            f"Content-ID: <{boundary}+gapiRequest{index}@googleapis.com>",
            "",
            f"POST {path}?key={key}&alt=json",
            "x-alkali-application-key: applications/matrix",
            "x-alkali-auth-apps-namespace: alkali_v2",
            "x-alkali-auth-entities-namespace: alkali_v2",
            "X-Requested-With: XMLHttpRequest",
            "Content-Type: application/json",
            "",
            json.dumps(body),
        ]
    lines.append(f"--{boundary}--")
    return "\r\n".join(lines)


def split_batch(text: str) -> list[dict]:
    """The JSON body of each part of a batch response, in order.

    A part with no JSON body, or one that does not parse, is skipped and logged,
    so one bad part costs only its own answer. Each details answer names its own
    solution, so a skipped part shifts nothing.
    """
    first = text.lstrip().split("\n", 1)[0].strip()
    if not first.startswith("--"):
        return [_unwrap(text)]
    out = []
    for part in text.split(first):
        start, end = part.find("{"), part.rfind("}")
        if start < 0 or end <= start:
            continue
        try:
            out.append(json.loads(part[start : end + 1]))
        except json.JSONDecodeError:
            logger.warning("Matrix batch part is unreadable", extra={"event": "matrix.batch.part_unreadable"})
    return out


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

    async def segment_details(
        self,
        slices: Sequence[MatrixSlice],
        solutions: Sequence[MatrixSolution],
        *,
        adults: int = 1,
        cabin: str | None = None,
    ) -> dict[str, tuple[tuple[MatrixSegment, ...], ...]]:
        """Each solution's flights per slice, by solution id, from one batch of booking details.

        ``slices``, ``adults`` and ``cabin`` must be the search's: Matrix reads
        the details from that search's session. At most ``MATRIX_DETAILS_MAX``
        solutions are asked for; one without a ref is skipped. The batch is
        charged as one call. A part Matrix answers with an error, or with
        details that are unreadable, is left out of the result; when Matrix
        refuses and nothing is readable, :class:`MatrixError` carries its reason.
        """
        refs = [s.ref for s in solutions if s.ref is not None][:MATRIX_DETAILS_MAX]
        if not refs:
            return {}
        started = time.monotonic()
        outcome = "error"
        found: dict[str, tuple[tuple[MatrixSegment, ...], ...]] = {}
        try:
            outcome = "over_budget"
            await self._charge()
            outcome = "error"
            search = build_search_body(slices, adults=adults, cabin=cabin)
            parts = [("/v1/summarize", build_details_body(search, ref)) for ref in refs]
            async with httpx.AsyncClient(transport=self._transport, timeout=MATRIX_TIMEOUT_SECONDS) as http:
                key = await self._cached_key()
                if key is None:
                    key = await self._fetch_key(http)
                try:
                    payloads = await self._post_parts(http, key, parts)
                except _KeyRejected as exc:
                    # The search just used this key, so a refusal now is not a rotation.
                    raise MatrixError("Matrix refused the key for booking details") from exc
            for payload in payloads:
                if not isinstance(payload, dict) or "bookingDetails" not in payload:
                    continue
                try:
                    solution_id, segments = parse_booking_details(payload)
                except MatrixError:
                    continue
                found[solution_id] = segments
            refusals = [reason for reason in map(_refusal, payloads) if reason]
            if refusals and not found:
                raise MatrixError(refusals[0])
            if refusals:
                logger.warning(
                    "Matrix refused some booking details",
                    extra={
                        "event": "matrix.details.refused",
                        "refused_count": len(refusals),
                        "requested_count": len(refs),
                        "reason": refusals[0],
                    },
                )
            outcome = "ok"
            return found
        except httpx.HTTPError as exc:
            outcome = "timeout" if isinstance(exc, httpx.TimeoutException) else "http_error"
            raise MatrixError(f"Matrix request failed: {exc!r}") from exc
        finally:
            logger.info(
                "Matrix booking details",
                extra={
                    "event": "matrix.details",
                    "duration_ms": int((time.monotonic() - started) * 1000),
                    "requested_count": len(refs),
                    "solution_count": len(found),
                    "outcome": outcome,
                },
            )

    async def _post(self, http: httpx.AsyncClient, key: str, search: dict) -> dict:
        return (await self._post_parts(http, key, [("/v1/search", search)]))[0]

    async def _post_parts(self, http: httpx.AsyncClient, key: str, parts: Sequence[tuple[str, dict]]) -> list[dict]:
        boundary = f"batch{uuid.uuid4().hex}"
        response = await http.post(
            MATRIX_BATCH_URL,
            params={"$ct": f"multipart/mixed; boundary={boundary}"},
            headers={"Content-Type": "text/plain; charset=UTF-8"},
            content=_batch_parts(boundary, key, parts),
        )
        if response.status_code == 403:
            raise _KeyRejected()
        if response.status_code != 200:
            raise MatrixError(f"Matrix answered {response.status_code}")
        payloads = split_batch(response.text)
        if not payloads:
            raise MatrixError("response has no JSON body")
        if all(_refuses_key(payload) for payload in payloads):
            raise _KeyRejected()
        return payloads
