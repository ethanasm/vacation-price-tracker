"""What an account's plan allows. The one place to change these numbers.

Accounts on ``COST_CAP_EXEMPT_EMAILS`` have no such limits. Everyone else's
checks have to cost less than a subscription brings in.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Plan:
    #: SearchApi searches one trip's check makes at most in the usual case.
    check_searches: int
    #: Searches a day, per ticket, for flight combinations beyond the picked ones.
    extra_searches: int


STANDARD = Plan(check_searches=9, extra_searches=10)
