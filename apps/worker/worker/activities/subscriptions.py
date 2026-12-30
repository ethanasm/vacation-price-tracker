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
    await _report_untold()
    if failed:
        logger.warning(
            "Some subscriptions could not be checked",
            extra={"event": "billing.recheck.failed", "accounts": len(due), "failed": failed},
        )
    elif due:
        logger.info("Subscriptions checked", extra={"event": "billing.recheck.ok", "accounts": len(due)})
    return {"due": len(due), "failed": failed}


async def _report_untold() -> None:
    """Tell RevenueCat what a webhook couldn't, because it was busy or down."""
    async with AsyncSessionLocal() as session:
        waiting = await billing.untold(session)
    failed = 0
    for user_id, subscription_id in waiting:
        activity.heartbeat()
        try:
            async with AsyncSessionLocal() as session:
                await billing.report_again(session, user_id, subscription_id)
        except Exception as exc:  # As above.
            failed += 1
            logger.warning(
                "RevenueCat still hasn't heard of a website subscription",
                exc_info=exc,
                extra={"event": "billing.recheck.untold", "user_id": str(user_id)},
            )
    if waiting:
        logger.info(
            "Told RevenueCat again",
            extra={"event": "billing.recheck.told", "accounts": len(waiting), "failed": failed},
        )
