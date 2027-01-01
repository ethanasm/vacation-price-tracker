"""A booked hotel's free cancellation deadline: saving, changing and removing it."""

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from app.core.feature_flags import FeatureFlags, set_feature_flag
from app.models.hotel_cancellation import CancellationReminder, HotelCancellation
from app.services import hotel_cancellation as service
from sqlmodel import select

from tests.routers.test_purchases import _bought, _detail, _mark, _trip, _undo, api, refresh_mock  # noqa: F401
from tests.test_trips import _authorize_client, _create_user

# V24's hotel: 6 PM in Berlin on September 18 is 16:00 UTC.
NOW = datetime(2027, 7, 1, 12, tzinfo=UTC)
SOON = (datetime.now(UTC).date() + timedelta(days=60)).isoformat()
BERLIN = {"date": "2027-09-18", "time": "18:00", "time_zone": "Europe/Berlin", "remind": True}


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    """The moment a save happens, movable by a test."""
    from app.routers import hotel_cancellation as router

    class Clock:
        now = NOW

    class _Datetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return Clock.now

    monkeypatch.setattr(router, "datetime", _Datetime)
    return Clock


@pytest.fixture
async def booked(api, test_session):  # noqa: F811
    """A trip whose hotel is bought, with the feature on."""
    await set_feature_flag(test_session, FeatureFlags.HOTEL_CANCELLATION_REMINDERS, True)
    trip_id = await _trip(api, test_session, "hotel@example.com")
    return trip_id, _bought(api, trip_id, "hotel")["id"]


def _save(api, booked, **changes):  # noqa: F811
    trip_id, purchase_id = booked
    return api.put(f"/v1/trips/{trip_id}/purchases/{purchase_id}/cancellation", json=BERLIN | changes)


def _saved(api, booked, **changes) -> dict:  # noqa: F811
    response = _save(api, booked, **changes)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _due(saved: dict, status: str = "pending") -> list[tuple[int, str]]:
    return [(each["hours_before"], each["due_at"]) for each in saved["reminders"] if each["status"] == status]


async def test_a_confirmed_deadline_has_its_two_reminders(api, booked):  # noqa: F811
    saved = _saved(api, booked)
    assert saved["cutoff_at"] == "2027-09-18T16:00:00Z"
    assert _due(saved) == [(72, "2027-09-15T16:00:00Z"), (24, "2027-09-17T16:00:00Z")]
    assert _detail(api, booked[0])["trip"]["hotel_cancellation"] == saved


async def test_buying_a_hotel_alone_makes_no_reminder(api, booked, test_session):  # noqa: F811
    assert _detail(api, booked[0])["trip"]["hotel_cancellation"] is None
    assert (await test_session.execute(select(CancellationReminder))).first() is None


@pytest.mark.parametrize(
    ("hours_left", "due"), [(80, [72, 24]), (72, [24]), (30, [24]), (24, []), (1, [])]
)
async def test_reminders_already_past_are_left_out(api, booked, clock, hours_left, due):  # noqa: F811
    clock.now = datetime(2027, 9, 18, 16, tzinfo=UTC) - timedelta(hours=hours_left)
    assert [hours for hours, _ in _due(_saved(api, booked))] == due


async def test_a_clock_change_in_between_keeps_the_notice_at_72_and_24_hours(api, booked):  # noqa: F811
    # New York goes back at 2 AM on November 7, so 24 hours before noon on the 7th is 1 PM on the 6th.
    saved = _saved(api, booked, date="2027-11-07", time="12:00", time_zone="America/New_York")
    assert saved["cutoff_at"] == "2027-11-07T17:00:00Z"
    assert _due(saved) == [(72, "2027-11-04T17:00:00Z"), (24, "2027-11-06T17:00:00Z")]


async def test_a_time_the_clocks_skip_is_refused(api, booked):  # noqa: F811
    response = _save(api, booked, date="2028-03-26", time="02:30", repeated_time="first")
    assert (response.status_code, response.json()["type"].rsplit("/", 1)[-1]) == (422, "local-time-skipped")


async def test_a_time_that_comes_twice_has_to_be_told_apart(api, booked):  # noqa: F811
    twice = {"date": "2027-10-31", "time": "02:30"}
    response = _save(api, booked, **twice)
    assert (response.status_code, response.json()["type"].rsplit("/", 1)[-1]) == (422, "local-time-repeated")
    first = _saved(api, booked, **twice, repeated_time="first")
    assert (first["cutoff_at"], first["repeated_time"]) == ("2027-10-31T00:30:00Z", "first")
    second = _saved(api, booked, **twice, repeated_time="second", revision=first["revision"])
    assert second["cutoff_at"] == "2027-10-31T01:30:00Z"


