"""Made-up sellers for the Book step in development, used when MOCK_PRICES=true."""

from __future__ import annotations

from decimal import Decimal

from app.clients.searchapi import BookingLink, HotelSeller, SellerFare, SellerList

_MOCK_LINK = BookingLink("https://example.com/")


def mock_sellers(price: Decimal, cabin: str, airline: str) -> SellerList:
    """Fares a ticket could have when its tracked one costs ``price``."""
    name = cabin.replace("_", " ").title()
    seat = ("Free seat selection", "Free change, possible fare difference", "Fare non-refundable")
    return SellerList(
        segments=(),
        fares=(
            SellerFare(airline, price, name, seat, bags=("1 free carry-on", "1st checked bag: $75"), link=_MOCK_LINK),
            SellerFare(
                airline,
                price + 140,
                f"{name} Refundable",
                ("Free seat selection", "Free change", "Full refund for cancellations"),
                bags=("1 free carry-on", "1 free checked bag"),
                link=_MOCK_LINK,
            ),
            SellerFare(airline, price - 95, "Basic Economy", ("No seat selection", "No changes"), link=_MOCK_LINK),
            SellerFare("Budget Trips", price - 60, link=_MOCK_LINK),
        ),
    )


def mock_hotel_sellers(price: Decimal) -> list[HotelSeller]:
    """Sites that could sell a stay tracked at ``price``."""
    return [
        HotelSeller("Booking.com", price, _MOCK_LINK, "Jun 15", 2),
        HotelSeller("Expedia.com", price + 12, _MOCK_LINK, None, 2),
        HotelSeller("Hotels.com", price + 12, _MOCK_LINK, "Jun 12", 2),
    ]
