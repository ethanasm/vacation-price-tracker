import type { NextRequest } from "next/server";
import crypto from "node:crypto";

// Mock Next.js server modules
const mockRedirect = jest.fn();
const mockNext = jest.fn();
const mockJson = jest.fn();

jest.mock("next/server", () => ({
  NextResponse: {
    redirect: (url: URL) => {
      mockRedirect(url.toString());
      return {
        status: 307,
        headers: new Map([["location", url.toString()]]),
      };
    },
    next: () => {
      mockNext();
      return {
        status: 200,
        headers: new Map(),
      };
    },
    json: (body: unknown, init?: { status?: number }) => {
      mockJson(body, init);
      return {
        status: init?.status ?? 200,
        headers: new Map(),
        json: async () => body,
      };
    },
  },
}));

// Import middleware after mocking
import { middleware } from "../middleware";

/**
 * Helper to create a mock NextRequest.
 */
function createMockRequest(
  pathname: string,
  cookies: Record<string, string> = {},
  options: { method?: string; headers?: Record<string, string> } = {},
): Partial<NextRequest> {
  const headerMap = new Map(
    Object.entries(options.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    nextUrl: new URL(pathname, "http://localhost:3000") as unknown as NextRequest["nextUrl"],
    url: `http://localhost:3000${pathname}`,
    method: options.method ?? "GET",
    headers: {
      get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
    } as NextRequest["headers"],
    cookies: {
      get: (name: string) =>
        cookies[name] ? { name, value: cookies[name] } : undefined,
    } as NextRequest["cookies"],
  };
}

describe("Auth Middleware", () => {
  beforeEach(() => {
    mockRedirect.mockClear();
    mockNext.mockClear();
    mockJson.mockClear();
    process.env.SECRET_KEY = secret;
  });

  const secret = "test-secret";

  const buildToken = (
    payload: Record<string, unknown>,
    key = secret,
    headerOverrides: Record<string, unknown> = {},
  ) => {
    const header = Buffer.from(
      JSON.stringify({ alg: "HS256", typ: "JWT", ...headerOverrides }),
    ).toString("base64url");
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const data = `${header}.${body}`;
    const signature = crypto.createHmac("sha256", key).update(data).digest("base64url");
    return `${data}.${signature}`;
  };

  it("redirects to / when no access_token_cookie on /trips", async () => {
    const request = createMockRequest("/trips");

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("allows access when access_token_cookie exists", async () => {
    const token = buildToken({
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    const request = createMockRequest("/trips", {
      access_token_cookie: token,
    });

    const response = await middleware(request as NextRequest);

    expect(mockNext).toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
  });

  it("redirects to / when access_token_cookie is expired and no refresh token", async () => {
    const token = buildToken({
      type: "access",
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const request = createMockRequest("/trips", {
      access_token_cookie: token,
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("allows /trips when access token is expired but refresh token is valid", async () => {
    const expiredAccess = buildToken({
      type: "access",
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const validRefresh = buildToken({
      type: "refresh",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const request = createMockRequest("/trips", {
      access_token_cookie: expiredAccess,
      refresh_token_cookie: validRefresh,
    });

    const response = await middleware(request as NextRequest);

    expect(mockNext).toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
  });

  it("allows /trips with only a valid refresh token", async () => {
    const validRefresh = buildToken({
      type: "refresh",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const request = createMockRequest("/trips", {
      refresh_token_cookie: validRefresh,
    });

    const response = await middleware(request as NextRequest);

    expect(mockNext).toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
  });

  it("redirects to / when both tokens are expired", async () => {
    const expiredAccess = buildToken({
      type: "access",
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const expiredRefresh = buildToken({
      type: "refresh",
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const request = createMockRequest("/trips", {
      access_token_cookie: expiredAccess,
      refresh_token_cookie: expiredRefresh,
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("redirects to / when refresh cookie holds a non-refresh token", async () => {
    const accessInRefreshSlot = buildToken({
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const request = createMockRequest("/trips", {
      refresh_token_cookie: accessInRefreshSlot,
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("redirects to / when refresh token has an invalid signature", async () => {
    const forgedRefresh = buildToken(
      {
        type: "refresh",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      "wrong-secret",
    );
    const request = createMockRequest("/trips", {
      refresh_token_cookie: forgedRefresh,
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("redirects to / when access_token_cookie has an invalid signature", async () => {
    const token = buildToken(
      {
        type: "access",
        exp: Math.floor(Date.now() / 1000) + 60,
      },
      "wrong-secret",
    );
    const request = createMockRequest("/trips", {
      access_token_cookie: token,
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("redirects to / when token is malformed", async () => {
    const request = createMockRequest("/trips", {
      access_token_cookie: "not-a-jwt",
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("redirects to / when token header is not HS256", async () => {
    const token = buildToken(
      {
        type: "access",
        exp: Math.floor(Date.now() / 1000) + 60,
      },
      secret,
      { alg: "none" },
    );
    const request = createMockRequest("/trips", {
      access_token_cookie: token,
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("redirects to / when token type is not access", async () => {
    const token = buildToken({
      type: "refresh",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    const request = createMockRequest("/trips", {
      access_token_cookie: token,
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("redirects to / when token expiration is missing", async () => {
    const token = buildToken({
      type: "access",
    });
    const request = createMockRequest("/trips", {
      access_token_cookie: token,
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("redirects to / when secret is missing", async () => {
    const token = buildToken({
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    process.env.SECRET_KEY = "";

    const request = createMockRequest("/trips", {
      access_token_cookie: token,
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("redirects to / when token payload is not valid json", async () => {
    const request = createMockRequest("/trips", {
      access_token_cookie: "%%%.%%%.signature",
    });

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("does not affect non-protected routes", async () => {
    const request = createMockRequest("/access-denied");

    const response = await middleware(request as NextRequest);

    expect(mockNext).toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
  });

  describe("landing page redirect", () => {
    it("renders the landing page for anonymous visitors", async () => {
      const request = createMockRequest("/");

      const response = await middleware(request as NextRequest);

      expect(mockNext).toHaveBeenCalled();
      expect(mockRedirect).not.toHaveBeenCalled();
      expect(response.status).toBe(200);
    });

    it("redirects / to /trips when the access token is valid", async () => {
      const token = buildToken({
        type: "access",
        exp: Math.floor(Date.now() / 1000) + 60,
      });
      const request = createMockRequest("/", { access_token_cookie: token });

      const response = await middleware(request as NextRequest);

      expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/trips");
      expect(response.status).toBe(307);
    });

    it.each(["pinpoints_ios", "pinpoints"])("goes with a signed-in visitor to the trips: %s", async (from) => {
      mockRedirect.mockClear();
      const token = buildToken({ type: "access", exp: Math.floor(Date.now() / 1000) + 3600 });
      await middleware(createMockRequest(`/?from=${from}`, { access_token_cookie: token }) as NextRequest);
      expect(mockRedirect.mock.calls.map(([url]) => String(url))).toEqual([`http://localhost:3000/trips?from=${from}`]);
    });

    it("redirects / to /trips when only the refresh token is still valid", async () => {
      const expiredAccess = buildToken({
        type: "access",
        exp: Math.floor(Date.now() / 1000) - 60,
      });
      const validRefresh = buildToken({
        type: "refresh",
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const request = createMockRequest("/", {
        access_token_cookie: expiredAccess,
        refresh_token_cookie: validRefresh,
      });

      const response = await middleware(request as NextRequest);

      expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/trips");
      expect(response.status).toBe(307);
    });

    it("does not redirect a self-heal exit (?signedout=1) even with valid-looking cookies", async () => {
      // The trips layout lands here after a server-revoked session; logout()
      // may have failed to clear the httpOnly cookies, so they still verify.
      // Redirecting would bounce straight back to /trips and loop.
      const validRefresh = buildToken({
        type: "refresh",
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const request = createMockRequest("/?signedout=1", {
        refresh_token_cookie: validRefresh,
      });

      const response = await middleware(request as NextRequest);

      expect(mockNext).toHaveBeenCalled();
      expect(mockRedirect).not.toHaveBeenCalled();
      expect(response.status).toBe(200);
    });

    it("renders the landing page when both tokens are expired", async () => {
      const expiredAccess = buildToken({
        type: "access",
        exp: Math.floor(Date.now() / 1000) - 60,
      });
      const expiredRefresh = buildToken({
        type: "refresh",
        exp: Math.floor(Date.now() / 1000) - 60,
      });
      const request = createMockRequest("/", {
        access_token_cookie: expiredAccess,
        refresh_token_cookie: expiredRefresh,
      });

      const response = await middleware(request as NextRequest);

      expect(mockNext).toHaveBeenCalled();
      expect(mockRedirect).not.toHaveBeenCalled();
      expect(response.status).toBe(200);
    });
  });

  it("matches /trips/settings and other subpaths", async () => {
    const request = createMockRequest("/trips/settings");

    const response = await middleware(request as NextRequest);

    expect(mockRedirect).toHaveBeenCalledWith("http://localhost:3000/");
    expect(response.status).toBe(307);
  });

  it("blocks POST requests without idempotency key", async () => {
    const request = createMockRequest(
      "/trips",
      {},
      { method: "POST" },
    );

    const response = await middleware(request as NextRequest);

    expect(mockJson).toHaveBeenCalledWith(
      { detail: "X-Idempotency-Key header required" },
      { status: 400 },
    );
    expect(response.status).toBe(400);
  });

  it("allows POST requests with idempotency key", async () => {
    const token = buildToken({
      type: "access",
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    const request = createMockRequest(
      "/trips",
      { access_token_cookie: token },
      { method: "POST", headers: { "x-idempotency-key": "request-1" } },
    );

    const response = await middleware(request as NextRequest);

    expect(mockNext).toHaveBeenCalled();
    expect(response.status).toBe(200);
  });
});

describe("where someone came from", () => {
  it.each([
    ["/trips/new?from=pinpoints_ios&origin=SFO", "http://localhost:3000/?from=pinpoints_ios&origin=SFO"],
    ["/trips/new?from=pinpoints&origin=SFO", "http://localhost:3000/?from=pinpoints&origin=SFO"],
    ["/trips/new?from=pinpoints&origin=SFO&dest=LIS&token=x", "http://localhost:3000/?from=pinpoints&origin=SFO&dest=LIS"],
    ["/trips/settings?from=billing", "http://localhost:3000/"],
  ])("goes with a signed-out visitor to the landing page: %s", async (link, landing) => {
    mockRedirect.mockClear();
    await middleware(createMockRequest(link) as NextRequest);
    expect(mockRedirect.mock.calls.map(([url]) => String(url))).toEqual([landing]);
  });
});