async def test_which_one_is_forgotten_for_a_time_that_comes_once(api, booked):  # noqa: F811
    assert _saved(api, booked, repeated_time="second")["repeated_time"] is None


async def test_an_edit_moves_the_reminders_still_to_come(api, booked, test_session):  # noqa: F811
    first = _saved(api, booked)
    await _mark_sent(test_session, 72)
    edited = _saved(api, booked, date="2027-09-20", revision=first["revision"])
    assert _due(edited) == [(72, "2027-09-17T16:00:00Z"), (24, "2027-09-19T16:00:00Z")]
    assert _due(edited, "sent") == [(72, "2027-09-15T16:00:00Z")]


async def _mark_sent(test_session, hours: int) -> None:
    row = (
        await test_session.execute(select(CancellationReminder).where(CancellationReminder.hours_before == hours))
    ).scalar_one()
    row.status = "sent"
    await test_session.commit()


async def test_changing_back_does_not_repeat_a_sent_reminder(api, booked, clock, test_session):  # noqa: F811
    first = _saved(api, booked)
    await _mark_sent(test_session, 72)
    clock.now = datetime(2027, 9, 16, tzinfo=UTC)
    away = _saved(api, booked, date="2027-09-25", revision=first["revision"])
    back = _saved(api, booked, revision=away["revision"])
    assert (_due(back), _due(back, "sent")) == (
        [(24, "2027-09-17T16:00:00Z")],
        [(72, "2027-09-15T16:00:00Z")],
    )


async def test_opting_out_drops_the_reminders_and_keeps_the_deadline(api, booked):  # noqa: F811
    first = _saved(api, booked)
    off = _saved(api, booked, remind=False, revision=first["revision"])
    assert (off["reminders"], off["cutoff_at"]) == ([], first["cutoff_at"])
    assert len(_due(_saved(api, booked, revision=off["revision"]))) == 2


async def test_another_zone_with_the_same_moment_keeps_the_reminders(api, booked, test_session):  # noqa: F811
    first = _saved(api, booked)
    ids = set((await test_session.execute(select(CancellationReminder.id))).scalars())
    renamed = _saved(api, booked, time_zone="Europe/Vienna", revision=first["revision"])
    assert renamed["time_zone"] == "Europe/Vienna"
    assert set((await test_session.execute(select(CancellationReminder.id))).scalars()) == ids


async def test_repeating_a_save_whose_answer_was_lost_changes_nothing(api, booked):  # noqa: F811
    first = _saved(api, booked)
    assert _saved(api, booked) == first


@pytest.mark.parametrize("revision", [None, "00000000-0000-4000-8000-000000000001"])
async def test_an_old_screen_cannot_overwrite_a_newer_edit(api, booked, revision):  # noqa: F811
    first = _saved(api, booked)
    response = _save(api, booked, date="2027-09-10", revision=revision)
    assert (response.status_code, response.json()["type"].rsplit("/", 1)[-1]) == (409, "cancellation-changed")
    assert _detail(api, booked[0])["trip"]["hotel_cancellation"] == first


async def test_two_first_saves_at_once_keep_one(test_session, api, booked, monkeypatch):  # noqa: F811
    """The second found nothing saved, then the first one's row is there when it writes."""
    first = _saved(api, booked)

    async def nothing_yet(*_):
        return None

    with monkeypatch.context() as patched:
        patched.setattr(service, "_of_purchase", nothing_yet)
        assert _save(api, booked, date="2027-09-10").status_code == 409
    assert _detail(api, booked[0])["trip"]["hotel_cancellation"] == first


async def test_a_deadline_in_the_past_is_refused_but_an_old_one_can_be_switched_off(api, booked, clock):  # noqa: F811
    first = _saved(api, booked)
    clock.now = datetime(2027, 9, 18, 16, tzinfo=UTC)
    response = _save(api, booked, date="2027-09-17", revision=first["revision"])
    assert (response.status_code, response.json()["type"].rsplit("/", 1)[-1]) == (422, "cutoff-passed")
    assert _saved(api, booked, remind=False, revision=first["revision"])["remind"] is False


