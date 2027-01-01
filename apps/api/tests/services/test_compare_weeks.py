"""One comparison against a made-up Google: what it asks, what it finds and where it stops (V14 to V17)."""

import asyncio
from dataclasses import replace
from datetime import date, datetime, timedelta
from decimal import Decimal

import pytest
from app.clients.searchapi import (
    FlightList,
    HotelSeller,
    Itinerary,
    SearchApiTransientError,
    Segment,
    SellerFare,
    SellerList,
)
from app.core.errors import GlobalBudgetExceeded, MeterUnavailable
from app.core.spend import UnattributedSpend
from app.schemas.hotel_search import HotelSearchHotel, HotelSearchResult
from app.services import compare_dates, compare_weeks
from app.services.compare_dates import WindowError
from app.services.compare_weeks import Day, HotelWish, WeekSearch, compare, hotel_nights, rank_days

FIRST = date(2027, 9, 1)
SEAT = ("Free seat selection",)


@pytest.fixture(autouse=True)
def new_year(monkeypatch):
    monkeypatch.setattr(compare_dates, "calendar_today", lambda now=None: date(2027, 1, 1))


def ask(days=60, nights=7, hotel=None, **more) -> WeekSearch:
    return WeekSearch(
        origin="SFO", destination="MUC", first_day=FIRST, last_day=FIRST + timedelta(days=days - 1),
        nights=nights, adults=2, hotel=hotel, **more,
    )  # fmt: skip


def day(n: int) -> date:
    return FIRST + timedelta(days=n)


class Google:
    """Flights cost ``fares[departure]`` (default 2000), sold by United with a seat. Everything asked is noted."""

    def __init__(self, fares=None, hotels=3, night=100, lands=1):
        self.fares, self.night, self.lands = fares or {}, night, lands
        self.hotels = [f"H{n}" for n in range(hotels)]
        self.named = "Hotel {}".format
        self.asked: list[tuple] = []
        #: What to raise, by kind of search or (kind, departure).
        self.fail: dict = {}
        self.sellers: dict[date, tuple[SellerFare, ...]] = {}
        #: Requests each search takes: more than one when it is sent again.
        self.sent: dict = {}
        self.slow: dict = {}
        self.stays: list[tuple[str, str, str, int]] = []
        self.running = self.most = 0
        #: Return flights listed, each a little dearer and with a dearer fare than its listed price.
        self.returns = 1
        self.too_small = False

    def source(self, searches):
        return Client(self, searches)

    def kinds(self) -> dict[str, int]:
        found: dict[str, int] = {}
        for kind, *_ in self.asked:
            found[kind] = found.get(kind, 0) + 1
        return found


class Client:
    def __init__(self, google: Google, searches) -> None:
        self.google, self.searches = google, searches

    async def _ask(self, kind, about=None):
        google = self.google
        for _ in range(google.sent.get((kind, about), google.sent.get(kind, 1))):
            self.searches.take()
            google.asked.append((kind, about))
        google.running += 1
        google.most = max(google.most, google.running)
        await asyncio.sleep(google.slow.get((kind, about), google.slow.get(kind, 0)))
        google.running -= 1
        error = google.fail.get(kind) or google.fail.get((kind, about))
        if error:
            raise error

    async def flight_calendar(self, query, block):
        await self._ask("flight_calendar", block.depart_from)
        found = {}
        for n in range((block.depart_to - block.depart_from).days + 1):
            depart = block.depart_from + timedelta(days=n)
            price = self.google.fares.get(depart, 2000)
            if price != "unknown":
                found[depart, block.return_from + timedelta(days=n)] = price and Decimal(price)
        return found

    async def hotel_calendar(self, *, hotel_id, first, last, nights, adults):
        await self._ask("hotel_calendar", hotel_id)
        each = self.google.night + 10 * self.google.hotels.index(hotel_id)
        return {first + timedelta(days=n): Decimal(each * nights) for n in range((last - first).days + 1)}

    async def search_hotels(self, *, city, checkin, checkout, adults, min_stars, sort):
        await self._ask("hotel_list", checkin)
        hotels = [
            HotelSearchHotel(id=h, name=f"Hotel {h}", star_rating=4, price_per_night=Decimal(100), price_currency="USD", provider="searchapi")
            for h in self.google.hotels
        ]
        return HotelSearchResult(hotels=hotels, city=city, checkin=checkin, checkout=checkout, provider="searchapi", total_results=3)

    def _segment(self, query, leg, number=None):
        slice_ = query.slices[leg]
        leaves = datetime.fromisoformat(f"{slice_.depart_date}T19:00:00")
        lands = leaves + timedelta(days=self.google.lands if leg == 0 else 0)
        return Segment("UA", f"UA{number or leg + 1}", "United", slice_.origin, slice_.destination, leaves.isoformat(), lands.isoformat(), 600)

    async def list_flights(self, query, token=None):
        depart = date.fromisoformat(query.slices[0].depart_date)
        await self._ask("flight_list", depart)
        price = self.google.fares.get(depart, 2000)
        if token is None:
            return FlightList((Itinerary((self._segment(query, 0),), Decimal(price), 600, "first"),))
        return FlightList(
            tuple(
                Itinerary((self._segment(query, 1, 2 + n),), Decimal(price + n), 600, str(2 + n)) for n in range(self.google.returns)
            )
        )

    async def list_sellers(self, query, token):
        depart = date.fromisoformat(query.slices[0].depart_date)
        await self._ask("sellers", depart)
        over = 50 if self.google.returns > 1 else 0
        own = (SellerFare("United", Decimal(self.google.fares.get(depart, 2000) + over), "Economy", SEAT),)
        return SellerList((self._segment(query, 0), self._segment(query, 1, int(token))), self.google.sellers.get(depart, own))

    async def list_hotel_sellers(self, *, hotel_id, checkin, checkout, adults):
        self.google.stays.append((hotel_id, checkin, checkout, adults))
        await self._ask("hotel_price", hotel_id)
        nights = (date.fromisoformat(checkout) - date.fromisoformat(checkin)).days
        each = self.google.night + 10 * self.google.hotels.index(hotel_id)
        small = HotelSeller("Small room", Decimal(1), guests=1)
        return [small] if self.google.too_small else [small, HotelSeller("Booking.com", Decimal(each * nights), guests=2, hotel=self.google.named(hotel_id))]


