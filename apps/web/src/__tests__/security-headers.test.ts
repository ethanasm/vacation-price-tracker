import { execFileSync } from "node:child_process";
import path from "node:path";
import { contentSecurityPolicy, securityHeaders } from "../../security-headers.mjs";
import { airlineLogoUrl } from "../lib/airlines";

const WEB_ROOT = path.resolve(__dirname, "..", "..");

// The config reads import.meta.url, which Jest's CommonJS modules lack, so load
// it in Node, as Next does.
function configuredHeaders(apiUrl: string): { source: string; headers: { key: string; value: string }[] }[] {
  const script = `import("./next.config.mjs")
    .then((module) => module.default.headers())
    .then((rules) => console.log(JSON.stringify(rules)))`;
  const env = { ...process.env, NEXT_PUBLIC_API_URL: apiUrl, NODE_ENV: "production" as const, NODE_OPTIONS: "" };
  return JSON.parse(execFileSync(process.execPath, ["-e", script], { cwd: WEB_ROOT, env, encoding: "utf8" }));
}

const headerMap = (options: { apiUrl?: string; isDev?: boolean }) =>
  new Map(securityHeaders(options).map(({ key, value }) => [key, value]));

const directive = (policy: string, name: string) =>
  policy.split("; ").find((part) => part.startsWith(`${name} `));

describe("security headers", () => {
  it("are applied to every page, with this build's API address", () => {
    const [rule, ...others] = configuredHeaders("https://api.example.com");
    const policy = rule.headers.find(({ key }) => key === "Content-Security-Policy")?.value ?? "";

    expect(others).toEqual([]);
    expect(rule.source).toBe("/:path*");
    expect(directive(policy, "connect-src")).toBe("connect-src 'self' https://api.example.com");
  });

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

  it("loads pictures from the airline logo host and no other site", () => {
    const logoHost = new URL(airlineLogoUrl("UA") ?? "").origin;

    expect(directive(contentSecurityPolicy({}), "img-src")).toBe(`img-src 'self' data: blob: ${logoHost}`);
  });

  it("pins HTTPS in production only, and allows hot reload in dev only", () => {
    const dev = headerMap({ isDev: true });

    expect(headerMap({}).has("Strict-Transport-Security")).toBe(true);
    expect(dev.has("Strict-Transport-Security")).toBe(false);
    expect(dev.get("Content-Security-Policy")).toContain("'unsafe-eval'");
    expect(dev.get("Content-Security-Policy")).toContain("ws:");
  });
});
