"""Loading the home page's insight cards: the per-snapshot price memo and the per-trip card cache."""

import logging
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from app.core.cache_keys import CacheKeys
from app.core.constants import TripStatus
from app.models.price_snapshot import PriceSnapshot
from app.models.trip import Trip
from app.models.trip_excluded_offer import TripExcludedOffer
from app.models.trip_prefs import TripHotelPrefs
from app.models.trip_purchase import TripPurchase
from app.models.user import User
from app.services import insights_loader
from app.services.excluded_offers import load_exclusions
from app.services.insights import CARD_TTL, MEMO_TTL, NO_RETURN, Signature
from app.services.insights_loader import build_insights, removed_digest, side_points
from app.services.insights_summary import fallback_summary, summary_facts
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import delete, event

from tests.test_snapshot_prices import _kiwi_flight, _stay_hotel

NOW = datetime(2027, 1, 5, 12, 0, tzinfo=UTC)
DEPART = date(2027, 3, 1)
RETURN = date(2027, 3, 8)
D = Decimal
RITZ = "h1:ritz"
ROUTE_LOW = {"price_level": "low", "typical_low": 320, "typical_high": 450}
ROUTE_HIGH = {"price_level": "high", "typical_low": 320, "typical_high": 450}


# --- Fakes and fixtures ------------------------------------------------------


class FakeRedis:
    """The few Redis commands the loader uses, in memory, with decoded strings."""

    def __init__(self) -> None:
        self.values: dict[str, str] = {}
        self.hashes: dict[str, dict[str, str]] = {}
        self.ttls: dict[str, int] = {}
        self.calls: list[tuple[str, str]] = []

    async def hmget(self, key, *fields):
        self.calls.append(("hmget", key))
        stored = self.hashes.get(key, {})
        return [stored.get(field) for field in fields]

    async def hset(self, key, mapping):
        self.calls.append(("hset", key))
        self.hashes.setdefault(key, {}).update(mapping)
        return len(mapping)

    async def expire(self, key, seconds):
        self.calls.append(("expire", key))
        self.ttls[key] = seconds
        return True

    async def mget(self, keys):
        self.calls.append(("mget", ",".join(keys)))
        return [self.values.get(key) for key in keys]

    async def set(self, key, value, ex=None):
        self.calls.append(("set", key))
        self.values[key] = value
        self.ttls[key] = ex
        return True

    def card_sets(self) -> list[str]:
        return [key for verb, key in self.calls if verb == "set" and key.startswith("insights:card:")]


class DownRedis:
    """Every command fails as if Redis were unreachable."""

    def __init__(self) -> None:
        self.calls = 0

    def __getattr__(self, name):
        async def fail(*args, **kwargs):
            self.calls += 1
            raise RedisConnectionError("connection refused")

        return fail


@pytest.fixture
def redis(monkeypatch) -> FakeRedis:
    fake = FakeRedis()
    monkeypatch.setattr(insights_loader, "redis_client", fake)
    return fake


@pytest.fixture
def statements(test_engine):
    """Every SQL statement run on the test engine, with its parameters."""
    seen: list[tuple[str, tuple]] = []

    def capture(conn, cursor, statement, parameters, context, executemany):
        seen.append((statement, parameters))

    event.listen(test_engine.sync_engine, "before_cursor_execute", capture)
    yield seen
    event.remove(test_engine.sync_engine, "before_cursor_execute", capture)


@pytest.fixture
def parses(monkeypatch) -> list[dict]:
    """Every ``raw_data`` the loader parses."""
    seen: list[dict] = []
    real = insights_loader.parse_snapshot_offers

    def spy(raw_data):
        seen.append(raw_data)
        return real(raw_data)

    monkeypatch.setattr(insights_loader, "parse_snapshot_offers", spy)
    return seen


def raw_loads(statements) -> list[tuple]:
    """Parameters of each SELECT that reads ``raw_data``."""
    return [params for sql, params in statements if sql.lstrip().upper().startswith("SELECT") and "raw_data" in sql]


def history_queries(statements) -> list[str]:
    return [sql for sql, _ in statements if "row_number" in sql.lower()]


# --- Rows --------------------------------------------------------------------


async def make_user(session, email="me@example.com", **fields) -> User:
    user = User(google_sub=str(uuid.uuid4()), email=email, created_at=NOW, updated_at=NOW, **fields)
    session.add(user)
    await session.commit()
    return user


async def make_trip(
    session,
    user: User,
    name="Maui",
    *,
    depart=DEPART,
    ret: date | None = RETURN,
    status=TripStatus.ACTIVE,
    track_flights=True,
    track_hotels=True,
) -> Trip:
    trip = Trip(
        user_id=user.id,
        name=name,
        origin_airport="SFO",
        destination_code="HNL",
        is_round_trip=ret is not None,
        depart_date=depart,
        return_date=ret,
        track_flights=track_flights,
        track_hotels=track_hotels,
        status=status,
        created_at=NOW - timedelta(days=30),
        updated_at=NOW - timedelta(days=30),
    )
    session.add(trip)
    await session.commit()
    return trip


async def snap(
    session,
    trip: Trip,
    at: datetime,
    *,
    flight: int | None = 300,
    hotel: int | None = 200,
    out_date: date | None = None,
    route: dict | None = None,
) -> PriceSnapshot:
    """A check: flight UA670 at ``flight``; hotels Ritz at ``hotel`` and Kama at ``hotel + 50``.

    On a round trip the flight has a return leg on the trip's return date.
    """
    flights = [] if flight is None else [_round_trip(flight, out_date or trip.depart_date, trip.return_date)]
    hotels = [] if hotel is None else [_stay_hotel("Ritz", hotel), _stay_hotel("Kama", hotel + 50)]
    prices = [p for p in (flight, hotel) if p is not None]
    snapshot = PriceSnapshot(
        trip_id=trip.id,
        flight_price=None if flight is None else _cents(flight),
        hotel_price=None if hotel is None else _cents(hotel),
        total_price=_cents(sum(prices)) if prices else None,
        raw_data={"flights": {"data": flights}, "hotels": {"data": hotels}},
        route_insights=route,
        created_at=at,
    )
    session.add(snapshot)
    await session.commit()
    return snapshot


