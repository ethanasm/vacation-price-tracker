"""Render transactional emails from Jinja2 templates.

Templates live in ``apps/api/app/templates/email``. The loader resolves that
directory relative to this module (never the CWD) so it works identically when
imported by the API and by the Temporal worker, whose working directory differs.
"""

from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import NotRequired, TypedDict

from jinja2 import Environment, FileSystemLoader, select_autoescape

_TEMPLATE_DIR = Path(__file__).resolve().parent.parent / "templates" / "email"

# Templates are named ``*.html.j2``. ``select_autoescape`` matches the final
# extension only, so ``["html", "xml"]`` left them unescaped: user-controlled
# text (a trip name) reached the email as live markup. Escape by default and
# make plain text the exception, matched after stripping a trailing ``.j2``,
# so an HTML template can't opt out by its name and a ``*.txt.j2`` stays raw.
_select = select_autoescape(enabled_extensions=(), disabled_extensions=("txt",), default_for_string=True, default=True)


def _autoescape(template_name: str | None) -> bool:
    if template_name is not None and template_name.lower().endswith(".j2"):
        template_name = template_name[: -len(".j2")]
    return _select(template_name)


_env = Environment(
    loader=FileSystemLoader(str(_TEMPLATE_DIR)),
    autoescape=_autoescape,
)


class DigestTrip(TypedDict):
    """One triggered trip shown in a digest email."""

    name: str
    old_price: Decimal | None
    new_price: Decimal
    threshold_value: Decimal | None
    threshold_label: str
    trip_url: str
    # What moved the total, or why a converted threshold applies (a side of the
    # trip is bought): rendered verbatim under the threshold line.
    threshold_note: NotRequired[str | None]


def _format_price(value: Decimal | None) -> str:
    if value is None:
        return "—"
    return f"${value:,.2f}"


def render_daily_digest(
    *,
    trips: list[DigestTrip],
    app_url: str,
    unsubscribe_url: str,
    physical_address: str,
) -> tuple[str, str]:
    """Render the daily digest. Returns ``(subject, html)``."""
    count = len(trips)
    if count == 1:
        subject = f"Price drop: {trips[0]['name']}"
    else:
        subject = f"Price drops on {count} of your trips"

    template = _env.get_template("daily_digest.html.j2")
    html = template.render(
        trips=trips,
        app_url=app_url,
        unsubscribe_url=unsubscribe_url,
        physical_address=physical_address,
        format_price=_format_price,
    )
    return subject, html


class CheckResult(TypedDict):
    """One health check's outcome (mirrors showbook's CheckResult)."""

    name: str
    status: str  # "ok" | "warn" | "fail" | "unknown"
    summary: str
    detail: dict | None
    #: What to log instead of ``summary`` when the summary names users. The
    #: email goes to admins only; logs should carry ids, not addresses.
    log_summary: NotRequired[str]
    #: How soon someone should look, for the log line: "urgent" or "action".
    alert: NotRequired[str]


class FlagState(TypedDict):
    name: str
    description: str
    enabled: bool


def render_health_digest(
    *,
    status: str,
    checks: list[CheckResult],
    flags: list[FlagState],
    run_at: str,
    app_url: str,
) -> tuple[str, str]:
    """Render the system-health digest. Returns ``(subject, html)``.

    Subject mirrors showbook's ``formatSubject``.
    """
    fail = sum(1 for c in checks if c["status"] == "fail")
    warn = sum(1 for c in checks if c["status"] == "warn")
    if status == "fail":
        subject = f"[VPT health] FAIL — {fail} failing check{'' if fail == 1 else 's'}"
    elif status == "warn":
        subject = f"[VPT health] WARN — {warn} warning{'' if warn == 1 else 's'}"
    elif status == "unknown":
        subject = "[VPT health] UNKNOWN — checks unavailable"
    else:
        subject = "[VPT health] OK"

    template = _env.get_template("health_digest.html.j2")
    html = template.render(
        status=status,
        checks=checks,
        flags=flags,
        run_at=run_at,
        app_url=app_url,
    )
    return subject, html


def render_withdrawal(*, at: datetime, refunded: bool, site: str) -> str:
    """The proof EU and UK law asks for: what was withdrawn from, and when. ``at`` is in UTC."""
    template = _env.get_template("withdrawal.html.j2")
    return template.render(at=f"{at:%B} {at.day}, {at:%Y} at {at:%H:%M} UTC", refunded=refunded, site=site)


def render_cancellation_reminder(
    *, hotel: str, trip: str, cutoff: str, trip_url: str, unsubscribe_url: str, physical_address: str
) -> tuple[str, str]:
    """A booked hotel's cancellation reminder. Returns ``(subject, html)``.

    Says when the deadline is and never how long is left: a retry has to send the same
    words, and a late one would be wrong about the time left.
    """
    html = _env.get_template("cancellation_reminder.html.j2").render(
        hotel=hotel,
        trip=trip,
        cutoff=cutoff,
        trip_url=trip_url,
        unsubscribe_url=unsubscribe_url,
        physical_address=physical_address,
    )
    return f"Free cancellation ends {cutoff}", html
