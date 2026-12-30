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

    #: Each combination looked up: its listed price, and the allowed fare (None when none is allowed).
    looked_up: list[tuple[Decimal, Decimal | None]] = field(default_factory=list)
    #: Listed prices of combinations nothing is known about because their search failed.
    unknown: list[Decimal] = field(default_factory=list)
    done: bool = False

    def best(self, waiting: Decimal | None) -> Decimal | None:
        """The cheapest fare below this start, once nothing unasked can beat it.

        ``waiting`` is the lowest listed price not looked up yet. As a check
        prices it, ``OPEN_LOOKUPS`` answers at or under that price are enough.
        """
        bound = min((p for p in (waiting, *self.unknown) if p is not None), default=None)
        fares = [fare for _, fare in self.looked_up if fare is not None]
        if fares and (bound is None or min(fares) <= bound):
            return min(fares)
        cheapest = [fare for listed, fare in self.looked_up if bound is None or listed <= bound]
        known = [fare for fare in cheapest if fare is not None]
        return min(known) if known and len(cheapest) >= OPEN_LOOKUPS else None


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
    # How many answers so far came from the check before it, and cost no search.
    reused: Callable[[], int] = lambda: 0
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
            before = self.reused()
            self.searches += len(batch)
            fares, children = await self._round(batch)
            self.searches -= self.reused() - before
            for child in children:
                heapq.heappush(queue, (self._rank(child), child.price, next(order), child))
            fares |= self._open_fares([item[3] for item in queue])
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
        for node, result in zip(batch, results, strict=True):
            if isinstance(result, BaseException):
                self._forget(node)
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
            self._forget(node)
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
        choice = await fare_for(self.client, self.query, node.step, node.option, self.rule, node.names, node.chosen[:-1])
        fares: Fares = {}
        if choice.price is not None:
            self.priced += 1
            fares["|".join(node.chosen)] = str(choice.price)
        for start in self._starts_of(node):
            start.looked_up.append((node.price, choice.price))
        return fares

    def _starts_of(self, node: _Node) -> list[_Start]:
        return [self._starts.setdefault(node.chosen[:n], _Start()) for n in range(1, len(node.chosen))]

    def _forget(self, node: _Node) -> None:
        """A failed search leaves everything from its listed price up unknown."""
        starts = self._starts_of(node)
        if 0 < len(node.chosen) < len(self.query.slices):
            starts.append(self._starts.setdefault(node.chosen, _Start()))
        for start in starts:
            start.unknown.append(node.price)

    def _open_fares(self, waiting: Sequence[_Node]) -> Fares:
        """The fare of each start with the rest open, for those now settled."""
        fares: Fares = {}
        for chosen, start in self._starts.items():
            if start.done:
                continue
            best = start.best(min((n.price for n in waiting if n.chosen[: len(chosen)] == chosen), default=None))
            if best is not None:
                start.done = True
                fares["|".join([*chosen, *([OPEN] * (len(self.query.slices) - len(chosen)))])] = str(best)
        return fares
