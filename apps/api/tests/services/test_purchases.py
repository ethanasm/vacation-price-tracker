"""Tests for the read-time alert adjustment once a side of a trip is bought."""

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from app.core.constants import ThresholdType
from app.services.excluded_offers import BoughtSide
from app.services.purchases import (
    EffectiveAlert,
    describe_purchase,
    effective_alert,
    format_money,
    has_side_to_track,
)


@dataclass
class _Rule:
    threshold_type: ThresholdType = ThresholdType.TRIP_TOTAL
    threshold_value: Decimal = Decimal("2000")
    notify_without_threshold: bool = False
    email_enabled: bool = True


@dataclass
class _Trip:
    track_flights: bool = True
    track_hotels: bool = True


def _bought(kind: str, price: str = "512") -> BoughtSide:
    return BoughtSide(
        id=uuid.uuid4(),
        kind=kind,  # type: ignore[arg-type]
        price=Decimal(price),
        purchased_on=date(2026, 12, 1),
        label="UA 670 / UA 672" if kind == "flight" else "The Ritz",
        offer_key=None,
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
    )


FLIGHTS_BOUGHT = _Trip(track_flights=False)
HOTEL_BOOKED = _Trip(track_hotels=False)
OFF = {"threshold_type": None, "threshold_value": None, "notify_without_threshold": False}


def _off(reason: str) -> EffectiveAlert:
    return EffectiveAlert(**OFF, reason=reason)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (Decimal("1488"), "$1,488"),
        (Decimal("1488.00"), "$1,488"),
        (Decimal("1488.5"), "$1,488.50"),
        (Decimal("1488.505"), "$1,488.51"),
        (Decimal("0.5"), "$0.50"),
        (Decimal("1234567.89"), "$1,234,567.89"),
        (Decimal("12"), "$12"),
    ],
)
def test_format_money(value, expected):
    assert format_money(value) == expected


def test_no_rule_is_none():
    assert effective_alert(None, _Trip(), [_bought("flight")]) is None


def test_email_off_is_none():
    assert effective_alert(_Rule(email_enabled=False), FLIGHTS_BOUGHT, [_bought("flight")]) is None


@pytest.mark.parametrize("threshold_type", list(ThresholdType))
def test_nothing_bought_keeps_the_rule(threshold_type):
    rule = _Rule(threshold_type=threshold_type, threshold_value=Decimal("900"), notify_without_threshold=True)
    assert effective_alert(rule, _Trip(), []) == EffectiveAlert(
        threshold_type=threshold_type,
        threshold_value=Decimal("900"),
        notify_without_threshold=True,
        reason=None,
    )


@pytest.mark.parametrize("threshold_type", list(ThresholdType))
def test_both_bought_is_everything_booked(threshold_type):
    trip = _Trip(track_flights=False, track_hotels=False)
    bought = [_bought("flight"), _bought("hotel")]
    assert effective_alert(_Rule(threshold_type=threshold_type), trip, bought) == _off("Off: everything is booked.")


def test_never_tracked_other_side_is_everything_booked():
    # A flights-only trip whose flights are bought has nothing left, and that
    # line wins over the side-only one.
    trip = _Trip(track_flights=False, track_hotels=False)
    for rule_type in (ThresholdType.TRIP_TOTAL, ThresholdType.FLIGHT_TOTAL):
        rule = _Rule(threshold_type=rule_type)
        assert effective_alert(rule, trip, [_bought("flight")]) == _off("Off: everything is booked.")


def test_flight_rule_off_once_flights_bought():
    rule = _Rule(threshold_type=ThresholdType.FLIGHT_TOTAL)
    assert effective_alert(rule, FLIGHTS_BOUGHT, [_bought("flight")]) == _off("Off: flights are bought.")


def test_hotel_rule_off_once_hotel_booked():
    rule = _Rule(threshold_type=ThresholdType.HOTEL_TOTAL)
    assert effective_alert(rule, HOTEL_BOOKED, [_bought("hotel")]) == _off("Off: the hotel is booked.")


def test_trip_total_converts_to_hotels_after_flights_bought():
    rule = _Rule(threshold_value=Decimal("2000"))
    assert effective_alert(rule, FLIGHTS_BOUGHT, [_bought("flight", "512")]) == EffectiveAlert(
        threshold_type=ThresholdType.HOTEL_TOTAL,
        threshold_value=Decimal("1488"),
        notify_without_threshold=False,
        reason="Watching hotels under $1,488: your $2,000 trip budget minus the $512 you paid for flights.",
    )


def test_trip_total_converts_to_flights_after_hotel_booked():
    rule = _Rule(threshold_value=Decimal("2000"))
    assert effective_alert(rule, HOTEL_BOOKED, [_bought("hotel", "511.50")]) == EffectiveAlert(
        threshold_type=ThresholdType.FLIGHT_TOTAL,
        threshold_value=Decimal("1488.50"),
        notify_without_threshold=False,
        reason="Watching flights under $1,488.50: your $2,000 trip budget minus the $511.50 you paid for the hotel.",
    )


