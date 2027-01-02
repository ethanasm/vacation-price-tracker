/** @jest-environment node */
import Page from "./page";

jest.mock("./home-page", () => ({ __esModule: true, default: () => null }));

const mockFetch = jest.fn();
const draw = async (query = {}) => (await Page({ searchParams: Promise.resolve(query) })).props;
const options = async () => (await draw()).options;

describe("the page before signing in, on the server", () => {
  const api = process.env.NEXT_PUBLIC_API_URL;
  beforeEach(() => {
    process.env.NEXT_PUBLIC_API_URL = "https://api.test/";
    globalThis.fetch = mockFetch;
    mockFetch.mockReset();
  });
  afterAll(() => {
    process.env.NEXT_PUBLIC_API_URL = api;
  });

  it("asks the API on every visit", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ apple: true, journeys_v2: true }) });
    expect(await options()).toEqual({ apple: true, journeysV2: true });
    expect(mockFetch).toHaveBeenCalledWith("https://api.test/v1/auth/options", expect.objectContaining({ cache: "no-store" }));
  });

  it("draws nothing yet for an address only the browser can read", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ apple: true, journeys_v2: true }) });
    expect((await draw()).held).toBe(false);
    expect((await draw({ error: "google" })).held).toBe(false);
    expect((await draw({ deleted: "1" })).held).toBe(true);
    expect((await draw({ type: "flight", dest: "LIS" })).held).toBe(true);
  });

  it("leaves it to the browser when the API doesn't answer", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false });
    expect(await options()).toBeNull();
    mockFetch.mockRejectedValueOnce(new Error("late"));
    expect(await options()).toBeNull();
    delete process.env.NEXT_PUBLIC_API_URL;
    expect(await options()).toBeNull();
  });
});