def _round_trip(price: int, out_date: date, return_date: date | None) -> dict:
    offer = _kiwi_flight(price, "UA670", out_date.isoformat())
    if return_date is not None:
        departure = f"{return_date.isoformat()}T09:00:00"
        offer["inbound"] = {
            "from": "HNL",
            "to": "SFO",
            "departureTime": departure,
            "segments": [{"carrier": "UA", "flightNumber": "UA671", "departureTime": departure}],
        }
    return offer


def _cents(value: int) -> Decimal:
    """A price as the database returns a ``Numeric(10, 2)``."""
    return D(value).quantize(D("0.01"))


async def daily(session, trip: Trip, flights: list[int | None], hotels: list[int | None] | None = None, **kwargs):
    """One check a day, oldest first, the last one at ``NOW - 1h``."""
    hotels = hotels if hotels is not None else [200] * len(flights)
    n = len(flights)
    for i, (flight, hotel) in enumerate(zip(flights, hotels, strict=True)):
        await snap(session, trip, NOW - timedelta(days=n - 1 - i, hours=1), flight=flight, hotel=hotel, **kwargs)


async def buy(session, trip: Trip, kind: str, price="512.00") -> TripPurchase:
    row = TripPurchase(
        trip_id=trip.id, kind=kind, price=D(price), purchased_on=NOW.date(), label="secret label", created_at=NOW
    )
    session.add(row)
    setattr(trip, f"track_{'flights' if kind == 'flight' else 'hotels'}", False)
    await session.commit()
    return row


async def remove(session, trip: Trip, kind: str, offer_key: str) -> TripExcludedOffer:
    row = TripExcludedOffer(trip_id=trip.id, kind=kind, offer_key=offer_key, label=offer_key, created_at=NOW)
    session.add(row)
    await session.commit()
    return row


async def build(session, user: User, now: datetime = NOW):
    return await build_insights(session, user.id, now=now)


def card(response, trip: Trip):
    [found] = [c for c in response.trips if c.trip_id == trip.id]
    return found


# --- removed_digest ----------------------------------------------------------


def test_removed_digest_is_order_free_and_ignores_purchases():
    from app.services.excluded_offers import BoughtSide, Exclusions

    bought = BoughtSide(uuid.uuid4(), "flight", D(1), NOW.date(), "x", None, NOW)
    base = Exclusions(flights=frozenset({"f1:a", "f1:b"}), hotels=frozenset({RITZ}))
    same = Exclusions(flights=frozenset({"f1:b", "f1:a"}), hotels=frozenset({RITZ}), bought=(bought,))
    assert removed_digest(base) == removed_digest(same)
    assert removed_digest(base) != removed_digest(Exclusions(flights=frozenset({"f1:a"}), hotels=frozenset({RITZ})))
    # The same key under the other kind is a different removal.
    assert removed_digest(Exclusions(flights=frozenset({"k"}))) != removed_digest(Exclusions(hotels=frozenset({"k"})))


# --- side_points: the memo ---------------------------------------------------


async def test_cold_load_reads_every_raw_data_once_in_one_query(test_session, redis, statements, parses):
    user = await make_user(test_session)
    maui = await make_trip(test_session, user, "Maui")
    kona = await make_trip(test_session, user, "Kona")
    await daily(test_session, maui, [400, 380, 360])
    await daily(test_session, kona, [500, 520])
    statements.clear()

    points = await side_points(test_session, [maui, kona], {})

    [loads] = raw_loads(statements)
    assert len(loads) == 5
    assert len(parses) == 5
    [history] = history_queries(statements)
    assert "raw_data" not in history
    newest_first = [(price, hotel) for _, price, hotel, _, _ in points[maui.id]]
    assert newest_first == [(D(360), D(200)), (D(380), D(200)), (D(400), D(200))]
    assert points[maui.id][0][3] == Signature(None, None, DEPART, RETURN)
    assert [p[1] for p in points[kona.id]] == [D(520), D(500)]

    key = CacheKeys.insights_memo(str(maui.id), removed_digest(await _excl(test_session, maui)))
    assert len(redis.hashes[key]) == 3
    assert redis.ttls[key] == int(MEMO_TTL.total_seconds())
    # origin, destination, depart, return, check-in, check-out (no hotel search URL here), hotel source, hotel search
    assert all(v.endswith(f"|,,{DEPART.isoformat()},{RETURN.isoformat()},,,,|") for v in redis.hashes[key].values())


async def _excl(session, trip):
    from app.services.excluded_offers import EMPTY_EXCLUSIONS

    return (await load_exclusions(session, [trip.id])).get(trip.id, EMPTY_EXCLUSIONS)


async def test_warm_memo_plus_one_new_snapshot_loads_exactly_one_raw_data(test_session, redis, statements, parses):
    user = await make_user(test_session)
    trip = await make_trip(test_session, user)
    await daily(test_session, trip, [400, 380, 360])
    await side_points(test_session, [trip], {})
    newest = await snap(test_session, trip, NOW, flight=350, route=ROUTE_LOW)
    statements.clear()
    parses.clear()

    points = await side_points(test_session, [trip], {})

    [loads] = raw_loads(statements)
    assert len(loads) == 1
    assert parses == [newest.raw_data]
    assert [p[1] for p in points[trip.id]] == [D(350), D(360), D(380), D(400)]
    assert points[trip.id][0][4] == ROUTE_LOW


async def test_fully_warm_memo_loads_no_raw_data(test_session, redis, statements):
    user = await make_user(test_session)
    trip = await make_trip(test_session, user)
    await daily(test_session, trip, [400, 380])
    first = await side_points(test_session, [trip], {})
    statements.clear()

    again = await side_points(test_session, [trip], {})

    assert raw_loads(statements) == []
    assert again == first


