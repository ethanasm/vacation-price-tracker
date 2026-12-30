"""Ask Stripe and RevenueCat again about subscriptions, in case one of its messages never arrived."""

import logging

from app.db.session import AsyncSessionLocal
from app.services import billing
from temporalio import activity

logger = logging.getLogger(__name__)


@activity.defn
async def recheck_subscriptions_activity() -> dict[str, int]:
    """Read every account that is due. One that fails is due again at the next run."""
    async with AsyncSessionLocal() as session:
        due = await billing.accounts_to_recheck(session)
    failed = 0
    for user_id in due:
        activity.heartbeat()
        try:
            async with AsyncSessionLocal() as session:
                await billing.refresh(session, user_id)
        except Exception as exc:  # One account's odd answer must not stop the rest.
            failed += 1
            logger.warning(
                "A subscription could not be checked",
                exc_info=exc,
                extra={"event": "billing.recheck.account_failed", "user_id": str(user_id)},
            )
    async with AsyncSessionLocal() as session:
        await billing.report_untold(session)
    if failed:
        logger.warning(
            "Some subscriptions could not be checked",
            extra={"event": "billing.recheck.failed", "accounts": len(due), "failed": failed},
        )
    elif due:
        logger.info("Subscriptions checked", extra={"event": "billing.recheck.ok", "accounts": len(due)})
    return {"due": len(due), "failed": failed}
