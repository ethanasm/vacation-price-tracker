"""What each kind of account may do. The one place to change the price and the limits.

Accounts on ``COST_CAP_EXEMPT_EMAILS`` have none of these limits. Everyone
else's use has to cost less than a subscription brings in: at $4.99 Apple
leaves $4.24, and a subscriber can use 900 searches ($3.60) and $0.25 of chat a
month. Until the ``subscriptions`` flag is on, only the limits on one check and
on extra searches apply.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

Currency = Literal["usd", "eur", "gbp", "czk", "dkk", "huf", "pln", "ron", "sek"]
#: A month, by currency. Checkout refuses to start unless Stripe's price says exactly the same.
#: Tax comes on top in dollars and is inside the others, as EU and UK law asks.
#: The same as in the App Store. Left to itself, Stripe would convert the euros at a rate of its own.
PRICES: dict[Currency, float] = {
    "usd": 4.99,
    "eur": 5.99,
    "gbp": 4.99,
    "czk": 129,
    "dkk": 39,
    "huf": 1990,
    "pln": 24.99,
    "ron": 29.99,
    "sek": 69,
}
#: Where that is neither dollars nor, in the EU, euros.
_OWN_MONEY: dict[str, Currency] = {
    "GB": "gbp", "CZ": "czk", "DK": "dkk", "HU": "huf", "PL": "pln", "RO": "ron", "SE": "sek",
}  # fmt: skip
#: The 27, then the parts of France and Finland that are in the EU under a country code of their own.
EU_COUNTRIES = frozenset(
    "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK GF GP MF MQ RE YT AX".split()
)
#: Where the website sells. Adding a country takes a price that follows its tax rules, here and in Stripe.
#: Apple decides for itself. Whoever subscribed already keeps everything, wherever they are.
WEB_COUNTRIES = EU_COUNTRIES | {"US", "GB"}
#: Of those, where it takes real money. The launch is US only (Ethan, 2026-12-30); the rest can be tried in
#: test mode. Before the UK opens, its law asks for an email after the first charge and one after a cancellation.
LIVE_COUNTRIES = frozenset({"US"})
#: Days someone in the EU or the UK can end the contract and get the money back.
WITHDRAWAL_DAYS = 14
TRIAL_DAYS = 14
#: The product id in App Store Connect and the price's lookup key in Stripe. A new price is a new id,
#: put first: the first one is sold, and the others keep their subscribers.
PRODUCT_IDS = ("vpt_monthly",)
#: Hours a subscriber stays in past the end of a period while nobody has said if it renewed. A reported failure ends it at once.
UNCONFIRMED_HOURS = 24
#: Searches in a period that extra flight combinations leave for refreshes and new picks: five checks.
EXTRAS_LEAVE = 45
#: Part of the coming checks' searches kept on top, for the ones sent twice: 1 in 25 to 60 was, when measured
#: on 2027-01-01 (a search that is slow to answer goes out again, and SearchApi bills both).
RETRIES_KEPT = 0.05
#: Trips an account may keep, past and paused ones included.
STORED_TRIPS = 50

#: Accounts that purchases from Apple's test mode keep open at once in production: those that bought or renewed last.
#: Its reviewers buy that way on our live server, and so does everyone on TestFlight, for nothing.
TEST_PURCHASE_ACCOUNTS = 10


def currency_for(country: str | None) -> Currency:
    """What someone in ``country`` (ISO code) pays in."""
    return _OWN_MONEY.get(country or "") or ("eur" if country in EU_COUNTRIES else "usd")


def sold_in(country: str | None, *, live: bool) -> bool:
    """Whether the website takes new subscribers from ``country``. None (no Cloudflare in front) only while testing."""
    if country is None:
        return not live
    return country in (LIVE_COUNTRIES if live else WEB_COUNTRIES)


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
    #: The most comparisons of dates in a period. Fewer fit when daily checks need the searches, so no
    #: screen may promise this number.
    comparisons: int = 3


STANDARD = Plan(trips=3, searches=900, chat_usd=0.25)
#: One trip for ``TRIAL_DAYS``, the length set in both stores: 126 searches of daily checks, and the rest for refreshes and picks.
TRIAL = Plan(trips=1, searches=200, chat_usd=0.10, comparisons=2)
