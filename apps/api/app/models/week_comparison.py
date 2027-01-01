import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Column, ForeignKey, Index, String, text
from sqlmodel import DateTime, Field, SQLModel


class WeekComparison(SQLModel, table=True):
    """One search for the cheapest dates of a round trip, and what it found (``services.comparisons``).

    ``search`` and ``result`` are emptied after a day. The row stays until the
    plan's period is surely over, because ``counted`` is what the owner used of it.
    """

    __tablename__ = "week_comparisons"
    __table_args__ = (
        Index("ix_week_comparisons_user_created", "user_id", "created_at"),
        # Two requests at the same time cannot both start one.
        Index(
            "uq_week_comparisons_running",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'running'"),
            sqlite_where=text("status = 'running'"),
        ),
    )

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    user_id: uuid.UUID = Field(sa_column=Column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False))
    #: Equal for two requests with the same answer.
    search_key: str = Field(sa_column=Column(String(64), nullable=False))
    #: ``running`` or ``done``. A plain VARCHAR.
    status: str = Field(default="running", sa_column=Column(String(8), nullable=False))
    search: dict[str, Any] | None = Field(default=None, sa_column=Column(JSON(none_as_null=True), nullable=True))
    result: dict[str, Any] | None = Field(default=None, sa_column=Column(JSON(none_as_null=True), nullable=True))
    #: The trips made from it, by departure day, so that each week is saved once.
    trips: dict[str, str] = Field(default_factory=dict, sa_column=Column(JSON, nullable=False, server_default="{}"))
    #: It found a week that can be tracked, so it counts against the plan.
    counted: bool = Field(default=False, nullable=False)
    created_at: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False))
    finished_at: datetime | None = Field(default=None, sa_column=Column(DateTime(timezone=True), nullable=True))
