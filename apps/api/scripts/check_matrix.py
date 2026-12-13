"""Manual live check of the ITA Matrix client. Not run in CI.

    PYTHONPATH=apps/api uv run python apps/api/scripts/check_matrix.py

Runs, five seconds apart:
  (a) SFO-NRT 2027-05-04 pinned UA837 and KIX-SFO 2027-05-18 pinned UA34;
  (b) the same with the return open;
  (c) the return pinned to a connecting option from (b), through route_code;
  (d) one search per cabin, both legs open (a pin forces a carrier that may
      not sell the cabin: United sells no First on UA837);
  (e) the booking details of the economy search's solutions (up to
      MATRIX_DETAILS_MAX), in one batch.
Exits non-zero unless (a) and (c) return a solution whose flights equal the
pins, (b) returns more than one return option, every cabin returns
solutions, and (e) returns details for every solution asked, each matching
its legs' flights, ends and times.

The key is kept in memory and the per-user and global call counters are
skipped, so the check needs no Redis and charges no one.
"""

from __future__ import annotations

import asyncio
import sys

import app.clients.ita_matrix as matrix
from app.clients.ita_matrix import MATRIX_DETAILS_MAX, ItaMatrixClient, MatrixError, MatrixSlice, route_code
from app.services.ticket_pricing import attach_segments

PAUSE_SECONDS = 5
OUT = MatrixSlice("SFO", "NRT", "2027-05-04", "UA837")
BACK = ("KIX", "SFO", "2027-05-18")


class MemoryRedis:
    def __init__(self) -> None:
        self.store: dict[str, str] = {}

    async def get(self, key: str) -> str | None:
        return self.store.get(key)

    async def set(self, key: str, value: str, ex: int | None = None) -> None:
        self.store[key] = value


async def _always_within_budget(metric: str, amount: int, limit: int) -> tuple[bool, int]:
    return True, 0


async def _charge_no_one(provider: str) -> None:
    return None


def _honors(solutions: list[matrix.MatrixSolution], pins: list[str | None]) -> bool:
    for sol in solutions:
        if all(pin is None or " ".join(leg.flights) == pin for leg, pin in zip(sol.legs, pins, strict=True)):
            return True
    return False


async def _check_details(
    client: ItaMatrixClient, slices: list[MatrixSlice], solutions: list[matrix.MatrixSolution]
) -> list[str]:
    """(e): every solution asked comes back with details that match its legs."""
    asked = solutions[:MATRIX_DETAILS_MAX]
    try:
        details = await client.segment_details(slices, asked, adults=1, cabin="economy")
    except MatrixError as exc:
        print(f"(e): MatrixError {exc}")
        return ["(e) details failed"]
    filled = attach_segments(asked, details)
    complete = sum(1 for sol in filled if all(leg.segments for leg in sol.legs))
    print(f"(e) details: {len(details)} of {len(asked)} returned, {complete} solutions fully filled")
    for leg in filled[0].legs if filled else []:
        print(
            "    "
            + "; ".join(
                f"{s.flight} {s.origin} {s.departure:%H:%M} {s.destination} {s.arrival:%H:%M}" for s in leg.segments
            )
        )
    if not asked or len(details) != len(asked) or complete != len(asked):
        return ["(e) details missing or not matching"]
    return []


async def main() -> int:
    matrix.incr_and_check_global_budget = _always_within_budget
    matrix.charge_provider_call = _charge_no_one
    client = ItaMatrixClient(redis=MemoryRedis())
    failures: list[str] = []

    async def run(label: str, slices: list[MatrixSlice], cabin: str = "economy") -> list[matrix.MatrixSolution]:
        try:
            sols = await client.search(slices, adults=1, cabin=cabin)
        except MatrixError as exc:
            print(f"{label}: MatrixError {exc}")
            failures.append(label)
            return []
        cheapest = f"${sols[0].total} {[leg.key for leg in sols[0].legs]}" if sols else "none"
        print(f"{label}: {len(sols)} solutions, cheapest {cheapest}")
        await asyncio.sleep(PAUSE_SECONDS)
        return sols

    a = await run("(a) both pinned", [OUT, MatrixSlice(*BACK, "UA34")])
    if not _honors(a, ["UA837", "UA34"]):
        failures.append("(a) pins not honored")

    b = await run("(b) return open", [OUT, MatrixSlice(*BACK)])
    returns = {sol.legs[1].key for sol in b}
    print(f"(b) return options: {sorted(returns)}")
    if len(returns) < 2:
        failures.append("(b) fewer than two return options")

    connecting = next((sol.legs[1] for sol in b if len(sol.legs[1].flights) > 1), None)
    if connecting is None:
        failures.append("(c) no connecting return in (b) to pin")
    else:
        code = route_code(connecting.key)
        c = await run(f"(c) return pinned {code}", [OUT, MatrixSlice(*BACK, code)])
        if not _honors(c, ["UA837", code]):
            failures.append("(c) connecting pin not honored")

    open_slices = [MatrixSlice(OUT.origin, OUT.destination, OUT.date), MatrixSlice(*BACK)]
    for cabin in ("economy", "premium_economy", "business", "first"):
        sols = await run(f"(d) {cabin}", open_slices, cabin=cabin)
        if not sols:
            failures.append(f"(d) {cabin} returned nothing")

    # (e) must ask the economy search's session, so it reruns that search first.
    economy = await run("(e) economy again", open_slices)
    failures.extend(await _check_details(client, open_slices, economy))

    if failures:
        print("FAIL: " + "; ".join(failures))
        return 1
    print("OK")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
