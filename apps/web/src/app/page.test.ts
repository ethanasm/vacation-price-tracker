/** @jest-environment node */
import Page from "./page";

jest.mock("./home-page", () => ({ __esModule: true, default: () => null }));

const mockFetch = jest.fn();
const options = async () => (await Page()).props.options;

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

  it("leaves it to the browser when the API doesn't answer", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false });
    expect(await options()).toBeNull();
    mockFetch.mockRejectedValueOnce(new Error("late"));
    expect(await options()).toBeNull();
    delete process.env.NEXT_PUBLIC_API_URL;
    expect(await options()).toBeNull();
  });
});