def test_budget_equal_to_paid_is_used_up():
    rule = _Rule(threshold_value=Decimal("512"))
    assert effective_alert(rule, FLIGHTS_BOUGHT, [_bought("flight", "512")]) == _off(
        "Off: the flights used up your $512 trip budget."
    )


def test_budget_below_paid_is_used_up():
    rule = _Rule(threshold_value=Decimal("1500"))
    assert effective_alert(rule, HOTEL_BOOKED, [_bought("hotel", "1999.99")]) == _off(
        "Off: the hotel used up your $1,500 trip budget."
    )


def test_one_cent_left_still_converts():
    rule = _Rule(threshold_value=Decimal("512.01"))
    alert = effective_alert(rule, FLIGHTS_BOUGHT, [_bought("flight", "512")])
    assert alert is not None
    assert alert.threshold_type == ThresholdType.HOTEL_TOTAL
    assert alert.threshold_value == Decimal("0.01")


def test_any_drop_trip_total_follows_the_other_side():
    rule = _Rule(threshold_value=Decimal("2000"), notify_without_threshold=True)
    assert effective_alert(rule, FLIGHTS_BOUGHT, [_bought("flight")]) == EffectiveAlert(
        threshold_type=ThresholdType.HOTEL_TOTAL,
        threshold_value=Decimal("2000"),
        notify_without_threshold=True,
        reason="Watching hotel prices for any drop, since flights are bought.",
    )
    assert effective_alert(rule, HOTEL_BOOKED, [_bought("hotel")]) == EffectiveAlert(
        threshold_type=ThresholdType.FLIGHT_TOTAL,
        threshold_value=Decimal("2000"),
        notify_without_threshold=True,
        reason="Watching flight prices for any drop, since the hotel is booked.",
    )


def test_no_price_means_any_drop():
    # No price can fall to $0, so an alert left at 0 would never fire.
    rule = _Rule(threshold_value=Decimal("0"))
    alert = effective_alert(rule, _Trip(), [])
    assert alert is not None
    assert alert.notify_without_threshold is True
    bought = effective_alert(rule, FLIGHTS_BOUGHT, [_bought("flight")])
    assert bought is not None
    assert bought.notify_without_threshold is True
    assert bought.reason == "Watching hotel prices for any drop, since flights are bought."


def test_any_drop_ignores_the_budget():
    # A paid price over the budget doesn't switch an any-drop rule off.
    rule = _Rule(threshold_value=Decimal("100"), notify_without_threshold=True)
    alert = effective_alert(rule, FLIGHTS_BOUGHT, [_bought("flight", "512")])
    assert alert is not None
    assert alert.threshold_type == ThresholdType.HOTEL_TOTAL
    assert alert.reason == "Watching hotel prices for any drop, since flights are bought."


def test_other_side_rule_is_unchanged():
    # A hotel-only rule doesn't care that flights were bought.
    rule = _Rule(threshold_type=ThresholdType.HOTEL_TOTAL, threshold_value=Decimal("800"))
    assert effective_alert(rule, FLIGHTS_BOUGHT, [_bought("flight")]) == EffectiveAlert(
        threshold_type=ThresholdType.HOTEL_TOTAL,
        threshold_value=Decimal("800"),
        notify_without_threshold=False,
        reason=None,
    )


def test_bought_side_counts_as_untracked_even_if_the_flag_lags():
    # The flag is stored false on mark; a stale true must not resurrect the side.
    rule = _Rule(threshold_type=ThresholdType.FLIGHT_TOTAL)
    assert effective_alert(rule, _Trip(), [_bought("flight")]) == _off("Off: flights are bought.")
    both = effective_alert(_Rule(), _Trip(), [_bought("flight"), _bought("hotel")])
    assert both == _off("Off: everything is booked.")


def test_has_side_to_track():
    assert has_side_to_track(_Trip(), []) is True
    assert has_side_to_track(FLIGHTS_BOUGHT, [_bought("flight")]) is True
    assert has_side_to_track(_Trip(track_hotels=False), [_bought("flight")]) is False
    assert has_side_to_track(_Trip(track_flights=False, track_hotels=False), []) is False
    # A stale true flag on a bought side does not count as tracked.
    assert has_side_to_track(_Trip(), [_bought("flight"), _bought("hotel")]) is False


@pytest.mark.parametrize(
    ("kind", "expected"),
    [("flight", "flights bought Dec 1 for $512"), ("hotel", "hotel booked Dec 1 for $512")],
)
def test_describe_purchase(kind, expected):
    assert describe_purchase(_bought(kind)) == expected
