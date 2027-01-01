import uuid
from datetime import datetime

from sqlalchemy import Boolean, Text, text
from sqlalchemy.sql import func
from sqlmodel import Column, DateTime, Field, SQLModel


class User(SQLModel, table=True):
    __tablename__ = "users"

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    email: str = Field(unique=True, index=True, max_length=255)
    #: The Google and Apple accounts that sign in to this one. At least one is set:
    #: App Review's two accounts have a made-up Google one (app.services.review_accounts).
    google_sub: str | None = Field(default=None, unique=True, index=True, max_length=255)
    apple_sub: str | None = Field(default=None, unique=True, index=True, max_length=255)
    #: Apple's refresh tokens, encrypted (app.core.apple_auth). Deleting the account revokes them.
    apple_tokens: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    #: The address that Google or Apple vouched for at the latest sign-in, lowercased, and which of the two did.
    #: Empty until then, and for an address that proves nothing (``Identity.proven_email``).
    verified_email: str | None = Field(default=None, max_length=255)
    verified_by: str | None = Field(default=None, max_length=16)
    email_notifications_enabled: bool = Field(
        sa_column=Column(Boolean, server_default=text("true"), nullable=False),
        default=True,
    )
    push_notifications_enabled: bool = Field(
        sa_column=Column(Boolean, server_default=text("true"), nullable=False),
        default=True,
    )
    # Whether the account may use the app. The owner turns it off (or on) from
    # the admin Settings page; see app.core.admission.
    approved: bool = Field(
        sa_column=Column(Boolean, server_default=text("true"), nullable=False),
        default=True,
    )
    # Never pays: every account from before subscriptions were switched on (app.services.accounts).
    free_access: bool = Field(
        sa_column=Column(Boolean, server_default=text("true"), nullable=False),
        default=True,
    )
    # Whether the user lets AI companies receive their messages and trips (the assistant and the
    # home page summary). None until they are asked, and nothing is sent until it is True.
    ai_sharing_allowed: bool | None = Field(default=None, sa_column=Column(Boolean, nullable=True))
    ai_sharing_decided_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    # The account's one customer in Stripe, made at its first web checkout.
    stripe_customer_id: str | None = Field(default=None, unique=True, index=True, max_length=255)

    created_at: datetime = Field(
        sa_column=Column(
            DateTime(timezone=True),
            server_default=func.now(),
            nullable=False,
        )
    )
    updated_at: datetime = Field(
        sa_column=Column(
            DateTime(timezone=True),
            server_default=func.now(),
            onupdate=func.now(),
            nullable=False,
        )
    )
