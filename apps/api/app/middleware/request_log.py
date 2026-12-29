"""One ``http.request`` log line per API request, for the traffic charts.

Showbook logs the same event, so the shared dashboard charts requests, failure
rate and latency for both apps. ``route`` is the path template, never the path
or query the client sent: those carry trip ids and tokens, and would make every
URL its own series.
"""

from __future__ import annotations

import logging
import time

from fastapi import Request
from fastapi.routing import iter_route_contexts
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.middleware.rate_limit import _extract_user_id_from_token

logger = logging.getLogger(__name__)

#: Probes, called every few minutes by Docker and the uptime checks.
SKIP_PATHS = frozenset({"/health", "/ready", "/v1/ready"})

#: ``route`` for a path no route matches (a bot scan, say).
UNMATCHED_ROUTE = "unmatched"


def _route_template(scope: Scope) -> str:
    """The matched route's template, looked up when a middleware answered before routing."""
    path = getattr(scope.get("route"), "path", None)
    if path:
        return path
    # ``app.routes`` holds included routers, not their routes, so walk the flat list.
    wrong_method = None
    for route in iter_route_contexts(scope["app"].routes):
        if not route.path or not route.path_regex.match(scope["path"]):
            continue
        if scope["method"] in (route.methods or ()):
            return route.path
        wrong_method = wrong_method or route.path
    return wrong_method or UNMATCHED_ROUTE


class RequestLogMiddleware:
    """Logs method, route, status, duration and user once the response starts.

    ``duration_ms`` runs to the response's first bytes, not its last: a live
    update stream stays open for minutes and would drown the latency figures.
    An unhandled exception is logged as the 500 the outer handler answers with.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] == "OPTIONS" or scope["path"] in SKIP_PATHS:
            await self.app(scope, receive, send)
            return

        started = time.perf_counter()
        logged = False

        def log(status: int) -> None:
            nonlocal logged
            logged = True
            extra = {
                "event": "http.request",
                "method": scope["method"],
                "route": _route_template(scope),
                "status": status,
                "duration_ms": round((time.perf_counter() - started) * 1000),
            }
            user_id = _extract_user_id_from_token(Request(scope))
            if user_id:
                extra["user_id"] = user_id
            logger.info("API request", extra=extra)

        async def send_and_log(message: Message) -> None:
            if message["type"] == "http.response.start" and not logged:
                log(message["status"])
            await send(message)

        try:
            await self.app(scope, receive, send_and_log)
        except Exception:
            if not logged:
                log(500)
            raise
