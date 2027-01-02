import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, Boolean, Column, ForeignKey, Index, Numeric, String, false
from sqlalchemy.dialects import postgresql
from sqlalchemy.sql import func
from sqlmodel import DateTime, Field, SQLModel


def _now() -> datetime:
    return datetime.now(UTC)


_JSON = JSON().with_variant(postgresql.JSONB(), "postgresql")
# None is SQL NULL, not JSON null.
_JSON_OR_NULL = JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True), "postgresql")


class SnapshotTicketPrice(SQLModel, table=True):
    """One ticket's price from one price check. Kept forever.

    ``basis`` is "picked" (every leg picked) or "cheapest"; ``picks_key`` the
    ticket's leg picks joined in leg order ("" when none). ``status`` is "ok",
    "pick_not_found", "no_fare", "failed" or "paused"; only "ok" carries a price.
    ``fare`` says who sells the ticket at that price and what it includes. With
    "no_fare" it is the cheapest fare the trip's settings leave out, with its
    price in it.
    """

    __tablename__ = "snapshot_ticket_prices"
    __table_args__ = (Index("ix_snapshot_ticket_prices_ticket_created", "ticket_id", "created_at"),)

    snapshot_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("price_snapshots.id", ondelete="CASCADE"), primary_key=True)
    )
    ticket_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trip_tickets.id", ondelete="CASCADE"), primary_key=True))
    trip_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), nullable=False))
    created_at: datetime = Field(
        default_factory=_now,
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False),
    )
    price: Decimal | None = Field(default=None, sa_column=Column(Numeric(10, 2), nullable=True))
    basis: str = Field(sa_column=Column(String(8), nullable=False))
    picks_key: str = Field(default="", sa_column=Column(String(512), nullable=False, server_default=""))
    cheapest_price: Decimal | None = Field(default=None, sa_column=Column(Numeric(10, 2), nullable=True))
    provider: str | None = Field(default=None, sa_column=Column(String(32), nullable=True))
    status: str = Field(sa_column=Column(String(16), nullable=False))
    fare: dict[str, Any] | None = Field(default=None, sa_column=Column(_JSON_OR_NULL, nullable=True))


class SnapshotLegOffers(SQLModel, table=True):
    """One leg's option board from one price check.

    ``offers`` is a list of options (at most 40). ``partial`` marks a board
    from before SearchApi that lists only the picked flight; it is no longer written. Rows older than 30 days are pruned, except each live leg's newest.
    """

    __tablename__ = "snapshot_leg_offers"
    __table_args__ = (
        Index("ix_snapshot_leg_offers_leg_created", "leg_id", "created_at"),
        Index("ix_snapshot_leg_offers_created", "created_at"),
    )

    snapshot_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("price_snapshots.id", ondelete="CASCADE"), primary_key=True)
    )
    leg_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trip_legs.id", ondelete="CASCADE"), primary_key=True))
    trip_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), nullable=False))
    created_at: datetime = Field(
        default_factory=_now,
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False),
    )
    offers: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(_JSON, nullable=False))
    partial: bool = Field(default=False, sa_column=Column(Boolean, nullable=False, server_default=false()))


class SnapshotTicketFares(SQLModel, table=True):
    """Every fare one price check found for a ticket, by the flights it is for.

    ``fares`` maps a picks key (the ticket's leg pick keys joined by ``|``,
    ``-`` for an open leg, "" for no picks) to the fare, as a string. It is
    what prices an earlier check for flights picked later (see
    ``services/ticket_fares``). Kept as long as its snapshot.
    """

    __tablename__ = "snapshot_ticket_fares"
    __table_args__ = (
        Index("ix_snapshot_ticket_fares_ticket_created", "ticket_id", "created_at"),
        Index("ix_snapshot_ticket_fares_trip_id", "trip_id"),
    )

    snapshot_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("price_snapshots.id", ondelete="CASCADE"), primary_key=True)
    )
    ticket_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trip_tickets.id", ondelete="CASCADE"), primary_key=True))
    trip_id: uuid.UUID = Field(sa_column=Column(ForeignKey("trips.id", ondelete="CASCADE"), nullable=False))
    created_at: datetime = Field(
        default_factory=_now,
        sa_column=Column(DateTime(timezone=True), server_default=func.now(), nullable=False),
    )
    fares: dict[str, str] = Field(default_factory=dict, sa_column=Column(_JSON, nullable=False))
    # When the flights the sweep found fly, by pick key: the boards list only what follows one outbound.
    flights: dict[str, dict[str, Any]] | None = Field(default=None, sa_column=Column(_JSON_OR_NULL, nullable=True))
