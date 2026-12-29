"""Multi-city tickets, priced by ITA Matrix.

These activities run on the Matrix task queue (``worker.queues``), served by
one worker with ``MATRIX_MAX_SEARCHES`` activity slots, so the server sends
Matrix only a few searches at once. In production that worker runs in its own
container on the host's network: Matrix keeps a connection silent for up to a
minute while it searches, and the Docker bridge on the WSL host drops
connections that sit idle that long.

``price_multi_city_ticket_activity`` prices a ticket from one search with the
picked legs pinned. ``load_leg_board_activity`` lists a leg's alternatives,
which that search could not (a pinned leg has one option): right after the
price check, and when the user opens a leg that is still partial.

After either search, one more call asks Matrix for the booking details of the
solutions behind the boards' options, so every flight on a board carries its
own airports and times. That call is best effort: when it fails or is refused,
the boards keep the search's first departure and last arrival, and the
ticket's price, which came from the search, stands.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from decimal import Decimal

from app.clients.ita_matrix import MATRIX_DETAILS_MAX, ItaMatrixClient, MatrixError, MatrixLeg, MatrixSolution
from app.core import spend
from app.core.config import settings
from app.core.spend import BUDGET_STOP_ERRORS
from app.db.redis import redis_client
from app.db.session import AsyncSessionLocal
from app.models.price_snapshot import PriceSnapshot
from app.models.snapshot_ticket import SnapshotLegOffers
from app.models.trip_leg import TripLeg, TripTicket
from app.services.ticket_fares import SEARCH, Fares, solution_fares, with_ticket_price
from app.services.ticket_pricing import (
    LegOption,
    PriceKind,
    TicketPrice,
    attach_segments,
    board_answers_picks,
    boards_from_solutions,
    build_board,
    excluded_leg_keys,
    failed_price,
    matrix_slices,
    merge_leg_board,
    price_multi_city,
    solutions_to_detail,
)
from sqlalchemy import select
from temporalio import activity

from worker.activities.fare_store import save_fares
from worker.activities.price_check import _budget_application_error, _owner_subject, load_trip_details
from worker.activities.ticket_pricing import _mock_options, _provider_setting, one_way_options, trip_search
from worker.types import LegBoardData, LegData, LoadLegBoardInput, PriceTicketInput, PriceTicketResult, TripDetails

logger = logging.getLogger(__name__)

MOCK_PROVIDER = "matrix_mock"
# Options per leg the mock fare grid is built from.
MOCK_OPTIONS_PER_LEG = 6


def _matrix_client() -> ItaMatrixClient:
    return ItaMatrixClient(redis=redis_client)


def _cents(amount: Decimal | None) -> str | None:
    return str(amount.quantize(Decimal("0.01"))) if amount is not None else None


def _picks_key(picks: Sequence[str | None]) -> str:
    return "" if not any(picks) else "|".join(pick or "-" for pick in picks)


def _preferred(solutions: Sequence[MatrixSolution], trip: TripDetails) -> list[MatrixSolution]:
    """The trip's airline preference: every leg flies at least one preferred carrier."""
    airlines = {code.upper() for code in trip["flight_prefs"].get("airlines") or [] if isinstance(code, str)}
    if not airlines:
        return list(solutions)
    return [s for s in solutions if all(airlines.intersection(c.upper() for c in leg.carriers) for leg in s.legs)]


def _leg_excluded(trip: TripDetails, index: int) -> frozenset[str]:
    return excluded_leg_keys(frozenset(trip.get("excluded_flight_keys") or []), index, None)


def _search_key(ticket_id: str, legs: Sequence[LegData], trip: TripDetails, index: int) -> str:
    """What one leg's list was searched for, so a list is only ever kept for the same search.

    The ticket and its legs, the party, the cabin, the airline preference and
    the flights removed from this leg. The other legs' picks are in ``assumes``.
    """
    search = {
        "ticket": ticket_id,
        "legs": [[leg["origin"], leg["destination"], leg["depart_date"]] for leg in legs],
        "adults": trip["adults"],
        "cabin": trip["flight_prefs"].get("cabin"),
        "airlines": sorted(str(code).upper() for code in trip["flight_prefs"].get("airlines") or []),
        "excluded": sorted(_leg_excluded(trip, index)),
    }
    return hashlib.sha256(json.dumps(search, sort_keys=True).encode()).hexdigest()[:16]


