"""What Pinpoints' server asks. 404 unless it is switched on (``services.bundle``).

Under ``/v1`` because the public address sends only that to the API.
"""

import hmac
import logging
from dataclasses import asdict

from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.errors import AuthenticationRequired, NotFoundError
from app.db.deps import get_db
from app.services import bundle

router = APIRouter(prefix="/v1/internal", include_in_schema=False)
logger = logging.getLogger(__name__)


class EntitlementRequest(BaseModel):
    email_hash: str = Field(pattern=r"^[0-9a-f]{64}$")


class EntitlementResponse(BaseModel):
    """Times are UTC Unix seconds."""

    active: bool
    access_until: int | None
    in_renewal_buffer: bool
    checked_at: int


def require_pinpoints(authorization: str = Header(default="")) -> None:
    if not bundle.bundle_on():
        raise NotFoundError("Not found.")
    if not hmac.compare_digest(authorization.encode(), f"Bearer {settings.pinpoints_token}".encode()):
        logger.warning("Entitlement question refused", extra={"event": "bundle.entitlement.refused"})
        raise AuthenticationRequired("invalid_token")


@router.post("/entitlement", dependencies=[Depends(require_pinpoints)])
async def read_entitlement(payload: EntitlementRequest, db: AsyncSession = Depends(get_db)) -> EntitlementResponse:
    """Whether the person with this address has Pinpoints Pro through VPT, and until when."""
    answer = await bundle.entitlement(db, payload.email_hash)
    logger.info(
        "Entitlement answered",
        extra={"event": "bundle.entitlement.answered", "active": answer.active, "in_renewal_buffer": answer.in_renewal_buffer},
    )
    return EntitlementResponse(**asdict(answer))
