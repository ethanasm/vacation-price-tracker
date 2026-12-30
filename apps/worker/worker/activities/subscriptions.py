"""Ask RevenueCat again about subscriptions, in case one of its messages never arrived."""

import logging

from app.core.errors import BillingUnavailable
from app.db.session import AsyncSessionLocal
from app.services import billing
from temporalio import activity

logger = logging.getLogger(__name__)


@activity.defn
async def recheck_subscriptions_activity() -> dict[str, int]:
    """Read every account that is due from RevenueCat. One that fails is due again at the next run."""
    async with AsyncSessionLocal() as session:
        due = await billing.accounts_to_recheck(session)
    failed = 0
    for user_id in due:
        activity.heartbeat()
        try:
            async with AsyncSessionLocal() as session:
                await billing.refresh(session, user_id)
        except BillingUnavailable:
            failed += 1
    if failed:
        logger.warning(
            "Some subscriptions could not be checked",
            extra={"event": "billing.recheck.failed", "accounts": len(due), "failed": failed},
        )
    elif due:
        logger.info("Subscriptions checked", extra={"event": "billing.recheck.ok", "accounts": len(due)})
    return {"due": len(due), "failed": failed}
