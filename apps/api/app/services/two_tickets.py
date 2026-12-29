"""A round trip as two one-way tickets.

A round trip is priced as one ticket. Two one-way tickets for the same flights
can cost less, so each check also lists both legs' one-way fares and saves
them on the snapshot (``raw_data["two_tickets"]``, by ticket id). Trip detail
adds them up for the current picks, whatever was picked when the check ran.
Each fare is one a provider listed for exactly that flight, on one ticket.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from decimal import Decimal
from typing import Any

from app.models.trip_leg import TripLeg
from app.schemas.trip import TripTicketOut, TwoTicketFare, TwoTicketFlight
from app.services.ticket_pricing import LegOption

# Below this the two prices read the same once rounded to dollars.
MIN_SAVINGS = Decimal(1)
_KEPT = ("key", "label", "price", "carriers", "departure_time", "arrival_time")


def one_way_list(options: Iterable[LegOption], gone: frozenset[str]) -> list[dict[str, Any]]:
    """One leg's one-way fares to save: each flight once, cheapest first, without its segments."""
    best: dict[str, LegOption] = {}
    for option in options:
        known = best.get(option["key"])
        if option["key"] not in gone and (known is None or Decimal(option["price"]) < Decimal(known["price"])):
            best[option["key"]] = option
    ranked = sorted(best.values(), key=lambda option: Decimal(option["price"]))
    return [{name: option[name] for name in _KEPT} for option in ranked]  # type: ignore[literal-required]


def _cheapest_pair(
    outbound: Sequence[Mapping[str, Any]], returns: Sequence[Mapping[str, Any]]
) -> tuple[Mapping[str, Any], Mapping[str, Any]] | None:
    """The cheapest outbound and return that leaves after it lands (both times are local to the destination)."""
    pairs = [
        (out, ret)
        for out in outbound
        for ret in returns
        if str(ret["departure_time"])[:16] > str(out["arrival_time"])[:16]
    ]
    return min(pairs, key=lambda pair: Decimal(pair[0]["price"]) + Decimal(pair[1]["price"]), default=None)


def two_ticket_fare(
    saved: Mapping[str, Any] | None, legs: Sequence[TripLeg], ticket: TripTicketOut, search: str | None
) -> TwoTicketFare | None:
    """The ticket's current flights as two tickets, when that beats one ticket or one ticket has no fare.

    None when the check listed no one-way fare for a picked flight, or asked
    for other travelers, another cabin, stops or airlines (``search``).
    """
    lists = (saved or {}).get(str(ticket.id))
    if ticket.kind != "round_trip" or len(legs) != 2 or not lists or lists.get("search") != search:
        return None
    if ticket.price is None and ticket.status != "pick_not_found":
        return None
    out_leg, ret_leg = legs
    pair = _cheapest_pair(
        [o for o in lists["outbound"] if out_leg.picked_key in (None, o["key"])],
        [o for o in lists["return"] if ret_leg.picked_key in (None, o["key"])],
    )
    if pair is None:
        return None
    total = Decimal(pair[0]["price"]) + Decimal(pair[1]["price"])
    savings = None if ticket.price is None else ticket.price - total
    if savings is not None and savings < MIN_SAVINGS:
        return None
    return TwoTicketFare(
        total=total,
        savings=savings,
        flights=[
            TwoTicketFlight(leg_id=leg.id, key=o["key"], label=o["label"], price=o["price"], carriers=o["carriers"])
            for leg, o in zip(legs, pair, strict=True)
        ],
    )


def one_ticket_insights(insights: dict[str, Any] | None, cheapest: Decimal | None) -> dict[str, Any] | None:
    """Google's route insights for a round trip priced as one ticket.

    Google's level is for its lowest price, two one-way tickets included, so
    "low" may be a price the one ticket does not reach. It is kept only when
    the cheapest one-ticket price is within the low end of Google's usual range.
    "Typical" and "high" stay: one ticket costs at least as much.
    """
    if insights is None or insights.get("price_level") != "low":
        return insights
    low = insights.get("typical_low")
    if low is not None and cheapest is not None and cheapest <= Decimal(low):
        return insights
    return {**insights, "price_level": None, "price_level_code": None}
