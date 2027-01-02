from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        # A missing setting's error must not print the others' values: they are secrets.
        hide_input_in_errors=True,
        # Load env vars from real .env, then test overrides, then fall back to the example
        env_file=(".env", ".env.test", ".env.example"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",  # Ignore extra env vars not defined in the model
    )

    # Core
    project_name: str = "Vacation Price Tracker"
    environment: str = "development"
    frontend_url: str = "https://localhost:3000"
    backend_url: str = "https://localhost:8000"
    cors_allowed_origins: str = ""
    secret_key: str

    # Google OAuth
    google_client_id: str
    google_client_secret: str

    # Sign in with Apple. Off, with the button hidden, until the first three are
    # set. apple_private_key is the .p8 file as one line: base64 -w0 AuthKey_X.p8
    apple_team_id: str = ""
    apple_key_id: str = ""
    apple_private_key: str = ""
    apple_web_client_id: str = "me.ethanasm.vacation-price-tracker.web"
    apple_app_client_id: str = "me.ethanasm.vacation-price-tracker"

    # Payments. "off": nobody can pay. "test": Stripe's sandbox, never on the
    # public site. "live": real charges. Everything below is required with the
    # last two. The names are the same in all four apps that share the Stripe account.
    billing_mode: Literal["off", "test", "live"] = "off"
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    revenuecat_secret_key: str = ""
    # Not a secret: RevenueCat takes web purchases with it.
    revenuecat_stripe_public_key: str = ""
    revenuecat_webhook_auth: str = ""
    revenuecat_webhook_signing_secret: str = ""

    # Signing key for the short-lived OAuth `state`/`nonce` session cookie.
    # Falls back to `secret_key` when unset so existing deployments keep working,
    # but set it in prod: it keeps the OAuth store from sharing a key with the
    # access/refresh/unsubscribe JWTs.
    oauth_session_secret_key: str = ""
    # The cookie only has to survive the Google redirect round-trip. Starlette's
    # default is 14 days; 10 minutes is the actual requirement.
    oauth_session_max_age_seconds: int = 600

    # Sign-in allowlist (comma-separated). Both blank → open sign-up; if either
    # is set, the OAuth callback denies anyone not on the list.
    auth_allowed_emails: str = ""
    auth_allowed_domains: str = ""
    # Deny-list (comma-separated emails). Checked wherever the allowlist is, so
    # adding an address signs that user out on their next request and stops
    # their scheduled price checks. Works with open sign-up too.
    auth_blocked_emails: str = ""
    # Admission cap: how many admitted accounts may exist. A new Google account
    # is refused once this many are admitted. Worst-case daily spend is
    # max_users x user_daily_usd_cap, which is also the global backstop below.
    max_users: int = 25
    # When true a new account is created unapproved and cannot sign in until an
    # admin approves it on the Settings page. Default: new accounts are
    # approved on sign-up, bounded by max_users.
    signup_requires_approval: bool = False

    # App Review's way in (app.core.review_access). Blank, or under 24 characters: off.
    review_sign_in_password: str = ""

    # Mobile auth bridge: comma-separated Google OAuth client IDs (iOS + Android)
    # that may mint a session via POST /v1/auth/mobile-token. The native app's
    # ID token's `aud` claim must match one of these.
    google_oauth_mobile_audiences: str = ""

    # Database
    database_url: str

    # LLM (Groq)
    groq_api_key: str
    groq_model: str = "openai/gpt-oss-120b"

    # The commit this build is of. Set when CI builds the image.
    revision: str = ""

    # Made-up prices instead of paid searches, for development and tests.
    mock_prices: bool = False

    # SearchApi (searchapi.io): Google Flights and Google Hotels as JSON. Paid
    # per search; app/clients/searchapi.py charges each one before it is sent.
    searchapi_key: str = ""
    # Searches the whole app may make per UTC day. The Developer plan has 10,000
    # a month, and 31 days at 320 is 9,920.
    searchapi_daily_searches: int = 320
    # Of those, how many are kept for price checks: the sweep that records
    # other flight combinations stops once no more than this many are left.
    searchapi_check_reserve: int = 100
    optimizer_max_date_range_days: int = 90
    optimizer_rate_limit_per_hour: int = 2000

    # Temporal
    temporal_address: str = "temporal:7233"
    temporal_namespace: str = "default"
    temporal_task_queue: str = "vacation-price-tracker-tasks"
    recheck_subscriptions_cron: str = "*/30 * * * *"  # every half hour: subscriptions due another look
    # Zone of the next three: the price check, the system health digest an hour
    # later, and the checks of trips that failed. All three must fall on one UTC
    # day, because searches are budgeted by UTC day.
    price_check_timezone: str = "America/Los_Angeles"
    daily_refresh_cron: str = "0 5 * * *"
    daily_health_cron: str = "0 6 * * *"
    retry_failed_cron: str = "0 9,15 * * *"
    cancellation_reminders_cron: str = "*/5 * * * *"  # every 5 minutes: hotel cancellation reminders that are due
    delete_chat_records_cron: str = "30 8 * * *"  # 08:30 UTC daily: Langfuse records of deleted accounts, and old ones

    # Email Notifications
    smtp_host: str = "smtp.smtp2go.com"
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_pass: str = ""
    email_from: str = "notifications@yourdomain.com"

    # Email delivery (Resend) — leave resend_api_key blank to run in dry-run mode
    # (the digest job logs what it would send and skips delivery). Digest and
    # unsubscribe links reuse frontend_url (app) and backend_url (API).
    resend_api_key: str = ""
    # Where replies go, because the sending address receives no mail. The web app
    # shows the same address on its legal pages. Blank → replies go to the sender.
    legal_contact_email: str = ""
    email_physical_address: str = ""  # CAN-SPAM footer; required for real sends

    # Daily system-health digest recipients (comma-separated). Blank → the health
    # check still runs and logs, but emails nobody.
    admin_emails: str = ""
    # Gets a copy of that digest (comma-separated, optional): the private address
    # that starts a Claude run when the digest found something. Never commit it.
    health_email_cc: str = ""
    # Sender of that digest only, on a verified Resend domain. Blank → email_from.
    health_email_from: str = ""

    # Limits. Boolean feature gates (email/push/optimizer) live in the DB
    # `feature_flags` table (see app.core.feature_flags), not here.
    max_trips_per_user: int = 10
    default_refresh_frequency: str = "daily"

    # Redis
    redis_url: str = "redis://redis:6379/0"
    cache_ttl_seconds: int = 86400

    # Rate Limiting
    rate_limit_per_minute: int = 100
    chat_rate_limit_per_minute: int = 10

    # Number of trusted reverse-proxy hops in front of the app, counted from the
    # right of `X-Forwarded-For`. Prod runs behind a single Cloudflare Tunnel hop,
    # so the client IP is the 1st entry from the right (default 1). Set to 0 for a
    # direct-bind deployment (no proxy) so a client-supplied XFF is ignored in
    # favour of the socket peer. Getting this right matters: the per-IP rate limit
    # and daily quota key on this IP, so an over-count lets a client forge buckets.
    trusted_proxy_count: int = 1

    # Cost / abuse ceilings. Always on, like the per-minute rate limiter above.
    # All counters live in Redis and reset at UTC midnight. See app.core.spend
    # (per-user meters) and app.core.quota (request counts, global breakers).
    chat_daily_quota_per_user: int = 200  # message-producing chat requests/user/day
    daily_quota_per_user: int = 2000  # overall API requests/user/day

    # Per-user daily dollar cap, summed over every paid API (Groq today). Each
    # call is priced from app.core.spend.MODEL_PRICES and refused once the
    # user's day total would pass this. The owner's rule is at most $2.
    user_daily_usd_cap: float = 0.50
    # Emails (comma-separated) exempt from the per-user caps below and above.
    # Their usage still counts toward the global backstops.
    cost_cap_exempt_emails: str = ""
    # Emails (comma-separated) that never pay: a subscriber's limits, no paywall, no checkout.
    free_access_emails: str = ""
    # Emails (comma-separated) of our own test accounts that do pay: only marks their sign-ins in the logs.
    test_account_emails: str = ""
    # Pinpoints Pro comes with a VPT subscription (services/bundle.py). Off until both are set, 32
    # characters or more and different: what Pinpoints' server signs in with, and what both hash addresses with.
    pinpoints_token: str = ""
    pinpoints_email_secret: str = ""
    # Where Pinpoints is told that such a subscription ended early (clients/pinpoints.py).
    pinpoints_url: str = "https://pinpoints.ethanasm.me"
    # What the whole app may spend on Groq per UTC day, exempt users included.
    # Groq has one monthly limit for every app on the account, and passing it
    # stops AI in all of them until the next month. This stops ours for a day.
    groq_daily_usd_limit: float = 0.50
    # Output ceiling for one chat completion (reasoning tokens included).
    chat_max_tokens: int = 4096
    # Longest tool result re-sent to the model, in characters. The UI still
    # gets the full result.
    chat_tool_result_max_chars: int = 6000

    # Outside account limits, for the percent-used log lines (app.core.limits).
    # They refuse nothing. Match them to what each console shows; 0 means the
    # account has no such limit. Groq's daily request limit is read from its
    # responses, so it has no setting.
    groq_monthly_usd_limit: float = 50.0
    resend_daily_email_limit: int = 100
    resend_monthly_email_limit: int = 3000

    # Observability
    otel_exporter_otlp_endpoint: str = "http://localhost:4317"
    log_level: str = "INFO"

    # Admin SQL debug endpoint (POST /v1/admin/sql) — disabled unless the token
    # is set and >= 32 chars. Prefer a dedicated read-only DB role via
    # admin_query_database_url; falls back to database_url when blank.
    admin_query_token: str = ""
    admin_query_database_url: str = ""

    # End-to-end test harness (P4 mobile-e2e). When `e2e_mode` is on (set ONLY on
    # the isolated vpt-e2e deployment), POST /v1/e2e/mint-token issues a bearer
    # JWT for a synthetic user so Maestro can authenticate without real Google
    # OAuth. Guarded by a shared secret matched against vpt_e2e_backend_token.
    # Both default off/blank so the endpoint is inert in normal prod.
    e2e_mode: bool = False
    vpt_e2e_backend_token: str = ""

    # Langfuse (LLM/MCP tracing) — leave keys blank to disable
    langfuse_public_key: str = ""
    langfuse_secret_key: str = ""
    langfuse_host: str = "https://cloud.langfuse.com"
    langfuse_environment: str = ""  # overrides `environment` tag when set

    @field_validator("price_check_timezone")
    @classmethod
    def _timezone_exists(cls, name: str) -> str:
        """Refuse to start with a zone nobody knows. An empty one would mean UTC to Temporal alone."""
        try:
            ZoneInfo(name)
        except (KeyError, ValueError, OSError) as exc:
            raise ValueError("PRICE_CHECK_TIMEZONE must be a zone name such as America/Los_Angeles") from exc
        return name

    @model_validator(mode="after")
    def _billing_is_consistent(self) -> "Settings":
        """Refuse to start with a real Stripe key in a test, a test key in production, or a key missing."""
        if self.billing_mode == "off":
            return self
        if (self.billing_mode == "live") != self.is_production:
            raise ValueError("BILLING_MODE must be live in production and only there")
        if not self.stripe_secret_key.startswith((f"rk_{self.billing_mode}_", f"sk_{self.billing_mode}_")):
            raise ValueError("STRIPE_SECRET_KEY is not for this BILLING_MODE")
        needed = (
            "stripe_webhook_secret",
            "revenuecat_secret_key",
            "revenuecat_stripe_public_key",
            "revenuecat_webhook_auth",
            "revenuecat_webhook_signing_secret",
        )
        missing = [name.upper() for name in needed if not getattr(self, name)]
        if missing:
            raise ValueError(f"BILLING_MODE needs {', '.join(missing)}")
        return self

    @property
    def langfuse_enabled(self) -> bool:
        """Whether Langfuse is configured with credentials."""
        return bool(self.langfuse_public_key and self.langfuse_secret_key)

    @property
    def langfuse_environment_name(self) -> str:
        """The environment our traces are marked with, and the only one we delete from."""
        return (self.langfuse_environment or self.environment).lower()

    # Axiom (structured app-log shipping) — leave token/dataset blank to disable
    # (stdout-only). All our apps share one dataset: `app` is "vpt" here, and
    # `service` tells api from worker. The `fields` map field bounds the column schema.
    axiom_token: str = ""  # ingest-only API token
    axiom_dataset: str = ""  # e.g. apps-prod
    # Read access (the ingest token can't query). A Personal Access Token with
    # Query capability + the org slug, used by the health digest's error-volume
    # check. Blank → that check reports `unknown` (skipped).
    axiom_query_token: str = ""
    axiom_org_id: str = ""

    @property
    def axiom_enabled(self) -> bool:
        """Whether Axiom log shipping is configured."""
        return bool(self.axiom_token and self.axiom_dataset)

    @property
    def axiom_query_enabled(self) -> bool:
        """Whether Axiom read/query access is configured (health digest)."""
        return bool(self.axiom_query_token and self.axiom_org_id and self.axiom_dataset)

    @property
    def user_daily_usd_cap_micros(self) -> int:
        """The per-user daily dollar cap in millionths of a dollar."""
        return round(self.user_daily_usd_cap * 1_000_000)

    @property
    def groq_daily_usd_limit_micros(self) -> int:
        """The whole app's daily Groq limit in millionths of a dollar."""
        return round(self.groq_daily_usd_limit * 1_000_000)

    @property
    def global_daily_usd_budget_micros(self) -> int:
        """Backstop for all paid APIs: every admitted user at their cap."""
        return self.max_users * self.user_daily_usd_cap_micros

    @property
    def cost_cap_exempt_emails_list(self) -> list[str]:
        """Lowercased COST_CAP_EXEMPT_EMAILS."""
        return [e.strip().lower() for e in self.cost_cap_exempt_emails.split(",") if e.strip()]

    @property
    def free_access_emails_list(self) -> list[str]:
        """Lowercased FREE_ACCESS_EMAILS."""
        return [e.strip().lower() for e in self.free_access_emails.split(",") if e.strip()]

    @property
    def test_account_emails_list(self) -> list[str]:
        """Lowercased TEST_ACCOUNT_EMAILS."""
        return [e.strip().lower() for e in self.test_account_emails.split(",") if e.strip()]

    @property
    def admin_emails_list(self) -> list[str]:
        """Comma-separated ADMIN_EMAILS recipients for the health digest."""
        return [e.strip() for e in self.admin_emails.split(",") if e.strip()]

    @property
    def health_email_cc_list(self) -> list[str]:
        """Comma-separated HEALTH_EMAIL_CC addresses."""
        return [e.strip() for e in self.health_email_cc.split(",") if e.strip()]

    # JWT
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 15
    # Idle-session ceiling. Each refresh rotates in a new refresh token with a
    # fresh 30-day expiry, so active users stay signed in indefinitely; only
    # 30 days of inactivity signs a session out (parity with showbook's
    # 30-day rolling web session).
    refresh_token_expire_days: int = 30

    @property
    def refresh_token_expire_seconds(self) -> int:
        """Refresh-token lifetime in seconds (cookie max_age + Redis TTL)."""
        return self.refresh_token_expire_days * 24 * 60 * 60

    @property
    def oauth_session_secret(self) -> str:
        """Key for the OAuth state cookie — dedicated when set, else SECRET_KEY."""
        return self.oauth_session_secret_key or self.secret_key

    @property
    def is_production(self) -> bool:
        """Check if running in production environment."""
        return self.environment == "production"

    @property
    def cors_allowed_origins_list(self) -> list[str]:
        """Comma-separated CORS allowed origins from env."""
        if not self.cors_allowed_origins:
            return []
        return [origin.strip() for origin in self.cors_allowed_origins.split(",") if origin.strip()]

    @property
    def google_oauth_mobile_audiences_list(self) -> list[str]:
        """Allowed mobile OAuth client IDs (aud) for the mobile-token bridge."""
        raw = self.google_oauth_mobile_audiences
        return [a.strip() for a in raw.split(",") if a.strip()]


settings = Settings()
