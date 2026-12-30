"""What each kind of account may do. The one place to change the price and the limits.

Accounts on ``COST_CAP_EXEMPT_EMAILS`` have none of these limits. Everyone
else's use has to cost less than a subscription brings in: at $4.99 Apple
leaves $4.24, and a subscriber can use 900 searches ($3.60) and $0.25 of chat a
month. Until the ``subscriptions`` flag is on, only the limits on one check and
on extra searches apply.
"""

from __future__ import annotations

from dataclasses import dataclass

#: A month, in US dollars. The stores hold the price people are charged.
PRICE_USD = 4.99
TRIAL_DAYS = 14
#: The product id in App Store Connect and the price's lookup key in Stripe. A new price is a new id,
#: put first: the first one is sold, and the others keep their subscribers.
PRODUCT_IDS = ("vpt_monthly",)
#: Days a check goes on after a payment fails, when the store names no date (Apple's grace period).
GRACE_DAYS = 16
#: Hours a subscriber stays in past the end of a period while the payment provider can't be asked if it renewed.
UNCONFIRMED_HOURS = 24
#: Searches in a period that extra flight combinations leave for refreshes and new picks: five checks.
EXTRAS_LEAVE = 45
#: Trips an account may keep, past and paused ones included.
STORED_TRIPS = 50


@dataclass(frozen=True)
class Plan:
    #: Active trips. Past and paused ones don't count.
    trips: int
    #: SearchApi searches in a period: a paid month, a calendar month, or the whole trial.
    searches: int
    #: US dollars of AI chat in the same period.
    chat_usd: float
    #: SearchApi searches one trip's check makes at most in the usual case. A trip bought as five or
    #: more tickets needs up to 14, so three of those can run out of checks before the period ends.
    check_searches: int = 9
    #: Searches a day, per ticket, for flight combinations beyond the picked ones.
    extra_searches: int = 10


STANDARD = Plan(trips=3, searches=900, chat_usd=0.25)
#: One trip for ``TRIAL_DAYS``, the length set in both stores: 126 searches of daily checks, and the rest for refreshes and picks.
TRIAL = Plan(trips=1, searches=200, chat_usd=0.10)
