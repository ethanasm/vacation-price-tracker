/**
 * Response headers for every page, applied by next.config.mjs. The API sets its
 * own in apps/api/app/middleware/security_headers.py.
 *
 * Next writes these into the build output, so they are fixed when the image is
 * built, like NEXT_PUBLIC_API_URL.
 */

/** Two years, the same as the API. Production only: never pin HTTPS on a developer's localhost. */
const HSTS_VALUE = "max-age=63072000; includeSubDomains";

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** @param {{ apiUrl?: string, isDev?: boolean }} options */
export function contentSecurityPolicy({ apiUrl, isDev = false }) {
  const apiOrigin = originOf(apiUrl || "https://localhost:8000");
  const directives = {
    "default-src": ["'self'"],
    // Next puts each page's data in inline scripts, and the theme snippet is one
    // too. Allowing only known ones needs a per-request nonce, which would stop
    // the static pages being static. Scripts from other sites stay blocked.
    "script-src": ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    // Airline logos (src/lib/aurora.ts) are the only pictures from another site.
    "img-src": ["'self'", "data:", "blob:", "https://images.kiwi.com"],
    "font-src": ["'self'", "data:"],
    // Requests, chat streams and live updates go to the API. Dev adds hot reload.
    "connect-src": ["'self'", ...(apiOrigin ? [apiOrigin] : []), ...(isDev ? ["ws:", "wss:"] : [])],
    "object-src": ["'none'"],
    "frame-src": ["'none'"],
    "frame-ancestors": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

/** @param {{ apiUrl?: string, isDev?: boolean }} options */
export function securityHeaders({ apiUrl, isDev = false }) {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy({ apiUrl, isDev }) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
    ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: HSTS_VALUE }]),
  ];
}
