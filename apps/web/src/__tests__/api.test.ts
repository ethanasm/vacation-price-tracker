import { AuthError, ApiError, LOCKED_EVENT, api, fetchWithAuth, refreshAccessToken, sellerUrl } from "../lib/api";

// Mock fetch globally
const mockFetch = jest.fn();
global.fetch = mockFetch;

// Helper to set document.cookie
function setCookie(name: string, value: string) {
  Object.defineProperty(document, "cookie", {
    writable: true,
    value: `${name}=${encodeURIComponent(value)}`,
  });
}

function clearCookie() {
  Object.defineProperty(document, "cookie", {
    writable: true,
    value: "",
  });
}

describe("API Client", () => {
  beforeEach(() => {
    mockFetch.mockClear();
    clearCookie();
  });

  describe("fetchWithAuth", () => {
    it("includes credentials in requests", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({}),
      });

      await fetchWithAuth("/v1/test");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/test",
        expect.objectContaining({
          credentials: "include",
        })
      );
    });

    it("retries request after 401 with successful refresh", async () => {
      // First call: 401
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });

      // Refresh call: success
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      // Retry call: success
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: "success" }),
      });

      const response = await fetchWithAuth("/v1/protected");

      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(response.status).toBe(200);
    });

    it("shares one refresh request across concurrent 401s", async () => {
      // The backend rotates the refresh token on every /v1/auth/refresh call,
      // so two concurrent refreshes would invalidate each other. Both 401
      // handlers must share a single in-flight refresh.
      const urlCalls = new Map<string, number>();
      mockFetch.mockImplementation(async (url: string) => {
        if (url.endsWith("/v1/auth/refresh")) {
          // Yield so both callers are waiting on the same refresh promise.
          await new Promise((resolve) => setTimeout(resolve, 0));
          return { ok: true, status: 200 };
        }
        const count = (urlCalls.get(url) ?? 0) + 1;
        urlCalls.set(url, count);
        return count === 1
          ? { ok: false, status: 401 }
          : { ok: true, status: 200, json: async () => ({}) };
      });

      const [responseA, responseB] = await Promise.all([
        fetchWithAuth("/v1/protected-a"),
        fetchWithAuth("/v1/protected-b"),
      ]);

      expect(responseA.status).toBe(200);
      expect(responseB.status).toBe(200);
      const refreshCalls = mockFetch.mock.calls.filter(([url]) =>
        String(url).endsWith("/v1/auth/refresh"),
      );
      expect(refreshCalls).toHaveLength(1);
    });

    it("throws AuthError when refresh fails", async () => {
      // First call: 401
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });

      // Refresh call: failure
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });

      await expect(fetchWithAuth("/v1/protected")).rejects.toThrow(AuthError);

      // Reset mock for second assertion
      mockFetch.mockClear();
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });

      await expect(fetchWithAuth("/v1/protected")).rejects.toThrow(
        "Session expired"
      );
    });

    it("throws AuthError when refresh request fails to reach server", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });
      mockFetch.mockRejectedValueOnce(new TypeError("Network down"));

      await expect(fetchWithAuth("/v1/protected")).rejects.toThrow(
        "Session expired"
      );
    });

    it("throws AuthError when retry request fails after refresh", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });
      mockFetch.mockRejectedValueOnce(new TypeError("Retry failed"));

      await expect(fetchWithAuth("/v1/protected")).rejects.toThrow(
        "Unable to connect to server"
      );
    });

    it("throws AuthError when retry still returns 401", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });

      await expect(fetchWithAuth("/v1/protected")).rejects.toThrow(
        "Authentication failed after token refresh."
      );
    });

    it("does not retry on non-401 errors", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
      });

      const response = await fetchWithAuth("/v1/test");

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(500);
    });

    it("throws AuthError on network failure", async () => {
      mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));

      await expect(fetchWithAuth("/v1/test")).rejects.toThrow(AuthError);

      // Reset and test error message
      mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      await expect(fetchWithAuth("/v1/test")).rejects.toThrow(
        "Unable to connect to server"
      );
    });
  });

  describe("api.auth.me", () => {
    it("returns user data on success", async () => {
      const mockUser = { id: "123", email: "test@example.com" };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockUser,
      });

      const user = await api.auth.me();

      expect(user).toEqual(mockUser);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/auth/me",
        expect.objectContaining({
          credentials: "include",
        })
      );
    });

    it("throws on authentication failure", async () => {
      // First call: 401
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });

      // Refresh call: failure
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
      });

      await expect(api.auth.me()).rejects.toThrow(AuthError);
    });

    it("throws when user info response is not ok", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
      });

      await expect(api.auth.me()).rejects.toThrow(
        "Failed to get user info"
      );
    });
  });

  describe("api.auth.logout", () => {
    it("calls logout endpoint", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      await api.auth.logout();

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/auth/logout",
        expect.objectContaining({
          method: "POST",
          credentials: "include",
        })
      );
    });
  });

  describe("whether a session is over", () => {
    const answers = (...statuses: (number | "offline")[]) => {
      for (const status of statuses) {
        if (status === "offline") mockFetch.mockRejectedValueOnce(new TypeError("offline"));
        else mockFetch.mockResolvedValueOnce({ ok: status === 200, status, json: async () => ({}) });
      }
    };

    it.each([
      ["nobody answers", ["offline"], true],
      ["the refresh gets no answer", [401, "offline"], true],
      ["the refresh fails", [401, 500], true],
      ["the retry gets no answer", [401, 200, "offline"], true],
      ["the account can't be read", [500], true],
      ["there were too many requests", [429], true],
      ["the refresh is refused", [401, 401], false],
      ["the retry is refused", [401, 200, 401], false],
    ] as [string, (number | "offline")[], boolean][])("when %s", async (_name, statuses, unreachable) => {
      answers(...statuses);
      await expect(api.auth.me()).rejects.toMatchObject({ name: "AuthError", unreachable });
    });

    it.each([403, 500])("says when the server didn't sign out: %s", async (status) => {
      answers(status);
      await expect(api.auth.logout()).rejects.toMatchObject({ status });
    });

    it("signs out only after a refresh under way has answered", async () => {
      let answer: (response: object) => void = () => {};
      mockFetch.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const refreshing = refreshAccessToken();
      answers(200);
      const signingOut = api.auth.logout();
      await Promise.resolve();
      expect(mockFetch).toHaveBeenCalledTimes(1);
      answer({ ok: true, status: 200 });
      await Promise.all([refreshing, signingOut]);
      expect(mockFetch.mock.calls[1][0]).toContain("/v1/auth/logout");
    });
  });

  describe("ApiError", () => {
    it("creates error with status and message", () => {
      const error = new ApiError(404, "Not Found");

      expect(error.status).toBe(404);
      expect(error.message).toBe("Not Found");
      expect(error.detail).toBe("Not Found");
      expect(error.name).toBe("ApiError");
    });

    it("creates error with custom detail", () => {
      const error = new ApiError(400, "Bad Request", "Invalid input");

      expect(error.status).toBe(400);
      expect(error.message).toBe("Bad Request");
      expect(error.detail).toBe("Invalid input");
    });

    it("is an instance of Error", () => {
      const error = new ApiError(500, "Server Error");

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(ApiError);
    });
  });

  describe("AuthError", () => {
    it("creates error with default message when no message provided", () => {
      const error = new AuthError();

      expect(error.message).toBe("Authentication failed");
      expect(error.name).toBe("AuthError");
    });

    it("creates error with custom message when provided", () => {
      const error = new AuthError("Custom auth error");

      expect(error.message).toBe("Custom auth error");
      expect(error.name).toBe("AuthError");
    });

    it("is an instance of Error", () => {
      const error = new AuthError();

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(AuthError);
    });
  });

  describe("fetchWithAuth URL handling", () => {
    it("uses full URL when provided with http prefix", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({}),
      });

      await fetchWithAuth("http://example.com/api/test");

      expect(mockFetch).toHaveBeenCalledWith(
        "http://example.com/api/test",
        expect.any(Object)
      );
    });

    it("uses full URL when provided with https prefix", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({}),
      });

      await fetchWithAuth("https://example.com/api/test");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://example.com/api/test",
        expect.any(Object)
      );
    });

    it("prepends API base URL to relative paths", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({}),
      });

      await fetchWithAuth("/v1/test");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/test",
        expect.any(Object)
      );
    });
  });

  describe("api.trips.getDetails", () => {
    it("returns trip details on success", async () => {
      const mockTripResponse = {
        data: {
          trip: { id: "1", name: "Test Trip" },
          top_flights: [],
          tracked_hotels: [],
          price_history: [],
          hotel_price_histories: [],
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockTripResponse,
      });

      const result = await api.trips.getDetails("1");

      expect(result).toEqual(mockTripResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips/1?page=1&limit=100",
        expect.objectContaining({
          credentials: "include",
        })
      );
    });

    it("passes pagination parameters", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: {} }),
      });

      await api.trips.getDetails("1", 2, 25);

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips/1?page=2&limit=25",
        expect.objectContaining({
          credentials: "include",
        })
      );
    });

    it("throws ApiError with 404 when trip not found", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({}),
      });

      await expect(api.trips.getDetails("invalid")).rejects.toThrow(ApiError);

      mockFetch.mockClear();
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({}),
      });

      await expect(api.trips.getDetails("invalid")).rejects.toThrow("Trip not found");
    });

    it("throws ApiError with detail from server response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Database connection failed" }),
      });

      try {
        await api.trips.getDetails("1");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(500);
        expect((error as ApiError).message).toBe("Server Error");
        expect((error as ApiError).detail).toBe("Database connection failed");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.trips.getDetails("1")).rejects.toThrow("Failed to load trip");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.trips.getDetails("1")).rejects.toThrow("Failed to load trip");
    });
  });

  describe("api.trips.updateStatus", () => {
    it("updates trip status successfully", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      await api.trips.updateStatus("1", "paused");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips/1/status",
        expect.objectContaining({
          method: "PATCH",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ status: "paused" }),
        })
      );
    });

    it("can set status to active", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      await api.trips.updateStatus("1", "active");

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify({ status: "active" }),
        })
      );
    });

    it("throws ApiError when trip not found", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({}),
      });

      await expect(api.trips.updateStatus("invalid", "active")).rejects.toThrow("Trip not found");
    });

    it("throws ApiError with detail from server response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ title: "Bad Request", detail: "Invalid status" }),
      });

      try {
        await api.trips.updateStatus("1", "active");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).message).toBe("Bad Request");
        expect((error as ApiError).detail).toBe("Invalid status");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.trips.updateStatus("1", "active")).rejects.toThrow("Failed to update trip status");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.trips.updateStatus("1", "active")).rejects.toThrow("Failed to update trip status");
    });
  });

  describe("api.trips.update", () => {
    it("updates trip successfully", async () => {
      const mockResponse = {
        data: {
          id: "1",
          name: "Updated Trip",
          origin_airport: "SFO",
          destination_code: "LAX",
          status: "active",
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockResponse,
      });

      const updateData = {
        name: "Updated Trip",
        origin_airport: "SFO",
        destination_code: "LAX",
      };

      const result = await api.trips.update("1", updateData);

      expect(result).toEqual(mockResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips/1",
        expect.objectContaining({
          method: "PATCH",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(updateData),
        })
      );
    });

    it("throws ApiError when trip not found", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({}),
      });

      await expect(api.trips.update("invalid", { name: "Test" })).rejects.toThrow("Trip not found");
    });

    it("throws ApiError on 400 with detail from server", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ title: "Bad Request", detail: "Name is required" }),
      });

      try {
        await api.trips.update("1", {});
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(400);
        expect((error as ApiError).message).toBe("Bad Request");
        expect((error as ApiError).detail).toBe("Name is required");
      }
    });

    it("throws ApiError on 409 duplicate name", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ title: "Duplicate Trip Name", detail: "A trip with this name already exists" }),
      });

      try {
        await api.trips.update("1", { name: "Existing Name" });
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(409);
        expect((error as ApiError).message).toBe("Duplicate Trip Name");
      }
    });

    it("uses default message on 400 when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ detail: "Validation failed" }),
      });

      try {
        await api.trips.update("1", {});
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(400);
        expect((error as ApiError).message).toBe("Invalid trip data");
        expect((error as ApiError).detail).toBe("Validation failed");
      }
    });

    it("uses default message on 409 when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ detail: "Duplicate entry" }),
      });

      try {
        await api.trips.update("1", { name: "Existing" });
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(409);
        expect((error as ApiError).message).toBe("Duplicate trip name");
        expect((error as ApiError).detail).toBe("Duplicate entry");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.trips.update("1", { name: "Test" })).rejects.toThrow("Failed to update trip");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.trips.update("1", { name: "Test" })).rejects.toThrow("Failed to update trip");
    });
  });

  describe("api.locations.search", () => {
    it("returns filtered locations matching query by code", () => {
      const results = api.locations.search("SFO");

      expect(results.length).toBeGreaterThan(0);
      expect(results.map(r => r.code)).toContain("SFO");
    });

    it("returns filtered locations matching query by name", () => {
      const results = api.locations.search("Heathrow");

      expect(results.length).toBeGreaterThan(0);
      expect(results.some(r => r.code === "LHR")).toBe(true);
      expect(results.some(r => r.name.includes("Heathrow"))).toBe(true);
    });

    it("returns filtered locations matching query by city", () => {
      const results = api.locations.search("Tokyo");

      // Tokyo has multiple airports in the static data
      expect(results.length).toBeGreaterThan(0);
      const codes = results.map(r => r.code);
      // At least one Tokyo airport should be in results
      expect(codes.some(code => ["NRT", "HND", "TYO"].includes(code))).toBe(true);
    });

    it("returns empty array when no locations match", () => {
      const results = api.locations.search("ZZZZZ");

      expect(results).toEqual([]);
    });

    it("returns empty array when query is too short", () => {
      const results = api.locations.search("S");

      expect(results).toEqual([]);
    });

    it("limits results to 8 items", () => {
      // Search for something common that will return many results
      const results = api.locations.search("air");

      expect(results.length).toBeLessThanOrEqual(8);
    });

    it("performs case-insensitive search", () => {
      const results = api.locations.search("sfo");

      expect(results.length).toBeGreaterThan(0);
      expect(results.map(r => r.code)).toContain("SFO");
    });

    it("all results have type AIRPORT", () => {
      const results = api.locations.search("Los Angeles");

      expect(results.length).toBeGreaterThan(0);
      for (const result of results) {
        expect(result.type).toBe("AIRPORT");
      }
    });

    it("ranks exact city match before partial name match", () => {
      // "San Francisco" should return SFO first (city match),
      // not OAK (which has "San Francisco Bay" in its name)
      const results = api.locations.search("San Francisco");

      expect(results.length).toBeGreaterThan(0);
      expect(results[0].code).toBe("SFO");
    });

    it("ranks exact code match highest", () => {
      const results = api.locations.search("SFO");

      expect(results[0].code).toBe("SFO");
    });

    it("ranks city starts-with before airport name contains", () => {
      // "Orlando" should return MCO (city: Orlando) before airports
      // that merely have "Orlando" in their name
      const results = api.locations.search("Orlando");

      expect(results.length).toBeGreaterThan(0);
      const mcoIndex = results.findIndex(r => r.code === "MCO");
      expect(mcoIndex).toBeGreaterThanOrEqual(0);
      // MCO should be near the top (within first 3 results)
      expect(mcoIndex).toBeLessThan(3);
    });
  });

  describe("api.trips.list", () => {
    it("lists trips successfully", async () => {
      const mockResponse = {
        data: [
          { id: "1", name: "Trip 1", status: "active" },
          { id: "2", name: "Trip 2", status: "paused" },
        ],
        meta: { page: 1, total: 2 },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockResponse,
      });

      const result = await api.trips.list();

      expect(result).toEqual(mockResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips?page=1&limit=20",
        expect.objectContaining({
          credentials: "include",
        })
      );
    });

    it("passes pagination parameters", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [], meta: { page: 2, total: 0 } }),
      });

      await api.trips.list(2, 10);

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips?page=2&limit=10",
        expect.any(Object)
      );
    });

    it("passes status filter when provided", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [], meta: { page: 1, total: 0 } }),
      });

      await api.trips.list(1, 20, "active");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips?page=1&limit=20&status=active",
        expect.any(Object)
      );
    });

    it("throws ApiError on server error", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Database connection failed" }),
      });

      try {
        await api.trips.list();
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(500);
        expect((error as ApiError).message).toBe("Server Error");
        expect((error as ApiError).detail).toBe("Database connection failed");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.trips.list()).rejects.toThrow("Failed to load trips");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.trips.list()).rejects.toThrow("Failed to load trips");
    });
  });

  describe("api.trips.create", () => {
    const validTripData = {
      name: "Test Trip",
      origin_airport: "SFO",
      destination_code: "LAX",
      is_round_trip: true,
      depart_date: "2025-06-01",
      return_date: "2025-06-08",
      adults: 2,
      track_flights: true,
      track_hotels: true,
      flight_prefs: null,
      hotel_prefs: null,
      notification_prefs: {
        threshold_type: "trip_total" as const,
        threshold_value: 1000,
        notify_without_threshold: false,
        email_enabled: true,
      },
    };

    it("creates a trip successfully", async () => {
      const mockResponse = { data: { id: "trip-1", ...validTripData } };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => mockResponse,
      });

      const result = await api.trips.create(validTripData, "idempotency-key-123");

      expect(result).toEqual(mockResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips",
        expect.objectContaining({
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "X-Idempotency-Key": "idempotency-key-123",
          },
          body: JSON.stringify(validTripData),
        })
      );
    });

    it("throws ApiError on 400 with detail from server", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ title: "Validation Error", detail: "Name is required" }),
      });

      try {
        await api.trips.create(validTripData, "key");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(400);
        expect((error as ApiError).message).toBe("Validation Error");
        expect((error as ApiError).detail).toBe("Name is required");
      }
    });

    it("throws ApiError on 409 duplicate request", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ title: "Duplicate Request", detail: "Request already processed" }),
      });

      try {
        await api.trips.create(validTripData, "duplicate-key");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(409);
        expect((error as ApiError).message).toBe("Duplicate Request");
      }
    });

    it("uses default message on 400 when no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({}),
      });

      await expect(api.trips.create(validTripData, "key")).rejects.toThrow("Invalid trip data");
    });

    it("uses default message on 409 when no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({}),
      });

      await expect(api.trips.create(validTripData, "key")).rejects.toThrow("Duplicate request");
    });

    it("throws generic ApiError for other errors", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Database down" }),
      });

      try {
        await api.trips.create(validTripData, "key");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(500);
        expect((error as ApiError).message).toBe("Server Error");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.trips.create(validTripData, "key")).rejects.toThrow("Failed to create trip");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.trips.create(validTripData, "key")).rejects.toThrow("Failed to create trip");
    });
  });

  describe("api.trips.refreshAll", () => {
    it("starts refresh successfully", async () => {
      const mockResponse = { data: { refresh_group_id: "refresh-123", trip_count: 5 } };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockResponse,
      });

      const result = await api.trips.refreshAll();

      expect(result).toEqual(mockResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips/refresh-all",
        expect.objectContaining({
          method: "POST",
          credentials: "include",
        })
      );
    });

    it("throws ApiError on 409 refresh in progress", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ title: "Conflict", detail: "A refresh is already in progress" }),
      });

      try {
        await api.trips.refreshAll();
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(409);
        expect((error as ApiError).message).toBe("Conflict");
      }
    });

    it("uses default message on 409 when no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({}),
      });

      await expect(api.trips.refreshAll()).rejects.toThrow("Refresh already in progress");
    });

    it("throws ApiError on 502 workflow failure", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 502,
        json: async () => ({ title: "Bad Gateway", detail: "Temporal workflow failed" }),
      });

      try {
        await api.trips.refreshAll();
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(502);
        expect((error as ApiError).message).toBe("Bad Gateway");
      }
    });

    it("uses default message on 502 when no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 502,
        json: async () => ({}),
      });

      await expect(api.trips.refreshAll()).rejects.toThrow("Failed to start refresh workflow");
    });

    it("throws generic ApiError for other errors", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Internal error" }),
      });

      try {
        await api.trips.refreshAll();
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(500);
        expect((error as ApiError).message).toBe("Server Error");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.trips.refreshAll()).rejects.toThrow("Failed to start refresh");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.trips.refreshAll()).rejects.toThrow("Failed to start refresh");
    });
  });

  describe("api.trips.getRefreshStatus", () => {
    it("returns refresh status successfully", async () => {
      const mockResponse = {
        data: {
          refresh_group_id: "refresh-123",
          status: "completed",
          total_trips: 5,
          completed_trips: 5,
          failed_trips: 0,
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockResponse,
      });

      const result = await api.trips.getRefreshStatus("refresh-123");

      expect(result).toEqual(mockResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips/refresh-status?refresh_group_id=refresh-123",
        expect.objectContaining({
          credentials: "include",
        })
      );
    });

    it("encodes refresh group id in URL", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: {} }),
      });

      await api.trips.getRefreshStatus("id with spaces");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips/refresh-status?refresh_group_id=id%20with%20spaces",
        expect.any(Object)
      );
    });

    it("throws ApiError on 404 when refresh group not found", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ title: "Not Found", detail: "Refresh group not found" }),
      });

      try {
        await api.trips.getRefreshStatus("invalid-id");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(404);
        expect((error as ApiError).message).toBe("Not Found");
      }
    });

    it("uses default message on 404 when no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({}),
      });

      await expect(api.trips.getRefreshStatus("invalid")).rejects.toThrow("Refresh group not found");
    });

    it("throws generic ApiError for other errors", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Database error" }),
      });

      try {
        await api.trips.getRefreshStatus("id");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(500);
        expect((error as ApiError).message).toBe("Server Error");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.trips.getRefreshStatus("id")).rejects.toThrow("Failed to get refresh status");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.trips.getRefreshStatus("id")).rejects.toThrow("Failed to get refresh status");
    });
  });

  describe("api.trips.delete", () => {
    it("deletes trip successfully", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 204,
      });

      await api.trips.delete("1");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips/1",
        expect.objectContaining({
          method: "DELETE",
          credentials: "include",
        })
      );
    });

    it("throws ApiError when trip not found", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({}),
      });

      await expect(api.trips.delete("invalid")).rejects.toThrow("Trip not found");
    });

    it("throws ApiError with detail from server response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        clone() { return this; },
        json: async () => ({ title: "Forbidden", detail: "Cannot delete active trip" }),
      });

      try {
        await api.trips.delete("1");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(403);
        expect((error as ApiError).message).toBe("Forbidden");
        expect((error as ApiError).detail).toBe("Cannot delete active trip");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.trips.delete("1")).rejects.toThrow("Failed to delete trip");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.trips.delete("1")).rejects.toThrow("Failed to delete trip");
    });
  });

  describe("api.trips.excludeOffer", () => {
    const excluded = {
      id: "ex1",
      kind: "flight",
      offer_key: "f1:2026-08-22:UA508",
      label: "United UA508",
      created_at: "2026-08-01T00:00:00Z",
    };

    it("posts the kind and offer key with a CSRF token and returns the exclusion", async () => {
      setCookie("csrf_token", "csrf-abc");
      mockFetch.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ data: excluded }) });

      const result = await api.trips.excludeOffer("t1", "flight", "f1:2026-08-22:UA508");

      expect(result).toEqual({ data: excluded });
      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://localhost:8000/v1/trips/t1/excluded-offers");
      expect(options.method).toBe("POST");
      expect(options.credentials).toBe("include");
      expect(JSON.parse(options.body)).toEqual({ kind: "flight", offer_key: "f1:2026-08-22:UA508" });
      expect(new Headers(options.headers).get("X-CSRF-Token")).toBe("csrf-abc");
      expect(new Headers(options.headers).get("Content-Type")).toBe("application/json");
    });

    it("throws Trip not found on 404", async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) });

      await expect(api.trips.excludeOffer("t1", "hotel", "h1:eviva")).rejects.toThrow("Trip not found");
    });

    it("surfaces the server's title and detail on 422", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 422,
        json: async () => ({ title: "Unprocessable", detail: "Offer not found in recent checks" }),
      });

      await expect(api.trips.excludeOffer("t1", "hotel", "h1:gone")).rejects.toMatchObject({
        status: 422,
        message: "Unprocessable",
        detail: "Offer not found in recent checks",
      });
    });

    it("falls back to a default message when the error body is unreadable", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => {
          throw new Error("bad json");
        },
      });

      await expect(api.trips.excludeOffer("t1", "flight", "f1:x")).rejects.toThrow(
        "Failed to remove from tracking"
      );
    });
  });

  describe("api.trips.restoreOffer", () => {
    it("deletes the exclusion with a CSRF token", async () => {
      setCookie("csrf_token", "csrf-abc");
      mockFetch.mockResolvedValueOnce({ ok: true, status: 204 });

      await api.trips.restoreOffer("t1", "ex1");

      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://localhost:8000/v1/trips/t1/excluded-offers/ex1");
      expect(options.method).toBe("DELETE");
      expect(new Headers(options.headers).get("X-CSRF-Token")).toBe("csrf-abc");
    });

    it("surfaces the server's detail on 404 (trip or removed offer gone)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ title: "Not Found", detail: "Removed offer not found." }),
      });

      await expect(api.trips.restoreOffer("t1", "ex1")).rejects.toMatchObject({
        status: 404,
        detail: "Removed offer not found.",
      });
    });

    it("surfaces the server's detail on other failures", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ detail: "Database error" }),
      });

      await expect(api.trips.restoreOffer("t1", "ex1")).rejects.toMatchObject({
        status: 500,
        message: "Failed to restore",
        detail: "Database error",
      });
    });
  });

  describe("api.trips.bookingOptions", () => {
    it("asks for one side's sellers and unwraps them", async () => {
      const found = { kind: "hotel", checked_at: "2026-12-10T12:00:00Z", travelers: 2, tickets: [] };
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: found }) });
      expect(await api.trips.bookingOptions("t1", "hotel")).toEqual(found);
      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://localhost:8000/v1/trips/t1/booking-options");
      expect(options.method).toBe("POST");
      expect(JSON.parse(options.body)).toEqual({ kind: "hotel" });
      expect(sellerUrl("/v1/book/x")).toBe("https://localhost:8000/v1/book/x");
    });

    it("carries the server's reason", async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ detail: "Try again" }) });
      await expect(api.trips.bookingOptions("t1", "flight")).rejects.toMatchObject({ status: 502, detail: "Try again" });
    });
  });

  describe("api.trips.markBought", () => {
    const body = {
      kind: "flight" as const,
      price: "512",
      purchased_on: "2026-12-10",
      label: "UA1809 / UA1810",
      offer_key: "f1:UA1809",
    };
    const purchase = { id: "p1", ...body, created_at: "2026-12-10T12:00:00Z" };

    it("posts the purchase with a CSRF token and returns it", async () => {
      setCookie("csrf_token", "csrf-abc");
      mockFetch.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ data: purchase }) });

      const result = await api.trips.markBought("t1", body);

      expect(result).toEqual({ data: purchase });
      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://localhost:8000/v1/trips/t1/purchases");
      expect(options.method).toBe("POST");
      expect(JSON.parse(options.body)).toEqual(body);
      expect(new Headers(options.headers).get("X-CSRF-Token")).toBe("csrf-abc");
      expect(new Headers(options.headers).get("Content-Type")).toBe("application/json");
    });

    it("surfaces the problem type and detail on 409 already-bought", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          type: "https://vacation-price-tracker.dev/problems/already-bought",
          title: "Conflict",
          detail: "That side of the trip is already marked as bought.",
        }),
      });

      await expect(api.trips.markBought("t1", body)).rejects.toMatchObject({
        status: 409,
        type: "https://vacation-price-tracker.dev/problems/already-bought",
        detail: "That side of the trip is already marked as bought.",
      });
    });

    it("falls back to a default message when the error body is unreadable", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => {
          throw new Error("bad json");
        },
      });

      await expect(api.trips.markBought("t1", body)).rejects.toThrow("Failed to mark as bought");
    });
  });

  describe("api.trips.undoPurchase", () => {
    it("deletes the purchase with a CSRF token", async () => {
      setCookie("csrf_token", "csrf-abc");
      mockFetch.mockResolvedValueOnce({ ok: true, status: 204 });

      await api.trips.undoPurchase("t1", "p1");

      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://localhost:8000/v1/trips/t1/purchases/p1");
      expect(options.method).toBe("DELETE");
      expect(new Headers(options.headers).get("X-CSRF-Token")).toBe("csrf-abc");
    });

    it("surfaces the status and detail on 404 (trip or purchase gone)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ title: "Not Found", detail: "Purchase not found." }),
      });

      await expect(api.trips.undoPurchase("t1", "p1")).rejects.toMatchObject({
        status: 404,
        detail: "Purchase not found.",
      });
    });

    it("falls back to a default message", async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });

      await expect(api.trips.undoPurchase("t1", "p1")).rejects.toThrow("Failed to undo");
    });
  });

  describe("a hotel's cancellation deadline", () => {
    const path = "https://localhost:8000/v1/trips/t1/purchases/p1/cancellation";
    const body = { date: "2027-09-18", time: "18:00", time_zone: "Europe/Berlin", remind: true, revision: null };

    it("is PUT, and deleted by its revision", async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200 }).mockResolvedValueOnce({ ok: true, status: 204 });
      await api.trips.saveCancellation("t1", "p1", body);
      await api.trips.removeCancellation("t1", "p1", "r 1");
      const [[putUrl, put], [deleteUrl, remove]] = mockFetch.mock.calls;
      expect([putUrl, put.method, JSON.parse(put.body)]).toEqual([path, "PUT", body]);
      expect([deleteUrl, remove.method]).toEqual([`${path}?revision=r%201`, "DELETE"]);
    });

    it("carries the problem type, or a default message", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ type: "https://x/problems/cancellation-changed", detail: "Changed." }),
      });
      await expect(api.trips.saveCancellation("t1", "p1", body)).rejects.toMatchObject({
        status: 409,
        type: "https://x/problems/cancellation-changed",
      });
      mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
      await expect(api.trips.removeCancellation("t1", "p1", "r1")).rejects.toThrow("Failed to remove the deadline");
    });
  });

  describe("api.trips.update side-bought", () => {
    it("carries the problem type on a 409 so the edit page can tell it from a duplicate name", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          type: "https://vacation-price-tracker.dev/problems/side-bought",
          title: "Conflict",
          detail: "That side of the trip is bought. Undo the purchase to track it again.",
        }),
      });

      await expect(api.trips.update("t1", { track_flights: true })).rejects.toMatchObject({
        status: 409,
        type: "https://vacation-price-tracker.dev/problems/side-bought",
      });
    });
  });

  describe("api.users.deleteAccount", () => {
    it("issues DELETE /v1/users/me with credentials", async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 204 });

      await expect(api.users.deleteAccount()).resolves.toBeUndefined();

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/users/me",
        expect.objectContaining({ method: "DELETE", credentials: "include" })
      );
    });

    it("throws ApiError with the problem detail on failure", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Database error" }),
      });

      await expect(api.users.deleteAccount()).rejects.toMatchObject({
        status: 500,
        message: "Server Error",
        detail: "Database error",
      });
    });

    it("uses a default message when the response has no body", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 502,
        json: async () => {
          throw new Error("not json");
        },
      });

      await expect(api.users.deleteAccount()).rejects.toThrow("Failed to delete account");
    });
  });

  describe("api.trips.refresh", () => {
    it("triggers refresh successfully", async () => {
      const mockResponse = { data: { refresh_group_id: "refresh-trip-123" } };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockResponse,
      });

      const result = await api.trips.refresh("trip-123");

      expect(result).toEqual(mockResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/trips/trip-123/refresh",
        expect.objectContaining({
          method: "POST",
          credentials: "include",
        })
      );
    });

    it("throws ApiError when trip not found", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({}),
      });

      await expect(api.trips.refresh("invalid")).rejects.toThrow("Trip not found");
    });

    it("throws ApiError on 502 workflow failure", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 502,
        json: async () => ({ title: "Bad Gateway", detail: "Temporal workflow failed" }),
      });

      try {
        await api.trips.refresh("1");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(502);
        expect((error as ApiError).message).toBe("Bad Gateway");
      }
    });

    it("uses default message on 502 when no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 502,
        json: async () => ({}),
      });

      await expect(api.trips.refresh("1")).rejects.toThrow("Failed to start refresh workflow");
    });

    it("throws generic ApiError for other errors", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Internal error" }),
      });

      try {
        await api.trips.refresh("1");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(500);
        expect((error as ApiError).message).toBe("Server Error");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.trips.refresh("1")).rejects.toThrow("Failed to start refresh");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.trips.refresh("1")).rejects.toThrow("Failed to start refresh");
    });

    it("carries the problem type, limit and retry_after of a 429", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({
          type: "https://vacation-price-tracker.dev/problems/daily-limit-reached",
          title: "Daily limit reached",
          detail: "You've reached today's price check limit.",
          limit: "price_checks",
          retry_after: 7200,
        }),
      });

      const error = await api.trips.refresh("1").catch((e) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error.status).toBe(429);
      expect(error.type).toBe("https://vacation-price-tracker.dev/problems/daily-limit-reached");
      expect(error.limit).toBe("price_checks");
      expect(error.retryAfter).toBe(7200);
    });

    it("falls back to the Retry-After header when the body has no retry_after", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ "Retry-After": "1500" }),
        json: async () => ({ type: "https://vacation-price-tracker.dev/problems/refresh-cooldown" }),
      });

      const error = await api.trips.refresh("1").catch((e) => e);
      expect(error.retryAfter).toBe(1500);
      expect(error.limit).toBeUndefined();
    });

    it("leaves retryAfter unset when neither the body nor the header gives one", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers(),
        json: async () => ({ type: "https://vacation-price-tracker.dev/problems/refresh-cooldown" }),
      });

      const error = await api.trips.refresh("1").catch((e) => e);
      expect(error.retryAfter).toBeUndefined();
    });
  });

  describe("CSRF token handling", () => {
    it("adds CSRF token header to POST requests when cookie exists", async () => {
      setCookie("csrf_token", "test-csrf-token");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: {} }),
      });

      await api.trips.refreshAll();

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: "POST",
          headers: expect.any(Headers),
        })
      );

      // Verify the CSRF header was added
      const callArgs = mockFetch.mock.calls[0][1];
      const headers = callArgs.headers as Headers;
      expect(headers.get("X-CSRF-Token")).toBe("test-csrf-token");
    });

    it("adds CSRF token header to PATCH requests when cookie exists", async () => {
      setCookie("csrf_token", "test-csrf-token");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      await api.trips.updateStatus("1", "paused");

      const callArgs = mockFetch.mock.calls[0][1];
      const headers = callArgs.headers as Headers;
      expect(headers.get("X-CSRF-Token")).toBe("test-csrf-token");
    });

    it("adds CSRF token header to DELETE requests when cookie exists", async () => {
      setCookie("csrf_token", "test-csrf-token");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 204,
      });

      await api.trips.delete("1");

      const callArgs = mockFetch.mock.calls[0][1];
      const headers = callArgs.headers as Headers;
      expect(headers.get("X-CSRF-Token")).toBe("test-csrf-token");
    });

    it("does not add CSRF token header to GET requests", async () => {
      setCookie("csrf_token", "test-csrf-token");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      });

      await api.trips.list();

      // GET requests should not have CSRF header added
      const callArgs = mockFetch.mock.calls[0][1];
      // For GET, we might not even have a Headers object, or it won't have CSRF
      if (callArgs.headers instanceof Headers) {
        expect(callArgs.headers.has("X-CSRF-Token")).toBe(false);
      }
    });

    it("does not overwrite existing CSRF token header", async () => {
      setCookie("csrf_token", "cookie-token");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: {} }),
      });

      // Make request with pre-set header
      await fetchWithAuth("/v1/test", {
        method: "POST",
        headers: {
          "X-CSRF-Token": "existing-token",
        },
      });

      const callArgs = mockFetch.mock.calls[0][1];
      const headers = callArgs.headers as Headers;
      expect(headers.get("X-CSRF-Token")).toBe("existing-token");
    });

    it("handles cookies with encoded values", async () => {
      setCookie("csrf_token", "token=with=equals");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: {} }),
      });

      await api.trips.refreshAll();

      const callArgs = mockFetch.mock.calls[0][1];
      const headers = callArgs.headers as Headers;
      expect(headers.get("X-CSRF-Token")).toBe("token=with=equals");
    });

    it("does not add CSRF header when cookie is not present", async () => {
      clearCookie();

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: {} }),
      });

      await api.trips.refreshAll();

      const callArgs = mockFetch.mock.calls[0][1];
      // Headers should not contain X-CSRF-Token
      if (callArgs.headers instanceof Headers) {
        expect(callArgs.headers.has("X-CSRF-Token")).toBe(false);
      }
    });

    it("handles multiple cookies and finds the correct one", async () => {
      // Set multiple cookies
      Object.defineProperty(document, "cookie", {
        writable: true,
        value: "other_cookie=value1; csrf_token=the-right-token; another=value2",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: {} }),
      });

      await api.trips.refreshAll();

      const callArgs = mockFetch.mock.calls[0][1];
      const headers = callArgs.headers as Headers;
      expect(headers.get("X-CSRF-Token")).toBe("the-right-token");
    });

    it("handles logout with CSRF token", async () => {
      setCookie("csrf_token", "logout-csrf-token");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      await api.auth.logout();

      const callArgs = mockFetch.mock.calls[0][1];
      const headers = callArgs.headers as Headers;
      expect(headers.get("X-CSRF-Token")).toBe("logout-csrf-token");
    });

  });

  describe("api.chat.listConversations", () => {
    it("returns conversations on success", async () => {
      const mockResponse = {
        data: [
          { id: "conv-1", title: "Trip planning", created_at: "2024-01-15T10:00:00Z", updated_at: "2024-01-15T12:00:00Z" },
          { id: "conv-2", title: null, created_at: "2024-01-14T08:00:00Z", updated_at: "2024-01-14T09:00:00Z" },
        ],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockResponse,
      });

      const result = await api.chat.listConversations();

      expect(result).toEqual(mockResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/chat/conversations?limit=20",
        expect.objectContaining({
          credentials: "include",
        })
      );
    });

    it("passes custom limit parameter", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      });

      await api.chat.listConversations(50);

      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/chat/conversations?limit=50",
        expect.any(Object)
      );
    });

    it("throws ApiError on server error", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Database unavailable" }),
      });

      try {
        await api.chat.listConversations();
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(500);
        expect((error as ApiError).message).toBe("Server Error");
        expect((error as ApiError).detail).toBe("Database unavailable");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.chat.listConversations()).rejects.toThrow("Failed to load conversations");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.chat.listConversations()).rejects.toThrow("Failed to load conversations");
    });
  });

  describe("api.chat.getConversation", () => {
    it("returns conversation with messages on success", async () => {
      const mockResponse = {
        data: {
          conversation: {
            id: "conv-1",
            title: "Trip to Paris",
            created_at: "2024-01-15T10:00:00Z",
            updated_at: "2024-01-15T12:00:00Z",
          },
          messages: [
            { id: "msg-1", role: "user", content: "Hello" },
            { id: "msg-2", role: "assistant", content: "Hi there!" },
          ],
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockResponse,
      });

      const result = await api.chat.getConversation("conv-1");

      expect(result).toEqual(mockResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/chat/conversations/conv-1",
        expect.objectContaining({
          credentials: "include",
        })
      );
    });

    it("throws ApiError with 404 when conversation not found", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({}),
      });

      await expect(api.chat.getConversation("invalid")).rejects.toThrow("Conversation not found");
    });

    it("throws ApiError with detail from server response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Database connection failed" }),
      });

      try {
        await api.chat.getConversation("conv-1");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(500);
        expect((error as ApiError).message).toBe("Server Error");
        expect((error as ApiError).detail).toBe("Database connection failed");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(api.chat.getConversation("conv-1")).rejects.toThrow("Failed to load conversation");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(api.chat.getConversation("conv-1")).rejects.toThrow("Failed to load conversation");
    });
  });

  describe("submitElicitation", () => {
    it("submits elicitation data successfully", async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        body: { getReader: jest.fn() },
      };
      mockFetch.mockResolvedValueOnce(mockResponse);

      const result = await api.chat.submitElicitation(
        "tool-call-123",
        "thread-456",
        "create_trip",
        { name: "Test Trip", origin_airport: "SFO" }
      );

      expect(result).toBe(mockResponse);
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("/v1/chat/elicitation/tool-call-123"),
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            thread_id: "thread-456",
            tool_name: "create_trip",
            data: { name: "Test Trip", origin_airport: "SFO" },
          }),
        })
      );
    });

    it("encodes tool call ID in URL", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: { getReader: jest.fn() },
      });

      await api.chat.submitElicitation(
        "call/with-special&chars",
        "thread-123",
        "create_trip",
        { name: "Test" }
      );

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("call%2Fwith-special%26chars"),
        expect.anything()
      );
    });

    it("throws ApiError with 404 when elicitation not found", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({}),
      });

      await expect(
        api.chat.submitElicitation("invalid-id", "thread-1", "create_trip", {})
      ).rejects.toThrow("Elicitation not found or expired");
    });

    it("throws ApiError with 400 for validation errors", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ title: "Validation Error", detail: "Name is required" }),
      });

      try {
        await api.chat.submitElicitation("call-1", "thread-1", "create_trip", {});
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(400);
        expect((error as ApiError).detail).toBe("Name is required");
      }
    });

    it("throws ApiError with default message for 400 without title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({}),
      });

      await expect(
        api.chat.submitElicitation("call-1", "thread-1", "create_trip", {})
      ).rejects.toThrow("Invalid elicitation data");
    });

    it("throws ApiError for server errors", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ title: "Server Error", detail: "Database unavailable" }),
      });

      try {
        await api.chat.submitElicitation("call-1", "thread-1", "create_trip", {});
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(500);
        expect((error as ApiError).detail).toBe("Database unavailable");
      }
    });

    it("uses default message when server response has no title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({}),
      });

      await expect(
        api.chat.submitElicitation("call-1", "thread-1", "create_trip", {})
      ).rejects.toThrow("Failed to submit elicitation");
    });

    it("handles JSON parse error in error response", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => { throw new Error("JSON parse error"); },
      });

      await expect(
        api.chat.submitElicitation("call-1", "thread-1", "create_trip", {})
      ).rejects.toThrow("Failed to submit elicitation");
    });
  });

  describe("api.billing", () => {
    const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body, clone() { return this; } });

    it("loads the plan", async () => {
      mockFetch.mockResolvedValueOnce(answer({ state: "new" }));
      await expect(api.billing.plan()).resolves.toEqual({ state: "new" });
      mockFetch.mockResolvedValueOnce(answer({ title: "Broken" }, 500));
      await expect(api.billing.plan()).rejects.toThrow("Broken");
    });

    it("asks for the payment page, the billing page and a fresh look", async () => {
      mockFetch.mockResolvedValueOnce(answer({ url: "https://a" }));
      await expect(api.billing.checkout()).resolves.toBe("https://a");
      mockFetch.mockResolvedValueOnce(answer({ url: "https://b" }));
      await expect(api.billing.portal()).resolves.toBe("https://b");
      mockFetch.mockResolvedValueOnce(answer(undefined, 204));
      await expect(api.billing.refresh()).resolves.toBeUndefined();
      expect(mockFetch.mock.calls.slice(-3).map(([url]) => url.split("/v1/")[1])).toEqual([
        "billing/checkout",
        "billing/portal",
        "billing/refresh",
      ]);
    });

    it("sends the payment to finish", async () => {
      mockFetch.mockResolvedValueOnce(answer({ finished: true }));
      await expect(api.billing.finishCheckout("cs_1")).resolves.toBe(true);
      expect(mockFetch.mock.calls.at(-1)?.[1].body).toBe('{"session_id":"cs_1"}');
    });

    it("keeps the reason a payment was refused", async () => {
      mockFetch.mockResolvedValueOnce(answer({ title: "Already subscribed", detail: "Open already." }, 409));
      await expect(api.billing.checkout()).rejects.toMatchObject({ status: 409, detail: "Open already." });
    });

    it("tells the page when any answer says to subscribe first", async () => {
      const locked = jest.fn();
      globalThis.addEventListener(LOCKED_EVENT, locked);
      mockFetch.mockResolvedValueOnce(answer({ type: "https://x/problems/subscription-required" }, 403));
      await expect(api.billing.plan()).rejects.toThrow();
      expect(locked).toHaveBeenCalledTimes(1);
      mockFetch.mockResolvedValueOnce(answer({ type: "https://x/problems/forbidden" }, 403));
      await expect(api.billing.plan()).rejects.toThrow();
      expect(locked).toHaveBeenCalledTimes(1);
      globalThis.removeEventListener(LOCKED_EVENT, locked);
    });
  });

  describe("api.featureFlags", () => {
    it("lists flags", async () => {
      const payload = { flags: [{ name: "beta_optimizer", description: "d", enabled: false }] };
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => payload });

      const result = await api.featureFlags.list();

      expect(result).toEqual(payload);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/feature-flags",
        expect.objectContaining({ credentials: "include" })
      );
    });

    it("throws ApiError with server detail when the list fails", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        clone() { return this; },
        json: async () => ({ title: "Forbidden", detail: "Admin access required." }),
      });
      await expect(api.featureFlags.list()).rejects.toThrow("Forbidden");
    });

    it("PATCHes a flag and returns the updated item", async () => {
      const updated = { name: "beta_optimizer", description: "d", enabled: true };
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => updated });

      const result = await api.featureFlags.set("beta_optimizer", true);

      expect(result).toEqual(updated);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/feature-flags/beta_optimizer",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ enabled: true }),
        })
      );
    });

    it("throws ApiError when the flag update fails", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => { throw new Error("no body"); },
      });
      await expect(api.featureFlags.set("bogus", true)).rejects.toThrow(
        "Failed to update feature flag"
      );
    });
  });

  describe("api.userAccess", () => {
    const item = {
      id: "u2",
      email: "new@example.com",
      approved: true,
      admitted: true,
      exempt: false,
      is_admin: false,
      created_at: "2026-12-01T00:00:00Z",
      spent_today_usd: 0.12,
      hit_cap_today: false,
    };

    it("lists users with the seat and cap summary", async () => {
      const payload = {
        users: [item],
        cap_usd: 0.5,
        max_users: 10,
        seats_used: 1,
        signup_requires_approval: false,
        spent_today_usd: 0.12,
      };
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => payload });

      const result = await api.userAccess.list();

      expect(result).toEqual(payload);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/user-access",
        expect.objectContaining({ credentials: "include" })
      );
    });

    it("throws ApiError when the list fails", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        clone() { return this; },
        json: async () => { throw new Error("no body"); },
      });
      const error = await api.userAccess.list().catch((e) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error.status).toBe(403);
      expect(error.message).toBe("Failed to load users");
    });

    it("PATCHes approved and returns the updated user", async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => item });

      const result = await api.userAccess.setApproved("u 2", true);

      expect(result).toEqual(item);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/user-access/u%202",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ approved: true }),
        })
      );
    });

    it("throws ApiError with the server detail when the update is refused", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          title: "Conflict",
          detail: "All seats are taken. Raise MAX_USERS or turn off another account first.",
        }),
      });
      const error = await api.userAccess.setApproved("u2", true).catch((e) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error.status).toBe(409);
      expect(error.detail).toBe("All seats are taken. Raise MAX_USERS or turn off another account first.");
    });

    it("uses a default message when a refused update has no body", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => { throw new Error("no body"); },
      });
      await expect(api.userAccess.setApproved("gone", false)).rejects.toThrow("Failed to update user");
    });
  });

  describe("api.insights", () => {
    const cards = { data: { trips: [], generated_at: "2026-12-11T06:00:00Z" }, meta: null };
    const summary = {
      data: { text: "Good prices now: Bend hotel.", source: "fallback", generated_at: "2026-12-11T06:00:00Z" },
      meta: null,
    };

    it("gets the per-trip cards", async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => cards });

      await expect(api.insights.get()).resolves.toEqual(cards);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://localhost:8000/v1/insights",
        expect.objectContaining({ credentials: "include" })
      );
    });

    it("gets the summary", async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => summary });

      await expect(api.insights.summary()).resolves.toEqual(summary);
      expect(mockFetch.mock.calls[0][0]).toBe("https://localhost:8000/v1/insights/summary");
    });

    it.each([
      ["get", "Failed to load insights"],
      ["summary", "Failed to load the insights summary"],
    ] as const)("%s throws an ApiError with the status on failure", async (method, message) => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({ detail: "Service unavailable" }),
      });

      await expect(api.insights[method]()).rejects.toMatchObject({
        name: "ApiError",
        status: 503,
        message,
        detail: "Service unavailable",
      });
    });

    it("keeps the status when the error body isn't JSON", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => {
          throw new Error("not json");
        },
      });

      await expect(api.insights.get()).rejects.toMatchObject({ status: 500 });
    });
  });

  describe("api.comparisons", () => {
    it("reads with GET, asks with POST, and says when pausing a trip would help", async () => {
      const search = { origin: "SFO" } as Parameters<typeof api.comparisons.cost>[0];
      mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: { id: "c1" } }) });
      await api.comparisons.newest();
      await api.comparisons.nearby("t1");
      await api.comparisons.cost(search);
      await api.comparisons.start(search);
      expect(await api.comparisons.get("c1")).toEqual({ id: "c1" });
      const seen = mockFetch.mock.calls.map(([url, init]) => `${init.method} ${url.split("/v1/comparisons")[1]}`);
      expect(seen).toEqual(["GET /newest", "GET /nearby/t1", "POST /cost", "POST ", "GET /c1"]);

      mockFetch.mockResolvedValue({
        ok: false,
        status: 409,
        json: async () => ({ detail: "No room.", pausing_helps: true }),
      });
      await expect(
        api.comparisons.track("c1", { depart: "2027-09-13" } as Parameters<typeof api.comparisons.track>[1]),
      ).rejects.toMatchObject({ status: 409, detail: "No room.", pausingHelps: true });
      expect(mockFetch.mock.lastCall[0]).toMatch(/\/v1\/comparisons\/c1\/trips$/);
      mockFetch.mockReset();
    });
  });

  describe("api.drafts", () => {
    it("reads, checks, tracks and drops, and sends a pause in the same save", async () => {
      const trip = { name: "Munich" } as Parameters<typeof api.drafts.create>[0];
      mockFetch.mockImplementation(async (_url: string, init: RequestInit) =>
        init.method === "DELETE" ? { ok: true, status: 204 } : { ok: true, status: 200, json: async () => ({ data: { trip_id: "d1" }, meta: { paused_trip_id: "t1" } }) },
      );
      expect(await api.drafts.current()).toEqual({ trip_id: "d1" });
      await api.drafts.create(trip, "once-only");
      expect(mockFetch.mock.lastCall[1].headers["X-Idempotency-Key"]).toBe("once-only");
      await api.drafts.update("d1", trip);
      await api.drafts.check("d1");
      await api.drafts.track("d1");
      await api.drafts.track("d1", "t1");
      await api.drafts.useCheapest("d1");
      await api.drafts.discard("d1");
      expect(await api.trips.updateStatus("d1", "active", "t1")).toBe(true);
      await api.users.setNotifications({ email: false });
      expect(mockFetch.mock.calls.map(([url, init]) => [init.method, url.split("/v1")[1], init.body && JSON.parse(init.body)])).toEqual([
        ["GET", "/trip-drafts", undefined],
        ["POST", "/trip-drafts", trip],
        ["PUT", "/trip-drafts/d1", trip],
        ["POST", "/trip-drafts/d1/check", undefined],
        ["POST", "/trip-drafts/d1/track", {}],
        ["POST", "/trip-drafts/d1/track", { pause_trip_id: "t1" }],
        ["POST", "/trip-drafts/d1/use-cheapest", undefined],
        ["DELETE", "/trip-drafts/d1", undefined],
        ["PATCH", "/trips/d1/status", { status: "active", pause_trip_id: "t1" }],
        ["PATCH", "/users/preferences", { email_notifications_enabled: false }],
      ]);

      const refuse = (status: number, body: object) =>
        mockFetch.mockImplementation(async () => ({ ok: false, status, json: async () => body }));
      refuse(410, { detail: "It ended." });
      await expect(api.drafts.track("d1")).rejects.toMatchObject({ status: 410, detail: "It ended." });
      refuse(400, { detail: "Full.", pausing_helps: true });
      await expect(api.drafts.track("d1")).rejects.toMatchObject({ pausingHelps: true });
      await expect(api.users.setNotifications({ push: true })).rejects.toMatchObject({ status: 400 });
      mockFetch.mockImplementation(async () => ({ ok: false, status: 502, json: () => Promise.reject(new Error("not json")) }));
      await expect(api.drafts.current()).rejects.toMatchObject({ status: 502 });
      await expect(api.users.setNotifications({ push: true })).rejects.toMatchObject({ status: 502 });
      mockFetch.mockReset();
    });
  });
});
