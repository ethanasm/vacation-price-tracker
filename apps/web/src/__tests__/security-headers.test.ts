import { contentSecurityPolicy, securityHeaders } from "../../security-headers.mjs";

const headerMap = (options: { apiUrl?: string; isDev?: boolean }) =>
  new Map(securityHeaders(options).map(({ key, value }) => [key, value]));

const directive = (policy: string, name: string) =>
  policy.split("; ").find((part) => part.startsWith(`${name} `));

describe("security headers", () => {
  it("lets the page reach the API's origin and no other", () => {
    const policy = contentSecurityPolicy({ apiUrl: "https://api.example.com/v1/" });

    expect(directive(policy, "connect-src")).toBe("connect-src 'self' https://api.example.com");
  });

  it("falls back to the local API, as the API client does", () => {
    expect(directive(contentSecurityPolicy({}), "connect-src")).toContain("https://localhost:8000");
  });

  it("drops an API address that is not a URL instead of failing the build", () => {
    expect(directive(contentSecurityPolicy({ apiUrl: "not a url" }), "connect-src")).toBe("connect-src 'self'");
  });

  it("blocks framing and scripts from other sites", () => {
    const headers = headerMap({ apiUrl: "https://example.com" });
    const policy = headers.get("Content-Security-Policy") ?? "";

    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(directive(policy, "frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(directive(policy, "script-src")).toBe("script-src 'self' 'unsafe-inline'");
  });

  it("pins HTTPS in production only, and allows hot reload in dev only", () => {
    const dev = headerMap({ isDev: true });

    expect(headerMap({}).has("Strict-Transport-Security")).toBe(true);
    expect(dev.has("Strict-Transport-Security")).toBe(false);
    expect(dev.get("Content-Security-Policy")).toContain("'unsafe-eval'");
    expect(dev.get("Content-Security-Policy")).toContain("ws:");
  });
});
