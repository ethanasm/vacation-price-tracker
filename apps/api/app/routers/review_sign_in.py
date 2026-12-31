"""App Review's sign-in, with a username and password. 404 unless it is switched on (``core.review_access``)."""

import logging

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AuthenticationRequired, NotFoundError
from app.core.review_access import review_email, review_sign_in_on
from app.db.deps import get_db
from app.routers.auth import MobileTokenResponse, issue_mobile_session, log_refusal, mobile_refusal
from app.services.review_accounts import open_review_account
from app.services.sign_in import SignInRefused

router = APIRouter(prefix="/v1/auth", tags=["auth"])
logger = logging.getLogger(__name__)


class ReviewSignInRequest(BaseModel):
    username: str = Field(max_length=100)
    password: str = Field(max_length=200)


@router.post("/review", response_model=MobileTokenResponse)
async def review_sign_in(payload: ReviewSignInRequest, db: AsyncSession = Depends(get_db)) -> MobileTokenResponse:
    """The JWT pair the app keeps, as Google and Apple sign-in give it."""
    if not review_sign_in_on():
        raise NotFoundError("Not found.")
    email = review_email(payload.username, payload.password)
    if email is None:
        logger.warning("Review sign-in refused", extra={"event": "auth.review.refused"})
        raise AuthenticationRequired("invalid_review_sign_in")
    try:
        user = await open_review_account(db, email)
    except SignInRefused as refused:
        log_refusal("auth.review", refused)
        raise mobile_refusal(refused) from None
    logger.info(
        "Review sign-in successful",
        extra={"event": "auth.review.success", "user_id": str(user.id)},
    )
    return await issue_mobile_session(user)
