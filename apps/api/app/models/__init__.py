"""Database models for the Vacation Price Tracker API."""

from app.models.conversation import Conversation
from app.models.device_token import DeviceToken
from app.models.feature_flag import FeatureFlag
from app.models.hotel_cancellation import CancellationReminder, HotelCancellation
from app.models.message import Message
from app.models.notification_outbox import NotificationOutbox
from app.models.notification_rule import NotificationRule
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares, SnapshotTicketPrice
from app.models.subscription import Subscription, UsedTrial
from app.models.trip import Trip
from app.models.trip_compared_flights import TripComparedFlights
from app.models.trip_draft import TripDraft, TripDraftConfirmation
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_extra_costs import TripExtraCosts
from app.models.trip_leg import TripLeg, TripTicket
from app.models.trip_prefs import TripFlightPrefs, TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.models.user import User
from app.models.user_activity_day import UserActivityDay
from app.models.week_comparison import WeekComparison

__all__ = [
    "CancellationReminder",
    "Conversation",
    "DeviceToken",
    "FeatureFlag",
    "HotelCancellation",
    "Message",
    "NotificationOutbox",
    "NotificationRule",
    "PriceSnapshot",
    "SnapshotLegOffers",
    "SnapshotTicketFares",
    "SnapshotTicketPrice",
    "Subscription",
    "Trip",
    "TripDraft",
    "TripExcludedOffer",
    "TripComparedFlights",
    "TripExtraCosts",
    "TripFlightPrefs",
    "TripHotelPrefs",
    "TripLeg",
    "TripPurchase",
    "TripTicket",
    "UsedTrial",
    "User",
    "UserActivityDay",
    "WeekComparison",
]
