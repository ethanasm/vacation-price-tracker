"""The home page's insights summary: a few sentences across the user's trips.

The assistant model writes it from computed facts only (:func:`summary_facts`):
trip refs (``T1``), airport codes, dates and pre-formatted money, never a trip
name, purchase label, hotel or raw offer. Its reply is checked
(:func:`check_summary`) before the refs are replaced with trip names, so an
invented number, a forecast or a stray bracket falls back to a plain
deterministic text (:func:`fallback_summary`).

Cached in Redis under the hash of the facts, so it is rewritten only when the
facts change; a rename changes no fact, and names are filled in at read time.
Neither :func:`get_summary` nor :func:`summary_facts` is traced: trip names are
in their arguments. Groq's own generation trace records only the facts.
"""

import asyncio
import hashlib
import json
import logging
import re
import uuid
from contextlib import aclosing
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from redis.exceptions import RedisError

from app.clients.groq import Message, groq_client
from app.core.cache_keys import CacheKeys
from app.core.config import settings
from app.core.errors import DailyLimitReached
from app.core.prompts import INSIGHTS_SUMMARY_PROMPT
from app.core.quota import check_and_incr_daily_quota, release_daily_quota
from app.db.redis import redis_client
from app.schemas.insights import InsightsResponse, InsightsSummary, SideInsight, TripInsight
from app.services.insights import (
    FALLBACK_TTL,
    INSIGHTS_VERSION,
    SUMMARY_MAX_CHARS,
    SUMMARY_MAX_TOKENS,
    SUMMARY_TIMEOUT,
    SUMMARY_TTL,
    as_utc,
)
from app.services.purchases import format_money

logger = logging.getLogger(__name__)

_GOOD = ("buy_now", "good_price")
_FALLBACK_ITEMS = 3

_IATA = re.compile(r"^[A-Z]{3}$")
_REF = re.compile(r"\[(T\d+)\]")
_BARE_REF = re.compile(r"\bT\d+\b")
_DIGITS = re.compile(r"\d+")
_MONEY = re.compile(r"\$\d[\d,]*(?:\.\d{2})?")
_DAYS_IN_FACT = re.compile(r"(?:Lowest in|only) (\d+) days?")
_DAYS_IN_REPLY = re.compile(r"\b(\d+)\s+days?\b", re.IGNORECASE)
# Forecast and advice words. "may" followed by a day number is the month
# (the reads say "the May 3 low"), not a forecast.
_FORECAST = re.compile(
    r"\b(?:will|won['’]t|going\s+to|about\s+to|expect\w*|predict\w*|forecast\w*|guarantee\w*"
    r"|(?:un)?likely|could|should|might|may(?!\s+\d))\b",
    re.IGNORECASE,
)

# --- Facts ---------------------------------------------------------------------


def _money(value: Decimal | None) -> str | None:
    return None if value is None else format_money(value)


def _compact(fields: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in fields.items() if value is not None}


def _side_facts(side: SideInsight, *, flight_only_range: bool = False) -> dict[str, Any]:
    detail = side.detail
    if flight_only_range and detail:
        detail = detail.replace("Usual range from Google", "Flight-only usual range from Google").replace(
            "Route level from Google", "Flight-only route level from Google"
        )
    return _compact(
        {
            "action": side.action,
            "read": side.line,
            "detail": detail,
            "now": _money(side.current),
            "low": _money(side.low),
            "low_on": side.low_on.isoformat() if side.low_on else None,
            "paid": _money(side.paid),
            "picked_by_user": side.picked or None,
            "usual_range_scope": "flights_only" if flight_only_range else None,
        }
    )


def _has_flight_only_range_on_total(card: TripInsight) -> bool:
    """True when ``card.verdict`` is a combined flight+hotel total carrying Google's flight-only range."""
    return (
        card.verdict is not None
        and card.verdict.route is not None
        and card.flights is not None
        and card.flights.action != "booked"
        and card.hotels is not None
        and card.hotels.action != "booked"
    )


def _route(card: TripInsight) -> str | None:
    """``SFO-HNL``; dropped unless both codes are three capitals."""
    codes = (card.origin_airport, card.destination_code)
    if all(_IATA.match(code) for code in codes):
        return "-".join(codes)
    return None


