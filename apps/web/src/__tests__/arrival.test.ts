import { cameFromIphone, noteArrival } from "../lib/arrival";

const open = (path: string) => {
  window.history.replaceState(null, "", path);
  noteArrival();
};

describe("where this tab came from", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    open("/?from=pinpoints");
    sessionStorage.clear();
  });

  it("stays the iPhone app on later pages, and our own links don't change it", () => {
    open("/trips/new?from=pinpoints_ios");
    open("/trips");
    open("/trips/settings?from=billing");
    expect(cameFromIphone()).toBe(true);
    // Back from signing in, the page loads afresh.
    jest.isolateModules(() => {
      expect(jest.requireActual<typeof import("../lib/arrival")>("../lib/arrival").cameFromIphone()).toBe(true);
    });
  });

  it("is the website again after a link from there", () => {
    open("/?from=pinpoints_ios");
    open("/?from=pinpoints");
    expect(cameFromIphone()).toBe(false);
  });

  it("never writes a cookie, which every tab would share", () => {
    open("/?from=pinpoints_ios");
    expect(document.cookie).not.toContain("pinpoints");
  });

  it("holds for the page when the browser refuses storage", () => {
    const refuse = () => {
      throw new Error("refused");
    };
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    open("/?from=pinpoints_ios");
    expect(cameFromIphone()).toBe(true);
  });
});
