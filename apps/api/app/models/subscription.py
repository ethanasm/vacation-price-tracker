import uuid
from datetime import UTC, datetime

from sqlalchemy import Boolean, Column, ForeignKey, String, text
from sqlalchemy.sql import func
from sqlmodel import DateTime, Field, SQLModel


def _now() -> datetime:
    return datetime.now(UTC)


class Subscription(SQLModel, table=True):
    """An account's subscription in one store, as the payment provider last reported it. Kept after it ends."""

    __tablename__ = "subscriptions"

    user_id: uuid.UUID = Field(sa_column=Column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True))
    #: "app_store" or "stripe". Someone can pay in both.
    store: str = Field(sa_column=Column(String(16), primary_key=True))
    #: Bought in a store's test mode. TestFlight testers and Apple's reviewers do that in production.
    sandbox: bool = Field(default=False, sa_column=Column(Boolean, primary_key=True))
    product_id: str = Field(sa_column=Column(String(100), nullable=False))
    period_started_at: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False))
    expires_at: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False))
    #: Since when a payment is waiting to be fixed. Only for telling the owner: it never keeps the app open.
    payment_failed_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    will_renew: bool = Field(
        default=True, sa_column=Column(Boolean, server_default=text("true"), nullable=False)
    )
    #: The current period is the store's free trial.
    is_trial: bool = Field(sa_column=Column(Boolean, nullable=False))
    #: Bought on the website: what it is charged in, and the billing address's country.
    currency: str | None = Field(default=None, sa_column=Column(String(3), nullable=True))
    country: str | None = Field(default=None, sa_column=Column(String(2), nullable=True))
    #: Bought on the website: the end of the 14 days from subscribing, and later from the first payment.
    #: Only people in the EU and the UK may use them (services.billing.can_withdraw_until).
    withdraw_until: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    #: Bought on the website: Stripe's id, and since when its money is given back. It never opens the app again after that.
    subscription_id: str | None = Field(default=None, sa_column=Column(String(255), nullable=True))
    refunded_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    #: When there was last something RevenueCat still has to be told, and until when somebody is telling it.
    untold_since: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    telling_until: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    #: The newest webhook event applied. None when the row came from asking RevenueCat.
    last_event_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    created_at: datetime = Field(
        default_factory=_now, sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    )
    #: When it was last read from the store, set by hand (services.billing): a renewal that has not
    #: shown up yet is dated before ``expires_at``, which an automatic ``onupdate`` would overwrite.
    updated_at: datetime = Field(
        default_factory=_now, sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    )


class UsedTrial(SQLModel, table=True):
    """A sign-in identity that has used its free trial.

    Only a keyed hash, tied to no account, so it can outlive a deleted one.
    """

    __tablename__ = "used_trials"

    identity_hash: str = Field(sa_column=Column(String(64), primary_key=True))
    started_at: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False))