async def test_history_window_is_the_newest_snapshots(test_session, redis, monkeypatch):
    monkeypatch.setattr(insights_loader, "HISTORY_SNAPSHOTS", 2)
    user = await make_user(test_session)
    trip = await make_trip(test_session, user)
    await daily(test_session, trip, [400, 380, 360])

    points = await side_points(test_session, [trip], {})

    assert [p[1] for p in points[trip.id]] == [D(360), D(380)]


async def test_memo_is_without_bought_sides(test_session, redis):
    user = await make_user(test_session)
    trip = await make_trip(test_session, user)
    await daily(test_session, trip, [400])
    await buy(test_session, trip, "flight")
    exclusions = await load_exclusions(test_session, [trip.id])

    points = await side_points(test_session, [trip], exclusions)

    assert points[trip.id][0][1:3] == (D(400), D(200))


async def test_removed_offer_changes_the_memo_key_but_mark_bought_and_undo_do_not(test_session, redis, statements):
    user = await make_user(test_session)
    trip = await make_trip(test_session, user)
    await daily(test_session, trip, [400, 380])
    await side_points(test_session, [trip], await load_exclusions(test_session, [trip.id]))

    purchase = await buy(test_session, trip, "hotel")
    statements.clear()
    await side_points(test_session, [trip], await load_exclusions(test_session, [trip.id]))
    assert raw_loads(statements) == []

    await test_session.execute(delete(TripPurchase).where(TripPurchase.id == purchase.id))
    await test_session.commit()
    statements.clear()
    await side_points(test_session, [trip], await load_exclusions(test_session, [trip.id]))
    assert raw_loads(statements) == []

    await remove(test_session, trip, "hotel", RITZ)
    statements.clear()
    points = await side_points(test_session, [trip], await load_exclusions(test_session, [trip.id]))
    [loads] = raw_loads(statements)
    assert len(loads) == 2
    assert [p[2] for p in points[trip.id]] == [D(250), D(250)]
    assert len([k for k in redis.hashes if k.startswith(f"insights:memo:v2:{trip.id}:")]) == 2


async def test_malformed_memo_value_is_recomputed(test_session, redis, statements):
    user = await make_user(test_session)
    trip = await make_trip(test_session, user)
    snapshot = await snap(test_session, trip, NOW, flight=300)
    await side_points(test_session, [trip], {})
    [key] = redis.hashes
    redis.hashes[key][str(snapshot.id)] = "garbage"
    statements.clear()

    points = await side_points(test_session, [trip], {})

    assert len(raw_loads(statements)) == 1
    assert points[trip.id][0][1] == D(300)
    assert redis.hashes[key][str(snapshot.id)] != "garbage"


async def test_memo_round_trips_unpriced_sides_and_a_full_signature(test_session, redis):
    user = await make_user(test_session)
    trip = await make_trip(test_session, user)
    snapshot = await snap(test_session, trip, NOW, flight=None, hotel=None)
    snapshot.raw_data = {
        "flights": {"data": [], "searchUrl": "https://example.test/flights/sfo/hnl/2027-03-01"},
        "hotels": {"data": [], "searchUrl": "https://example.test/hotels/honolulu/2027-03-01/2027-03-08"},
    }
    await test_session.commit()

    cold = await side_points(test_session, [trip], {})
    warm = await side_points(test_session, [trip], {})

    expected = Signature("SFO", "HNL", DEPART, RETURN, check_in=DEPART, check_out=RETURN)
    assert cold[trip.id][0][1:4] == (None, None, expected)
    assert warm == cold


async def test_memo_round_trips_a_one_way_signature(test_session, redis):
    user = await make_user(test_session)
    trip = await make_trip(test_session, user, ret=None)
    await snap(test_session, trip, NOW)

    cold = await side_points(test_session, [trip], {})
    warm = await side_points(test_session, [trip], {})

    assert cold[trip.id][0][3] == Signature(None, None, DEPART, NO_RETURN)
    assert warm == cold


async def test_one_way_trip_reads_both_sides(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me, ret=None)
    await daily(test_session, trip, [400, 390])

    c = card(await build(test_session, me), trip)

    assert c.flights.current == D(390)
    assert c.hotels.counted_days == 2


async def test_side_points_with_no_trips_runs_no_query(test_session, redis, statements):
    assert await side_points(test_session, [], {}) == {}
    assert statements == []


async def test_side_points_with_redis_down_loads_everything_and_logs_once(test_session, monkeypatch, caplog):
    down = DownRedis()
    monkeypatch.setattr(insights_loader, "redis_client", down)
    user = await make_user(test_session)
    maui = await make_trip(test_session, user, "Maui")
    kona = await make_trip(test_session, user, "Kona")
    await daily(test_session, maui, [400, 380])
    await daily(test_session, kona, [500])
    caplog.clear()

    with caplog.at_level(logging.WARNING):
        points = await side_points(test_session, [maui, kona], {})

    assert [p[1] for p in points[maui.id]] == [D(380), D(400)]
    assert [p[1] for p in points[kona.id]] == [D(500)]
    warnings = [r for r in caplog.records if getattr(r, "event", None) == "insights.cache.unavailable"]
    assert len(warnings) == 1
    assert warnings[0].error == "ConnectionError"
    assert down.calls == 1


# --- build_insights: which trips ---------------------------------------------


async def test_only_the_users_active_upcoming_trips_in_departure_order(test_session, redis, statements):
    me = await make_user(test_session)
    other = await make_user(test_session, "other@example.com")
    later = await make_trip(test_session, me, "Later", depart=date(2027, 4, 1), ret=None)
    soon_b = await make_trip(test_session, me, "B soon", depart=date(2027, 2, 1))
    soon_a = await make_trip(test_session, me, "A soon", depart=date(2027, 2, 1))
    today = await make_trip(test_session, me, "Today", depart=NOW.date())
    await make_trip(test_session, me, "Paused", status=TripStatus.PAUSED)
    await make_trip(test_session, me, "Expired", status=TripStatus.EXPIRED)
    await make_trip(test_session, me, "Errored", status=TripStatus.ERROR)
    await make_trip(test_session, me, "Gone", depart=NOW.date() - timedelta(days=1))
    theirs = await make_trip(test_session, other, "Theirs")
    await snap(test_session, theirs, NOW)
    await snap(test_session, later, NOW)
    statements.clear()

    response = await build(test_session, me)

    assert [c.name for c in response.trips] == ["Today", "A soon", "B soon", "Later"]
    assert [c.trip_id for c in response.trips] == [today.id, soon_a.id, soon_b.id, later.id]
    assert response.generated_at == NOW
    assert card(response, later).return_date is None
    [latest] = [sql for sql, _ in statements if "max(price_snapshots.created_at)" in sql.lower()]
    assert "price_snapshots.trip_id in" in latest.lower()
    assert all(str(theirs.id).replace("-", "") not in str(p) for _, p in statements)


