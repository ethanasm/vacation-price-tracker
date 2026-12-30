"""Tests for daily digest email rendering."""

import html as html_lib
import re
from decimal import Decimal
from pathlib import Path

import pytest
from app.services import email_render
from app.services.email_render import DigestTrip, render_daily_digest, render_health_digest
from markupsafe import escape


def _checks(*statuses: str):
    return [
        {"name": f"check_{i}", "status": s, "summary": f"summary {i}", "detail": None}
        for i, s in enumerate(statuses)
    ]


def test_render_health_digest_ok_subject():
    subject, html = render_health_digest(
        status="ok",
        checks=_checks("ok", "ok"),
        flags=[{"name": "email_notifications", "description": "x", "enabled": True}],
        run_at="2026-06-24 07:00 UTC",
        app_url="https://app.test",
    )
    assert subject == "[VPT health] OK"
    assert "check_0" in html
    assert "email_notifications" in html


def test_render_health_digest_fail_subject_counts():
    subject, _ = render_health_digest(
        status="fail",
        checks=_checks("ok", "fail", "fail"),
        flags=[],
        run_at="now",
        app_url="",
    )
    assert subject == "[VPT health] FAIL — 2 failing checks"


def test_render_health_digest_warn_singular():
    subject, _ = render_health_digest(
        status="warn", checks=_checks("ok", "warn"), flags=[], run_at="now", app_url=""
    )
    assert subject == "[VPT health] WARN — 1 warning"


def test_render_health_digest_unknown():
    subject, _ = render_health_digest(
        status="unknown", checks=_checks("unknown"), flags=[], run_at="now", app_url=""
    )
    assert subject == "[VPT health] UNKNOWN — checks unavailable"


def _trip(name: str = "Maui Getaway") -> DigestTrip:
    return {
        "name": name,
        "old_price": Decimal("2500.00"),
        "new_price": Decimal("1900.00"),
        "threshold_value": Decimal("2000.00"),
        "threshold_label": "Trip total",
        "trip_url": "https://app.test/trips/abc",
    }


def test_render_single_trip_subject_and_body():
    subject, html = render_daily_digest(
        trips=[_trip()],
        app_url="https://app.test",
        unsubscribe_url="https://app.test/v1/notifications/unsubscribe?token=tok",
        physical_address="1 Test St",
    )

    assert subject == "Price drop: Maui Getaway"
    assert "Maui Getaway" in html
    assert "$1,900.00" in html
    assert "$2,500.00" in html
    assert "https://app.test/trips/abc" in html
    assert "unsubscribe?token=tok" in html
    assert "1 Test St" in html


def test_render_multiple_trips_subject():
    subject, html = render_daily_digest(
        trips=[_trip("Maui"), _trip("Tokyo")],
        app_url="https://app.test",
        unsubscribe_url="https://app.test/u",
        physical_address="",
    )

    assert subject == "Price drops on 2 of your trips"
    assert "Maui" in html and "Tokyo" in html


def test_render_handles_missing_old_price_and_threshold():
    trip = _trip()
    trip["old_price"] = None
    trip["threshold_value"] = None
    _, html = render_daily_digest(
        trips=[trip],
        app_url="https://app.test",
        unsubscribe_url="https://app.test/u",
        physical_address="",
    )

    # Em dash rendered for the missing previous price; no per-trip threshold line.
    assert "&#8212;" in html or "—" in html
    assert "Trip total alert:" not in html


def test_render_daily_digest_shows_the_threshold_note_under_the_target():
    note = "Watching hotels under $1,400: your $2,000 trip budget minus the $600 you paid for flights."
    trip = {**_trip(), "threshold_label": "Hotel", "threshold_value": Decimal("1400"), "threshold_note": note}

    _, html = render_daily_digest(
        trips=[trip], app_url="https://app.test", unsubscribe_url="https://u.test", physical_address=""
    )

    assert html.index("Hotel alert: below $1,400.00") < html.index(note)


