"""App Review's accounts, made when somebody signs in to them.

A reviewer may delete the account, since the app has to let them, so nothing here
relies on what an earlier sign-in left. See ``core.review_access`` for who gets in.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.admission import is_admitted
from app.core.errors import PriceCheckWorkflowStartFailed
from app.core.review_access import EXAMPLES_EMAIL
from app.models.trip import Trip
from app.models.user import User
from app.services.accounts import may_start_check
from app.services.example_trips import EXAMPLES, add_example_trips
from app.services.sign_in import SignInRefused
from app.services.temporal import cancel_workflows, trigger_price_check_workflow, trip_workflow_ids

logger = logging.getLogger(__name__)

#: Examples that leave sooner than this are replaced.
_MIN_DAYS_AWAY = 21


async def open_review_account(db: AsyncSession, email: str) -> User:
    """The account, made when it is missing. Commits.

    Raises:
        SignInRefused: it is on the block list, or an admin turned it off.
    """
    if not is_admitted(email):
        raise SignInRefused("blocked")
    user = await _find(db, email) or await _create(db, email)
    if not user.approved:
        raise SignInRefused("not_approved", user)
    if email == EXAMPLES_EMAIL:
        await _refresh_examples(db, user)
    return user


async def _find(db: AsyncSession, email: str) -> User | None:
    return (await db.execute(select(User).where(User.email == email))).scalars().first()


async def _create(db: AsyncSession, email: str) -> User:
    """Add it, also when ``MAX_USERS`` is reached or sign-ups wait for approval: a full app must not
    turn App Review away. It counts as one of the ``MAX_USERS`` all the same.
    """
    user = User(
        email=email,
        # The database wants one. New each time, so a deleted account's trial isn't counted against the next.
        google_sub=f"review:{uuid.uuid4()}",
        # No mailbox to send to.
        email_notifications_enabled=False,
        free_access=email == EXAMPLES_EMAIL,
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError:
        # Two sign-ins at once.
        await db.rollback()
        user = await _find(db, email)
        if user is None:
            raise
        return user
    await db.refresh(user)
    return user


async def _refresh_examples(db: AsyncSession, user: User) -> None:
    """Add each example that is missing, and replace each that leaves soon. Other trips are the reviewer's own."""
    names = {example.name for example in EXAMPLES}
    trips = (await db.execute(select(Trip).where(Trip.user_id == user.id, Trip.name.in_(names)))).scalars().all()
    soonest = datetime.now(UTC).date() + timedelta(days=_MIN_DAYS_AWAY)
    old = [trip for trip in trips if trip.depart_date < soonest]
    needed = names - {trip.name for trip in trips if trip.depart_date >= soonest}
    if not needed:
        return
    running = await trip_workflow_ids(db, [trip.id for trip in old])
    for trip in old:
        await db.delete(trip)
    try:
        await db.flush()
        added = await add_example_trips(db, user.id, needed)
        await db.commit()
    except IntegrityError:
        # Another sign-in added them a moment ago.
        await db.rollback()
        # The rollback emptied it, and the caller reads it.
        await db.refresh(user)
        return
    await cancel_workflows(running)
    if not await may_start_check(db, user.id):
        return
    for trip_id in added:
        try:
            await trigger_price_check_workflow(trip_id)
        except PriceCheckWorkflowStartFailed:
            # The daily check comes anyway, and there are prices to show until then.
            logger.warning(
                "Price check did not start for an example trip",
                extra={"event": "review.examples.check_not_started", "trip_id": str(trip_id)},
            )
