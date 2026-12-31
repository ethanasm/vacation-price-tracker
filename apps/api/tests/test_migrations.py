"""Static checks over the Alembic migration scripts.

These guard invariants that only surface when ``alembic upgrade head`` runs
against a real Postgres — which no unit test does (the suite runs on SQLite
built from models). The one that motivated this file: alembic stores the
current revision in ``alembic_version.version_num VARCHAR(32)``, so a revision
id longer than 32 characters makes every upgrade fail *while recording the
version row* and roll the migration back. That broke prod deploys and starved
the mobile-e2e stack of schema (see 012_purge_failed_snapshots). CI also runs
the chain against a real Postgres (server.yml "Migrations against Postgres"),
which catches what static checks can't; these tests fail faster and locally.
"""

import ast
from pathlib import Path

VERSIONS_DIR = Path(__file__).resolve().parents[1] / "migrations" / "versions"

# alembic's default version table column: VARCHAR(32)
ALEMBIC_VERSION_NUM_MAX_LEN = 32


def _extract_str_assignment(tree: ast.Module, name: str) -> tuple[bool, str | None]:
    """Return (found, value) for a module-level ``name = <str|None>`` assignment.

    Handles both plain and annotated assignments so the check is robust to the
    template's quoting/annotation style (``script.py.mako`` emits un-annotated
    ``repr()`` values; the checked-in files use annotated double-quoted ones).
    """
    for node in tree.body:
        targets: list[ast.expr]
        if isinstance(node, ast.Assign):
            targets = node.targets
            value = node.value
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            targets = [node.target]
            value = node.value
        else:
            continue
        for target in targets:
            if isinstance(target, ast.Name) and target.id == name:
                if isinstance(value, ast.Constant) and (value.value is None or isinstance(value.value, str)):
                    return True, value.value
                raise AssertionError(f"{name} is not a plain string/None constant: {ast.dump(value)}")
    return False, None


def _load_revisions() -> list[tuple[str, str, str | None]]:
    """Return (filename, revision, down_revision) for every migration script."""
    scripts = sorted(VERSIONS_DIR.rglob("*.py"))
    assert scripts, "no migration scripts found"
    entries: list[tuple[str, str, str | None]] = []
    for script in scripts:
        tree = ast.parse(script.read_text(), filename=str(script))
        rev_found, rev = _extract_str_assignment(tree, "revision")
        assert rev_found, f"{script.name}: no revision declaration found"
        assert isinstance(rev, str), f"{script.name}: revision must be a string, got {rev!r}"
        down_found, down = _extract_str_assignment(tree, "down_revision")
        assert down_found, f"{script.name}: no down_revision declaration found"
        entries.append((script.name, rev, down))
    return entries


def test_no_native_enum_model_columns() -> None:
    """Every enum-typed model column must render as VARCHAR, never a native ENUM.

    The migrations declare these columns as ``sa.String(20)``; a bare enum
    annotation makes SQLModel emit a native Postgres ENUM type instead, so the
    models and migrations describe two different schemas. On a migration-built
    database every query against such a column fails with
    ``type "tripstatus" does not exist`` (found when the e2e DB was rebuilt
    from the chain); on a create_all-built database the varchar-emitting side
    fails with ``operator does not exist: <type> = character varying``. Use
    ``app.models.enum_column.varchar_enum`` for enum fields — it also stores
    the StrEnum *values* (checked here too: without ``values_callable``,
    SQLAlchemy stores the member *names*, e.g. ``ACTIVE`` instead of
    ``active``).
    """
    import app.models  # noqa: F401 — registers every table on the metadata
    import sqlalchemy as sa
    from sqlmodel import SQLModel

    native = []
    wrong_values = []
    for table in SQLModel.metadata.tables.values():
        for col in table.columns:
            if not isinstance(col.type, sa.Enum):
                continue
            qualified = f"{table.name}.{col.name}"
            if col.type.native_enum:
                native.append(qualified)
            if col.type.enum_class is None:
                # sa.Enum("a", "b") — raw strings, no enum class, so there is
                # no values contract to check against. Require the real class.
                wrong_values.append((qualified, "raw-string sa.Enum", "use varchar_enum"))
                continue
            expected = sorted(m.value for m in col.type.enum_class)
            if sorted(col.type.enums) != expected:
                wrong_values.append((qualified, sorted(col.type.enums), expected))
    assert not native, (
        f"model columns emit native Postgres ENUM types (migrations declare "
        f"VARCHAR): {native} — use varchar_enum() from app.models.enum_column"
    )
    assert not wrong_values, (
        f"enum columns store member names instead of StrEnum values "
        f"(missing values_callable): {wrong_values}"
    )