HOTEL = HotelWish(city="Munich", rooms=2)


async def test_sixty_days_with_hotels_take_21_searches_and_price_three_weeks():
    google = Google({day(10): 1500, day(11): 1510, day(30): 1600, day(50): 1700})
    found = await compare(ask(hotel=HOTEL), google.source)
    assert google.kinds() == {
        "flight_calendar": 5, "hotel_list": 1, "hotel_calendar": 3, "flight_list": 6, "sellers": 3, "hotel_price": 3,
    }  # fmt: skip
    assert found.searches == 21 == len(google.asked)
    assert google.most <= 8
    assert found.done and found.stopped is None
    # September 12 is a day after September 11, so the line goes to other weeks first.
    assert [(w.depart, w.status) for w in found.weeks] == [(day(n), "verified") for n in (10, 30, 50)]
    best = found.weeks[0]
    # It lands on the 12th, so the hotel has 6 nights and not 7. Two rooms of the cheapest hotel.
    assert (best.hotel.check_in, best.hotel.check_out, best.hotel.nights) == (day(11), day(17), 6)
    assert (best.hotel.room_total, best.hotel.total, best.flights, best.total) == (600, 1200, 1500, 2700)
    assert best.hotel.seller == "Booking.com"  # The cheaper one is for a single guest.
    assert best.picks == [f"{day(10)}:UA1", f"{day(17)}:UA2"]
    assert best.fare["seat"] == "free"


@pytest.mark.parametrize("moved", [{"origin"}, {"destination"}, {"home"}])
async def test_a_week_with_flights_to_another_airport_is_never_verified(monkeypatch, moved):
    real = Client._segment

    def elsewhere(self, query, leg, number=None):
        segment = real(self, query, leg, number)
        changes = {
            "origin": {"origin": "OAK"} if leg == 0 else {"destination": "OAK"},
            "destination": {"destination": "JFK"} if leg == 0 else {"origin": "JFK"},
            "home": {"destination": "OAK"} if leg == 1 else {},
        }[next(iter(moved))]
        return replace(segment, **changes)

    monkeypatch.setattr(Client, "_segment", elsewhere)
    found = await compare(ask(days=7, hotel=HOTEL), Google().source)
    assert not [week for week in found.weeks if week.status == "verified"]


async def test_flights_alone_ask_for_no_hotel():
    google = Google()
    found = await compare(ask(), google.source)
    assert google.kinds() == {"flight_calendar": 5, "flight_list": 6, "sellers": 3}
    assert all(w.hotel is None and w.total == w.flights for w in found.weeks)