def _boards(
    solutions: Sequence[MatrixSolution],
    picks: Sequence[str | None],
    trip: TripDetails,
    keep: Sequence[str | None] | None = None,
) -> list[tuple[list[LegOption], bool]]:
    excluded = [_leg_excluded(trip, i) for i in range(len(picks))]
    return boards_from_solutions(solutions, picks, excluded=excluded, keep=keep)


async def _search(trip: TripDetails, legs: Sequence[LegData], picks: Sequence[str | None]) -> list[MatrixSolution]:
    """One search, billed to the trip's owner, with each picked leg pinned."""
    if settings.mock_skiplagged_api:
        return _mock_solutions(trip, legs, picks)
    slices = matrix_slices(
        [(leg["origin"], leg["destination"], leg["depart_date"], pick) for leg, pick in zip(legs, picks, strict=True)]
    )
    with spend.bill_to(await _owner_subject(trip)):
        solutions = await _matrix_client().search(
            slices, adults=trip["adults"], cabin=trip["flight_prefs"].get("cabin")
        )
    return _preferred(solutions, trip)


# The details call may hold up the price and the board for at most DETAILS_TIMEOUT_SECONDS
# (measured live on 2026-12-13: 0.4s for 15 solutions, after a 43s search). It also gets
# no more than what is left of the search's activity, less DETAILS_MARGIN_SECONDS for
# writing the board, and is not made at all with less than DETAILS_MIN_SECONDS to spend.
DETAILS_TIMEOUT_SECONDS = 5.0
DETAILS_MARGIN_SECONDS = 8.0
DETAILS_MIN_SECONDS = 1.0


def _seconds_left() -> float | None:
    """Seconds until this activity's start-to-close limit, or None outside an activity or without one."""
    if not activity.in_activity():
        return None
    info = activity.info()
    if info.start_to_close_timeout is None:
        return None
    deadline = info.started_time + info.start_to_close_timeout
    return (deadline - datetime.now(UTC)).total_seconds()


async def _with_segments(
    trip: TripDetails,
    legs: Sequence[LegData],
    picks: Sequence[str | None],
    solutions: Sequence[MatrixSolution],
    keep: Sequence[str | None] | None = None,
) -> list[MatrixSolution]:
    """The solutions with each board option's flights filled from Matrix's booking details.

    Best effort: any failure, a refused call included, leaves the solutions
    as the search listed them. Nothing is asked in mock mode. The call shares
    the search's activity, so it is cut off before that activity's limit: a
    slow details call must not cost the price the search already found, and
    it holds its Matrix slot for at most a few seconds.
    """
    if settings.mock_skiplagged_api or not solutions:
        return list(solutions)
    boards = _boards(solutions, picks, trip, keep)
    targets = solutions_to_detail(solutions, boards, limit=MATRIX_DETAILS_MAX)
    if not targets:
        return list(solutions)
    options = {(index, option["key"]) for index, (board, _) in enumerate(boards) for option in board}
    covered = {(index, leg.key) for solution in targets for index, leg in enumerate(solution.legs)}
    if uncovered := len(options - covered):
        logger.info(
            "Some options go without booking details",
            extra={
                "event": "activity.matrix_details.partial",
                "trip_id": trip["trip_id"],
                "option_count": len(options),
                "uncovered_count": uncovered,
            },
        )
    slices = matrix_slices(
        [(leg["origin"], leg["destination"], leg["depart_date"], pick) for leg, pick in zip(legs, picks, strict=True)]
    )
    left = _seconds_left()
    budget = DETAILS_TIMEOUT_SECONDS if left is None else min(DETAILS_TIMEOUT_SECONDS, left - DETAILS_MARGIN_SECONDS)
    if budget < DETAILS_MIN_SECONDS:
        logger.info(
            "No time left for Matrix booking details",
            extra={
                "event": "activity.matrix_details.skipped",
                "trip_id": trip["trip_id"],
                "seconds_left": None if left is None else round(left, 1),
            },
        )
        return list(solutions)
    try:
        with spend.bill_to(await _owner_subject(trip)):
            details = await asyncio.wait_for(
                _matrix_client().segment_details(
                    slices, targets, adults=trip["adults"], cabin=trip["flight_prefs"].get("cabin")
                ),
                timeout=budget,
            )
    except Exception as exc:  # noqa: BLE001 - details only add times; the price stands without them
        logger.warning(
            "Matrix booking details failed",
            exc_info=exc,
            extra={
                "event": "activity.matrix_details.failed",
                "trip_id": trip["trip_id"],
                "error_type": type(exc).__name__,
                "matrix": isinstance(exc, MatrixError),
            },
        )
        return list(solutions)
    return attach_segments(solutions, details)


