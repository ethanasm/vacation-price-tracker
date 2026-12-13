"""Manual check: Google's return list for a selected outbound (not run in CI).

Usage: uv run python apps/api/scripts/check_selected_outbound.py ORIGIN DEST DEPART RETURN

Fetches the round-trip page, selects the cheapest nonstop outbound, fetches the
return list for it and exits non-zero unless the cheapest return's total equals
the outbound's round-trip price (both are round-trip totals for the same pair).
Makes two Google calls; skips the daily budget counter.
"""

import asyncio
import os
import sys

# The app's settings require these; this script touches none of them.
for _name in ("SECRET_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GROQ_API_KEY"):
    os.environ.setdefault(_name, "unused-by-this-script")
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")

from app.clients.fast_flights import FastFlightsClient, selected_from_segments  # noqa: E402


async def _no_budget() -> None:
    return None


def _flights(itinerary) -> str:
    return " + ".join(seg.designator or "?" for seg in itinerary.segments)


async def main(origin: str, dest: str, depart: str, ret: str) -> int:
    FastFlightsClient._enforce_global_budget = staticmethod(_no_budget)  # type: ignore[method-assign]
    client = FastFlightsClient()
    outbound_page = await client.fetch_outbound_page(origin, dest, depart, ret)
    nonstops = [i for i in outbound_page.itineraries if len(i.segments) == 1 and i.price is not None]
    if not nonstops:
        print("no priced nonstop outbound on the page")
        return 2
    outbound = min(nonstops, key=lambda i: i.price)
    selected = selected_from_segments(outbound.segments)
    print(f"outbound {_flights(outbound)}  round trip ${outbound.price}  ({len(outbound_page.itineraries)} options)")

    return_page = await client.fetch_return_page(origin, dest, depart, ret, selected)
    returns = sorted((i for i in return_page.itineraries if i.price is not None), key=lambda i: i.price)
    for itinerary in returns[:8]:
        print(f"  return {_flights(itinerary)}  total ${itinerary.price}")
    if not returns:
        print("no priced returns")
        return 1
    if returns[0].price != outbound.price:
        print(f"MISMATCH: cheapest return total ${returns[0].price} != outbound round trip ${outbound.price}")
        return 1
    print("OK: cheapest return total equals the outbound's round-trip price")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 5:
        print(__doc__)
        sys.exit(2)
    sys.exit(asyncio.run(main(*sys.argv[1:])))