@pytest.mark.parametrize(
    "wrong",
    [
        {"time_zone": "Europe/Atlantis"},
        {"time_zone": "EST"},
        {"time_zone": "Etc/GMT+5"},
        {"time_zone": "../../etc/passwd"},
        {"time": "18:00:30"},
        {"time": "18:00+02:00"},
        {"time": None},
        {"date": "9999-12-31"},
        {"date": "2019-12-31"},
    ],
)
async def test_what_is_not_a_time_at_a_place_is_refused(api, booked, wrong):  # noqa: F811
    assert _save(api, booked, **wrong).status_code == 422


def _remove(api, booked, saved: dict):  # noqa: F811
    trip_id, purchase_id = booked
    url = f"/v1/trips/{trip_id}/purchases/{purchase_id}/cancellation"
    return api.delete(url, params={"revision": saved["revision"]})


async def test_a_late_copy_of_a_request_changes_nothing(api, booked):  # noqa: F811
    """Save, edit, remove and save again, with every earlier request arriving once more at each step (Q10)."""

    def now() -> dict | None:
        return _detail(api, booked[0])["trip"]["hotel_cancellation"]

    first = _saved(api, booked)
    edited = _saved(api, booked, date="2027-09-21", revision=first["revision"])
    assert _save(api, booked).status_code == 409
    assert _remove(api, booked, first).status_code == 409
    assert now() == edited

    assert _remove(api, booked, edited).status_code == 204
    assert _remove(api, booked, edited).status_code == 204
    assert _save(api, booked).status_code == 409
    assert _save(api, booked, date="2027-09-21", revision=first["revision"]).status_code == 409
    # An edit and an opt-in made from what was on screen just before the removal.
    assert _save(api, booked, date="2027-09-22", revision=edited["revision"]).status_code == 409
    assert _save(api, booked, date="2027-09-21", revision=edited["revision"]).status_code == 409
    assert now() is None

    [purchase] = _detail(api, booked[0])["trip"]["purchases"]
    assert purchase["cancellation_revision"] != edited["revision"]
    again = _saved(api, booked, date="2027-09-25", revision=purchase["cancellation_revision"])
    assert _remove(api, booked, edited).status_code == 409
    assert _save(api, booked).status_code == 409
    assert now() == again
    assert len(_due(again)) == 2


async def test_removing_says_which_one(api, booked):  # noqa: F811
    _saved(api, booked)
    trip_id, purchase_id = booked
    assert api.delete(f"/v1/trips/{trip_id}/purchases/{purchase_id}/cancellation").status_code == 422
    assert _detail(api, trip_id)["trip"]["hotel_cancellation"] is not None


async def test_removing_it_stops_the_reminders(api, booked, test_session):  # noqa: F811
    saved = _saved(api, booked)
    assert _remove(api, booked, saved).status_code == 204
    assert (await test_session.execute(select(CancellationReminder))).first() is None
    assert (await test_session.execute(select(HotelCancellation))).first() is None


async def test_undoing_the_purchase_hides_the_deadline(api, booked):  # noqa: F811
    _saved(api, booked)
    assert _undo(api, *booked).status_code == 204
    assert _detail(api, booked[0])["trip"]["hotel_cancellation"] is None
    assert _save(api, booked).status_code == 404


async def test_only_a_hotel_has_one(api, booked):  # noqa: F811
    flights = _bought(api, booked[0], "flight")["id"]
    assert _save(api, (booked[0], flights)).status_code == 404


async def test_someone_else_cannot_touch_it(api, booked, test_session):  # noqa: F811
    saved = _saved(api, booked)
    _authorize_client(api, await _create_user(test_session, email="other@example.com"))
    assert _save(api, booked).status_code == 404
    assert _remove(api, booked, saved).status_code == 404


async def _mark_with(api, test_session, email: str, kind: str = "hotel", **changes):  # noqa: F811
    """Mark a side as bought with its deadline in the same request."""
    await set_feature_flag(test_session, FeatureFlags.HOTEL_CANCELLATION_REMINDERS, True)
    trip_id = await _trip(api, test_session, email)
    return trip_id, _mark(api, trip_id, kind, cancellation=BERLIN | {"date": SOON} | changes)