async def test_a_named_hotel_is_the_only_one_asked_about():
    google = Google()
    wish = HotelWish(city="Munich", token="H1", name="Hotel H1")
    found = await compare(ask(hotel=wish), google.source)
    assert google.kinds()["hotel_calendar"] == 1 and "hotel_list" not in google.kinds()
    assert {stay[0] for stay in google.stays} == {"H1"}
    assert [w.hotel.key for w in found.weeks] == ["h2:H1"] * 3


@pytest.mark.parametrize(("google_says", "saved"), [("Hotel H1", "Hotel H1"), (None, None)], ids=["named", "unnamed"])
async def test_a_hotel_goes_by_the_name_google_gives_its_token(google_says, saved):
    """The traveler's words say another hotel than the token prices."""
    google = Google()
    google.named = lambda _: google_says
    found = await compare(ask(hotel=HotelWish(city="Munich", token="H1", name="Hotel H2")), google.source)
    assert {w.hotel and w.hotel.name for w in found.weeks} == {saved}
    assert {w.status for w in found.weeks} == {"verified" if saved else "unavailable"}


async def test_an_unknown_price_stays_unknown_and_no_flights_says_so():
    google = Google({day(0): "unknown", day(1): None})
    found = await compare(ask(days=10), google.source)
    assert [(d.flights, d.total, d.status) for d in found.days[:3]] == [
        (None, None, "unknown"), (None, None, "no_flights"), (2000, 2000, "estimated"),
    ]  # fmt: skip


async def test_the_weeks_are_ranked_by_what_they_really_cost():
    """The calendar counts a cheaper agency fare that the trip's settings leave out."""
    google = Google({day(10): 1000, day(20): 1100, day(30): 1200})
    agency = SellerFare("Agency", Decimal(1000))
    google.sellers[day(10)] = (agency, SellerFare("United", Decimal(1900), "Economy", SEAT))
    found = await compare(ask(), google.source)
    assert [(w.depart, w.total) for w in found.weeks] == [(day(20), 1100), (day(30), 1200), (day(10), 1900)]


async def test_a_week_without_an_allowed_fare_gives_its_place_to_the_next():
    google = Google({day(10): 1000, day(20): 1100, day(30): 1200, day(40): 1300})
    google.sellers[day(10)] = (SellerFare("Agency", Decimal(900)),)
    found = await compare(ask(), google.source)
    assert [(w.depart, w.status, w.reason) for w in found.weeks] == [
        (day(20), "verified", None), (day(30), "verified", None), (day(40), "verified", None),
        (day(10), "unavailable", "no_fare"),
    ]  # fmt: skip


@pytest.mark.parametrize(("good", "left"), [(1, 1), (0, 0)])
async def test_fewer_than_three_weeks_are_shown_when_fewer_hold_up(good, left):
    google = Google()
    for n in range(good, 5):
        google.fail["flight_list", day(n)] = SearchApiTransientError("down")
    found = await compare(ask(days=5), google.source)
    assert len(found.verified) == left
    assert found.done and {w.reason for w in found.weeks if w.status == "unavailable"} == {"failed"}


@pytest.mark.parametrize(("hotel", "cap"), [(HOTEL, 25), (None, 18)])
async def test_repeats_count_and_the_limit_is_never_passed(hotel, cap):
    google = Google()
    google.sent = {"flight_calendar": 2, "flight_list": 2, "sellers": 2, "hotel_price": 2, "hotel_calendar": 2}
    found = await compare(ask(hotel=hotel), google.source)
    assert found.searches == len(google.asked) <= cap
    # With every search sent twice no week fits in its share. It says so, and isn't counted as a comparison.
    assert (found.verified, found.stopped, {w.reason for w in found.weeks}) == ([], "searches", {"searches"})


async def test_each_week_can_lose_a_search_to_a_repeat():
    google = Google()
    for n in (0, 3, 6):
        google.sent["sellers", day(n)] = 2
    found = await compare(ask(hotel=HOTEL), google.source)
    assert (len(found.verified), found.searches) == (3, 24)


async def test_a_limit_reached_at_the_hotel_asks_for_no_other_hotel():
    google = Google()
    google.fail["hotel_price"] = GlobalBudgetExceeded()
    found = await compare(ask(hotel=HOTEL), google.source)
    assert (google.kinds()["hotel_price"], found.stopped) == (3, "limit")
    assert {w.reason for w in found.weeks} == {"limit"}


async def test_the_second_seller_lookup_never_takes_the_hotels_search():
    """Each hotel calendar was sent twice, which leaves four searches a week: two lists, a seller and the hotel."""
    google = Google()
    google.sent["hotel_calendar"] = 2
    google.returns = 2
    found = await compare(ask(hotel=HOTEL), google.source)
    assert len(found.verified) == 3
    assert google.kinds()["hotel_price"] == 3


