"""Asking SearchApi less: kept tokens, recent answers, and asking ahead."""

import asyncio
import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import httpx
import pytest
from app.clients.searchapi import FlightList, SearchApiRateLimitError, SearchApiTransientError
from app.core import spend
from app.core.errors import GlobalBudgetExceeded
from app.services.flight_memory import RECENT, FlightMemory
from app.services.searchapi_pricing import price_ticket

from .test_searchapi_pricing import Google, key, query

FARES = {"UA1/UA8": 900, "UA1/UA9": 950, "UA2/UA8": 700, "UA2/UA9": 710}
PICKS = [key(0, "UA1"), key(1, "UA9")]


class Redis:
    def __init__(self) -> None:
        self.keys: dict[str, str] = {}
        self.down = False

    def _check(self) -> None:
        if self.down:
            raise ConnectionError("down")

    async def get(self, name):
        self._check()
        return self.keys.get(name)

    async def set(self, name, value, ex):
        self._check()
        assert ex == (3 * 86400 if ":tokens:" in name else 3600)
        self.keys[name] = value

    async def mget(self, names):
        self._check()
        return [self.keys.get(name) for name in names]


def age_tokens(redis, mark: str) -> None:
    for name in [name for name in redis.keys if ":tokens:" in name]:
        redis.keys[name] = json.dumps({flight: mark + token for flight, token in json.loads(redis.keys[name]).items()})


async def check(google, redis, picks=PICKS, **ages):
    """One check of a round trip: its price, how it was found, and the searches it made."""
    google.lists.clear()
    google.lookups.clear()
    memory = FlightMemory(google, redis, query(2), **ages)
    try:
        await memory.look_ahead(picks)
        priced = await price_ticket(memory, query(2), picks, positions=[0, 1])
    finally:
        await memory.close()
    return priced, memory, len(google.lists) + len(google.lookups)


class Slow(Google):
    """Records how many searches run at once."""

    running = most = 0

    async def _wait(self):
        self.running += 1
        self.most = max(self.most, self.running)
        await asyncio.sleep(0.01)
        self.running -= 1

    async def list_flights(self, query, token=None):
        await self._wait()
        return await super().list_flights(query, token)

    async def list_sellers(self, query, token):
        await self._wait()
        return await super().list_sellers(query, token)


async def test_a_second_check_asks_the_same_things_all_at_once():
    google, redis = Slow(dict(FARES)), Redis()
    first, _, asked = await check(google, redis)
    assert (first.price.price, asked, google.most) == (950, 3, 1)
    google.fares["UA1/UA9"] = 990
    second, _, asked = await check(google, redis)
    assert (second.price.price, asked, google.most) == (990, 3, 3)
    assert [len(board) for board in second.boards] == [2, 2]


async def test_an_open_last_flight_asks_ahead_for_its_list_only():
    google, redis = Slow(dict(FARES)), Redis()
    await check(google, redis)
    priced, _, asked = await check(google, redis, [key(0, "UA1"), None])
    assert (priced.price.price, asked, google.most) == (900, 3, 2)
    _, memory, _ = await check(google, redis, [None, key(1, "UA8")])
    assert memory._ahead == {}


async def test_a_pick_no_longer_listed_is_not_found_and_what_was_asked_ahead_stops():
    google, redis = Slow(dict(FARES)), Redis()
    await check(google, redis)
    slow = google.list_flights

    async def gone(query, token=None):
        found = await slow(query, token)
        return found if token else FlightList(tuple(i for i in found.itineraries if i.token != "UA1"))

    google.list_flights = gone  # type: ignore[method-assign]
    priced, memory, _ = await check(google, redis)
    assert (priced.price.status, priced.price.price, memory._ahead) == ("pick_not_found", None, {})


@pytest.mark.parametrize("empty", [False, True])
async def test_a_kept_token_that_stopped_working_is_replaced(empty):
    google, redis = Google(dict(FARES)), Redis()
    await check(google, redis)
    age_tokens(redis, "old:")
    real_list, real_sellers = google.list_flights, google.list_sellers

    def refuse(real):
        async def ask(query, token=None):
            if token and token.startswith("old:"):
                if empty and token.count("/") == 0:
                    return FlightList(())
                raise SearchApiTransientError("expired")
            return await real(query, token)

        return ask

    google.list_flights, google.list_sellers = refuse(real_list), refuse(real_sellers)  # type: ignore[method-assign]
    priced, _, asked = await check(google, redis)
    assert (priced.price.price, asked) == (950, 3)


async def test_recent_lists_are_reused_only_when_allowed_and_young():
    google, redis = Google(dict(FARES)), Redis()
    await check(google, redis)
    priced, memory, asked = await check(google, redis, lists=RECENT)
    assert (priced.price.price, asked, memory.reused) == (950, 1, 2)
    _, memory, asked = await check(google, redis, lists=RECENT, sellers=RECENT)
    assert (asked, memory.reused) == (0, 3)
    for name, saved in list(redis.keys.items()):
        if ":tokens:" in name:
            continue
        at = (datetime.now(UTC) - RECENT - timedelta(minutes=1)).isoformat()
        redis.keys[name] = json.dumps({**json.loads(saved), "at": at})
    _, memory, asked = await check(google, redis, lists=RECENT, sellers=RECENT)
    assert (asked, memory.reused) == (3, 0)