def _matrix_leg(leg: LegData, option: LegOption) -> MatrixLeg:
    departure = datetime.fromisoformat(option["departure_time"])
    # The mock lists no arrival time; the departure stands in, mock mode only.
    arrival = datetime.fromisoformat(option["arrival_time"]) if option["arrival_time"] else departure
    return MatrixLeg(
        origin=leg["origin"],
        destination=leg["destination"],
        departure=departure,
        arrival=arrival,
        flights=tuple(seg["flight_number"] for seg in option["segments"] if seg.get("flight_number")),
        stop_airports=tuple(option["stop_airports"]),
        carriers=tuple(option["carriers"]),
        duration_minutes=option["duration_minutes"],
    )


def _mock_solutions(trip: TripDetails, legs: Sequence[LegData], picks: Sequence[str | None]) -> list[MatrixSolution]:
    """Whole-trip fares from the mock one-way searches, with no network.

    Each leg is varied over its first options while the others hold their pick
    (or their cheapest), and a fare is the sum of its legs' one-way prices.
    """
    per_leg: list[list[tuple[MatrixLeg, Decimal]]] = []
    for leg in legs:
        options = sorted(_mock_options(trip, leg), key=lambda o: Decimal(o["price"]))[:MOCK_OPTIONS_PER_LEG]
        per_leg.append([(_matrix_leg(leg, o), Decimal(o["price"])) for o in options])
    if not all(per_leg):
        return []
    held = []
    for options, pick in zip(per_leg, picks, strict=True):
        held.append(next((o for o in options if o[0].key == pick), options[0]))
    solutions: dict[tuple[str, ...], MatrixSolution] = {}
    for index, options in enumerate(per_leg):
        for option in options:
            chosen = [*held[:index], option, *held[index + 1 :]]
            keys = tuple(leg.key for leg, _ in chosen)
            solutions[keys] = MatrixSolution(sum((p for _, p in chosen), Decimal(0)), tuple(leg for leg, _ in chosen))
    return list(solutions.values())


def _result(
    payload: PriceTicketInput,
    legs: Sequence[LegData],
    price: TicketPrice,
    boards: list[tuple[list[LegOption], bool]],
    fares: Fares | None = None,
) -> PriceTicketResult:
    board_rows: list[LegBoardData] = []
    ticket_id = payload["ticket"]["ticket_id"]
    if price.status != "failed":
        board_rows = [
            {
                "leg_id": leg["leg_id"],
                "offers": [{**o, "search": _search_key(ticket_id, legs, payload["trip"], i)} for o in offers],
                "partial": partial,
            }
            for i, (leg, (offers, partial)) in enumerate(zip(legs, boards, strict=True))
        ]
    return {
        "ticket_id": ticket_id,
        "price": _cents(price.price),
        "basis": price.basis,
        "picks_key": price.picks_key,
        "cheapest_price": _cents(price.cheapest_price),
        "provider": price.provider,
        "status": price.status,
        "boards": board_rows,
        "fares": {**with_ticket_price(fares or {}, price), SEARCH: trip_search(payload["trip"], "multi_city")},
    }


