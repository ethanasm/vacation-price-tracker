"""Price a ticket from its legs' boards (pure: no I/O).

A board is one leg's list of options, each a flight the user can pick, keyed
by the pick key (``_leg_key``: ``<local departure date>:<flights>``). A
round trip's outbound options are priced ``from`` (the cheapest round trip
with that outbound) and its return options ``total`` (the round trip with the
outbound they ``assume``). A one-way option is priced ``one_way``.

Every price here is a fare a provider listed for exactly those flights. A
pick that is not on today's board is ``pick_not_found``: never a nearby
substitute.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from decimal import Decimal, InvalidOperation
from typing import Any, Literal, NotRequired, TypedDict

from app.clients.fast_flights_parser import ParsedItinerary, ParsedPage
from app.clients.ita_matrix import MatrixLeg, MatrixSegment, MatrixSlice, MatrixSolution, route_code
from app.schemas.trip import FlightItinerary, FlightOffer, FlightSegment
from app.services.offers import _keyed_flight_offer, _leg_key

BOARD_MAX_OPTIONS = 40
PriceKind = Literal["one_way", "from", "total"]
Basis = Literal["picked", "cheapest"]
Status = Literal["ok", "pick_not_found", "no_fare", "failed"]
MATRIX_PROVIDER = "ita_matrix"


class LegOption(TypedDict):
    key: str
    label: str
    price: str
    price_kind: PriceKind
    assumes: dict[str, str]  # another leg's position (as a string) -> that leg's key
    departure_time: str
    arrival_time: str
    duration_minutes: int | None
    stops: int
    stop_airports: list[str]
    carriers: list[str]
    segments: list[dict]  # FlightSegment fields
    priced: NotRequired[bool]  # the ticket price is for this flight


@dataclass(frozen=True)
class TicketPrice:
    price: Decimal | None
    basis: Basis
    picks_key: str
    cheapest_price: Decimal | None
    provider: str | None
    status: Status


def _price(option: LegOption) -> Decimal:
    return Decimal(option["price"])


def _to_amount(value: Any) -> Decimal | None:
    if value is None:
        return None
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None


def option_label(segments: Sequence[Any]) -> str:
    """``UA837`` or ``NH96 + UA876``: the flights of one leg."""
    return " + ".join(seg.flight_number for seg in segments if seg.flight_number)


def _positive(value: Any) -> Decimal | None:
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        return None
    return amount if amount.is_finite() and amount > 0 else None


def _option(itinerary: FlightItinerary, price: Any, price_kind: PriceKind, assumes: dict[str, str]) -> LegOption | None:
    amount = _positive(price)
    key = _leg_key(itinerary)
    if amount is None or key is None:
        return None
    segments = itinerary.segments
    carriers: list[str] = []
    for seg in segments:
        if seg.carrier_code and seg.carrier_code not in carriers:
            carriers.append(seg.carrier_code)
    return LegOption(
        key=key,
        label=option_label(segments),
        price=str(amount),
        price_kind=price_kind,
        assumes=dict(assumes),
        departure_time=segments[0].departure_time or "",
        arrival_time=segments[-1].arrival_time or "",
        duration_minutes=itinerary.total_duration_minutes,
        stops=len(segments) - 1,
        stop_airports=[seg.arrival_airport for seg in segments[:-1] if seg.arrival_airport],
        carriers=carriers,
        segments=[seg.model_dump() for seg in segments],
    )


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


def option_from_itinerary(
    itinerary: ParsedItinerary, page: ParsedPage, *, price_kind: PriceKind, assumes: dict[str, str]
) -> LegOption | None:
    """A board row from one Google itinerary (``page`` kept for the caller's symmetry)."""
    del page
    segments = [
        FlightSegment(
            carrier_code=seg.carrier,
            flight_number=seg.designator,
            departure_airport=seg.from_code,
            arrival_airport=seg.to_code,
            departure_time=_iso(seg.departure),
            arrival_time=_iso(seg.arrival),
            duration_minutes=seg.duration_minutes,
        )
        for seg in itinerary.segments
    ]
    total = None
    if itinerary.segments and all(s.duration_minutes is not None for s in itinerary.segments):
        total = _span_minutes(itinerary)
    leg = FlightItinerary(
        direction="outbound", segments=segments, total_duration_minutes=total, stops=max(0, len(segments) - 1)
    )
    return _option(leg, itinerary.price, price_kind, assumes)


def _span_minutes(itinerary: ParsedItinerary) -> int | None:
    """Gate-to-gate minutes: flying time plus each layover, all in local clock times.

    Local times sit in different zones, so the layovers (same airport, same zone)
    come from the clocks and the flying time from the provider's durations.
    """
    segs = itinerary.segments
    total = sum(s.duration_minutes or 0 for s in segs)
    for before, after in zip(segs, segs[1:], strict=False):
        if before.arrival is None or after.departure is None:
            return None
        total += int((after.departure - before.arrival).total_seconds() // 60)
    return total


def option_from_flight(flight: Any, *, price_kind: PriceKind) -> LegOption | None:
    """A board row from one stored worker offer dict (its outbound leg)."""
    if not isinstance(flight, dict):
        return None
    offer = _keyed_flight_offer(flight, 0, {})
    if offer is None:
        return None
    outbound = next((it for it in offer.itineraries if it.direction == "outbound"), None)
    if outbound is None:
        return None
    return _option(outbound, offer.price, price_kind, {})


def build_board(options: Iterable[LegOption], *, keep: str | None, excluded: frozenset[str]) -> list[LegOption]:
    """The cheapest option per key, cheapest first, at most ``BOARD_MAX_OPTIONS``.

    Removed keys are dropped, except the pick (``keep``), which also stays on
    the board however far down the price order it ranks.
    """
    best: dict[str, LegOption] = {}
    for option in options:
        key = option["key"]
        if key in excluded and key != keep:
            continue
        if key not in best or _price(option) < _price(best[key]):
            best[key] = option
    ranked = sorted(best.values(), key=_price)
    board = ranked[:BOARD_MAX_OPTIONS]
    if keep in best and best[keep] not in board:
        board = sorted([*board[: BOARD_MAX_OPTIONS - 1], best[keep]], key=_price)
    return board


def choose_outbound(board: Sequence[LegOption], pick: str | None) -> LegOption | None:
    """The picked option, the cheapest without a pick, ``None`` when the pick is absent."""
    if pick is not None:
        return next((option for option in board if option["key"] == pick), None)
    return min(board, key=_price, default=None)


def _cheapest(board: Sequence[LegOption], kind: PriceKind | None = None) -> Decimal | None:
    prices = [_price(o) for o in board if kind is None or o["price_kind"] == kind]
    return min(prices, default=None)


def _picks_key(*picks: str | None) -> str:
    if all(pick is None for pick in picks):
        return ""
    return "|".join(pick or "-" for pick in picks)


def failed_price(picks_key: str) -> TicketPrice:
    """No price: every source failed for this ticket."""
    fully_picked = bool(picks_key) and "-" not in picks_key.split("|")
    return TicketPrice(None, "picked" if fully_picked else "cheapest", picks_key, None, None, "failed")


def price_one_way(board: Sequence[LegOption], pick: str | None, provider: str | None) -> TicketPrice:
    picks_key = _picks_key(pick)
    if not board:
        return failed_price(picks_key)
    cheapest = _cheapest(board)
    chosen = choose_outbound(board, pick)
    if chosen is None:
        return TicketPrice(None, "picked", picks_key, cheapest, provider, "pick_not_found")
    return TicketPrice(_price(chosen), "picked" if pick else "cheapest", picks_key, cheapest, provider, "ok")


def price_round_trip(
    outbound_board: Sequence[LegOption],
    return_board: Sequence[LegOption],
    outbound_pick: str | None,
    return_pick: str | None,
    provider: str | None,
) -> TicketPrice:
    """The round trip's price: the picked pair, else the cheapest total for the chosen outbound."""
    picks_key = _picks_key(outbound_pick, return_pick)
    basis: Basis = "picked" if outbound_pick and return_pick else "cheapest"
    if not outbound_board:
        return failed_price(picks_key)
    cheapest = _cheapest(outbound_board, "from")
    outbound = choose_outbound(outbound_board, outbound_pick)
    if outbound is None:
        return TicketPrice(None, basis, picks_key, cheapest, provider, "pick_not_found")
    returns = [o for o in return_board if o["assumes"].get("0", outbound["key"]) == outbound["key"]]
    if return_pick is not None:
        chosen = next((o for o in returns if o["key"] == return_pick), None)
        if chosen is None:
            return TicketPrice(None, basis, picks_key, cheapest, provider, "pick_not_found")
        return TicketPrice(_price(chosen), basis, picks_key, cheapest, provider, "ok")
    # No return listed: the outbound's own price is Google's round trip "from"
    # that outbound, which is the same cheapest pairing.
    price = _cheapest(returns) if returns else _price(outbound)
    return TicketPrice(price, basis, picks_key, cheapest, provider, "ok")


def round_trip_pairs(
    offers: Sequence[FlightOffer],
) -> list[tuple[FlightItinerary, FlightItinerary, Decimal, str, str]]:
    """Each offer that prices an exact pair: outbound, return, price and both pick keys."""
    pairs: list[tuple[FlightItinerary, FlightItinerary, Decimal, str, str]] = []
    for offer in offers:
        if offer.round_trip_total:
            continue
        out = next((it for it in offer.itineraries if it.direction == "outbound"), None)
        ret = next((it for it in offer.itineraries if it.direction == "return"), None)
        out_key, ret_key = _leg_key(out), _leg_key(ret)
        if out is None or ret is None or out_key is None or ret_key is None:
            continue
        pairs.append((out, ret, offer.price, out_key, ret_key))
    return pairs


def boards_from_combinations(
    offers: Sequence[FlightOffer], outbound_pick: str | None
) -> tuple[list[LegOption], list[LegOption]]:
    """Leg boards from priced pairs (Skiplagged or Kiwi round trips, a fallback day).

    Leg 0 is each distinct outbound at its cheapest pair (``from``); leg 1 is
    the returns paired with the chosen outbound (the pick, else the outbound
    of the cheapest pair), each at that exact pair's price (``total``).
    """
    pairs = round_trip_pairs(offers)
    if not pairs:
        return [], []
    outbound_options = [
        option for out, _, price, _, _ in pairs if (option := _option(out, price, "from", {})) is not None
    ]
    if outbound_pick is not None:
        chosen = outbound_pick
    else:
        chosen = min(pairs, key=lambda pair: pair[2])[3]
    return_options = [
        option
        for _, ret, price, out_key, _ in pairs
        if out_key == chosen and (option := _option(ret, price, "total", {"0": chosen})) is not None
    ]
    return (
        build_board(outbound_options, keep=None, excluded=frozenset()),
        sorted(_cheapest_per_key(return_options), key=_price),
    )


def _cheapest_per_key(options: Iterable[LegOption]) -> list[LegOption]:
    best: dict[str, LegOption] = {}
    for option in options:
        if option["key"] not in best or _price(option) < _price(best[option["key"]]):
            best[option["key"]] = option
    return list(best.values())


def excluded_leg_keys(exclusions: frozenset[str], position: int, assumed_outbound: str | None) -> frozenset[str]:
    """The pick keys a trip's removed flights take off one leg's board.

    ``f1:<out>|rt`` removes an outbound (leg 0); ``f1:<out>`` a one-way flight
    from every leg; ``f1:<out>|<ret>`` a return, from leg 1 only while its
    board assumes that outbound.
    """
    keys: set[str] = set()
    for exclusion in exclusions:
        if not exclusion.startswith("f1:"):
            continue
        first, sep, second = exclusion[3:].partition("|")
        if not sep:
            keys.add(first)
        elif second == "rt":
            if position == 0:
                keys.add(first)
        elif position == 1 and assumed_outbound == first:
            keys.add(second)
    return frozenset(keys)


# ---------------------------------------------------------------------------
# Multi-city tickets (ITA Matrix)
# ---------------------------------------------------------------------------


def matrix_slices(legs: Sequence[tuple[str, str, str, str | None]]) -> list[MatrixSlice]:
    """One Matrix slice per leg ``(origin, destination, date, picked_key)``; a pick pins its flights."""
    return [
        MatrixSlice(origin, destination, date, route_code(pick) if pick else None)
        for origin, destination, date, pick in legs
    ]


def honors_picks(solution: MatrixSolution, picks: Sequence[str | None]) -> bool:
    """Every picked leg is exactly the solution's leg: Matrix's pin is checked, not trusted."""
    return len(solution.legs) == len(picks) and all(
        pick is None or leg.key == pick for leg, pick in zip(solution.legs, picks, strict=True)
    )


def price_multi_city(solutions: Sequence[MatrixSolution], picks: Sequence[str | None]) -> TicketPrice:
    """The cheapest whole-trip fare whose legs match every pick."""
    picks_key = _picks_key(*picks)
    basis: Basis = "picked" if picks and all(picks) else "cheapest"
    counted = [s.total for s in solutions if honors_picks(s, picks)]
    if not counted:
        if any(picks):
            return TicketPrice(None, basis, picks_key, None, MATRIX_PROVIDER if solutions else None, "pick_not_found")
        return failed_price(picks_key)
    price = min(counted)
    cheapest = price if not any(picks) else None
    return TicketPrice(price, basis, picks_key, cheapest, MATRIX_PROVIDER, "ok")


def _matrix_segments(leg: MatrixLeg) -> list[FlightSegment]:
    """Each flight of a leg: from the booking details when fetched, else what the search listed.

    The search gives the leg's first departure and last arrival only, so
    without details a middle flight has no times, and none are made up.
    """
    if [seg.flight for seg in leg.segments] == list(leg.flights):
        return [
            FlightSegment(
                carrier_code=_carrier(seg.flight),
                flight_number=seg.flight,
                departure_airport=seg.origin,
                arrival_airport=seg.destination,
                departure_time=seg.departure.isoformat(),
                arrival_time=seg.arrival.isoformat(),
                duration_minutes=seg.duration_minutes,
            )
            for seg in leg.segments
        ]
    airports = [leg.origin, *leg.stop_airports, leg.destination]
    return [
        FlightSegment(
            carrier_code=_carrier(flight),
            flight_number=flight,
            departure_airport=airports[i] if i < len(airports) - 1 else None,
            arrival_airport=airports[i + 1] if i + 1 < len(airports) else None,
            departure_time=leg.departure.isoformat() if i == 0 else None,
            arrival_time=leg.arrival.isoformat() if i == len(leg.flights) - 1 else None,
        )
        for i, flight in enumerate(leg.flights)
    ]


def _matrix_option(leg: MatrixLeg, total: Decimal, assumes: dict[str, str]) -> LegOption:
    segments = _matrix_segments(leg)
    return LegOption(
        key=leg.key,
        label=" + ".join(leg.flights),
        price=str(total),
        price_kind="total",
        assumes=dict(assumes),
        departure_time=leg.departure.isoformat(),
        arrival_time=leg.arrival.isoformat(),
        duration_minutes=leg.duration_minutes,
        stops=len(leg.flights) - 1,
        stop_airports=list(leg.stop_airports),
        carriers=list(leg.carriers),
        segments=[seg.model_dump() for seg in segments],
    )


def _carrier(flight: str) -> str | None:
    code = flight.rstrip("0123456789")
    return code or None


Plane = tuple[str, str, str, str, tuple[str, ...], tuple[str, ...]]


def _same_plane(option: LegOption) -> Plane:
    """What a codeshare shares with its twin: airports, times, stops and any middle flights.

    The first and last flights are pinned by the times, but on a leg with two
    or more stops the middle flight is not, so its number is part of the plane.
    """
    segments = option["segments"]
    origin = segments[0].get("departure_airport") or "" if segments else ""
    destination = segments[-1].get("arrival_airport") or "" if segments else ""
    middle = tuple(seg.get("flight_number") or "" for seg in segments[1:-1])
    return (origin, destination, option["departure_time"], option["arrival_time"], tuple(option["stop_airports"]), middle)


def merge_codeshares(options: Iterable[LegOption], *, keep: str | None, excluded: frozenset[str]) -> list[LegOption]:
    """One option per plane: the cheapest of the flight numbers it is sold under.

    Matrix lists a codeshare (LH2440 on SAS's SK662) as its own solution, so
    the same flights at the same times showed twice at two fares. Removing a
    flight removes its plane, under every number; the pick (``keep``) always
    stays, as itself, even when a twin is cheaper.
    """
    options = list(options)
    removed = {_same_plane(o) for o in options if o["key"] in excluded and o["key"] != keep}
    best: dict[Plane, LegOption] = {}
    for option in options:
        plane = _same_plane(option)
        if option["key"] != keep and plane in removed:
            continue
        current = best.get(plane)
        if current is None or current["key"] != keep and (option["key"] == keep or _price(option) < _price(current)):
            best[plane] = option
    return list(best.values())


def boards_from_solutions(
    solutions: Sequence[MatrixSolution],
    picks: Sequence[str | None],
    *,
    excluded: Sequence[frozenset[str]],
    keep: Sequence[str | None] | None = None,
) -> list[tuple[list[LegOption], bool]]:
    """One board per leg, ``(options, partial)``, from the solutions that honor every pick.

    Each option is priced at the cheapest total containing it and assumes the
    other legs' picks. A picked leg's board holds only the pick and is
    partial: the search pinned it, so its alternatives were never listed.
    ``keep`` is each leg's pick to hold on its board when that differs from
    the pins (an opened leg is searched open but keeps its saved pick).
    """
    counted = [s for s in solutions if honors_picks(s, picks)]
    kept = picks if keep is None else keep
    boards: list[tuple[list[LegOption], bool]] = []
    for index, pick in enumerate(picks):
        assumes = {str(other): key for other, key in enumerate(picks) if other != index and key}
        options = [_matrix_option(s.legs[index], s.total, assumes) for s in counted]
        options = merge_codeshares(options, keep=kept[index], excluded=excluded[index])
        board = build_board(options, keep=kept[index], excluded=frozenset())
        boards.append((board, pick is not None))
    return boards


def board_answers_picks(offers: object, picks: Sequence[str | None], index: int) -> bool:
    """Whether a leg's one-ticket fares were searched with the other legs' picks as they are now."""
    assumes = {str(i): key for i, key in enumerate(picks) if i != index and key}
    rows = offers if isinstance(offers, list) else []
    return all(
        option.get("assumes", {}) == assumes
        for option in rows
        if isinstance(option, dict) and option.get("price_kind") == "total"
    )


def _plane_minutes(option: Mapping[str, Any]) -> tuple[str, str, str, str]:
    """A plane across sources: its ends, and its local times to the minute.

    Matrix and Google write the same local time with and without seconds, so
    a twin sold under a partner's numbers is matched on the minute.
    """
    segments = option.get("segments") or []
    origin = (segments[0].get("departure_airport") or "") if segments else ""
    destination = (segments[-1].get("arrival_airport") or "") if segments else ""
    return (origin, destination, str(option.get("departure_time") or "")[:16], str(option.get("arrival_time") or "")[:16])


def _capped(rows: list[dict[str, Any]], keep: str | None) -> list[dict[str, Any]]:
    """At most ``BOARD_MAX_OPTIONS`` rows in their order, the pick kept."""
    if len(rows) <= BOARD_MAX_OPTIONS:
        return rows
    cut = rows[:BOARD_MAX_OPTIONS]
    picked = next((o for o in rows if o["key"] == keep), None)
    if picked is not None and picked not in cut:
        cut = [o for o in rows if o is picked or o in cut[: BOARD_MAX_OPTIONS - 1]]
    return cut


def _without_one_way_fare(option: Mapping[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in option.items() if k not in ("one_way_price", "one_way_searched_at")}


def _one_way_fares(rows: Iterable[Mapping[str, Any]]) -> dict[Any, dict[str, Any]]:
    """The cheapest one-way fare per key and per plane, from one-way rows and remembered fares."""
    fares: dict[Any, dict[str, Any]] = {}
    for row in rows:
        if row.get("price_kind") == "one_way":
            price, at = row.get("price"), row.get("searched_at")
        else:
            price, at = row.get("one_way_price"), row.get("one_way_searched_at")
        amount = _to_amount(price)
        if amount is None:
            continue
        fare = {"one_way_price": str(price)}
        if at is not None:
            fare["one_way_searched_at"] = at
        plane = _plane_minutes(row)
        for slot in (row.get("key"), plane if any(plane) else None):
            if slot is None:
                continue
            current = fares.get(slot)
            if current is None or amount < (_to_amount(current["one_way_price"]) or amount):
                fares[slot] = fare
    return fares


def with_one_way_fares(
    rows: Sequence[Mapping[str, Any]], previous: Iterable[Mapping[str, Any]]
) -> list[dict[str, Any]]:
    """One-ticket rows given the one-way fare ``previous`` holds for the same flight, or its plane.

    For a board the price check writes after a pick: its rows are new, but the
    one-way search's fares do not depend on the other picks, so a row without
    one keeps the last one listed for its flight. Rows that have one keep it.
    """
    fares = _one_way_fares(previous)
    out: list[dict[str, Any]] = []
    for row in rows:
        fare = None
        if row.get("price_kind") != "one_way" and row.get("one_way_price") is None:
            plane = _plane_minutes(row)
            fare = fares.get(row.get("key")) or (fares.get(plane) if any(plane) else None)
        out.append({**row, **fare} if fare else dict(row))
    return out


def merge_leg_board(
    existing: Sequence[Mapping[str, Any]],
    incoming: Sequence[LegOption],
    *,
    kind: PriceKind,
    search: str,
    keep: str | None,
) -> list[dict[str, Any]]:
    """A multi-city leg's board from one load's two searches, whichever lands first.

    ``incoming`` is one search's rows, all of ``kind``: Matrix's one-ticket
    totals ("total") or the one-way search's fares ("one_way"). They replace
    that kind's rows on the board, none at all when the search found none, and
    join the other kind's rows when those came from the same ``search``; rows
    from an older search are dropped. A flight Matrix prices is listed once,
    at its one-ticket total: a one-way row with its key, or on its plane under
    another number, is left out, unless it is the pick. One-ticket rows come
    first, then one-way rows, each cheapest first and each at most
    ``BOARD_MAX_OPTIONS`` with the pick kept, so a full Matrix list never
    pushes out the flights only the one-way search lists. The pick's row from
    before this load is held, as it was, until a search of this load lists it.

    A one-ticket row keeps its flight's one-way fare as ``one_way_price`` (and
    ``one_way_searched_at``), from a one-way row with its key or on its plane,
    so the separate-ticket totals can use it. A relisted one-ticket row keeps
    the fare of the same search until the next one-way search answers.
    """
    others = [
        dict(option)
        for option in existing
        if option.get("search") == search and option.get("price_kind") != kind and "price" in option
    ]
    rows = [{**_without_one_way_fare(option), "search": search} for option in incoming] + others
    if keep is not None and all(o["key"] != keep for o in rows):
        held = next((o for o in existing if o.get("key") == keep and "price" in o and "price_kind" in o), None)
        if held is not None:
            rows.append(dict(held))
    fares = _one_way_fares(o for o in rows if o["price_kind"] == "one_way")
    if kind == "total":
        # The last one-way search's fares, kept on the one-ticket rows this search replaces.
        fares = {**_one_way_fares(o for o in existing if o.get("search") == search), **fares}
    for row in rows:
        if row["price_kind"] != "total":
            continue
        plane = _plane_minutes(row)
        fare = fares.get(row["key"]) or (fares.get(plane) if any(plane) else None)
        stripped = _without_one_way_fare(row)
        row.clear()
        row.update(stripped if fare is None else {**stripped, **fare})
    totals = sorted((o for o in rows if o["price_kind"] == "total"), key=_price)  # type: ignore[arg-type]
    keys = {o["key"] for o in totals}
    planes = {_plane_minutes(o) for o in totals}
    singles = sorted(
        (
            o
            for o in rows
            if o["price_kind"] != "total"
            and o["key"] not in keys
            and (o["key"] == keep or not any(_plane_minutes(o)) or _plane_minutes(o) not in planes)
        ),
        key=_price,  # type: ignore[arg-type]
    )
    return _capped(totals, keep) + _capped(singles, keep)


def solutions_to_detail(
    solutions: Sequence[MatrixSolution],
    boards: Sequence[tuple[Sequence[LegOption], bool]],
    *,
    limit: int,
) -> list[MatrixSolution]:
    """Solutions to ask booking details for, cheapest first, each covering an option not yet covered.

    One solution's booking details list all its legs, and a leg's flights on
    its date fly at the same times in every solution, so one solution per
    option is enough. A single cheapest-first pass, not a minimum cover, and at
    most ``limit``: with more options than that, the dearest ones go without.
    """
    needed = {(index, option["key"]) for index, (board, _) in enumerate(boards) for option in board}
    chosen: list[MatrixSolution] = []
    for solution in sorted(solutions, key=lambda s: s.total):
        if not needed or len(chosen) >= limit:
            break
        if solution.ref is None:
            continue
        covers = {(index, leg.key) for index, leg in enumerate(solution.legs)} & needed
        if covers:
            chosen.append(solution)
            needed -= covers
    return chosen


def attach_segments(
    solutions: Sequence[MatrixSolution],
    details: Mapping[str, Sequence[Sequence[MatrixSegment]]],
) -> list[MatrixSolution]:
    """Every solution with its legs' flights filled from the booking details, wherever that leg was fetched.

    Details are used only when they list exactly the leg's flights, in order,
    from its origin at its departure to its destination at its arrival;
    anything else is ignored rather than trusted.
    """
    by_leg: dict[str, tuple[MatrixSegment, ...]] = {}
    for solution in solutions:
        fetched = details.get(solution.ref.solution_id) if solution.ref is not None else None
        if fetched is None or len(fetched) != len(solution.legs):
            continue
        for leg, segments in zip(solution.legs, fetched, strict=True):
            if _details_match(leg, segments):
                by_leg.setdefault(leg.key, tuple(segments))
    if not by_leg:
        return list(solutions)
    return [
        replace(s, legs=tuple(replace(leg, segments=by_leg.get(leg.key, leg.segments)) for leg in s.legs))
        for s in solutions
    ]


def _details_match(leg: MatrixLeg, segments: Sequence[MatrixSegment]) -> bool:
    """The details describe this leg: its flights in order, its two ends and its two times."""
    if not segments or [seg.flight for seg in segments] != list(leg.flights):
        return False
    first, last = segments[0], segments[-1]
    return (
        first.origin == leg.origin
        and last.destination == leg.destination
        and first.departure == leg.departure
        and last.arrival == leg.arrival
    )
