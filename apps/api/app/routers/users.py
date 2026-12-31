"""Per-user endpoints: preferences and account deletion."""

import logging
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core.constants import CookieNames
from app.core.errors import AuthenticationRequired
from app.db.deps import get_db
from app.models.user import User
from app.routers.auth import UserResponse, get_current_user
from app.services.account_deletion import delete_account

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/v1/users", tags=["users"])


class UserPreferencesUpdate(BaseModel):
    """Per-user preferences the user can edit in Settings.

    Every field is optional so a client can change one without having to echo
    the others; an omitted field leaves that preference unchanged.
    """

    email_notifications_enabled: bool | None = None
    push_notifications_enabled: bool | None = None
    #: The answer to "may AI companies receive my messages and trips?".
    ai_sharing_allowed: bool | None = None


class UserPreferencesResponse(BaseModel):
    """Preferences echoed back after an update."""

    id: str
    email: str
    email_notifications_enabled: bool
    push_notifications_enabled: bool
    ai_sharing_allowed: bool | None


@router.patch("/preferences", response_model=UserPreferencesResponse)
async def update_preferences(
    payload: UserPreferencesUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> UserPreferencesResponse:
    """Update the current user's preferences."""
    result = await db.execute(select(User).where(User.id == uuid.UUID(current_user.id)))
    user = result.scalars().first()
    if user is None:  # pragma: no cover - get_current_user already verified the user
        raise AuthenticationRequired("User not found")

    if payload.email_notifications_enabled is not None:
        user.email_notifications_enabled = payload.email_notifications_enabled
    if payload.push_notifications_enabled is not None:
        user.push_notifications_enabled = payload.push_notifications_enabled
    if payload.ai_sharing_allowed is not None and payload.ai_sharing_allowed != user.ai_sharing_allowed:
        user.ai_sharing_allowed = payload.ai_sharing_allowed
        user.ai_sharing_decided_at = datetime.now(UTC)
    db.add(user)
    await db.commit()
    await db.refresh(user)
    logger.info(
        "Updated user preferences",
        extra={
            "event": "users.preferences.update",
            "email_notifications_enabled": user.email_notifications_enabled,
            "push_notifications_enabled": user.push_notifications_enabled,
            "ai_sharing_allowed": user.ai_sharing_allowed,
        },
    )
    return UserPreferencesResponse(
        id=str(user.id),
        email=user.email,
        email_notifications_enabled=user.email_notifications_enabled,
        push_notifications_enabled=user.push_notifications_enabled,
        ai_sharing_allowed=user.ai_sharing_allowed,
    )


@router.delete("/me", status_code=status.HTTP_204_NO_CONTENT)
async def delete_me(
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
) -> Response:
    """Permanently delete the signed-in user and everything tied to them.

    Removes trips, price history, purchases, chat conversations, device tokens
    and notification rows, revokes every refresh token (all devices), cancels
    in-flight price checks and clears the auth cookies. Not reversible: signing
    in with the same Google account afterwards creates a new, empty account.
    CSRF-protected by the global middleware for cookie sessions; bearer (mobile)
    requests are exempt there by design.
    """
    await delete_account(db, uuid.UUID(current_user.id))
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    response.delete_cookie(CookieNames.ACCESS_TOKEN, path="/")
    response.delete_cookie(CookieNames.REFRESH_TOKEN, path="/")
    return response
