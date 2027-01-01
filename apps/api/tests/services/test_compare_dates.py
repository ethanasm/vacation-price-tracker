"""Windows of departure days, and the calendar searches that cover them (V12, V13)."""

from datetime import UTC, date, datetime, timedelta
from itertools import product

import pytest
from app.services.compare_dates import HORIZON_DAYS, Window, WindowError, calendar_today

NOW = datetime(2027, 1, 1, 20, tzinfo=UTC)


def days(first: date, last: date) -> list[date]:
    return [first + timedelta(days=n) for n in range((last - first).days + 1)]


@pytest.mark.parametrize(
    "window",
    [
        Window(date(2027, 10, 1), date(2027, 11, 12), 14),
        Window(date(2027, 1, 30), date(2027, 3, 2), 3),  # Two month ends.
        Window(date(2028, 2, 20), date(2028, 3, 20), 9),  # A leap day.
        Window(date(2027, 6, 1), date(2027, 6, 1), 7),
        Window(date(2027, 6, 1), date(2027, 6, 14), 7),
        Window(date(2027, 6, 1), date(2027, 6, 15), 7),
    ],
)
def test_the_blocks_cover_every_stay_exactly_once(window):
    wanted = {(d, d + timedelta(days=window.nights)) for d in days(window.first, window.last)}
    covered = [
        pair
        for block in window.blocks()
        for pair in product(days(block.depart_from, block.depart_to), days(block.return_from, block.return_to))
        if pair[1] - pair[0] == timedelta(days=window.nights)
    ]
    assert sorted(covered) == sorted(wanted)
    assert {(s.depart, s.back) for s in window.stays()} == wanted
    for block in window.blocks():
        pairs = len(days(block.depart_from, block.depart_to)) * len(days(block.return_from, block.return_to))
        assert block.pairs == pairs <= 200


def test_sixty_days_take_five_searches_and_a_full_one_has_196_pairs():
    window = Window(date(2027, 10, 1), date(2027, 11, 29), 7)
    assert window.days == 60
    assert [block.pairs for block in window.blocks()] == [196, 196, 196, 196, 16]


@pytest.mark.parametrize("nights", [3, 14])
def test_the_shortest_and_longest_stays_are_fine(nights):
    Window(date(2027, 6, 1), date(2027, 7, 30), nights).check(NOW)


@pytest.mark.parametrize(
    ("window", "says"),
    [
        (Window(date(2027, 6, 1), date(2027, 6, 9), 2), "3 to 14 nights"),
        (Window(date(2027, 6, 1), date(2027, 6, 9), 15), "3 to 14 nights"),
        (Window(date(2027, 6, 1), date(2027, 7, 31), 7), "This is 61"),
        (Window(date(2027, 6, 9), date(2027, 6, 1), 7), "before the first"),
        (Window(date(2026, 12, 31), date(2027, 1, 9), 7), "has passed"),
    ],
)
def test_a_window_that_cannot_be_searched_says_why(window, says):
    with pytest.raises(WindowError, match=says):
        window.check(NOW)


def test_the_last_return_counts_toward_the_horizon():
    latest = calendar_today(NOW) + timedelta(days=HORIZON_DAYS)
    Window(latest - timedelta(days=20), latest - timedelta(days=7), 7).check(NOW)
    # The flight out is inside the horizon, the one back a day past it.
    with pytest.raises(WindowError, match="leave by November 20, 2027"):
        Window(latest - timedelta(days=20), latest - timedelta(days=6), 7).check(NOW)


def test_today_is_counted_at_utc_minus_12():
    assert calendar_today(datetime(2027, 1, 2, 11, 59, tzinfo=UTC)) == date(2027, 1, 1)
    assert calendar_today(datetime(2027, 1, 2, 12, tzinfo=UTC)) == date(2027, 1, 2)
