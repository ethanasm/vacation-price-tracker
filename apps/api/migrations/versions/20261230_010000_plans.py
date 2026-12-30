"""Add what plans and Sign in with Apple need to store.

- ``users.free_access``: the account never pays. True for every account that
  exists now, and for new ones until subscriptions are switched on.
- ``users.apple_sub``: the Apple account's id. ``google_sub`` becomes optional,
  because an account can now have either or both. A check requires one.
- ``users.apple_tokens``: Apple's refresh tokens, encrypted. Deleting an
  account has to revoke them.
- ``users.stripe_customer_id``: the account's customer in Stripe, one per account.
  Test billing never runs against this database, so test needs none of its own.
- ``subscriptions``: one row per account and store (``app_store``, ``stripe``),
  as last reported by the payment provider. Someone can pay in both, and one
  ending must not end the other. A test purchase (``sandbox``) has a row of its
  own, so it never replaces a real one. The free trial is the store's own, so
  ``is_trial`` says that the current period is one.
- ``used_trials``: a keyed hash of each sign-in identity that has used its
  trial. It outlives the account, so the app can refuse a second trial in
  Stripe. Apple decides about its own, by Apple account.

Deploy-ahead rule: the deploy starts new images before running migrations, so
this revision ships ahead of any code that reads or writes the columns. Merge
that code only once production is at ``024_plans``. Until the models have the
new columns, ``alembic revision --autogenerate`` proposes dropping them.

A downgrade that succeeds loses the trials, subscriptions and Apple tokens.

Revision ID: 024_plans
Revises: 023_picked_hotel
Create Date: 2026-12-30 01:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "024_plans"
down_revision: str | None = "023_picked_hotel"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _time(name: str, *, nullable: bool = False, now: bool = False) -> sa.Column:
    return sa.Column(
        name, sa.DateTime(timezone=True), nullable=nullable, server_default=sa.func.now() if now else None
    )


def upgrade() -> None:
    # Give up rather than queue every request behind a lock on ``users``.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("users", sa.Column("free_access", sa.Boolean(), nullable=False, server_default=sa.text("true")))
    op.add_column("users", sa.Column("apple_sub", sa.String(255), nullable=True))
    op.add_column("users", sa.Column("apple_tokens", sa.Text(), nullable=True))
    op.add_column("users", sa.Column("stripe_customer_id", sa.String(255), nullable=True))
    op.create_index("ix_users_stripe_customer_id", "users", ["stripe_customer_id"], unique=True)
    op.create_index("ix_users_apple_sub", "users", ["apple_sub"], unique=True)
    op.alter_column("users", "google_sub", existing_type=sa.String(255), nullable=True)
    op.create_check_constraint("ck_users_has_sign_in", "users", "google_sub IS NOT NULL OR apple_sub IS NOT NULL")
    op.create_table(
        "subscriptions",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("store", sa.String(16), primary_key=True),
        sa.Column("sandbox", sa.Boolean(), primary_key=True),
        sa.Column("product_id", sa.String(100), nullable=False),
        sa.Column("is_trial", sa.Boolean(), nullable=False),
        _time("period_started_at"),
        _time("expires_at"),
        _time("grace_until", nullable=True),
        sa.Column("will_renew", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        # The newest webhook event applied. Empty when the row came from asking RevenueCat.
        _time("last_event_at", nullable=True),
        _time("created_at", now=True),
        _time("updated_at", now=True),
    )
    op.create_table(
        "used_trials",
        sa.Column("identity_hash", sa.String(64), primary_key=True),
        _time("started_at"),
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_table("used_trials")
    op.drop_table("subscriptions")
    # Fails while an account made with Apple alone exists, rather than delete it.
    op.alter_column("users", "google_sub", existing_type=sa.String(255), nullable=False)
    op.drop_constraint("ck_users_has_sign_in", "users", type_="check")
    op.drop_index("ix_users_apple_sub", table_name="users")
    op.drop_index("ix_users_stripe_customer_id", table_name="users")
    op.drop_column("users", "stripe_customer_id")
    op.drop_column("users", "apple_tokens")
    op.drop_column("users", "apple_sub")
    op.drop_column("users", "free_access")
