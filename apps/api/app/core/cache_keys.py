"""Redis cache key patterns for the application."""


class CacheKeys:
    """Centralized Redis key management."""

    # Idempotency keys for preventing duplicate requests
    @staticmethod
    def idempotency(key: str) -> str:
        """Key for idempotency token storage (24hr TTL)."""
        return f"idempotency:{key}"

    # User session management
    @staticmethod
    def user_session(user_id: str) -> str:
        """Key for user session data."""
        return f"session:{user_id}"

    @staticmethod
    def refresh_token(user_id: str, jti: str | None = None) -> str:
        """Key for refresh token storage.

        Keyed per-session by the token's ``jti`` so concurrent sessions (web +
        mobile) don't rotate each other out. ``jti=None`` is the legacy
        per-user key, still honored for tokens minted before jti existed.
        """
        if jti:
            return f"refresh_token:{user_id}:{jti}"
        return f"refresh_token:{user_id}"

    @staticmethod
    def refresh_token_grace(user_id: str, jti: str | None = None) -> str:
        """Key for the post-rotation grace record of a refresh token.

        Written when a refresh token is rotated; maps the retired token to its
        replacement for a short window so a client whose connection dropped
        after the server rotated (but before the response arrived) can retry
        the same token and recover the replacement instead of being signed out.
        Mirrors :meth:`refresh_token`'s jti/legacy keying.
        """
        if jti:
            return f"refresh_token_grace:{user_id}:{jti}"
        return f"refresh_token_grace:{user_id}"

    @staticmethod
    def refresh_lock(user_id: str) -> str:
        """Key for refresh-all lock per user."""
        return f"refresh:lock:{user_id}"

    @staticmethod
    def trip_refresh_lock(trip_id: str) -> str:
        """Key for single-trip refresh lock."""
        return f"refresh:trip_lock:{trip_id}"

    @staticmethod
    def billing_lock(user_id: str) -> str:
        """Key held while one of the account's payment requests runs."""
        return f"billing:lock:{user_id}"

    # Rate limiting
    @staticmethod
    def rate_limit(user_id: str, resource: str) -> str:
        """Key for rate limit tracking (e.g., resource='api', 'price_check')."""
        return f"rate_limit:{user_id}:{resource}"

    # Cost / abuse ceilings (per-user daily quota + global daily budget guard)
    @staticmethod
    def daily_quota(identifier: str, resource: str, day: str) -> str:
        """Per-user daily quota counter. day=YYYYMMDD (UTC); auto-expires at midnight."""
        return f"daily_quota:{identifier}:{resource}:{day}"

    @staticmethod
    def global_budget(metric: str, day: str) -> str:
        """Global per-UTC-day spend counter. metric is a counter name, such as 'searchapi_searches'."""
        return f"global_budget:{metric}:{day}"

    @staticmethod
    def route_insights(query_digest: str) -> str:
        """Google's route price insights for one flight query (route, dates, party, filters)."""
        return f"insights:route:{query_digest}"

    # What SearchApi answered, per ticket search (app.services.flight_memory)
    @staticmethod
    def flight_answer(search: str, kind: str, flights: str) -> str:
        """One recent flight list, or one list of sellers."""
        return f"flights:answer:{search}:{kind}:{flights}"

    @staticmethod
    def flight_tokens(search: str, flights: str) -> str:
        """The tokens of one list, the one after ``flights``: each listed flight to what asks for more about it."""
        return f"flights:tokens:{search}:{flights}"

    @staticmethod
    def checks_skipped(day: str) -> str:
        """Set of trip ids whose check a search limit left out on one UTC day."""
        return f"checks:skipped:{day}"

    @staticmethod
    def searchapi_reading() -> str:
        """SearchApi's own count and ours when the two were last compared."""
        return "searchapi:reading"

    @staticmethod
    def allowance(user_id: str, period: str, api: str) -> str:
        """What a user's plan has paid for since ``period`` began, in USD millionths."""
        return f"spend:allowance:{user_id}:{period}:{api}"

    @staticmethod
    def spend_ledger(day: str) -> str:
        """Sorted set of user id to paid spend (USD millionths) for one UTC day. Reporting only."""
        return f"spend:ledger:{day}"

    @staticmethod
    def spend_capped(day: str) -> str:
        """Set of user ids refused at their daily dollar cap on one UTC day."""
        return f"spend:capped:{day}"

    # Outside account limits (app.core.limits). period is "2026-12-29" or "2026-12".
    @staticmethod
    def limit_used(period: str) -> str:
        """Hash of limit name to use in one period. Reporting only."""
        return f"limits:used:{period}"

    @staticmethod
    def limit_cap(period: str) -> str:
        """Hash of limit name to its cap in one period."""
        return f"limits:cap:{period}"

    @staticmethod
    def limit_logged(period: str) -> str:
        """Set of the limit lines already logged in one period."""
        return f"limits:logged:{period}"

    # The Book step
    @staticmethod
    def booking_options(trip_id: str, kind: str, digest: str) -> str:
        """Who sells a trip's flights or hotel now, by what was asked."""
        return f"booking:options:{trip_id}:{kind}:{digest}"

    @staticmethod
    def booking_link(link_id: str) -> str:
        """Where one seller's Book button leads."""
        return f"booking:link:{link_id}"

    # Home page insights
    @staticmethod
    def insights_memo(trip_id: str, removed_digest: str) -> str:
        """Hash of a trip's per-snapshot side prices and search signatures, by removed offers."""
        # v2: values carry the flight basis key.
        return f"insights:memo:v2:{trip_id}:{removed_digest}"

    @staticmethod
    def insights_card(trip_id: str, fingerprint: str) -> str:
        """One trip's cached insight card, keyed by everything the card depends on."""
        return f"insights:card:{trip_id}:{fingerprint}"

    @staticmethod
    def insights_summary(user_id: str, facts_hash: str) -> str:
        """A user's cached insights summary, keyed by the hash of the facts it was written from."""
        return f"insights:summary:{user_id}:{facts_hash}"