@activity.defn
async def price_multi_city_ticket_activity(payload: PriceTicketInput) -> PriceTicketResult:
    """Price a multi-city ticket from one Matrix search; ``failed`` (never raised) when Matrix fails.

    A refused call (the owner's budget, a global backstop, an unreadable
    meter) stops the ticket with a Temporal error, as on the other tickets.
    """
    trip = payload["trip"]
    legs = sorted(payload["ticket"]["legs"], key=lambda leg: leg["position"])
    picks = [leg["picked_key"] for leg in legs]
    try:
        solutions = await _search(trip, legs, picks)
    except BUDGET_STOP_ERRORS as exc:
        raise _budget_application_error(exc) from exc
    except Exception as exc:  # noqa: BLE001 - Matrix failing must not sink the run
        logger.warning(
            "Multi-city ticket pricing failed",
            exc_info=exc,
            extra={
                "event": "activity.price_multi_city.failed",
                "trip_id": trip["trip_id"],
                "error_type": type(exc).__name__,
                "matrix": isinstance(exc, MatrixError),
            },
        )
        return _result(payload, legs, failed_price(_picks_key(picks)), [])
    price = price_multi_city(solutions, picks)
    if price.status != "failed":
        solutions = await _with_segments(trip, legs, picks, solutions)
    if settings.mock_skiplagged_api and price.provider is not None:
        price = replace(price, provider=MOCK_PROVIDER)
    logger.info(
        "Priced a multi-city ticket",
        extra={
            "event": "activity.price_multi_city.ok",
            "trip_id": trip["trip_id"],
            "status": price.status,
            "leg_count": len(legs),
            "solution_count": len(solutions),
        },
    )
    return _result(payload, legs, price, _boards(solutions, picks, trip), solution_fares(solutions, picks))


@dataclass(frozen=True)
class _BoardTarget:
    """The leg being opened: its trip's newest snapshot, its ticket and that ticket's legs in order."""

    snapshot_id: uuid.UUID
    ticket_id: str
    legs: list[LegData]
    index: int
    # Its one-ticket fares are all listed, for the other legs' picks as they are now.
    complete: bool

    @property
    def leg(self) -> LegData:
        return self.legs[self.index]

    def pins(self) -> list[str | None]:
        """The other legs' picks, with this leg open."""
        return [None if i == self.index else item["picked_key"] for i, item in enumerate(self.legs)]

    def saved(self) -> list[str | None]:
        return [item["picked_key"] for item in self.legs]


async def _board_target(trip_id: str, leg_id: str) -> _BoardTarget | None:
    """The leg's board to fill, or None: no snapshot, no board row, a retired leg, a leg of another trip."""
    async with AsyncSessionLocal() as session:
        leg = await session.get(TripLeg, uuid.UUID(leg_id))
        if leg is None or leg.retired_at is not None or str(leg.trip_id) != trip_id:
            return None
        ticket = await session.get(TripTicket, leg.ticket_id)
        if ticket is None or ticket.kind != "multi_city" or ticket.retired_at is not None:
            return None
        ticket_legs = (
            (
                await session.execute(
                    select(TripLeg)
                    .where(TripLeg.ticket_id == ticket.id, TripLeg.retired_at.is_(None))  # type: ignore[union-attr]
                    .order_by(TripLeg.position)  # type: ignore[arg-type]
                )
            )
            .scalars()
            .all()
        )
        snapshot_id = (
            await session.execute(
                select(PriceSnapshot.id)
                .where(PriceSnapshot.trip_id == leg.trip_id)
                .order_by(PriceSnapshot.created_at.desc())  # type: ignore[attr-defined]
                .limit(1)
            )
        ).scalar_one_or_none()
        row = await session.get(SnapshotLegOffers, (snapshot_id, leg.id)) if snapshot_id is not None else None
        if snapshot_id is None or row is None:
            return None
        legs: list[LegData] = [
            {
                "leg_id": str(item.id),
                "position": item.position,
                "origin": item.origin,
                "destination": item.destination,
                "depart_date": item.depart_date.isoformat(),
                "picked_key": item.picked_key,
            }
            for item in ticket_legs
        ]
    index = next(i for i, item in enumerate(legs) if item["leg_id"] == leg_id)
    complete = not row.partial and board_answers_picks(row.offers, [item["picked_key"] for item in legs], index)
    return _BoardTarget(snapshot_id, str(ticket.id), legs, index, complete)