def _booked_total(insights: InsightsResponse) -> Decimal | None:
    paid = [card.paid_total for card in insights.trips if card.paid_total is not None]
    return sum(paid, Decimal(0)) if paid else None


def summary_facts(insights: InsightsResponse, today: date) -> tuple[dict, dict[str, str]]:
    """The facts the model sees, and the ref -> trip name map.

    Refs are numbered by departure, then trip id, so a rename never changes
    the facts. Only API-written copy, codes, dates and formatted money go in.
    """
    ordered = sorted(insights.trips, key=lambda card: (card.depart_date, card.trip_id))
    trips: list[dict[str, Any]] = []
    names: dict[str, str] = {}
    for index, card in enumerate(ordered, start=1):
        ref = f"T{index}"
        names[ref] = card.name
        picked = card.hotels is not None and card.hotels.picked
        trips.append(
            _compact(
                {
                    "ref": ref,
                    "route": _route(card),
                    "depart": card.depart_date.isoformat(),
                    "days_to_departure": (card.depart_date - today).days,
                    "now" if picked else "cheapest_now": _money(card.cheapest_now),
                    "all_booked": card.all_booked,
                    "total": _side_facts(
                        card.verdict, flight_only_range=_has_flight_only_range_on_total(card)
                    )
                    if card.verdict
                    else None,
                    "flights": _side_facts(card.flights) if card.flights else None,
                    "hotel": _side_facts(card.hotels) if card.hotels else None,
                }
            )
        )
    facts = _compact({"today": today.isoformat(), "trips": trips, "booked_total": _money(_booked_total(insights))})
    return facts, names


