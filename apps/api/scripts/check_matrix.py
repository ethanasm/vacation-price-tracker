"""Manual live check of the ITA Matrix client. Not run in CI.

    PYTHONPATH=apps/api uv run python apps/api/scripts/check_matrix.py

Runs, five seconds apart:
  (a) SFO-NRT 2027-05-04 pinned UA837 and KIX-SFO 2027-05-18 pinned UA34;
  (b) the same with the return open;
  (c) the return pinned to a connecting option from (b), through route_code;
  (d) one search per cabin, both legs open (a pin forces a carrier that may
      not sell the cabin: United sells no First on UA837).
Exits non-zero unless (a) and (c) return a solution whose flights equal the
pins, (b) returns more than one return option, and every cabin returns
solutions.

The key is kept in memory and the per-user and global call counters are
skipped, so the check needs no Redis and charges no one.
"""

from __future__ import annotations

import asyncio
import sys

import app.clients.ita_matrix as matrix
from app.clients.ita_matrix import ItaMatrixClient, MatrixError, MatrixSlice, route_code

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

    for cabin in ("economy", "premium_economy", "business", "first"):
        open_out = MatrixSlice(OUT.origin, OUT.destination, OUT.date)
        sols = await run(f"(d) {cabin}", [open_out, MatrixSlice(*BACK)], cabin=cabin)
        if not sols:
            failures.append(f"(d) {cabin} returned nothing")

    if failures:
        print("FAIL: " + "; ".join(failures))
        return 1
    print("OK")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