async def test_no_trips_is_an_empty_response(test_session, redis, statements):
    me = await make_user(test_session)
    response = await build(test_session, me)
    assert response.trips == []
    assert history_queries(statements) == []


async def test_default_now_is_the_current_time(test_session, redis):
    me = await make_user(test_session)
    before = datetime.now(UTC)
    response = await build_insights(test_session, me.id)
    assert before <= response.generated_at <= datetime.now(UTC)


# --- build_insights: the card --------------------------------------------------


async def test_card_reads_each_side_and_headlines_the_cheapest_total(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400, 390, 380, 370, 360], [250, 240, 230, 220, 210], route=ROUTE_HIGH)

    c = card(await build(test_session, me), trip)

    assert c.headline == "Cheapest now $570"
    assert c.cheapest_now == D(570)
    assert c.all_booked is False
    assert c.paid_total is None
    assert (c.name, c.origin_airport, c.destination_code, c.depart_date) == ("Maui", "SFO", "HNL", DEPART)
    assert c.flights.kind == "flight"
    assert c.flights.action == "typical"
    assert c.flights.chip == "Usual price"
    assert c.flights.line == "Within the usual $320 to $450"
    assert c.flights.current == D(360)
    assert c.flights.route.price_level == "high"
    assert c.flights.route.typical_low == 320
    assert [p.price for p in c.flights.points] == [400.0, 390.0, 380.0, 370.0, 360.0]
    assert c.flights.points[-1].day == (NOW - timedelta(hours=1)).date()
    assert c.flights.spark_label.startswith("Cheapest flights, last 5 days")
    assert c.hotels.kind == "hotel"
    assert c.hotels.current == D(210)
    assert c.hotels.route is None
    # The one verdict: the total, with the flights named because the range is theirs.
    assert (c.verdict.kind, c.verdict.current, c.verdict.low, c.verdict.high) == ("trip", D(570), D(570), D(650))
    assert (c.verdict.chip, c.verdict.line) == ("Usual price", "Flights are within the usual $320 to $450")


async def test_trip_with_no_checks_yet(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me, track_hotels=False)

    c = card(await build(test_session, me), trip)

    assert c.headline == "No prices yet"
    assert c.cheapest_now is None
    assert c.flights.line == "Waiting for the first check"
    assert c.hotels is None


async def test_flights_bought_with_an_older_latest_snapshot_that_still_priced_them(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    # Every snapshot, the latest included, predates the purchase and priced flights.
    await daily(test_session, trip, [400, 390, 380], route=ROUTE_LOW)
    await buy(test_session, trip, "flight", "512.00")

    c = card(await build(test_session, me), trip)

    assert c.flights.action == "booked"
    assert c.flights.chip is None
    assert c.flights.line == "Booked · $512"
    assert c.flights.paid == D(512)
    assert c.flights.points == []
    assert c.flights.current is None
    assert c.flights.route is None
    assert c.cheapest_now == D(200)
    assert c.headline == "Cheapest now $200"
    assert c.paid_total == D(512)
    assert c.all_booked is False
    assert c.hotels.current == D(200)


async def test_bought_side_with_tracking_off_keeps_its_row_and_untracked_side_is_none(test_session, redis):
    me = await make_user(test_session)
    bought = await make_trip(test_session, me, "Bought flights")
    await daily(test_session, bought, [400, 390], [200, 210])
    await buy(test_session, bought, "flight")
    hotel_only = await make_trip(test_session, me, "Hotel only", track_flights=False)
    await daily(test_session, hotel_only, [None, None], [200, 210])
    flights_only = await make_trip(test_session, me, "Flights only", track_hotels=False)
    await daily(test_session, flights_only, [400, 390], [None, None])
    await buy(test_session, flights_only, "flight")

    response = await build(test_session, me)

    c = card(response, bought)
    assert bought.track_flights is False
    assert c.flights.action == "booked"
    assert c.hotels.current == D(210)
    assert c.all_booked is False
    h = card(response, hotel_only)
    assert h.flights is None
    assert h.hotels.current == D(210)
    f = card(response, flights_only)
    assert f.all_booked is True
    assert f.headline == "Everything's booked · $512 paid"
    assert f.flights is None and f.hotels is None


async def test_both_sides_bought_is_everything_booked(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400, 390])
    await buy(test_session, trip, "flight", "512.00")
    await buy(test_session, trip, "hotel", "1000.50")

    c = card(await build(test_session, me), trip)

    assert c.all_booked is True
    assert c.paid_total == D("1512.50")
    assert c.headline == "Everything's booked · $1,512.50 paid"
    assert c.flights is None
    assert c.hotels is None
    assert c.cheapest_now is None


async def test_removed_cheapest_hotel_sets_neither_current_nor_low(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400] * 5, [150, 200, 210, 220, 230])
    await remove(test_session, trip, "hotel", RITZ)

    c = card(await build(test_session, me), trip)

    assert c.hotels.current == D(280)
    assert c.hotels.low == D(200)
    assert c.hotels.line == "$80 above its low so far, only 5 days tracked"
    assert c.cheapest_now == D(680)


