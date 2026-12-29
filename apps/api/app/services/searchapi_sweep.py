"""Price the flight combinations a check did not look up, cheapest first.

A check looks up who sells the picked flights. So that flights picked later
have a history, a daily sweep looks up others: it follows the trip's picks
first and then the cheapest listed flights, one flight at a time, until its
searches run out. A combination it did not reach has no entry; nothing is
estimated.
"""

from __future__ import annotations

import asyncio
import heapq
import itertools
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from decimal import Decimal

from app.clients.searchapi import FlightQuery, SearchApiError
from app.core.spend import BUDGET_STOP_ERRORS
from app.services.fare_rules import FareRule
from app.services.searchapi_pricing import CONTRADICTION_RATIO, OPEN_LOOKUPS, FlightSource, Step, fare_for, list_leg
from app.services.ticket_fares import OPEN, Fares
from app.services.ticket_pricing import LegOption, excluded_leg_keys

logger = logging.getLogger(__name__)

# Searches in flight at once.
WIDTH = 4


@dataclass(frozen=True)
class _Node:
    """Flights chosen so far. ``step`` listed the last of them; the root has none."""

    chosen: tuple[str, ...] = ()
    option: LegOption | None = None
    step: Step | None = None
    names: frozenset[str] = frozenset()

    @property
    def price(self) -> Decimal:
        return Decimal(self.option["price"]) if self.option is not None else Decimal(0)


@dataclass
class _Start:
    """What is known below one start of a ticket (its first flights), the rest open."""

    best: Decimal | None = None
    looked_up: int = 0
    done: bool = False


@dataclass
class Sweep:
    """One ticket's sweep. ``run`` yields the fares each round found; the counts are for the log."""

    client: FlightSource
    query: FlightQuery
    picks: Sequence[str | None]
    positions: Sequence[int]
    excluded: frozenset[str]
    rule: FareRule
    limit: int
    # Asked before each round: whether the day's searches still allow one.
    may_search: Callable[[], Awaitable[bool]]
    searches: int = 0
    priced: int = 0
    failed: int = 0
    stopped: str | None = None
    _starts: dict[tuple[str, ...], _Start] = field(default_factory=dict)

    async def run(self) -> AsyncIterator[Fares]:
        order = itertools.count()
        queue: list[tuple[int, Decimal, int, _Node]] = [(0, Decimal(0), next(order), _Node())]
        while queue:
            if self.searches >= self.limit:
                self.stopped = "limit"
                return
            if not await self.may_search():
                self.stopped = "budget"
                return
            batch = [heapq.heappop(queue)[3] for _ in range(min(WIDTH, len(queue), self.limit - self.searches))]
            self.searches += len(batch)
            fares, children = await self._round(batch)
            for child in children:
                heapq.heappush(queue, (self._rank(child), child.price, next(order), child))
            if fares:
                yield fares
            if self.failed > WIDTH:
                self.stopped = "failures"
            if self.stopped:
                return

    async def _round(self, batch: Sequence[_Node]) -> tuple[Fares, list[_Node]]:
        """One search for each node, together: the fares found and the flights that follow."""
        results = await asyncio.gather(*(self._visit(node) for node in batch), return_exceptions=True)
        fares: Fares = {}
        children: list[_Node] = []
        for result in results:
            if isinstance(result, dict):
                fares |= result
            elif isinstance(result, list):
                children += result
            elif isinstance(result, BUDGET_STOP_ERRORS):
                self.stopped = "budget"
            elif isinstance(result, SearchApiError):
                self.failed += 1
            else:
                raise result
        return fares, children

    def _rank(self, node: _Node) -> int:
        """Combinations that keep to the trip's picks come first, then those that keep most of them."""
        return sum(1 for pick, key in zip(self.picks, node.chosen, strict=False) if pick is not None and pick != key)

    async def _visit(self, node: _Node) -> Fares | list[_Node]:
        if len(node.chosen) == len(self.query.slices):
            return await self._look_up(node)
        token = node.step.tokens[node.option["key"]] if node.step and node.option else None
        step = await list_leg(self.client, self.query, node.chosen, token)
        if node.option is not None and step.lowest is not None and step.lowest > node.price * CONTRADICTION_RATIO:
            # A wrong answer seen in testing; another day's sweep gets the right one.
            self.failed += 1
            return []
        index = len(node.chosen)
        gone = excluded_leg_keys(self.excluded, self.positions[index], node.chosen[0] if index == 1 else None)
        return [
            _Node((*node.chosen, option["key"]), option, step, node.names | step.airline_names)
            for option in step.options
            if option["key"] not in gone
        ]

    async def _look_up(self, node: _Node) -> Fares:
        assert node.step is not None and node.option is not None
        choice = await fare_for(self.client, self.query, node.step, node.option, self.rule, node.names)
        fares: Fares = {}
        if choice.price is not None:
            self.priced += 1
            fares["|".join(node.chosen)] = str(choice.price)
        for length in range(1, len(node.chosen)):
            start = self._starts.setdefault(node.chosen[:length], _Start())
            if start.done:
                continue
            start.looked_up += 1
            if choice.price is not None and (start.best is None or choice.price < start.best):
                start.best = choice.price
            # As a check prices it: its cheapest lookups, or fewer when the best is the listed lowest.
            if start.best is not None and (start.looked_up >= OPEN_LOOKUPS or start.best <= node.price):
                start.done = True
                key = "|".join([*node.chosen[:length], *([OPEN] * (len(node.chosen) - length))])
                fares[key] = str(start.best)
        return fares