async def test_a_purchase_and_its_deadline_are_saved_as_one(api, test_session):  # noqa: F811
    trip_id, response = await _mark_with(api, test_session, "together@example.com")
    assert response.status_code == 201, response.text
    purchase = response.json()["data"]
    saved = _detail(api, trip_id)["trip"]["hotel_cancellation"]
    assert saved["purchase_id"] == purchase["id"]
    assert saved["revision"] == purchase["cancellation_revision"]
    assert [hours for hours, _ in _due(saved)] == [72, 24]
    # An edit goes on from there.
    assert _saved(api, (trip_id, purchase["id"]), date=SOON, remind=False, revision=saved["revision"])["reminders"] == []
    # Changing something else about the trip answers with it too.
    renamed = api.patch(f"/v1/trips/{trip_id}", json={"name": "Munich again"}).json()["data"]
    assert renamed["hotel_cancellation"]["purchase_id"] == purchase["id"]


@pytest.mark.parametrize(
    ("changes", "why"),
    [
        ({"date": "2027-03-28", "time": "02:30"}, "local-time-skipped"),
        ({"date": "2027-10-31", "time": "02:30"}, "local-time-repeated"),
        ({"date": "2026-09-18"}, "cutoff-passed"),
    ],
)
async def test_a_refused_deadline_leaves_the_hotel_tracked(api, test_session, changes, why):  # noqa: F811
    trip_id, response = await _mark_with(api, test_session, "refused@example.com", **changes)
    assert (response.status_code, response.json()["type"].rsplit("/", 1)[-1]) == (422, why)
    trip = _detail(api, trip_id)["trip"]
    assert (trip["purchases"], trip["track_hotels"], trip["hotel_cancellation"]) == ([], True, None)


async def test_flights_have_no_deadline(api, test_session):  # noqa: F811
    _, response = await _mark_with(api, test_session, "flights@example.com", kind="flight")
    assert response.status_code == 422


async def test_the_trip_says_how_a_reminder_would_arrive(api, booked, test_session):  # noqa: F811
    await set_feature_flag(test_session, FeatureFlags.EMAIL_NOTIFICATIONS, True)
    assert _detail(api, booked[0])["trip"]["reminder_channels"] == ["email"]
    await set_feature_flag(test_session, FeatureFlags.EMAIL_NOTIFICATIONS, False)
    assert _detail(api, booked[0])["trip"]["reminder_channels"] == []


async def test_with_the_flag_off_none_is_added_and_a_saved_one_can_still_change(api, booked, test_session):  # noqa: F811
    await set_feature_flag(test_session, FeatureFlags.HOTEL_CANCELLATION_REMINDERS, False)
    response = _save(api, booked)
    assert (response.status_code, response.json()["type"].rsplit("/", 1)[-1]) == (409, "cancellation-reminders-off")

    await set_feature_flag(test_session, FeatureFlags.HOTEL_CANCELLATION_REMINDERS, True)
    first = _saved(api, booked)
    await set_feature_flag(test_session, FeatureFlags.HOTEL_CANCELLATION_REMINDERS, False)
    moved = _saved(api, booked, date="2027-09-20", revision=first["revision"])
    assert _remove(api, booked, moved).status_code == 204


@pytest.mark.parametrize(
    ("zone", "local", "which", "words"),
    [
        ("Europe/Berlin", datetime(2027, 9, 18, 18), None, "Sat, Sep 18 at 6:00 PM, Berlin time"),
        ("America/Argentina/Buenos_Aires", datetime(2027, 9, 8, 0, 5), None, "Wed, Sep 8 at 12:05 AM, Buenos Aires time"),
        ("UTC", datetime(2027, 9, 8, 12), None, "Wed, Sep 8 at 12:00 PM, UTC"),
        ("Europe/Berlin", datetime(2027, 10, 31, 2, 30), "second", "Sun, Oct 31 at 2:30 AM (CET), Berlin time"),
    ],
)
def test_the_deadline_in_words(zone, local, which, words):
    at, _ = service.cutoff_moment(local, zone, which)
    row = HotelCancellation(
        trip_id=uuid.uuid4(), purchase_id=uuid.uuid4(), cutoff_local=local, time_zone=zone,
        repeated_time=which, cutoff_at=at, remind=True,
    )  # fmt: skip
    assert service.cutoff_words(row) == words


def test_the_dates_above_are_still_allowed():
    """They are fixed, and a save takes no date over three years off or before 2020."""
    assert date(2020, 1, 1) < date(2028, 3, 26) < date.today() + timedelta(days=3 * 365)