async def test_date_edit_starts_each_side_at_the_new_search(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    old_depart = date(2027, 2, 20)
    for days_ago, price in ((6, 100), (5, 110), (4, 120)):
        await snap(test_session, trip, NOW - timedelta(days=days_ago), flight=price, hotel=50, out_date=old_depart)
    for days_ago, price in ((2, 420), (1, 410), (0, 400)):
        await snap(test_session, trip, NOW - timedelta(days=days_ago, hours=1), flight=price, hotel=300)

    c = card(await build(test_session, me), trip)

    assert c.flights.low == D(400)
    assert c.flights.counted_days == 3
    assert c.flights.line == "Lowest so far, only 3 days tracked"
    assert [p.price for p in c.flights.points] == [420.0, 410.0, 400.0]
    assert c.hotels.low == D(300)
    assert c.hotels.counted_days == 3


async def test_route_band_is_read_only_from_the_flights_run(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await snap(test_session, trip, NOW - timedelta(days=1), out_date=date(2027, 2, 20), route=ROUTE_LOW)
    await snap(test_session, trip, NOW - timedelta(hours=1))

    c = card(await build(test_session, me), trip)

    assert c.flights.route is None
    assert c.flights.line == "Lowest so far, only 1 day tracked"


async def test_route_band_from_the_run_is_shown(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await snap(test_session, trip, NOW - timedelta(days=1), route=ROUTE_LOW)
    await snap(test_session, trip, NOW - timedelta(hours=1))

    c = card(await build(test_session, me), trip)

    assert c.flights.route.price_level == "low"
    assert c.flights.action == "good_price"
    assert c.flights.line == "Below the usual $320 to $450"


async def test_route_band_hidden_when_flights_are_bought(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await snap(test_session, trip, NOW - timedelta(hours=1), route=ROUTE_LOW)
    await buy(test_session, trip, "flight")

    c = card(await build(test_session, me), trip)

    assert c.flights.route is None
    assert c.flights.detail is None


# --- build_insights: the card cache --------------------------------------------


async def _two_warm_trips(session, redis):
    me = await make_user(session)
    maui = await make_trip(session, me, "Maui")
    kona = await make_trip(session, me, "Kona", depart=date(2027, 3, 2))
    await daily(session, maui, [400, 390])
    await daily(session, kona, [500, 490])
    first = await build(session, me)
    redis.calls.clear()
    return me, maui, kona, first


async def test_cards_are_cached_and_a_hit_skips_the_history_query(test_session, redis, statements):
    me, maui, kona, first = await _two_warm_trips(test_session, redis)
    assert len(redis.values) == 2
    assert all(ttl == int(CARD_TTL.total_seconds()) for key, ttl in redis.ttls.items() if "card" in key)
    statements.clear()

    again = await build(test_session, me)

    assert history_queries(statements) == []
    assert raw_loads(statements) == []
    assert redis.card_sets() == []
    assert again.trips == first.trips


async def test_a_corrupt_card_is_rebuilt(test_session, redis):
    me, maui, kona, first = await _two_warm_trips(test_session, redis)
    [maui_key] = [k for k in redis.values if str(maui.id) in k]
    redis.values[maui_key] = "{not json"

    again = await build(test_session, me)

    assert redis.card_sets() == [maui_key]
    assert again.trips == first.trips


def _rebuilt(redis, trip: Trip) -> bool:
    return any(str(trip.id) in key for key in redis.card_sets())


async def test_mark_bought_rebuilds_only_that_trip(test_session, redis):
    me, maui, kona, _ = await _two_warm_trips(test_session, redis)
    await buy(test_session, maui, "flight")
    c = card(await build(test_session, me), maui)
    assert c.flights.action == "booked"
    assert _rebuilt(redis, maui) and not _rebuilt(redis, kona)


async def test_undo_rebuilds_only_that_trip(test_session, redis):
    me, maui, kona, _ = await _two_warm_trips(test_session, redis)
    purchase = await buy(test_session, maui, "flight")
    await build(test_session, me)
    redis.calls.clear()
    await test_session.execute(delete(TripPurchase).where(TripPurchase.id == purchase.id))
    maui.track_flights = True
    await test_session.commit()

    c = card(await build(test_session, me), maui)

    assert c.flights.action != "booked"
    assert _rebuilt(redis, maui) and not _rebuilt(redis, kona)


async def test_changing_only_a_purchase_price_rebuilds_that_trip(test_session, redis):
    me, maui, kona, _ = await _two_warm_trips(test_session, redis)
    purchase = await buy(test_session, maui, "flight", "512.00")
    await build(test_session, me)
    redis.calls.clear()
    flags = (maui.track_flights, maui.track_hotels)
    purchase.price = D("498.00")
    await test_session.commit()

    c = card(await build(test_session, me), maui)

    assert (maui.track_flights, maui.track_hotels) == flags
    assert c.flights.line == "Booked · $498"
    assert _rebuilt(redis, maui) and not _rebuilt(redis, kona)


async def test_removing_an_offer_rebuilds_only_that_trip(test_session, redis):
    me, maui, kona, _ = await _two_warm_trips(test_session, redis)
    await remove(test_session, maui, "hotel", RITZ)
    c = card(await build(test_session, me), maui)
    assert c.hotels.current == D(250)
    assert _rebuilt(redis, maui) and not _rebuilt(redis, kona)


async def test_rename_rebuilds_only_that_trip(test_session, redis):
    me, maui, kona, _ = await _two_warm_trips(test_session, redis)
    maui.name = "Maui again"
    await test_session.commit()
    assert card(await build(test_session, me), maui).name == "Maui again"
    assert _rebuilt(redis, maui) and not _rebuilt(redis, kona)


async def test_a_new_check_rebuilds_only_that_trip(test_session, redis, statements):
    me, maui, kona, _ = await _two_warm_trips(test_session, redis)
    await snap(test_session, maui, NOW - timedelta(minutes=5), flight=350)
    statements.clear()

    c = card(await build(test_session, me), maui)

    assert c.flights.current == D(350)
    assert _rebuilt(redis, maui) and not _rebuilt(redis, kona)
    [loads] = raw_loads(statements)
    assert len(loads) == 1


async def test_crossing_the_stale_line_rebuilds_with_last_checked(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    checked = datetime(2027, 1, 3, 23, 0, tzinfo=UTC)
    await snap(test_session, trip, checked - timedelta(days=1))
    await snap(test_session, trip, checked)

    at_35h = card(await build(test_session, me, checked + timedelta(hours=35)), trip)
    redis.calls.clear()
    cached = card(await build(test_session, me, checked + timedelta(hours=35, minutes=30)), trip)
    assert redis.card_sets() == []
    at_37h = card(await build(test_session, me, checked + timedelta(hours=37)), trip)

    assert at_35h.flights.stale is False
    assert cached == at_35h
    assert len(redis.card_sets()) == 1
    assert at_37h.flights.stale is True
    assert at_37h.flights.detail.endswith("Last checked Jan 3")


async def test_the_next_utc_day_rebuilds_every_card(test_session, redis):
    me, maui, kona, _ = await _two_warm_trips(test_session, redis)
    await build(test_session, me, NOW + timedelta(days=1))
    assert _rebuilt(redis, maui) and _rebuilt(redis, kona)


async def test_redis_down_still_builds_correct_cards(test_session, monkeypatch, caplog):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400, 390])
    monkeypatch.setattr(insights_loader, "redis_client", FakeRedis())
    expected = await build(test_session, me)
    down = DownRedis()
    monkeypatch.setattr(insights_loader, "redis_client", down)
    caplog.clear()

    with caplog.at_level(logging.INFO):
        response = await build(test_session, me)

    assert response == expected
    assert down.calls == 1
    events = [getattr(r, "event", None) for r in caplog.records]
    assert events.count("insights.cache.unavailable") == 1
    [built] = [r for r in caplog.records if getattr(r, "event", None) == "insights.cards.built"]
    assert (built.cards, built.cache_hits, built.memo_misses) == (1, 0, 2)


async def test_cards_built_log_counts_hits_and_memo_misses(test_session, redis, caplog):
    me, maui, kona, _ = await _two_warm_trips(test_session, redis)
    await snap(test_session, maui, NOW - timedelta(minutes=5), flight=350)
    caplog.clear()

    with caplog.at_level(logging.INFO):
        await build(test_session, me)

    [built] = [r for r in caplog.records if getattr(r, "event", None) == "insights.cards.built"]
    assert (built.cards, built.cache_hits, built.memo_misses) == (2, 1, 1)
    assert "Maui" not in built.getMessage()


# --- Flight basis key ------------------------------------------------------------


async def test_memo_round_trips_the_basis_key(test_session, redis):
    user = await make_user(test_session)
    trip = await make_trip(test_session, user)
    snapshot = await snap(test_session, trip, NOW)
    snapshot.flight_basis_key = "k1"
    await test_session.commit()

    cold = await side_points(test_session, [trip], {})
    warm = await side_points(test_session, [trip], {})
    assert cold[trip.id][0][3].basis_key == "k1"
    assert warm == cold


async def test_memo_key_names_its_version(test_session):
    assert CacheKeys.insights_memo("t", "d").startswith("insights:memo:v2:")


async def test_a_pick_change_starts_the_flight_series_again(test_session, redis):
    from app.services.trip_legs import ensure_trip_legs, flight_basis_key

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    shape = await ensure_trip_legs(test_session, trip)
    await test_session.commit()
    current = flight_basis_key(shape)
    for days_ago, price, key in ((4, 100, None), (3, 110, "older-picks"), (2, 420, current), (1, 410, current)):
        snapshot = await snap(test_session, trip, NOW - timedelta(days=days_ago, hours=1), flight=price, hotel=300)
        snapshot.flight_basis_key = key
    await test_session.commit()

    c = card(await build(test_session, me), trip)

    assert [p.price for p in c.flights.points] == [420.0, 410.0]
    assert c.hotels.counted_days == 4  # hotels ignore the flight basis


async def test_with_the_flag_off_the_basis_key_is_not_the_trips(test_session, redis):
    from app.core.feature_flags import FeatureFlags, set_feature_flag
    from app.services.trip_legs import ensure_trip_legs

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await ensure_trip_legs(test_session, trip)
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)
    for days_ago, price in ((2, 420), (1, 410)):
        await snap(test_session, trip, NOW - timedelta(days=days_ago, hours=1), flight=price, hotel=300)

    c = card(await build(test_session, me), trip)
    assert [p.price for p in c.flights.points] == [420.0, 410.0]


async def test_a_pick_change_rebuilds_the_cached_card(test_session, redis):
    from app.services.trip_legs import ensure_trip_legs

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    # Priced before these tickets existed: it ends the series.
    other = await snap(test_session, trip, NOW - timedelta(days=5, hours=1), flight=100, hotel=300)
    other.flight_basis_key = "old dates"
    shape = await ensure_trip_legs(test_session, trip)
    await test_session.commit()
    await build(test_session, me)
    sets = len(redis.card_sets())

    shape.legs[0].picked_key = "2027-03-01:UA670"
    await test_session.commit()
    await build(test_session, me)
    assert len(redis.card_sets()) == sets + 1


async def test_a_memo_written_before_stay_dates_still_reads(test_session, redis):
    from app.services.insights_loader import _decode

    flight, hotel, sig = _decode("300|200|SFO,HNL,2027-03-01,2027-03-08|")

    assert (sig.check_in, sig.check_out) == (None, None)
    assert sig.depart == DEPART


async def test_a_stay_edit_starts_the_hotel_side_at_the_new_stay(test_session, redis):
    from app.models.trip_prefs import TripHotelPrefs

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    test_session.add(TripHotelPrefs(trip_id=trip.id, city="Honolulu", check_in=date(2027, 3, 2), check_out=RETURN))
    await test_session.commit()

    def stay_url(check_in: str) -> dict:
        return {"data": [], "searchUrl": f"https://example.test/hotels/honolulu/{check_in}/2027-03-08"}

    for days_ago, price, check_in in (
        (5, 50, "2027-03-01"),
        (4, 60, "2027-03-01"),
        (1, 300, "2027-03-02"),
        (0, 310, "2027-03-02"),
    ):
        snapshot = await snap(test_session, trip, NOW - timedelta(days=days_ago, hours=1), hotel=price)
        snapshot.raw_data = {**snapshot.raw_data, "hotels": {**snapshot.raw_data["hotels"], **stay_url(check_in)}}
    await test_session.commit()

    c = card(await build(test_session, me), trip)

    assert c.hotels.counted_days == 2
    assert c.flights.counted_days == 4


async def test_a_stay_edit_clears_stale_cheapest_now_until_the_new_stay_is_checked(test_session, redis):
    from app.models.trip_prefs import TripHotelPrefs

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    test_session.add(TripHotelPrefs(trip_id=trip.id, city="Honolulu", check_in=date(2027, 3, 2), check_out=RETURN))
    await test_session.commit()

    snapshot = await snap(test_session, trip, NOW - timedelta(hours=1), flight=615, hotel=205)
    snapshot.raw_data = {
        **snapshot.raw_data,
        "hotels": {
            "provider": "searchapi",
            "check_in": "2027-03-01",
            "check_out": RETURN.isoformat(),
            "data": [],
        },
    }
    await test_session.commit()

    c = card(await build(test_session, me), trip)

    assert c.cheapest_now is None
    assert c.headline == "No prices yet"
    assert c.flights.current == D(615)
    assert c.hotels.current is None
    assert c.verdict.current is None
    assert c.verdict.line == "Waiting for the next check"

    # Even if the old-stay snapshot had no hotel price, the headline/verdict must not show a stale missing note.
    snapshot.hotel_price = None
    snapshot.total_price = D(615)
    await test_session.commit()
    redis.values.clear()
    c_missing_old = card(await build(test_session, me), trip)
    assert c_missing_old.cheapest_now is None
    assert c_missing_old.headline == "No prices yet"
    assert c_missing_old.verdict.line == "Waiting for the next check"


async def test_a_new_pick_keeps_the_days_that_found_it(test_session, redis):
    from app.models.snapshot_ticket import SnapshotTicketFares
    from app.services.ticket_fares import search_digest, ticket_search
    from app.services.trip_legs import ensure_trip_legs

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    # Priced before these tickets existed: it ends the series.
    other = await snap(test_session, trip, NOW - timedelta(days=5, hours=1), flight=100, hotel=300)
    other.flight_basis_key = "old dates"
    shape = await ensure_trip_legs(test_session, trip)
    shape.legs[0].picked_key = "2027-05-04:UA1"
    # Three days ago did not find the pick, and two days ago the ticket failed outright.
    fares = {4: {"2027-05-04:UA1|-": "500"}, 3: {"": "400"}, 2: None, 1: {"2027-05-04:UA1|-": "480"}}
    for days_ago, found in fares.items():
        snapshot = await snap(test_session, trip, NOW - timedelta(days=days_ago, hours=1), flight=400, hotel=300)
        snapshot.flight_basis_key = "cheapest"
        test_session.add(
            SnapshotTicketFares(
                snapshot_id=snapshot.id,
                ticket_id=shape.tickets[0].id,
                trip_id=trip.id,
                fares={} if found is None else {"search": ticket_search(search_digest(trip.adults, {})), **found},
            )
        )
    await test_session.commit()

    c = card(await build(test_session, me), trip)
    # Days without a fare for it: a gap, not the end of the series.
    assert [p.price for p in c.flights.points] == [500.0, 480.0]
    assert c.cheapest_now == 780

    # The newest check found nothing for the pick: no history yet, and no hotel-only total.
    newest = await snap(test_session, trip, NOW - timedelta(hours=1), flight=400, hotel=300)
    newest.flight_basis_key = "cheapest"
    await test_session.commit()
    c = card(await build(test_session, me), trip)
    assert c.flights.points == [] and c.cheapest_now == 700


async def test_an_edited_search_rebuilds_a_cached_card(test_session, redis):
    from app.core.constants import CabinClass
    from app.models.snapshot_ticket import SnapshotTicketFares
    from app.models.trip_prefs import TripFlightPrefs
    from app.services.ticket_fares import search_digest, ticket_search
    from app.services.trip_legs import ensure_trip_legs, flight_basis_key

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    prefs = TripFlightPrefs(trip_id=trip.id)
    test_session.add(prefs)
    shape = await ensure_trip_legs(test_session, trip)
    for days_ago in (3, 2, 1):
        snapshot = await snap(test_session, trip, NOW - timedelta(days=days_ago), flight=400 + days_ago, hotel=300)
        snapshot.flight_basis_key = flight_basis_key(shape)
        test_session.add(
            SnapshotTicketFares(
                snapshot_id=snapshot.id,
                ticket_id=shape.tickets[0].id,
                trip_id=trip.id,
                fares={"search": ticket_search(search_digest(trip.adults, {}))},
            )
        )
    await test_session.commit()
    assert len(card(await build(test_session, me), trip).flights.points) == 3

    # Only the preferences row changes, not the trip's.
    prefs.cabin = CabinClass.BUSINESS
    await test_session.commit()
    assert card(await build(test_session, me), trip).flights.points == []


async def test_a_picked_hotel_is_named_and_its_missing_price_leaves_no_total(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    test_session.add(TripHotelPrefs(trip_id=trip.id, picked_hotel_key="h1:kama", picked_hotel_name="Kama"))
    await test_session.commit()
    await daily(test_session, trip, [400, 390, 380, 370, 360], [250, 240, 230, 220, 210])

    c = card(await build(test_session, me), trip)
    assert (c.headline, c.cheapest_now) == ("Now $620", D(620))
    assert c.hotels.picked and not c.flights.picked
    assert c.hotels.spark_label.startswith("Your hotel, last 5 days")

    await snap(test_session, trip, NOW - timedelta(minutes=5), flight=350, hotel=None)
    response = await build(test_session, me)
    c = card(response, trip)
    assert (c.headline, c.cheapest_now) == ("Your hotel wasn't in the last check", None)
    # One missed check: no price now and no advice to buy, only the last price, dated.
    assert (c.hotels.action, c.hotels.chip, c.hotels.line) == ("learning", None, "Not in the last check")
    assert (c.hotels.current, c.hotels.trend, c.hotels.detail) == (None, None, "Last price $260, Jan 5")
    assert c.hotels.points and "now" not in c.hotels.spark_label
    facts, _ = summary_facts(response, NOW.date())
    hotel = facts["trips"][0]["hotel"]
    assert hotel["read"] == "Not in the last check" and "now" not in hotel
    assert fallback_summary(response) == "Nothing is at a good price right now."
    assert (c.verdict.chip, c.verdict.line, c.verdict.current) == (None, "Your hotel wasn't in the last check", None)
    assert c.verdict.detail == "Last total $620, Jan 5"


async def test_the_trip_verdict_follows_only_the_sides_still_tracked(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400] * 13 + [300], [200] * 14, route=ROUTE_LOW)

    verdict = card(await build(test_session, me), trip).verdict
    assert (verdict.chip, verdict.current) == ("Buy now", D(500))
    assert verdict.line == "Lowest in 14 days, and flights are below the usual $320 to $450"
    assert verdict.since == NOW - timedelta(days=13, hours=1)

    await buy(test_session, trip, "flight")
    verdict = card(await build(test_session, me), trip).verdict
    # The hotel alone: no word about flights, and no Google range.
    assert (verdict.current, verdict.line, verdict.route) == (D(200), "Lowest in 14 days", None)

    await buy(test_session, trip, "hotel")
    assert card(await build(test_session, me), trip).verdict is None


async def test_a_check_without_a_side_is_not_a_total(test_session, redis):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400, 390, None], [250, 240, 230])

    verdict = card(await build(test_session, me), trip).verdict
    # The newest check has no fare: no price now, and never the hotel alone.
    assert (verdict.current, verdict.low, verdict.counted_days) == (None, D(630), 2)
    assert verdict.line == "No flight price in the last check"


