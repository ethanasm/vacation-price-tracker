"""Who a Google or Apple sign-in belongs to, and whether it may come in.

One account can have both. A sign-in finds its account by the provider's own
id, then by an email address the provider vouches for
(:attr:`Identity.email_is_proof`), so someone who used Google first gets the
same account with Apple. Nothing else connects two sign-ins. A sign-in that
matches no account gets a new one at once. An address hidden with "Hide My
Email" matches nothing, so it always makes its own account.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import apple_auth
from app.core.admins import is_admin_email
from app.core.admission import has_free_seat, is_admitted
from app.core.auth_allowlist import parse_allowlist, should_allow_sign_in
from app.core.config import settings
from app.models.user import User
from app.services import bundle
from app.services.accounts import is_free_email, remember_trial, set_up_new_user

logger = logging.getLogger(__name__)

Provider = Literal["google", "apple"]


@dataclass(frozen=True)
class Identity:
    """What a provider said about who signed in."""

    provider: Provider
    sub: str
    email: str
    email_verified: bool | None
    #: Apple only: the token that revokes this sign-in, and the client it was given to.
    apple_token: str | None = None
    apple_client_id: str = ""
    #: Google only: it hosts the address, for a work or school account (the ``hd`` claim).
    google_hosted: bool = False
    #: Apple only: the address is one it made up to hide the real one.
    apple_private: bool = False

    @property
    def email_is_proof(self) -> bool:
        """Whether the address says whose account this is.

        Google vouches only for the addresses it hosts. It checked any other one
        when the Google account was made, and somebody else may have it now
        (https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).
        """
        if self.email_verified is not True:
            return False
        return self.provider == "apple" or self.google_hosted or self.email.lower().endswith("@gmail.com")

    @property
    def proven_email(self) -> str | None:
        """The address, lowercased, when it says who this is in another app too."""
        email = self.email.strip().lower()
        hidden = self.apple_private or email.endswith("@privaterelay.appleid.com")
        return email if self.email_is_proof and not hidden else None


class SignInRefused(Exception):
    """``reason``: not on the allowlist, blocked, no seat left, not approved, or the
    address belongs to an account that this sign-in may not open."""

    def __init__(
        self, reason: Literal["denied", "blocked", "full", "not_approved", "in_use"], user: User | None = None
    ) -> None:
        super().__init__(reason)
        self.reason = reason
        self.user = user


def _column(provider: Provider):
    return User.google_sub if provider == "google" else User.apple_sub


def _sub(user: User, provider: Provider) -> str | None:
    return user.google_sub if provider == "google" else user.apple_sub


def _set_sub(user: User, identity: Identity) -> None:
    if identity.provider == "google":
        user.google_sub = identity.sub
    else:
        user.apple_sub = identity.sub
        # Deleting the account needs it later.
        user.apple_tokens = apple_auth.keep_token(user.apple_tokens, identity.apple_client_id, identity.apple_token)


async def _by_sub(db: AsyncSession, identity: Identity) -> User | None:
    return (await db.execute(select(User).where(_column(identity.provider) == identity.sub))).scalars().first()


def _check_admission(identity: Identity, user: User | None) -> None:
    # A known account is judged by its own address: Apple's hidden one is on no list.
    email = user.email if user is not None else identity.email
    if not should_allow_sign_in(
        email=email,
        email_verified=identity.email_verified,
        emails=parse_allowlist(settings.auth_allowed_emails),
        domains=parse_allowlist(settings.auth_allowed_domains),
    ):
        raise SignInRefused("denied", user)
    if not is_admitted(email):
        raise SignInRefused("blocked", user)


async def sign_in(db: AsyncSession, identity: Identity) -> User:
    """The account this sign-in opens, made or linked when needed. Commits.

    Raises:
        SignInRefused: it may not come in.
    """
    user = await _by_sub(db, identity)
    linking = False
    if user is None and identity.email_verified is True:
        by_email = select(User).where(func.lower(User.email) == identity.email.lower())
        user = (await db.execute(by_email)).scalars().first()
        linking = user is not None
        # No new account either: one address can't have two.
        if linking and not identity.email_is_proof:
            raise SignInRefused("in_use", user)

    _check_admission(identity, user)
    if user is None:
        user = await _new_user(db, identity)
    if not user.approved:
        raise SignInRefused("not_approved", user)
    if linking:
        if _sub(user, identity.provider):
            raise SignInRefused("in_use", user)
    if linking or identity.apple_token:
        await _link(db, user, identity)
    await _keep_proof(db, user, identity)
    return user


async def _keep_proof(db: AsyncSession, user: User, identity: Identity) -> None:
    """Remember the address this sign-in proved, or forget the one that its provider no longer vouches for."""
    # Apple may leave the address out for someone who has signed in before: no news.
    if not identity.email:
        return
    proven = identity.proven_email
    included = await bundle.including(db, user.google_email, user.apple_email, proven)
    if proven:
        # Whoever proved it before has lost it since. On every sign-in, so two at once don't both keep it for good.
        for column in (User.google_email, User.apple_email):
            await db.execute(update(User).where(column == proven, User.id != user.id).values({column: None}))
    if identity.provider == "google":
        user.google_email = proven
    else:
        user.apple_email = proven
    await db.commit()
    await bundle.tell_ended(db, included)
    await db.refresh(user)


async def _new_user(db: AsyncSession, identity: Identity) -> User:
    if not identity.email:
        raise SignInRefused("denied")
    # An address that never pays has to be proven: Google can name one that somebody else has now.
    if is_free_email(identity.email) and not identity.email_is_proof:
        raise SignInRefused("denied")
    # A new account needs a free seat (MAX_USERS). Existing accounts keep theirs.
    if not await has_free_seat(db):
        raise SignInRefused("full")
    # Approved unless sign-ups wait for an admin. An admin's own account always is:
    # with approval required and an empty database nobody could approve them.
    approved = is_admin_email(identity.email) or not settings.signup_requires_approval
    user = User(email=identity.email, approved=approved)
    _set_sub(user, identity)
    await set_up_new_user(db, user)
    db.add(user)
    try:
        await db.commit()
    except IntegrityError:
        # The same sign-in arrived twice at once, or an unchecked address has an account.
        await db.rollback()
        existing = await _by_sub(db, identity)
        if existing is None:
            raise SignInRefused("in_use") from None
        return existing
    await db.refresh(user)
    return user


async def _link(db: AsyncSession, user: User, identity: Identity) -> None:
    _set_sub(user, identity)
    db.add(user)
    try:
        await remember_trial(db, user)
        await db.commit()
    except IntegrityError:
        # Another account took this sign-in a moment ago.
        await db.rollback()
        await db.refresh(user)
        raise SignInRefused("in_use") from None
    await db.refresh(user)