def test_revision_ids_fit_alembic_version_column() -> None:
    over_limit = {rev: len(rev) for _, rev, _ in _load_revisions() if len(rev) > ALEMBIC_VERSION_NUM_MAX_LEN}
    assert not over_limit, (
        f"revision ids exceed alembic_version.version_num VARCHAR"
        f"({ALEMBIC_VERSION_NUM_MAX_LEN}): {over_limit} — "
        "alembic upgrade head will fail writing the version row"
    )


def test_revision_chain_is_linear_and_complete() -> None:
    entries = _load_revisions()

    revisions = [rev for _, rev, _ in entries]
    assert len(set(revisions)) == len(revisions), f"duplicate revision ids across scripts: {sorted(revisions)}"
    by_rev = {rev: down for _, rev, down in entries}

    # Every down_revision must point at a known revision.
    unknown = [(name, down) for name, _, down in entries if down is not None and down not in by_rev]
    assert not unknown, f"down_revision references unknown revisions: {unknown}"

    # Exactly one root, and no two scripts sharing a parent (no branches).
    roots = [rev for rev, down in by_rev.items() if down is None]
    assert len(roots) == 1, f"expected one root migration, found: {roots}"
    children: dict[str, list[str]] = {}
    for rev, down in by_rev.items():
        if down is not None:
            children.setdefault(down, []).append(rev)
    branched = {parent: kids for parent, kids in children.items() if len(kids) > 1}
    assert not branched, f"multiple migrations share a down_revision: {branched}"

    # Walk root → head; every revision must be reachable (no cycles or islands
    # — {A: None, B: C, C: B} passes the checks above but is not a chain).
    walked = 1
    current = roots[0]
    while current in children:
        current = children[current][0]
        walked += 1
    assert walked == len(by_rev), (
        f"revision chain from root {roots[0]!r} covers {walked} of "
        f"{len(by_rev)} scripts — disconnected or cyclic revisions exist"
    )