@pytest.mark.parametrize(
    ("flight", "hotel", "line"),
    [
        (None, 200, "No flight price in the last check"),
        (300, None, "No hotel price in the last check"),
        (None, None, "No prices in the last check"),
    ],
)
async def test_checks_that_miss_a_side_take_the_advice_back(test_session, redis, flight, hotel, line):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await daily(test_session, trip, [400] * 13 + [300] + [flight] * 4, [200] * 14 + [hotel] * 4)

    c = card(await build(test_session, me), trip)
    assert (c.verdict.action, c.verdict.chip, c.verdict.line) == ("learning", None, line)
    assert (c.verdict.current, c.verdict.detail) == (None, "Last total $500, Jan 1")
    assert (c.headline, c.cheapest_now) == (line, None)


@pytest.mark.parametrize(
    ("status", "days", "line"),
    [
        (TripStatus.PAUSED, 0, "Tracking is paused"),
        (TripStatus.ERROR, 0, "The last check couldn't start"),
        (TripStatus.ACTIVE, 400, "The departure date has passed"),
    ],
)
async def test_a_trip_the_list_leaves_out_gets_no_advice_on_its_page(test_session, redis, status, days, line):
    me = await make_user(test_session)
    trip = await make_trip(test_session, me, status=status)
    await daily(test_session, trip, [400] * 13 + [300], [200] * 14)
    now = NOW + timedelta(days=days)

    assert (await build(test_session, me, now=now)).trips == []
    [c] = await insights_loader.insight_cards(test_session, [trip], now=now)
    assert (c.verdict.chip, c.verdict.line, c.verdict.current) == (None, line, None)
    assert c.verdict.detail == "Last total $500, Jan 5"
    assert {c.flights.chip, c.hotels.chip} == {None}