async def test_the_estimates_leave_enough_for_three_real_prices():
    google = Google()
    google.sent = {"flight_calendar": 3, "hotel_calendar": 3}
    found = await compare(ask(hotel=HOTEL), google.source)
    assert len(found.verified) == 3 and found.searches <= 25


async def test_a_slow_calendar_does_not_hold_up_the_rest(monkeypatch):
    monkeypatch.setattr(compare_weeks, "ESTIMATE_SECONDS", 0.05)
    google = Google()
    google.slow["flight_calendar", day(14)] = 5
    found = await compare(ask(), google.source, seconds=2)
    assert {d.status for d in found.days[14:28]} == {"unknown"}
    assert (len(found.verified), found.stopped) == (3, None)


async def test_a_hotel_list_that_never_comes_ends_it_before_any_flight(monkeypatch):
    monkeypatch.setattr(compare_weeks, "ESTIMATE_SECONDS", 0.05)
    google = Google()
    google.slow["hotel_list"] = 5
    found = await compare(ask(hotel=HOTEL), google.source, seconds=2)
    assert found.stopped == "failed" and "flight_list" not in google.kinds()


async def test_a_day_next_to_one_that_did_not_qualify_gets_its_turn():
    google = Google({day(10): 1000, day(11): 1010, day(20): 1500, day(30): 1600, day(40): 1700})
    google.sellers[day(10)] = (SellerFare("Agency", Decimal(900)),)
    found = await compare(ask(), google.source)
    assert [w.depart for w in found.verified] == [day(11), day(20), day(30)]


async def test_an_error_in_the_code_stops_every_search_before_it_is_raised():
    google = Google()
    google.fail["flight_calendar", day(0)] = UnattributedSpend()
    google.slow = {"hotel_list": 0.05}
    with pytest.raises(UnattributedSpend):
        await compare(ask(hotel=HOTEL), google.source)
    before = len(google.asked)
    await asyncio.sleep(0.15)
    assert len(google.asked) == before


async def test_a_step_that_cannot_be_saved_does_not_end_a_paid_comparison():
    async def broken(_):
        raise RuntimeError("database down")

    found = await compare(ask(), Google().source, on_change=broken)
    assert len(found.verified) == 3


async def test_steps_are_passed_on_one_at_a_time_as_copies():
    running = most = 0
    seen = []

    async def save(now):
        nonlocal running, most
        running += 1
        most = max(most, running)
        before = now.model_dump_json()
        await asyncio.sleep(0.005)
        assert now.model_dump_json() == before
        seen.append(now.searches)
        running -= 1

    await compare(ask(hotel=HOTEL), Google().source, on_change=save)
    assert most == 1 and seen == sorted(seen)


async def test_a_meter_that_is_down_is_a_failure_and_not_a_limit():
    google = Google()
    google.fail["flight_list"] = MeterUnavailable()
    assert (await compare(ask(), google.source)).stopped == "failed"


def test_a_party_needs_a_bed_each():
    with pytest.raises(ValueError, match="don't fit everyone"):
        WeekSearch(**{**ask().model_dump(), "adults": 4, "hotel": {"city": "Munich"}})


async def test_a_limit_reached_halfway_keeps_what_was_priced():
    google = Google({day(10): 1000})
    google.fail["sellers", day(3)] = google.fail["sellers", day(0)] = GlobalBudgetExceeded()
    found = await compare(ask(), google.source)
    assert (found.stopped, [w.depart for w in found.verified]) == ("limit", [day(10)])
    assert len(found.weeks) == 3


async def test_no_answer_from_any_calendar_ends_it_there():
    google = Google()
    google.fail["flight_calendar"] = SearchApiTransientError("down")
    found = await compare(ask(), google.source)
    assert (found.stopped, found.weeks, found.searches) == ("failed", [], 5)


async def test_a_calendar_that_fails_leaves_its_days_unknown():
    google = Google()
    google.fail["flight_calendar", day(14)] = SearchApiTransientError("down")
    found = await compare(ask(), google.source)
    assert {d.status for d in found.days[14:28]} == {"unknown"}
    assert len(found.verified) == 3