def test_render_daily_digest_without_a_note_has_no_note_line():
    _, html = render_daily_digest(
        trips=[_trip()], app_url="https://app.test", unsubscribe_url="https://u.test", physical_address=""
    )
    assert "Watching" not in html


# Wayfinding restyle: the sign-yellow band is present and no colour from the
# previous palette survives in either template.
_OLD_PALETTE = (
    "#f4f4f7",
    "#1a1a2e",
    "#1db954",
    "#e5e5ef",
    "#9aa0b4",
    "#6b7280",
    "#4b5563",
    "#f59e0b",
    "#e5484d",
    "#eee;",
)


def _assert_wayfinding(html: str) -> None:
    assert "#FFCE00" in html
    lowered = html.lower()
    for hex_value in _OLD_PALETTE:
        assert hex_value not in lowered, hex_value


def test_daily_digest_uses_wayfinding_palette_and_keeps_links_and_numbers():
    trip = {**_trip(), "threshold_note": "Note text"}
    _, html = render_daily_digest(
        trips=[trip, _trip("Tokyo")],
        app_url="https://app.test/dash",
        unsubscribe_url="https://app.test/u?token=tok",
        physical_address="1 Test St",
    )

    _assert_wayfinding(html)
    assert "font-family:Arial" in html
    assert "#00794F" in html  # go green on the new price
    for expected in (
        'href="https://app.test/trips/abc"',
        'href="https://app.test/dash"',
        'href="https://app.test/u?token=tok"',
        "$2,500.00",
        "$1,900.00",
        "Trip total alert: below $2,000.00",
        "Note text",
        "2 of your tracked trips",
        "1 Test St",
    ):
        assert expected in html, expected


def test_health_digest_uses_wayfinding_palette_and_keeps_content():
    _, html = render_health_digest(
        status="warn",
        checks=_checks("ok", "warn", "fail", "bogus"),
        flags=[{"name": "beta_optimizer", "description": "x", "enabled": False}],
        run_at="2026-06-24 07:00 UTC",
        app_url="https://app.test",
    )

    _assert_wayfinding(html)
    # go / hold / stop / muted status fills
    for colour in ("#00794F", "#C2410C", "#B3261E", "#555B66"):
        assert colour in html, colour
    for expected in (
        'href="https://app.test"',
        "2026-06-24 07:00 UTC",
        "summary 3",
        "check_3",
        "beta_optimizer: <strong>off</strong>",
    ):
        assert expected in html, expected
    # An unrecognised check status falls back to the muted UNKNOWN chip.
    assert html.count("wf-st-unknown") == 2  # the bogus check's chip + its dark-mode rule
    assert ">UNKNOWN</span>" in html


def _visible_text(html: str) -> str:
    """Rendered copy a reader sees: no head, comments or tags, whitespace collapsed."""
    html = re.sub(r"(?s)<head>.*?</head>|<!--.*?-->", "", html)
    return re.sub(r"\s+", " ", html_lib.unescape(re.sub(r"<[^>]+>", " ", html))).strip()


def test_daily_digest_copy_is_unchanged_by_the_restyle():
    _, html = render_daily_digest(
        trips=[{**_trip(), "threshold_note": "Note"}],
        app_url="https://app.test",
        unsubscribe_url="https://u.test",
        physical_address="1 St",
    )
    assert _visible_text(html) == (
        "Good news — prices dropped One of your tracked trips set off its price alert: "
        "Maui Getaway $2,500.00 → $1,900.00 Trip total alert: below $2,000.00 Note "
        "View your dashboard You're receiving this because you set a price alert in "
        "Vacation Price Tracker. Unsubscribe from these emails . 1 St"
    )


def test_health_digest_copy_is_unchanged_by_the_restyle():
    _, html = render_health_digest(
        status="warn",
        checks=_checks("ok", "bogus"),
        flags=[{"name": "f", "description": "", "enabled": True}],
        run_at="now",
        app_url="https://app.test",
    )
    assert _visible_text(html) == (
        "Vacation Price Tracker — WARN now OK check_0 summary 0 UNKNOWN check_1 summary 1 "
        "Feature flags f: on Open dashboard · Automated system-health digest."
    )