async def test_a_paused_multi_city_flight_leaves_the_hotel_to_be_judged(test_session, redis):
    from app.core.feature_flags import FeatureFlags, set_feature_flag
    from app.services.trip_legs import LegSpec, ensure_trip_legs, sync_legs

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    await ensure_trip_legs(test_session, trip)
    await sync_legs(test_session, trip, [LegSpec("SFO", "HNL", DEPART), LegSpec("OGG", "SFO", RETURN)])
    await test_session.commit()
    await set_feature_flag(test_session, FeatureFlags.MULTI_CITY_TRIPS, False)
    await daily(test_session, trip, [None] * 14, [250] * 13 + [200])

    verdict = card(await build(test_session, me), trip).verdict
    assert (verdict.chip, verdict.line, verdict.current) == ("Buy now", "Lowest in 14 days", D(200))


async def test_a_city_edit_waits_for_a_check_of_the_new_city(test_session, redis):
    """The nights match, so only the saved question tells the two cities apart, also once memoized."""
    from app.models.trip_prefs import TripHotelPrefs
    from app.services.hotel_search import hotel_search_key

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    prefs = TripHotelPrefs(trip_id=trip.id, city="Honolulu")
    test_session.add(prefs)
    await test_session.commit()
    snapshot = await snap(test_session, trip, NOW - timedelta(hours=1), flight=615, hotel=205)
    snapshot.raw_data = {
        **snapshot.raw_data,
        "hotels": {"provider": "searchapi", "search": hotel_search_key(trip, prefs), "data": []},
    }
    await test_session.commit()
    assert card(await build(test_session, me), trip).cheapest_now == D(820)

    prefs.city = "Kailua"
    await test_session.commit()

    c = card(await build(test_session, me), trip)
    assert c.cheapest_now is None and c.hotels.current is None
    assert c.verdict.line == "Waiting for the next check"


async def test_a_failed_check_of_another_search_does_not_speak_for_the_edited_hotel(test_session, redis):
    from app.models.trip_prefs import TripHotelPrefs

    me = await make_user(test_session)
    trip = await make_trip(test_session, me)
    test_session.add(TripHotelPrefs(trip_id=trip.id, city="Kailua"))
    await test_session.commit()
    snapshot = await snap(test_session, trip, NOW - timedelta(hours=1), flight=615, hotel=None)
    snapshot.raw_data = {**snapshot.raw_data, "hotels": {"status": "error", "search": "another", "data": []}}
    await test_session.commit()

    assert card(await build(test_session, me), trip).verdict.line == "Waiting for the next check"