def test_snapshot_route_insights_migration_adds_and_drops_column() -> None:
    """Run 015's upgrade/downgrade against a throwaway SQLite table."""
    import importlib.util

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = VERSIONS_DIR / "20261209_000100_snapshot_route_insights.py"
    spec = importlib.util.spec_from_file_location("snapshot_route_insights", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "015_snapshot_route_insights"
    assert module.down_revision == "014_drop_sms_options"

    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE price_snapshots (id INTEGER PRIMARY KEY)"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
            columns = {c["name"]: c for c in sa.inspect(conn).get_columns("price_snapshots")}
            assert "route_insights" in columns
            assert columns["route_insights"]["nullable"] is True
            module.downgrade()
            assert "route_insights" not in {c["name"] for c in sa.inspect(conn).get_columns("price_snapshots")}


def test_trip_excluded_offers_migration_creates_and_drops_table() -> None:
    """Run 016's upgrade/downgrade against a throwaway SQLite database."""
    import importlib.util

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = VERSIONS_DIR / "20261210_000000_trip_excluded_offers.py"
    spec = importlib.util.spec_from_file_location("trip_excluded_offers", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "016_trip_excluded_offers"
    assert module.down_revision == "015_snapshot_route_insights"

    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE trips (id CHAR(32) PRIMARY KEY)"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
            inspector = sa.inspect(conn)
            columns = {c["name"]: c for c in inspector.get_columns("trip_excluded_offers")}
            assert set(columns) == {"id", "trip_id", "kind", "offer_key", "label", "created_at"}
            assert all(c["nullable"] is False for c in columns.values())
            uniques = inspector.get_unique_constraints("trip_excluded_offers")
            assert [(u["name"], u["column_names"]) for u in uniques] == [
                ("uq_trip_excluded_offers_trip_kind_key", ["trip_id", "kind", "offer_key"])
            ]
            fks = inspector.get_foreign_keys("trip_excluded_offers")
            assert [(f["referred_table"], f["constrained_columns"], f["options"].get("ondelete")) for f in fks] == [
                ("trips", ["trip_id"], "CASCADE")
            ]
            module.downgrade()
            assert "trip_excluded_offers" not in sa.inspect(conn).get_table_names()


def test_trip_purchases_migration_creates_and_drops_table_and_column() -> None:
    """Run 017's upgrade/downgrade against a throwaway SQLite database."""
    import importlib.util

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = VERSIONS_DIR / "20261210_010000_trip_purchases.py"
    spec = importlib.util.spec_from_file_location("trip_purchases", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "017_trip_purchases"
    assert len(module.revision) <= ALEMBIC_VERSION_NUM_MAX_LEN
    assert module.down_revision == "016_trip_excluded_offers"

    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE trips (id CHAR(32) PRIMARY KEY)"))
        conn.execute(sa.text("CREATE TABLE notification_outbox (id CHAR(32) PRIMARY KEY)"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
            inspector = sa.inspect(conn)
            columns = {c["name"]: c for c in inspector.get_columns("trip_purchases")}
            assert set(columns) == {
                "id",
                "trip_id",
                "kind",
                "price",
                "purchased_on",
                "label",
                "offer_key",
                "created_at",
            }
            assert {name for name, c in columns.items() if c["nullable"]} == {"offer_key"}
            uniques = inspector.get_unique_constraints("trip_purchases")
            assert [(u["name"], u["column_names"]) for u in uniques] == [
                ("uq_trip_purchases_trip_kind", ["trip_id", "kind"])
            ]
            fks = inspector.get_foreign_keys("trip_purchases")
            assert [(f["referred_table"], f["constrained_columns"], f["options"].get("ondelete")) for f in fks] == [
                ("trips", ["trip_id"], "CASCADE")
            ]
            outbox = {c["name"]: c for c in inspector.get_columns("notification_outbox")}
            assert outbox["threshold_note"]["nullable"] is True
            module.downgrade()
            assert "trip_purchases" not in sa.inspect(conn).get_table_names()
            assert "threshold_note" not in {c["name"] for c in sa.inspect(conn).get_columns("notification_outbox")}


def test_trip_legs_migration_creates_and_drops_tables_and_column() -> None:
    """Run 018's upgrade/downgrade against a throwaway SQLite database."""
    import importlib.util

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = VERSIONS_DIR / "20261212_000000_trip_legs_tickets.py"
    spec = importlib.util.spec_from_file_location("trip_legs_tickets", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "018_trip_legs_tickets"
    assert len(module.revision) <= ALEMBIC_VERSION_NUM_MAX_LEN
    assert module.down_revision == "017_trip_purchases"

    new_tables = {"trip_tickets", "trip_legs", "snapshot_ticket_prices", "snapshot_leg_offers"}
    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE trips (id CHAR(32) PRIMARY KEY)"))
        conn.execute(sa.text("CREATE TABLE price_snapshots (id CHAR(32) PRIMARY KEY)"))
        conn.execute(sa.text("CREATE TABLE trip_hotel_prefs (id CHAR(32) PRIMARY KEY)"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
            inspector = sa.inspect(conn)
            assert new_tables <= set(inspector.get_table_names())
            assert "flight_basis_key" in {c["name"] for c in inspector.get_columns("price_snapshots")}
            hotel_columns = {c["name"] for c in inspector.get_columns("trip_hotel_prefs")}
            assert {"check_in", "check_out"} <= hotel_columns
            leg_columns = {c["name"] for c in inspector.get_columns("trip_legs")}
            assert {"ticket_id", "position", "picked_key", "picked_label", "picked_at", "retired_at"} <= leg_columns
            assert "partial" in {c["name"] for c in inspector.get_columns("snapshot_leg_offers")}
            assert "uq_trip_legs_live_position" in {i["name"] for i in inspector.get_indexes("trip_legs")}
            price_pk = inspector.get_pk_constraint("snapshot_ticket_prices")["constrained_columns"]
            assert price_pk == ["snapshot_id", "ticket_id"]
            module.downgrade()
            inspector = sa.inspect(conn)
            assert not new_tables & set(inspector.get_table_names())
            assert "flight_basis_key" not in {c["name"] for c in inspector.get_columns("price_snapshots")}
            assert "check_in" not in {c["name"] for c in inspector.get_columns("trip_hotel_prefs")}


def test_user_approved_migration_adds_and_drops_column() -> None:
    """Run 019's upgrade/downgrade against a throwaway SQLite table."""
    import importlib.util

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = VERSIONS_DIR / "20261213_000000_user_approved.py"
    spec = importlib.util.spec_from_file_location("user_approved", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "019_user_approved"
    assert module.down_revision == "018_trip_legs_tickets"

    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)"))
        conn.execute(sa.text("INSERT INTO users (id, email) VALUES (1, 'existing@example.com')"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
            columns = {c["name"]: c for c in sa.inspect(conn).get_columns("users")}
            assert columns["approved"]["nullable"] is False
            # Existing accounts, and rows inserted without the column, are approved.
            conn.execute(sa.text("INSERT INTO users (id, email) VALUES (2, 'new@example.com')"))
            assert [row[0] for row in conn.execute(sa.text("SELECT approved FROM users ORDER BY id"))] == [1, 1]
            module.downgrade()
            assert "approved" not in {c["name"] for c in sa.inspect(conn).get_columns("users")}


def test_ai_sharing_migration_leaves_existing_accounts_unasked(monkeypatch) -> None:
    import importlib.util

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    spec = importlib.util.spec_from_file_location("ai_sharing", VERSIONS_DIR / "20261230_050000_ai_sharing.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    # SQLite has no lock_timeout.
    monkeypatch.setattr(module.op, "execute", lambda _sql: None)
    with sa.create_engine("sqlite://").begin() as conn:
        conn.execute(sa.text("CREATE TABLE users (id INTEGER PRIMARY KEY)"))
        conn.execute(sa.text("INSERT INTO users (id) VALUES (1)"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
            row = conn.execute(sa.text("SELECT ai_sharing_allowed, ai_sharing_decided_at FROM users")).one()
            assert tuple(row) == (None, None)
            module.downgrade()
            assert [c["name"] for c in sa.inspect(conn).get_columns("users")] == ["id"]


def test_snapshot_ticket_fares_migration_creates_and_drops_table() -> None:
    """Run 020's upgrade/downgrade against a throwaway SQLite database."""
    import importlib.util

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = VERSIONS_DIR / "20261229_000000_snapshot_ticket_fares.py"
    spec = importlib.util.spec_from_file_location("snapshot_ticket_fares", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "020_snapshot_ticket_fares"
    assert module.down_revision == "019_user_approved"

    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        for parent in ("trips", "price_snapshots", "trip_tickets"):
            conn.execute(sa.text(f"CREATE TABLE {parent} (id CHAR(32) PRIMARY KEY)"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
            inspector = sa.inspect(conn)
            pk = inspector.get_pk_constraint("snapshot_ticket_fares")["constrained_columns"]
            assert pk == ["snapshot_id", "ticket_id"]
            fares = {c["name"]: c for c in inspector.get_columns("snapshot_ticket_fares")}["fares"]
            assert fares["nullable"] is False
            indexes = {i["name"] for i in inspector.get_indexes("snapshot_ticket_fares")}
            assert {"ix_snapshot_ticket_fares_ticket_created", "ix_snapshot_ticket_fares_trip_id"} <= indexes
            foreign = {
                (fk["constrained_columns"][0], fk["referred_table"], fk["options"].get("ondelete"))
                for fk in inspector.get_foreign_keys("snapshot_ticket_fares")
            }
            assert foreign == {
                ("snapshot_id", "price_snapshots", "CASCADE"),
                ("ticket_id", "trip_tickets", "CASCADE"),
                ("trip_id", "trips", "CASCADE"),
            }
            module.downgrade()
            assert "snapshot_ticket_fares" not in sa.inspect(conn).get_table_names()


def test_fare_rules_migration_adds_and_drops_columns() -> None:
    """Run 022's upgrade/downgrade against a throwaway SQLite database that already has rows."""
    import importlib.util

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = VERSIONS_DIR / "20261229_020000_fare_rules.py"
    spec = importlib.util.spec_from_file_location("fare_rules", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "022_fare_rules"
    assert module.down_revision == "021_metrics"

    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE trip_flight_prefs (id INTEGER PRIMARY KEY)"))
        conn.execute(sa.text("CREATE TABLE snapshot_ticket_prices (id INTEGER PRIMARY KEY)"))
        conn.execute(sa.text("INSERT INTO trip_flight_prefs (id) VALUES (1)"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
            # Existing trips, and rows the running code inserts without the columns, leave both kinds of fare out.
            conn.execute(sa.text("INSERT INTO trip_flight_prefs (id) VALUES (2)"))
            rows = conn.execute(sa.text("SELECT include_basic_fares, include_agency_fares FROM trip_flight_prefs"))
            assert [tuple(row) for row in rows] == [(0, 0), (0, 0)]
            fare = {c["name"]: c for c in sa.inspect(conn).get_columns("snapshot_ticket_prices")}["fare"]
            assert fare["nullable"] is True
            module.downgrade()
            assert [c["name"] for c in sa.inspect(conn).get_columns("trip_flight_prefs")] == ["id"]
            assert [c["name"] for c in sa.inspect(conn).get_columns("snapshot_ticket_prices")] == ["id"]


def test_picked_hotel_migration_adds_and_drops_columns() -> None:
    """Run 023's upgrade/downgrade against a throwaway SQLite database that already has a row."""
    import importlib.util

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = VERSIONS_DIR / "20261229_030000_picked_hotel.py"
    spec = importlib.util.spec_from_file_location("picked_hotel", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "023_picked_hotel"
    assert module.down_revision == "022_fare_rules"

    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE trip_hotel_prefs (id INTEGER PRIMARY KEY)"))
        conn.execute(sa.text("INSERT INTO trip_hotel_prefs (id) VALUES (1)"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
            # Existing trips have no pick.
            row = conn.execute(sa.text("SELECT picked_hotel_key, picked_hotel_name FROM trip_hotel_prefs")).one()
            assert tuple(row) == (None, None)
            module.downgrade()
            assert [c["name"] for c in sa.inspect(conn).get_columns("trip_hotel_prefs")] == ["id"]


def test_plans_migration_sql() -> None:
    """The Postgres SQL of 024: SQLite cannot drop ``google_sub``'s NOT NULL. CI also upgrades a real
    Postgres, without rows; rows and the downgrade were tried by hand (PR 511)."""
    import importlib.util
    import io

    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = VERSIONS_DIR / "20261230_010000_plans.py"
    spec = importlib.util.spec_from_file_location("plans_migration", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert (module.revision, module.down_revision) == ("024_plans", "023_picked_hotel")

    def sql(step) -> str:
        out = io.StringIO()
        context = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True, "output_buffer": out})
        with Operations.context(context):
            step()
        return out.getvalue()

    up, down = sql(module.upgrade), sql(module.downgrade)
    assert "ADD COLUMN free_access BOOLEAN DEFAULT true NOT NULL" in up
    assert "ALTER COLUMN google_sub DROP NOT NULL" in up
    assert "CHECK (google_sub IS NOT NULL OR apple_sub IS NOT NULL)" in up
    assert "REFERENCES users (id) ON DELETE CASCADE" in up
    assert "PRIMARY KEY (user_id, store, sandbox)" in up
    assert "is_trial BOOLEAN NOT NULL" in up
    assert "CREATE UNIQUE INDEX ix_users_stripe_customer_id" in up
    assert up.index("lock_timeout") < up.index("ALTER TABLE")
    assert "ALTER COLUMN google_sub SET NOT NULL" in down and "DELETE" not in down