async def test_an_answer_that_is_not_believed_is_asked_again_not_remembered():
    google, redis = Google(dict(FARES)), Redis()
    google.wrong = [5000]
    priced, _, asked = await check(google, redis)
    assert (priced.price.price, asked) == (950, 5)
    google.wrong = [5000]
    await check(google, redis, [key(0, "UA2"), key(1, "UA8")])
    priced, _, _ = await check(google, redis, [key(0, "UA2"), key(1, "UA9")], lists=RECENT)
    assert priced.price.price == Decimal(710)


async def test_a_list_of_flights_between_other_airports_is_not_remembered():
    google, redis = Google(dict(FARES)), Redis()
    real = google.list_flights

    async def elsewhere(query, token=None):
        found = await real(query, token)
        moved = [replace(i, segments=(replace(i.segments[0], origin="OAK"),)) for i in found.itineraries]
        return replace(found, itineraries=tuple(moved))

    google.list_flights = elsewhere  # type: ignore[method-assign]
    await check(google, redis)
    google.list_flights = real  # type: ignore[method-assign]
    priced, memory, _ = await check(google, redis, lists=RECENT, sellers=RECENT)
    assert (priced.price.price, memory.reused) == (950, 0)


async def test_everything_works_without_redis():
    google, redis = Google(dict(FARES)), Redis()
    redis.down = True
    priced, memory, asked = await check(google, redis, lists=RECENT, sellers=RECENT)
    assert (priced.price.price, asked, memory.reused) == (950, 3, 0)


async def test_a_token_it_never_saw_goes_to_the_client():
    google = Google(dict(FARES))
    memory = FlightMemory(google, Redis(), query(2))
    await memory.list_flights(query(2), "UA1")
    await memory.list_sellers(query(2), "UA1/UA8")
    assert (google.lists, google.lookups) == (["UA1"], ["UA1/UA8"])


async def test_a_spent_budget_stops_the_check():
    google, redis = Google(dict(FARES)), Redis()
    await check(google, redis)

    async def spent(*_args):
        raise GlobalBudgetExceeded("spent")

    google.list_sellers = spent  # type: ignore[method-assign]
    with pytest.raises(GlobalBudgetExceeded):
        await check(google, redis)


@pytest.mark.parametrize("wrong", ["list", "sellers"])
async def test_a_kept_token_that_answers_for_other_flights_is_replaced(wrong):
    google, redis = Google(dict(FARES)), Redis()
    await check(google, redis)
    age_tokens(redis, "old:")
    real_list, real_sellers = google.list_flights, google.list_sellers

    async def lists(query, token=None):
        old = token and token.startswith("old:")
        # The first flights again, not the ones that follow.
        return await real_list(query, (None if wrong == "list" else token[4:]) if old else token)

    async def sellers(query, token):
        old = token.startswith("old:")
        return await real_sellers(query, ("UA2/UA8" if wrong == "sellers" else token[4:]) if old else token)

    google.list_flights, google.list_sellers = lists, sellers  # type: ignore[method-assign]
    priced, _, asked = await check(google, redis)
    assert (priced.price.price, asked) == (950, 4)
    # The wrong answer was not kept.
    priced, memory, asked = await check(google, redis, lists=RECENT, sellers=RECENT)
    assert (priced.price.price, asked, memory.reused) == (950, 0, 3)


async def test_no_searches_left_or_no_answer_is_not_asked_again():
    google, redis = Google(dict(FARES)), Redis()
    await check(google, redis)
    silent = SearchApiTransientError("did not answer")
    silent.__cause__ = httpx.ReadTimeout("slow")
    for error in (SearchApiRateLimitError("none left"), silent):
        asked = []

        async def fail(_query, token, error=error, asked=asked):
            asked.append(token)
            raise error

        google.list_sellers = fail  # type: ignore[method-assign]
        with pytest.raises(type(error)):
            await check(google, redis)
        assert len(asked) == 1


async def test_a_budget_stop_leaves_no_lookup_running():
    google = Google({"UA1/UA7": 900, "UA1/UA8": 910, "UA1/UA9": 920}, discount=100)
    real, finished = google.list_sellers, []

    async def lookup(query, token):
        if token == "UA1/UA8":
            raise GlobalBudgetExceeded("spent")
        await asyncio.sleep(0.01)
        finished.append(token)
        return await real(query, token)

    google.list_sellers = lookup  # type: ignore[method-assign]
    with pytest.raises(GlobalBudgetExceeded):
        await price_ticket(google, query(2), [None, None], positions=[0, 1])
    assert finished == ["UA1/UA7", "UA1/UA9"]


async def test_a_cancelled_search_stays_charged():
    subject = spend.Subject(user_id="u", exempt=False)

    async def sent():
        with spend.bill_to(subject):
            async with spend.paid_call(spend.SEARCHAPI):
                await asyncio.sleep(10)

    before = await spend.searches_remaining(subject)
    task = asyncio.create_task(sent())
    await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await spend.searches_remaining(subject) == before - 1
