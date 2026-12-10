"""Fixture builders for fast-flights tests.

Fabricates Google Flights result pages with the same embedded-JS payload
shape the live site serves (verified 2026-07): itinerary sections at
``payload[3][0]`` (best) and ``payload[2][0]`` (other), airline metadata at
``payload[7][1][1]``, per-segment identity at ``segment[22]``, and the price
insights block at ``payload[5]`` (verified 2026-12).
"""

from __future__ import annotations

import json
from typing import Any


def seg_array(
    frm: str = "SFO",
    to: str = "LAX",
    dep: tuple = ((2026, 9, 15), (8, 30)),
    arr: tuple = ((2026, 9, 15), (10, 5)),
    duration: int | None = 95,
    carrier: str | None = "AS",
    number: str | None = "943",
    airline: str = "Alaska Airlines",
    plane: str = "Boeing 737",
) -> list:
    seg: list[Any] = [None] * 33
    seg[3] = frm
    seg[4] = f"{frm} International Airport"
    seg[5] = f"{to} International Airport"
    seg[6] = to
    seg[8] = list(dep[1])
    seg[10] = list(arr[1])
    seg[11] = duration
    seg[17] = plane
    seg[20] = list(dep[0])
    seg[21] = list(arr[0])
    seg[22] = [carrier, number, None, airline]
    return seg


def itin_array(price: int | None, segs: list[list], names: list[str] | None = None) -> list:
    flight: list[Any] = [None, names if names is not None else [], segs]
    return [flight, [[None, price]]]


def insights_array(
    level: Any = 3,
    lowest: int | None = 159,
    typical_low: int | None = 90,
    typical_high: int | None = 210,
    history: list | None = None,
) -> list:
    """``payload[5]`` price-insights block, shaped like the live page (2026-12).

    Indexes 2 and 3 (undecoded, e.g. ``110`` / ``-50``) and the trailing
    booking-window entries are carried along so the parser sees the full shape.
    """
    if history is None:
        history = [[1791615600000, 189], [1791702000000, 159]]
    return [
        level,
        [None, lowest],
        [None, 110],
        [None, -50],
        [None, typical_low],
        [None, typical_high],
        1,
        None,
        None,
        None,
        [history],
        [[1796875527427300, 16327636, 537882428], None, None, None, None, [[22]]],
        "New York",
        [[[2026, 10, 23], 104, [3, 3]], [[2027, 1, 21], 14, [3, 1]], [[2026, 12, 9], 57], [None, 32]],
    ]


def page_html(
    best: list | None = None,
    other: list | None = None,
    airlines: list[tuple[str, str]] | None = None,
    insights: Any = None,
) -> str:
    best = best or []
    other = other or []
    if airlines is None:
        airlines = [("AS", "Alaska Airlines"), ("UA", "United"), ("AA", "American")]
    payload: list[Any] = [None] * 8
    payload[2] = [other or None]
    payload[3] = [best or None, len(best) + len(other)]
    payload[5] = insights
    payload[7] = [None, [[], [list(a) for a in airlines]]]
    data = json.dumps(payload)
    return (
        "<html><body><script class=\"ds:1\">"
        f"AF_initDataCallback({{key: 'ds:1', hash: '1', data:{data}, sideChannel: {{}}}});"
        "</script></body></html>"
    )


def error_page_html() -> str:
    return (
        "<html><body><script class=\"ds:1\">"
        "AF_initDataCallback({key: 'ds:1', data: [], errorHasStatus: true, sideChannel: {}});"
        "</script></body></html>"
    )
