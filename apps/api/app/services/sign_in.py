"""Who a Google or Apple sign-in belongs to, and whether it may come in.

One account can have both. A sign-in finds its account by the provider's own
id, then by its verified email address, so someone who used Google first gets
the same account with Apple. An address hidden with "Hide My Email" matches
nothing, so a sign-in with no account is asked about before one is made
(:class:`NewAccount`): the person either creates it, or signs in the way they
did before and this sign-in is connected to that account (:func:`connect`).
Without the question, someone paying through one could end up with a second
account that has no subscription. Settings connects the two at any time.
"""

from __future__ import annotations

import logging
from dataclasses import asdict, dataclass
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import apple_auth
from app.core.admins import is_admin_email
from app.core.admission import has_free_seat, is_admitted
from app.core.auth_allowlist import parse_allowlist, should_allow_sign_in
from app.core.config import settings
from app.core.errors import SignInInUse
from app.core.sealed import seal, unseal
from app.models.user import User
from app.services.accounts import remember_trial, set_up_new_user

logger = logging.getLogger(__name__)

Provider = Literal["google", "apple"]
NAMES: dict[Provider, str] = {"google": "Google", "apple": "Apple"}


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

    @property
    def email_hidden(self) -> bool:
        """Apple's "Hide My Email" address, or none: neither says whose account it is."""
        return not self.email or self.email.lower().endswith("@privaterelay.appleid.com")


#: How long someone has to answer "create a new account?".
TICKET_SECONDS = 600
_TICKET = "sign-in-ticket"


def ticket_for(identity: Identity) -> str:
    """The checked sign-in, sealed, for the client to hold while it asks."""
    return seal(_TICKET, asdict(identity))


def open_ticket(ticket: str | None) -> Identity | None:
    """None when it is missing, changed or too old."""
    value = unseal(_TICKET, ticket, max_age=TICKET_SECONDS)
    return Identity(**value) if value else None


class NewAccount(Exception):
    """The sign-in may come in, but has no account and may belong to one that signs in another way."""

    def __init__(self, identity: Identity) -> None:
        super().__init__("no account yet")
        self.identity = identity


class SignInRefused(Exception):
    """``reason``: not on the allowlist, blocked, no seat left, not approved, or the
    address belongs to an account with another sign-in of the same kind."""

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


async def sign_in(db: AsyncSession, identity: Identity, *, create: bool) -> User:
    """The account this sign-in opens, linked when needed. Commits.

    ``create`` makes a missing account at once. Without it the person is asked
    first, unless Google is the only way to sign in and there is nothing to ask.

    Raises:
        SignInRefused: it may not come in.
        NewAccount: it has no account yet.
    """
    user = await _by_sub(db, identity)
    linking = False
    # Only an address the provider checked may open an account that already exists.
    if user is None and identity.email_verified is True:
        by_email = select(User).where(func.lower(User.email) == identity.email.lower())
        user = (await db.execute(by_email)).scalars().first()
        linking = user is not None

    # Asked before the sign-up limits apply: the person may have an account under
    # another address, and the limits are for people who don't.
    if user is None and not create and apple_auth.apple_enabled():
        raise NewAccount(identity)

    _check_admission(identity, user)
    if user is None:
        user = await _new_user(db, identity)
    if not user.approved:
        raise SignInRefused("not_approved", user)
    if linking:
        if _sub(user, identity.provider):
            raise SignInRefused("in_use", user)
    if linking or identity.apple_token:
        try:
            await _link(db, user, identity)
        except SignInInUse:
            raise SignInRefused("in_use") from None
    return user


async def _new_user(db: AsyncSession, identity: Identity) -> User:
    if not identity.email:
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


async def connect(db: AsyncSession, user: User, identity: Identity) -> None:
    """Add another way to sign in to a signed-in account. Commits.

    Raises:
        SignInInUse: it opens another account, or this one already has a different one.
    """
    name = NAMES[identity.provider]
    owner = await _by_sub(db, identity)
    if owner is not None and owner.id != user.id:
        raise SignInInUse(
            f"That {name} account already has its own Price Tracker account. Delete that one first, then connect it here."
        )
    if owner is None and _sub(user, identity.provider):
        raise SignInInUse(f"This account already signs in with a different {name} account.")
    await _link(db, user, identity)


async def finish_joining(db: AsyncSession, user: User, ticket: str | None) -> Provider | None:
    """Connect the sign-in someone was asked about to the account they then opened.

    Never fails: they are signed in either way, and Settings can connect it later.
    """
    identity = open_ticket(ticket)
    if identity is None:
        return None
    try:
        await connect(db, user, identity)
    except SignInInUse:
        logger.info(
            "Could not connect a sign-in after joining",
            extra={"event": "auth.join.in_use", "user_id": str(user.id), "provider": identity.provider},
        )
        return None
    logger.info(
        "Sign-in connected",
        extra={"event": "auth.connected", "user_id": str(user.id), "provider": identity.provider},
    )
    return identity.provider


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
        raise SignInInUse(f"That {NAMES[identity.provider]} account already has its own Price Tracker account.") from None
    await db.refresh(user)