# Templates are named ``*.html.j2``; ``select_autoescape(["html"])`` matches by
# the final extension, so they once rendered with autoescape off and a trip
# named ``<script>…`` reached the email as live markup.
_PAYLOADS = ("<script>x</script>", '"><img src=x>')


def _assert_escaped(html: str, payload: str) -> None:
    assert payload not in html
    assert str(escape(payload)) in html


def test_daily_digest_escapes_user_controlled_text():
    for payload in _PAYLOADS:
        trip = {
            **_trip(payload),
            "threshold_label": payload,
            "threshold_note": payload,
            "trip_url": f"https://app.test/trips/{payload}",
        }
        subject, html = render_daily_digest(
            trips=[trip],
            app_url=f"https://app.test/{payload}",
            unsubscribe_url=f"https://u.test/{payload}",
            physical_address=payload,
        )
        _assert_escaped(html, payload)
        assert "<img" not in html
        assert "<script" not in html
        # The subject is a plain-text header: it must not be HTML-escaped.
        assert subject == f"Price drop: {payload}"
        assert "&amp;" not in subject and "&lt;" not in subject


def test_health_digest_escapes_check_and_flag_text():
    for payload in _PAYLOADS:
        subject, html = render_health_digest(
            status="fail",
            checks=[{"name": payload, "status": "fail", "summary": payload, "detail": None}],
            flags=[{"name": payload, "description": payload, "enabled": True}],
            run_at=payload,
            app_url=f"https://app.test/{payload}",
        )
        _assert_escaped(html, payload)
        assert "<img" not in html
        assert "<script" not in html
        assert subject == "[VPT health] FAIL — 1 failing check"


def test_ampersands_in_text_are_escaped_once():
    subject, html = render_daily_digest(
        trips=[_trip("Rock & Roll")],
        app_url="https://app.test",
        unsubscribe_url="https://u.test/u?token=a&x=1",
        physical_address="",
    )
    assert subject == "Price drop: Rock & Roll"
    assert "Rock &amp; Roll" in html
    assert "&amp;amp;" not in html
    assert 'href="https://u.test/u?token=a&amp;x=1"' in html


def test_autoescape_is_on_for_html_templates_whatever_their_extension():
    from app.services.email_render import _env

    assert _env.autoescape("daily_digest.html.j2") is True
    assert _env.autoescape("x.html") is True
    # A plain-text template stays unescaped: no "&amp;" in text emails.
    assert _env.autoescape("daily_digest.txt.j2") is False
    assert _env.autoescape("A.HTML.J2") is True
    assert _env.autoescape("welcome.j2") is True
    assert _env.from_string("{{ v }}").render(v="a & b") == "a &amp; b"


def test_every_shipped_html_template_autoescapes():
    from app.services.email_render import _TEMPLATE_DIR, _env

    names = [p.name for p in _TEMPLATE_DIR.iterdir() if p.is_file()]
    assert names
    for name in names:
        assert _env.autoescape(name) is (not name.endswith(".txt.j2")), name


# Tags, attributes and styles that make a mail app fetch something.
_FETCHES = re.compile(
    r"<(?:link|img|script|iframe)\b|\b(?:src|srcset|background|poster)\s*=|@import|url\(", re.IGNORECASE
)


@pytest.mark.parametrize(
    "markup",
    ['<table background="https://x.test/a.png">', '<v:fill src="https://x.test/a.png">', '<link href="https://x.test">'],
)
def test_the_fetch_pattern_catches_remote_pictures_and_fonts(markup: str):
    assert _FETCHES.search(markup)


def test_no_email_loads_anything_from_another_site():
    """Opening an email must not tell a font or image host who read it."""
    templates = sorted((Path(email_render.__file__).parents[1] / "templates" / "email").glob("*.html.j2"))
    assert templates
    for template in templates:
        assert _FETCHES.findall(template.read_text()) == [], template.name