async def _merge_board(
    target: _BoardTarget, trip: TripDetails, incoming: Sequence[LegOption], *, kind: PriceKind, complete: bool
) -> int:
    """Merge one search's rows into the leg's board under a row lock, and return the board's size.

    ``complete`` (the Matrix search) clears ``partial``; the one-way search
    leaves it, so clients keep waiting for the one-ticket prices. Rows
    searched for picks that have since changed are dropped: the board would
    pass for complete at the wrong picks' prices.
    """
    search = _search_key(target.ticket_id, target.legs, trip, target.index)
    async with AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(SnapshotLegOffers)
                .where(
                    SnapshotLegOffers.snapshot_id == target.snapshot_id,
                    SnapshotLegOffers.leg_id == uuid.UUID(target.leg["leg_id"]),
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if row is None:  # pragma: no cover - pruned between the reads; nothing to write over
            return 0
        picks = dict(
            (
                await session.execute(
                    select(TripLeg.id, TripLeg.picked_key).where(  # type: ignore[call-overload]
                        TripLeg.ticket_id == uuid.UUID(target.ticket_id), TripLeg.retired_at.is_(None)
                    )
                )
            ).all()
        )
        if any(
            picks.get(uuid.UUID(item["leg_id"])) != item["picked_key"]
            for i, item in enumerate(target.legs)
            if i != target.index
        ):
            logger.info(
                "Leg board rows dropped; the picks changed during the search",
                extra={
                    "event": "activity.load_leg_board.picks_changed",
                    "leg_id": target.leg["leg_id"],
                    "price_kind": kind,
                },
            )
            return len(row.offers) if isinstance(row.offers, list) else 0
        existing = [o for o in row.offers if isinstance(o, dict)] if isinstance(row.offers, list) else []
        board = merge_leg_board(existing, incoming, kind=kind, search=search, keep=target.leg["picked_key"])
        row.offers = board
        if complete:
            row.partial = False
        session.add(row)
        await session.commit()
    return len(board)


@activity.defn
async def load_leg_board_activity(payload: LoadLegBoardInput) -> None:
    """List one multi-city leg's one-ticket fares onto its board in the trip's newest snapshot.

    One Matrix search with the other legs pinned to their picks and this leg
    open. Its rows join the one-way search's (``load_leg_board_one_way_activity``,
    run beside it), and the board is complete. No board to fill, or a failed
    search: the board is left as it is, still partial, so the user can retry.
    A board already complete for the current picks is not searched again. A
    load ahead of time (``ahead_of``) stops when its snapshot is no longer the
    newest, and leaves the owner the calls their daily price check needs.
    """
    trip_id, leg_id = payload["trip_id"], payload["leg_id"]
    target = await _board_target(trip_id, leg_id)
    if target is None or target.complete:
        return
    ahead_of = payload.get("ahead_of")
    if ahead_of and str(target.snapshot_id) != ahead_of:
        return
    picks = target.pins()
    trip = await load_trip_details(trip_id)
    if ahead_of and not settings.mock_skiplagged_api:
        try:
            remaining = await spend.provider_calls_remaining(await _owner_subject(trip))
        except BUDGET_STOP_ERRORS as exc:
            raise _budget_application_error(exc) from exc
        if remaining is not None and remaining < spend.PRICE_CHECK_CALLS:
            logger.info(
                "Leg board not loaded ahead of time",
                extra={
                    "event": "activity.load_leg_board.ahead_skipped",
                    "trip_id": trip_id,
                    "reason": "price_check_reserve",
                },
            )
            return
    try:
        solutions = await _search(trip, target.legs, picks)
    except BUDGET_STOP_ERRORS as exc:
        raise _budget_application_error(exc) from exc
    except Exception as exc:  # noqa: BLE001 - the partial board stays; the user can retry
        logger.warning(
            "Leg board search failed",
            exc_info=exc,
            extra={"event": "activity.load_leg_board.failed", "trip_id": trip_id, "error_type": type(exc).__name__},
        )
        return
    # Kept even if the picks changed during the search: each fare names its flights.
    fares = solution_fares(solutions, picks)
    await save_fares(target.snapshot_id, uuid.UUID(target.ticket_id), fares, trip_search(trip, "multi_city"))
    # The opened leg is searched open, but its saved pick stays on the board.
    saved = target.saved()
    solutions = await _with_segments(trip, target.legs, picks, solutions, keep=saved)
    board, _ = _boards(solutions, picks, trip, keep=saved)[target.index]
    count = await _merge_board(target, trip, board, kind="total", complete=True)
    logger.info(
        "Loaded a leg's board",
        extra={
            "event": "activity.load_leg_board.ok",
            "trip_id": trip_id,
            "option_count": count,
            "one_ticket_count": len(board),
        },
    )


@activity.defn
async def load_leg_board_one_way_activity(payload: LoadLegBoardInput) -> None:
    """List one multi-city leg's one-way fares onto its board, before the Matrix search.

    The ``flight_provider`` setting's one-way search for this leg alone
    (Google in production, a few seconds), billed to the trip's owner and
    filtered by the trip's preferences and removed flights. Each row is that
    flight's own one-way fare, a separate ticket, and assumes the other legs'
    picks like the Matrix rows it joins. A failed search or a budget stop
    leaves the board as it is: the Matrix rows still come. It is skipped when
    the owner has fewer than ``PRICE_CHECK_CALLS`` calls left today.
    """
    trip_id, leg_id = payload["trip_id"], payload["leg_id"]
    target = await _board_target(trip_id, leg_id)
    if target is None:
        return
    trip = await load_trip_details(trip_id)
    leg = target.leg
    provider = await _provider_setting()

    def skipped(reason: str) -> None:
        logger.info(
            "Leg board one-way search skipped",
            extra={
                "event": "activity.load_leg_board.one_way_skipped",
                "trip_id": trip_id,
                "provider": provider,
                "reason": reason,
            },
        )

    try:
        if settings.mock_skiplagged_api:
            options = _mock_options(trip, leg)
        else:
            subject = await _owner_subject(trip)
            remaining = await spend.provider_calls_remaining(subject)
            if remaining is not None and remaining < spend.PRICE_CHECK_CALLS:
                # Opening a leg never spends the calls the owner's daily price check needs.
                skipped("price_check_reserve")
                return
            with spend.bill_to(subject):
                options, _ = await one_way_options(trip, leg, provider)
    except BUDGET_STOP_ERRORS as exc:
        # Not the board load's failure: the Matrix search still runs.
        skipped(type(exc).__name__)
        return
    except Exception as exc:  # noqa: BLE001 - the Matrix rows still come
        logger.warning(
            "Leg board one-way search failed",
            exc_info=exc,
            extra={
                "event": "activity.load_leg_board.one_way_failed",
                "trip_id": trip_id,
                "provider": provider,
                "error_type": type(exc).__name__,
            },
        )
        return
    assumes = {str(i): key for i, key in enumerate(target.pins()) if key}
    excluded = _leg_excluded(trip, target.index)
    searched_at = datetime.now(UTC).isoformat()
    rows = [
        {**option, "assumes": assumes, "searched_at": searched_at}
        for option in build_board(options, keep=leg["picked_key"], excluded=excluded)
    ]
    count = await _merge_board(target, trip, rows, kind="one_way", complete=False)  # type: ignore[arg-type]
    logger.info(
        "Listed a leg's one-way fares",
        extra={
            "event": "activity.load_leg_board.one_way_ok",
            "trip_id": trip_id,
            "option_count": count,
            "one_way_count": len(rows),
        },
    )