class CacheTTL:
    """Centralized TTL constants (in seconds)."""

    IDEMPOTENCY = 86400  # 24 hours
    SESSION = 3600  # 1 hour
    # Refresh-token TTL lives on settings.refresh_token_expire_seconds so the
    # Redis TTL always matches the JWT exp and cookie max_age.
    # Post-rotation grace: how long a rotated-out refresh token may still be
    # replayed to recover its replacement. Long enough to cover a mobile client
    # that lost connectivity mid-refresh and retries when the app is reopened
    # (the observed prod outage gap was ~27 minutes). Replay only re-yields the
    # already-issued replacement and only while that replacement is still the
    # live, unused session token — logout or any forward rotation kills it —
    # so the longer window does not extend a dead session's life.
    REFRESH_TOKEN_GRACE = 3600  # 1 hour
    RATE_LIMIT = 60  # 1 minute window (for per-minute rate limiting)
    REFRESH_LOCK = 1800  # 30 minutes; also the per-trip manual refresh cooldown
    BOOKING_OPTIONS = 600  # 10 minutes: prices are said to be from now
    BOOKING_NOTHING = 90  # Nothing for sale: asked again soon, but not on every tap
    BILLING_LOCK = 120  # Longer than the slowest payment request, which makes several calls of up to 15 s
    BOOKING_LOCK = 300  # One lookup at a time for the same flights or hotel; longer than a slow one
    BOOKING_LINK = 3600  # 1 hour: longer than the options, so a button on an open page works
    ROUTE_INSIGHTS = 86400  # 24 hours: Google's insights for a query change daily at most
    FLIGHT_ANSWER = 3600  # 1 hour: fares can move within minutes
    FLIGHT_TOKENS = 86400 * 3  # a day's check reuses the last one's; each check writes new ones
    SPEND_LEDGER = 86400 * 3  # yesterday's spend must outlive the next morning's summary
    LIMIT_USAGE = 86400 * 35  # a month's use must outlive its closing line on the 1st
    AUDIT_LOG_RETENTION = 86400 * 90  # 90 days
    DAILY_QUOTA_MIN_TTL = 60  # floor for the seconds-to-midnight day-bucket TTL
