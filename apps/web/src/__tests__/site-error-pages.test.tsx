import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RootError from "../app/error";
import GlobalError from "../app/global-error";
import NotFound from "../app/not-found";
import { logClientEvent } from "../lib/telemetry";

jest.mock("../lib/telemetry", () => ({ logClientEvent: jest.fn() }));

const error = Object.assign(new Error("boom"), { digest: "abc123" });

describe("site-wide error pages", () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.mocked(logClientEvent).mockClear();
    localStorage.clear();
    document.documentElement.classList.remove("dark");
  });

  afterEach(() => {
    consoleError.mockRestore();
    jest.restoreAllMocks();
  });

  it("offers a way home from an unknown address", () => {
    render(<NotFound />);

    expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
  });

  it("logs the error once and retries on request", async () => {
    const reset = jest.fn();
    const { rerender } = render(<RootError error={error} reset={reset} />);
    rerender(<RootError error={error} reset={reset} />);

    expect(logClientEvent).toHaveBeenCalledTimes(1);
    expect(logClientEvent).toHaveBeenCalledWith("route.error", {
      message: "boom",
      level: "error",
      context: { type: "Error", code: "abc123" },
    });

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("keeps the saved theme when the root layout fails", () => {
    localStorage.setItem("theme-mode", "dark");
    render(<GlobalError error={error} reset={jest.fn()} />, { container: document });

    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
    expect(document.documentElement).toHaveClass("dark");
  });

  it("still shows when the browser blocks storage", () => {
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    render(<GlobalError error={error} reset={jest.fn()} />, { container: document });

    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
  });
});
