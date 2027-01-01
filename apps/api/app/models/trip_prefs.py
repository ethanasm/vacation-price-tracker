import uuid
from datetime import date

from sqlalchemy import JSON, Boolean, Column, Date, ForeignKey, String, false
from sqlmodel import Field, SQLModel

from app.core.constants import CabinClass, RoomSelectionMode, StopsMode
from app.models.enum_column import varchar_enum


class TripFlightPrefs(SQLModel, table=True):
    """Flight preferences for a trip."""

    __tablename__ = "trip_flight_prefs"

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(
        sa_column=Column(
            ForeignKey("trips.id", ondelete="CASCADE"),
            unique=True,
            nullable=False,
        )
    )
    # Store as JSON for SQLite/PostgreSQL compatibility (arrays stored as JSON)
    airlines: list[str] = Field(
        default_factory=list,
        sa_column=Column(JSON, nullable=False, server_default="[]"),
    )
    # VARCHAR-backed (see enum_column.py) — a bare enum annotation would emit
    # native Postgres ENUMs that the migrations never create.
    stops_mode: StopsMode = Field(
        default=StopsMode.ANY,
        sa_column=varchar_enum(StopsMode, server_default="any"),
    )
    max_stops: int | None = Field(default=None, ge=0, le=3)
    cabin: CabinClass = Field(
        default=CabinClass.ECONOMY,
        sa_column=varchar_enum(CabinClass, server_default="economy"),
    )
    # Which fares may price the trip (``services/fare_rules``). Off: the cheapest
    # fare an airline sells with a seat included.
    include_basic_fares: bool = Field(
        default=False, sa_column=Column(Boolean, nullable=False, server_default=false())
    )
    include_agency_fares: bool = Field(
        default=False, sa_column=Column(Boolean, nullable=False, server_default=false())
    )


class TripHotelPrefs(SQLModel, table=True):
    """Hotel preferences for a trip."""

    __tablename__ = "trip_hotel_prefs"

    id: uuid.UUID = Field(default_factory=uuid.uuid4, primary_key=True)
    trip_id: uuid.UUID = Field(
        sa_column=Column(
            ForeignKey("trips.id", ondelete="CASCADE"),
            unique=True,
            nullable=False,
        )
    )
    rooms: int = Field(default=1, ge=1, le=9, nullable=False)
    adults_per_room: int = Field(default=2, ge=1, le=4, nullable=False)
    city: str | None = Field(default=None, max_length=200, nullable=True)
    # VARCHAR-backed for the same reason as the flight prefs above.
    room_selection_mode: RoomSelectionMode = Field(
        default=RoomSelectionMode.CHEAPEST,
        sa_column=varchar_enum(RoomSelectionMode, server_default="cheapest"),
    )
    min_star_rating: int | None = Field(default=None, ge=1, le=5, nullable=True)
    # Store as JSON for SQLite/PostgreSQL compatibility (arrays stored as JSON)
    preferred_room_types: list[str] = Field(
        default_factory=list,
        sa_column=Column(JSON, nullable=False, server_default="[]"),
    )
    preferred_views: list[str] = Field(
        default_factory=list,
        sa_column=Column(JSON, nullable=False, server_default="[]"),
    )
    # The stay's own dates (multi-city trips). Null means the trip's first and
    # last dates, which is the behavior for round trips.
    check_in: date | None = Field(default=None, sa_column=Column(Date, nullable=True))
    check_out: date | None = Field(default=None, sa_column=Column(Date, nullable=True))
    # The hotel the user picked, by its stable key (``services/hotel_identity.py``), and its name for when
    # a check no longer lists it. Null tracks the cheapest hotel.
    picked_hotel_key: str | None = Field(default=None, sa_column=Column(String(300), nullable=True))
    picked_hotel_name: str | None = Field(default=None, sa_column=Column(String(300), nullable=True))
