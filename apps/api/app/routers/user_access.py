"""Who has an account, what they spent today, and the approve switch (admin users).

The Settings page lists every account with today's paid spend against the daily cap, and an admin can
turn one account off or back on. Like the other Settings-page admin routes
these authenticate with the normal user session, gate on ``ADMIN_EMAILS``, and
live outside the CSRF-exempt ``/v1/admin/`` prefix.

Turning an account off takes effect on that user's next request
(``get_current_user`` re-reads ``users.approved``) and removes them from the
daily price refresh (``get_all_user_ids_with_active_trips``).
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends
from pydantic import BaseModel, StrictBool
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core import spend
from app.core.admins import is_admin_email
from app.core.admission import has_free_seat, is_admitted, may_use_app
from app.core.config import settings
from app.core.errors import AccessDenied, BadRequestError, ConflictError, NotFoundError
from app.db.deps import get_db
from app.models.user import User
from app.routers.auth import UserResponse, get_current_user
from app.services import bundle

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1/user-access", tags=["user-access"])


class UserAccessItem(BaseModel):
    id: uuid.UUID
    email: str
    #: The switch an admin flips here.
    approved: bool
    #: Whether the env allowlist and block list admit the address.
    admitted: bool
    #: On ``COST_CAP_EXEMPT_EMAILS``: the per-user caps do not apply.
    exempt: bool
    is_admin: bool
    created_at: datetime
    #: Paid spend today in USD. ``None`` when the ledger cannot be read.
    spent_today_usd: float | None
    #: Refused at the daily cap at least once today.
    hit_cap_today: bool


class UserAccessResponse(BaseModel):
    users: list[UserAccessItem]
    #: The daily cap each non-exempt user is held to, in USD.
    cap_usd: float
    max_users: int
    #: Accounts that may use the app right now. Each holds one of ``max_users`` seats.
    seats_used: int
    signup_requires_approval: bool
    #: Everyone's paid spend today in USD. ``None`` when the ledger cannot be read.
    spent_today_usd: float | None


class UserAccessUpdate(BaseModel):
    # StrictBool so a mistyped body fails instead of being coerced into a switch flip.
    approved: StrictBool


def _require_admin(user: UserResponse) -> None:
    if not is_admin_email(user.email):
        raise AccessDenied("Admin access required.")


async def _today() -> spend.SpendDay | None:
    """Today's ledger, or ``None`` when Redis cannot answer. The list still loads."""
    try:
        return await spend.spend_report()
    except Exception as exc:
        logger.warning(
            "Could not read today's spend for the user list",
            exc_info=exc,
            extra={"event": "user_access.spend_unavailable"},
        )
        return None


def _usd(micros: int) -> float:
    return round(micros / 1_000_000, 6)


def _item(user: User, today: spend.SpendDay | None) -> UserAccessItem:
    user_id = str(user.id)
    return UserAccessItem(
        id=user.id,
        email=user.email,
        approved=user.approved,
        admitted=is_admitted(user.email),
        exempt=spend.is_exempt_email(user.email),
        is_admin=is_admin_email(user.email),
        created_at=user.created_at,
        spent_today_usd=None if today is None else _usd(today.by_user.get(user_id, 0)),
        hit_cap_today=today is not None and user_id in today.capped,
    )


@router.get("", response_model=UserAccessResponse)
async def list_user_access(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> UserAccessResponse:
    """Every account with today's spend against the cap (admin users only)."""
    _require_admin(current_user)
    users = (await db.execute(select(User).order_by(User.created_at, User.email))).scalars().all()
    today = await _today()
    return UserAccessResponse(
        users=[_item(user, today) for user in users],
        cap_usd=settings.user_daily_usd_cap,
        max_users=settings.max_users,
        seats_used=sum(1 for user in users if may_use_app(email=user.email, approved=user.approved)),
        signup_requires_approval=settings.signup_requires_approval,
        spent_today_usd=None if today is None else _usd(today.total),
    )


@router.patch("/{user_id}", response_model=UserAccessItem)
async def update_user_access(
    user_id: uuid.UUID,
    payload: UserAccessUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> UserAccessItem:
    """Approve an account or turn it off (admin users only).

    PATCH (not PUT) so the browser call passes the API's pinned CORS method
    allowlist, like the other Settings-page admin routes.
    """
    _require_admin(current_user)
    user = await db.get(User, user_id)
    if user is None:
        raise NotFoundError("Unknown user.")
    if str(user.id) == str(current_user.id) and not payload.approved:
        # An admin who turns themself off cannot turn themself back on.
        raise BadRequestError("You cannot turn off your own account.")
    if is_admin_email(user.email) and not payload.approved:
        # Admins are set in ADMIN_EMAILS; one admin cannot lock another out.
        raise BadRequestError("Admin accounts cannot be turned off. Remove the address from ADMIN_EMAILS first.")
    if payload.approved and not user.approved and is_admitted(user.email) and not await has_free_seat(db):
        # The global backstops are sized from MAX_USERS, so approval respects it.
        raise ConflictError("All seats are taken. Raise MAX_USERS or turn off another account first.")

    if user.approved != payload.approved:
        included = await bundle.including(db, user.google_email, user.apple_email)
        user.approved = payload.approved
        db.add(user)
        await db.commit()
        await bundle.tell_ended(db, included)
        await db.refresh(user)
        logger.info(
            "Account %s by an admin",
            "approved" if user.approved else "turned off",
            extra={
                "event": "user_access.updated",
                "user_id": str(user.id),
                "approved": user.approved,
                "admin_id": str(current_user.id),
            },
        )
    return _item(user, await _today())