def _canonical(facts: dict) -> str:
    return json.dumps(facts, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def facts_hash(facts: dict) -> str:
    """sha256 of the insights version and the canonical facts JSON sent to the model."""
    return hashlib.sha256(f"{INSIGHTS_VERSION}:{_canonical(facts)}".encode()).hexdigest()


# --- The model's reply -------------------------------------------------------------


async def _complete(messages: list[Message]) -> tuple[str, str | None]:
    """The reply's text and its last ``finish_reason``.

    ``groq_client.chat`` is an async generator even with ``stream=False``. A 429
    yields a content-less chunk before its retry sleep; those are skipped.
    """
    parts: list[str] = []
    finish_reason: str | None = None
    chunks = groq_client.chat(messages=messages, stream=False, temperature=0.3, max_tokens=SUMMARY_MAX_TOKENS)
    async with aclosing(chunks):
        async for chunk in chunks:
            if chunk.content:
                parts.append(chunk.content)
            if chunk.finish_reason is not None:
                finish_reason = chunk.finish_reason
    return "".join(parts), finish_reason


def _fact_numbers(value: object) -> set[int]:
    """Every digit run in the facts' values (refs aside), as numbers, so ``03`` matches ``3``."""
    if isinstance(value, dict):
        return set().union(*(_fact_numbers(v) for k, v in value.items() if k != "ref"))
    if isinstance(value, list):
        return set().union(*(_fact_numbers(v) for v in value))
    if isinstance(value, bool) or value is None:
        return set()
    return {int(run) for run in _DIGITS.findall(str(value))}


def _money_tokens(text: str) -> list[str]:
    return [token.rstrip(",") for token in _MONEY.findall(text)]


def _fact_money(value: object) -> set[str]:
    """Every money string in the facts' values, exactly as formatted."""
    if isinstance(value, dict):
        return set().union(*(_fact_money(v) for k, v in value.items() if k != "ref"))
    if isinstance(value, list):
        return set().union(*(_fact_money(v) for v in value))
    return set(_money_tokens(value)) if isinstance(value, str) else set()


def _fact_days(value: object) -> set[int]:
    """Day counts in the facts: ``days_to_departure`` and the counts inside ``Lowest in N days`` reads."""
    if isinstance(value, dict):
        found = {v for k, v in value.items() if k == "days_to_departure" and isinstance(v, int)}
        return found.union(*(_fact_days(v) for k, v in value.items() if k != "ref"))
    if isinstance(value, list):
        return set().union(*(_fact_days(v) for v in value))
    if isinstance(value, str):
        return {int(n) for n in _DAYS_IN_FACT.findall(value)}
    return set()


def _invented_number(text: str, facts: dict) -> bool:
    """Whether the reply has an amount, day count or other number the facts don't have."""
    money = _fact_money(facts)
    if any(token not in money for token in _money_tokens(text)):
        return True
    text = _MONEY.sub(" ", text)
    days = _fact_days(facts)
    if any(int(n) not in days for n in _DAYS_IN_REPLY.findall(text)):
        return True
    text = _DAYS_IN_REPLY.sub(" ", text)
    known = _fact_numbers(facts)
    return any(int(run) not in known for run in _DIGITS.findall(text))


def check_summary(text: str, finish_reason: str | None, facts: dict) -> str | None:
    """The name of the first failed check, or None when the reply can be shown."""
    if finish_reason == "length":
        return "truncated"
    if not text.strip():
        return "empty"
    if len(text) > SUMMARY_MAX_CHARS:
        return "too_long"
    refs = {trip["ref"] for trip in facts.get("trips", [])}
    if any(ref not in refs for ref in _REF.findall(text)):
        return "unknown_ref"
    unbracketed = _REF.sub(" ", text)
    if _BARE_REF.search(unbracketed):
        return "unknown_ref"
    if "[" in unbracketed or "]" in unbracketed:
        return "bracket"
    if _invented_number(unbracketed, facts):
        return "number"
    if _FORECAST.search(unbracketed):
        return "forecast_word"
    return None


def fill_refs(text: str, names: dict[str, str]) -> str:
    """Replace ``[T1]`` refs with trip names in one pass, so a name is never re-scanned."""
    return _REF.sub(lambda match: names.get(match.group(1), match.group(0)), text)


# --- The fallback --------------------------------------------------------------


def _join(items: list[str]) -> str:
    shown = items[:_FALLBACK_ITEMS]
    if len(items) > _FALLBACK_ITEMS:
        return f"{', '.join(shown)} and {len(items) - _FALLBACK_ITEMS} more"
    if len(shown) == 1:
        return shown[0]
    return f"{', '.join(shown[:-1])} and {shown[-1]}"


def fallback_summary(insights: InsightsResponse) -> str:
    """A plain summary written from the cards, for when the model can't be used."""
    paid = _booked_total(insights)
    if insights.trips and all(card.all_booked for card in insights.trips):
        return f"Everything's booked. You've paid {format_money(paid or Decimal(0))}."

    # The verdict each trip shows below the summary, never a side's own read.
    unbooked = [(card.name, card.verdict) for card in insights.trips if card.verdict is not None]
    good = [name for name, verdict in unbooked if verdict.action in _GOOD]

    if good:
        text = f"Good prices now: {_join(good)}."
    elif unbooked and all(verdict.action == "learning" and verdict.chip for _, verdict in unbooked):
        text = "Still learning prices for your trips."
    else:
        text = "Nothing is at a good price right now."
    if paid is not None:
        text += f" You've booked {format_money(paid)} so far."
    return text


# --- Cache ------------------------------------------------------------------------


class _Redis:
    """Redis for one summary: the first error is logged and the rest are skipped."""

    def __init__(self) -> None:
        self.available = True

    async def call(self, command: str, *args: Any, **kwargs: Any) -> Any:
        if not self.available:
            return None
        try:
            return await getattr(redis_client, command)(*args, **kwargs)
        except (RedisError, OSError) as exc:
            self.available = False
            logger.warning(
                "Insights cache unavailable; summarizing uncached",
                extra={"event": "insights.cache.unavailable", "error": type(exc).__name__},
            )
            return None


def _ttl(reason: str | None) -> timedelta:
    if reason is None or reason.startswith("rejected:"):
        return SUMMARY_TTL
    return FALLBACK_TTL


def _read_cached(value: object) -> dict[str, Any] | None:
    if not isinstance(value, str | bytes):
        return None
    try:
        entry = json.loads(value)
        source = entry["source"]
        generated_at = datetime.fromisoformat(entry["generated_at"])
    except (ValueError, KeyError, TypeError):
        return None
    if source == "ai" and isinstance(entry.get("text"), str):
        return {"source": "ai", "text": entry["text"], "generated_at": generated_at}
    if source == "fallback":
        return {"source": "fallback", "text": None, "generated_at": generated_at}
    return None


def _present(entry: dict[str, Any], names: dict[str, str], insights: InsightsResponse) -> InsightsSummary:
    """Fill names in at read time; a fallback is rewritten from the current cards."""
    if entry["source"] == "ai":
        text = fill_refs(entry["text"], names)
    else:
        text = fallback_summary(insights)
    return InsightsSummary(text=text, source=entry["source"], generated_at=entry["generated_at"])


# --- The summary ---------------------------------------------------------------


def _log_fallback(reason: str, error: BaseException | None = None) -> None:
    extra: dict[str, Any] = {"event": "insights.summary.fallback", "reason": reason}
    if error is not None:
        extra["error"] = type(error).__name__
    level = logging.WARNING if reason in ("error", "timeout") else logging.INFO
    logger.log(level, "Insights summary fell back", extra=extra)


async def _generate(user_id: uuid.UUID, facts: dict) -> tuple[str | None, str | None]:
    """``(text with refs, None)`` on success, else ``(None, fallback reason)``.

    Order: one unit of the user's chat quota, then the call, which reserves its
    worst-case cost against the user's daily dollar cap (``app.core.spend``)
    and is refused when that does not fit. A failed or refused call refunds the
    quota unit; a rejected reply does not (its tokens were spent).
    """
    identifier = f"user:{user_id}"
    allowed, _, _ = await check_and_incr_daily_quota(identifier, "chat", settings.chat_daily_quota_per_user)
    if not allowed:
        _log_fallback("quota")
        return None, "quota"

    messages = [
        Message(role="system", content=INSIGHTS_SUMMARY_PROMPT),
        Message(role="user", content=_canonical(facts)),
    ]
    try:
        text, finish_reason = await asyncio.wait_for(_complete(messages), SUMMARY_TIMEOUT.total_seconds())
    except TimeoutError as exc:
        await release_daily_quota(identifier, "chat")
        _log_fallback("timeout", exc)
        return None, "timeout"
    except DailyLimitReached as exc:
        await release_daily_quota(identifier, "chat")
        reason = "app_budget" if exc.app_wide else "user_budget"
        _log_fallback(reason)
        return None, reason
    except Exception as exc:
        # GroqClientError (GroqAuthError when no key is set), GlobalBudgetExceeded,
        # MeterUnavailable, or anything else the call raises: the summary is a
        # garnish, never a 5xx.
        await release_daily_quota(identifier, "chat")
        _log_fallback("error", exc)
        return None, "error"

    text = text.strip()
    failed = check_summary(text, finish_reason, facts)
    if failed is not None:
        reason = f"rejected:{failed}"
        _log_fallback(reason)
        return None, reason
    return text, None


async def get_summary(
    user_id: uuid.UUID,
    insights: InsightsResponse,
    *,
    now: datetime | None = None,
    ai_enabled: bool = True,
) -> InsightsSummary:
    """The user's summary: cached, else written by the model, else the fallback.

    Never raises for a model, quota or Redis problem: the cards are the
    feature, the summary is a garnish.
    """
    now = as_utc(now) if now is not None else datetime.now(UTC)
    if not insights.trips or not ai_enabled:
        # No trips, or the operator has switched the assistant off: the plain
        # text, with no cache entry (so switching it back on takes effect at once).
        return InsightsSummary(text=fallback_summary(insights), source="fallback", generated_at=now)

    facts, names = summary_facts(insights, now.date())
    key = CacheKeys.insights_summary(str(user_id), facts_hash(facts))
    cache = _Redis()
    cached = _read_cached(await cache.call("get", key))
    if cached is not None:
        return _present(cached, names, insights)

    text, reason = await _generate(user_id, facts)
    if reason is None:
        logger.info(
            "Insights summary generated",
            extra={"event": "insights.summary.generated", "trips": len(insights.trips), "chars": len(text or "")},
        )
    entry = {
        "text": text,
        "source": "ai" if reason is None else "fallback",
        "generated_at": now.isoformat(),
        "reason": reason,
    }
    await cache.call("set", key, json.dumps(entry), ex=int(_ttl(reason).total_seconds()))
    return _present({**entry, "generated_at": now}, names, insights)
