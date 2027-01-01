"""The dates a comparison looks at: one length of stay, leaving on any day of a window.

Pure, so a window that cannot be searched is refused before anything is paid for.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, timezone

MIN_NIGHTS = 3
MAX_NIGHTS = 14
#: Days to leave on, both ends included.
MAX_WINDOW_DAYS = 60
#: SearchApi's flight calendar looks this far ahead, counted from today at UTC-12, both ends included.
HORIZON_DAYS = 330
_CALENDAR_ZONE = timezone(timedelta(hours=-12))
#: One calendar search covers at most 200 pairs of an outbound and a return day. The pairs wanted lie on a
#: diagonal, so the largest square that fits (14 x 14 = 196) covers the most of them.
BLOCK_DAYS = 14


class WindowError(ValueError):
    """The window cannot be searched. The message is written for the user."""


@dataclass(frozen=True)
class Stay:
    depart: date
    back: date


@dataclass(frozen=True)
class Block:
    """One calendar search: every outbound day with every return day."""

    depart_from: date
    depart_to: date
    return_from: date
    return_to: date

    @property
    def pairs(self) -> int:
        return ((self.depart_to - self.depart_from).days + 1) * ((self.return_to - self.return_from).days + 1)


def calendar_today(now: datetime | None = None) -> date:
    """Today as the flight calendar counts it."""
    return (now or datetime.now(UTC)).astimezone(_CALENDAR_ZONE).date()


@dataclass(frozen=True)
class Window:
    """Leave on any day from ``first`` to ``last``, and fly back ``nights`` days later."""

    first: date
    last: date
    nights: int

    def check(self, now: datetime | None = None) -> None:
        """Raise :class:`WindowError` unless every stay in the window can be searched."""
        if not MIN_NIGHTS <= self.nights <= MAX_NIGHTS:
            raise WindowError(f"Pick a stay of {MIN_NIGHTS} to {MAX_NIGHTS} nights.")
        if self.last < self.first:
            raise WindowError("The last day to leave is before the first one.")
        if self.days > MAX_WINDOW_DAYS:
            raise WindowError(f"Pick at most {MAX_WINDOW_DAYS} days to leave on. This is {self.days}.")
        # The user's own today can be a day ahead of the calendar's, and never behind it.
        now = now or datetime.now(UTC)
        if self.first < calendar_today(now):
            raise WindowError("The first day to leave has passed.")
        latest = calendar_today(now) + timedelta(days=HORIZON_DAYS - self.nights)
        if self.last > latest:
            raise WindowError(f"Prices don't reach that far yet. For {self.nights} nights, leave by {latest:%B %-d, %Y}.")

    @property
    def days(self) -> int:
        return (self.last - self.first).days + 1

    def stays(self) -> Iterator[Stay]:
        for day in range(self.days):
            depart = self.first + timedelta(days=day)
            yield Stay(depart, depart + timedelta(days=self.nights))

    def blocks(self) -> list[Block]:
        """The calendar searches that cover every stay once."""
        found = []
        for start in range(0, self.days, BLOCK_DAYS):
            depart_from = self.first + timedelta(days=start)
            depart_to = min(depart_from + timedelta(days=BLOCK_DAYS - 1), self.last)
            stay = timedelta(days=self.nights)
            found.append(Block(depart_from, depart_to, depart_from + stay, depart_to + stay))
        return found
