"""The Book step: who sells a trip now, and the page that hands a browser to the seller."""

import html
import logging
import secrets
import uuid
from urllib.parse import parse_qsl

from fastapi import APIRouter, Depends
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from app.core import spend
from app.core.constants import MOCK_SOURCE
from app.core.errors import AlreadyBought, FeatureDisabled, NotPricedYet, SideNotTracked
from app.db.deps import get_db
from app.models.price_snapshot import PriceSnapshot
from app.models.trip_prefs import TripHotelPrefs
from app.routers.account import require_open_account
from app.routers.auth import UserResponse, get_current_user
from app.routers.trips import _owned_trip, trip_detail_response
from app.schemas.base import APIResponse
from app.schemas.booking import BookingOptions, BookingRequest
from app.schemas.trip import TripDetailResponse
from app.services import accounts, guards
from app.services.booking import booking_options, find_link
from app.services.trip_legs import stay_dates

logger = logging.getLogger(__name__)

router = APIRouter(tags=["booking"])


async def _hotels_from_searchapi(db: AsyncSession, detail: TripDetailResponse) -> bool:
    """Whether the newest check's hotels carry SearchApi's ids, which the sellers are asked for by."""
    if not detail.price_history:
        return False
    newest = await db.get(PriceSnapshot, detail.price_history[0].id)
    hotels = (newest.raw_data or {}).get("hotels") if newest is not None else None
    return isinstance(hotels, dict) and hotels.get("provider") in ("searchapi", MOCK_SOURCE)


@router.post(
    "/v1/trips/{trip_id}/booking-options",
    response_model=APIResponse[BookingOptions],
    dependencies=[Depends(require_open_account)],
)
async def list_booking_options(
    trip_id: uuid.UUID,
    payload: BookingRequest,
    db: AsyncSession = Depends(get_db),
    current_user: UserResponse = Depends(get_current_user),
):
    """Who sells the trip's flights or hotel right now, each with a link to the seller's own page."""
    trip = await _owned_trip(db, trip_id, current_user)
    detail, _ = await trip_detail_response(db, trip)
    if any(purchase.kind == payload.kind for purchase in detail.trip.purchases):
        raise AlreadyBought()
    if not (trip.track_flights if payload.kind == "flight" else trip.track_hotels):
        raise SideNotTracked()
    if payload.kind == "hotel" and not await _hotels_from_searchapi(db, detail):
        raise NotPricedYet()
    prefs = (await db.execute(select(TripHotelPrefs).where(TripHotelPrefs.trip_id == trip.id))).scalars().first()
    subject = await accounts.billing_subject(db, current_user.id, current_user.email)

    async def before_search() -> None:
        try:
            await guards.require_manual_refresh(db, subject)
        except FeatureDisabled as exc:
            raise FeatureDisabled("Looking up sellers is turned off right now.") from exc
        await db.commit()  # A search takes seconds: give the connection back first.

    with spend.bill_to(subject):
        found = await booking_options(
            detail,
            payload.kind,
            stay=stay_dates(trip, prefs),
            before_search=before_search,
        )
    return APIResponse(data=found)


_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>{title}</title>
<style nonce="{nonce}">
body {{ font: 600 17px/1.5 system-ui, sans-serif; margin: 20vh auto 0; max-width: 22rem; padding: 0 16px; text-align: center; }}
button {{ font: inherit; min-height: 44px; padding: 8px 18px; }}
</style>
</head>
<body>{body}</body>
</html>"""


def _page(title: str, body: str, *, nonce: str, status: int = 200, extra: str = "") -> HTMLResponse:
    return HTMLResponse(
        _PAGE.format(title=title, body=body, nonce=nonce),
        status_code=status,
        headers={
            "Content-Security-Policy": (
                f"default-src 'none'; style-src 'nonce-{nonce}'; {extra}frame-ancestors 'none'; base-uri 'none'"
            ),
            "Cache-Control": "no-store",
        },
    )


@router.get("/v1/book/{link_id}", include_in_schema=False)
async def open_seller(link_id: str) -> Response:
    """Send the browser on to the seller. Reached from a plain link, so it has no sign-in."""
    nonce = secrets.token_urlsafe(16)
    try:
        link = await find_link(link_id)
    except (RedisError, OSError):
        return _page(
            "Try again shortly", "<p>We can't open this link right now. Try again shortly.</p>", nonce=nonce, status=503
        )
    if link is None:
        return _page(
            "Link expired",
            "<p>This booking link has expired. Go back to your trip and open Book again.</p>",
            nonce=nonce,
            status=404,
        )
    logger.info("Opened a seller", extra={"event": "booking.link.opened", "form": link.form is not None})
    if link.form is None:
        return RedirectResponse(link.url, status_code=302, headers={"Cache-Control": "no-store"})
    fields = "".join(
        f'<input type="hidden" name="{html.escape(name)}" value="{html.escape(value)}">'
        for name, value in parse_qsl(link.form, keep_blank_values=True)
    )
    body = (
        f'<form method="post" action="{html.escape(link.url)}">{fields}'
        "<p>Opening the seller's page.</p><button>Continue</button></form>"
        f'<script nonce="{nonce}">document.forms[0].submit()</script>'
    )
    return _page(
        "Opening the seller",
        body,
        nonce=nonce,
        # Not only Google: a browser also checks where the form's answer redirects, which is the seller.
        extra=f"script-src 'nonce-{nonce}'; form-action https:; ",
    )
