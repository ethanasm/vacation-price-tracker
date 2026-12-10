"""Drop the unused SMS notification options.

No SMS provider was ever wired up: the worker sends the email digest and Expo
push, nothing else. ``notification_rules.sms_enabled`` was stored and echoed
back to clients but never read, and the ``sms_notifications`` feature flag
gated nothing. Both only suggested a channel that does not exist.

1. ``trip_form_view`` (from ``002_trip_form_view``) selects ``sms_enabled``,
   and Postgres refuses to drop a column a view depends on. When the view
   exists it is dropped and recreated without that column. Prod was born from
   ``create_all`` and has no view, so the check keeps this a no-op there.
2. Drop ``notification_rules.sms_enabled``.
3. Delete the ``sms_notifications`` flag row. It is no longer in the code
   registry, so ``ensure_feature_flags`` will not reseed it.

Deploy window (accepted): deploy.yml starts the new images before it runs
migrations. On prod, ``sms_enabled`` is NOT NULL with no server default
(create_all only knew the Python-side default), so until this revision runs,
inserting a notification rule fails: ``POST /v1/trips`` answers 409, and
the PATCH upsert and the ``create_trip`` / ``set_notification`` tools error.
Reads are unaffected. The window lasts from ``prod:up`` until
``prod:db:migrate`` finishes. Avoiding it would need two deploys (set a
server default first, drop the column later), which a single-user app does
not justify.

Rollback: reverting the image alone does not recover. The previous model
selects ``sms_enabled``, so trip reads and the worker's notification check
fail until the column is back. Run
``alembic downgrade 013_enum_cols_to_varchar`` before rolling the image back.

Revision ID: 014_drop_sms_options
Revises: 013_enum_cols_to_varchar
Create Date: 2026-12-09 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "014_drop_sms_options"
down_revision: str | None = "013_enum_cols_to_varchar"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_VIEW_COLUMNS = """
        trips.name AS name,
        trips.origin_airport AS origin_airport,
        trips.destination_code AS destination_code,
        trips.is_round_trip AS is_round_trip,
        trips.depart_date AS depart_date,
        trips.return_date AS return_date,
        trips.adults AS adults,
        trip_flight_prefs.cabin AS flight_cabin,
        trip_flight_prefs.stops_mode AS flight_stops_mode,
        trip_flight_prefs.airlines AS flight_airlines,
        trip_hotel_prefs.rooms AS hotel_rooms,
        trip_hotel_prefs.adults_per_room AS hotel_adults_per_room,
        trip_hotel_prefs.room_selection_mode AS hotel_room_selection_mode,
        trip_hotel_prefs.preferred_room_types AS hotel_room_types,
        trip_hotel_prefs.preferred_views AS hotel_views,
        notification_rules.threshold_type AS notification_threshold_type,
        notification_rules.threshold_value AS notification_threshold_value,
        notification_rules.email_enabled AS notification_email_enabled"""

_VIEW_FROM = """
    FROM trips
    LEFT JOIN trip_flight_prefs ON trip_flight_prefs.trip_id = trips.id
    LEFT JOIN trip_hotel_prefs ON trip_hotel_prefs.trip_id = trips.id
    LEFT JOIN notification_rules ON notification_rules.trip_id = trips.id
"""

_VIEW_WITHOUT_SMS = f"CREATE VIEW trip_form_view AS SELECT{_VIEW_COLUMNS}{_VIEW_FROM}"
_VIEW_WITH_SMS = (
    f"CREATE VIEW trip_form_view AS SELECT{_VIEW_COLUMNS},\n"
    f"        notification_rules.sms_enabled AS notification_sms_enabled{_VIEW_FROM}"
)


def _has_view() -> bool:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return False
    return bool(
        bind.execute(
            sa.text(
                "SELECT count(*) FROM information_schema.views"
                " WHERE table_schema = 'public' AND table_name = 'trip_form_view'"
            )
        ).scalar()
    )


def upgrade() -> None:
    had_view = _has_view()
    if had_view:
        op.execute("DROP VIEW trip_form_view")
    op.drop_column("notification_rules", "sms_enabled")
    if had_view:
        op.execute(_VIEW_WITHOUT_SMS)
    op.execute("DELETE FROM feature_flags WHERE name = 'sms_notifications'")


def downgrade() -> None:
    """Restore the column (every row false, as before) and the view's column.

    The flag row is not restored: the previous code's ``ensure_feature_flags``
    reseeds it, disabled, at API startup.
    """
    had_view = _has_view()
    if had_view:
        op.execute("DROP VIEW trip_form_view")
    op.add_column(
        "notification_rules",
        sa.Column("sms_enabled", sa.Boolean(), nullable=False, server_default="false"),
    )
    if had_view:
        op.execute(_VIEW_WITH_SMS)
