"""Saving the fares a check or a sweep found, and the workflow that runs the sweep."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from app.models.snapshot_ticket import SnapshotLegOffers, SnapshotTicketFares
from app.services.ticket_fares import search_digest, ticket_search
from sqlalchemy import select
from test_price_check_activities import _rows, _ticket_payload, _trip_with_legs
from worker.activities import fare_store
from worker.activities import price_check as pc

SEARCH = ticket_search(search_digest(1, {}))


class FakeRedis:
    def __init__(self) -> None:
        self.keys: dict[str, object] = {}
        self.busy = 0
        self.error: Exception | None = None

    async def set(self, key, value, nx=False, ex=None, px=None):
        if self.error is not None:
            raise self.error
        if self.busy:
            self.busy -= 1
            return None
        if px is None and nx and key in self.keys:
            return None
        self.keys[key] = value
        return True

    async def get(self, key):
        return self.keys.get(key)

    async def hmget(self, name, fields):
        return [self.keys.get(name, {}).get(field) for field in fields]

    async def hset(self, name, mapping):
        self.keys.setdefault(name, {}).update(mapping)

    async def expire(self, name, seconds):
        return name in self.keys


@pytest.fixture
def db(worker_db, monkeypatch):
    monkeypatch.setattr(fare_store, "AsyncSessionLocal", worker_db)
    return worker_db


async def _checked(db) -> tuple[uuid.UUID, uuid.UUID]:
    """A saved check whose ticket has fares; its snapshot and ticket ids."""
    trip_id, ticket_id, leg_ids = await _trip_with_legs(db)
    payload = _ticket_payload(trip_id, ticket_id, leg_ids)
    payload["ticket_results"][0]["fares"] = {"search": SEARCH, "": "1446"}
    return uuid.UUID(await pc.save_snapshot_activity(payload)), uuid.UUID(ticket_id)


async def _fares(db) -> dict[str, str]:
    (row,) = await _rows(db, SnapshotTicketFares)
    return row.fares


async def test_found_fares_are_added_to_the_checks_own(db):
    snapshot_id, ticket_id = await _checked(db)
    await fare_store.save_fares(snapshot_id, ticket_id, {"a|b": "1500"}, SEARCH)
    assert await _fares(db) == {"search": SEARCH, "": "1446", "a|b": "1500"}


async def test_fares_are_not_saved_without_a_row_to_add_to(db):
    snapshot_id, ticket_id = await _checked(db)
    before = await _fares(db)
    await fare_store.save_fares(snapshot_id, ticket_id, {}, SEARCH)
    await fare_store.save_fares(uuid.uuid4(), ticket_id, {"": "1"}, SEARCH)
    await fare_store.save_fares(snapshot_id, ticket_id, {"": "1"}, "another search")
    assert await _fares(db) == before


async def test_a_check_saves_a_fares_row_even_when_a_ticket_failed(db):
    trip_id, ticket_id, leg_ids = await _trip_with_legs(db)
    snapshot_id = await pc.save_snapshot_activity(
        _ticket_payload(trip_id, ticket_id, leg_ids, price=None, status="failed")
    )
    (row,) = await _rows(db, SnapshotTicketFares, snapshot_id=uuid.UUID(snapshot_id))
    assert row.fares == {} and await _rows(db, SnapshotLegOffers) == []


async def test_a_failed_sweep_does_not_fail_its_workflow(monkeypatch):
    import logging

    import worker.workflows.fare_sweep as module
    from temporalio.exceptions import ActivityError

    async def fail(*_args, **_kwargs):
        raise ActivityError(
            "x",
            scheduled_event_id=1,
            started_event_id=1,
            identity="w",
            activity_type="a",
            activity_id="1",
            retry_state=None,
        )

    monkeypatch.setattr(module.workflow, "execute_activity", fail)
    monkeypatch.setattr(module.workflow, "logger", logging.getLogger("fare-sweep-test"))
    await module.FareSweepWorkflow().run({"trip_id": "t", "snapshot_id": "s", "ticket_id": "k"})


async def test_fares_found_hours_after_a_check_are_not_its_fares(db):
    snapshot_id, ticket_id = await _checked(db)
    async with db() as session:
        for row in (await session.execute(select(SnapshotTicketFares))).scalars().all():
            row.created_at = datetime.now(UTC) - timedelta(hours=7)
        await session.commit()
    before = await _fares(db)
    await fare_store.save_fares(snapshot_id, ticket_id, {"": "1"}, SEARCH)
    assert await _fares(db) == before
