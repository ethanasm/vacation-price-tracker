"""How a trip's price alert applies once a side of the trip is bought.

The stored ``NotificationRule`` is never rewritten on a purchase: the alert in
force is derived at read time by :func:`effective_alert`, so undoing a purchase
restores the original alert with no stored "before" state. The ``reason`` it
returns is user-facing copy, rendered verbatim by both clients and the alert
email.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Protocol

from app.core.constants import ThresholdType
from app.models.notification_rule import NotificationRule
from app.services.excluded_offers import BoughtSide

_CENTS = Decimal("0.01")

_SIDE_TYPE = {"flight": ThresholdType.FLIGHT_TOTAL, "hotel": ThresholdType.HOTEL_TOTAL}

_EVERYTHING_BOOKED = "Off: everything is booked."
_SIDE_ONLY_OFF = {"flight": "Off: flights are bought.", "hotel": "Off: the hotel is booked."}
_ANY_DROP = {
    "flight": "Watching hotel prices for any drop, since flights are bought.",
    "hotel": "Watching flight prices for any drop, since the hotel is booked.",
}
_CONVERTED = {
    "flight": "Watching hotels under {x}: your {budget} trip budget minus the {paid} you paid for flights.",
    "hotel": "Watching flights under {x}: your {budget} trip budget minus the {paid} you paid for the hotel.",
}
_USED_UP = {
    "flight": "Off: the flights used up your {budget} trip budget.",
    "hotel": "Off: the hotel used up your {budget} trip budget.",
}


class _Rule(Protocol):
    threshold_type: ThresholdType
    threshold_value: Decimal
    notify_without_threshold: bool
    email_enabled: bool


class _Trip(Protocol):
    track_flights: bool
    track_hotels: bool


@dataclass(frozen=True)
class EffectiveAlert:
    """The alert in force for a trip. A ``threshold_type`` of None means off."""

    threshold_type: ThresholdType | None
    threshold_value: Decimal | None
    notify_without_threshold: bool
    reason: str | None


def format_money(value: Decimal) -> str:
    """``$1,488`` when whole, ``$1,488.50`` otherwise (rounded half up to cents)."""
    cents = value.quantize(_CENTS, rounding=ROUND_HALF_UP)
    if cents == cents.to_integral_value():
        return f"${cents:,.0f}"
    return f"${cents:,.2f}"


def has_side_to_track(trip: _Trip, bought: Iterable[BoughtSide]) -> bool:
    """True when some side is tracked and not bought.

    A bought side counts as untracked whatever its stored flag says. A trip
    with no side left is not checked: no sweep, no refresh, no alert.
    """
    kinds = {side.kind for side in bought}
    return (trip.track_flights and "flight" not in kinds) or (trip.track_hotels and "hotel" not in kinds)


_PURCHASE_VERB = {"flight": "flights bought", "hotel": "hotel booked"}


def describe_purchase(side: BoughtSide) -> str:
    """``flights bought Dec 10 for $512``: a purchase in a sentence, without its label."""
    day = side.purchased_on
    return f"{_PURCHASE_VERB[side.kind]} {day:%b} {day.day} for {format_money(side.price)}"


def purchase_facts(side: BoughtSide) -> dict[str, Any]:
    """A purchase as plain JSON values, for the chat tools."""
    return {
        "kind": side.kind,
        "price": float(side.price),
        "purchased_on": side.purchased_on.isoformat(),
        "label": side.label,
    }


def _off(reason: str) -> EffectiveAlert:
    return EffectiveAlert(threshold_type=None, threshold_value=None, notify_without_threshold=False, reason=reason)


def rearm_if_changed(
    rule: NotificationRule, threshold_type: ThresholdType, threshold_value: Decimal, notify_without_threshold: bool
) -> None:
    """Forget the last alert when an edit makes ``rule`` a different alert. Call before applying the edit.

    The last alerted price belongs to the old alert: kept, it would hold a new
    one silent until the price beat it, or compare a hotel price with a total.
    """

    def meaning(kind: ThresholdType, value: Decimal, any_drop: bool) -> tuple[ThresholdType, Decimal | None]:
        return kind, None if any_drop or value <= 0 else value

    before = meaning(rule.threshold_type, rule.threshold_value, rule.notify_without_threshold)
    if meaning(threshold_type, threshold_value, notify_without_threshold) != before:
        rule.last_notified_price = None
        rule.last_notified_at = None


def effective_alert(rule: _Rule | None, trip: _Trip, bought: Iterable[BoughtSide]) -> EffectiveAlert | None:
    """The alert that applies to ``trip`` given the sides already ``bought``.

    None when there is no rule or its email is off (no adjustment to show).
    ``trip``'s tracking flags are as stored; a bought side counts as untracked
    either way. A price of 0 means none was set, so the alert is on any drop:
    no price can fall to $0, and an alert left on must be able to fire.
    """
    if rule is None or not rule.email_enabled:
        return None
    any_drop = rule.notify_without_threshold or rule.threshold_value <= 0
    unchanged = EffectiveAlert(
        threshold_type=rule.threshold_type,
        threshold_value=rule.threshold_value,
        notify_without_threshold=any_drop,
        reason=None,
    )
    by_kind = {side.kind: side for side in bought}
    if not by_kind:
        return unchanged

    tracked = {
        "flight": trip.track_flights and "flight" not in by_kind,
        "hotel": trip.track_hotels and "hotel" not in by_kind,
    }
    if not any(tracked.values()):
        return _off(_EVERYTHING_BOOKED)

    for kind, side_type in _SIDE_TYPE.items():
        if rule.threshold_type == side_type and kind in by_kind:
            return _off(_SIDE_ONLY_OFF[kind])

    if rule.threshold_type == ThresholdType.TRIP_TOTAL and len(by_kind) == 1:
        [(kind, side)] = by_kind.items()
        other_type = _SIDE_TYPE["hotel" if kind == "flight" else "flight"]
        if any_drop:
            return EffectiveAlert(
                threshold_type=other_type,
                threshold_value=rule.threshold_value,
                notify_without_threshold=True,
                reason=_ANY_DROP[kind],
            )
        budget = format_money(rule.threshold_value)
        remaining = rule.threshold_value - side.price
        if remaining <= 0:
            return _off(_USED_UP[kind].format(budget=budget))
        return EffectiveAlert(
            threshold_type=other_type,
            threshold_value=remaining,
            notify_without_threshold=False,
            reason=_CONVERTED[kind].format(x=format_money(remaining), budget=budget, paid=format_money(side.price)),
        )

    return unchanged
