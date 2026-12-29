import uuid
from datetime import date

from sqlalchemy import Column, Date, ForeignKey
from sqlmodel import Field, SQLModel


class UserActivityDay(SQLModel, table=True):
    """A UTC day on which a user used the app. Written by ``app.metrics.activity``."""

    __tablename__ = "user_activity_days"

    user_id: uuid.UUID = Field(sa_column=Column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True))
    day: date = Field(sa_column=Column(Date, primary_key=True, index=True))