async def test_the_clock_ends_it_and_keeps_what_was_priced():
    google = Google()
    google.slow["sellers", day(3)] = 5
    found = await compare(ask(), google.source, seconds=0.2)
    assert (found.stopped, found.done) == ("timed_out", True)
    assert [(w.depart, w.status, w.reason) for w in found.weeks] == [
        (day(0), "verified", None), (day(6), "verified", None), (day(3), "unavailable", "timed_out"),
    ]  # fmt: skip


async def test_estimates_come_before_real_prices():
    google, seen = Google(), []

    async def note(now):
        seen.append((sum(d.total is not None for d in now.days), [w.status for w in now.weeks], now.done))

    await compare(ask(hotel=HOTEL), google.source, on_change=note)
    first = next(i for i, (days, _, _) in enumerate(seen) if days)
    assert seen[first][1] == []
    assert any(weeks == ["checking"] * 3 for _, weeks, _ in seen)
    assert seen[-1][1:] == (["verified"] * 3, True)


async def test_no_hotel_for_the_guests_leaves_the_week_out():
    google = Google(hotels=1)
    google.fail["hotel_price"] = SearchApiTransientError("down")
    found = await compare(ask(days=3, hotel=HOTEL), google.source)
    assert {w.reason for w in found.weeks} == {"failed"} and not found.verified
    assert all(w.total is None and w.flights is None for w in found.weeks)


@pytest.mark.parametrize(("error", "says"), [(None, "no_hotels"), (SearchApiTransientError("down"), "failed")])
async def test_without_any_hotel_no_flight_is_priced(error, says):
    google = Google(hotels=0)
    google.fail["hotel_list"] = error
    found = await compare(ask(hotel=HOTEL), google.source)
    assert all(d.status == "estimated" and d.total is None for d in found.days)
    assert (found.stopped, found.weeks, google.kinds()) == (says, [], {"flight_calendar": 5, "hotel_list": 1})


async def test_nobody_selling_the_hotel_for_the_guests_says_no_hotel():
    google = Google(hotels=1)
    google.too_small = True
    found = await compare(ask(days=3, hotel=HOTEL), google.source)
    assert {w.reason for w in found.weeks} == {"no_hotel"}


async def test_a_window_that_cannot_be_searched_asks_nothing():
    google = Google()
    with pytest.raises(WindowError):
        await compare(ask(nights=15), google.source)
    assert google.asked == []


def at(time: str, **more) -> dict:
    return {"departure_time": time, "arrival_time": time, **more}


@pytest.mark.parametrize(
    ("lands", "leaves", "stay"),
    [
        ("2027-10-12T15:05:00", "2027-10-18T11:00:00", (date(2027, 10, 12), date(2027, 10, 18))),  # Munich, next day.
        ("2027-10-01T09:00:00", "2027-10-08T23:55:00", (date(2027, 10, 1), date(2027, 10, 8))),  # Same day.
        ("2027-10-13T05:10:00", "2027-10-18T00:20:00", (date(2027, 10, 13), date(2027, 10, 18))),  # Two days on.
        ("2027-10-18T15:05:00", "2027-10-18T19:00:00", None),  # No night left.
        ("2027-10-19T15:05:00", "2027-10-18T19:00:00", None),  # Back before it lands.
        ("", "2027-10-18T19:00:00", None),
    ],
)
def test_the_hotel_follows_the_local_dates_of_the_flights(lands, leaves, stay):
    assert hotel_nights(at(lands), at(leaves)) == stay


async def test_flying_east_over_the_date_line_takes_a_night_off():
    """San Francisco to Tokyo lands a day later by the clock there."""
    google = Google(lands=1)
    found = await compare(ask(days=1, nights=3, hotel=HOTEL), google.source)
    assert found.weeks[0].hotel.nights == 2


async def test_a_stay_the_flights_leave_no_night_for_is_refused():
    google = Google(lands=3)
    found = await compare(ask(days=1, nights=3, hotel=HOTEL), google.source)
    assert found.weeks[0].reason == "impossible_stay" and google.stays == []


def test_days_with_no_total_come_last_and_neighbours_after_other_weeks():
    def one(n, flights, total):
        return Day(depart=day(n), back=day(n + 7), flights=flights, total=total)

    days = [one(0, 100, 300), one(1, 90, 310), one(5, 500, 900), one(9, 50, None), one(12, None, None)]
    assert [d.depart for d in rank_days(days)] == [day(0), day(5), day(1), day(9)]
    assert [d.depart for d in rank_days(days, [day(0)])] == [day(5), day(0), day(1), day(9)]


def test_the_limits_match_the_plan():
    assert (ask(hotel=HOTEL).searches, ask().searches) == (25, 18)
    assert compare_weeks.WEEKS == 3
