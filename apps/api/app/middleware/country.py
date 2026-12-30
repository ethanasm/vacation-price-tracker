"""Where a request comes from, as Cloudflare sees it."""

from __future__ import annotations

from fastapi import Request


def visitor_country(request: Request) -> str | None:
    """The visitor's country (``DE``), or None without Cloudflare. It picks the currency and whether the website sells.

    Someone can hide it with a VPN. The billing address is looked at after paying.
    """
    return request.headers.get("CF-IPCountry")
